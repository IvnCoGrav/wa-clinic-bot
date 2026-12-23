/**
 * [AG][Fase 6/7][S-1] Dry-run cek duplikat slot klaim loyalty aktif.
 * JANGAN jalankan --apply ke live tanpa persetujuan eksplisit.
 *
 * Usage:
 *   npx tsx scripts/normalize-loyalty-claim-keys.ts          # dry-run (default)
 */
import { prisma } from '../src/db/client';

async function main() {
  const dryRun = !process.argv.includes('--apply');
  console.log(`[loyalty-normalize] mode=${dryRun ? 'dry-run' : 'apply'} (apply tidak diimplementasi; resolve manual)`);

  const duplicates: Array<any> = await (prisma as any).$queryRawUnsafe(`
    SELECT tenant_id, customer_id, cycle_number, treatment_number, COUNT(*)::int AS dup_count,
           ARRAY_AGG(id) AS redemption_ids
    FROM loyalty_redemptions
    WHERE status IN ('PENDING','CONFIRMED') AND reservation_id IS NOT NULL
    GROUP BY tenant_id, customer_id, cycle_number, treatment_number
    HAVING COUNT(*) > 1
    ORDER BY tenant_id, customer_id, cycle_number, treatment_number
  `);

  console.log(`[loyalty-normalize] active-slot duplicates: ${duplicates.length}`);
  for (const row of duplicates) {
    console.log(` - tenant=${row.tenant_id} customer=${row.customer_id} cycle=${row.cycle_number} treatment=${row.treatment_number} count=${row.dup_count} ids=${JSON.stringify(row.redemption_ids)}`);
  }

  if (duplicates.length > 0) {
    console.log('[loyalty-normalize] STOP: ada duplikat. Jangan apply migrasi unique index sebelum duplikat diresolve manual (append-only void salah satu).');
    process.exitCode = 2;
  } else {
    console.log('[loyalty-normalize] OK: tidak ada duplikat slot aktif. Aman untuk lanjut pra-cek migrasi (tetap butuh persetujuan owner sebelum apply live).');
  }
}

main()
  .catch((err) => {
    console.error('[loyalty-normalize] ERROR', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect().catch(() => {});
  });
