import { prisma } from '../db/client';
import { wahaClient } from '../integrations/waha/client';
import { resolveGatewayForTenant, getWahaClientForTenant } from '../integrations/whatsapp/factory';
import { DEFAULT_TENANT_ID } from '../config/tenant';
import { buildWahaWebhookHeaders } from '../config/waha-webhook-auth';
import { logBestEffortError } from '../utils/safe-catch';

export interface ProviderQrData {
  provider: 'WAHA';
  sessionId: string;
  status: string;
  qr: { mimetype: string; data: string } | null;
  qrExpiresInMs: number | null;
  message: string;
  /**
   * Hasil verifikasi setelah perintah putus dikirim. `false` = WAHA masih
   * melaporkan session aktif (STOP/scan QR/FAILED), jadi route WAJIB menolak
   * mengklaim sukses. Hanya diisi oleh disconnectSessionForTenant.
   */
  disconnected?: boolean;
  /** `false` = status akhir tidak bisa dibaca (WAHA tidak terjangkau). */
  verified?: boolean;
}

/**
 * Status WAHA yang berarti session MASIH ADA / belum benar-benar terputus.
 * Selama status ada di daftar ini, "Putuskan Koneksi" tidak boleh dilaporkan sukses.
 */
const WAHA_STATUS_STILL_ACTIVE = [
  'WORKING',
  'SCAN_QR_CODE',
  'STARTING',
  'AUTHENTICATING',
  'STOPPING',
  'FAILED',
  'UNKNOWN',
];

/**
 * Status WAHA selain SCAN_QR_CODE/WORKING yang berarti QR tidak tersedia.
 * UI tidak boleh berasumsi QR selalu ada — QR hanya muncul saat status === 'SCAN_QR_CODE'.
 */
export const WAHA_STATUS_WITHOUT_QR = ['FAILED', 'STOPPED', 'STOPPING', 'DISCONNECTED', 'UNKNOWN', 'STARTING', 'AUTHENTICATING'];

/**
 * Service tenant-aware untuk koneksi WhatsApp provider via QR.
 * Mengambil session id per-tenant (tenant.waha_session_id) dengan fallback env WAHA_SESSION
 * saat DB tidak tersedia (sesuai pola degrade service lain).
 */
export class WhatsappProviderService {
  private static readonly CUTOFF_TTL_MS = 5000;
  private cutoffCache: Map<string, { value: boolean; expiresAt: number }> = new Map();

  /**
   * Mengecek apakah aliran outbound WAHA internal sedang diputus (Emergency Cut-Off aktif).
   */
  public async isOutboundCutOff(tenantId: string = DEFAULT_TENANT_ID): Promise<boolean> {
    const cached = this.cutoffCache.get(tenantId);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.value;
    }

    try {
      const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
      const isCutOff = Boolean((tenant as any)?.waha_outbound_cutoff);
      this.cutoffCache.set(tenantId, { value: isCutOff, expiresAt: Date.now() + WhatsappProviderService.CUTOFF_TTL_MS });
      return isCutOff;
    } catch (err: any) {
      console.warn(`[WhatsAppProvider] DB tidak tersedia untuk cek cut-off, fallback cache: ${err.message}`);
    }

