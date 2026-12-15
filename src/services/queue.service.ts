import { Queue, Worker, Job } from 'bullmq';
import Redis from 'ioredis';
import { randomUUID } from 'crypto';
import { stateMachine } from '../state-machine/machine';
import { StateHandlerContext } from '../state-machine/types';
import { customerService } from './customer.service';
import { conversationService } from './conversation.service';
import { hashPiiPhone } from '../utils/logger-sanitizer';
import { contextStorage } from '../utils/context';
import { DEFAULT_TENANT_ID } from '../config/tenant';
import { logBestEffortError } from '../utils/safe-catch';
import { isQueueJobStale, resolveQueueJobMaxAgeMs } from '../utils/queue-job-age';
import dotenv from 'dotenv';
dotenv.config();

export interface QueuePayload {
  tenantId: string;
  customerId: string;
  phone?: string;
  incomingMessage: any;
  /** Correlation ID request-level (dari webhook). Aditif â€” opsional agar caller lama tetap valid. */
  correlationId?: string;
  /** ID kanonis turn inbound: `${tenantId}:${provider}:${inboundMessageId}`. */
  turnId?: string;
  /** Provider asal pesan untuk affinity ingressâ†’egress. */
  provider?: 'WAHA' | 'WABA';
  /** ID pesan asli provider. */
  inboundMessageId?: string;
  /**
   * Waktu enqueue (epoch ms) — dipakai gerbang umur job pada jalur fallback
   * memori. Diisi otomatis di `enqueueMessage()` bila caller tidak mengisinya;
   * jalur BullMQ memakai `job.timestamp` bawaan BullMQ.
   */
  enqueuedAt?: number;
}

/**
 * FONDASIONAL (insiden kebocoran worker 12/10/2026 + insiden antrean mati
 * 2026-11-13): `SEPARATE_WORKER` HANYA mengatur background cron/sweep.
 * Konsumen chat dikendalikan flag terpisah `CHAT_CONSUMER_ENABLED` agar
 * container app (yang skip cron) tetap mengonsumsi antrean chat, sedangkan
 * container worker (produsen cron) tidak ikut mengonsumsi.
 *
 * Aturan:
 *  - `CHAT_CONSUMER_ENABLED=false` → proses ini TIDAK membuat BullMQ Worker
 *    (dipakai container `worker`).
 *  - selain itu (unset/true) → konsumen aktif (container `app` & dev monolith).
 */
export function shouldRunChatConsumers(): boolean {
  return process.env.CHAT_CONSUMER_ENABLED !== 'false';
}

/**
 * R3 (quick-win efektivitas): kunci dedup BullMQ yang kanonis.
 * Hierarki: turnId (`tenant:provider:msgId`) → inboundMessageId →
 * incomingMessage.id → UUID acak. Tanpa fallback UUID, pesan tanpa id
 * bertabrakan di `job_<phone>_undefined` dan dibuang diam-diam sebagai
 * "duplikat". UUID mengorbankan dedup demi tak pernah membuang pesan sah.
 */
export function resolveQueueJobId(phone: string, payload: QueuePayload): string {
  const stable =
    payload.turnId || payload.inboundMessageId || payload.incomingMessage?.id;
  return `job_${phone}_${stable || randomUUID()}`;
}

export class QueueService {
  private redisEnabled: boolean = false;
  private redisClient: Redis | null = null;
  private redisInitPromise: Promise<boolean> | null = null;
  private bullQueues: Map<string, Queue> = new Map();
  private bullWorkers: Map<string, Worker> = new Map();
  private shardsCount: number = 5;

  // Pause/Resume state for WAHA disconnection resilience
  private isPaused: boolean = false;
  private pauseTimestamp: number | null = null;

  // In-Memory Queue Fallback properties
  private memoryQueues: Map<string, QueuePayload[]> = new Map();
  private memoryProcessing: Set<string> = new Set();
  // BullMQ in-flight per-phone guard (FIFO per customer, cegah salip saat typing delay)
  private bullProcessing: Set<string> = new Set();
  // Phase 4 (audit 6285743192813): penanda turn TERBARU per phone. Saat pesan
  // baru masuk ketika turn lama masih diproses (typing delay), turn lama
  // menjadi SUPERSEDED → `shouldAbort` membatalkan draf usang sebelum bubble
  // terkirim, antrean memproses pesan terbaru dengan konteks lengkap.
  private latestTurnByPhone: Map<string, string> = new Map();
  /** Batas entri LRU penanda turn terbaru (anti memory-leak proses panjang). */
  private static readonly MAX_LATEST_TURN_ENTRIES = 5000;


  constructor() {
    this.shardsCount = parseInt(process.env.QUEUE_SHARDS || '5', 10);
    this.initQueueSystem();
  }

