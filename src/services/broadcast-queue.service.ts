import { Queue, Worker, Job } from 'bullmq';
import Redis from 'ioredis';
import { prisma } from '../db/client';
import { DEFAULT_TENANT_ID } from '../config/tenant';
import { getWibNow, WIB_OFFSET_MS } from '../utils/wib-time';
import { incrementLogMetric } from '../utils/log-sink';
import dotenv from 'dotenv';
import { logBestEffortError } from '../utils/safe-catch';

dotenv.config();

export interface BroadcastJobData {
  followUpId: string;
  customerId: string;
  tenantId: string;
}

export class BroadcastQueueService {
  private queueName = 'broadcast_queue';
  private redisEnabled = false;
  private lastErrorLogAt = 0;
  private redisClient: Redis | null = null;
  private queue: Queue | null = null;
  private worker: Worker | null = null;

  // Fallback in-memory queue
  private memoryQueue: BroadcastJobData[] = [];
  private isProcessingMemory = false;

  constructor() {
    const host = process.env.REDIS_HOST || 'localhost';
    const port = parseInt(process.env.REDIS_PORT || '6379', 10);

    try {
      this.redisClient = new Redis({
        host,
        port,
        maxRetriesPerRequest: null,
        connectTimeout: 3000,
        lazyConnect: true,
      });

      this.redisClient.on('error', (err: any) => {
        const wasEnabled = this.redisEnabled;
        this.redisEnabled = false;
        const now = Date.now();
        if (wasEnabled || now - this.lastErrorLogAt >= 60_000) {
          this.lastErrorLogAt = now;
          incrementLogMetric('redisTransitionErrors');
          console.error(`[Broadcast Queue] Redis error: ${err?.message || err}`);
        }
      });

      this.redisClient.connect()
        .then(() => {
          this.redisEnabled = true;
          this.initBullMQ();
        })
        .catch(() => {
          this.redisEnabled = false;
          console.warn('[Broadcast Queue] Redis offline. Initializing In-Memory Fallback.');
        });
    } catch {
      this.redisEnabled = false;
    }
  }

  /**
   * Inisialisasi BullMQ Queue dan Worker
   */
  private initBullMQ(): void {
    const host = process.env.REDIS_HOST || 'localhost';
    const port = parseInt(process.env.REDIS_PORT || '6379', 10);

    const connection = new Redis({
      host,
      port,
      maxRetriesPerRequest: null,
    });

    this.queue = new Queue(this.queueName, { connection });
    this.worker = new Worker(
      this.queueName,
      async (job: Job<BroadcastJobData>) => {
        await this.processBroadcastJob(job.data);
      },
      {
        connection,
        concurrency: 1, // Memproses satu per satu
      }
    );

    this.worker.on('failed', (job, err) => {
      console.error(`[Broadcast Queue] Job ${job?.id} failed:`, err.message);
    });
  }

