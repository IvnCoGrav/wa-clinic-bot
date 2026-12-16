import { prisma } from '../db/client';
import { getWahaClientForTenant } from '../integrations/whatsapp/factory';
import { buildConversationUpdatedPayload, conversationService } from './conversation.service';
import { getLiveChatHub } from './live-chat-hub.service';
import {
  buildPinTargetJids,
  normalizeWahaPinnedValue,
  resolveAuthoritativePinRow,
} from '../domain/pin-state';
import { logBestEffortError } from '../utils/safe-catch';

/**
 * Sinkronisasi status pin WhatsApp -> aplikasi (request-driven, targeted).
 *
 * Service ini hanya membaca status pin SATU percakapan dari WAHA
 * (`getChatPinsByIds`, bukan scan daftar chat) lalu — untuk refresh —
 * menerapkan hasilnya lewat `conversationService.applyExternalPinState`
 * (CAS tenant-scoped) dan menyiarkan SSE `conversation.updated`.
 *
 * Kontrak keamanan: tidak pernah melempar, tidak pernah menulis DB pada
 * jalur baca/pre-check, dan tidak pernah me-log nomor/LID/payload chat.
 * Log hanya berisi tenant, conversation id internal, dan status.
 */

export interface PinRefreshResult {
  status:
    | 'disabled'
    | 'updated'
    | 'unchanged'
    | 'unavailable'
    | 'not_found'
    | 'unknown'
    | 'skipped_recent'
    | 'conflict'
    | 'error';
  conversationId?: string;
  isPinned?: boolean;
  pinnedAt?: string | null;
  known?: boolean;
  source?: 'lid' | 'pn';
}

export type PinPrecheckResult =
  | { status: 'disabled' }
  | { status: 'not_found' }
  | { status: 'unavailable' }
  | { status: 'unknown' }
  | { status: 'already'; waIsPinned: boolean; source?: 'lid' | 'pn' }
  | { status: 'differs'; waIsPinned: boolean; source?: 'lid' | 'pn' };

interface ConversationPinRow {
  id: string;
  is_pinned: boolean;
  pinned_at: Date | string | null;
  pin_state_changed_at: Date | string | null;
  customer?: { phone?: string | null } | null;
}

type WaPinReadResult =
  | { status: 'disabled'; conversationId: string }
  | { status: 'not_found'; conversationId: string }
  | { status: 'unavailable'; conversationId: string }
  | { status: 'unknown'; conversationId: string; conversation: ConversationPinRow }
  | {
      status: 'known';
      conversationId: string;
      conversation: ConversationPinRow;
      waIsPinned: boolean;
      pinnedAt: Date | null;
      source: 'lid' | 'pn';
    };

const NON_DM_SUFFIXES = ['@g.us', '@broadcast', '@newsletter'];
const MAX_TARGET_IDS = 4;
const MAX_LID_CACHE_ENTRIES = 1000;

