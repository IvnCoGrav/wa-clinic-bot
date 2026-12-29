import axios from 'axios';
import dotenv from 'dotenv';
import { DEFAULT_TENANT_ID } from '../../config/tenant';
import { normalizeWhatsAppFormat } from '../../utils/whatsapp-format';
import { MAX_INBOUND_DOCUMENT_BYTES } from '../../utils/media-limits';
import {
  getCachedLabels,
  setCachedLabels,
  invalidateCachedLabels,
  getCachedLidPhone,
  setCachedLidPhone,
  getCachedLabelObjects,
  setCachedLabelObjects,
} from './label-cache';
import {
  buildWahaMessageCandidates as buildCandidatesHelper,
  tryWahaMessageEndpoint,
  type WahaMessageCandidateOptions,
} from './message-candidates';
import { logBestEffortError } from '../../utils/safe-catch';
import { collectAllChatsStrict, collectAllChatsStrictWithMeta, normalizeChatPage, type WahaAllChatsOptions, type WahaAllChatsResult, type WahaChatPageOptions } from './chat-pagination';
dotenv.config();

export interface WahaChat {
  id: string;
  name?: string;
  unreadCount?: number;
}

export interface WahaPinRow { id: string; pinnedKnown: boolean; pinned: number | null; }
export type WahaPinReadResult = { ok: true; rows: WahaPinRow[] } | { ok: false; rows: []; error: string };
export type WahaLidLookupResult =
  | { ok: true; lid: string | null; pn: string | null }
  | { ok: false; error: string };
export type WahaFavoritesWriteResult =
  | { ok: true; ids: string[]; count: number }
  | { ok: false; conflict: true; ids?: string[]; count?: number; error: string }
  | { ok: false; conflict?: false; error: string; status?: number };

export interface WahaContact {
  id: string;
  name?: string;
  pushname?: string;
  shortName?: string;
  number?: string;
}

export interface WahaMessage {
  id: string;
  body: string;
  from: string;
  fromMe: boolean;
  timestamp: number;
  type: string;
}

export interface WahaQr {
  mimetype: string;
  data: string;
}

/**
 * PNG 1x1 transparan (base64) — dipakai sebagai QR deterministik saat WAHA_MOCK aktif,
 * agar UI/flow koneksi bisa diuji tanpa WAHA asli.
 */
export const MOCK_QR_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

export interface WahaSendResult {
  success: boolean;
  messageId?: string;
  error?: string;
  status?: number;
}

/**
 * Ekstraksi pesan error WAHA dari berbagai bentuk body.
 *
 * WAHA NOWEB membungkus error di `exception.message` (lihat Issue #365):
 * `{ statusCode: 500, exception: { message: "Message id be in format ..." } }`.
 * `axios` sendiri hanya memberi `error.message = "Request failed with status code 500"`,
 * sehingga tanpa ekstraksi ini fallback reply-to tidak akan pernah terpicu.
 */
export function extractWahaErrorDetail(data: any, fallback?: string): string {
  const exceptionMessage = data?.exception?.message;
  if (typeof exceptionMessage === 'string' && exceptionMessage.trim()) {
    return exceptionMessage.trim();
  }

  const nestedError = data?.error?.message;
  if (typeof nestedError === 'string' && nestedError.trim()) {
    return nestedError.trim();
  }
  if (typeof data?.error === 'string' && data.error.trim()) {
    return data.error.trim();
  }

  if (typeof data?.message === 'string' && data.message.trim()) {
    return data.message.trim();
  }

  if (typeof fallback === 'string' && fallback.trim()) {
    return fallback.trim();
  }

  return 'Unknown WAHA error';
}

export interface IWahaClient {
  sendSeen(chatId: string, messageId?: string): Promise<boolean>;
  startTyping(chatId: string): Promise<boolean>;
  stopTyping(chatId: string): Promise<boolean>;
  sendText(chatId: string, text: string, replyTo?: string): Promise<boolean>;
  sendTextDetailed?(chatId: string, text: string, replyTo?: string): Promise<WahaSendResult>;
  sendImage(chatId: string, url: string, caption?: string, replyTo?: string): Promise<boolean>;
  sendImageDetailed?(chatId: string, url: string, caption?: string, replyTo?: string): Promise<WahaSendResult>;
  /** @deprecated MANDAT LARANGAN LABEL WAHA — gunakan DB internal */
  addLabel(chatId: string, labelName: string): Promise<boolean>;
  /** @deprecated MANDAT LARANGAN LABEL WAHA — gunakan DB internal */
  removeLabel(chatId: string, labelName: string): Promise<boolean>;
  getChatLabels(chatId: string): Promise<string[]>;
  getChatLabelsOrNull(chatId: string): Promise<string[] | null>;
  /** Read-only: mempertahankan ID label WAHA (pemetaan ID, bukan nama). */
  getChatLabelObjectsOrNull?(chatId: string): Promise<Array<{ id: string; name: string }> | null>;
  /**
   * Opt-in seam (labelSyncService saja): tulis asosiasi label ke WAHA pakai ID label WAHA eksplisit.
   * DILARANG dipanggil dari luar labelSyncService (ditegakkan guard test).
   */
  applyChatLabelsByWahaIds?(chatId: string, addIds: string[], removeIds: string[]): Promise<boolean>;

  getSessionStatus(session?: string): Promise<string>;
  startSession(session?: string): Promise<string>;
  stopSession(session?: string): Promise<boolean>;
  getAuthQr(session?: string): Promise<WahaQr | null>;
  getSession(session?: string): Promise<any | null>;
  deleteSession(session?: string): Promise<boolean>;
  createSession(session?: string, config?: any): Promise<string>;
  getChats(options?: WahaChatPageOptions): Promise<WahaChat[]>;
  getMessages(chatId: string, limit?: number): Promise<WahaMessage[]>;
  getContact(phone: string): Promise<WahaContact | null>;
  getProfilePicture?(phone: string, session?: string): Promise<string | null>;
  downloadMedia(messageId: string, chatId: string): Promise<Buffer | null>;
  deleteMessage(chatId: string, messageId: string, everyone?: boolean): Promise<boolean>;
  editMessage(chatId: string, messageId: string, newText: string): Promise<boolean>;
  /**
   * Pin/unpin percakapan di WhatsApp via endpoint kustom WAHA (App State `pin_v1`).
   * Opsional di kontrak agar implementasi lain (mock CLI, driver non-WAHA) tidak patah.
   */
  pinChat?(chatId: string, pin: boolean): Promise<boolean>;
  /** Read-only: daftar JID favorit WhatsApp (favoritesAction full-list). */
  getFavoriteChatIds?(): Promise<{ ok: true; ids: string[] } | { ok: false; error: string }>;
  /** Outbound full-list favorites (App State regular_high). Opsional agar driver lain tidak patah. */
  setFavorites?(ids: string[], expectedIds?: string[]): Promise<WahaFavoritesWriteResult>;
  sendReaction(chatId: string, messageId: string, emoji: string): Promise<boolean>;
}

/**
 * Client Service untuk berkomunikasi dengan WAHA (WhatsApp HTTP API Self-Hosted)
 * Dokumentasi WAHA: https://waha.devlike.pro
 */
export class WahaClient implements IWahaClient {
  private baseUrl: string;
  private apiKey: string;
  private session: string;
  private tenantId: string;

  // Semaphore sederhana untuk membatasi call HTTP WAHA yang berjalan bersamaan
  private concurrentCalls = 0;
  private limiterQueue: Array<() => void> = [];

  // Mutex per-chat untuk operasi mutasi label (addLabel/removeLabel/batchUpdateLabels).
  // Read-modify-write label WAHA dari 2 pemanggilan nyaris bersamaan untuk chat yang
  // sama bisa saling menimpa (lost update); kunci per targetChatId memastikan operasi
  // mutasi untuk chat yang sama dijalankan sekuensial.
  private labelLocks = new Map<string, Promise<void>>();

  private lastChatsPageError: unknown = null; // error halaman terakhir → strict collector

  constructor(options?: { session?: string; tenantId?: string }) {
    this.baseUrl = (process.env.WAHA_BASE_URL || 'http://localhost:3001').replace(/\/$/, '');
    this.apiKey = process.env.WAHA_API_KEY || '';
    // AUDIT FASE 3: session per-tenant (tenants.waha_session_id). Default tetap env.
    this.session = (options?.session || process.env.WAHA_SESSION || 'default').trim() || 'default';
    this.tenantId = options?.tenantId || DEFAULT_TENANT_ID;
  }

  public getSessionName(): string {
    return this.session;
  }

  public getTenantId(): string {
    return this.tenantId;
  }