  /**
   * Cron job harian (jam 08:30) memasukkan semua follow_ups pending yang jatuh tempo.
   *
   * Ar-003: sebelumnya hanya tenant default yang diproses. Sekarang semua tenant
   * diambil dari DB (best-effort) agar follow-up tenant lain tidak menggantung.
   */
  public async enqueuePendingFollowUps(): Promise<void> {
    if (process.env.ENABLE_FOLLOWUP_WORKER !== 'true') {
      return;
    }
    try {
      const now = new Date();
      const today0900 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 0, 0, 0);
      const delayMs = Math.max(0, today0900.getTime() - now.getTime());
      const { getAllTenantIds } = await import('./media.service');
      const tenants = await getAllTenantIds();
      let enqueued = 0;

      for (const tenantId of tenants) {
        // Ambil follow-up yang status PENDING dan waktu scheduled_at <= jam 9 hari ini
        const pendingFollowUps = await prisma.followUp.findMany({
          where: {
            status: 'PENDING',
            scheduled_at: { lte: today0900 },
            tenant_id: tenantId,
          },
        });
        if (pendingFollowUps.length === 0) continue;

        // LANGSUNG update status ke QUEUED untuk menghindari double-enqueuing
        await prisma.followUp.updateMany({
          where: {
            id: { in: pendingFollowUps.map((f) => f.id) },
            tenant_id: tenantId,
          },
          data: { status: 'QUEUED' },
        });

        for (const f of pendingFollowUps) {
          const payload: BroadcastJobData = {
            followUpId: f.id,
            customerId: f.customer_id,
            tenantId: f.tenant_id,
          };

          if (this.redisEnabled && this.queue) {
            await this.queue.add('send_broadcast', payload, {
              jobId: `broadcast_${f.id}`,
              delay: delayMs,
            });
          } else {
            this.memoryQueue.push(payload);
          }
          enqueued++;
        }
      }

      if (enqueued === 0) {
        console.log('[Broadcast Queue] No pending follow-ups to enqueue.');
        return;
      }
      console.log(`[Broadcast Queue] Enqueued ${enqueued} pending follow-ups (${tenants.length} tenant).`);

      if (!this.redisEnabled) {
        if (delayMs > 0) {
          setTimeout(() => this.triggerMemoryProcessing(), delayMs);
        } else {
          this.triggerMemoryProcessing();
        }
      }
    } catch (err) {
      console.error('[Broadcast Queue] Failed to enqueue pending follow-ups:', err);
    }
  }

  /**
   * Logika Worker memproses pengiriman pesan broadcast tunggal
   */
  public async processBroadcastJob(jobData: BroadcastJobData): Promise<void> {
    const { followUpId, customerId } = jobData;
    const targetTenantId = jobData.tenantId || DEFAULT_TENANT_ID;

    const { whatsappProviderService } = await import('./whatsapp-provider.service');
    const isCutOff = await whatsappProviderService.isOutboundCutOff(targetTenantId);
    if (isCutOff) {
      console.log(`[Broadcast Queue] Outbound Cut-Off is ACTIVE for tenant ${targetTenantId}. Skipping broadcast job ${followUpId}.`);
      return;
    }

    // 1. Cek jam kerja 09:00–18:00 WIB.
    //    WAJIB memakai jam WIB, bukan jam host: server produksi berjalan di UTC
    //    sehingga `getHours()` menggeser jendela kirim 7 jam (broadcast terkirim
    //    sore/malam WIB atau ditunda padahal masih jam kerja).
    const now = new Date();
    const wibNow = getWibNow(now);
    const currentHour = wibNow.getUTCHours();

    if (currentHour < 9 || currentHour >= 18) {
      console.log(`[Broadcast Queue] Outside business hours (${currentHour}:00 WIB). Rescheduling follow-up ${followUpId} to tomorrow at 09:00 WIB.`);

      // Besok 09:00 WIB sebagai instant absolut (bukan 09:00 zona host).
      const tomorrow0900 = new Date(
        Date.UTC(wibNow.getUTCFullYear(), wibNow.getUTCMonth(), wibNow.getUTCDate() + 1, 9, 0, 0, 0) - WIB_OFFSET_MS
      );

      // Kembalikan ke PENDING dengan waktu baru agar dicrowd oleh cron besok pagi
      await prisma.followUp.update({
        where: { id: followUpId },
        data: {
          status: 'PENDING',
          scheduled_at: tomorrow0900,
        },
      });
      return;
    }

    try {
      // 2. Ambil data customer dan follow-up di database
      const followUp = await prisma.followUp.findUnique({
        where: { id: followUpId },
        include: { customer: true },
      });

      if (!followUp || followUp.status !== 'QUEUED') {
        console.log(`[Broadcast Queue] Follow-up ${followUpId} is not in QUEUED state (possibly cancelled). Skipping.`);
        return;
      }

      const customer = followUp.customer;
      if (!customer || customer.status === 'blocked' || customer.status === 'lost') {
        console.log(`[Broadcast Queue] Customer ${customerId} is blocked or lost. Cancelling follow-up.`);
        await prisma.followUp.update({
          where: { id: followUpId },
          data: { status: 'CANCELLED', cancel_reason: 'Customer berstatus blocked atau lost' },
        });
        return;
      }

      // F3: gerbang proaktif TUNGGAL — hormati pegangan manusia & kontak bypass.
      try {
        const { conversationService } = await import('./conversation.service');
        const gateTenantId = followUp.tenant_id || DEFAULT_TENANT_ID;
        const conv = await conversationService.getOrCreateConversation(customer.id, gateTenantId);
        if (!conversationService.bolehKirimProaktif(conv, customer)) {
          console.log(`[Broadcast Queue] Follow-up ${followUpId} skipped — chat manusia / kontak bypass.`);
          await prisma.followUp.update({
            where: { id: followUpId },
            data: { status: 'SKIPPED', cancel_reason: 'bypass_label' },
          }).catch((_scErr3) => logBestEffortError('broadcast_queue.followUp_update', _scErr3));
          return;
        }
      } catch (gateErr: any) {
        console.warn('[Broadcast Queue] Proactive gate warning:', gateErr?.message || gateErr);
      }

      // 3-5. SATU SEAM PENGIRIM (Fase 6). Seluruh penyusunan teks (template DB tenant,
      // custom_text admin, gerbang kategori MOMS/ANAK, sapaan gender-aware, gerbang
      // placeholder), logging LiveChat, dan update status adalah milik
      // `followUpService.executeFollowUp`. Worker ini HANYA mengurus antrean/jadwal.
      // DILARANG menghidupkan kembali template hardcoded kedua di sini.
      const { followUpService } = await import('./follow-up.service');
      const sent = await followUpService.executeFollowUp(followUp as any, targetTenantId);
      if (!sent) {
        throw new Error(`Canonical follow-up executor declined to send ${followUpId}`);
      }

      // 7. Jeda Acak (Random Jitter) Throttling 20 - 45 detik (0s in test mode unless overridden)
      const isTestEnv = process.env.NODE_ENV === 'test' && process.env.ENABLE_BROADCAST_THROTTLING_TEST !== 'true';
      const randomDelayMs = Math.floor(Math.random() * (45000 - 20000 + 1)) + 20000;
      if (!isTestEnv) {
        console.log(`[Broadcast Queue] Throttling: Waiting for ${randomDelayMs / 1000}s before next job.`);
        await new Promise((resolve) => setTimeout(resolve, randomDelayMs));
      }

    } catch (err: any) {
      console.error(`[Broadcast Queue] Error processing job ${followUpId}:`, err.message);
      // Fase 6: jangan menimpa status TERMINAL (FAILED/SKIPPED/SENT) yang sudah
      // ditetapkan seam kanonis. Kembalikan ke PENDING hanya bila masih aktif.
      try {
        const fresh = await prisma.followUp.findUnique({
          where: { id: followUpId },
          select: { status: true, next_retry_at: true },
        });
        if (!fresh || (['PENDING', 'QUEUED'].includes(String((fresh as any).status)) && !(fresh as any).next_retry_at)) {
          await prisma.followUp.update({
            where: { id: followUpId },
            data: { status: 'PENDING' },
          });
        }
      } catch (_) { logBestEffortError('broadcast_queue.followUp_findUnique', _); }
    }
  }

  /**
   * Memproses antrian memori fallback
   */
  private async triggerMemoryProcessing(): Promise<void> {
    if (this.isProcessingMemory || this.memoryQueue.length === 0) return;
    this.isProcessingMemory = true;

    while (this.memoryQueue.length > 0) {
      const data = this.memoryQueue.shift();
      if (data) {
        await this.processBroadcastJob(data);
      }
    }
    this.isProcessingMemory = false;
  }

  /**
   * Menutup koneksi Redis
   */
  public async close(): Promise<void> {
    if (this.queue) await this.queue.close();
    if (this.worker) await this.worker.close();
    if (this.redisClient) await this.redisClient.quit().catch(() => { /* safe-catch-ok: best-effort resource/handle/stream cleanup or lock continuation */ });
  }

  /**
   * Status koneksi Redis (dipakai health endpoint untuk deteksi degradasi).
   */
  public isRedisEnabled(): boolean {
    return this.redisEnabled;
  }
}

export const broadcastQueueService = new BroadcastQueueService();
