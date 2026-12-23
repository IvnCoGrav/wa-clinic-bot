import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { loyaltyService } from '../../src/services/loyalty.service';
import { prisma } from '../../src/db/client';
import * as tenantSettingsConfig from '../../src/config/tenant-settings.config';

function setup(opts: {
  reservation?: any;
  completedCount?: number;
  customer?: any;
  activeClaim?: any;
  enabled?: boolean;
  createP2002?: boolean;
} = {}) {
  let reservationRow: any = {
    id: 'res-1',
    tenant_id: 'default-tenant',
    customer_id: 'cust-1',
    status: 'confirmed',
    booking_date: new Date('2026-12-09T02:00:00Z'),
    purchase_value: 200000,
    discount_amount: null,
    loyalty_discount_pct: null,
    loyalty_redemption_type: null,
    pre_loyalty_discount_amount: null,
    counts_for_loyalty: true,
    ...(opts.reservation ?? {}),
  };
  let activeClaim: any = opts.activeClaim ?? null;
  const created: any[] = [];
  const updatedReservations: any[] = [];
  const updatedClaims: any[] = [];

  const customer: any = opts.customer ?? {
    loyalty_offset: 0,
    children: [{ id: 'c1', name: 'Adek', birth_date: new Date('2024-12-15T00:00:00Z') }],
    loyalty_redemptions: activeClaim ? [activeClaim] : [],
  };

  const tx: any = {
    reservation: {
      findFirst: vi.fn(async () => reservationRow),
      count: vi.fn(async () => opts.completedCount ?? 3),
      update: vi.fn(async ({ data }: any) => { reservationRow = { ...reservationRow, ...data }; updatedReservations.push(reservationRow); return reservationRow; }),
    },
    customer: { findFirst: vi.fn(async () => customer) },
    loyaltyRedemption: {
      findFirst: vi.fn(async (args: any) => {
        const w = args?.where ?? {};
        if (w.reservation_id) return activeClaim && activeClaim.status !== 'VOIDED' ? activeClaim : null;
        if (w.active_claim_key) {
          const key = String(w.active_claim_key);
          if (key.startsWith('lapse:')) return null;
          return created.find((c) => c.active_claim_key === key) ?? null;
        }
        return null;
      }),
      findMany: vi.fn(async () => []),
      create: vi.fn(async ({ data }: any) => {
        const key = String(data.active_claim_key ?? '');
        if (opts.createP2002 && !key.startsWith('lapse:')) { const err: any = new Error('Unique constraint failed'); err.code = 'P2002'; throw err; }
        created.push(data);
        if (!key.startsWith('lapse:')) activeClaim = { id: `claim-${created.length}`, ...data };
        return data;
      }),
      update: vi.fn(async ({ where, data }: any) => { updatedClaims.push({ where, data }); if (activeClaim && String(activeClaim.id) === String(where.id)) Object.assign(activeClaim, data); return activeClaim; }),
      updateMany: vi.fn(async () => ({ count: activeClaim ? 1 : 0 })),
    },
  };

  vi.spyOn(tenantSettingsConfig, 'getLoyaltySettings').mockResolvedValue({
    ...tenantSettingsConfig.DEFAULT_LOYALTY_SETTINGS,
    enabled: opts.enabled ?? true,
    guidanceEnabled: false,
  } as any);

  vi.spyOn(prisma.reservation, 'findFirst').mockImplementation(tx.reservation.findFirst);
  vi.spyOn(prisma.reservation, 'count').mockImplementation(tx.reservation.count);
  vi.spyOn(prisma.reservation, 'update').mockImplementation(tx.reservation.update);
  vi.spyOn(prisma.customer, 'findFirst').mockImplementation(tx.customer.findFirst);
  (prisma as any).loyaltyRedemption = tx.loyaltyRedemption;
  vi.spyOn(prisma, '$transaction').mockImplementation(async (cb: any) => cb(tx));

  return { tx, created, updatedReservations, updatedClaims, getReservation: () => reservationRow, getActiveClaim: () => activeClaim, nonLapseCreated: () => created.filter((c) => !String(c.active_claim_key ?? '').startsWith('lapse:')) };
}

