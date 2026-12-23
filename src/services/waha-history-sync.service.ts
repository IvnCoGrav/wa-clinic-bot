import { prisma } from '../db/client';
import { wahaClient, WahaClient } from '../integrations/waha/client';
import { Direction } from '@prisma/client';
import { customerService } from './customer.service';
import { conversationService } from './conversation.service';
import { messageService } from './message.service';
import { getLiveChatHub } from './live-chat-hub.service';
import { DEFAULT_TENANT_ID } from '../config/tenant';
import { isDummyOrTestContact } from '../utils/dummy-filter';
import { isGenericCustomerName } from '../utils/name-sanitizer';
import { logBestEffortError } from '../utils/safe-catch';
import { parseProviderTimestamp } from './ingress/inbound-guard.service';
import { resolveChatIdentity } from '../domain/waha-chat-identity';
import { extractWahaLocation, type WahaLocationParseResult } from '../utils/waha-location-parser';

export interface WahaHistorySyncResult {
  success: boolean;
  syncedChats: number;
  skippedChats: number;
  syncedMessages: number;
  totalChats: number;
  nextOffset: number;
  hasMore: boolean;
  truncated?: boolean;
  error?: string;
}

export interface BackgroundSyncProgress {
  isSyncing: boolean;
  status: 'idle' | 'in_progress' | 'completed' | 'failed' | 'cancelled';
  syncedChats: number;
  skippedChats: number;
  syncedMessages: number;
  totalChats: number;
  currentChatName?: string;
  currentOffset: number;
  truncated?: boolean;
  error?: string;
  startedAt?: Date;
  completedAt?: Date;
}

const DEFAULT_BATCH = 50;
const DEFAULT_MESSAGES_PER_CHAT = 100;

/**
 * AUDIT FASE 3 (K-03): tentukan session WAHA milik tenant.
 * Tenant yang punya `waha_session_id` TIDAK BOLEH memakai session env global
 * (itu milik tenant default). Diekspor murni agar bisa diuji adversarial.
 */
export function resolveWahaSessionKey(
  tenantSession?: string | null,
  envSession?: string | null
): string {
  const env = (envSession || 'default').trim() || 'default';
  const own = (tenantSession || '').trim();
  return own || env;
}

/**
 * Ekstraksi nama customer dari isi pesan/form reservasi jika kontak tidak memiliki pushname di WA
 */