  /**
   * Gerbang fail-fast (FOUNDATIONAL_HARDENING_PLAN_2026-09-13 G2):
   * bila QUEUE_REQUIRE_REDIS=true dan Redis tidak siap â†’ throw, boot dibatalkan.
   * Default (dev/test) false â†’ jalur in-memory tetap berjalan.
   */
  public async ensureRedisOrThrow(): Promise<void> {
    if (process.env.QUEUE_REQUIRE_REDIS !== 'true') {
      return;
    }
    const ready = this.redisInitPromise ? await this.redisInitPromise : this.redisEnabled;
    if (!ready) {
      throw new Error('FATAL_QUEUE_REDIS_REQUIRED');
    }
  }

  /**
   * FONDASIONAL (insiden balasan ganda 12/10/2026): kunci in-flight per nomor
   * TERDISTRIBUSI via Redis agar berlaku lintas kontainer app+worker — kunci
   * in-memory lama (`bullProcessing`) hanya terlihat di satu proses.
   * - Key tenant-aware: `lock:<tenantId>:<phone>` (anti-tabrakan lintas tenant).
   * - Nilai UUID pemilik + `NX EX 60`: hanya pemegang yang boleh melepas;
   *   TTL 60 dtk menutup jendela latensi ekstrem (insiden: 24,8 dtk).
   * - Redis gagal/offline → fallback guard in-memory (tidak pernah crash job).
   * - B ambigu dengan `turnRepository.claimForProcessing`: lock ini mencegah
   *   PROSES PARALEL, sedangkan claim DB mencegah RETRY ganda. Keduanya
   *   dipertahankan, tidak saling mengganti.
   * @returns 'redis' | 'memory' bila terkunci, 'busy' bila nomor sedang diproses.
   */
  public async acquirePhoneLock(lockKey: string, token: string, ttlSec = 60): Promise<'redis' | 'memory' | 'busy'> {
    if (this.redisEnabled && this.redisClient) {
      try {
        const res = await this.redisClient.set(lockKey, token, 'EX', ttlSec, 'NX');
        if (res === 'OK') return 'redis';
        return 'busy';
      } catch (err: any) {
        console.warn(`[QUEUE LOCK] Redis SET gagal (${err?.message}) — fallback guard in-memory.`);
      }
    }
    if (this.bullProcessing.has(lockKey)) return 'busy';
    this.bullProcessing.add(lockKey);
    return 'memory';
  }

  /**
   * Melepas kunci: bila `token` cocok (pemilik Redis) hapus atomik via Lua
   * banding-dan-hapus agar TIDAK menghapus lock pemilik lain yang lahir
   * setelah TTL kedaluwarsa. Guard in-memory selalu dibersihkan (idempoten).
   */
  public async releasePhoneLock(lockKey: string, token: string | null): Promise<void> {
    if (token && this.redisEnabled && this.redisClient) {
      try {
        await this.redisClient.eval(
          'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end',
          1,
          lockKey,
          token
        );
      } catch (_scErr2) {
        logBestEffortError('queue.kv_eval', _scErr2);
      }
    }
    this.bullProcessing.delete(lockKey);
  }

