import { prisma } from '../db/client';
import { logBestEffortError } from '../utils/safe-catch';
import { customerLabelStateService } from './customer-label-state.service';
import { labelIdentityService } from './label-identity.service';
import { getWahaClientForTenant } from '../integrations/whatsapp/factory';
import {
  FAVORITES_LABEL_NAME,
  FAVORITES_MAX_ITEMS,
  isFavoritesLabelName,
  normalizeFavoriteJid,
  parseFavoritesList,
  phoneDigitsFromFavoriteJid,
} from '../domain/favorites-list';

export type FavoritesLabelRow = { id: string; name: string };

async function findFavoritesLabel(tenantId: string): Promise<FavoritesLabelRow | null> {
  // Jalur cepat: nama kanonis (case-insensitive).
  const exact = await prisma.label.findFirst({
    where: {
      tenant_id: tenantId,
      name: { equals: FAVORITES_LABEL_NAME, mode: 'insensitive' },
    },
    select: { id: true, name: true },
  });
  if (exact) return exact;

  // Jalur toleran: kapitalisasi / karakter tak terlihat (UUID mark) yang lolos dari equality.
  const rows = await prisma.label.findMany({
    where: { tenant_id: tenantId },
    select: { id: true, name: true },
  });
  const lenient = ((rows || []) as FavoritesLabelRow[]).find((r) => isFavoritesLabelName(r?.name));
  if (lenient) return lenient;

  return null;
}

/**
 * Pastikan label sistem internal `Favorites` untuk tenant ada (auto-provision idempoten).
 * Mengembalikan null bila gagal (mis. DB error) agar pemanggil tetap bisa menyimpan source
 * dan melaporkan status `partial` tanpa berpura-pura sukses.
 */
export async function ensureFavoritesLabel(tenantId: string): Promise<FavoritesLabelRow | null> {
  const cleanTenantId = String(tenantId || '').trim();
  if (!cleanTenantId) return null;

  try {
    const existing = await findFavoritesLabel(cleanTenantId);
    if (existing) return existing;

    try {
      const created = await prisma.label.create({
        data: { tenant_id: cleanTenantId, name: FAVORITES_LABEL_NAME },
        select: { id: true, name: true },
      });
      console.log(
        `[FAVORITES SYNC] label sistem Favorites di-provision tenant=${cleanTenantId} id=${created?.id}`
      );
      return created;
    } catch (createErr: any) {
      // Balapan: proses lain sudah membuat label (unique tenant_id+name) -> ambil yang ada.
      if (createErr?.code === 'P2002') {
        const raced = await findFavoritesLabel(cleanTenantId);
        if (raced) return raced;
      }
      throw createErr;
    }
  } catch (err) {
    logBestEffortError('favorites.ensureFavoritesLabel', err, { tenantId: cleanTenantId });
    console.warn(
      `[FAVORITES SYNC] gagal memastikan label sistem Favorites tenant=${cleanTenantId}:`,
      (err as any)?.message || err
    );
    return null;
  }
}

type FavoritesApplySource = 'webhook' | 'waha_api' | 'boot' | 'admin';

export type ApplyFavoritesListResult = {
  status: 'applied' | 'ignored' | 'stale' | 'partial' | 'empty_clear' | 'conflict' | 'noop';
  stored: number;
  projected: number;
  unresolved: number;
  projectionFailed?: number;
  reason?: string;
};

export type ReconcileFavoritesResult = {
  status: 'ok' | 'disabled' | 'unavailable' | 'malformed';
  count?: number;
  reason?: string;
};

export type SetFavoriteResult =
  | { status: 'ok'; isFavorite: boolean; wahaSync: 'ok'; message: string }
  | { status: 'already'; isFavorite: boolean; wahaSync: 'already'; message: string }
  | { status: 'disabled'; wahaSync: 'disabled'; message: string }
  | { status: 'not_found' }
  | { status: 'no_phone' }
  | { status: 'no_lid'; wahaSync: 'failed'; message: string }
  | { status: 'limit'; max: number }
  | { status: 'conflict'; wahaSync: 'conflict'; message: string }
  | { status: 'failed'; wahaSync: 'failed'; message: string };