function extractCustomerNameFromMessages(messages: { body: string; fromMe?: boolean }[]): string | undefined {
  for (const m of messages) {
    if (!m.body || m.fromMe) continue;
    const text = m.body;
    const match = text.match(/(?:Nama(?:\s+Bunda|\s+Moms|\s+Ibu|\s+Pasien|\s+Lengkap|\s+Pemesan)?\s*[:=]\s*)([A-Za-z\s'.]{3,35})/i);
    if (match && match[1]) {
      const candidate = match[1].trim();
      if (!/^(alamat|jadwal|tanggal|treatment|paket|pilihan|kelurahan|kecamatan|terapi|pijat|surabaya|sidoarjo)/i.test(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

function isMediaOrNonText(m: any): boolean {
  const type = String(m?.type || '').toLowerCase();
  return (
    type === 'ptt' ||
    type === 'audio' ||
    type === 'voice' ||
    type === 'voice_note' ||
    type === 'image' ||
    type === 'video' ||
    type === 'document' ||
    type === 'sticker' ||
    type === 'location' ||
    type === 'live_location' ||
    type === 'livelocation' ||
    type === 'live_location_message'
  );
}

function resolveMediaPlaceholder(msgType: string): string {
  const t = (msgType || '').toLowerCase();
  if (t === 'ptt' || t === 'voice' || t === 'voice_note') return '[VOICE_NOTE]';
  if (t === 'audio') return '[AUDIO]';
  if (t === 'image') return '[IMAGE]';
  if (t === 'video') return '[VIDEO]';
  if (t === 'document') return '[DOCUMENT]';
  if (t === 'location') return '[LOCATION]';
  if (t === 'live_location' || t === 'livelocation' || t === 'live_location_message') return '[LIVE_LOCATION]';
  return '[MEDIA]';
}

interface HistoryLocationInfo {
  parse: WahaLocationParseResult;
  isLive: boolean;
  address?: string;
  name?: string;
  accuracyM: number | null;
}

/**
 * [FASE 6D] Baca lokasi dari satu pesan history WAHA memakai parser kanonis
 * (`extractWahaLocation`) + metadata alamat/akurasi bila tersedia. Tidak ada
 * regex koordinat baru; bentuk payload history bisa top-level maupun `_data.message`.
 */
function readHistoryLocation(msg: any): HistoryLocationInfo {
  const parse = extractWahaLocation(msg);
  const locMsg =
    msg?._data?.message?.locationMessage ||
    msg?.message?.locationMessage ||
    msg?._data?.message?.liveLocationMessage ||
    msg?.message?.liveLocationMessage ||
    null;
  const rawType = String(msg?.type || '').toLowerCase();
  const isLive = Boolean(
    msg?._data?.message?.liveLocationMessage ||
      msg?.message?.liveLocationMessage ||
      rawType === 'live_location' ||
      rawType === 'livelocation' ||
      rawType === 'live_location_message'
  );
  const pickText = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const accuracyRaw = msg?.location?.accuracy ?? locMsg?.accuracyInMeters;
  return {
    parse,
    isLive,
    address: pickText(msg?.location?.address) || pickText(locMsg?.address),
    name: pickText(msg?.location?.name) || pickText(locMsg?.name),
    accuracyM: typeof accuracyRaw === 'number' && Number.isFinite(accuracyRaw) ? accuracyRaw : null,
  };
}

/**
 * Sinkronisasi history chat dari WAHA ke DB bot (mirip WhatsApp Web):
 * - Ambil daftar chat dan contacts lengkap dari WAHA (matching by address book name & pushname).
 * - Per chat: resolusi LID -> nomor HP, upsert customer + conversation + messages.
 * - Dedupe by wa_message_id → aman dijalankan ulang (idempoten).
 * - Skip: grup (@g.us), broadcast, nomor sandbox test (6289999), chat tanpa nomor valid.
 * - Mendukung sinkronisasi penuh di latar belakang (Background Full Sync) dengan SSE progress.
 */
export class WahaHistorySyncService {
  private syncProgressMap = new Map<string, BackgroundSyncProgress>();
  /**
   * AUDIT FASE 3 (K-03/LC-07): penanda RUN (bukan flag boolean bersama).
   * Start baru menimpa token → loop lama otomatis berhenti walau flag tidak
   * sempat di-reset, sehingga dua sync tidak pernah berjalan paralel.
   */
  private syncRunTokens = new Map<string, number>();
  private runCounter = 0;
  private wahaClients = new Map<string, WahaClient>();

  /**
   * Resolusi client WAHA per-tenant (tenants.waha_session_id). Jangan memakai
   * singleton global untuk mengimpor chat tenant lain (K-03).
   */
  private async resolveWahaClient(tenantId: string): Promise<WahaClient> {
    const envSession = (process.env.WAHA_SESSION || 'default').trim() || 'default';
    let sessionId = envSession;
    try {
      const { whatsappProviderService } = await import('./whatsapp-provider.service');
      sessionId = await whatsappProviderService.getSessionIdForTenant(tenantId);
    } catch (_scErr2) {
      logBestEffortError('waha_history_sync.best_effort', _scErr2);
    }
    const key = resolveWahaSessionKey(sessionId, envSession);
    if (key === envSession) return wahaClient;
    let client = this.wahaClients.get(key);
    if (!client) {
      client = new WahaClient({ session: key });
      this.wahaClients.set(key, client);
    }
    return client;
  }

  public getBackgroundSyncStatus(tenantId = DEFAULT_TENANT_ID): BackgroundSyncProgress {
    return (
      this.syncProgressMap.get(tenantId) || {
        isSyncing: false,
        status: 'idle',
        syncedChats: 0,
        skippedChats: 0,
        syncedMessages: 0,
        totalChats: 0,
        currentOffset: 0,
      }
    );
  }

  public stopBackgroundSync(tenantId = DEFAULT_TENANT_ID): boolean {
    const current = this.syncProgressMap.get(tenantId);
    if (!current || !current.isSyncing) return false;
    // Invalidate token run yang sedang berjalan (loop akan berhenti sendiri).
    this.syncRunTokens.set(tenantId, -1);
    current.status = 'cancelled';
    current.isSyncing = false;
    this.publishProgress(tenantId, current);
    return true;
  }

  private publishProgress(tenantId: string, progress: BackgroundSyncProgress) {
    try {
      getLiveChatHub()
        .publish({
          type: 'sync.progress',
          tenantId,
          payload: { ...progress },
        })
        .catch((_scErr2) => logBestEffortError('waha_history_sync.livechat_hub', _scErr2));
    } catch (_) { logBestEffortError('waha_history_sync.livechat_hub', _); }
  }

  public async startBackgroundFullSync(
    messagesPerChat = DEFAULT_MESSAGES_PER_CHAT,
    tenantId = DEFAULT_TENANT_ID
  ): Promise<{ started: boolean; message: string; progress: BackgroundSyncProgress }> {
    const current = this.getBackgroundSyncStatus(tenantId);
    if (current.isSyncing) {
      return {
        started: false,
        message: 'Sinkronisasi riwayat obrolan di latar belakang sedang berjalan.',
        progress: current,
      };
    }

    const runToken = ++this.runCounter;
    this.syncRunTokens.set(tenantId, runToken);
    const initialProgress: BackgroundSyncProgress = {
      isSyncing: true,
      status: 'in_progress',
      syncedChats: 0,
      skippedChats: 0,
      syncedMessages: 0,
      totalChats: 0,
      currentOffset: 0,
      startedAt: new Date(),
    };
    this.syncProgressMap.set(tenantId, initialProgress);
    this.publishProgress(tenantId, initialProgress);

    // Jalankan loop sinkronisasi di background tanpa memblokir HTTP request
    void (async () => {
      try {
        console.log(`[WAHA BACKGROUND SYNC] Memulai sinkronisasi seluruh chat di background untuk tenant: ${tenantId}...`);
        const client = await this.resolveWahaClient(tenantId);

        // 1. Fetch seluruh contacts dari WAHA untuk matching nama buku telepon / pushname
        const contacts = await client.getAllContacts();
        const contactMap = new Map<string, string>();
        for (const c of contacts) {
          const contactName = (c.name || c.pushname || c.shortName || '').trim();
          if (!contactName) continue;
          const clean = (c.id || '').replace(/@.*$/, '');
          if (clean) {
            contactMap.set(clean, contactName);
            contactMap.set(`${clean}@c.us`, contactName);
            contactMap.set(`${clean}@s.whatsapp.net`, contactName);
          }
          if (c.id) contactMap.set(c.id, contactName);
        }

        // WAHA default limit=20 → WAJIB paginasi agar seluruh chat terbaca.
        const chatsResult = await client.getAllChatsWithMeta({
          pageSize: 200,
          shouldContinue: () => this.syncRunTokens.get(tenantId) === runToken,
          onPage: (collected) => {
            if (this.syncRunTokens.get(tenantId) !== runToken) return;
            initialProgress.totalChats = collected;
            this.publishProgress(tenantId, initialProgress);
          },
        });
        const chats = chatsResult.chats;
        const totalChats = chats.length;
        initialProgress.totalChats = totalChats;
        initialProgress.truncated = chatsResult.truncated === true;
        this.publishProgress(tenantId, initialProgress);

        // Dibatalkan saat masih mengambil daftar chat → tutup rapi, jangan lanjut.
        if (this.syncRunTokens.get(tenantId) !== runToken) {
          initialProgress.status = 'cancelled';
          initialProgress.isSyncing = false;
          this.publishProgress(tenantId, initialProgress);
          return;
        }

        let offset = 0;
        const batchSize = 10; // Batch per 10 chat agar responsif & tidak membebani memori

        while (offset < totalChats) {
          if (this.syncRunTokens.get(tenantId) !== runToken) {
            console.log(`[WAHA BACKGROUND SYNC] Dibatalkan oleh admin pada offset ${offset}/${totalChats}`);
            initialProgress.status = 'cancelled';
            initialProgress.isSyncing = false;
            this.publishProgress(tenantId, initialProgress);
            return;
          }

          const batch = chats.slice(offset, offset + batchSize);
          for (const chat of batch) {
            if (this.syncRunTokens.get(tenantId) !== runToken) break;

            // LID yang gagal dipetakan ke nomor HP WAJIB di-skip. Fallback ke
            // digit LID pernah membuat 238 customer palsu (insiden 2026-12-01).
            let resolvedPhone: string | null = null;
            if (chat.id.includes('@lid')) {
              try {
                resolvedPhone = await client.getPhoneNumberFromLid(chat.id);
              } catch (e) {
                resolvedPhone = null;
              }
            }
            const identity = resolveChatIdentity({ chatId: chat.id, resolvedPhone });
            if (identity.action === 'skip' || isDummyOrTestContact(identity.phone, chat.name)) {
              initialProgress.skippedChats++;
              continue;
            }
            const phone = identity.phone;
            const targetChatId = identity.targetChatId;

            const rawMessages = await client.getMessages(targetChatId, messagesPerChat);
            const validMessages = (rawMessages || [])
              .filter((m) => (m.body && typeof m.body === 'string' && m.body.trim().length > 0) || isMediaOrNonText(m) || extractWahaLocation(m).isLocationMsgType)
              .sort((a, b) => ((a as any).timestamp || 0) - ((b as any).timestamp || 0));

            // Jangan buat customer/conversation kosong untuk chat tanpa pesan valid.
            if (validMessages.length === 0) {
              initialProgress.skippedChats++;
              continue;
            }

            // Matching nama dari contacts buku telepon / pushname / chat name / form text
            let customerName = chat.name || contactMap.get(phone) || contactMap.get(chat.id) || undefined;
            if (!customerName) {
              try {
                const contact = await client.getContact(phone);
                customerName = (contact?.name || contact?.pushname || contact?.shortName || '').trim() || undefined;
              } catch (e) { logBestEffortError('waha_history_sync.wa_getContact', e); }
            }
            if (!customerName) {
              customerName = extractCustomerNameFromMessages(validMessages);
            }

            initialProgress.currentChatName = customerName || phone;

            const customer = await customerService.getOrCreateCustomer(phone, customerName, tenantId, {
              skipFollowUpScheduling: true,
            });

            const isCurrentGeneric = !customer.name || isGenericCustomerName(customer.name);
            if (customerName && isCurrentGeneric && !isGenericCustomerName(customerName)) {
              try {
                await customerService.updateCustomerName(customer.id, customerName, tenantId, { source: 'sync' });
                customer.name = customerName;
              } catch (e) { logBestEffortError('waha_history_sync.customer_updateCustomerName', e); }
            }
            if (customerName && !(customer as any).whatsapp_push_name) {
              (customer as any).whatsapp_push_name = customerName;
              try {
                await prisma.customer.update({
                  where: { id: customer.id },
                  data: { whatsapp_push_name: customerName },
                });
              } catch (_) { logBestEffortError('waha_history_sync.customer_update', _); }
            }

            const conversation = await conversationService.getOrCreateConversation(customer.id, tenantId);

            let chatSynced = 0;
            let latestMsgDate: Date | null = null;

            for (const msg of validMessages) {
              if (!msg.id) continue;

              const rawTimestamp = (msg as any).timestamp ?? (msg as any).t ?? (msg as any)._data?.t ?? (msg as any).messageTimestamp;
              let msgDate = parseProviderTimestamp(rawTimestamp);
              if (!msgDate && rawTimestamp) {
                const d = new Date(rawTimestamp);
                if (!isNaN(d.getTime())) msgDate = d;
              }
              if (msgDate && (!latestMsgDate || msgDate > latestMsgDate)) {
                latestMsgDate = msgDate;
              }

              const duplicate = await messageService.isDuplicateMessage(msg.id, tenantId);
              if (duplicate) continue;

              let content = typeof msg.body === 'string' ? msg.body.trim() : '';
              const msgType = String((msg as any).type || '').toLowerCase();
              // [FASE 6D] Lokasi history dibaca parser kanonis & disimpan koordinatnya,
              // bukan dibuang jadi placeholder media.
              const locInfo = readHistoryLocation(msg as any);
              const locParse = locInfo.parse;
              const isLocationMsg =
                locParse.hasRealLocation || locParse.isLocationMsgType || /^(live_?location|location)$/i.test(msgType);
              const isMedia = isMediaOrNonText(msg) && !isLocationMsg;

              if (!content) {
                content = resolveMediaPlaceholder(locInfo.isLive ? 'live_location' : msgType);
              }

              let payloadRaw: any = undefined;
              if (locParse.hasRealLocation) {
                payloadRaw = {
                  id: msg.id,
                  type: locInfo.isLive ? 'live_location' : 'location',
                  location: {
                    latitude: locParse.rawLat,
                    longitude: locParse.rawLng,
                    ...(locInfo.isLive ? { isLive: true } : {}),
                    ...(locInfo.address ? { address: locInfo.address } : {}),
                    ...(locInfo.name ? { name: locInfo.name } : {}),
                  },
                };
              } else if (isMedia) {
                try {
                  const { mediaService } = await import('./media.service');
                  const buffer = await client.downloadMedia(msg.id, targetChatId);
                  if (buffer && buffer.length > 0) {
                    let mimeType = (msg as any).media?.mimetype || (msg as any).mimetype || (msg as any).mime_type;
                    if (!mimeType) {
                      if (msgType === 'ptt' || msgType === 'voice' || msgType === 'voice_note' || msgType === 'audio') {
                        mimeType = 'audio/ogg';
                      } else if (msgType === 'image') {
                        mimeType = 'image/jpeg';
                      } else if (msgType === 'video') {
                        mimeType = 'video/mp4';
                      } else if (msgType === 'document') {
                        mimeType = 'application/pdf';
                      } else {
                        mimeType = 'application/octet-stream';
                      }
                    }
                    const saved = await mediaService.saveInboundMedia({
                      tenantId,
                      buffer,
                      mimeType,
                    });
                    payloadRaw = {
                      id: msg.id,
                      type: msgType,
                      media: {
                        url: saved.hdUrl || saved.thumbUrl,
                        hdUrl: saved.hdUrl,
                        thumbUrl: saved.thumbUrl,
                        mimeType,
                        fileName: (msg as any).media?.filename || (msg as any).fileName || undefined,
                      },
                    };
                  }
                } catch (_scErr4) {
                  logBestEffortError('waha_history_sync.best_effort', _scErr4);
                }
              }

              await messageService.logMessage({
                tenantId,
                conversationId: conversation.id,
                direction: msg.fromMe ? Direction.OUTBOUND : Direction.INBOUND,
                content,
                waMessageId: msg.id,
                senderType: msg.fromMe ? 'BOT' : undefined,
                senderName: msg.fromMe ? 'Bot' : undefined,
                createdAt: msgDate,
                readAt: msgDate || new Date(),
                isHistorical: true,
                skipMqlEvaluation: true,
                payloadRaw,
              });
              chatSynced++;
              // [FASE 6D/D8] Ingest GPS history lewat seam kanonis. Guard timestamp
              // ada di ingestGpsPin; TIDAK memanggil markShareLocationSent/notifikasi.
              if (!msg.fromMe && locParse.hasRealLocation) {
                try {
                  const { locationIngestService, buildPinIncomingMessage } = await import('./location-ingest.service');
                  await locationIngestService.ingestGpsPin({
                    customer,
                    incomingMessage: buildPinIncomingMessage({
                      latitude: locParse.rawLat,
                      longitude: locParse.rawLng,
                      address: locInfo.address,
                      name: locInfo.name,
                      isLive: locInfo.isLive,
                      accuracyM: locInfo.accuracyM,
                    }),
                    tenantId,
                    source: 'history',
                    messageTimestamp: msgDate ?? undefined,
                  });
                } catch (e: any) {
                  console.warn(
                    JSON.stringify({ event: 'HISTORY_LOCATION_INGEST_ERROR', waMessageId: msg.id, error: e?.message || String(e) })
                  );
                }
              }
            }

            if (latestMsgDate) {
              try {
                // AUDIT FASE 3: tenant-scoped + JANGAN mundurkan last_message_at
                // bila DB sudah punya pesan yang lebih baru (anti urutan chat rusak).
                await prisma.conversation.updateMany({
                  where: {
                    id: conversation.id,
                    tenant_id: tenantId,
                    last_message_at: { lt: latestMsgDate },
                  },
                  data: {
                    last_message_at: latestMsgDate,
                    updated_at: latestMsgDate,
                  },
                });
                const memConv = conversationService.getMemoryConversations().find((c) => c.id === conversation.id && (!tenantId || c.tenant_id === tenantId));
                if (memConv) {
                  const existingTs = memConv.last_message_at ? new Date(memConv.last_message_at).getTime() : 0;
                  if (!existingTs || existingTs < latestMsgDate.getTime()) {
                    memConv.last_message_at = latestMsgDate;
                    memConv.updated_at = latestMsgDate;
                  }
                }
              } catch (_) { logBestEffortError('waha_history_sync.conversation_updateMany', _); }
            }

            initialProgress.syncedMessages += chatSynced;
            initialProgress.syncedChats++;
          }

          offset += batchSize;
          initialProgress.currentOffset = offset;
          this.publishProgress(tenantId, initialProgress);

          // Jeda 50ms antar batch
          await new Promise((resolve) => setTimeout(resolve, 50));
        }

        initialProgress.status = 'completed';
        initialProgress.isSyncing = false;
        initialProgress.completedAt = new Date();
        this.publishProgress(tenantId, initialProgress);
        console.log(`[WAHA BACKGROUND SYNC] Selesai: ${initialProgress.syncedChats} chat disinkronkan (${initialProgress.syncedMessages} pesan baru).`);
      } catch (err: any) {
        console.error('[WAHA BACKGROUND SYNC ERROR]', err);
        initialProgress.status = 'failed';
        initialProgress.isSyncing = false;
        initialProgress.error = err.message;
        this.publishProgress(tenantId, initialProgress);
      }
    })();

    return {
      started: true,
      message: 'Sinkronisasi riwayat obrolan di latar belakang berhasil dimulai.',
      progress: initialProgress,
    };
  }

  public async syncChats(
    limit = DEFAULT_BATCH,
    offset = 0,
    messagesPerChat = DEFAULT_MESSAGES_PER_CHAT,
    tenantId = DEFAULT_TENANT_ID
  ): Promise<WahaHistorySyncResult> {
    try {
      const client = await this.resolveWahaClient(tenantId);
      const contacts = await client.getAllContacts();
      const contactMap = new Map<string, string>();
      for (const c of contacts) {
        const contactName = (c.name || c.pushname || c.shortName || '').trim();
        if (!contactName) continue;
        const clean = (c.id || '').replace(/@.*$/, '');
        if (clean) {
          contactMap.set(clean, contactName);
          contactMap.set(`${clean}@c.us`, contactName);
          contactMap.set(`${clean}@s.whatsapp.net`, contactName);
        }
        if (c.id) contactMap.set(c.id, contactName);
      }

      // Paginasi penuh: batch offset/limit tetap dipotong di bawah, tetapi
      // daftar sumbernya tidak lagi dibatasi 20 chat oleh WAHA.
      // [AG][M-3] Bawa metadata truncated apa adanya (cap WAHA) agar UI tidak klaim selesai penuh.
      const chatsMeta = await client.getAllChatsWithMeta({ pageSize: 200 });
      const chats = chatsMeta.chats;
      const totalChats = chats.length;
      const truncated = chatsMeta.truncated === true;
      const batch = chats.slice(offset, offset + limit);

      let syncedChats = 0;
      let skippedChats = 0;
      let syncedMessages = 0;

      for (const chat of batch) {
        // Lewati grup WhatsApp & broadcast/status
        if (chat.id.includes('@g.us') || chat.id.includes('broadcast') || chat.id.includes('@newsletter')) {
          skippedChats++;
          continue;
        }

        // LID yang gagal dipetakan ke nomor HP WAJIB di-skip. Fallback ke
        // digit LID pernah membuat 238 customer palsu (insiden 2026-12-01).
        let resolvedPhone: string | null = null;
        if (chat.id.includes('@lid')) {
          try {
            resolvedPhone = await client.getPhoneNumberFromLid(chat.id);
          } catch (e) {
            resolvedPhone = null;
          }
        }
        const identity = resolveChatIdentity({ chatId: chat.id, resolvedPhone });
        if (identity.action === 'skip' || isDummyOrTestContact(identity.phone, chat.name)) {
          skippedChats++;
          continue;
        }
        const phone = identity.phone;
        const targetChatId = identity.targetChatId;

        const rawMessages = await client.getMessages(targetChatId, messagesPerChat);
        const validMessages = (rawMessages || [])
          .filter((m) => (m.body && typeof m.body === 'string' && m.body.trim().length > 0) || isMediaOrNonText(m) || extractWahaLocation(m).isLocationMsgType)
          .sort((a, b) => ((a as any).timestamp || 0) - ((b as any).timestamp || 0));

        // Jangan buat customer/conversation kosong untuk chat tanpa pesan valid.
        if (validMessages.length === 0) {
          skippedChats++;
          continue;
        }

        // Matching nama dari contacts buku telepon / pushname / chat name / form text
        let customerName = chat.name || contactMap.get(phone) || contactMap.get(chat.id) || undefined;
        if (!customerName) {
          try {
            const contact = await client.getContact(phone);
            customerName = (contact?.name || contact?.pushname || contact?.shortName || '').trim() || undefined;
          } catch (e) { logBestEffortError('waha_history_sync.wa_getContact', e); }
        }
        if (!customerName) {
          customerName = extractCustomerNameFromMessages(validMessages);
        }

        const customer = await customerService.getOrCreateCustomer(phone, customerName, tenantId, {
          skipFollowUpScheduling: true, // history lama tidak boleh memicu follow-up baru
        });

        // Backfill nama customer lama HANYA bila nama di DB saat ini masih kosong/generic
        const isCurrentGeneric = !customer.name || isGenericCustomerName(customer.name);
        if (customerName && isCurrentGeneric && !isGenericCustomerName(customerName)) {
          try {
            await customerService.updateCustomerName(customer.id, customerName, tenantId, { source: 'sync' });
            customer.name = customerName;
          } catch (e) {
            logBestEffortError('waha_history_sync.customer_updateCustomerName', e);
          }
        }
        if (customerName && !(customer as any).whatsapp_push_name) {
          (customer as any).whatsapp_push_name = customerName;
          try {
            await prisma.customer.update({
              where: { id: customer.id },
              data: { whatsapp_push_name: customerName },
            });
          } catch (_) { logBestEffortError('waha_history_sync.customer_update', _); }
        }
        const conversation = await conversationService.getOrCreateConversation(customer.id, tenantId);

        let chatSynced = 0;
        let latestMsgDate: Date | null = null;

        for (const msg of validMessages) {
          if (!msg.id) continue;

          const rawTimestamp = (msg as any).timestamp ?? (msg as any).t ?? (msg as any)._data?.t ?? (msg as any).messageTimestamp;
          let msgDate = parseProviderTimestamp(rawTimestamp);
          if (!msgDate && rawTimestamp) {
            const d = new Date(rawTimestamp);
            if (!isNaN(d.getTime())) msgDate = d;
          }
          if (msgDate && (!latestMsgDate || msgDate > latestMsgDate)) {
            latestMsgDate = msgDate;
          }

          const duplicate = await messageService.isDuplicateMessage(msg.id, tenantId);
          if (duplicate) continue;

          let content = typeof msg.body === 'string' ? msg.body.trim() : '';
          const msgType = String((msg as any).type || '').toLowerCase();
          // [FASE 6D] Lokasi history dibaca parser kanonis & disimpan koordinatnya,
          // bukan dibuang jadi placeholder media.
          const locInfo = readHistoryLocation(msg as any);
          const locParse = locInfo.parse;
          const isLocationMsg =
            locParse.hasRealLocation || locParse.isLocationMsgType || /^(live_?location|location)$/i.test(msgType);
          const isMedia = isMediaOrNonText(msg) && !isLocationMsg;

          if (!content) {
            content = resolveMediaPlaceholder(locInfo.isLive ? 'live_location' : msgType);
          }

          let payloadRaw: any = undefined;
          if (locParse.hasRealLocation) {
            payloadRaw = {
              id: msg.id,
              type: locInfo.isLive ? 'live_location' : 'location',
              location: {
                latitude: locParse.rawLat,
                longitude: locParse.rawLng,
                ...(locInfo.isLive ? { isLive: true } : {}),
                ...(locInfo.address ? { address: locInfo.address } : {}),
                ...(locInfo.name ? { name: locInfo.name } : {}),
              },
            };
          } else if (isMedia) {
            try {
              const { mediaService } = await import('./media.service');
              const buffer = await client.downloadMedia(msg.id, targetChatId);
              if (buffer && buffer.length > 0) {
                let mimeType = (msg as any).media?.mimetype || (msg as any).mimetype || (msg as any).mime_type;
                if (!mimeType) {
                  if (msgType === 'ptt' || msgType === 'voice' || msgType === 'voice_note' || msgType === 'audio') {
                    mimeType = 'audio/ogg';
                  } else if (msgType === 'image') {
                    mimeType = 'image/jpeg';
                  } else if (msgType === 'video') {
                    mimeType = 'video/mp4';
                  } else if (msgType === 'document') {
                    mimeType = 'application/pdf';
                  } else {
                    mimeType = 'application/octet-stream';
                  }
                }
                const saved = await mediaService.saveInboundMedia({
                  tenantId,
                  buffer,
                  mimeType,
                });
                payloadRaw = {
                  id: msg.id,
                  type: msgType,
                  media: {
                    url: saved.hdUrl || saved.thumbUrl,
                    hdUrl: saved.hdUrl,
                    thumbUrl: saved.thumbUrl,
                    mimeType,
                    fileName: (msg as any).media?.filename || (msg as any).fileName || undefined,
                  },
                };
              }
            } catch (_scErr3) {
              logBestEffortError('waha_history_sync.best_effort', _scErr3);
            }
          }

          await messageService.logMessage({
            tenantId,
            conversationId: conversation.id,
            direction: msg.fromMe ? Direction.OUTBOUND : Direction.INBOUND,
            content,
            waMessageId: msg.id,
            senderType: msg.fromMe ? 'BOT' : undefined,
            senderName: msg.fromMe ? 'Bot' : undefined,
            createdAt: msgDate,
            readAt: msgDate || new Date(),
            isHistorical: true,
            skipMqlEvaluation: true,
            payloadRaw,
          });
          chatSynced++;
          // [FASE 6D/D8] Ingest GPS history lewat seam kanonis. Guard timestamp
          // ada di ingestGpsPin; TIDAK memanggil markShareLocationSent/notifikasi.
          if (!msg.fromMe && locParse.hasRealLocation) {
            try {
              const { locationIngestService, buildPinIncomingMessage } = await import('./location-ingest.service');
              await locationIngestService.ingestGpsPin({
                customer,
                incomingMessage: buildPinIncomingMessage({
                  latitude: locParse.rawLat,
                  longitude: locParse.rawLng,
                  address: locInfo.address,
                  name: locInfo.name,
                  isLive: locInfo.isLive,
                  accuracyM: locInfo.accuracyM,
                }),
                tenantId,
                source: 'history',
                messageTimestamp: msgDate ?? undefined,
              });
            } catch (e: any) {
              console.warn(
                JSON.stringify({ event: 'HISTORY_LOCATION_INGEST_ERROR', waMessageId: msg.id, error: e?.message || String(e) })
              );
            }
          }
        }

        // Sinkronkan waktu percakapan (last_message_at & updated_at) dengan waktu asli pesan terakhir WhatsApp
        if (latestMsgDate) {
          try {
            await prisma.conversation.updateMany({
              where: {
                id: conversation.id,
                tenant_id: tenantId,
                last_message_at: { lt: latestMsgDate },
              },
              data: {
                last_message_at: latestMsgDate,
                updated_at: latestMsgDate,
              },
            });
            const memConv = conversationService.getMemoryConversations().find((c) => c.id === conversation.id && (!tenantId || c.tenant_id === tenantId));
            if (memConv) {
              const existingTs = memConv.last_message_at ? new Date(memConv.last_message_at).getTime() : 0;
              if (!existingTs || existingTs < latestMsgDate.getTime()) {
                memConv.last_message_at = latestMsgDate;
                memConv.updated_at = latestMsgDate;
              }
            }
          } catch (_) { logBestEffortError('waha_history_sync.conversation_updateMany', _); }
        }

        syncedMessages += chatSynced;
        syncedChats++;
      }

      return {
        success: true,
        syncedChats,
        skippedChats,
        syncedMessages,
        totalChats,
        nextOffset: offset + batch.length,
        hasMore: offset + batch.length < totalChats,
        truncated,
      };
    } catch (err: any) {
      console.error('[WAHA SYNC] History sync failed:', err.message);
      return { success: false, syncedChats: 0, skippedChats: 0, syncedMessages: 0, totalChats: 0, nextOffset: offset, hasMore: false, truncated: false, error: err.message };
    }
  }
}

export const wahaHistorySyncService = new WahaHistorySyncService();