  /**
   * Menginisialisasi sistem antrian: mencoba menghubungkan ke Redis.
   * Jika gagal (offline), otomatis beralih ke Fallback In-Memory Queue.
   */
  private initQueueSystem(): void {
    if (process.env.DISABLE_REDIS === 'true') {
      this.redisEnabled = false;
      this.redisInitPromise = Promise.resolve(false);
      return;
    }
    // ISOLASI TEST (insiden replay 2026-12-14): di NODE_ENV=test, QueueService
    // DILARANG membuat koneksi Redis NYATA kecuali di-opt-in eksplisit lewat
    // QUEUE_TEST_REDIS=true. Tanpa ini, job test tertulis ke antrean bersama
    // (bull:message_queue_shard_*) dan bisa diproses ulang berbulan-bulan
    // kemudian oleh server dev/produksi sebagai pesan customer sungguhan.
    if (process.env.NODE_ENV === 'test' && process.env.QUEUE_TEST_REDIS !== 'true') {
      this.redisEnabled = false;
      this.redisInitPromise = Promise.resolve(false);
      return;
    }
    const host = process.env.REDIS_HOST || 'localhost';
    const port = parseInt(process.env.REDIS_PORT || '6379', 10);

    try {
      // Buat koneksi Redis dengan timeout cepat (3 detik) agar tidak menghambat startup saat offline
      this.redisClient = new Redis({
        host,
        port,
        maxRetriesPerRequest: null, // Diwajibkan oleh BullMQ
        connectTimeout: 3000,
        lazyConnect: true,
      });

      // Event listener untuk memantau pemutusan koneksi di runtime (Production Alerting)
      this.redisClient.on('error', (err) => {
        if (this.redisEnabled) {
          console.error(`\nðŸš¨ [CRITICAL ALERT] Redis connection lost/error at runtime! Entering In-Memory Message Queue Fallback Mode. Please check Redis server immediately. Error: ${err.message}`);
          this.redisEnabled = false;
        }
      });

      // Event listener untuk pemulihan koneksi saat Redis kambuh / reconnect di background
      this.redisClient.on('ready', () => {
        if (!this.redisEnabled) {
          console.log(`\nâš¡ [QUEUE] Redis connection restored/ready at ${host}:${port}. Restoring BullMQ mode...`);
          this.redisEnabled = true;
          if (this.bullQueues.size === 0) {
            this.initBullMQShards().catch((initErr) => logBestEffortError('queue.init_shards', initErr));
          }
        }
      });

      this.redisInitPromise = this.redisClient.connect()
        .then(() => {
          console.log(`\nâš¡ [QUEUE] Successfully connected to Redis at ${host}:${port}. Initializing sharded BullMQ...`);
          this.redisEnabled = true;
          if (this.bullQueues.size === 0) {
            this.initBullMQShards().catch((initErr) => logBestEffortError('queue.init_shards', initErr));
          }
          return true;
        })
        .catch((err) => {
          console.error(`\nðŸš¨ [CRITICAL ALERT] Redis connection failed during startup: ${err.message}. Entering In-Memory Message Queue Fallback Mode. Please check Redis server immediately.`);
          this.redisEnabled = false;
          return false;
        });
    } catch (e: any) {
      console.error(`\nðŸš¨ [CRITICAL ALERT] Could not initialize Redis client: ${e.message}. Entering In-Memory Message Queue Fallback Mode. Please check Redis server immediately.`);
      this.redisEnabled = false;
    }
  }