function parseSecondsEnv(value: string | undefined, fallback: number): number {
  const parsed = parseInt(String(value || ''), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function toDateOrNull(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isFinite(d.getTime()) ? d : null;
}

function sameInstant(a: Date | null, b: Date | null): boolean {
  if (a === null || b === null) return a === b;
  return a.getTime() === b.getTime();
}

function dateToIsoOrNull(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

function digitsOnly(value: unknown): string {
  return String(value || '')
    .replace(/@.*$/, '')
    .replace(/\D/g, '');
}

function isNonDmId(id: string): boolean {
  return NON_DM_SUFFIXES.some((suffix) => id.includes(suffix));
}

export class PinSyncService {
  private readonly readInFlight = new Map<string, Promise<WaPinReadResult>>();
  private readonly lidCache = new Map<string, { lid: string | null; expiresAt: number }>();

  /** Dipakai test untuk mengosongkan cache LID & single-flight antar-skene. */
  public __clearCachesForTest(): void {
    this.readInFlight.clear();
    this.lidCache.clear();
  }

  /**
   * Baca status pin WA untuk satu percakapan (read-only).
   * Single-flight per tenant+conversation: refresh & pre-check yang berjalan
   * bersamaan berbagi satu panggilan baca yang sama.
   */
  private readWaPinStateForConversation(
    tenantId: string,
    conversationId: string
  ): Promise<WaPinReadResult> {
    const key = `${tenantId}:${conversationId}`;
    const existing = this.readInFlight.get(key);
    if (existing) return existing;

    let promise!: Promise<WaPinReadResult>;
    promise = (async (): Promise<WaPinReadResult> => {
      try {
        return await this.readWaPinStateInternal(tenantId, conversationId);
      } catch {
        return { status: 'unavailable', conversationId };
      } finally {
        if (this.readInFlight.get(key) === promise) {
          this.readInFlight.delete(key);
        }
      }
    })();
    this.readInFlight.set(key, promise);
    return promise;
  }

  private async readWaPinStateInternal(
    tenantId: string,
    conversationId: string
  ): Promise<WaPinReadResult> {
    // 1. Gerbang tenant: flag OFF / tenant tidak ada / provider WABA = disabled
    //    (nol panggilan factory/WAHA).
    let tenant: { sync_pin_to_whatsapp?: boolean; whatsapp_provider?: string | null } | null;
    try {
      tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { sync_pin_to_whatsapp: true, whatsapp_provider: true },
      });
    } catch {
      return { status: 'unavailable', conversationId };
    }
    if (!tenant?.sync_pin_to_whatsapp || tenant.whatsapp_provider === 'WABA') {
      return { status: 'disabled', conversationId };
    }

    // 2. Percakapan tenant-scoped (tenant lain tidak pernah terbaca).
    let conversation: ConversationPinRow | null;
    try {
      conversation = await prisma.conversation.findFirst({
        where: { id: conversationId, tenant_id: tenantId },
        select: {
          id: true,
          is_pinned: true,
          pinned_at: true,
          pin_state_changed_at: true,
          customer: { select: { phone: true } },
        },
      });
    } catch {
      return { status: 'unavailable', conversationId };
    }
    if (!conversation) return { status: 'not_found', conversationId };

    // 3. Tanpa nomor DM yang dapat dipakai -> unknown (bukan error).
    const phone = String(conversation.customer?.phone || '').trim();
    if (!phone || isNonDmId(phone)) {
      return { status: 'unknown', conversationId, conversation };
    }
    const targets = buildPinTargetJids(phone);
    if (!targets.digits) {
      return { status: 'unknown', conversationId, conversation };
    }

    // 4. Client WAHA milik tenant (factory error -> unavailable).
    let client: Awaited<ReturnType<typeof getWahaClientForTenant>>;
    try {
      client = await getWahaClientForTenant(tenantId);
    } catch {
      return { status: 'unavailable', conversationId };
    }

    let { pnJids } = targets;
    let lidJid = targets.lidJid;

    if (!targets.isLidPhone) {
      // 5a. Nomor PN: petakan ke LID. Kegagalan lookup -> unavailable
      //     (baris PN saja tidak otoritatif bila LID mungkin ada).
      const cached = this.getCachedLid(tenantId, targets.digits);
      let lid: string | null;
      if (cached !== undefined) {
        lid = cached;
      } else {
        let lookup: Awaited<ReturnType<typeof client.getLidLookupForPhone>>;
        try {
          lookup = await client.getLidLookupForPhone(targets.digits);
        } catch {
          return { status: 'unavailable', conversationId };
        }
        if (!lookup?.ok) return { status: 'unavailable', conversationId };
        lid =
          typeof lookup.lid === 'string' && lookup.lid.includes('@lid')
            ? `${digitsOnly(lookup.lid)}@lid`
            : null;
        if (lid && !digitsOnly(lid)) lid = null;
        this.setCachedLid(tenantId, targets.digits, lid);
      }
      if (lid) lidJid = lid;
    } else if (lidJid) {
      // 5b. Nomor LID: coba turunkan PN sebagai fallback. Gagal -> LID saja.
      try {
        const lookup = await client.getLidLookupForLid(lidJid);
        if (lookup?.ok && lookup.pn) {
          const pnDigits = digitsOnly(lookup.pn);
          if (pnDigits) {
            pnJids = [`${pnDigits}@s.whatsapp.net`, `${pnDigits}@c.us`];
          }
        }
      } catch {
        // safe-catch-ok: lookup LID->PN gagal tidak fatal; lanjut baca baris LID saja
      }
    }

    // 6. Baca targeted maksimal 4 id DM (PN+LID), unik.
    const ids = Array.from(new Set([...pnJids, ...(lidJid ? [lidJid] : [])]))
      .filter((id) => Boolean(id) && !isNonDmId(id))
      .slice(0, MAX_TARGET_IDS);
    if (ids.length === 0) {
      return { status: 'unknown', conversationId, conversation };
    }

    let pinRead: Awaited<ReturnType<typeof client.getChatPinsByIds>>;
    try {
      pinRead = await client.getChatPinsByIds(ids);
    } catch {
      return { status: 'unavailable', conversationId };
    }
    if (!pinRead?.ok) return { status: 'unavailable', conversationId };

    // Hanya field minimal yang diteruskan; field lain dari baris dibuang.
    const rowsMap = new Map<string, { pinnedKnown: boolean; pinned: number | null }>();
    for (const row of pinRead.rows || []) {
      if (row && typeof row.id === 'string' && row.id) {
        rowsMap.set(row.id, {
          pinnedKnown: row.pinnedKnown === true,
          pinned: typeof row.pinned === 'number' ? row.pinned : null,
        });
      }
    }

    const resolved = resolveAuthoritativePinRow(rowsMap, { pnJids, lidJid });
    if (!resolved) return { status: 'unknown', conversationId, conversation };

    const normalized = normalizeWahaPinnedValue(resolved.row);
    if (!normalized.known) return { status: 'unknown', conversationId, conversation };

    return {
      status: 'known',
      conversationId,
      conversation,
      waIsPinned: normalized.isPinned,
      pinnedAt: normalized.isPinned ? normalized.pinnedAt : null,
      source: resolved.source,
    };
  }

  private getCachedLid(tenantId: string, digits: string): string | null | undefined {
    const key = `${tenantId}:${digits}`;
    const entry = this.lidCache.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.lidCache.delete(key);
      return undefined;
    }
    return entry.lid;
  }

  private setCachedLid(tenantId: string, digits: string, lid: string | null): void {
    const now = Date.now();
    const ttlSeconds = parseSecondsEnv(process.env.PIN_LID_CACHE_SECONDS, 300);
    // Pruning sederhana: buang yang kedaluwarsa, lalu batas ukuran cache.
    for (const [key, entry] of this.lidCache) {
      if (entry.expiresAt <= now) this.lidCache.delete(key);
    }
    while (this.lidCache.size >= MAX_LID_CACHE_ENTRIES) {
      const oldestKey = this.lidCache.keys().next().value;
      if (oldestKey === undefined) break;
      this.lidCache.delete(oldestKey);
    }
    this.lidCache.set(`${tenantId}:${digits}`, { lid, expiresAt: now + ttlSeconds * 1000 });
  }

  /**
   * Refresh status pin satu percakapan dari WhatsApp (dipakai saat
   * percakapan dibuka / tab kembali terlihat / SSE tersambung ulang).
   * Bila status WA berbeda dari lokal dan di luar grace, status lokal
   * diselaraskan lewat CAS. Tidak pernah melempar.
   */
  public async refreshConversationPin(
    tenantId: string,
    conversationId: string
  ): Promise<PinRefreshResult> {
    const log = (status: PinRefreshResult['status']) => {
      console.log(`[PIN REFRESH] tenant=${tenantId} conv=${conversationId} status=${status}`);
    };

    let read: WaPinReadResult;
    try {
      read = await this.readWaPinStateForConversation(tenantId, conversationId);
    } catch {
      log('unavailable');
      return { status: 'unavailable', conversationId };
    }

    if (read.status === 'disabled' || read.status === 'not_found' || read.status === 'unavailable') {
      log(read.status);
      return { status: read.status, conversationId };
    }
    if (read.status === 'unknown') {
      log('unknown');
      return { status: 'unknown', conversationId, known: false };
    }

    const conversation = read.conversation;
    const localIsPinned = conversation.is_pinned === true;
    const localPinnedAt = toDateOrNull(conversation.pinned_at);
    const localChangedAt = toDateOrNull(conversation.pin_state_changed_at);
    const target = {
      isPinned: read.waIsPinned,
      pinnedAt: read.waIsPinned ? read.pinnedAt : null,
    };

    if (localIsPinned === target.isPinned && sameInstant(localPinnedAt, target.pinnedAt)) {
      log('unchanged');
      return {
        status: 'unchanged',
        conversationId,
        isPinned: target.isPinned,
        pinnedAt: dateToIsoOrNull(target.pinnedAt),
        known: true,
        source: read.source,
      };
    }

    // Grace: perubahan lokal yang sangat baru tidak ditimpa bacaan WA.
    const graceSeconds = parseSecondsEnv(process.env.PIN_SYNC_GRACE_SECONDS, 30);
    if (localChangedAt && Date.now() - localChangedAt.getTime() < graceSeconds * 1000) {
      log('skipped_recent');
      return { status: 'skipped_recent', conversationId };
    }

    let outcome: Awaited<ReturnType<typeof conversationService.applyExternalPinState>>;
    try {
      outcome = await conversationService.applyExternalPinState(
        conversation.id,
        tenantId,
        target,
        {
          isPinned: localIsPinned,
          pinnedAt: localPinnedAt,
          pinStateChangedAt: localChangedAt,
        }
      );
    } catch (err) {
      logBestEffortError('pin-sync.apply_external', err);
      log('error');
      return { status: 'error', conversationId };
    }

    if (outcome.outcome === 'conflict') {
      log('conflict');
      return { status: 'conflict', conversationId };
    }
    if (outcome.outcome === 'not_found') {
      log('not_found');
      return { status: 'not_found', conversationId };
    }
    if (outcome.outcome !== 'updated' || !outcome.conversation) {
      log('error');
      return { status: 'error', conversationId };
    }

    // Siarkan perubahan ke dashboard. Kegagalan hub tidak menggagalkan refresh.
    try {
      const hub = getLiveChatHub();
      await hub.publish({
        type: 'conversation.updated',
        tenantId,
        payload: buildConversationUpdatedPayload(outcome.conversation),
      });
    } catch (err) {
      logBestEffortError('pin-sync.livechat_hub', err);
    }

    log('updated');
    return {
      status: 'updated',
      conversationId,
      isPinned: target.isPinned,
      pinnedAt: dateToIsoOrNull(target.pinnedAt),
      known: true,
      source: read.source,
    };
  }

  /**
   * Pre-check read-only sebelum aksi pin/unpin dari dashboard.
   * Tanpa grace, tanpa tulis DB, tanpa SSE. Bila bacaan tidak diketahui /
   * tidak tersedia, pemanggil melanjutkan aksi normal (fallback).
   */
  public async precheckPinAction(
    tenantId: string,
    conversationId: string,
    targetIsPinned: boolean
  ): Promise<PinPrecheckResult> {
    const log = (status: PinPrecheckResult['status']) => {
      console.log(`[PIN PRECHECK] tenant=${tenantId} conv=${conversationId} status=${status}`);
    };

    let read: WaPinReadResult;
    try {
      read = await this.readWaPinStateForConversation(tenantId, conversationId);
    } catch {
      log('unavailable');
      return { status: 'unavailable' };
    }

    if (
      read.status === 'disabled' ||
      read.status === 'not_found' ||
      read.status === 'unavailable' ||
      read.status === 'unknown'
    ) {
      log(read.status);
      return { status: read.status };
    }

    const result: PinPrecheckResult =
      read.waIsPinned === targetIsPinned
        ? { status: 'already', waIsPinned: read.waIsPinned, source: read.source }
        : { status: 'differs', waIsPinned: read.waIsPinned, source: read.source };
    log(result.status);
    return result;
  }
}

export const pinSyncService = new PinSyncService();
