import { prisma } from '../db/client';
import { getCachedLidPhone, setCachedLidPhone } from '../integrations/waha/label-cache';
import { getWahaClientForTenant } from '../integrations/whatsapp/factory';
import { classifyInternalLabelFlags as classifyLabelFlags } from '../domain/label-flags';

export type LidResolution = { phone: string; source: 'cache' | 'db' | 'waha_lids' };
export type WahaLabelResolution =
  | { status: 'found'; label: { id: string; name: string } }
  | { status: 'unmapped' }
  | { status: 'unavailable' };

function normalizeLidJid(lid: string): string {
  const digits = String(lid || '').trim().replace(/@.*$/, '').replace(/:\d+$/, '').replace(/\D/g, '');
  return digits ? `${digits}@lid` : '';
}
function normalizePhoneDigits(phone: string): string {
  return String(phone || '').replace(/@.*$/, '').replace(/\D/g, '');
}

class LabelIdentityService {
  /** Persist pemetaan LID->PN ke DB (best-effort) + cache in-memory. */
  async persistLidMapping(tenantId: string, lid: string, phone: string, source: string): Promise<void> {
    const cleanLid = normalizeLidJid(lid);
    const digits = normalizePhoneDigits(phone);
    if (!cleanLid || digits.length < 8) return;
    setCachedLidPhone(cleanLid, digits);
    try {
      await prisma.whatsappLidMap.upsert({
        where: { tenant_id_lid: { tenant_id: tenantId, lid: cleanLid } },
        update: { phone: digits, source },
        create: { tenant_id: tenantId, lid: cleanLid, phone: digits, source },
      });
    } catch (err: any) {
      console.warn(`[LABEL IDENTITY] gagal persist LID ${cleanLid} -> ${digits}:`, err?.message || err);
    }
  }

  /** Resolve nomor HP dari LID: cache -> DB -> WAHA /lids/{lid} (lalu persist). Null = belum terpetakan. */
  async resolvePhoneForLid(tenantId: string, lid: string): Promise<LidResolution | null> {
    const cleanLid = normalizeLidJid(lid);
    if (!cleanLid) return null;
    const cached = getCachedLidPhone(cleanLid);
    if (cached && cached.length >= 8) return { phone: cached, source: 'cache' };
    try {
      const row = await prisma.whatsappLidMap.findUnique({
        where: { tenant_id_lid: { tenant_id: tenantId, lid: cleanLid } },
        select: { phone: true },
      });
      if (row?.phone && row.phone.length >= 8) {
        setCachedLidPhone(cleanLid, row.phone);
        return { phone: row.phone, source: 'db' };
      }
    } catch (err: any) {
      console.warn(`[LABEL IDENTITY] DB baca lid map gagal (${cleanLid}):`, err?.message || err);
    }
    try {
      const client = await getWahaClientForTenant(tenantId);
      const lookup = await client.getLidLookupForLid(cleanLid);
      if (lookup?.ok && lookup.pn) {
        const digits = normalizePhoneDigits(lookup.pn);
        if (digits.length >= 8) {
          await this.persistLidMapping(tenantId, cleanLid, digits, 'waha_lids');
          return { phone: digits, source: 'waha_lids' };
        }
      }
    } catch (err: any) {
      console.warn(`[LABEL IDENTITY] lookup WAHA /lids gagal (${cleanLid}):`, err?.message || err);
    }
    return null;
  }

  /** Resolve LID dari nomor HP customer: DB whatsapp_lid_map -> WAHA /lids/pn/{phone} (lalu persist). Null bila belum ada. */
  async resolveLidForPhone(tenantId: string, phone: string): Promise<{ lid: string; source: 'db' | 'waha_lids' } | null> {
    const digits = normalizePhoneDigits(phone);
    if (digits.length < 8) return null;
    try {
      const row = await prisma.whatsappLidMap.findFirst({
        where: { tenant_id: tenantId, phone: digits },
        orderBy: { updated_at: 'desc' },
        select: { lid: true },
      });
      const clean = row?.lid ? normalizeLidJid(row.lid) : '';
      if (clean) return { lid: clean, source: 'db' };
    } catch (err: any) {
      console.warn('[LABEL IDENTITY] DB baca phone->lid gagal:', err?.message || err);
    }
    try {
      const client = await getWahaClientForTenant(tenantId);
      const lookup = await client.getLidLookupForPhone(digits);
      if (lookup?.ok && lookup.lid) {
        const clean = normalizeLidJid(lookup.lid);
        if (clean) {
          await this.persistLidMapping(tenantId, clean, digits, 'waha_lids');
          return { lid: clean, source: 'waha_lids' };
        }
      }
    } catch (err: any) {
      console.warn('[LABEL IDENTITY] lookup phone->lid gagal:', err?.message || err);
    }
    return null;
  }

  /**
   * Pemetaan ID label WAHA -> label internal (kolom labels.waha_label_id).
   * TIDAK ada fallback pencocokan nama di sini.
   */
  async resolveInternalLabelByWahaId(tenantId: string, wahaLabelId: string): Promise<WahaLabelResolution> {
    const id = String(wahaLabelId || '').trim();
    if (!id) return { status: 'unmapped' };
    try {
      const label = await prisma.label.findFirst({
        where: { tenant_id: tenantId, waha_label_id: id },
        select: { id: true, name: true },
      });
      return label ? { status: 'found', label } : { status: 'unmapped' };
    } catch (err: any) {
      console.warn(`[LABEL IDENTITY] DB baca mapping label gagal (waha_label_id=${id}):`, err?.message || err);
      return { status: 'unavailable' };
    }
  }

  /** Klasifikasi semantik flag dari nama label internal DB (unik per tenant, jadi deterministik). */
  classifyInternalLabelFlags(name: string): { isHold: boolean; isAdmin: boolean } {
    return classifyLabelFlags(name);
  }
}

export const labelIdentityService = new LabelIdentityService();