  private get headers() {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.apiKey) {
      h['X-Api-Key'] = this.apiKey;
    }
    return h;
  }

  private get timeoutMs() {
    return parseInt(process.env.HUMANIZER_HTTP_TIMEOUT_MS || '10000', 10);
  }

  /**
   * Timeout khusus untuk operasi media (sendImage & fetch gambar remote).
   * Upload media ke server WhatsApp via WAHA bisa jauh lebih lambat dari
   * endpoint interact biasa, sehingga pakai timeout khusus (default 30s)
   * — jangan menumpang HUMANIZER_HTTP_TIMEOUT_MS (10s) yang terlalu ketat.
   */
  private get mediaTimeoutMs() {
    return parseInt(process.env.WAHA_SEND_TIMEOUT_MS || '30000', 10);
  }

  private get shouldMock(): boolean {
    return (
      process.env.NODE_ENV === 'test' ||
      process.env.WAHA_MOCK === 'true'
    );
  }

  private get retryAttempts(): number {
    return parseInt(process.env.WAHA_RETRY_ATTEMPTS || '2', 10);
  }

  private get retryBackoffMs(): number {
    return parseInt(process.env.WAHA_RETRY_BACKOFF_MS || '1500', 10);
  }

  private get maxConcurrentCalls(): number {
    return parseInt(process.env.WAHA_MAX_CONCURRENT_CALLS || '6', 10);
  }

  /**
   * Batasi jumlah call HTTP interaktif WAHA yang berjalan bersamaan (global per client).
   * Tanpa ini, beberapa shard BullMQ yang memproses paralel bisa membombardir WAHA
   * (sendText + typing + seen sekaligus) → timeout beruntun seperti di log produksi.
   * maxConcurrentCalls <= 0 = nonaktifkan limiter.
   */
  private async runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    if (this.maxConcurrentCalls <= 0) {
      return fn();
    }
    if (this.concurrentCalls >= this.maxConcurrentCalls) {
      await new Promise<void>((resolve) => this.limiterQueue.push(resolve));
    }
    this.concurrentCalls++;
    try {
      return await fn();
    } finally {
      this.concurrentCalls--;
      const next = this.limiterQueue.shift();
      if (next) next();
    }
  }

  /**
   * Retry HANYA untuk error transien (timeout/koneksi), BUKAN 4xx/5xx.
   * WAHA kadang lambat saat beban tinggi — satu retry dengan backoff pendek
   * menyelamatkan reply yang sebelumnya hilang tanpa jejak (worker BullMQ
   * tidak mengulang job yang gagal).
   */
  private async withRetry<T>(label: string, fn: () => Promise<T>): Promise<T> {
    let lastErr: any;
    for (let attempt = 1; attempt <= this.retryAttempts; attempt++) {
      try {
        return await fn();
      } catch (err: any) {
        lastErr = err;
        if (!this.isTransientError(err) || attempt >= this.retryAttempts) {
          throw err;
        }
        console.warn(`[WAHA RETRY] ${label} gagal (percobaan ${attempt}/${this.retryAttempts}), coba ulang dalam ${this.retryBackoffMs}ms: ${err?.message || err}`);
        await this.sleep(this.retryBackoffMs);
      }
    }
    throw lastErr;
  }

  private isTransientError(err: any): boolean {
    const code = err?.code || '';
    const msg = String(err?.message || err || '');
    return (
      ['ECONNABORTED', 'ETIMEDOUT', 'ECONNREFUSED', 'ENOTFOUND', 'EPIPE', 'ECONNRESET'].includes(code) ||
      /timeout|socket hang up|econnaborted|econnreset|network/i.test(msg)
    );
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Sinkronkan kolom Customer.is_admin_labeled / is_hold_labeled untuk mutasi
   * label yang dilakukan BOT via API (event WAHA label.chat.added/deleted adalah
   * jalur utama untuk perubahan dari aplikasi WA Business / admin).
   * Best-effort penuh (DB offline → memory fallback via customerService).
   */
  private async syncLabelColumn(
    targetChatId: string,
    labelName: string,
    isAdded: boolean
  ): Promise<void> {
    const lower = (labelName || '').toLowerCase();
    if (lower !== 'admin' && lower !== 'hold') return;
    const phone = targetChatId.replace(/@.*$/, '');
    if (!phone) return;
    try {
      const { customerService } = await import('../../services/customer.service');
      await customerService.setLabelFlags(phone, {
        isAdminLabeled: lower === 'admin' ? isAdded : undefined,
        isHoldLabeled: lower === 'hold' ? isAdded : undefined,
      }, this.tenantId);
    } catch (err: any) {
      console.warn(`[LABEL SYNC] Failed to sync "${lower}" column for ${targetChatId}:`, err.message);
    }
  }

  /**
   * Mutex per targetChatId untuk mutasi label. Calls untuk chat yang sama
   * dieksekusi sekuensial; chat berbeda tetap paralel.
   */
  private async withLabelLock<T>(chatId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.labelLocks.get(chatId) || Promise.resolve();
    let release!: () => void;
    const curr = new Promise<void>((resolve) => { release = resolve; });
    this.labelLocks.set(chatId, curr);
    // Jangan biarkan reject dari pemanggil sebelumnya memutus rantai antrian
    await prev.catch(() => { /* safe-catch-ok: best-effort resource/handle/stream cleanup or lock continuation */ });
    try {
      return await fn();
    } finally {
      release();
      if (this.labelLocks.get(chatId) === curr) {
        this.labelLocks.delete(chatId);
      }
    }
  }

  private async resolveActiveJid(chatId: string): Promise<string> {
    if (chatId.includes('@g.us')) return chatId;
    if (chatId.includes('@lid')) {
      return await this.resolvePrimaryJid(chatId);
    }
    const cleanId = chatId.replace(/@s\.whatsapp\.net$/, '').replace(/@c\.us$/, '');
    // Cek apakah cleanId adalah LID yang terpetakan ke nomor HP asli di cache
    const cachedPn = getCachedLidPhone(cleanId) || getCachedLidPhone(`${cleanId}@lid`);
    if (cachedPn && cachedPn !== cleanId) {
      return `${cachedPn}@c.us`;
    }
    return `${cleanId}@c.us`;
  }

  /**
   * Mengonversi JID apapun (termasuk @lid) ke JID primer (@c.us / @g.us).
   * Penting untuk memanipulasi label, karena label harus menempel ke JID primer
   * agar bisa muncul di aplikasi WhatsApp Business.
   *
   * PUBLIC: dipakai webhook handler untuk resolve SEKALI per pesan masuk,
   * hasilnya diturunkan ke nomor HP & cache key label.
   */
  public async resolvePrimaryJid(chatId: string): Promise<string> {
    if (chatId.includes('@g.us')) return chatId;
    
    if (chatId.includes('@lid')) {
      const pn = await this.getPhoneNumberFromLid(chatId);
      const rawLidUser = chatId.replace(/@.*$/, '');
      if (pn && pn !== rawLidUser && !pn.startsWith('2160') && !pn.startsWith('7990')) {
        return `${pn}@c.us`;
      }
      return chatId;
    }
    
    const cleanId = chatId.replace(/@s\.whatsapp\.net$/, '').replace(/@c\.us$/, '');
    const cachedPn = getCachedLidPhone(cleanId) || getCachedLidPhone(`${cleanId}@lid`);
    if (cachedPn && cachedPn !== cleanId && !cachedPn.startsWith('2160') && !cachedPn.startsWith('7990')) {
      return `${cachedPn}@c.us`;
    }
    return `${cleanId}@c.us`;
  }

  /**
   * Mengonversi JID LID (misal: 79903991054369@lid) kembali ke nomor HP asli (misal: 6285794210526)
   * Hasil resolusi di-cache TTL pendek (lihat label-cache.ts) agar jalur webhook tidak
   * memanggil /lids/* berulang kali untuk chat yang sama dalam window singkat.
   */
  public async getPhoneNumberFromLid(lid: string): Promise<string> {
    if (!lid.includes('@lid')) {
      return lid.replace(/@.*$/, '');
    }

    if (this.shouldMock) {
      return lid.replace(/@.*$/, '');
    }

    const cached = getCachedLidPhone(lid);
    if (cached) return cached;

    const encodedLid = encodeURIComponent(lid);

    // 1. Coba WAHA /contacts?contactId={lid}
    try {
      const response = await this.withRetry('getPhoneNumberFromLidContactsQuery', () =>
        axios.get(
          `${this.baseUrl}/api/${this.session}/contacts?contactId=${encodedLid}`,
          { headers: this.headers, timeout: this.timeoutMs }
        )
      );
      const d = response.data;
      const rawNum = d?.number || d?.phoneNumber || d?.phone || d?.pn || (d?.id && !d.id.includes('@lid') ? d.id.replace(/@.*$/, '') : null);
      if (rawNum) {
        const cleaned = String(rawNum).replace(/\D/g, '');
        if (cleaned.length >= 8) {
          setCachedLidPhone(lid, cleaned);
          return cleaned;
        }
      }
    } catch (_) { logBestEffortError('client.best_effort', _); }

    // 2. Coba WAHA /contacts/{lid}
    try {
      const response = await this.withRetry('getPhoneNumberFromLidContactsPath', () =>
        axios.get(
          `${this.baseUrl}/api/${this.session}/contacts/${encodedLid}`,
          { headers: this.headers, timeout: this.timeoutMs }
        )
      );
      const d = response.data;
      const rawNum = d?.number || d?.phoneNumber || d?.phone || d?.pn || (d?.id && !d.id.includes('@lid') ? d.id.replace(/@.*$/, '') : null);
      if (rawNum) {
        const cleaned = String(rawNum).replace(/\D/g, '');
        if (cleaned.length >= 8) {
          setCachedLidPhone(lid, cleaned);
          return cleaned;
        }
      }
    } catch (_) { logBestEffortError('client.best_effort', _); }

    // 3. Coba WAHA /lids/{lid}
    try {
      const response = await this.withRetry('getPhoneNumberFromLidLegacy', () =>
        axios.get(
          `${this.baseUrl}/api/${this.session}/lids/${encodedLid}`,
          { headers: this.headers, timeout: this.timeoutMs }
        )
      );
      const pn = response.data?.pn || response.data?.number || response.data?.phoneNumber;
      if (pn) {
        const cleaned = String(pn).replace(/@.*$/, '').replace(/\D/g, '');
        if (cleaned.length >= 8) {
          setCachedLidPhone(lid, cleaned);
          return cleaned;
        }
      }
    } catch (_) { logBestEffortError('client.best_effort', _); }

    return lid.replace(/@.*$/, '');
  }

  /**
   * Mengirim sinyal pesan telah dibaca (sendSeen).
   * Termasuk parameter messageId dan timeout guard.
   */
  public async sendSeen(chatId: string, messageId?: string): Promise<boolean> {
    const targetChatId = await this.resolveActiveJid(chatId);

    if (this.shouldMock) {
      console.log(`[MOCK WAHA] sendSeen -> chatId: ${targetChatId}, messageId: ${messageId}`);
      return true;
    }

    try {
      await this.runSerialized(() =>
        this.withRetry('sendSeen', () =>
          axios.post(
            `${this.baseUrl}/api/sendSeen`,
            {
              chatId: targetChatId,
              messageId: messageId || undefined,
              session: this.session,
            },
            { headers: this.headers, timeout: this.timeoutMs }
          )
        )
      );
      return true;
    } catch (error: any) {
      console.warn('[WAHA API ERROR] sendSeen failed:', error?.response?.data || error.message);
      return false;
    }
  }

  /**
   * Tandai percakapan sebagai belum dibaca (markUnread).
   * Digunakan saat eskalasi ke human handling agar titik hijau unread muncul di WA/Dashboard.
   */
  public async markUnread(chatId: string): Promise<boolean> {
    const targetChatId = await this.resolvePrimaryJid(chatId);

    const isTest = process.env.NODE_ENV === 'test';
    if (!isTest && process.env.ENABLE_WAHA_UNREAD !== 'true') {
      console.log(`[WAHA UNREAD] markUnread bypassed in production (UI-managed mode) -> chatId: ${targetChatId}`);
      return true;
    }

    if (this.shouldMock) {
      console.log(`[MOCK WAHA] markUnread -> chatId: ${targetChatId}`);
      return true;
    }

    try {
      await this.runSerialized(() =>
        this.withRetry('markUnread', () =>
          axios.post(
            `${this.baseUrl}/api/${this.session}/chats/${encodeURIComponent(targetChatId)}/unread`,
            {},
            { headers: this.headers, timeout: this.timeoutMs }
          )
        )
      );
      console.log(`[WAHA UNREAD] Successfully marked chat ${targetChatId} as unread`);
      return true;
    } catch (error: any) {
      console.warn('[WAHA API ERROR] markUnread failed:', error?.response?.data || error.message);
      return false;
    }
  }

  /**
   * Pin/unpin percakapan di WhatsApp (App State `pin_v1` via endpoint kustom WAHA).
   *
   * PERINGATAN: ini mutasi App State — kelas risiko yang sama dengan label/unread
   * (pernah memicu `device_removed`). Pemanggil WAJIB sudah memeriksa flag tenant
   * `sync_pin_to_whatsapp` (lihat whatsapp-provider.service). Lihat KNOWN_ISSUES #387.
   */
  public async pinChat(chatId: string, pin: boolean): Promise<boolean> {
    const targetChatId = await this.resolvePrimaryJid(chatId);

    if (this.shouldMock) {
      if (pin) this.mockPinnedChats.add(targetChatId);
      else this.mockPinnedChats.delete(targetChatId);
      console.log(`[MOCK WAHA] pinChat(${pin}) -> chatId: ${targetChatId}`);
      return true;
    }

    try {
      await this.runSerialized(() =>
        this.withRetry('pinChat', () =>
          axios.post(
            `${this.baseUrl}/api/${this.session}/chats/${encodeURIComponent(targetChatId)}/${pin ? 'pin' : 'unpin'}`,
            {},
            { headers: this.headers, timeout: this.timeoutMs }
          )
        )
      );
      console.log(`[WAHA PIN] pinChat(${pin}) berhasil untuk chat ${targetChatId}`);
      return true;
    } catch (error: any) {
      console.warn('[WAHA API ERROR] pinChat failed:', error?.response?.data || error.message);
      return false;
    }
  }

  /**
   * Timeout khusus untuk indikator UI presencia (startTyping, stopTyping).
   * Nilai kecil (default 3s) agar tidak menyandera pipeline pengiriman sendText
   * bila WAHA terhambat.
   */
  private get presenceTimeoutMs(): number {
    return parseInt(process.env.WAHA_PRESENCE_TIMEOUT_MS || '3000', 10);
  }

  /**
   * Mulai indikator status mengetik (startTyping)
   */
  public async startTyping(chatId: string): Promise<boolean> {
    const targetChatId = await this.resolveActiveJid(chatId);

    if (this.shouldMock) {
      console.log(`[MOCK WAHA] startTyping -> chatId: ${targetChatId}`);
      return true;
    }

    try {
      await this.runSerialized(() =>
        axios.post(
          `${this.baseUrl}/api/startTyping`,
          {
            chatId: targetChatId,
            session: this.session,
          },
          { headers: this.headers, timeout: this.presenceTimeoutMs }
        )
      );
      return true;
    } catch (error: any) {
      console.warn('[WAHA API ERROR] startTyping failed:', error?.response?.data || error.message);
      return false;
    }
  }

  /**
   * Hentikan indikator status mengetik (stopTyping)
   */
  public async stopTyping(chatId: string): Promise<boolean> {
    const targetChatId = await this.resolveActiveJid(chatId);

    if (this.shouldMock) {
      console.log(`[MOCK WAHA] stopTyping -> chatId: ${targetChatId}`);
      return true;
    }

    try {
      await this.runSerialized(() =>
        axios.post(
          `${this.baseUrl}/api/stopTyping`,
          {
            chatId: targetChatId,
            session: this.session,
          },
          { headers: this.headers, timeout: this.presenceTimeoutMs }
        )
      );
      return true;
    } catch (error: any) {
      console.warn('[WAHA API ERROR] stopTyping failed:', error?.response?.data || error.message);
      return false;
    }
  }

  /**
   * Pengiriman pesan teks utama ke WAHA API (/api/sendText)
   */
  public async sendText(chatId: string, text: string, replyTo?: string): Promise<boolean> {
    const res = await this.sendTextDetailed(chatId, text, replyTo);
    return res.success;
  }

  public async sendTextDetailed(chatId: string, text: string, replyTo?: string): Promise<WahaSendResult> {
    const targetChatId = await this.resolveActiveJid(chatId);
    // Normalisasi markdown ganda (mis. **bold**) → formatting WhatsApp SATU tanda (*bold*)
    const normalizedText = normalizeWhatsAppFormat(text);

    if (this.shouldMock) {
      console.log(`[MOCK WAHA OUTBOUND] sendText -> chatId: ${targetChatId} | text: "${normalizedText}"${replyTo ? ` | reply_to: ${replyTo}` : ''}`);
      return { success: true, messageId: `mock_${Date.now()}` };
    }

    try {
      const payload: any = {
        chatId: targetChatId,
        text: normalizedText,
        session: this.session,
      };
      if (replyTo) {
        payload.reply_to = replyTo;
      }

      const response = await this.runSerialized(() =>
        this.withRetry('sendText', () =>
          axios.post(
            `${this.baseUrl}/api/sendText`,
            payload,
            { headers: this.headers, timeout: this.timeoutMs }
          )
        )
      );
      const ok = response.status === 200 || response.status === 201;
      const messageId = response.data?.id || response.data?.key?.id || response.data?._data?.id?.id || undefined;
      return { success: ok, messageId };
    } catch (error: any) {
      const status = error?.response?.status;
      const detail = extractWahaErrorDetail(error?.response?.data, error?.message || 'sendText failed');
      console.error(`[WAHA API ERROR] sendText failed for ${targetChatId}:`, error?.response?.data || error.message);
      return { success: false, error: detail, status };
    }
  }

  // --- MOCK LABELS FOR TESTING ---
  public mockLabels: Map<string, string[]> = new Map();
  /** Mock ID label WAHA per chat (untuk applyChatLabelsByWahaIds mode mock). */
  public mockChatLabelIds: Map<string, string[]> = new Map();
  public mockChats: WahaChat[] = [];
  public mockMessages: Map<string, WahaMessage[]> = new Map();
  /**
   * Mesin status session untuk mode mock (WAHA_MOCK=true / NODE_ENV=test).
   * Mock WAJIB stateful: tanpanya "Putuskan Koneksi" di dashboard lokal selalu
   * tampak gagal karena status tetap dilaporkan WORKING setelah stop/delete.
   * Session yang tidak pernah disentuh tetap WORKING (perilaku dev lama).
   */
  public mockSessionStatus: Map<string, string> = new Map();
  /** Chat yang di-pin dalam mode mock (untuk test sinkronisasi pin #387). */
  public mockPinnedChats: Set<string> = new Set();
  /** Daftar JID favorit dalam mode mock (untuk test favorites outbound). */
  public mockFavoriteIds: string[] = [];

  /**
   * Mengirim media/gambar ke WAHA API (/api/sendImage)
   * Mendukung konversi URL (remote) dan File Path (lokal) menjadi Base64 Payload secara otomatis
   */
  public async sendImage(chatId: string, url: string, caption?: string, replyTo?: string): Promise<boolean> {
    const res = await this.sendImageDetailed(chatId, url, caption, replyTo);
    return res.success;
  }

  public async sendImageDetailed(chatId: string, url: string, caption?: string, replyTo?: string): Promise<WahaSendResult> {
    const targetChatId = await this.resolveActiveJid(chatId);

    if (this.shouldMock) {
      console.log(`[MOCK WAHA OUTBOUND] sendImage -> chatId: ${targetChatId} | url: "${url}" | caption: "${caption || ''}"${replyTo ? ` | reply_to: ${replyTo}` : ''}`);
      return { success: true, messageId: `mock_img_${Date.now()}` };
    }

    try {
      let base64Data = '';
      let mimetype = 'image/jpeg';
      let filename = 'image.jpg';

      if (url.startsWith('http://') || url.startsWith('https://')) {
        // Fetch remote image lewat axios sebagai arraybuffer
        const response = await axios.get(url, { responseType: 'arraybuffer', timeout: this.mediaTimeoutMs });
        base64Data = Buffer.from(response.data, 'binary').toString('base64');
        mimetype = String(response.headers['content-type'] || 'image/jpeg');


        const urlPathname = new URL(url).pathname;
        const lastSegment = urlPathname.substring(urlPathname.lastIndexOf('/') + 1);
        if (lastSegment) filename = lastSegment;
      } else {
        // Baca file lokal (dukung path absolut & relative /media/outbound/... atau storage/media/...)
        const fs = await import('fs/promises');
        const { existsSync } = await import('fs');
        const path = await import('path');

        let resolvedPath = url;
        if (!existsSync(resolvedPath)) {
          const fallbackPath = path.resolve(process.cwd(), url.replace(/^\//, ''));
          if (existsSync(fallbackPath)) {
            resolvedPath = fallbackPath;
          }
        }

        const fileBuffer = await fs.readFile(resolvedPath);
        base64Data = fileBuffer.toString('base64');

        const ext = path.extname(resolvedPath).toLowerCase();
        if (ext === '.png') mimetype = 'image/png';
        else if (ext === '.gif') mimetype = 'image/gif';
        else if (ext === '.webp') mimetype = 'image/webp';
        filename = path.basename(resolvedPath);
      }

      const payload: any = {
        chatId: targetChatId,
        file: {
          mimetype,
          data: base64Data,
          filename,
        },
        caption: caption ? normalizeWhatsAppFormat(caption) : undefined,
        session: this.session,
      };
      if (replyTo) {
        payload.reply_to = replyTo;
      }

      const response = await axios.post(
        `${this.baseUrl}/api/sendImage`,
        payload,
        { headers: this.headers, timeout: this.mediaTimeoutMs }
      );
      const ok = response.status === 200 || response.status === 201;
      const messageId = response.data?.id || response.data?.key?.id || response.data?._data?.id?.id || undefined;
      return { success: ok, messageId };
    } catch (error: any) {
      const status = error?.response?.status;
      const detail = extractWahaErrorDetail(error?.response?.data, error?.message || 'sendImage failed');
      console.error(`[WAHA API ERROR] sendImage failed for ${targetChatId}:`, error?.response?.data || error.message);
      return { success: false, error: detail, status };
    }
  }

  /**
   * Menambahkan label ke chat menggunakan API WAHA baru (PUT /api/{session}/labels/chats/{chatId})
   * Best-effort: kegagalan tidak pernah melempar ke pemanggil (return false).
   */
  public async addLabel(chatId: string, labelName: string): Promise<boolean> {
    console.warn(`[DEPRECATED] wahaClient.addLabel() called — MANDAT LARANGAN LABEL WAHA aktif. Gunakan DB internal (Customer.labels, is_hold_labeled, is_admin_labeled) instead. Caller stack:`, new Error().stack?.split('\n').slice(1, 4).join(' | '));
    const targetChatId = await this.resolvePrimaryJid(chatId);

    const isTest = process.env.NODE_ENV === 'test';
    const isHold = labelName.toLowerCase() === 'hold' || labelName.toLowerCase() === 'admin';
    const isEnabled = isTest || (isHold
      ? process.env.ENABLE_WAHA_HOLD_LABEL === 'true'
      : process.env.ENABLE_LIFECYCLE_LABELS === 'true');

    if (!isEnabled || this.shouldMock) {
      if (this.shouldMock) {
        const existing = this.mockLabels.get(targetChatId) || [];
        if (!existing.includes(labelName)) {
          existing.push(labelName);
        }
        this.mockLabels.set(targetChatId, existing);
        invalidateCachedLabels(targetChatId);
      }
      await this.syncLabelColumn(targetChatId, labelName, true);
      return true;
    }

    return this.withLabelLock(targetChatId, () =>
      this.runSerialized(() =>
        this.withRetry('addLabel', async () => {
          // 1. Dapatkan ID label dari daftar label yang ada di session
          const labelsListResponse = await axios.get(
            `${this.baseUrl}/api/${this.session}/labels`,
            { headers: this.headers, timeout: this.timeoutMs }
          );
          const labels = labelsListResponse.data?.value || labelsListResponse.data || [];
          let targetLabel = labels.find((l: any) => l.name === labelName) ||
                            labels.find((l: any) => l.name.toLowerCase() === labelName.toLowerCase() && l.color !== 1) ||
                            labels.find((l: any) => l.name.toLowerCase() === labelName.toLowerCase());

          // Jika label belum ada di session, kita buat baru
          if (!targetLabel) {
            const createResponse = await axios.post(
              `${this.baseUrl}/api/${this.session}/labels`,
              { name: labelName, color: 1 },
              { headers: this.headers, timeout: this.timeoutMs }
            );
            targetLabel = createResponse.data;
          }

          if (!targetLabel) {
            console.error(`[WAHA API ERROR] addLabel failed for ${targetChatId}: Could not find or create label "${labelName}"`);
            return false;
          }

          // 2. Dapatkan label yang saat ini menempel pada chat
          const currentLabelsResponse = await axios.get(
            `${this.baseUrl}/api/${this.session}/labels/chats/${targetChatId}`,
            { headers: this.headers, timeout: this.timeoutMs }
          );
          const currentLabels = currentLabelsResponse.data?.value || currentLabelsResponse.data || [];

          // 3. Gabungkan label target jika belum terpasang
          const alreadyHas = currentLabels.some((l: any) => l.id === targetLabel.id);
          if (alreadyHas) {
            console.log(`[WAHA LABEL] Chat ${targetChatId} already has label "${targetLabel.name}" (id: ${targetLabel.id}) in WAHA state`);
            return true;
          }

          const newLabelsList = [...currentLabels, targetLabel].map((l: any) => ({ id: l.id }));

          // 4. Update label chat menggunakan PUT
          await axios.put(
            `${this.baseUrl}/api/${this.session}/labels/chats/${targetChatId}`,
            { labels: newLabelsList },
            { headers: this.headers, timeout: this.timeoutMs }
          );
          invalidateCachedLabels(targetChatId);
          console.log(`[WAHA LABEL] Successfully added label "${targetLabel.name}" (id: ${targetLabel.id}) to ${targetChatId}`);
          
          const defaultCooldown = process.env.NODE_ENV === 'test' ? '0' : '2000';
          const cooldownMs = parseInt(process.env.WAHA_LABEL_COOLDOWN_MS || defaultCooldown, 10);
          if (cooldownMs > 0) {
            await this.sleep(cooldownMs);
          }
          return true;
        })
      )
    ).then(async (ok) => {
        if (ok) await this.syncLabelColumn(targetChatId, labelName, true);
        return ok;
      }).catch((error: any) => {
      console.error(`[WAHA API ERROR] addLabel failed for ${targetChatId} (label: "${labelName}"):`, error?.response?.data || error.message);
      return false;
    });
  }

  /**
   * Menghapus label dari chat menggunakan API WAHA baru (PUT /api/{session}/labels/chats/{chatId})
   * Best-effort: kegagalan tidak pernah melempar ke pemanggil (return false).
   */
  public async removeLabel(chatId: string, labelName: string): Promise<boolean> {
    console.warn(`[DEPRECATED] wahaClient.removeLabel() called — MANDAT LARANGAN LABEL WAHA aktif. Gunakan DB internal (Customer.labels, is_hold_labeled, is_admin_labeled) instead. Caller stack:`, new Error().stack?.split('\n').slice(1, 4).join(' | '));
    const targetChatId = await this.resolvePrimaryJid(chatId);

    const isTest = process.env.NODE_ENV === 'test';
    const isHold = labelName.toLowerCase() === 'hold' || labelName.toLowerCase() === 'admin';
    const isEnabled = isTest || (isHold
      ? process.env.ENABLE_WAHA_HOLD_LABEL === 'true'
      : process.env.ENABLE_LIFECYCLE_LABELS === 'true');

    if (!isEnabled || this.shouldMock) {
      if (this.shouldMock) {
        const existing = this.mockLabels.get(targetChatId) || [];
        const filtered = existing.filter(l => l !== labelName);
        this.mockLabels.set(targetChatId, filtered);
        invalidateCachedLabels(targetChatId);
      }
      await this.syncLabelColumn(targetChatId, labelName, false);
      return true;
    }

    return this.withLabelLock(targetChatId, () =>
      this.runSerialized(() =>
        this.withRetry('removeLabel', async () => {
          // 1. Dapatkan label yang saat ini menempel pada chat
          const currentLabelsResponse = await axios.get(
            `${this.baseUrl}/api/${this.session}/labels/chats/${targetChatId}`,
            { headers: this.headers, timeout: this.timeoutMs }
          );
          const currentLabels = currentLabelsResponse.data?.value || currentLabelsResponse.data || [];

          // 2. Filter buang label yang sesuai dengan nama target
          const filteredLabels = currentLabels
            .filter((l: any) => l.name.toLowerCase() !== labelName.toLowerCase())
            .map((l: any) => ({ id: l.id }));

          // 3. Update label chat menggunakan PUT
          await axios.put(
            `${this.baseUrl}/api/${this.session}/labels/chats/${targetChatId}`,
            { labels: filteredLabels },
            { headers: this.headers, timeout: this.timeoutMs }
          );
          invalidateCachedLabels(targetChatId);
          console.log(`[WAHA LABEL] Successfully removed label "${labelName}" from ${targetChatId}`);
          
          const defaultCooldown = process.env.NODE_ENV === 'test' ? '0' : '2000';
          const cooldownMs = parseInt(process.env.WAHA_LABEL_COOLDOWN_MS || defaultCooldown, 10);
          if (cooldownMs > 0) {
            await this.sleep(cooldownMs);
          }
          return true;
        })
      )
    ).then(async (ok) => {
        if (ok) await this.syncLabelColumn(targetChatId, labelName, false);
        return ok;
      }).catch((error: any) => {
      console.error(`[WAHA API ERROR] removeLabel failed for ${targetChatId} (label: "${labelName}"):`, error?.response?.data || error.message);
      return false;
    });
  }

  /**
   * Aplikasikan beberapa perubahan label untuk 1 chat sebagai SATU operasi atomik
   * (1x GET daftar label session + 1x GET label chat + 1x PUT), bukan berkali-kali
   * GET/PUT terpisah per label yang bisa saling menimpa (race condition).
   *
   * Best-effort: return false bila gagal, tidak pernah melempar ke pemanggil.
   * addLabel/removeLabel tetap dipertahankan untuk pemakaian 1-label di tempat lain.
   */
  public async batchUpdateLabels(
    chatId: string,
    changes: { add?: string[]; remove?: string[] }
  ): Promise<boolean> {
    const targetChatId = await this.resolvePrimaryJid(chatId);
    const toAdd = changes.add || [];
    const toRemove = (changes.remove || []).map(l => l.toLowerCase());

    const isTest = process.env.NODE_ENV === 'test';
    const isEnabled = isTest || process.env.ENABLE_LIFECYCLE_LABELS === 'true' || process.env.ENABLE_WAHA_HOLD_LABEL === 'true';

    if (!isEnabled || this.shouldMock) {
      if (this.shouldMock) {
        const existing = this.mockLabels.get(targetChatId) || [];
        const next = existing.filter(l => !toRemove.includes(l.toLowerCase()));
        for (const l of toAdd) if (!next.includes(l)) next.push(l);
        this.mockLabels.set(targetChatId, next);
        invalidateCachedLabels(targetChatId);
      }
      for (const l of toAdd) await this.syncLabelColumn(targetChatId, l, true);
      for (const l of toRemove) await this.syncLabelColumn(targetChatId, l, false);
      return true;
    }

    return this.withLabelLock(targetChatId, () =>
      this.runSerialized(() =>
        this.withRetry('batchUpdateLabels', async () => {
          // 1. Ambil semua label yang ada di session
          const labelsListResponse = await axios.get(
            `${this.baseUrl}/api/${this.session}/labels`,
            { headers: this.headers, timeout: this.timeoutMs }
          );
          const sessionLabels = labelsListResponse.data?.value || labelsListResponse.data || [];

          // 2. Pastikan semua label yang mau ditambah sudah ada id-nya (buat jika belum ada)
          const addTargets: any[] = [];
          for (const name of toAdd) {
            let found = sessionLabels.find((l: any) => l.name.toLowerCase() === name.toLowerCase());
            if (!found) {
              const createResponse = await axios.post(
                `${this.baseUrl}/api/${this.session}/labels`,
                { name, color: 1 },
                { headers: this.headers, timeout: this.timeoutMs }
              );
              found = createResponse.data;
              sessionLabels.push(found);
            }
            if (found) addTargets.push(found);
          }

          // 3. Ambil label yang saat ini menempel di chat (SEKALI, bukan per-operasi)
          const currentLabelsResponse = await axios.get(
            `${this.baseUrl}/api/${this.session}/labels/chats/${targetChatId}`,
            { headers: this.headers, timeout: this.timeoutMs }
          );
          const currentLabels = currentLabelsResponse.data?.value || currentLabelsResponse.data || [];

          // 4. Hitung state akhir: buang yang di-remove, tambah yang di-add (dedupe by id)
          const afterRemove = currentLabels.filter((l: any) => !toRemove.includes(l.name.toLowerCase()));
          const finalMap = new Map<string, any>(afterRemove.map((l: any) => [l.id, l]));
          for (const t of addTargets) finalMap.set(t.id, t);
          const finalList = Array.from(finalMap.values()).map((l: any) => ({ id: l.id }));

          // 5. Satu kali PUT untuk semua perubahan
          await axios.put(
            `${this.baseUrl}/api/${this.session}/labels/chats/${targetChatId}`,
            { labels: finalList },
            { headers: this.headers, timeout: this.timeoutMs }
          );

          invalidateCachedLabels(targetChatId);
          for (const l of toAdd) await this.syncLabelColumn(targetChatId, l, true);
          for (const l of toRemove) await this.syncLabelColumn(targetChatId, l, false);
          console.log(`[WAHA LABEL] batchUpdateLabels OK for ${targetChatId} | add: ${JSON.stringify(toAdd)} | remove: ${JSON.stringify(toRemove)}`);
          
          const defaultCooldown = process.env.NODE_ENV === 'test' ? '0' : '2000';
          const cooldownMs = parseInt(process.env.WAHA_LABEL_COOLDOWN_MS || defaultCooldown, 10);
          if (cooldownMs > 0) {
            await this.sleep(cooldownMs);
          }
          return true;
        })
      )
    ).catch((error: any) => {
      console.error(`[WAHA API ERROR] batchUpdateLabels failed for ${targetChatId}:`, error?.response?.data || error.message);
      return false;
    });
  }

  /**
   * Mengambil daftar label yang ada pada chat menggunakan API WAHA baru.
   * Mengembalikan string[] jika sukses, atau null jika WAHA error/timeout/down.
   */
  public async getChatLabelsOrNull(chatId: string): Promise<string[] | null> {
    const targetChatId = await this.resolvePrimaryJid(chatId);

    const cached = getCachedLabels(targetChatId);
    if (cached) return cached;

    if (this.shouldMock) {
      return this.mockLabels.get(targetChatId) || [];
    }

    try {
      const response = await this.withRetry('getChatLabels', () =>
        axios.get(
          `${this.baseUrl}/api/${this.session}/labels/chats/${targetChatId}`,
          { headers: this.headers, timeout: this.timeoutMs }
        )
      );
      const chatLabels = response.data?.value || response.data || [];
      const names = chatLabels.map((l: any) => typeof l === 'string' ? l : l.name);
      setCachedLabels(targetChatId, names);
      return names;
    } catch (error: any) {
      console.warn(`[WAHA API ERROR] getChatLabelsOrNull failed for ${targetChatId}:`, error?.response?.data || error.message);
      return null;
    }
  }

  public async getChatLabels(chatId: string): Promise<string[]> {
    const res = await this.getChatLabelsOrNull(chatId);
    return res || [];
  }

  /**
   * Seperti getChatLabelsOrNull tetapi mempertahankan ID label WAHA.
   * Dipakai jalur identitas label (pemetaan ID, bukan nama).
   */
  public async getChatLabelObjectsOrNull(chatId: string): Promise<Array<{ id: string; name: string }> | null> {
    const targetChatId = await this.resolvePrimaryJid(chatId);
    const cached = getCachedLabelObjects(targetChatId);
    if (cached) return cached;
    if (this.shouldMock) {
      return (this.mockLabels.get(targetChatId) || []).map((name, idx) => ({ id: `mock_${idx}_${name}`, name }));
    }
    try {
      const response = await this.withRetry('getChatLabelObjects', () =>
        axios.get(`${this.baseUrl}/api/${this.session}/labels/chats/${targetChatId}`, {
          headers: this.headers, timeout: this.timeoutMs,
        })
      );
      const raw = response.data?.value || response.data || [];
      const objs = raw
        .map((l: any) => ({ id: String(l?.id ?? ''), name: String(l?.name ?? '') }))
        .filter((o: { id: string; name: string }) => o.id && o.name);
      setCachedLabelObjects(targetChatId, objs);
      return objs;
    } catch (error: any) {
      console.warn(`[WAHA API ERROR] getChatLabelObjectsOrNull failed for ${targetChatId}:`, error?.response?.data || error.message);
      return null;
    }
  }

  public async getFavoriteChatIds(): Promise<{ ok: true; ids: string[] } | { ok: false; error: string }> {
    if (this.shouldMock) return { ok: true, ids: [...this.mockFavoriteIds] };
    try {
      const response = await axios.get(`${this.baseUrl}/api/${this.session}/chats/favorites`, {
        headers: this.headers,
        timeout: this.timeoutMs,
      });
      const data = response.data;
      const raw = Array.isArray(data) ? data : (data?.ids ?? data?.favorites ?? []);
      const ids = (Array.isArray(raw) ? raw : [])
        .map((x: any) => (typeof x === 'string' ? x : x?.id))
        .filter((x: any) => typeof x === 'string' && x.length > 0);
      return { ok: true, ids };
    } catch (error: any) {
      console.warn('[WAHA API WARN] getFavoriteChatIds gagal:', error?.response?.status || error?.code || 'error');
      return { ok: false, error: error?.message || 'waha_error' };
    }
  }

  public async setFavorites(ids: string[], expectedIds?: string[]): Promise<WahaFavoritesWriteResult> {
    const list = Array.isArray(ids) ? ids.map((x) => String(x || '').trim()).filter(Boolean) : null;
    if (!list) return { ok: false, error: 'ids wajib array.' };
    if (this.shouldMock) {
      this.mockFavoriteIds = [...list];
      return { ok: true, ids: [...list], count: list.length };
    }
    try {
      const body: any = { ids: list };
      if (Array.isArray(expectedIds)) body.expectedIds = expectedIds;
      const response = await this.runSerialized(() =>
        this.withRetry('setFavorites', () =>
          axios.put(`${this.baseUrl}/api/${this.session}/chats/favorites`, body, { headers: this.headers, timeout: Math.max(this.timeoutMs, 15000) })
        )
      );
      const data = response.data || {};
      const raw = Array.isArray(data) ? data : (data.ids ?? data.favorites ?? list);
      const out = (Array.isArray(raw) ? raw : []).map((x: any) => (typeof x === 'string' ? x : x?.id)).filter((x: any) => typeof x === 'string' && x);
      return { ok: true, ids: out, count: typeof data.count === 'number' ? data.count : out.length };
    } catch (error: any) {
      const status = error?.response?.status;
      const data = error?.response?.data || {};
      if (status === 409) {
        const raw = Array.isArray(data.ids) ? data.ids : (Array.isArray(data.currentIds) ? data.currentIds : []);
        return { ok: false, conflict: true, ids: raw, count: raw.length, error: data.message || 'Favorites berubah di perangkat lain.' };
      }
      console.warn('[WAHA API ERROR] setFavorites gagal:', status || error?.code || 'error');
      return { ok: false, error: data.message || error?.message || 'waha_error', status };
    }
  }

  /**
   * Terapkan asosiasi label ke chat MENGGUNAKAN ID LABEL WAHA secara eksplisit
   * (tidak pernah membuat label baru, tidak mencocokkan nama, tidak menulis DB).
   * Hanya boleh dipanggil dari `labelSyncService` (opt-in flag tenant; lihat AGENTS.md).
   * Best-effort: return false bila gagal.
   */
  public async applyChatLabelsByWahaIds(chatId: string, addIds: string[], removeIds: string[]): Promise<boolean> {
    const targetChatId = await this.resolveActiveJid(chatId);
    const add = Array.from(new Set((addIds || []).map(String).filter(Boolean)));
    const rem = Array.from(new Set((removeIds || []).map(String).filter(Boolean)));
    if (add.length === 0 && rem.length === 0) return true;

    if (this.shouldMock) {
      const cur = new Set(this.mockChatLabelIds.get(targetChatId) || []);
      for (const id of add) cur.add(id);
      for (const id of rem) cur.delete(id);
      this.mockChatLabelIds.set(targetChatId, Array.from(cur));
      invalidateCachedLabels(targetChatId);
      return true;
    }

    return this.withLabelLock(targetChatId, () =>
      this.runSerialized(() =>
        this.withRetry('applyChatLabelsByWahaIds', async () => {
          const currentRes = await axios.get(
            `${this.baseUrl}/api/${this.session}/labels/chats/${targetChatId}`,
            { headers: this.headers, timeout: this.timeoutMs }
          );
          const current = currentRes.data?.value || currentRes.data || [];
          const currentIds: string[] = (Array.isArray(current) ? current : []).map((l: any) => String(l.id));
          const finalIds = currentIds.filter((id) => !rem.includes(id));
          for (const id of add) {
            if (!finalIds.includes(id)) finalIds.push(id);
          }
          const same = finalIds.length === currentIds.length && finalIds.every((id, i) => id === currentIds[i]);
          if (same) {
            console.log(`[WAHA LABEL SYNC] no-op target=${targetChatId} ids=[${finalIds.join(',')}]`);
            return true;
          }
          await axios.put(
            `${this.baseUrl}/api/${this.session}/labels/chats/${targetChatId}`,
            { labels: finalIds.map((id) => ({ id })) },
            { headers: this.headers, timeout: this.timeoutMs }
          );
          invalidateCachedLabels(targetChatId);
          console.log(`[WAHA LABEL SYNC] applied target=${targetChatId} add=[${add.join(',')}] remove=[${rem.join(',')}] final=[${finalIds.join(',')}]`);
          const defaultCooldown = process.env.NODE_ENV === 'test' ? '0' : '2000';
          const cooldownMs = parseInt(process.env.WAHA_LABEL_COOLDOWN_MS || defaultCooldown, 10);
          if (cooldownMs > 0) await this.sleep(cooldownMs);
          return true;
        })
      )
    ).catch((error: any) => {
      const status = error?.response?.status;
      console.error(`[WAHA LABEL SYNC] FAILED target=${targetChatId} status=${status ?? '-'}:`, error?.response?.data || error.message);
      return false;
    });
  }
  /**
   * Mengambil SATU halaman daftar chat dari WAHA (GET /api/{session}/chats).
   * Tanpa `limit` WAHA hanya mengembalikan 20 chat pertama — selalu kirim limit/offset.
   */
  public async getChats(options: WahaChatPageOptions = {}): Promise<WahaChat[]> {
    const { limit, offset } = normalizeChatPage(options);
    if (this.shouldMock) return this.mockChats.slice(offset, offset + limit);
    const fetchTimeout = Math.max(this.timeoutMs, 25000);
    try {
      const response = await axios.get(
        `${this.baseUrl}/api/${this.session}/chats`,
        {
          headers: this.headers,
          params: {
            limit,
            offset,
            sortBy: 'conversationTimestamp',
            sortOrder: 'desc',
          },
          timeout: fetchTimeout,
        }
      );
      const payload = response.data?.value ?? response.data;
      return Array.isArray(payload) ? payload : [];
    } catch (error: any) {
      this.lastChatsPageError = error;
      console.warn('[WAHA API WARN] getChats failed/timed out:', error?.response?.data || error.message);
      return [];
    }
  }

  /** Seluruh chat via paginasi — WAHA default hanya 20/halaman. Insiden 2026-12-14. */
  /** Seluruh chat via paginasi + meta truncated; wrapper getAllChats tetap array-only. */
  public async getAllChatsWithMeta(options: WahaAllChatsOptions = {}): Promise<WahaAllChatsResult> { return collectAllChatsStrictWithMeta((o) => this.getChats(o), () => this.lastChatsPageError, (e) => { this.lastChatsPageError = e; }, options); }
  public async getAllChats(options: WahaAllChatsOptions = {}): Promise<WahaChat[]> { return (await this.getAllChatsWithMeta(options)).chats; }

  /**
   * Baca status pin WAHA secara targeted untuk daftar chat id tertentu
   * (POST /api/{session}/chats/overview dengan merge:false).
   * Mengembalikan HANYA field minimal {id, pinnedKnown, pinned} — payload
   * mentah _chat (token/identity key) tidak pernah disimpan atau di-log.
   */
  public async getChatPinsByIds(chatIds: string[]): Promise<WahaPinReadResult> {
    const unique = Array.from(new Set(chatIds.map((s) => String(s || '').trim()).filter(Boolean)));
    const parsedMax = parseInt(process.env.PIN_SYNC_MAX_TARGET_IDS || '8', 10);
    const maxIds = Number.isFinite(parsedMax) && parsedMax > 0 ? parsedMax : 8;
    if (unique.length === 0) return { ok: false, rows: [], error: 'Tidak ada chat id target.' };
    if (unique.length > maxIds) return { ok: false, rows: [], error: `Target chat melebihi batas (${maxIds}).` };
    if (this.shouldMock) {
      const rows: WahaPinRow[] = unique.map((id) => {
        const known = this.mockPinnedChats.has(id) || this.mockPinnedChats.has(`${id.replace(/@.*$/, '')}@c.us`);
        return { id, pinnedKnown: known, pinned: known ? Date.now() : null };
      });
      return { ok: true, rows };
    }
    try {
      const response = await axios.post(
        `${this.baseUrl}/api/${this.session}/chats/overview`,
        { pagination: { limit: unique.length, offset: 0, merge: false }, filter: { ids: unique } },
        { headers: this.headers, timeout: Math.max(this.timeoutMs, 15000) }
      );
      const raw = Array.isArray(response.data) ? response.data : (response.data?.value || []);
      const rows: WahaPinRow[] = raw
        .map((summary: any) => {
          const chat = summary?._chat || {};
          const id = typeof chat.id === 'string' ? chat.id : '';
          const hasKey = Object.prototype.hasOwnProperty.call(chat, 'pinned') && chat.pinned !== undefined;
          const num = hasKey && chat.pinned !== null ? Number(chat.pinned) : null;
          return { id, pinnedKnown: hasKey, pinned: hasKey && num !== null && Number.isFinite(num) ? num : null };
        })
        .filter((r: WahaPinRow) => Boolean(r.id));
      return { ok: true, rows };
    } catch (error: any) {
      console.warn('[WAHA API WARN] getChatPinsByIds gagal:', error?.response?.status || error?.code || 'error');
      return { ok: false, rows: [], error: 'Status pin WAHA tidak dapat dibaca.' };
    }
  }

  public async getLidLookupForPhone(phoneDigits: string): Promise<WahaLidLookupResult> {
    const digits = String(phoneDigits || '').replace(/\D/g, '');
    if (!digits) return { ok: false, error: 'Nomor tidak valid.' };
    if (this.shouldMock) return { ok: true, lid: null, pn: `${digits}@c.us` };
    try {
      const response = await axios.get(`${this.baseUrl}/api/${this.session}/lids/pn/${encodeURIComponent(digits)}`, {
        headers: this.headers, timeout: Math.max(this.timeoutMs, 10000),
      });
      const lid = typeof response.data?.lid === 'string' && response.data.lid.includes('@lid') ? response.data.lid.trim() : null;
      const pn = typeof response.data?.pn === 'string' ? response.data.pn.trim() : null;
      return { ok: true, lid, pn };
    } catch (error: any) {
      console.warn('[WAHA API WARN] getLidLookupForPhone gagal:', error?.response?.status || error?.code || 'error');
      return { ok: false, error: 'Pemetaan LID WAHA tidak dapat dibaca.' };
    }
  }

  public async getLidLookupForLid(lid: string): Promise<WahaLidLookupResult> {
    const raw = String(lid || '').trim();
    if (!raw.includes('@lid')) return { ok: false, error: 'LID tidak valid.' };
    if (this.shouldMock) return { ok: true, lid: raw, pn: null };
    try {
      const response = await axios.get(`${this.baseUrl}/api/${this.session}/lids/${encodeURIComponent(raw)}`, {
        headers: this.headers, timeout: Math.max(this.timeoutMs, 10000),
      });
      const outLid = typeof response.data?.lid === 'string' ? response.data.lid.trim() : raw;
      const pn = typeof response.data?.pn === 'string' ? response.data.pn.trim() : null;
      return { ok: true, lid: outLid.includes('@lid') ? outLid : raw, pn };
    } catch (error: any) {
      console.warn('[WAHA API WARN] getLidLookupForLid gagal:', error?.response?.status || error?.code || 'error');
      return { ok: false, error: 'Pemetaan LID WAHA tidak dapat dibaca.' };
    }
  }

  /**
   * Mengambil histori pesan dari chat tertentu (GET /api/messages)
   */
  public async getMessages(chatId: string, limit = 100): Promise<WahaMessage[]> {
    const targetChatId = await this.resolveActiveJid(chatId);

    if (this.shouldMock) {
      const msgs = this.mockMessages.get(targetChatId) || [];
      return msgs.slice(0, limit);
    }

    const fetchTimeout = Math.max(this.timeoutMs, 25000);
    try {
      const response = await axios.get(
        `${this.baseUrl}/api/messages`,
        {
          headers: this.headers,
          params: {
            chatId: targetChatId,
            limit,
            session: this.session,
          },
          timeout: fetchTimeout,
        }
      );
      return response.data?.value || response.data || [];
    } catch (error: any) {
      console.warn(`[WAHA API WARN] getMessages for ${targetChatId} timed out or failed (chat still indexing in WAHA):`, error?.response?.data || error.message);
      return [];
    }
  }

  /**
   * Mengambil seluruh daftar kontak dari WAHA (GET /api/contacts/all atau GET /api/{session}/contacts).
   */
  public async getAllContacts(): Promise<WahaContact[]> {
    if (this.shouldMock) return [];
    try {
      const response = await axios
        .get(`${this.baseUrl}/api/contacts/all`, {
          headers: this.headers,
          params: { session: this.session },
          timeout: Math.max(this.timeoutMs, 25000),
        })
        .catch(async () => {
          return await axios.get(`${this.baseUrl}/api/${this.session}/contacts`, {
            headers: this.headers,
            timeout: Math.max(this.timeoutMs, 25000),
          });
        });
      return response.data?.value || response.data || [];
    } catch (error: any) {
      console.warn('[WAHA API WARN] getAllContacts failed:', error?.response?.data || error.message);
      return [];
    }
  }

  /**
   * Mengambil profil kontak (pushname) dari WAHA.
   * Endpoint: GET /api/{session}/contacts/{phone}.
   * Mengembalikan null bila gagal / kontak tidak ditemukan (best-effort).
   */
  public async getContact(phone: string): Promise<WahaContact | null> {
    if (this.shouldMock) return null;
    const encoded = encodeURIComponent(phone);
    try {
      const response = await axios.get(
        `${this.baseUrl}/api/${this.session}/contacts/${encoded}`,
        {
          headers: this.headers,
          timeout: this.timeoutMs,
        }
      );
      if (response.data) return response.data;
    } catch (_) { logBestEffortError('client.best_effort', _); }

    try {
      const response = await axios.get(
        `${this.baseUrl}/api/${this.session}/contacts?contactId=${encoded}`,
        {
          headers: this.headers,
          timeout: this.timeoutMs,
        }
      );
      if (response.data) return response.data;
    } catch (_) { logBestEffortError('client.best_effort', _); }

    return null;
  }

  /**
   * Mengambil URL foto profil WhatsApp dari kontak (standar preview/non-HD CDN URL).
   * Endpoint WAHA: GET /api/contacts/profile-picture?contactId={contactId}&session={session}
   * Mengembalikan string URL atau null jika tidak ada foto / dibatasi privasi.
   */
  public async getProfilePicture(phone: string, session?: string): Promise<string | null> {
    if (this.shouldMock) return null;
    const sessionName = session || this.session;
    const cleanPhone = phone.replace(/[^0-9]/g, '');
    if (!cleanPhone) return null;
    const contactId = `${cleanPhone}@c.us`;

    try {
      // 1. Coba endpoint GET /api/contacts/profile-picture?contactId=...&session=...
      const response = await axios.get(
        `${this.baseUrl}/api/contacts/profile-picture`,
        {
          params: { contactId, session: sessionName },
          headers: this.headers,
          timeout: this.timeoutMs,
        }
      );
      const picUrl =
        response.data?.profilePictureURL ||
        response.data?.url ||
        response.data?.picture ||
        (typeof response.data === 'string' ? response.data : null);
      if (picUrl && typeof picUrl === 'string') {
        return picUrl;
      }
      return null;
    } catch (error: any) {
      // 2. Fallback ke GET /api/{session}/contacts/profile-picture?contactId=... jika format path berbeda
      try {
        const fallbackRes = await axios.get(
          `${this.baseUrl}/api/${sessionName}/contacts/profile-picture`,
          {
            params: { contactId },
            headers: this.headers,
            timeout: this.timeoutMs,
          }
        );
        const picUrl =
          fallbackRes.data?.profilePictureURL ||
          fallbackRes.data?.url ||
          fallbackRes.data?.picture ||
          (typeof fallbackRes.data === 'string' ? fallbackRes.data : null);
        if (picUrl && typeof picUrl === 'string') {
          return picUrl;
        }
        return null;
      } catch (fallbackErr: any) {
        // WhatsApp privasi / 404 / no photo -> normal, return null best-effort
        return null;
      }
    }
  }

  /**
   * Mengunduh media (gambar) pesan masuk dari WAHA.
   * Endpoint: GET /api/{session}/chats/{chatId}/messages/{messageId}/media
   * Fallback: GET /api/{session}/chats/{chatId}/messages/{messageId}/download
   * Mengembalikan Buffer binary atau null bila gagal / tak tersedia.
   */
  public async downloadMedia(messageId: string, chatId: string): Promise<Buffer | null> {
    if (this.shouldMock) {
      // PNG 1x1 transparan sebagai deterministik mock agar alur inbound bisa diuji.
      return Buffer.from(MOCK_QR_BASE64, 'base64');
    }

    const { chatIds, msgIds } = this.buildWahaMessageCandidates(chatId, messageId);
    const sessionName = this.session;

    for (const cId of chatIds) {
      for (const mId of msgIds) {
        const encodedChat = encodeURIComponent(cId);
        const encodedMsg = encodeURIComponent(mId);
        const endpoints = [
          `${this.baseUrl}/api/${sessionName}/chats/${encodedChat}/messages/${encodedMsg}/media`,
          `${this.baseUrl}/api/${sessionName}/chats/${encodedChat}/messages/${encodedMsg}/download`,
        ];

        for (const url of endpoints) {
          try {
            const response = await axios.get(url, {
              headers: {
                'X-Api-Key': this.apiKey || undefined,
              },
              responseType: 'arraybuffer',
              timeout: 15000,
              maxContentLength: MAX_INBOUND_DOCUMENT_BYTES,
              maxBodyLength: MAX_INBOUND_DOCUMENT_BYTES,
            });

            if (response.status >= 200 && response.status < 300 && response.data) {
              if (Buffer.isBuffer(response.data)) return response.data;
              if (response.data instanceof ArrayBuffer) return Buffer.from(response.data);
              if (typeof response.data === 'object' && typeof (response.data as any).data === 'string') {
                return Buffer.from((response.data as any).data, 'base64');
              }
              return Buffer.from(response.data as any);
            }
          } catch (_scErr2) {
            logBestEffortError('client.best_effort', _scErr2);
          }
        }
      }
    }

    console.warn(`[WAHA API ERROR] downloadMedia failed for chat=${chatId}, msg=${messageId}`);
    return null;
  }

  /**
   * Mengambil file langsung dari file store WAHA (/api/files/:session/:file).
   */
  public async fetchFile(session: string, file: string): Promise<{ data: Buffer; contentType: string } | null> {
    if (this.shouldMock) {
      return { data: Buffer.from(MOCK_QR_BASE64, 'base64'), contentType: 'image/jpeg' };
    }
    try {
      const response = await axios.get(
        `${this.baseUrl}/api/files/${encodeURIComponent(session)}/${encodeURIComponent(file)}`,
        {
          headers: { 'X-Api-Key': this.apiKey || undefined },
          responseType: 'arraybuffer',
          timeout: 15000,
          maxContentLength: MAX_INBOUND_DOCUMENT_BYTES,
          maxBodyLength: MAX_INBOUND_DOCUMENT_BYTES,
        }
      );
      if (response.status >= 200 && response.status < 300 && response.data) {
        const ct = String(response.headers['content-type'] || 'image/jpeg');
        return { data: Buffer.from(response.data), contentType: ct };
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Mengambil buffer langsung dari URL / path file WAHA.
   */
  public async fetchUrl(relativeOrFullUrl: string): Promise<Buffer | null> {
    if (this.shouldMock) {
      return Buffer.from(MOCK_QR_BASE64, 'base64');
    }
    try {
      const cleanPath = relativeOrFullUrl.replace(/^https?:\/\/[^/]+/, '');
      const targetUrl = cleanPath.startsWith('http') ? cleanPath : `${this.baseUrl}${cleanPath.startsWith('/') ? cleanPath : `/${cleanPath}`}`;
      const response = await axios.get(targetUrl, {
        headers: { 'X-Api-Key': this.apiKey || undefined },
        responseType: 'arraybuffer',
        timeout: 15000,
        maxContentLength: MAX_INBOUND_DOCUMENT_BYTES,
        maxBodyLength: MAX_INBOUND_DOCUMENT_BYTES,
      });
      if (response.status >= 200 && response.status < 300 && response.data) {
        return Buffer.from(response.data);
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Mengecek status session WAHA saat ini.
   * Menerima parameter session opsional untuk mengecek session selain session default (per-tenant).
   * Mengembalikan string status session (e.g. "WORKING", "SCAN_QR_CODE", "FAILED", "STOPPED", etc.)
   * atau "DISCONNECTED" jika unreachable.
   */
  public async getSessionStatus(session?: string): Promise<string> {
    const sessionName = session || this.session;

    if (this.shouldMock) {
      return this.mockSessionStatus.get(sessionName) ?? 'WORKING';
    }
    try {
      const response = await axios.get(
        `${this.baseUrl}/api/sessions/${sessionName}`,
        { headers: this.headers, timeout: 5000 }
      );
      return response.data?.status || 'UNKNOWN';
    } catch (err) {
      return 'DISCONNECTED';
    }
  }

  /**
   * Memulai session WAHA (POST /api/sessions/{name}/start).
   * Idempotent — aman dipanggil saat session sudah berjalan.
   */
  public async startSession(session?: string): Promise<string> {
    const sessionName = session || this.session;

    if (this.shouldMock) {
      this.mockSessionStatus.set(sessionName, 'WORKING');
      return 'WORKING';
    }

    try {
      const webhookUrl = process.env.WAHA_WEBHOOK_URL || 'http://host.docker.internal:3000/webhook';
      // D.3 (audit #199): DILARANG fallback secret baku yang mudah ditebak.
      // Bila WAHA_WEBHOOK_SECRET kosong, JANGAN pasang customHeader (validasi
      // webhook akan fail-closed di sisi app) — jangan pernah mengirim default publik.
      const secret = process.env.WAHA_WEBHOOK_SECRET;
      if (!secret) {
        console.warn('[WAHA] WAHA_WEBHOOK_SECRET tidak diset — webhook tanpa x-webhook-secret (validasi custom-header tidak aktif).');
      }
      const configBody = {
        config: {
          noweb: { markOnline: true, store: { enabled: true, fullSync: true } },
          webhooks: [
            {
              url: webhookUrl,
              events: ['message', 'message.any', 'message.reaction', 'message.ack', 'message.revoked', 'message.edited', 'session.status', 'label.chat.added', 'label.chat.deleted', 'favorites.update'],
              ...(secret ? { customHeaders: [{ name: 'x-webhook-secret', value: secret }] } : {}),
            }
          ]
        }
      };
      await axios.put(`${this.baseUrl}/api/sessions/${sessionName}`, configBody, { headers: this.headers, timeout: this.timeoutMs }).catch((_scErr2) => logBestEffortError('client.best_effort', _scErr2));

      await axios.post(
        `${this.baseUrl}/api/sessions/${sessionName}/start`,
        {},
        { headers: this.headers, timeout: this.timeoutMs }
      );
      return 'STARTED';
    } catch (error: any) {
      console.warn(`[WAHA API ERROR] startSession failed for session ${sessionName}:`, error?.response?.data || error.message);
      return 'FAILED';
    }
  }

  /**
   * Menghentikan session WAHA (POST /api/sessions/{name}/stop atau logout).
   */
  public async stopSession(session?: string): Promise<boolean> {
    const sessionName = session || this.session;

    if (this.shouldMock) {
      this.mockSessionStatus.set(sessionName, 'STOPPED');
      return true;
    }

    try {
      await axios.post(
        `${this.baseUrl}/api/sessions/${sessionName}/stop`,
        {},
        { headers: this.headers, timeout: this.timeoutMs }
      );
      return true;
    } catch (error: any) {
      try {
        await axios.post(
          `${this.baseUrl}/api/sessions/${sessionName}/logout`,
          {},
          { headers: this.headers, timeout: this.timeoutMs }
        );
        return true;
      } catch (err) {
        return false;
      }
    }
  }

  /**
   * Mengambil objek session lengkap (termasuk config webhooks) dari WAHA.
   * Mengembalikan null jika session belum ada / tidak dapat dijangkau.
   */
  public async getSession(session?: string): Promise<any | null> {
    const sessionName = session || this.session;

    if (this.shouldMock) {
      const status = this.mockSessionStatus.get(sessionName) ?? 'WORKING';
      // Session yang sudah dihapus/disconnect tidak boleh diklaim ada: alur
      // "Mulai Session" bergantung pada sinyal ini untuk membuat session baru.
      if (status === 'DISCONNECTED') return null;
      return { name: sessionName, status, config: {} };
    }

    try {
      const response = await axios.get(
        `${this.baseUrl}/api/sessions/${sessionName}`,
        { headers: this.headers, timeout: 5000 }
      );
      return response.data || null;
    } catch (err) {
      return null;
    }
  }

  public async updateSessionConfig(session: string, config: any): Promise<boolean> {
    if (this.shouldMock) return true;
    try {
      await axios.put(`${this.baseUrl}/api/sessions/${session}`, { config }, { headers: this.headers, timeout: this.timeoutMs });
      return true;
    } catch (err: any) {
      console.warn(`[WAHA API ERROR] updateSessionConfig failed for ${session}:`, err?.response?.data || err.message);
      return false;
    }
  }

  /**
   * Menghapus session WAHA beserta kredensialnya (DELETE /api/sessions/{name}).
   * Dipakai untuk re-pair (logout total) saat session FAILED / korup.
   * Mengembalikan true jika session berhasil dihapus (atau sudah tidak ada).
   */
  public async deleteSession(session?: string): Promise<boolean> {
    const sessionName = session || this.session;

    if (this.shouldMock) {
      this.mockSessionStatus.set(sessionName, 'DISCONNECTED');
      return true;
    }

    try {
      await axios.delete(
        `${this.baseUrl}/api/sessions/${sessionName}`,
        { headers: this.headers, timeout: this.timeoutMs }
      );
      return true;
    } catch (error: any) {
      // 404 = session tidak ada → dianggap sukses (tujuan akhir: bersih)
      const status = error?.response?.status || error?.response?.data?.status;
      if (status === 404) {
        return true;
      }
      console.warn(`[WAHA API ERROR] deleteSession failed for session ${sessionName}:`, error?.response?.data || error.message);
      return false;
    }
  }

  /**
   * Membuat session WAHA baru (POST /api/sessions) dengan config opsional
   * (mis. webhooks). Mempertahankan config lama penting saat re-pair agar
   * webhook bot tidak hilang. Mengembalikan 'CREATED'/'EXISTS'/'FAILED'.
   */
  public async createSession(session?: string, config?: any): Promise<string> {
    const sessionName = session || this.session;

    if (this.shouldMock) {
      // Session baru belum tersambung sampai startSession dipanggil.
      this.mockSessionStatus.set(sessionName, 'STOPPED');
      return 'CREATED';
    }

    try {
      await axios.post(
        `${this.baseUrl}/api/sessions`,
        { name: sessionName, config: config || {} },
        { headers: this.headers, timeout: this.timeoutMs }
      );
      return 'CREATED';
    } catch (error: any) {
      const status = error?.response?.status || error?.response?.data?.status;
      if (status === 409) {
        return 'EXISTS';
      }
      console.warn(`[WAHA API ERROR] createSession failed for session ${sessionName}:`, error?.response?.data || error.message);
      return 'FAILED';
    }
  }

  /**
   * Mengambil QR code autentikasi session WAHA (GET /api/{session}/auth/qr).
   * Menerima parameter session opsional (per-tenant); default ke session env.
   * Mengembalikan base64 QR beserta mimetype, atau null jika QR tidak tersedia/session tidak dalam mode SCAN_QR_CODE.
   */
  public async getAuthQr(session?: string): Promise<WahaQr | null> {
    const sessionName = session || this.session;

    if (this.shouldMock) {
      return { mimetype: 'image/png', data: MOCK_QR_BASE64 };
    }

    try {
      const response = await axios.get(
        `${this.baseUrl}/api/${sessionName}/auth/qr`,
        {
          headers: { ...this.headers, Accept: 'application/json' },
          timeout: this.timeoutMs,
        }
      );
      if (response.data && typeof response.data.data === 'string' && response.data.data) {
        return {
          mimetype: response.data.mimetype || 'image/png',
          data: response.data.data,
        };
      }
      return null;
    } catch (error: any) {
      console.warn(`[WAHA API ERROR] getAuthQr failed for session ${sessionName}:`, error?.response?.data || error.message);
      return null;
    }
  }

  /**
   * Helper untuk mengekstrak dan membangun variasi chatId & messageId
   * (e.g. jika messageId formatnya true_79770444427299@lid_3A5B... atau short key 3A5B...).
   */
  private buildWahaMessageCandidates(
    chatId: string,
    messageId: string,
    options?: WahaMessageCandidateOptions
  ): { chatIds: string[]; msgIds: string[] } {
    return buildCandidatesHelper(chatId, messageId, options);
  }

  /**
   * Menghapus / menarik pesan WhatsApp (Delete for Everyone / Revoke).
   * KNOWN #358 (A-005 & A-011): total deadline budget 12s + outboundOnly + safe fallback.
   */
  public async deleteMessage(chatId: string, messageId: string, everyone = true): Promise<boolean> {
    if (this.shouldMock) {
      console.log(`[WAHA MOCK] deleteMessage: chat=${chatId}, msgId=${messageId}, everyone=${everyone}`);
      return true;
    }

    const { chatIds, msgIds } = this.buildWahaMessageCandidates(chatId, messageId, { outboundOnly: true });
    const sessionName = this.session;
    const deadline = Date.now() + 12_000;

    // 1. Primary: DELETE /api/{session}/chats/{chatId}/messages/{messageId}
    const primary = await tryWahaMessageEndpoint({
      chatIds,
      msgIds,
      deadline,
      baseTimeoutMs: this.timeoutMs,
      attempt: (cId, mId, timeout) =>
        this.runSerialized(() =>
          this.withRetry('deleteMessage', () =>
            axios.delete(
              `${this.baseUrl}/api/${sessionName}/chats/${encodeURIComponent(cId)}/messages/${encodeURIComponent(mId)}`,
              { params: { everyone }, headers: this.headers, timeout }
            )
          )
        ),
    });
    if (primary.ok) return true;

    // 2. Fallback: POST /api/messages/delete
    const fallback = await tryWahaMessageEndpoint({
      chatIds,
      msgIds,
      deadline,
      baseTimeoutMs: this.timeoutMs,
      attempt: (cId, mId, timeout) =>
        this.runSerialized(() =>
          this.withRetry('deleteMessageFallback', () =>
            axios.post(
              `${this.baseUrl}/api/messages/delete`,
              { session: sessionName, chatId: cId, messageId: mId, everyone },
              { headers: this.headers, timeout }
            )
          )
        ),
    });
    if (fallback.ok) return true;

    const lastErr = fallback.lastErr || primary.lastErr;
    console.error(`[WAHA API ERROR] deleteMessage failed for chat=${chatId}, msg=${messageId}:`, lastErr?.response?.data || lastErr?.message);
    if (lastErr?.response?.status === 404 || lastErr?.response?.status === 500) {
      throw new Error('Pesan tidak ditemukan di server WhatsApp (kemungkinan sudah ditarik atau tersinkron dari sesi lama).');
    }
    throw lastErr || new Error('Gagal menghapus pesan di WhatsApp.');
  }

  /**
   * Mengedit teks pesan WhatsApp yang sudah terkirim (hanya outbound <= 15 menit).
   * KNOWN #358 (A-005 & A-011): total deadline budget 12s + outboundOnly + safe fallback.
   */
  public async editMessage(chatId: string, messageId: string, newText: string): Promise<boolean> {
    const normalizedText = normalizeWhatsAppFormat(newText);

    if (this.shouldMock) {
      console.log(`[WAHA MOCK] editMessage: chat=${chatId}, msgId=${messageId}, text="${normalizedText}"`);
      return true;
    }

    const { chatIds, msgIds } = this.buildWahaMessageCandidates(chatId, messageId, { outboundOnly: true });
    const sessionName = this.session;
    const deadline = Date.now() + 12_000;

    // 1. Primary: PUT /api/{session}/chats/{chatId}/messages/{messageId}
    const primary = await tryWahaMessageEndpoint({
      chatIds,
      msgIds,
      deadline,
      baseTimeoutMs: this.timeoutMs,
      attempt: (cId, mId, timeout) =>
        this.runSerialized(() =>
          this.withRetry('editMessage', () =>
            axios.put(
              `${this.baseUrl}/api/${sessionName}/chats/${encodeURIComponent(cId)}/messages/${encodeURIComponent(mId)}`,
              { text: normalizedText },
              { headers: this.headers, timeout }
            )
          )
        ),
    });
    if (primary.ok) return true;

    // 2. Fallback: POST /api/messages/edit
    const fallback = await tryWahaMessageEndpoint({
      chatIds,
      msgIds,
      deadline,
      baseTimeoutMs: this.timeoutMs,
      attempt: (cId, mId, timeout) =>
        this.runSerialized(() =>
          this.withRetry('editMessageFallback', () =>
            axios.post(
              `${this.baseUrl}/api/messages/edit`,
              { session: sessionName, chatId: cId, messageId: mId, text: normalizedText },
              { headers: this.headers, timeout }
            )
          )
        ),
    });
    if (fallback.ok) return true;

    const lastErr = fallback.lastErr || primary.lastErr;
    console.error(`[WAHA API ERROR] editMessage failed for chat=${chatId}, msg=${messageId}:`, lastErr?.response?.data || lastErr?.message);
    if (lastErr?.response?.status === 404 || lastErr?.response?.status === 500) {
      throw new Error('Pesan tidak ditemukan di server WhatsApp atau sudah melewati batas waktu pengeditan (15 menit).');
    }
    throw lastErr || new Error('Gagal mengedit pesan di WhatsApp.');
  }

  /**
   * Mengirim reaksi emotikon ke pesan WhatsApp tertentu.
   * Format reaksi emoji (mis. "👍", "❤️", "😂") atau "" (string kosong) untuk menghapus reaksi.
   */
  public async sendReaction(chatId: string, messageId: string, emoji: string): Promise<boolean> {
    if (this.shouldMock) {
      console.log(`[WAHA MOCK] sendReaction: chat=${chatId}, msgId=${messageId}, emoji="${emoji}"`);
      return true;
    }

    const { chatIds, msgIds } = this.buildWahaMessageCandidates(chatId, messageId);
    const sessionName = this.session;
    let lastErr: any = null;

    // 1. WAHA standard: PUT /api/reaction — body hanya { session, messageId, reaction }
    //    (chatId tidak diperlukan; WAHA resolve chat dari messageId saja)
    for (const mId of msgIds) {
      try {
        const response = await this.runSerialized(() =>
          this.withRetry('sendReaction', () =>
            axios.put(
              `${this.baseUrl}/api/reaction`,
              {
                session: sessionName,
                messageId: mId,
                reaction: emoji || '',
              },
              {
                headers: this.headers,
                timeout: this.timeoutMs,
              }
            )
          )
        );
        if (response.status >= 200 && response.status < 300) {
          return true;
        }
      } catch (err: any) {
        lastErr = err;
      }
    }

    // 2. Fallback: POST /api/sendReaction (beberapa versi WAHA)
    for (const cId of chatIds) {
      for (const mId of msgIds) {
        try {
          const response = await this.runSerialized(() =>
            this.withRetry('sendReactionPost', () =>
              axios.post(
                `${this.baseUrl}/api/sendReaction`,
                {
                  session: sessionName,
                  chatId: cId,
                  messageId: mId,
                  reaction: emoji || '',
                },
                {
                  headers: this.headers,
                  timeout: this.timeoutMs,
                }
              )
            )
          );
          if (response.status >= 200 && response.status < 300) {
            return true;
          }
        } catch (err: any) {
          lastErr = err;
        }
      }
    }

    // 3. Fallback: POST /api/{session}/chats/{chatId}/messages/{messageId}/reaction
    for (const cId of chatIds) {
      for (const mId of msgIds) {
        try {
          const response = await this.runSerialized(() =>
            this.withRetry('sendReactionChatFallback', () =>
              axios.post(
                `${this.baseUrl}/api/${sessionName}/chats/${encodeURIComponent(cId)}/messages/${encodeURIComponent(mId)}/reaction`,
                { reaction: emoji || '' },
                {
                  headers: this.headers,
                  timeout: this.timeoutMs,
                }
              )
            )
          );
          if (response.status >= 200 && response.status < 300) {
            return true;
          }
        } catch (postErr: any) {
          lastErr = postErr;
        }
      }
    }

    console.error(`[WAHA API ERROR] sendReaction failed for chat=${chatId}, msg=${messageId}:`, lastErr?.response?.data || lastErr?.message);
    throw lastErr || new Error('Gagal mengirim reaksi emotikon ke WhatsApp.');
  }
}

export const wahaClient = new WahaClient();
