import { prisma } from '../db/client';

type Row = {
  id: string;
  tenant_id: string;
  customer_id: string;
  cycle_number: number;
  treatment_number: number;
  discount_pct: number;
  status: string;
  active_claim_key: string | null;
};

function slotKey(r: Row): string {
  return `${r.tenant_id}:${r.customer_id}:${r.cycle_number}:${r.treatment_number}`;
}

async function main() {
  const apply = process.argv.includes('--apply');
  const dryRun = !apply;
  console.log(`[normalize-loyalty-claim-keys] mode=${dryRun ? 'DRY-RUN' : 'APPLY'} (default dry-run; pakai --apply eksplisit)`);
  if (!dryRun) {
    console.log('[normalize-loyalty-claim-keys] PERINGATAN: --apply akan mengubah data. Jangan jalankan ke live tanpa persetujuan eksplisit.');
  }

  const rows = await (prisma as any).loyaltyRedemption.findMany({
    where: { status: { in: ['PENDING', 'CONFIRMED'] }, active_claim_key: { not: null } },
    select: {
      id: true,
      tenant_id: true,
      customer_id: true,
      cycle_number: true,
      treatment_number: true,
      discount_pct: true,
      status: true,
      active_claim_key: true,
    },
    orderBy: [{ tenant_id: 'asc' }, { customer_id: 'asc' }, { cycle_number: 'asc' }, { treatment_number: 'asc' }],
  }) as Row[];

  let scanned = 0;
  let needsChange = 0;
  let changed = 0;
  let conflicts = 0;
  let skipped = 0;

  for (const row of rows) {
    scanned += 1;
    const expected = slotKey(row);
    if (row.active_claim_key === expected) { skipped += 1; continue; }
    needsChange += 1;
    console.log(`[CANDIDATE] id=${row.id} tenant=${row.tenant_id} customer=${row.customer_id} cycle=${row.cycle_number} treatment=${row.treatment_number} pct=${row.discount_pct} status=${row.status} old=${row.active_claim_key} new=${expected}`);
    if (dryRun) continue;

    try {
      await (prisma as any).loyaltyRedemption.update({
        where: { id: row.id },
        data: { active_claim_key: expected },
      });
      changed += 1;
      console.log(`[APPLIED] id=${row.id} -> ${expected}`);
    } catch (err: any) {
      if (err?.code === 'P2002') {
        conflicts += 1;
        console.error(`[CONFLICT] id=${row.id} key=${expected} bentrok unique. Tidak diubah massal.`);
        continue;
      }
      throw err;
    }
  }

  console.log(JSON.stringify({ mode: dryRun ? 'dry-run' : 'apply', scanned, needsChange, changed, conflicts, skipped }, null, 2));
}

main()
  .catch((err) => {
    console.error('[normalize-loyalty-claim-keys] ERROR', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect().catch(() => undefined);
  });
