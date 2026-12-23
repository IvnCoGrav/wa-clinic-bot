import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loyaltyService } from '../../src/services/loyalty.service';
import { prisma } from '../../src/db/client';
import * as tenantSettingsConfig from '../../src/config/tenant-settings.config';

/**
 * [AG] Fase 3: reschedule / booking_date pindah bulan harus reconcile loyalty
 * append-only. Test ini memalsukan DB (setup.ts mock) dan mensimulasikan
 * "setelah reschedule row DB sudah punya booking_date baru" lalu memanggil
 * applyAutoLoyaltyForReservation(recomputePending:true) — jalur yang sama
 * dengan followUpLifecycleService.onReservationRescheduled.
 */

function setup(opts: {
  reservation?: any;
  completedCount?: number;
  customer?: any;
  activeClaim?: any;
  lapseKeys?: string[];
}) {
  let reservationRow: any = {
    id: 'res-1',
    tenant_id: 'default-tenant',
    customer_id: 'cust-1',
    status: 'confirmed',
    booking_date: new Date('2026-12-09T02:00:00Z'), // Des (bulan ultah anak)
    purchase_value: 200000,
    discount_amount: null,
    loyalty_discount_pct: null,
    loyalty_redemption_type: null,
    pre_loyalty_discount_amount: null,
    counts_for_loyalty: true,
    ...(opts.reservation ?? {}),
  };
  let activeClaim: any = opts.activeClaim ?? null;
  const lapseKeys = new Set<string>(opts.lapseKeys ?? []);
  const created: any[] = [];
  const updates: any[] = [];
  const voids: any[] = []; // update/updateMany yang menyentuh status VOIDED
  const claimUpdates: any[] = [];

  const customer: any = opts.customer ?? {
    loyalty_offset: 0,
    children: [{ id: 'c1', name: 'Adek', birth_date: new Date('2024-12-15T00:00:00Z') }],
    loyalty_redemptions: activeClaim ? [activeClaim] : [],
  };

  const tx: any = {
    reservation: {
      findFirst: vi.fn(async () => reservationRow),
      count: vi.fn(async () => opts.completedCount ?? 3),
      update: vi.fn(async ({ data }: any) => { reservationRow = { ...reservationRow, ...data }; updates.push({ ...data }); return reservationRow; }),
    },
    customer: { findFirst: vi.fn(async () => customer) },
    loyaltyRedemption: {
      findFirst: vi.fn(async (args: any) => {
        const w = args?.where ?? {};
        if (w.reservation_id) return activeClaim && activeClaim.status !== 'VOIDED' ? activeClaim : null;
        if (w.active_claim_key) {
          const key = String(w.active_claim_key);
          if (key.startsWith('lapse:')) return lapseKeys.has(key) ? { active_claim_key: key } : null;
          return created.find((c) => c.active_claim_key === key) ?? null;
        }
        return null;
      }),
      findMany: vi.fn(async () => []),
      create: vi.fn(async ({ data }: any) => { created.push({ ...data }); return { id: `red-${created.length}`, ...data }; }),
      update: vi.fn(async ({ where, data }: any) => {
        claimUpdates.push({ where, data });
        if (data?.status === 'VOIDED') voids.push({ where, data });
        if (activeClaim && activeClaim.id === where.id) Object.assign(activeClaim, data);
        return activeClaim;
      }),
      updateMany: vi.fn(async ({ data }: any) => {
        claimUpdates.push({ many: true, data });
        if (data?.status === 'VOIDED') voids.push({ many: true, data });
        if (activeClaim) Object.assign(activeClaim, data);
        return { count: 1 };
      }),
    },
  };

  (prisma as any).$transaction = vi.fn(async (cb: any) => cb(tx));
  (prisma as any).reservation = {
    ...(prisma as any).reservation,
    findFirst: vi.fn(async () => reservationRow),
    count: vi.fn(async () => opts.completedCount ?? 3),
    update: vi.fn(async ({ data }: any) => { reservationRow = { ...reservationRow, ...data }; return reservationRow; }),
  };
  (prisma as any).customer = { ...(prisma as any).customer, findFirst: vi.fn(async () => customer) };
  (prisma as any).loyaltyRedemption = tx.loyaltyRedemption;

  vi.spyOn(tenantSettingsConfig, 'getLoyaltySettings').mockResolvedValue({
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
  } as any);

  return { get reservation() { return reservationRow; }, created, updates, voids, get activeClaim() { return activeClaim; }, tx };
}