  /**
   * Menginisialisasi shard queues & workers BullMQ.
   * worker memiliki concurrency = 1 per shard untuk menjamin FIFO/sekuensial per customer.
   */
  private async initBullMQShards(): Promise<void> {
    const host = process.env.REDIS_HOST || 'localhost';
    const port = parseInt(process.env.REDIS_PORT || '6379', 10);

    const defaultJobOptions = {
      attempts: 3,
      backoff: {
        type: 'exponential' as const,
        delay: 2000,
      },
      removeOnComplete: {
        age: 3600, // Simpan histori job sukses max 1 jam
        count: 1000, // atau max 1000 entri
      },
      removeOnFail: {
        age: 86400, // Simpan histori job gagal max 24 jam untuk audit
        count: 5000,
      },
    };

    for (let i = 0; i < this.shardsCount; i++) {
      const queueName = `message_queue_shard_${i}`;
      
      const connection = new Redis({
        host,
        port,
        maxRetriesPerRequest: null,
      });

      // 1. Buat Queue dengan defaultJobOptions (produsen — SELALU dibuat di
      // semua proses agar cron worker tetap bisa enqueue pesan terjadwal).
      const queue = new Queue(queueName, { connection, defaultJobOptions });
      this.bullQueues.set(queueName, queue);

      // FONDASIONAL (insiden kebocoran worker 12/10/2026): dedicated background
      // worker DILARANG mengonsumsi antrean chat WhatsApp — hanya proses app
      // yang boleh memproses pesan masuk. Queue produsen di atas tetap dibuat
      // agar cron/sweep di worker tetap bisa enqueue; yang di-skip HANYA
      // pembuatan Worker (konsumen) di bawah ini.
      if (!shouldRunChatConsumers()) {
        continue;
      }

      // PEMBERSIHAN DEV (WAHA_MOCK=true): antrean BullMQ lokal tidak boleh
      // menyimpan job lama — saat monitor WAHA me-resume antrean, job sisa
      // test akan diproses sebagai pesan nyata (insiden replay 2026-12-14).
      // Kuras antrean SEBELUM worker shard ini mulai mengonsumsi.
      if (process.env.WAHA_MOCK === 'true') {
        try {
          await queue.drain(true);
          await queue.clean(0, 0, 'completed');
          await queue.clean(0, 0, 'failed');
          console.warn(`[QUEUE DEV] WAHA_MOCK=true: antrean ${queueName} dibersihkan saat boot untuk mencegah replay job lama.`);
        } catch (purgeErr) {
          logBestEffortError('queue.mock_boot_purge', purgeErr, { queueName });
        }
      }

      // 2. Buat Worker dengan concurrency = 1 (proses pesan berurutan per antrian)
      const worker = new Worker(
        queueName,
        async (job: Job<QueuePayload>) => {
          // GERBANG UMUR JOB (insiden replay 2026-12-14): job yang sudah
          // kedaluwarsa (mis. sisa test berbulan-bulan di Redis) DIBUANG di
          // sini — tidak dilempar (agar tidak di-retry) dan tidak dibalas ke
          // customer. Job terjadwal memakai waktu jadwalnya
          // (timestamp + delay), bukan waktu enqueue.
          const scheduledAt = job.timestamp + ((job.opts?.delay as number) || 0);
          if (isQueueJobStale(scheduledAt)) {
            const ageHours = Math.round(((Date.now() - scheduledAt) / 3600000) * 10) / 10;
            console.warn(`[QUEUE SKIP STALE] Job ${job.id} shard ${i} berumur ${ageHours} jam (batas ${Math.round(resolveQueueJobMaxAgeMs() / 3600000)} jam) — dibuang tanpa diproses.`);
            return;
          }

          const phoneKey = job.data?.phone || job.data?.customerId || 'unknown';
          const tenantForLock = (job.data as any)?.tenantId || DEFAULT_TENANT_ID;
          const lockKey = `lock:${tenantForLock}:${phoneKey}`;
          const lockToken = randomUUID();
          const lockKind = await this.acquirePhoneLock(lockKey, lockToken);
          if (lockKind === 'busy') {
            console.warn(`[QUEUE BullMQ - Shard ${i}] In-flight lock active for ${hashPiiPhone(phoneKey)}, re-queueing job ${job.id} dengan delay.`);
            // Throw agar BullMQ retry dengan backoff, FIFO tetap terjaga via concurrency 1 + retry
            throw new Error(`In-flight lock: phone ${hashPiiPhone(phoneKey)} masih diproses`);
          }
          try {
            const ctx = await this.resolveFreshContext(job.data);
            if (!ctx) return;

            // RACE CONDITION GUARD: Jika percakapan sudah di-takeover CS (is_human_handling = true),
            // batalkan eksekusi antrian bot agar tidak menimpa/bocor ke chat CS!
            if (ctx.conversation?.is_human_handling) {
              console.log(`[QUEUE ABORT] Conversation ${ctx.conversation.id} (customer: ${hashPiiPhone(ctx.customer.phone)}) is in HUMAN_HANDLING mode. Dropping queued bot reply.`);
              return;
            }

            // EMERGENCY KILL-SWITCH GUARD: Jika cut-off outbound aktif, jangan proses balasan bot
            const { whatsappProviderService } = await import('./whatsapp-provider.service');
            const isCutOff = await whatsappProviderService.isOutboundCutOff(ctx.tenantId);
            if (isCutOff) {
              console.log(`[QUEUE CUT-OFF] Outbound Cut-Off is ACTIVE for tenant ${ctx.tenantId}. Dropping queued bot reply for customer: ${hashPiiPhone(ctx.customer.phone)}.`);
              return;
            }

            console.log(`[QUEUE BullMQ - Shard ${i}] Processing message for customer: ${hashPiiPhone(ctx.customer.phone)} (Tenant: ${ctx.tenantId})`);
            // Stage 5 Fase 2: claim atomik turn (RECEIVEDâ†’PROCESSING). Bila turn
            // sudah diproses (RESPONSE_READY/DELIVERED), lewati agar retry tidak
            // memproses ulang. Fail-open bila tracking tak tersedia.
            try {
              const { turnRepository } = await import('../repositories/turn.repository');
              const claimable = await turnRepository.claimForProcessing({
                tenantId: ctx.tenantId || DEFAULT_TENANT_ID, provider: job.data?.provider || 'WAHA', inboundMessageId: job.data?.inboundMessageId || '',
              });
              if (!claimable) {
                console.log(`[QUEUE TURN SKIP] Turn ${job.data?.turnId} sudah diproses â€” lewati retry.`);
                return;
              }
            } catch (claimErr) {
              logBestEffortError('queue.claim_turn', claimErr, { turnId: job.data?.turnId });
            }
            await contextStorage.run(
              {
                correlationId: job.data?.correlationId,
                turnId: job.data?.turnId,
                provider: job.data?.provider,
                inboundMessageId: job.data?.inboundMessageId,
                phone: ctx.customer.phone,
              },
              async () => {
                await stateMachine.processMessage(ctx);
              }
            );
            // Stage 5 Fase 2: tandai turn selesai diproses (best-effort).
            try {
              const { turnRepository } = await import('../repositories/turn.repository');
              await turnRepository.markStatus({ tenantId: ctx.tenantId || DEFAULT_TENANT_ID, provider: job.data?.provider || 'WAHA', inboundMessageId: job.data?.inboundMessageId || '', status: 'RESPONSE_READY' });
            } catch (markErr) {
              logBestEffortError('queue.mark_turn_ready', markErr, { turnId: job.data?.turnId });
            }
          } catch (err: any) {
            console.error(`[QUEUE BullMQ - Shard ${i}] Exception during processMessage for job ${job.id}:`, err.message);
            throw err; // Throw agar BullMQ mencatat attempt gagal dan menjalankan retry backoff
          } finally {
            await this.releasePhoneLock(lockKey, lockKind === 'redis' ? lockToken : null);
          }
        },
        {
          connection,
          concurrency: 1, // Penting: Menjamin satu pesan diproses satu per satu per antrian
        }
      );

      worker.on('failed', async (job, err) => {
        const phone = job?.data?.phone || job?.data?.customerId || 'unknown';
        const sanitizedPhone = hashPiiPhone(phone);
        console.error(`[QUEUE BullMQ - Shard ${i}] Job ${job?.id} failed for ${sanitizedPhone} (attempt ${job?.attemptsMade}):`, err.message);

        // Jika sudah mencapai batas attempts (final failure), kirimkan critical alert
        if (job && job.attemptsMade >= (job.opts?.attempts || 1)) {
          console.error(`ðŸš¨ [QUEUE BullMQ - Shard ${i}] Job ${job.id} PERMANENTLY FAILED after ${job.attemptsMade} attempts.`);
          try {
            const { alertService, AlertType, AlertSeverity } = await import('./alert.service');
            await alertService.notifyAlert({
              type: AlertType.QUEUE_JOB_FAILED,
              severity: AlertSeverity.CRITICAL,
              message: `[QUEUE JOB FAILED] Job ${job.id} (customer: ${sanitizedPhone}) permanently failed after max retries: ${err.message}`,
              metadata: { tenantId: job.data?.tenantId, customerId: job.data?.customerId, phone: sanitizedPhone, error: err.message },
            });
          } catch (alertErr: any) {
            console.error('[QUEUE ALERT ERROR] Gagal mengirimkan alert queue failed:', alertErr.message);
          }
        }
      });

      this.bullWorkers.set(queueName, worker);
    }
    if (process.env.SEPARATE_WORKER === 'true' && !shouldRunChatConsumers()) {
      console.log('[QUEUE] Shard queues initialized (PRODUSEN SAJA - konsumen chat di container app).');
    } else {
      console.log('[QUEUE] BullMQ shards initialized successfully.');
    }
  }

