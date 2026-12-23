import { describe, it, expect } from 'vitest';
import {
  buildRepeatOrderReconcilePlan,
  parseRepeatOrderArgs,
  sortRepeatOrderRows,
} from '../../src/scripts/reconcile-repeat-order-flag';

describe('reconcile-repeat-order-flag (#395)', () => {
  it('parse args: default dry-run, --apply eksplisit menonaktifkan dry-run', () => {
    expect(parseRepeatOrderArgs([])).toEqual({ apply: false, dryRun: true });
    expect(parseRepeatOrderArgs(['--dry-run'])).toEqual({ apply: false, dryRun: true });
    expect(parseRepeatOrderArgs(['--apply'])).toEqual({ apply: true, dryRun: false });
    expect(parseRepeatOrderArgs(['--apply', '--dry-run'])).toEqual({ apply: true, dryRun: true });
  });

  it('mengurutkan booking_date ASC NULLS LAST, lalu created_at, lalu id', () => {
    const sorted = sortRepeatOrderRows([
      { id: 'b', customer_id: 'c1', booking_date: null, created_at: '2026-01-01T00:00:00Z', is_repeat_order: false, status: 'completed' },
      { id: 'a', customer_id: 'c1', booking_date: '2026-12-02T00:00:00Z', created_at: '2026-12-02T00:00:00Z', is_repeat_order: false, status: 'completed' },
      { id: 'c', customer_id: 'c1', booking_date: '2026-12-01T00:00:00Z', created_at: '2026-12-01T00:00:00Z', is_repeat_order: false, status: 'completed' },
    ]);
    expect(sorted.map((r) => r.id)).toEqual(['c', 'a', 'b']);
  });

  it('dry-run/plan: mendeteksi mismatch tanpa menulis apa pun (pure function)', () => {
    const plan = buildRepeatOrderReconcilePlan([
      { id: 'r1', customer_id: 'c1', booking_date: '2026-12-01T00:00:00Z', created_at: '2026-12-01T00:00:00Z', is_repeat_order: true, status: 'completed' },
      { id: 'r2', customer_id: 'c1', booking_date: '2026-12-05T00:00:00Z', created_at: '2026-12-05T00:00:00Z', is_repeat_order: false, status: 'completed' },
    ]);
    expect(plan.totalQualifyingRows).toBe(2);
    expect(plan.customers).toBe(1);
    expect(plan.mismatches).toEqual([
      expect.objectContaining({ id: 'r1', actual: true, expected: false }),
      expect.objectContaining({ id: 'r2', actual: false, expected: true }),
    ]);
  });

  it('idempoten: bila sudah benar tidak ada mismatch', () => {
    const rows = [
      { id: 'r1', customer_id: 'c1', booking_date: '2026-12-01T00:00:00Z', created_at: '2026-12-01T00:00:00Z', is_repeat_order: false, status: 'confirmed' },
      { id: 'r2', customer_id: 'c1', booking_date: '2026-12-05T00:00:00Z', created_at: '2026-12-05T00:00:00Z', is_repeat_order: true, status: 'completed' },
    ];
    const plan1 = buildRepeatOrderReconcilePlan(rows);
    const plan2 = buildRepeatOrderReconcilePlan(rows);
    expect(plan1.mismatches).toHaveLength(0);
    expect(plan2.mismatches).toHaveLength(0);
  });

  it('hanya status qualifying yang dihitung; cancelled diabaikan', () => {
    const plan = buildRepeatOrderReconcilePlan([
      { id: 'r1', customer_id: 'c1', booking_date: '2026-12-01T00:00:00Z', created_at: '2026-12-01T00:00:00Z', is_repeat_order: false, status: 'completed' },
      { id: 'r2', customer_id: 'c1', booking_date: '2026-12-02T00:00:00Z', created_at: '2026-12-02T00:00:00Z', is_repeat_order: false, status: 'cancelled' },
      { id: 'r3', customer_id: 'c1', booking_date: '2026-12-03T00:00:00Z', created_at: '2026-12-03T00:00:00Z', is_repeat_order: false, status: 'confirmed' },
    ]);
    // r2 cancelled diabaikan => r3 adalah repeat ke-2 dari qualifying (r1, r3)
    expect(plan.totalQualifyingRows).toBe(2);
    expect(plan.mismatches).toEqual([expect.objectContaining({ id: 'r3', expected: true })]);
  });

  it('tanpa updateMany massal di script (guard struktur)', async () => {
    const fs = await import('fs');
    const src = fs.readFileSync('src/scripts/reconcile-repeat-order-flag.ts', 'utf8');
    expect(src).not.toMatch(/\.updateMany\s*\(/);
    expect(src).toContain('--dry-run');
    expect(src).toContain('--apply');
  });
});