describe('[AG] Fase 5 - K1/S1/S4 loyalty remediation', () => {
  beforeEach(() => { vi.restoreAllMocks(); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('K-1: legacy (pct ada, pre_loyalty null, tanpa ledger) tidak membuat klaim dan tidak mengubah nominal', async () => {
    const s = setup({
      reservation: { status: 'completed', booking_date: new Date('2026-11-01T02:00:00Z'), purchase_value: 200000, discount_amount: 20000, loyalty_discount_pct: 10, loyalty_redemption_type: 'milestone', pre_loyalty_discount_amount: null },
      completedCount: 4,
      activeClaim: null,
    });
    const r = await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1', recomputePending: true, trigger: 'update' });
    expect(r.applied).toBe(false);
    expect(r.reason).toBe('legacy_preserved');
    expect(s.nonLapseCreated().length).toBe(0);
    // nominal/metadata legacy tidak berubah
    expect(s.getReservation().discount_amount).toBe(20000);
    expect(s.getReservation().loyalty_discount_pct).toBe(10);
  });

  it('K-1: admin override manual pada legacy -> terapkan manual, tanpa klaim retroaktif', async () => {
    const s = setup({
      reservation: { status: 'confirmed', booking_date: new Date('2026-11-01T02:00:00Z'), purchase_value: 200000, discount_amount: 20000, loyalty_discount_pct: 10, loyalty_redemption_type: 'milestone', pre_loyalty_discount_amount: null },
      completedCount: 4,
      activeClaim: null,
    });
    const r = await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1', manualDiscountAmount: 50000, recomputePending: true, trigger: 'update' });
    expect(r.applied).toBe(false);
    expect(r.reason).toBe('legacy_manual_override');
    expect(s.nonLapseCreated().length).toBe(0);
    expect(s.getReservation().discount_amount).toBe(50000);
    expect(s.getReservation().loyalty_discount_pct).toBeNull();
  });

  it('S-1: active claim key memakai treatmentNumber (satu slot = satu klaim aktif)', async () => {
    const s = setup({ completedCount: 3, reservation: { booking_date: new Date('2026-11-09T02:00:00Z') } });
    const r = await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1', recomputePending: true, trigger: 'booking' });
    expect(r.applied).toBe(true);
    const created = s.nonLapseCreated();
    expect(created.length).toBe(1);
    // treatment ke-4 (completedCount 3 => next 4), key harus berakhiran :4 (slot), bukan :10 (pct)
    expect(String(created[0].active_claim_key)).toMatch(/:4$/);
    expect(String(created[0].active_claim_key)).not.toMatch(/:10$/);
  });

  it('S-4a: PENDING + completed + recomputePending + purchase_value berubah -> nominal direcompute lalu CONFIRMED', async () => {
    const active = { id: 'red-p', reservation_id: 'res-1', cycle_number: 1, treatment_number: 4, discount_pct: 10, discount_amount: 20000, redemption_type: 'milestone', status: 'PENDING' };
    const s = setup({
      completedCount: 3,
      activeClaim: active,
      reservation: { status: 'completed', booking_date: new Date('2026-11-09T02:00:00Z'), purchase_value: 300000, discount_amount: 20000, loyalty_discount_pct: 10, loyalty_redemption_type: 'milestone', pre_loyalty_discount_amount: null },
    });
    const r = await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1', recomputePending: true, trigger: 'update_completed' });
    expect(r.applied).toBe(true);
    expect(r.discountPct).toBe(10);
    expect(r.discountAmount).toBe(30000); // 10% dari 300000
    // claim harus di-confirm
    expect(s.updatedClaims.some((u: any) => u.data?.status === 'CONFIRMED')).toBe(true);
    expect(s.getReservation().discount_amount).toBe(30000);
  });

  it('S-4b: CONFIRMED tetap terkunci walau purchase_value berubah', async () => {
    const active = { id: 'red-c', reservation_id: 'res-1', cycle_number: 1, treatment_number: 4, discount_pct: 10, discount_amount: 20000, redemption_type: 'milestone', status: 'CONFIRMED' };
    const s = setup({
      completedCount: 4,
      activeClaim: active,
      reservation: { status: 'completed', booking_date: new Date('2026-11-09T02:00:00Z'), purchase_value: 999000, discount_amount: 20000, loyalty_discount_pct: 10, loyalty_redemption_type: 'milestone', pre_loyalty_discount_amount: null },
    });
    const r = await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1', recomputePending: true, trigger: 'update' });
    expect(r.applied).toBe(true);
    expect(r.reason).toBe('idempotent');
    expect(r.discountAmount).toBe(20000);
    expect(s.nonLapseCreated().length).toBe(0);
  });
});