  /**
   * Menghitung shard antrian berdasarkan hash dari nomor HP customer (Public untuk testing)
   */
  public getShardQueueName(phone: string): string {
    let hash = 0;
    for (let i = 0; i < phone.length; i++) {
      hash = (hash << 5) - hash + phone.charCodeAt(i);
      hash |= 0; // Ubah ke integer 32bit
    }
    const shardIndex = Math.abs(hash) % this.shardsCount;
    return `message_queue_shard_${shardIndex}`;
  }

  /**
   * Menambahkan pesan masuk ke dalam antrian pemrosesan
   * Phase 4: tandai turn TERBARU untuk sebuah phone. Dipanggil setiap enqueue,
   * sehingga turn yang sedang diproses bisa dideteksi "usang" bila pesan lebih
   * baru sudah masuk antrean. Map DIBATASI (LRU sederhana) agar memori tidak
   * tumbuh tanpa batas pada proses berumur panjang.
   */
  public markLatestTurn(phone: string, turnId?: string): void {
    if (!phone || !turnId) return;
    // LRU sederhana: sentuh-ulang memindah ke akhir; buang yang tertua bila penuh.
    if (this.latestTurnByPhone.has(phone)) this.latestTurnByPhone.delete(phone);
    this.latestTurnByPhone.set(phone, turnId);
    while (this.latestTurnByPhone.size > QueueService.MAX_LATEST_TURN_ENTRIES) {
      const oldest = this.latestTurnByPhone.keys().next().value;
      if (oldest === undefined) break;
      this.latestTurnByPhone.delete(oldest);
    }
  }

  /**
   * Phase 4: true bila turn saat ini sudah disalip pesan yang lebih baru
   * (dipakai `shouldAbort` di state machine untuk membatalkan draf usang).
   */
  public isTurnSuperseded(phone: string, turnId?: string): boolean {
    if (!phone || !turnId) return false;
    const latest = this.latestTurnByPhone.get(phone);
    return Boolean(latest && latest !== turnId);
  }

