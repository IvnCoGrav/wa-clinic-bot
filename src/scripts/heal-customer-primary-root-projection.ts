/**
 * heal-customer-primary-root-projection.ts
 *
 * Memulihkan data lama yang "drift": root Customer tidak sinkron dengan kartu
 * alamat primary (dampak bug "Jadikan Alamat Utama" sebelum perbaikan Fase 1-2).
 *
 * Sifat:
 * - DEFAULT = DRY-RUN (read-only). Tulis HANYA dengan --apply (atau --commit).
 * - Idempoten: run kedua setelah apply menghasilkan 0 perubahan.
 * - Tidak menduplikasi logika proyeksi: deteksi pakai domain
 *   buildRootProjectionFromPrimary; apply pakai seam kanonik
 *   customerService.setDefaultAddress (yang memproyeksikan root via seam yang sama).
 * - Error per-customer tidak menghentikan batch.
 *
 * Usage:
 *   npx tsx src/scripts/heal-customer-primary-root-projection.ts --dry-run
 *   npx tsx src/scripts/heal-customer-primary-root-projection.ts --dry-run --tenant=<id> --limit=200
 *   npx tsx src/scripts/heal-customer-primary-root-projection.ts --dry-run --customer=<id> --json
 *   npx tsx src/scripts/heal-customer-primary-root-projection.ts --apply --tenant=<id>
 */
import { prisma } from '../db/client';
import { customerService } from '../services/customer.service';
import {
  planPrimaryRootProjectionHeal,
  summarizeHealPlans,
  maskPhone,
  type HealCandidateCustomer,
  type HealPlan,
} from './lib/heal-customer-primary-root-projection';

const isApply = process.argv.includes('--apply') || process.argv.includes('--commit');
const isDryRun = !isApply;
const tenantArg = process.argv.find((a) => a.startsWith('--tenant='));
const limitArg = process.argv.find((a) => a.startsWith('--limit='));
const customerArg = process.argv.find((a) => a.startsWith('--customer='));
const jsonMode = process.argv.includes('--json');

const tenantFilter = tenantArg ? tenantArg.split('=').slice(1).join('=').trim() : null;
const customerFilter = customerArg ? customerArg.split('=').slice(1).join('=').trim() : null;
const limit = limitArg ? Math.max(1, parseInt(limitArg.split('=')[1] || '0', 10) || 500) : 500;

type CandidateRow = { customer_id: string; tenant_id: string; is_primary: boolean };

function toCandidateCustomer(row: any): HealCandidateCustomer {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    phone: row.phone ?? null,
    name: row.name ?? null,
    kelurahan: row.kelurahan ?? null,
    kecamatan: row.kecamatan ?? null,
    kota: row.kota ?? null,
    lat: typeof row.lat === 'number' ? row.lat : (row.lat == null ? null : Number(row.lat)),
    lng: typeof row.lng === 'number' ? row.lng : (row.lng == null ? null : Number(row.lng)),
    distance_km: typeof row.distance_km === 'number' ? row.distance_km : (row.distance_km == null ? null : Number(row.distance_km)),
    ongkir: typeof row.ongkir === 'number' ? row.ongkir : (row.ongkir == null ? null : Number(row.ongkir)),
    location_source: row.location_source ?? null,
    preferences: row.preferences ?? null,
  };
}

function normalizeNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export async function collectCustomerIds(): Promise<{
  primaryCustomerIds: Array<{ customerId: string; tenantId: string }>;
  noPrimaryCustomerIds: Array<{ customerId: string; tenantId: string }>;
}> {
  const where: any = {};
  if (tenantFilter) where.tenant_id = tenantFilter;
  if (customerFilter) where.customer_id = customerFilter;

  const rows: CandidateRow[] = await (prisma as any).customerAddress.findMany({
    where,
    select: { customer_id: true, tenant_id: true, is_primary: true },
  });

  const byCustomer = new Map<string, { customerId: string; tenantId: string; hasPrimary: boolean; hasAny: boolean }>();
  for (const row of rows) {
    const key = `${row.tenant_id}::${row.customer_id}`;
    const cur = byCustomer.get(key) || { customerId: row.customer_id, tenantId: row.tenant_id, hasPrimary: false, hasAny: false };
    cur.hasAny = true;
    if (row.is_primary === true) cur.hasPrimary = true;
    byCustomer.set(key, cur);
  }

  const primaryCustomerIds: Array<{ customerId: string; tenantId: string }> = [];
  const noPrimaryCustomerIds: Array<{ customerId: string; tenantId: string }> = [];
  for (const v of byCustomer.values()) {
    if (v.hasPrimary) primaryCustomerIds.push({ customerId: v.customerId, tenantId: v.tenantId });
    else if (v.hasAny) noPrimaryCustomerIds.push({ customerId: v.customerId, tenantId: v.tenantId });
  }

  // Urutan deterministik untuk batch yang stabil
  primaryCustomerIds.sort((a, b) => a.customerId.localeCompare(b.customerId));
  noPrimaryCustomerIds.sort((a, b) => a.customerId.localeCompare(b.customerId));
  return { primaryCustomerIds, noPrimaryCustomerIds };
}