describe('Loyalty reschedule reconcile (Fase 3)', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('booking bulan ultah treatment ke-4 => PENDING 30% birthday (referenceDate booking_date, bukan now)', async () => {
    const s = setup({ completedCount: 3, reservation: { booking_date: new Date('2026-12-09T02:00:00Z') } });
    const r = await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1', recomputePending: true, trigger: 'reschedule' });
    expect(r.applied).toBe(true);
    expect(r.discountPct).toBe(30);
    expect(r.redemptionType).toBe('birthday');
    expect(s.created.some((c: any) => c.redemption_type === 'birthday' && c.discount_pct === 30 && c.status === 'PENDING')).toBe(true);
  });

  it('reschedule ke non-ultah: void 30% birthday (auto_reconcile) lalu apply 10% milestone, append-only', async () => {
    const active = { id: 'red-bday', reservation_id: 'res-1', cycle_number: 1, treatment_number: 4, discount_pct: 30, discount_amount: 60000, redemption_type: 'birthday', status: 'PENDING' };
    const s = setup({ completedCount: 3, activeClaim: active, reservation: { booking_date: new Date('2026-11-09T02:00:00Z') } });
    const r = await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1', recomputePending: true, trigger: 'reschedule' });
    expect(r.applied).toBe(true);
    expect(r.discountPct).toBe(10);
    expect(r.redemptionType).toBe('milestone');
    expect(s.voids.some((v: any) => v.data?.status === 'VOIDED' && v.data?.void_reason === 'auto_reconcile')).toBe(true);
    expect(s.created.some((c: any) => c.redemption_type === 'milestone' && c.discount_pct === 10 && c.status === 'PENDING')).toBe(true);
  });

  it('reschedule balik ke bulan ultah => 30% birthday berlaku lagi (klaim baru PENDING, yang lama tetap VOIDED)', async () => {
    const activeMilestone = { id: 'red-ms', reservation_id: 'res-1', cycle_number: 1, treatment_number: 4, discount_pct: 10, discount_amount: 20000, redemption_type: 'milestone', status: 'PENDING' };
    const s = setup({ completedCount: 3, activeClaim: activeMilestone, reservation: { booking_date: new Date('2026-12-20T02:00:00Z') } });
    const r = await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1', recomputePending: true, trigger: 'reschedule' });
    expect(r.applied).toBe(true);
    expect(r.discountPct).toBe(30);
    expect(r.redemptionType).toBe('birthday');
    expect(s.voids.some((v: any) => v.data?.status === 'VOIDED')).toBe(true);
    expect(s.created.some((c: any) => c.redemption_type === 'birthday' && c.discount_pct === 30)).toBe(true);
  });

  it('reschedule dalam bulan sama tidak churn bila pct/type/nominal sama', async () => {
    const active = { id: 'red-bday', reservation_id: 'res-1', cycle_number: 1, treatment_number: 4, discount_pct: 30, discount_amount: 60000, redemption_type: 'birthday', status: 'PENDING' };
    const s = setup({ completedCount: 3, activeClaim: active, reservation: { booking_date: new Date('2026-12-28T02:00:00Z') } });
    const r = await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1', recomputePending: true, trigger: 'reschedule' });
    expect(r.applied).toBe(true);
    // sama persis -> tidak void, tidak buat klaim baru (nominal boleh di-refresh)
    expect(s.created.length).toBe(0);
    expect(s.voids.length).toBe(0);
    expect(s.reservation.loyalty_discount_pct).toBe(30);
    expect(s.reservation.loyalty_redemption_type).toBe('birthday');
  });

  it('reschedule reservasi completed -> klaim tidak berubah (locked)', async () => {
    const active = { id: 'red-done', reservation_id: 'res-1', cycle_number: 1, treatment_number: 4, discount_pct: 30, discount_amount: 60000, redemption_type: 'birthday', status: 'CONFIRMED' };
    const s = setup({ completedCount: 4, activeClaim: active, reservation: { status: 'completed', booking_date: new Date('2026-11-01T02:00:00Z') } });
    const r = await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1', recomputePending: true, trigger: 'reschedule' });
    expect(r.applied).toBe(true);
    expect(r.reason).toBe('idempotent');
    expect(s.created.length).toBe(0);
    expect(s.voids.length).toBe(0);
  });

  it('reschedule dengan promo manual lebih besar -> loyalty void, discount_amount kembali manual base', async () => {
    // Kondisi nyata: diskon total 80000 = manual 60000 + loyalty 10% (20000) yang sudah terpasang.
    const active = { id: 'red-bday', reservation_id: 'res-1', cycle_number: 1, treatment_number: 4, discount_pct: 10, discount_amount: 20000, redemption_type: 'milestone', status: 'PENDING' };
    const s = setup({
      completedCount: 3,
      activeClaim: active,
      reservation: {
        booking_date: new Date('2026-11-09T02:00:00Z'),
        purchase_value: 200000,
        discount_amount: 80000,
        pre_loyalty_discount_amount: 60000, // basis manual asli
        loyalty_discount_pct: 10,
        loyalty_redemption_type: 'milestone',
      },
    });
    const r = await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1', recomputePending: true, trigger: 'reschedule' });
    expect(r.applied).toBe(false);
    expect(r.reason).toBe('manual_discount_wins');
    expect(s.voids.some((v: any) => v.data?.status === 'VOIDED')).toBe(true);
    const lastUpdate = s.updates[s.updates.length - 1];
    expect(lastUpdate.discount_amount).toBe(60000);
    expect(lastUpdate.loyalty_discount_pct).toBeNull();
  });

  it('booking tanpa tanggal -> tidak ada ultah; setelah tanggal di-set bulan ultah -> reconcile menerapkan 30%', async () => {
    const s1 = setup({ completedCount: 3, reservation: { booking_date: null } });
    const r1 = await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1', recomputePending: true, trigger: 'booking' });
    expect(r1.applied).toBe(true);
    expect(r1.discountPct).toBe(10);
    expect(r1.redemptionType).toBe('milestone');

    vi.restoreAllMocks();
    const activeMilestone = { id: 'red-ms', reservation_id: 'res-1', cycle_number: 1, treatment_number: 4, discount_pct: 10, discount_amount: 20000, redemption_type: 'milestone', status: 'PENDING' };
    setup({ completedCount: 3, activeClaim: activeMilestone, reservation: { booking_date: new Date('2026-12-05T02:00:00Z') } });
    const r2 = await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1', recomputePending: true, trigger: 'reschedule' });
    expect(r2.applied).toBe(true);
    expect(r2.discountPct).toBe(30);
    expect(r2.redemptionType).toBe('birthday');
  });

  it('now Jan vs booking Des tetap 30% Des (acuan booking_date, bukan now)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-15T03:00:00Z')); // "sekarang" Januari
    try {
      setup({ completedCount: 3, reservation: { booking_date: new Date('2026-12-09T02:00:00Z') } });
      const r = await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1', recomputePending: true, trigger: 'booking' });
      expect(r.applied).toBe(true);
      expect(r.discountPct).toBe(30);
      expect(r.redemptionType).toBe('birthday');
    } finally {
      vi.useRealTimers();
    }
  });
  it('tukar-tempat: setelah birthday di ke-4 lalu reschedule keluar ultah, roadmap ke-12 tetap 10% milestone', async () => {
    // Kondisi: treatment ke-4 sudah pernah dapat birthday (CONFIRMED) di cycle 1.
    // Reservasi ke-12 (completedCount=11) di bulan non-ultah -> milestone 10% pindah ke ke-12.
    // Config 3 milestone (pola nyata owner): 10%@4, 20%@8, 30%@12.
    const bdayAt4 = { id: 'red-bday4', reservation_id: 'res-old', cycle_number: 1, treatment_number: 4, discount_pct: 30, discount_amount: 60000, redemption_type: 'birthday', status: 'CONFIRMED' };
    const s = setup({
      completedCount: 11,
      activeClaim: null,
      customer: { loyalty_offset: 0, children: [{ id: 'c1', name: 'Adek', birth_date: new Date('2024-12-15T00:00:00Z') }], loyalty_redemptions: [bdayAt4] },
      reservation: { id: 'res-12', booking_date: new Date('2026-11-09T02:00:00Z'), purchase_value: 200000, status: 'confirmed' },
    });
    // override config default setup (1 milestone) -> 3 milestone agar pola tukar-tempat nyata teruji
    vi.spyOn(tenantSettingsConfig, 'getLoyaltySettings').mockResolvedValue({
      enabled: true, cycleLength: 12, birthdayDiscountPct: 30, birthdayMinTreatmentCount: 4,
      milestones: [
        { treatmentNumber: 4, discountPct: 10 },
        { treatmentNumber: 8, discountPct: 20 },
        { treatmentNumber: 12, discountPct: 30 },
      ],
      applyOrder: 'max', policyVersion: 'v2',
    } as any);
    const r = await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-12', recomputePending: true, trigger: 'reschedule' });
    expect(r.applied).toBe(true);
    expect(r.discountPct).toBe(10);
    expect(r.redemptionType).toBe('milestone');
    expect(s.created.some((c: any) => c.redemption_type === 'milestone' && c.treatment_number === 12 && c.discount_pct === 10)).toBe(true);
  });
});