  public async enqueueMessage(payload: QueuePayload): Promise<void> {
    const phone = payload.phone || payload.customerId;
    // Cap waktu enqueue untuk gerbang umur job jalur memori (caller yang sudah
    // mengisi enqueuedAt dipertahankan — dipakai payload hasil replay/restore).
    payload.enqueuedAt ??= Date.now();
    // Phase 4: catat turn terbaru SEBELUM proses, agar turn in-flight tahu ia usang.
    this.markLatestTurn(phone, payload.turnId);

    if (this.redisEnabled) {
      try {
        const queueName = this.getShardQueueName(phone);
        const queue = this.bullQueues.get(queueName);
        if (queue) {
          // Enqueue ke BullMQ
          await queue.add('process_message', payload, {
            // Cegah eksekusi ganda jika pesan identik masuk cepat (optional deduplication)
            jobId: resolveQueueJobId(phone, payload),
          });
          return;
        }
      } catch (err) {
        // FONDASIONAL (audit arsitektur Fase 1.1): kegagalan enqueue SATU pesan
        // (mis. hiccup Redis sesaat) TIDAK boleh mematikan Redis secara permanen.
        // Dulu `this.redisEnabled = false` di sini menyebabkan SELURUH pesan
        // berikutnya jatuh ke in-memory queue tanpa pemulihan (sticky downgrade),
        // sehingga antrean tidak lagi persisten dan hilang saat container restart.
        // Flag koneksi HANYA diubah oleh event on('error')/on('ready') di
        // initQueueSystem(); di sini cukup fallback in-memory untuk pesan ini saja.
        console.warn(`[QUEUE WARN] Enqueue BullMQ gagal 1x (fallback in-memory untuk pesan ini saja, Redis flag tetap aktif). Error: ${(err as Error).message}`);
        this.enqueueInMemory(phone, payload);
        return;
      }
    }

    // Fallback log jika masuk antrian memori (termasuk warning jika di production)
    console.warn(`[QUEUE WARNING] Redis is offline. Enqueuing message for customer ${phone} into In-Memory Queue.`);
    this.enqueueInMemory(phone, payload);
  }

  /**
   * Penanganan Antrian di Memori (Bebas Redis)
   */
  private enqueueInMemory(phone: string, payload: QueuePayload): void {
    if (!this.memoryQueues.has(phone)) {
      this.memoryQueues.set(phone, []);
    }

    const queue = this.memoryQueues.get(phone)!;
    queue.push(payload);

    // Pause-gate FONDASIONAL (WAHA disconnect resilience): saat antrian
    // di-pause, pesan WAJIB ditahan di memori — BUKAN langsung diproses.
    // Tanpa ini, jalur fallback in-memory mengabaikan `isPaused` sehingga
    // balasan bot tetap terkirim saat WAHA mati (pesan hilang / duplikat).
    if (!this.isPaused) {
      this.processNextInMemory(phone);
    }
  }