export async function buildPlanForCustomer(customerId: string, tenantId: string): Promise<HealPlan & { phone?: string | null; name?: string | null }> {
  const customer = await prisma.customer.findFirst({
    where: { id: customerId, tenant_id: tenantId },
  });
  if (!customer) {
    return {
      status: 'skip_no_primary',
      customerId,
      tenantId,
      primaryId: null,
      changedFields: [],
      projection: null,
      reason: 'skip: customer tidak ditemukan',
      phone: null,
      name: null,
    };
  }

  const addresses = await customerService.getSavedAddresses(customerId, tenantId);
  const plan = planPrimaryRootProjectionHeal(toCandidateCustomer(customer), addresses);
  return { ...plan, phone: (customer as any).phone ?? null, name: (customer as any).name ?? null };
}

function formatPlanLine(plan: HealPlan & { phone?: string | null; name?: string | null }): string {
  const who = `${plan.customerId} (${maskPhone(plan.phone)}${plan.name ? `, ${plan.name}` : ''})`;
  if (plan.status === 'drift') {
    return `[DRIFT] ${who} tenant=${plan.tenantId} primary=${plan.primaryId} fields=[${plan.changedFields.join(', ')}]`;
  }
  if (plan.status === 'skip_no_primary') {
    return `[SKIP] ${who} tenant=${plan.tenantId} :: ${plan.reason}`;
  }
  return `[OK] ${who} tenant=${plan.tenantId} primary=${plan.primaryId}`;
}

