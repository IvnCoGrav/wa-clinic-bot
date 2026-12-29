import { prisma } from '../db/client';

export type LabelSyncStatus = 'ok' | 'disabled' | 'failed' | 'skipped' | 'noop';
export interface LabelSyncResult {
  status: LabelSyncStatus;
  reason?: string;
}

function toChatId(phone: string): string {
  const raw = String(phone || '').trim();
  if (!raw) return '';
  // @lid / @c.us / @s.whatsapp.net / @g.us dipakai apa adanya (tanpa suffix ganda).
  if (raw.includes('@')) return raw;
  const digits = String(raw || '').replace(/@.*$/, '').replace(/\D/g, '');
  return digits ? `${digits}@s.whatsapp.net` : '';
}

class LabelSyncService {
  /**
   * Sinkronkan perubahan label customer ke WhatsApp (WAHA) — OPT-IN PER TENANT.
   * Kontrak:
   * - flag tenant `sync_labels_to_whatsapp` OFF / DB tak terbaca / provider WABA -> 'disabled' (NOL panggilan WAHA).
   * - add/remove berupa ID label internal (Prisma `labels.id`); mapping ke ID WAHA via `labels.waha_label_id`.
   * - Bisa juga pakai addLabelNames/removeLabelNames (nama label internal) — seam akan resolve ke ID.
   * - Ada label internal tanpa `waha_label_id` -> 'skipped' (fail-closed, tanpa fallback nama).
   * - Kegagalan WAHA -> 'failed'; TIDAK pernah melempar & TIDAK me-rollback DB.
   */
  async syncCustomerLabelsToWhatsApp(params: {
    tenantId: string;
    customerId?: string;
    phone?: string;
    addLabelIds?: string[];
    removeLabelIds?: string[];
    addLabelNames?: string[];
    removeLabelNames?: string[];
    origin: string;
  }): Promise<LabelSyncResult> {
    const { tenantId, origin } = params;
    try {
      let tenant: { sync_labels_to_whatsapp?: boolean; whatsapp_provider?: string | null } | null = null;
      try {
        tenant = await prisma.tenant.findUnique({
          where: { id: tenantId },
          select: { sync_labels_to_whatsapp: true, whatsapp_provider: true },
        });
      } catch (err: any) {
        console.warn(`[WAHA LABEL SYNC] tenant lookup gagal (${tenantId}) -> disabled:`, err?.message || err);
        return { status: 'disabled' };
      }

      if (!tenant?.sync_labels_to_whatsapp) return { status: 'disabled' };
      if ((tenant as any).whatsapp_provider === 'WABA') return { status: 'disabled' };

      let addIds = Array.from(new Set((params.addLabelIds || []).filter(Boolean)));
      let remIds = Array.from(new Set((params.removeLabelIds || []).filter(Boolean)));

      const addNames = Array.from(new Set((params.addLabelNames || []).map((s) => String(s || '').trim()).filter(Boolean)));
      const remNames = Array.from(new Set((params.removeLabelNames || []).map((s) => String(s || '').trim()).filter(Boolean)));
      if ((addNames.length > 0 || remNames.length > 0) && addIds.length === 0 && remIds.length === 0) {
        // Resolve nama -> ID di dalam seam agar route tidak perlu query Prisma ekstra.
        try {
          const names = Array.from(new Set([...addNames, ...remNames]));
          const rows = await prisma.label.findMany({
            where: { tenant_id: tenantId, name: { in: names, mode: 'insensitive' as any } },
            select: { id: true, name: true },
          });
          const byName = new Map(rows.map((r) => [String(r.name || '').toLowerCase(), r.id]));
          addIds = addNames.map((n) => byName.get(n.toLowerCase())).filter((v): v is string => !!v);
          remIds = remNames.map((n) => byName.get(n.toLowerCase())).filter((v): v is string => !!v);
        } catch (err: any) {
          console.warn(`[WAHA LABEL SYNC] resolve label name gagal origin=${origin}:`, err?.message || err);
          return { status: 'skipped', reason: 'label_name_lookup_gagal' };
        }
      }

      if (addIds.length === 0 && remIds.length === 0) {
        // Bila nama diminta tapi tidak resolve, anggap skipped (label belum ada di DB).
        if (addNames.length > 0 || remNames.length > 0) return { status: 'skipped', reason: 'label_internal_tidak_ditemukan' };
        return { status: 'noop' };
      }

      let phone = params.phone || '';
      if (!phone && params.customerId) {
        try {
          const cust = await prisma.customer.findUnique({ where: { id: params.customerId }, select: { phone: true } });
          phone = cust?.phone || '';
        } catch (_err) {
          // safe-catch-ok: DB offline/lookup gagal -> phone kosong, seam return skipped (fail-closed)
        }
      }
      const chatId = toChatId(phone);
      if (!chatId) return { status: 'skipped', reason: 'phone_tidak_ditemukan' };

      let labels: Array<{ id: string; name: string; waha_label_id: string | null }> = [];
      try {
        labels = await prisma.label.findMany({
          where: { tenant_id: tenantId, id: { in: [...addIds, ...remIds] } },
          select: { id: true, name: true, waha_label_id: true },
        });
      } catch (err: any) {
        console.warn(`[WAHA LABEL SYNC] lookup label gagal origin=${origin}:`, err?.message || err);
        return { status: 'skipped', reason: 'label_lookup_gagal' };
      }

      const byId = new Map(labels.map((l) => [l.id, l]));
      const mapToWaha = (ids: string[]): string[] | null => {
        const out: string[] = [];
        for (const id of ids) {
          const row = byId.get(id);
          if (!row || !row.waha_label_id) {
            console.warn(
              `[WAHA LABEL SYNC] SKIP ${origin}: label internal ${id} (${row?.name || '?'}) belum punya waha_label_id - tidak ada fallback nama.`
            );
            return null;
          }
          out.push(String(row.waha_label_id));
        }
        return out;
      };

      const addWaha = mapToWaha(addIds);
      const remWaha = mapToWaha(remIds);
      if (addWaha === null || remWaha === null) {
        return { status: 'skipped', reason: 'waha_label_id_belum_dipetakan' };
      }

      const { getWahaClientForTenant } = await import('../integrations/whatsapp/factory');
      const client = await getWahaClientForTenant(tenantId);
      const applyFn = (client as any).applyChatLabelsByWahaIds;
      if (typeof applyFn !== 'function') {
        return { status: 'failed', reason: 'client_tidak_menyediakan_method' };
      }

      const ok = await (client as any).applyChatLabelsByWahaIds(chatId, addWaha, remWaha);
      console.log(
        `[WAHA LABEL SYNC] tenant=${tenantId} origin=${origin} chatId=${chatId} add=[${addWaha.join(',')}] remove=[${remWaha.join(',')}] status=${ok ? 'ok' : 'failed'}`
      );
      return ok ? { status: 'ok' } : { status: 'failed', reason: 'waha_menolak' };
    } catch (err: any) {
      console.warn(`[WAHA LABEL SYNC] error origin=${origin}:`, err?.message || err);
      return { status: 'failed', reason: err?.message || 'error_tidak_dikenal' };
    }
  }
}

export const labelSyncService = new LabelSyncService();