  private async processNextInMemory(phone: string): Promise<void> {
    // Pause-gate: jangan proses apa pun selama antrian dijeda. Pesan tetap
    // tersimpan di `memoryQueues` dan akan dikuras saat `resumeQueue()`.
    if (this.isPaused) {
      return;
    }
    // Jika sedang memproses pesan untuk nomor ini, tunggu giliran berikutnya
    if (this.memoryProcessing.has(phone)) {
      return;
    }

    const queue = this.memoryQueues.get(phone);
    if (!queue || queue.length === 0) {
      return;
    }

    this.memoryProcessing.add(phone);
    const payload = queue.shift()!;

    try {
      // GERBANG UMUR JOB (jalur memori): payload yang tertunda terlalu lama
      // (mis. ditahan selama antrean pause berhari-hari) dibuang, bukan
      // diproses. Blok `finally` tetap membersihkan lock dan melanjutkan
      // pesan berikutnya.
      if (isQueueJobStale(payload.enqueuedAt)) {
        const ageHours = Math.round(((Date.now() - (payload.enqueuedAt as number)) / 3600000) * 10) / 10;
        console.warn(`[QUEUE SKIP STALE] Pesan memori untuk ${hashPiiPhone(phone)} berumur ${ageHours} jam (batas ${Math.round(resolveQueueJobMaxAgeMs() / 3600000)} jam) — dibuang tanpa diproses.`);
        return;
      }

      const ctx = await this.resolveFreshContext(payload);
      if (!ctx) {
        this.memoryProcessing.delete(phone);
        this.processNextInMemory(phone);
        return;
      }

      // RACE CONDITION GUARD: Jika percakapan sudah di-takeover CS (is_human_handling = true),
      // batalkan eksekusi antrian bot agar tidak menimpa/bocor ke chat CS!
      if (ctx.conversation?.is_human_handling) {
        console.log(`[QUEUE ABORT] Conversation ${ctx.conversation.id} (customer: ${phone}) is in HUMAN_HANDLING mode. Dropping in-memory queued bot reply.`);
        return;
      }

      // EMERGENCY KILL-SWITCH GUARD: Jika cut-off outbound aktif, jangan proses balasan bot
      const { whatsappProviderService } = await import('./whatsapp-provider.service');
      const isCutOff = await whatsappProviderService.isOutboundCutOff(ctx.tenantId);
      if (isCutOff) {
        console.log(`[QUEUE CUT-OFF] Outbound Cut-Off is ACTIVE for tenant ${ctx.tenantId}. Dropping in-memory queued bot reply for customer: ${phone}.`);
        return;
      }

      console.log(`[QUEUE Memory-Fallback] Processing message for customer: ${ctx.customer.phone} (Tenant: ${ctx.tenantId}, Queue depth: ${queue.length})`);
      // Stage 5 Fase 2: claim atomik turn (fail-open).
      try {
        const { turnRepository } = await import('../repositories/turn.repository');
        const claimable = await turnRepository.claimForProcessing({
          tenantId: ctx.tenantId || DEFAULT_TENANT_ID, provider: payload?.provider || 'WAHA', inboundMessageId: payload?.inboundMessageId || '',
        });
        if (!claimable) {
          console.log(`[QUEUE TURN SKIP] Turn ${payload?.turnId} sudah diproses â€” lewati.`);
          return;
        }
      } catch (claimErr) {
        logBestEffortError('queue.memory_claim_turn', claimErr, { turnId: payload?.turnId });
      }
      await contextStorage.run(
        {
          correlationId: payload?.correlationId,
          turnId: payload?.turnId,
          provider: payload?.provider,
          inboundMessageId: payload?.inboundMessageId,
          phone: ctx.customer.phone,
        },
        async () => {
          await stateMachine.processMessage(ctx);
        }
      );
      try {
        const { turnRepository } = await import('../repositories/turn.repository');
        await turnRepository.markStatus({ tenantId: ctx.tenantId || DEFAULT_TENANT_ID, provider: payload?.provider || 'WAHA', inboundMessageId: payload?.inboundMessageId || '', status: 'RESPONSE_READY' });
      } catch (markErr) {
        logBestEffortError('queue.memory_mark_turn_ready', markErr, { turnId: payload?.turnId });
      }
    } catch (e: any) {
      console.error(`[QUEUE Memory-Fallback ERROR] Failed processing message for ${phone}:`, e.message);
      const attempts = ((payload as any)._memoryAttempts || 0) + 1;
      (payload as any)._memoryAttempts = attempts;
      if (attempts <= 2) {
        const backoffMs = 1000 * attempts;
        console.warn(`[QUEUE RETRY] Re-queue ${phone} attempt ${attempts}/2 backoff ${backoffMs}ms`);
        // flag retry pending — finally akan skip cleanup, biarkan timeout yang lanjutkan
        (payload as any)._retryPending = true;
        setTimeout(() => {
          (payload as any)._retryPending = false;
          const q = this.memoryQueues.get(phone) || [];
          q.unshift(payload as any);
          this.memoryQueues.set(phone, q);
          this.memoryProcessing.delete(phone);
          this.processNextInMemory(phone);
        }, backoffMs);
      } else {
        // Dead-letter: max retries exceeded → alert
        console.error(`[QUEUE DEAD-LETTER] ${phone} tenant=${(payload as any).tenantId || '-'} permanently failed after ${attempts} attempts: ${e.message}`);
        try {
          const { alertService, AlertType, AlertSeverity } = await import('./alert.service');
          await alertService.notifyAlert({
            type: AlertType.QUEUE_JOB_FAILED,
            severity: AlertSeverity.CRITICAL,
            message: `[QUEUE DEAD-LETTER] In-memory ${phone} failed after ${attempts} attempts: ${e.message}`,
            metadata: { tenantId: (payload as any).tenantId, phone: hashPiiPhone(phone), error: e.message, attempts },
          });
        } catch (_scErr3) { logBestEffortError('queue.alert_notify', _scErr3); }
      }
    } finally {
      const isRetryPending = (payload as any)._retryPending === true;
      if (isRetryPending) return;
      this.memoryProcessing.delete(phone);
      this.processNextInMemory(phone);
    }
  }

  /**
   * Re-fetch fresh customer & conversation dari DB (dengan fallback memory store) tepat
   * sebelum memproses job â€” mencegah race condition / stale state saat pesan beruntun
   * masuk dalam waktu singkat. Payload queue hanya membawa identifier; snapshot lama
   * TIDAK dipakai sebagai last resort karena justru melanggengkan bug.
   * Mengembalikan null jika customer tidak bisa di-resolve â†’ job di-skip + di-log.
   */
  private async resolveFreshContext(payload: QueuePayload): Promise<StateHandlerContext | null> {
    const { tenantId, customerId, phone, incomingMessage } = payload;

    let customer = await customerService.getCustomerById(customerId, tenantId);
    if (!customer && phone) {
      customer = await customerService.getOrCreateCustomer(phone, undefined, tenantId);
    }
    if (!customer) {
      console.error(`[QUEUE SKIP] Customer ${customerId} tidak ditemukan untuk tenant ${tenantId}. Job dibuang.`);
      return null;
    }

    const conversation = await conversationService.getOrCreateConversation(customer.id, tenantId);

    return { tenantId, customer, conversation, incomingMessage };
  }