type FavoritesSnapshotTx = {
  whatsappFavorite: {
    deleteMany: (args: any) => Promise<any>;
    createMany: (args: any) => Promise<any>;
  };
  whatsappFavoriteSync: {
    upsert: (args: any) => Promise<any>;
  };
};

function parseEventTs(value: number | string | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;

  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    // Heuristic: seconds epoch vs ms epoch
    const ms = value < 1e12 ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isFinite(d.getTime()) ? d : null;
  }

  const raw = String(value).trim();
  if (!raw) return null;
  const numeric = Number(raw);
  if (Number.isFinite(numeric) && numeric > 0) {
    const ms = numeric < 1e12 ? numeric * 1000 : numeric;
    const d = new Date(ms);
    return Number.isFinite(d.getTime()) ? d : null;
  }

  const d = new Date(raw);
  return Number.isFinite(d.getTime()) ? d : null;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length || 1));

  async function worker(): Promise<void> {
    while (true) {
      const current = nextIndex;
      nextIndex += 1;
      if (current >= items.length) return;
      results[current] = await fn(items[current], current);
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

export async function persistFavoritesSnapshot(
  tx: FavoritesSnapshotTx,
  args: {
    tenantId: string;
    normalizedIds: string[];
    eventTs: Date | null;
    eventId: string | null;
    now: Date;
    touchCursor?: boolean;
  }
): Promise<void> {
  const { tenantId, normalizedIds, eventTs, eventId, now, touchCursor = true } = args;
  await tx.whatsappFavorite.deleteMany({ where: { tenant_id: tenantId } });
  if (normalizedIds.length > 0) {
    await tx.whatsappFavorite.createMany({
      data: normalizedIds.map((jid, index) => ({
        tenant_id: tenantId,
        jid,
        position: index,
        updated_at: now,
      })),
      skipDuplicates: true,
    });
  }
  if (touchCursor) {
    await tx.whatsappFavoriteSync.upsert({
      where: { tenant_id: tenantId },
      update: { last_event_at: eventTs ?? now, last_event_id: eventId ?? null, updated_at: now },
      create: {
        tenant_id: tenantId,
        last_event_at: eventTs ?? now,
        last_event_id: eventId ?? null,
        updated_at: now,
      },
    });
  }
}

class WhatsappFavoritesService {
  async applyFavoritesList(args: {
    tenantId: string;
    rawList: unknown;
    source: FavoritesApplySource;
    eventTimestamp?: number | string | null;
    eventId?: string | null;
    expectedCurrentIds?: string[];
    observedAt?: Date | null;
  }): Promise<ApplyFavoritesListResult> {
    const tenantId = String(args.tenantId || '').trim();
    if (!tenantId) {
      return { status: 'ignored', stored: 0, projected: 0, unresolved: 0, reason: 'missing_tenant' };
    }

    const parsed = parseFavoritesList(args.rawList);
    if (parsed.status === 'malformed') {
      console.warn(`[FAVORITES SYNC] payload malformed tenant=${tenantId} source=${args.source}`);
      return { status: 'ignored', stored: 0, projected: 0, unresolved: 0, reason: 'malformed_payload' };
    }

    const normalizedIds = parsed.ids;
    const now = new Date();
    const eventTs = parseEventTs(args.eventTimestamp ?? null);
    const eventId = args.eventId ? String(args.eventId) : null;

    return customerLabelStateService.runExclusive(`favorites-sync:${tenantId}`, async () => {
      return this.applyFavoritesListLocked({
        tenantId,
        normalizedIds,
        rejected: parsed.rejected,
        source: args.source,
        eventTs,
        eventId,
        now,
        expectedCurrentIds: args.expectedCurrentIds,
        observedAt: args.observedAt ?? null,
      });
    });
  }

  private async applyFavoritesListLocked(args: {
    tenantId: string;
    normalizedIds: string[];
    rejected: number;
    source: FavoritesApplySource;
    eventTs: Date | null;
    eventId: string | null;
    now: Date;
    expectedCurrentIds?: string[];
    observedAt: Date | null;
  }): Promise<ApplyFavoritesListResult> {
    const { tenantId, normalizedIds, source, eventTs, eventId, now } = args;
    try {
      // Optimistic CAS: jika pemanggil memberi baseline, tolak bila snapshot lokal berubah.
      if (Array.isArray(args.expectedCurrentIds)) {
        const currentRows = await (prisma as any).whatsappFavorite.findMany({
          where: { tenant_id: tenantId },
          orderBy: { position: 'asc' },
          select: { jid: true },
        });
        const currentIds = (currentRows || [])
          .map((r: any) => normalizeFavoriteJid(r?.jid))
          .filter((v: any): v is string => typeof v === 'string' && v.length > 0);
        const expected = args.expectedCurrentIds
          .map((jid) => normalizeFavoriteJid(jid))
          .filter((v): v is string => typeof v === 'string' && v.length > 0);
        const same = expected.length === currentIds.length && expected.every((jid, i) => jid === currentIds[i]);
        if (!same) {
          return { status: 'conflict', stored: currentIds.length, projected: 0, unresolved: 0, reason: 'baseline_mismatch' };
        }
      }

      // Stale guard
      const syncRow = await (prisma as any).whatsappFavoriteSync.findUnique({
        where: { tenant_id: tenantId },
        select: { last_event_at: true },
      });
      const lastEventMs = syncRow?.last_event_at ? new Date(syncRow.last_event_at).getTime() : null;
      if (lastEventMs !== null) {
        if (eventTs) {
          // Webhook/event: timestamp sama atau lebih lama = duplikat/echo -> tolak.
          if (eventTs.getTime() <= lastEventMs) {
            console.warn(`[FAVORITES SYNC] stale event tenant=${tenantId} source=${source} eventTs=${eventTs.toISOString()} last=${new Date(lastEventMs).toISOString()} reason=event_not_newer`);
            return { status: 'stale', stored: 0, projected: 0, unresolved: 0, reason: 'event_not_newer' };
          }
        } else {
          // Snapshot (boot / waha_api) atau ack admin: pakai observedAt (saat pembacaan dimulai).
          const effectiveObservedMs = args.observedAt ? new Date(args.observedAt).getTime() : now.getTime();
          if (effectiveObservedMs < lastEventMs) {
            console.warn(`[FAVORITES SYNC] superseded snapshot tenant=${tenantId} source=${source} observedAt=${new Date(effectiveObservedMs).toISOString()} last=${new Date(lastEventMs).toISOString()} reason=superseded_by_newer_write`);
            return { status: 'stale', stored: 0, projected: 0, unresolved: 0, reason: 'superseded_by_newer_write' };
          }
        }
      }

        // Resolve nomor customer untuk tiap JID (phone/lid). Grup hanya source.
        let unresolved = 0;
        const desiredPhones = new Set<string>();

        const resolveTargets = normalizedIds.map((jid) => ({ jid, phone: phoneDigitsFromFavoriteJid(jid) }));
        await mapWithConcurrency(resolveTargets, 4, async (target) => {
          if (target.phone) {
            desiredPhones.add(target.phone);
            return;
          }
          // lid -> resolve via labelIdentityService
          if (target.jid.endsWith('@lid')) {
            try {
              const resolved = await labelIdentityService.resolvePhoneForLid(tenantId, target.jid);
              if (resolved?.phone) {
                desiredPhones.add(resolved.phone);
              } else {
                unresolved += 1;
              }
            } catch (err) {
              unresolved += 1;
              logBestEffortError('favorites.resolveLid', err, { tenantId, jid: target.jid });
            }
            return;
          }
          // grup/non-phone lain: tidak diproyeksikan
        });

        // Pastikan label internal Favorites tersedia (auto-provision idempoten)
        const favLabel = await ensureFavoritesLabel(tenantId);

        if (!favLabel) {
          console.warn(
            `[FAVORITES SYNC] label internal Favorites tidak tersedia untuk tenant=${tenantId}; source tetap disimpan tanpa proyeksi`
          );
        }

        // Cari customer yang cocok (hanya bila label ada / atau tetap untuk deterministik desired set)
        const phones = Array.from(desiredPhones);
        const matchedCustomers = phones.length
          ? await prisma.customer.findMany({
              where: { tenant_id: tenantId, phone: { in: phones } },
              select: { id: true, phone: true },
            })
          : [];
        const desiredCustomerIds = new Set<string>(matchedCustomers.map((c) => c.id));

        // Current projection
        let currentIds = new Set<string>();
        if (favLabel) {
          const currentRows = await prisma.customerLabel.findMany({
            where: { label_id: favLabel.id, customer: { tenant_id: tenantId } },
            select: { customer_id: true },
          });
          currentIds = new Set(currentRows.map((r) => r.customer_id));
        }

        // Cek no-op: bandingkan source tersimpan dengan desired
        const storedRows = await (prisma as any).whatsappFavorite.findMany({
          where: { tenant_id: tenantId },
          orderBy: { position: 'asc' },
          select: { jid: true },
        }) || [];
        const storedIds = (storedRows as any[])
          .map((r) => normalizeFavoriteJid(r?.jid))
          .filter((v): v is string => typeof v === 'string' && v.length > 0);
        const sameSource =
          storedIds.length === normalizedIds.length &&
          storedIds.every((jid, i) => jid === normalizedIds[i]);

        // Proyeksi ke customer_labels (hanya jika label ada)
        let projected = 0;
        if (favLabel) {
          const toAdd: string[] = [];
          const toRemove: string[] = [];
          for (const id of desiredCustomerIds) {
            if (!currentIds.has(id)) toAdd.push(id);
          }
          for (const id of currentIds) {
            if (!desiredCustomerIds.has(id)) toRemove.push(id);
          }

          if (sameSource && toAdd.length === 0 && toRemove.length === 0) {
            console.log(
              `[FAVORITES SYNC] tenant=${tenantId} source=${source} status=noop stored=${normalizedIds.length} projected=+0/-0 unresolved=${unresolved} rejected=${args.rejected} label=Favorites`
            );
            return { status: 'noop', stored: normalizedIds.length, projected: 0, unresolved };
          }

          if (!sameSource) {
            // Simpan source of truth atomik
            await prisma.$transaction(async (tx) => {
              await persistFavoritesSnapshot(tx as unknown as FavoritesSnapshotTx, {
                tenantId,
                normalizedIds,
                eventTs,
                eventId,
                now,
                touchCursor: true,
              });
            });
          }

          let projectionFailed = 0;
          for (const customerId of toRemove) {
            try {
              await customerLabelStateService.runExclusive(`label-state:${tenantId}:${customerId}`, async () => {
                await customerLabelStateService.applyLabelAssociationRowChange({
                  customerId,
                  labelId: favLabel.id,
                  added: false,
                });
              });
              projected += 1;
            } catch (err) {
              projectionFailed += 1;
              logBestEffortError('favorites.project.remove', err, { tenantId, customerId, labelId: favLabel.id });
            }
          }

          for (const customerId of toAdd) {
            try {
              await customerLabelStateService.runExclusive(`label-state:${tenantId}:${customerId}`, async () => {
                await customerLabelStateService.applyLabelAssociationRowChange({
                  customerId,
                  labelId: favLabel.id,
                  added: true,
                });
              });
              projected += 1;
            } catch (err) {
              projectionFailed += 1;
              logBestEffortError('favorites.project.add', err, { tenantId, customerId, labelId: favLabel.id });
            }
          }

          if (projectionFailed > 0) {
            console.warn(`[FAVORITES SYNC] tenant=${tenantId} source=${source} status=partial stored=${normalizedIds.length} projected=${projected} projectionFailed=${projectionFailed} reason=projection_partial`);
            return { status: 'partial', stored: normalizedIds.length, projected, unresolved, projectionFailed, reason: 'projection_partial' };
          }

          const status: ApplyFavoritesListResult['status'] = normalizedIds.length === 0 ? 'empty_clear' : 'applied';
          console.log(
            `[FAVORITES SYNC] tenant=${tenantId} source=${source} status=${status} stored=${normalizedIds.length} projected=+${toAdd.length}/-${toRemove.length} unresolved=${unresolved} rejected=${args.rejected} label=Favorites`
          );
          return { status, stored: normalizedIds.length, projected, unresolved };
        }

        // label internal tidak ada: tetap simpan source (jika berubah) agar state source of truth akurat
        if (!sameSource) {
          await prisma.$transaction(async (tx) => {
            await persistFavoritesSnapshot(tx as unknown as FavoritesSnapshotTx, {
              tenantId,
              normalizedIds,
              eventTs,
              eventId,
              now,
              touchCursor: true,
            });
          });
        }
        const status: ApplyFavoritesListResult['status'] = 'partial';
        console.log(
          `[FAVORITES SYNC] tenant=${tenantId} source=${source} status=${status} stored=${normalizedIds.length} projected=+0/-0 unresolved=${unresolved} rejected=${args.rejected} label=Favorites`
        );
        return { status, stored: normalizedIds.length, projected: 0, unresolved, reason: 'label_not_found' };
      } catch (err) {
        logBestEffortError('favorites.applyFavoritesList', err, { tenantId, source });
        console.warn(`[FAVORITES SYNC] gagal tenant=${tenantId} source=${source}:`, (err as any)?.message || err);
        return { status: 'ignored', stored: 0, projected: 0, unresolved: 0, reason: 'db_error' };
      }
  }

  async setFavoriteForConversation(
    tenantId: string,
    conversationId: string,
    desiredIsFavorite: boolean
  ): Promise<SetFavoriteResult> {
    const cleanTenantId = String(tenantId || '').trim();
    const cleanConversationId = String(conversationId || '').trim();
    if (!cleanTenantId || !cleanConversationId) {
      return { status: 'failed', wahaSync: 'failed', message: 'Parameter tidak valid.' };
    }

    try {
      const tenant = await prisma.tenant.findUnique({
        where: { id: cleanTenantId },
        select: { sync_favorites_to_whatsapp: true, whatsapp_provider: true },
      });

      if (!tenant?.sync_favorites_to_whatsapp || tenant.whatsapp_provider === 'WABA') {
        return {
          status: 'disabled',
          wahaSync: 'disabled',
          message: 'Sinkronisasi Favorit WhatsApp belum aktif untuk tenant ini.',
        };
      }

      const conversation = await prisma.conversation.findFirst({
        where: { id: cleanConversationId, tenant_id: cleanTenantId },
        select: { id: true, customer: { select: { phone: true } } },
      });
      if (!conversation) return { status: 'not_found' };

      const rawPhone = String(conversation.customer?.phone || '').trim();
      if (!rawPhone || rawPhone.includes('@g.us')) return { status: 'no_phone' };
      const digits = rawPhone.replace(/\D/g, '');
      if (digits.length < 8) return { status: 'no_phone' };

      let lidRes: { lid: string; source: 'db' | 'waha_lids' } | null = null;
      try {
        lidRes = await labelIdentityService.resolveLidForPhone(cleanTenantId, digits);
      } catch (err) {
        logBestEffortError('favorites.resolveLidForPhone', err, { tenantId: cleanTenantId, conversationId: cleanConversationId });
        lidRes = null;
      }

      const pnJid = `${digits}@s.whatsapp.net`;
      const candidates = [lidRes?.lid, pnJid].filter((v): v is string => typeof v === 'string' && v.length > 0);

      const stored = await this.getStoredFavorites(cleanTenantId);
      const current = (stored.items || [])
        .map((it) => normalizeFavoriteJid(it.jid))
        .filter((v): v is string => typeof v === 'string' && v.length > 0);

      const matches = current.filter((jid) => {
        if (candidates.includes(jid)) return true;
        return phoneDigitsFromFavoriteJid(jid) === digits;
      });

      if (desiredIsFavorite && matches.length > 0) {
        await this.applyFavoritesList({
          tenantId: cleanTenantId,
          rawList: current,
          source: 'admin',
          eventTimestamp: null,
          eventId: null,
        });
        return { status: 'already', isFavorite: true, wahaSync: 'already', message: 'Percakapan sudah ada di Favorit WhatsApp.' };
      }
      if (!desiredIsFavorite && matches.length === 0) {
        await this.applyFavoritesList({
          tenantId: cleanTenantId,
          rawList: current,
          source: 'admin',
          eventTimestamp: null,
          eventId: null,
        });
        return { status: 'already', isFavorite: false, wahaSync: 'already', message: 'Percakapan sudah tidak ada di Favorit WhatsApp.' };
      }

      let desiredIds: string[];
      if (desiredIsFavorite) {
        // Keputusan user (Fase 3): PN fallback ditolak no_lid kecuali E2E membuktikan PN diterima.
        // Jadi add baru tanpa mapping LID = fail-closed tanpa panggilan WAHA.
        if (!lidRes?.lid) {
          return {
            status: 'no_lid',
            wahaSync: 'failed',
            message: 'Nomor WhatsApp ini belum punya mapping LID; favorit tidak bisa disinkronkan dengan aman.',
          };
        }
        desiredIds = [...current, lidRes.lid];
      } else {
        const removeSet = new Set(matches);
        desiredIds = current.filter((jid) => !removeSet.has(jid));
      }
      // Dedupe sambil mempertahankan urutan (append sudah di akhir).
      const seen = new Set<string>();
      desiredIds = desiredIds.filter((jid) => {
        if (seen.has(jid)) return false;
        seen.add(jid);
        return true;
      });

      if (desiredIds.length > FAVORITES_MAX_ITEMS) {
        return { status: 'limit', max: FAVORITES_MAX_ITEMS };
      }

      const client = await getWahaClientForTenant(cleanTenantId);
      const setFavoritesFn = (client as any).setFavorites;
      if (typeof setFavoritesFn !== 'function') {
        return { status: 'failed', wahaSync: 'failed', message: 'Client WAHA tidak mendukung setFavorites.' };
      }

      const res = await (client as any).setFavorites(desiredIds, current);
      if (!res || res.ok !== true) {
        if (res?.conflict) {
          try {
            await this.reconcileFromWaha(cleanTenantId, 'admin_sync');
          } catch (err) {
            logBestEffortError('favorites.reconcile_after_conflict', err, { tenantId: cleanTenantId });
          }
          return { status: 'conflict', wahaSync: 'conflict', message: 'Favorit berubah di perangkat lain. Daftar disegarkan; silakan coba lagi.' };
        }
        return { status: 'failed', wahaSync: 'failed', message: 'WAHA gagal menyinkronkan favorit; perubahan dibatalkan.' };
      }

      const applyRes = await this.applyFavoritesList({
        tenantId: cleanTenantId,
        rawList: Array.isArray(res.ids) ? res.ids : desiredIds,
        source: 'admin',
        eventTimestamp: null,
        eventId: null,
        expectedCurrentIds: current,
      });

      if (applyRes.status === 'conflict') {
        try {
          await this.reconcileFromWaha(cleanTenantId, 'admin_sync');
        } catch (err) {
          logBestEffortError('favorites.reconcile_after_baseline_conflict', err, { tenantId: cleanTenantId });
        }
        return { status: 'conflict', wahaSync: 'conflict', message: 'Favorit berubah di perangkat lain. Daftar disegarkan; silakan coba lagi.' };
      }

      if (
        applyRes.status === 'applied' ||
        applyRes.status === 'empty_clear' ||
        applyRes.status === 'partial' ||
        applyRes.status === 'noop'
      ) {
        return {
          status: 'ok',
          isFavorite: desiredIsFavorite,
          wahaSync: 'ok',
          message: desiredIsFavorite ? 'Percakapan ditambahkan ke Favorit WhatsApp.' : 'Percakapan dihapus dari Favorit WhatsApp.',
        };
      }

      return { status: 'failed', wahaSync: 'failed', message: 'Gagal menyimpan status favorit lokal setelah sinkron WAHA.' };
    } catch (err) {
      logBestEffortError('favorites.setFavoriteForConversation', err, { tenantId: cleanTenantId, conversationId: cleanConversationId });
      return { status: 'failed', wahaSync: 'failed', message: 'Gagal mengubah favorit.' };
    }
  }

  private async healProjectionFromStoredFavorites(tenantId: string): Promise<void> {
    try {
      const stored = await this.getStoredFavorites(tenantId);
      const ids = (stored.items || [])
        .map((it) => normalizeFavoriteJid(it.jid))
        .filter((v): v is string => typeof v === 'string' && v.length > 0);
      if (ids.length === 0) return;
      await this.applyFavoritesList({
        tenantId,
        rawList: ids,
        source: 'boot',
        eventTimestamp: null,
        eventId: null,
        observedAt: new Date(),
      });
    } catch (err) {
      logBestEffortError('favorites.healProjectionFromStored', err, { tenantId });
    }
  }

  async reconcileFromWaha(
    tenantId: string,
    origin: 'admin_sync' | 'boot' = 'admin_sync'
  ): Promise<ReconcileFavoritesResult> {
    try {
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { whatsapp_provider: true },
      });

      if (!tenant) {
        // tenant lookup empty result (not error) - treat as unavailable to be safe
        // But if tenant truly doesn't exist, it's unavailable.
        return { status: 'unavailable', reason: 'tenant_not_found' };
      }

      if (tenant.whatsapp_provider === 'WABA') {
        return { status: 'disabled', reason: 'provider_waba' };
      }

      // Self-heal boot: proyeksikan whatsapp_favorites tersimpan ke customer_labels
      // walau WAHA GET gagal/tidak tersedia (label Favorites juga di-ensure di dalam).
      if (origin === 'boot') {
        await this.healProjectionFromStoredFavorites(tenantId);
      }

      const client = await getWahaClientForTenant(tenantId);
      const fn = (client as any).getFavoriteChatIds;
      if (typeof fn !== 'function') {
        return { status: 'unavailable', reason: 'client_missing_getFavoriteChatIds' };
      }

      const observedAt = new Date(); // WAJIB sebelum menjalankan GET WAHA
      const res = await fn.call(client);
      if (!res || res.ok !== true) {
        return { status: 'unavailable', reason: res?.error || 'waha_unavailable' };
      }

      const parsed = parseFavoritesList(res.ids);
      if (parsed.status === 'malformed') {
        return { status: 'malformed', reason: 'malformed_waha_response' };
      }

      const applyRes = await this.applyFavoritesList({
        tenantId,
        rawList: res.ids,
        source: origin === 'boot' ? 'boot' : 'waha_api',
        eventTimestamp: null,
        eventId: null,
        observedAt,
      });

      if (applyRes.status === 'stale' && applyRes.reason === 'superseded_by_newer_write') {
        return { status: 'ok', count: applyRes.stored, reason: 'superseded_by_newer_write' };
      }

      if (applyRes.status === 'stale' || applyRes.status === 'ignored') {
        // stale shouldn't happen with null timestamp, but be explicit
        if (applyRes.status === 'ignored' && applyRes.reason === 'malformed_payload') {
          return { status: 'malformed', reason: 'malformed_payload' };
        }
        return { status: 'unavailable', reason: applyRes.reason || applyRes.status };
      }

      return { status: 'ok', count: applyRes.stored };
    } catch (err) {
      logBestEffortError('favorites.reconcileFromWaha', err, { tenantId, origin });
      console.warn(`[FAVORITES SYNC] reconcile gagal tenant=${tenantId}:`, (err as any)?.message || err);
      return { status: 'unavailable', reason: 'db_or_runtime_error' };
    }
  }

  async getStoredFavorites(tenantId: string): Promise<{
    items: Array<{ jid: string; position: number; updated_at: Date }>;
    sync: { tenant_id: string; last_event_at: Date | null; last_event_id: string | null; updated_at: Date } | null;
  }> {
    const [items, sync] = await Promise.all([
      (prisma as any).whatsappFavorite.findMany({
        where: { tenant_id: tenantId },
        orderBy: { position: 'asc' },
        select: { jid: true, position: true, updated_at: true },
      }),
      (prisma as any).whatsappFavoriteSync.findUnique({
        where: { tenant_id: tenantId },
        select: { tenant_id: true, last_event_at: true, last_event_id: true, updated_at: true },
      }),
    ]);
    return { items: items || [], sync: sync || null };
  }
}

export const whatsappFavoritesService = new WhatsappFavoritesService();