export async function run(): Promise<void> {
  console.log(`[HEAL PRIMARY->ROOT] mode=${isDryRun ? 'DRY-RUN (read-only)' : 'APPLY (MENULIS)'} tenant=${tenantFilter || '(semua)'} customer=${customerFilter || '(semua)'} limit=${limit}`);
  if (isApply) {
    console.log('[HEAL PRIMARY->ROOT] Pastikan backup/izin operasional sudah siap. Script ini akan menulis DB (setDefaultAddress kanonik).');
  }

  const { primaryCustomerIds, noPrimaryCustomerIds } = await collectCustomerIds();
  const limitedPrimary = primaryCustomerIds.slice(0, limit);

  const plans: Array<HealPlan & { phone?: string | null; name?: string | null }> = [];
  const noPrimaryPlans: Array<HealPlan & { phone?: string | null; name?: string | null }> = [];

  // Laporkan customer yang punya kartu tapi tidak ada primary.
  for (const item of noPrimaryCustomerIds.slice(0, Math.max(0, limit - limitedPrimary.length))) {
    const customer = await prisma.customer.findFirst({ where: { id: item.customerId, tenant_id: item.tenantId } }).catch(() => null);
    noPrimaryPlans.push({
      status: 'skip_no_primary',
      customerId: item.customerId,
      tenantId: item.tenantId,
      primaryId: null,
      changedFields: [],
      projection: null,
      reason: 'skip: punya kartu alamat tapi tidak ada primary (isPrimary=true)',
      phone: (customer as any)?.phone ?? null,
      name: (customer as any)?.name ?? null,
    });
  }

  for (const item of limitedPrimary) {
    try {
      const plan = await buildPlanForCustomer(item.customerId, item.tenantId);
      plans.push(plan);
    } catch (err: any) {
      plans.push({
        status: 'skip_no_primary',
        customerId: item.customerId,
        tenantId: item.tenantId,
        primaryId: null,
        changedFields: [],
        projection: null,
        reason: `skip: error baca data (${err?.message || String(err)})`,
        phone: null,
        name: null,
      });
    }
  }

  const allPlans = [...plans, ...noPrimaryPlans];
  const summary = summarizeHealPlans(allPlans);
  const driftPlans = plans.filter((p) => p.status === 'drift');

  if (!jsonMode) {
    console.log(`[HEAL PRIMARY->ROOT] Kandidat dengan primary: ${primaryCustomerIds.length} (diproses ${limitedPrimary.length})`);
    console.log(`[HEAL PRIMARY->ROOT] Kandidat punya kartu tapi tanpa primary: ${noPrimaryCustomerIds.length} (dilaporkan ${noPrimaryPlans.length})`);
    for (const p of allPlans) {
      // Tampilkan yang drift / skip; yang sudah sinkron diringkas agar log tidak banjir.
      if (p.status !== 'already_synced') console.log(formatPlanLine(p));
    }
    if (summary.already_synced > 0) {
      console.log(`[HEAL PRIMARY->ROOT] ${summary.already_synced} customer sudah sinkron (tidak ditampilkan satu per satu).`);
    }
    console.log(`[HEAL PRIMARY->ROOT] Ringkasan: ${JSON.stringify(summary)}`);
    if (isDryRun) {
      console.log(`[HEAL PRIMARY->ROOT] DRY-RUN selesai: ${driftPlans.length} customer akan di-heal jika --apply dijalankan. 0 tulis.`);
    }
  }

  let applied = 0;
  let failed = 0;
  const applyResults: Array<{ customerId: string; tenantId: string; primaryId: string | null; status: 'applied' | 'failed' | 'dry_run'; error?: string }> = [];

  if (isApply) {
    for (const plan of driftPlans) {
      if (!plan.primaryId) continue;
      try {
        // Seam kanonik: setDefaultAddress -> ensureSinglePrimary + persist + projectPrimaryAddressToRoot.
        // Tidak memanggil updateCustomerLocation. Idempoten.
        await customerService.setDefaultAddress(plan.customerId, plan.primaryId, plan.tenantId);
        applied++;
        applyResults.push({ customerId: plan.customerId, tenantId: plan.tenantId, primaryId: plan.primaryId, status: 'applied' });
        console.log(`[APPLIED] ${plan.customerId} tenant=${plan.tenantId} primary=${plan.primaryId} fields=[${plan.changedFields.join(', ')}]`);
      } catch (err: any) {
        failed++;
        const message = err?.message || String(err);
        applyResults.push({ customerId: plan.customerId, tenantId: plan.tenantId, primaryId: plan.primaryId, status: 'failed', error: message });
        console.warn(`[FAILED] ${plan.customerId} tenant=${plan.tenantId} primary=${plan.primaryId} :: ${message}`);
      }
    }
  } else {
    for (const plan of driftPlans) {
      applyResults.push({ customerId: plan.customerId, tenantId: plan.tenantId, primaryId: plan.primaryId, status: 'dry_run' });
    }
  }

  const result = {
    mode: isDryRun ? 'dry-run' : 'apply',
    tenantFilter,
    customerFilter,
    limit,
    scanned: {
      primaryCandidates: primaryCustomerIds.length,
      primaryCandidatesProcessed: limitedPrimary.length,
      noPrimaryCandidates: noPrimaryCustomerIds.length,
      noPrimaryReported: noPrimaryPlans.length,
    },
    summary,
    applied,
    failed,
    driftCustomerIds: driftPlans.map((p) => p.customerId),
    plans: allPlans.map((p) => ({
      status: p.status,
      customerId: p.customerId,
      tenantId: p.tenantId,
      primaryId: p.primaryId,
      changedFields: p.changedFields,
      reason: p.reason,
      phoneMasked: maskPhone(p.phone),
      name: p.name ?? null,
    })),
    applyResults,
  };

  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`[HEAL PRIMARY->ROOT] Selesai: applied=${applied} failed=${failed} drift=${driftPlans.length}${isDryRun ? ' (DRY-RUN: 0 tulis)' : ''}`);
  }

  // Exit code non-zero bila ada failure saat apply, agar operator sadar.
  if (isApply && failed > 0) {
    process.exitCode = 1;
  }
}

const isMainScript = typeof process !== 'undefined' && process.argv[1] &&
  process.argv[1].includes('heal-customer-primary-root-projection') &&
  !process.argv[1].includes('.test.');

if (isMainScript) {
  run()
    .catch((e) => {
      console.error('[HEAL PRIMARY->ROOT ERROR]', e);
      process.exit(1);
    })
    .finally(async () => {
      await prisma.$disconnect().catch(() => {});
    });
}