  /**
   * Memaksa penutupan koneksi Redis untuk simulasi fallback/disconnection dalam test
   */
  public async forceDisconnectRedis(): Promise<void> {
    if (this.redisClient) {
      await this.redisClient.disconnect();
    }
    this.redisEnabled = false;
    console.warn('âš ï¸ [QUEUE TEST] Redis connection has been forced offline.');
  }

  /**
   * Menghentikan sementara antrian pemrosesan saat WAHA terputus (DISCONNECTED/STOPPED).
   * Notifikasi otomatis dikirim via AlertService.
   */
  public async pauseQueue(): Promise<void> {
    if (this.isPaused) return;

    this.isPaused = true;
    this.pauseTimestamp = Date.now();

    for (const queue of this.bullQueues.values()) {
      await queue.pause().catch((_scErr1) => logBestEffortError('queue.best_effort', _scErr1));
    }

    const { alertService, AlertType, AlertSeverity } = await import('./alert.service');
    await alertService.notifyAlert({
      type: AlertType.WAHA_DISCONNECTED,
      severity: AlertSeverity.CRITICAL,
      message: 'WAHA session disconnected or stopped. Outbound message queue PAUSED to prevent lost messages.',
    });

    console.warn('âš ï¸ [QUEUE PAUSED] Message processing paused due to WAHA disconnection.');
  }

  /**
   * Melanjutkan kembali antrian pemrosesan saat WAHA terhubung kembali (WORKING/CONNECTED).
   */
  public async resumeQueue(): Promise<void> {
    if (!this.isPaused) return;

    this.isPaused = false;
    this.pauseTimestamp = null;

    for (const queue of this.bullQueues.values()) {
      await queue.resume().catch((_scErr1) => logBestEffortError('queue.best_effort', _scErr1));
    }

    // Kuras antrian in-memory yang tertahan selama jeda (WAHA offline fallback).
    // Tanpa ini, pesan yang masuk saat paused TIDAK pernah diproses meski
    // koneksi sudah pulih.
    for (const phone of this.memoryQueues.keys()) {
      this.processNextInMemory(phone);
    }

    const { alertService, AlertType, AlertSeverity } = await import('./alert.service');
    await alertService.notifyAlert({
      type: AlertType.WAHA_DISCONNECTED,
      severity: AlertSeverity.INFO,
      message: 'WAHA session reconnected. Resuming outbound message queue processing.',
    });

    console.log('âš¡ [QUEUE RESUMED] Message processing resumed after WAHA reconnection.');
  }

  public isQueuePaused(): boolean {
    return this.isPaused;
  }

  /**
   * Mengevaluasi apakah job peka waktu (misal Reminder H-1) sudah kedaluwarsa (> 6 jam pasca downtime).
   * Jika > 6 jam: kembalikan true (diberi status SKIPPED_EXPIRED). Jika <= 6 jam: kembalikan false.
   */
  public isJobExpired(scheduledTime: Date | number, isTimeSensitive = false): boolean {
    if (!isTimeSensitive) return false;
    const scheduledMs = typeof scheduledTime === 'number' ? scheduledTime : scheduledTime.getTime();
    const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
    return Date.now() - scheduledMs > SIX_HOURS_MS;
  }

  /**
   * Helper untuk menutup seluruh koneksi queue/worker (dipakai saat shutdown server)
   */
  public async close(): Promise<void> {
    for (const [name, queue] of this.bullQueues.entries()) {
      await queue.close();
    }
    for (const [name, worker] of this.bullWorkers.entries()) {
      await worker.close();
    }
    if (this.redisClient && this.redisClient.status !== 'end') {
      await this.redisClient.quit().catch(() => { /* safe-catch-ok: best-effort resource/handle/stream cleanup or lock continuation */ });
    }
    this.redisEnabled = false;
    console.log('[QUEUE] All BullMQ and Redis connections closed.');
  }

  /**
   * Mengecek apakah Redis saat ini aktif
   */
  public isRedisEnabled(): boolean {
    return this.redisEnabled;
  }

  /**
   * Ping server Redis untuk readiness probe
   */
  public async pingRedis(): Promise<boolean> {
    if (!this.redisEnabled || !this.redisClient) return false;
    try {
      const res = await this.redisClient.ping();
      return res === 'PONG';
    } catch {
      return false;
    }
  }
}

export const queueService = new QueueService();

