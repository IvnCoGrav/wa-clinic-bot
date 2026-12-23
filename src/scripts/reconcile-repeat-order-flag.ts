import { prisma } from '../db/client';

export type RepeatOrderRow = {
  id: string;
  customer_id: string;
  booking_date: Date | string | null;
  created_at: Date | string | null;
  is_repeat_order: boolean | null;
  status?: string | null;
};

export type RepeatOrderMismatch = {
  id: string;
  customer_id: string;
  booking_date: string | null;
  created_at: string | null;
  status: string | null;
  actual: boolean;
  expected: boolean;
};

export const REPEAT_ORDER_QUALIFYING_STATUSES = ['confirmed', 'en_route', 'completed'] as const;

function toIso(v: Date | string | null | undefined): string | null {
  if (v == null) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

function toMs(v: Date | string | null | undefined): number | null {
  if (v == null) return null;
  const ms = v instanceof Date ? v.getTime() : new Date(v).getTime();
  return Number.isFinite(ms) ? ms : null;
}

export function sortRepeatOrderRows<T extends RepeatOrderRow>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const ad = toMs(a.booking_date);
    const bd = toMs(b.booking_date);
    if (ad == null && bd != null) return 1; // NULLS LAST
    if (ad != null && bd == null) return -1;
    if (ad != null && bd != null && ad !== bd) return ad - bd;
    const ac = toMs(a.created_at) ?? 0;
    const bc = toMs(b.created_at) ?? 0;
    if (ac !== bc) return ac - bc;
    return String(a.id).localeCompare(String(b.id));
  });
}

export function buildRepeatOrderReconcilePlan(rows: RepeatOrderRow[]): {
  mismatches: RepeatOrderMismatch[];
  totalQualifyingRows: number;
  customers: number;
} {
  const qualifying = rows.filter((r) =>
    REPEAT_ORDER_QUALIFYING_STATUSES.includes(String(r.status || '').toLowerCase() as any),
  );
  const byCustomer = new Map<string, RepeatOrderRow[]>();
  for (const row of qualifying) {
    const list = byCustomer.get(row.customer_id) || [];
    list.push(row);
    byCustomer.set(row.customer_id, list);
  }

  const mismatches: RepeatOrderMismatch[] = [];
  for (const list of byCustomer.values()) {
    const sorted = sortRepeatOrderRows(list);
    sorted.forEach((row, index) => {
      const expected = index > 0;
      const actual = Boolean(row.is_repeat_order);
      if (actual !== expected) {
        mismatches.push({
          id: row.id,
          customer_id: row.customer_id,
          booking_date: toIso(row.booking_date),
          created_at: toIso(row.created_at),
          status: row.status ?? null,
          actual,
          expected,
        });
      }
    });
  }

  return { mismatches, totalQualifyingRows: qualifying.length, customers: byCustomer.size };
}

export function parseRepeatOrderArgs(argv: string[]): { apply: boolean; dryRun: boolean } {
  const apply = argv.includes('--apply');
  const dryRun = !apply || argv.includes('--dry-run');
  return { apply, dryRun };
}

async function main() {
  const { apply, dryRun } = parseRepeatOrderArgs(process.argv.slice(2));
  if (!dryRun && !apply) {
    throw new Error('Mode tidak aman: gunakan --dry-run (default) atau --apply eksplisit.');
  }

  const rows = await prisma.reservation.findMany({
    where: { status: { in: [...REPEAT_ORDER_QUALIFYING_STATUSES] } },
    select: {
      id: true,
      customer_id: true,
      booking_date: true,
      created_at: true,
      is_repeat_order: true,
      status: true,
    },
  });

  const plan = buildRepeatOrderReconcilePlan(rows as any);
  console.log(JSON.stringify({
    mode: dryRun ? 'dry-run' : 'apply',
    totalQualifyingRows: plan.totalQualifyingRows,
    customers: plan.customers,
    mismatchCount: plan.mismatches.length,
    sample: plan.mismatches.slice(0, 20),
  }, null, 2));

  if (dryRun) {
    console.log('DRY RUN: tidak ada UPDATE yang dijalankan.');
    return;
  }

  // --apply: backup lalu update hanya mismatch (tanpa updateMany massal).
  const backupName = '_backup_repeat_order_20261222';
  await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "${backupName}"`);
  await prisma.$executeRawUnsafe(
    `CREATE TABLE "${backupName}" AS SELECT id, customer_id, booking_date, created_at, status, is_repeat_order, NOW() AS backed_up_at FROM "reservations" WHERE id = ANY($1::text[])`,
    plan.mismatches.map((m) => m.id),
  );

  let updated = 0;
  for (const mismatch of plan.mismatches) {
    await prisma.reservation.update({
      where: { id: mismatch.id },
      data: { is_repeat_order: mismatch.expected },
    });
    updated += 1;
  }

  const auditCount = await prisma.reservation.count({ where: { id: { in: plan.mismatches.map((m) => m.id) } } });
  console.log(JSON.stringify({ mode: 'apply', backupName, updated, auditCount }, null, 2));
}

if (require.main === module) {
  main()
    .catch((err) => {
      console.error('[reconcile-repeat-order-flag] gagal:', err);
      process.exit(1);
    })
    .finally(async () => {
      await prisma.$disconnect().catch(() => undefined);
    });
}
