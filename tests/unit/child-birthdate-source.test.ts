import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../src/db/client';
import { ChildService } from '../../src/services/child.service';
import { computeLoyaltyState } from '../../src/domain/loyalty-calculator';
import { resolveChildBirthDateUpdate } from '../../src/domain/child-display';

describe('Child birth_date_source (Fase 3)', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('create dari teks usia -> birth_date_source estimated (bila birthDate terhitung)', async () => {
    const created: any[] = [];
    (prisma as any).child = {
      findMany: vi.fn(async () => []),
      upsert: vi.fn(async (args: any) => { created.push(args); return args; }),
    };

    const svc = new ChildService();
    await svc.upsertChildrenFromBabies({
      customerId: 'cust-1',
      reservationId: 'res-1',
      tenantId: 'default-tenant',
      babies: [{ name: 'Adek', age: '2 tahun' } as any],
    });

    expect(created).toHaveLength(1);
    expect(created[0].create.birth_date_source).toBe('estimated');
    expect(created[0].create.birth_date).toBeInstanceOf(Date);
    expect(created[0].create.last_reservation_id).toBe('res-1');
  });

  it('update parser setelah confirmed -> birth_date tetap (tidak ditimpa), last_reservation_id & raw_age_text berubah', async () => {
    const calls: any[] = [];
    (prisma as any).child = {
      findMany: vi.fn(async () => [{ id: 'ch1', name: 'Adek', name_norm: 'adek', birth_date_source: 'confirmed', birth_date: new Date('2024-01-01T00:00:00Z') }]),
      upsert: vi.fn(async (args: any) => { calls.push(args); return args; }),
    };

    const svc = new ChildService();
    await svc.upsertChildrenFromBabies({
      customerId: 'cust-1',
      reservationId: 'res-baru',
      tenantId: 'default-tenant',
      babies: [{ name: 'Adek', age: '3 tahun' } as any],
    });

    expect(calls).toHaveLength(1);
    // update branch confirmed: raw_age_text, reservation_id & last_reservation_id
    // [ISU-1B] reservation_id ikut pindah ke reservasi terbaru; first_reservation_id tetap abadi.
    expect(calls[0].update).toEqual({
      reservation_id: 'res-baru',
      last_reservation_id: 'res-baru',
      raw_age_text: '3 tahun',
    });
    expect(calls[0].update.birth_date).toBeUndefined();
    expect(calls[0].update.birth_date_source).toBeUndefined();
  });

  it('update parser pada anak belum confirmed -> boleh set estimated', async () => {
    const calls: any[] = [];
    (prisma as any).child = {
      findMany: vi.fn(async () => [{ id: 'ch1', name: 'Adek', name_norm: 'adek', birth_date_source: 'estimated', birth_date: new Date('2024-01-01T00:00:00Z') }]),
      upsert: vi.fn(async (args: any) => { calls.push(args); return args; }),
    };

    const svc = new ChildService();
    await svc.upsertChildrenFromBabies({
      customerId: 'cust-1',
      reservationId: 'res-baru',
      tenantId: 'default-tenant',
      babies: [{ name: 'Adek', age: '2 tahun 3 bulan' } as any],
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].update.birth_date).toBeInstanceOf(Date);
    expect(calls[0].update.birth_date_source).toBe('estimated');
    expect(calls[0].update.last_reservation_id).toBe('res-baru');
  });

  it('source NULL diperlakukan estimasi secara operasional (eligibility ultah tetap jalan karena birth_date ada)', () => {
    // Keputusan owner: estimasi tetap eligible, hanya ditandai. NULL = estimasi lama.
    const state = computeLoyaltyState({
      completedCount: 3,
      offset: 0,
      redemptions: [],
      children: [{ id: 'c1', name: 'Adek', birthDate: new Date('2024-12-15T00:00:00Z') }],
      referenceDate: new Date('2026-12-10T02:00:00Z'), // bulan ultah, treatment ke-4
      config: {
        enabled: true,
        cycleLength: 12,
        birthdayDiscountPct: 30,
        birthdayMinTreatmentCount: 4,
        milestones: [
          { treatmentNumber: 4, discountPct: 10 },
          { treatmentNumber: 8, discountPct: 20 },
          { treatmentNumber: 12, discountPct: 30 },
        ],
        applyOrder: 'max',
        policyVersion: 'v2',
      } as any,
    });

    expect(state.nextDiscount).not.toBeNull();
    expect(state.nextDiscount?.discountPct).toBe(30);
    expect(state.nextDiscount?.redemptionType).toBe('birthday');
  });
});


describe('[Fase 6][S-2] resolveChildBirthDateUpdate konsistensi DB/memory', () => {
  it("'' (string kosong) diperlakukan clear seperti null", () => {
    const existing = { birth_date: new Date('2024-01-01T00:00:00Z'), birth_date_source: 'estimated' };
    expect(resolveChildBirthDateUpdate(existing, '')).toEqual({ birth_date: null, birth_date_source: null });
    expect(resolveChildBirthDateUpdate(existing, '   ')).toEqual({ birth_date: null, birth_date_source: null });
    expect(resolveChildBirthDateUpdate(existing, null)).toEqual({ birth_date: null, birth_date_source: null });
  });

  it('undefined = tidak diubah', () => {
    const existing = { birth_date: new Date('2024-01-01T00:00:00Z'), birth_date_source: 'estimated' };
    expect(resolveChildBirthDateUpdate(existing, undefined)).toEqual({});
  });

  it('tanggal sama (WIB) -> tidak ubah source (estimated dipertahankan)', () => {
    const existing = { birth_date: new Date('2024-01-01T00:00:00Z'), birth_date_source: 'estimated' };
    // same calendar date in WIB terms
    expect(resolveChildBirthDateUpdate(existing, '2024-01-01')).toEqual({});
  });

  it('tanggal berbeda -> set confirmed', () => {
    const existing = { birth_date: new Date('2024-01-01T00:00:00Z'), birth_date_source: 'estimated' };
    const res = resolveChildBirthDateUpdate(existing, '2024-02-02');
    expect(res.birth_date_source).toBe('confirmed');
    expect(res.birth_date).toBeInstanceOf(Date);
  });

  it('string tidak valid -> tidak ubah (jangan rusak data)', () => {
    const existing = { birth_date: new Date('2024-01-01T00:00:00Z'), birth_date_source: 'estimated' };
    expect(resolveChildBirthDateUpdate(existing, 'bukan-tanggal')).toEqual({});
  });
});