    return cached?.value ?? false;
  }

  /**
   * Cek instan synchronous dari memory cache.
   */
  public isOutboundCutOffSync(tenantId: string = DEFAULT_TENANT_ID): boolean {
    return this.cutoffCache.get(tenantId)?.value ?? false;
  }

  /**
   * Mengubah status cut-off outbound internal WAHA per-tenant.
   */
  public async setOutboundCutOff(tenantId: string = DEFAULT_TENANT_ID, cutoff: boolean): Promise<boolean> {
    this.cutoffCache.set(tenantId, { value: cutoff, expiresAt: Date.now() + WhatsappProviderService.CUTOFF_TTL_MS });

    try {
      await prisma.tenant.update({
        where: { id: tenantId },
        data: { waha_outbound_cutoff: cutoff } as any,
      });
    } catch (err: any) {
      console.warn(`[WhatsAppProvider] Gagal persist status cut-off ke DB: ${err.message}`);
    }

    console.log(`[WhatsAppProvider] WAHA Outbound Cut-Off for tenant '${tenantId}' is now: ${cutoff ? 'CUT-OFF (DISCONNECTED)' : 'CONNECTED (NORMAL)'}`);
    return cutoff;
  }

  private async resolveSessionId(tenantId: string): Promise<string> {
    try {
      const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
      if (tenant?.waha_session_id) {
        return tenant.waha_session_id;
      }
    } catch (err: any) {
      console.warn(`[WhatsAppProvider] DB tidak tersedia, fallback ke WAHA_SESSION env: ${err.message}`);
    }
    return process.env.WAHA_SESSION || 'default';
  }

  /**
   * AUDIT FASE 3 (K-03): seam publik untuk membaca session WAHA milik tenant.
   * Dipakai sync history agar TIDAK memakai session global lintas tenant.
   */
  public async getSessionIdForTenant(tenantId: string): Promise<string> {
    return this.resolveSessionId(tenantId);
  }

  /**
   * Status sesi WAHA per tenant untuk gate pengiriman.
   * `null` hanya terjadi bila resolusi sesi/adapter melempar exception tak
   * terduga → pemanggil JANGAN memblokir (fail-open).
   * WAHA tak terjangkau TIDAK menghasilkan `null`: `wahaClient.getSessionStatus`
   * menelan error HTTP dan mengembalikan `'DISCONNECTED'`, yang oleh gate
   * pengiriman diperlakukan sebagai status non-`WORKING` → DIBLOKIR
   * (perilaku yang diinginkan, bukan fail-open).
   */
  public async getSessionStatusForTenant(tenantId: string = DEFAULT_TENANT_ID): Promise<string | null> {
    try {
      const sessionId = await this.resolveSessionId(tenantId);
      return await wahaClient.getSessionStatus(sessionId);
    } catch {
      return null;
    }
  }

  /**
   * Provider aktif tenant (`WAHA`/`WABA`) via gateway factory kanonis.
   * Seam layanan agar route admin tidak mengimpor integrasi langsung.
   */
  public async getActiveProviderTypeForTenant(tenantId: string = DEFAULT_TENANT_ID): Promise<'WAHA' | 'WABA'> {
    return (await resolveGatewayForTenant(tenantId)).providerType as 'WAHA' | 'WABA';
  }

  private statusMessage(status: string): string {
    switch (status) {
      case 'FAILED':
        return 'Session WAHA gagal (FAILED). Periksa log WAHA dan restart session sebelum memindai QR.';
      case 'STOPPED':
        return 'Session WAHA belum berjalan (STOPPED). Mulai session terlebih dahulu untuk memunculkan QR.';
      case 'STOPPING':
        return 'Session WAHA sedang berhenti (STOPPING). Tunggu beberapa saat lalu coba lagi.';
      case 'STARTING':
        return 'Session WAHA sedang memulai (STARTING). QR akan muncul sebentar lagi.';
      case 'AUTHENTICATING':
        return 'Session WAHA sedang mengautentikasi (AUTHENTICATING).';
      case 'DISCONNECTED':
        return 'Server WAHA tidak dapat dijangkau (DISCONNECTED). Pastikan WAHA berjalan dan terhubung.';
      case 'WORKING':
        return 'Session WAHA aktif dan terhubung (WORKING).';
      default:
        return `Status session WAHA saat ini: ${status || 'UNKNOWN'}.`;
    }
  }

  /**
   * Mengambil status + QR (jika tersedia) untuk session tenant.
   * Read-only — tidak memulai session otomatis (idempotent untuk polling UI).
   * Skenario status non-QR (FAILED/STOPPED/DISCONNECTED/dll) → qr: null + pesan yang bisa di-render UI.
   */
  public async getQrForTenant(tenantId: string = DEFAULT_TENANT_ID): Promise<ProviderQrData> {
    const sessionId = await this.resolveSessionId(tenantId);

    let status: string;
    try {
      status = await wahaClient.getSessionStatus(sessionId);
    } catch (err: any) {
      status = 'DISCONNECTED';
    }

    if (status === 'SCAN_QR_CODE') {
      const qr = await wahaClient.getAuthQr(sessionId);
      if (!qr) {
        return {
          provider: 'WAHA',
          sessionId,
          status,
          qr: null,
          qrExpiresInMs: null,
          message: 'QR sedang tidak tersedia. Coba lagi dalam beberapa detik.',
        };
      }
      return {
        provider: 'WAHA',
        sessionId,
        status,
        qr,
        qrExpiresInMs: 20000,
        message: 'Pindai QR ini untuk menghubungkan session WhatsApp.',
      };
    }

    // WORKING dan semua status non-QR → qr: null (UI jangan menampilkan QR palsu)
    return {
      provider: 'WAHA',
      sessionId,
      status,
      qr: null,
      qrExpiresInMs: null,
      message: this.statusMessage(status),
    };
  }

  /**
   * Memulai session WAHA per-tenant secara eksplisit (POST .../session/start).
   * Dipakai tombol "Mulai session" di UI saat status STOPPED/STOPPING.
   */
  public async startSessionForTenant(tenantId: string = DEFAULT_TENANT_ID): Promise<ProviderQrData> {
    const sessionId = await this.resolveSessionId(tenantId);

    // Buat session baru di WAHA jika session belum pernah dibuat / baru saja di-disconnect
    try {
      const existing = await wahaClient.getSession(sessionId);
      if (!existing) {
        const config = this.buildDefaultSessionConfig(tenantId);
        await wahaClient.createSession(sessionId, config);
      }
    } catch (err) {
      logBestEffortError('whatsapp_provider.best_effort', err);
    }

    const startResult = await wahaClient.startSession(sessionId);
    let status: string;
    try {
      status = await wahaClient.getSessionStatus(sessionId);
    } catch (err: any) {
      status = 'DISCONNECTED';
    }

    if (startResult === 'FAILED' && status !== 'SCAN_QR_CODE' && status !== 'WORKING') {
      return {
        provider: 'WAHA',
        sessionId,
        status,
        qr: null,
        qrExpiresInMs: null,
        message: 'Gagal memulai session WAHA. Periksa log WAHA atau klik Reset & Scan Ulang.',
      };
    }

    return this.getQrForTenant(tenantId);
  }

  /**
   * Membangun config default untuk session WAHA yang baru dibuat.
   * Webhook URL diambil dari env (per-tenant via env injection / infra), bukan di-hardcode.
   * Tidak dipakai bila session lama masih punya config (webhook dipertahankan).
   *
   * S-015: header webhook memakai secret TURUNAN per tenant + `X-Tenant-Id`,
   * bukan satu `WAHA_WEBHOOK_SECRET` global untuk semua session.
   */
  private buildDefaultSessionConfig(tenantId: string = DEFAULT_TENANT_ID): any {
    const defaultUrl = process.env.NODE_ENV === 'production' ? 'http://app:3000/webhook' : 'http://host.docker.internal:3000/webhook';
    const webhookUrl = process.env.WAHA_WEBHOOK_URL || defaultUrl;
    const secret = process.env.WAHA_WEBHOOK_SECRET || '';
    const webhook: any = {
      url: webhookUrl,
      events: [
        'session.status',
        'message',
        'message.any',
        'message.reaction',
        'message.ack',
        'message.revoked',
        'message.edited',
        'label.chat.added',
        'label.chat.deleted',
        'favorites.update',
      ],
      retries: {
        policy: 'constant',
        delaySeconds: 2,
        attempts: 15,
      },
    };
    // WAHA_WEBHOOK_SECRET (NODE_ENV=production wajib) → WAHA kirim header ini supaya
    // webhook.route.ts tidak menolak (401) request inbound. WAHA pakai schema
    // `customHeaders: [{ name, value }]` — field `headers` (object) tidak didukung.
    // S-015: secret diturunkan per tenant agar kebocoran satu session tidak
    // membuka tenant lain; `X-Tenant-Id` hanya penanda verifikasi.
    const customHeaders = buildWahaWebhookHeaders(secret, tenantId);
    if (customHeaders.length > 0) {
      webhook.customHeaders = customHeaders;
    }
    return {
      noweb: {
        store: {
          enabled: true,
          fullSync: true,
        },
      },
      webhooks: [webhook],
    };
  }

  /**
   * Reset / re-pair session WAHA per-tenant (delete → create ulang → start).
   * Dipakai tombol "Reset Session" di UI saat status FAILED yang sudah-paired
   * tidak bisa di-recover hanya dengan start (Noise Handshake failure baileys).
   * Config webhook session lama dipertahankan agar bot tidak kehilangan webhook.
   */
  public async resetSessionForTenant(tenantId: string = DEFAULT_TENANT_ID): Promise<ProviderQrData> {
    const sessionId = await this.resolveSessionId(tenantId);

    // Pertahankan config session lama (termasuk webhooks) sebelum dihapus.
    let existingConfig: any;
    try {
      const current = await wahaClient.getSession(sessionId);
      existingConfig = current?.config;
    } catch (err: any) {
      existingConfig = undefined;
    }
    const newConfig = existingConfig && typeof existingConfig === 'object' ? existingConfig : this.buildDefaultSessionConfig(tenantId);

    // 1. Hapus session lama (bersihkan kredensial yang korup).
    const deleted = await wahaClient.deleteSession(sessionId);

    // 2. Buat ulang session dengan config webhook yang dipertahankan.
    const created = await wahaClient.createSession(sessionId, newConfig);
    if (created === 'FAILED') {
      return {
        provider: 'WAHA',
        sessionId,
        status: 'FAILED',
        qr: null,
        qrExpiresInMs: null,
        message: 'Gagal membuat ulang session WAHA. Periksa log WAHA dan coba lagi.',
      };
    }

    // 3. Mulai session → memunculkan QR baru untuk scan ulang.
    return this.startSessionForTenant(tenantId);
  }

  /**
   * Sinkronkan webhook WAHA yang sedang berjalan agar segera menerima event reaksi
   * tanpa harus hapus/scan QR ulang. PUT /api/sessions/:session dengan events terbaru.
   */
  public async syncSessionWebhooks(tenantId: string = DEFAULT_TENANT_ID): Promise<boolean> {
    const sessionId = await this.resolveSessionId(tenantId);
    try {
      const current = await wahaClient.getSession(sessionId);
      if (!current) return false;
      const desired = this.buildDefaultSessionConfig(tenantId);
      // Kirim { config: mergedConfig } — schema WAHA PUT /api/sessions/:session mengharuskan wrapper config
      const mergedConfig = { ...(current.config || {}), ...desired, webhooks: desired.webhooks };
      const ok = await wahaClient.updateSessionConfig(sessionId, mergedConfig);
      if (ok) console.log(`[WhatsAppProvider] Webhook events disinkronkan untuk session ${sessionId} (reaction terdaftar)`);
      return ok;
    } catch (err: any) {
      console.warn(`[WhatsAppProvider] Gagal sync webhooks untuk ${sessionId}:`, err.message);
      return false;
    }
  }

  /**
   * Menghentikan/Disconnect session WAHA per-tenant (POST .../session/disconnect).
   *
   * Kontrak jujur: hasil stop/delete tidak boleh diabaikan. Status akhir dibaca
   * ulang dan hanya dilaporkan `disconnected: true` bila WAHA tidak lagi
   * menyebut session ada. Bila status akhir tidak terbaca (WAHA mati), hasilnya
   * `verified: false` — jangan mengklaim verifikasi yang tidak pernah dilakukan.
   */
  public async disconnectSessionForTenant(tenantId: string = DEFAULT_TENANT_ID): Promise<ProviderQrData> {
    const sessionId = await this.resolveSessionId(tenantId);

    // stop/delete di client sudah menelan error dan mengembalikan boolean, tetapi
    // mock/adaptor lain bisa melempar — jangan biarkan satu kegagalan menggagalkan
    // langkah berikutnya (delete tetap dicoba walau stop gagal).
    const stopped = await Promise.resolve()
      .then(() => wahaClient.stopSession(sessionId))
      .catch(() => false);
    const deleted = await Promise.resolve()
      .then(() => wahaClient.deleteSession(sessionId))
      .catch(() => false);

    let status: string;
    let verified = true;
    try {
      status = await wahaClient.getSessionStatus(sessionId);
    } catch (err: any) {
      status = 'DISCONNECTED';
      verified = false;
    }

    const stillActive = WAHA_STATUS_STILL_ACTIVE.includes(status);
    const disconnected = !stillActive;

    if (!disconnected) {
      return {
        provider: 'WAHA',
        sessionId,
        status,
        qr: null,
        qrExpiresInMs: null,
        disconnected: false,
        verified,
        message: `Gagal memutuskan session: WAHA masih melaporkan status ${status}. Coba lagi atau gunakan Reset Session (stop=${stopped ? 'ok' : 'gagal'}, delete=${deleted ? 'ok' : 'gagal'}).`,
      };
    }

    return {
      provider: 'WAHA',
      sessionId,
      status,
      qr: null,
      qrExpiresInMs: null,
      disconnected: true,
      verified,
      message: verified
        ? 'Session WAHA telah terputus (Disconnected). Klik Mulai Session / Scan QR untuk menghubungkan kembali.'
        : 'Perintah putus sudah dikirim, tetapi status akhir tidak dapat diverifikasi karena server WAHA tidak terjangkau. Muat ulang status setelah WAHA pulih.',
    };
  }

  /**
   * Sinkronkan status pin percakapan ke WhatsApp via WAHA App State (#387).
   *
   * Kontrak jujur: hanya berjalan bila flag tenant `sync_pin_to_whatsapp` aktif.
   * Kegagalan sinkron TIDAK pernah melempar — pemanggil (route pin) melaporkannya
   * sebagai `wahaSync: 'failed'` sementara pin internal tetap tersimpan di DB.
   */
  public async syncPinToWhatsAppForConversation(
    tenantId: string,
    conversationId: string,
    pin: boolean
  ): Promise<{ status: 'ok' | 'failed' | 'disabled'; error?: string }> {
    try {
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { sync_pin_to_whatsapp: true, whatsapp_provider: true },
      });
      if (!tenant?.sync_pin_to_whatsapp) {
        return { status: 'disabled' };
      }
      if ((tenant as any)?.whatsapp_provider === 'WABA') {
        return { status: 'disabled' };
      }

      const conversation = await prisma.conversation.findUnique({
        where: { id: conversationId },
        include: { customer: { select: { phone: true } } },
      });
      const phone = conversation?.customer?.phone;
      if (!phone) {
        return { status: 'failed', error: 'Nomor WhatsApp customer tidak ditemukan untuk sinkronisasi pin.' };
      }

      const chatId = phone.includes('@') ? phone : `${phone}@s.whatsapp.net`;
      const client = await getWahaClientForTenant(tenantId);
      const ok = client.pinChat ? await client.pinChat(chatId, pin) : false;
      if (!ok) {
        return { status: 'failed', error: 'WAHA menolak sinkronisasi pin (sesi tidak aktif atau endpoint tidak tersedia).' };
      }
      return { status: 'ok' };
    } catch (err: any) {
      return { status: 'failed', error: `Sinkronisasi pin ke WhatsApp gagal: ${err?.message || 'error tidak dikenal'}` };
    }
  }
}

export const whatsappProviderService = new WhatsappProviderService();
