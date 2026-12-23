import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loyaltyService } from '../../src/services/loyalty.service';
import { prisma } from '../../src/db/client';
import * as tenantSettingsConfig from '../../src/config/tenant-settings.config';

function setup(opts: {
  reservation?: any;
  completedCount?: number;
  customer?: any;
  activeClaim?: any;
  anyLedgerRow?: any;
  enabled?: boolean;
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
  const customer: any = opts.customer ?? {
    loyalty_offset: 0,
    children: [{ id: 'c1', name: 'Adek', birth_date: new Date('2024-12-15T00:00:00Z') }],
    loyalty_redemptions: activeClaim ? [activeClaim] : [],
  };
  const tx: any = {
    reservation: {
      findFirst: vi.fn(async () => reservationRow),
      count: vi.fn(async () => opts.completedCount ?? 3),
      update: vi.fn(async ({ data }: any) => { reservationRow = { ...reservationRow, ...data }; return reservationRow; }),
    },
    customer: { findFirst: vi.fn(async () => customer) },
    loyaltyRedemption: {
      findFirst: vi.fn(async (args: any) => {
        const w = args?.where ?? {};
        if (w.reservation_id) {
          const hasStatusFilter = !!w.status;
          if (hasStatusFilter) return activeClaim && activeClaim.status !== 'VOIDED' && activeClaim.status !== 'LAPSED' ? activeClaim : null;
          if (opts.anyLedgerRow !== undefined) return opts.anyLedgerRow;
          return activeClaim ?? null;
        }
        if (w.active_claim_key) {
          const key = String(w.active_claim_key);
          return created.find((c) => c.active_claim_key === key) ?? null;
        }
        return null;
      }),
      findMany: vi.fn(async () => []),
      create: vi.fn(async ({ data }: any) => { created.push(data); activeClaim = { id: `claim-${created.length}`, ...data }; return data; }),
      update: vi.fn(async ({ where, data }: any) => { if (activeClaim && String(activeClaim.id) === String(where.id)) Object.assign(activeClaim, data); return activeClaim; }),
      updateMany: vi.fn(async () => ({ count: 0 })),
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
  return { tx, created, getReservation: () => reservationRow, nonLapseCreated: () => created.filter((c) => !String(c.active_claim_key ?? '').startsWith('lapse:')) };
}

describe('[AG] Fase 7 remediation - legacy baseline & series reschedule+completed', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('A1: legacy (pct ada, tanpa ledger), edit tidak ubah diskon -> legacy_preserved, metadata utuh', async () => {
    const { getReservation } = setup({
      reservation: { discount_amount: 7000, loyalty_discount_pct: 5, loyalty_redemption_type: 'milestone', pre_loyalty_discount_amount: 7000 },
      anyLedgerRow: null,
    });
    const res = await loyaltyService.applyAutoLoyaltyForReservation({
      tenantId: 'default-tenant',
      reservationId: 'res-1',
      // manualDiscountAmount undefined = admin tidak ubah diskon
      trigger: 'update',
    });
    expect(res.reason).toBe('legacy_preserved');
    expect(res.applied).toBe(false);
    expect((res as any).discountAmount).toBe(7000);
    expect((res as any).discountPct).toBe(5);
    expect(getReservation().loyalty_discount_pct).toBe(5);
    expect(getReservation().loyalty_redemption_type).toBe('milestone');
  });

  it('A2: legacy, admin ubah diskon eksplisit 7000->0 (baseline lama) -> legacy_manual_override, metadata dibersihkan', async () => {
    const { getReservation, tx } = setup({
      reservation: { discount_amount: 0, loyalty_discount_pct: 5, loyalty_redemption_type: 'milestone', pre_loyalty_discount_amount: 7000 },
      anyLedgerRow: null,
    });
    // Simulasi urutan route: DB sudah ditulis 0, tapi baseline lama dikirim.
    const res = await loyaltyService.applyAutoLoyaltyForReservation({
      tenantId: 'default-tenant',
      reservationId: 'res-1',
      manualDiscountAmount: 0,
      existingDiscountAmountBeforeUpdate: 7000,
      trigger: 'update',
    });
    expect(res.reason).toBe('legacy_manual_override');
    expect(res.applied).toBe(false);
    // manual 0 diterapkan (nominal 0/null = tanpa diskon), metadata loyalty dibersihkan
    expect(Number(getReservation().discount_amount ?? 0)).toBe(0);
    expect(getReservation().loyalty_discount_pct).toBeNull();
    expect(getReservation().loyalty_redemption_type).toBeNull();
    expect(getReservation().pre_loyalty_discount_amount).toBeNull();
  });

  it('A3: legacy, admin ubah diskon eksplisit 7000->5000 (baseline lama) -> override bersih nominal 5000', async () => {
    const { getReservation } = setup({
      reservation: { discount_amount: 5000, loyalty_discount_pct: 5, loyalty_redemption_type: 'milestone', pre_loyalty_discount_amount: 7000 },
      anyLedgerRow: null,
    });
    const res = await loyaltyService.applyAutoLoyaltyForReservation({
      tenantId: 'default-tenant',
      reservationId: 'res-1',
      manualDiscountAmount: 5000,
      existingDiscountAmountBeforeUpdate: 7000,
      trigger: 'update',
    });
    expect(res.reason).toBe('legacy_manual_override');
    expect((res as any).discountAmount).toBe(5000);
    expect(getReservation().discount_amount).toBe(5000);
    expect(getReservation().loyalty_discount_pct).toBeNull();
    expect(getReservation().loyalty_redemption_type).toBeNull();
  });

  it('A4: legacy, body kirim 0 tapi baseline lama 7000 (pre-write route) -> tetap override, bukan preserved palsu', async () => {
    const { getReservation } = setup({
      // DB sudah dimutasi route menjadi 0 (bug lama)
      reservation: { discount_amount: 0, loyalty_discount_pct: 5, loyalty_redemption_type: 'milestone', pre_loyalty_discount_amount: 7000 },
      anyLedgerRow: null,
    });
    const res = await loyaltyService.applyAutoLoyaltyForReservation({
      tenantId: 'default-tenant',
      reservationId: 'res-1',
      manualDiscountAmount: 0,
      existingDiscountAmountBeforeUpdate: 7000,
      trigger: 'booking',
    });
    expect(res.reason).toBe('legacy_manual_override');
    expect(getReservation().loyalty_discount_pct).toBeNull();
  });

  it('A5: merge same-day default 0 pada legacy -> manualDiscountAmount tidak dikirim (undefined) => legacy_preserved', async () => {
    const { getReservation } = setup({
      reservation: { discount_amount: 7000, loyalty_discount_pct: 5, loyalty_redemption_type: 'milestone', pre_loyalty_discount_amount: 7000 },
      anyLedgerRow: null,
    });
    // Core guard mengubah default-0 menjadi undefined, sehingga applyAuto tidak menganggap override.
    const res = await loyaltyService.applyAutoLoyaltyForReservation({
      tenantId: 'default-tenant',
      reservationId: 'res-1',
      manualDiscountAmount: undefined,
      existingDiscountAmountBeforeUpdate: 7000,
      trigger: 'booking',
    });
    expect(res.reason).toBe('legacy_preserved');
    expect(getReservation().discount_amount).toBe(7000);
    expect(getReservation().loyalty_discount_pct).toBe(5);
  });
});

import { reservationSeriesService } from '../../src/services/reservation-series.service';
import { followUpService } from '../../src/services/follow-up.service';
import { reservationLifecycleService } from '../../src/services/reservation-lifecycle.service';
import { customerService } from '../../src/services/customer.service';

describe('[AG] Fase 7 remediation - series reschedule+completed satu jalur', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('D1: reschedule+completed bersamaan -> reschedule skipLoyalty, completed dipanggil sekali', async () => {
    const updatedRow: any = {
      id: 'res-s1',
      tenant_id: 'default-tenant',
      customer_id: 'cust-1',
      status: 'completed',
      booking_date: new Date('2026-12-20T02:00:00Z'),
      treatment_category: 'babyspa',
    };
    vi.spyOn(prisma.reservation, 'update').mockResolvedValue(updatedRow as any);
    vi.spyOn(customerService, 'recalculateCustomerLtv').mockResolvedValue(undefined as any);
    const resched = vi.spyOn(followUpService, 'onReservationRescheduled').mockResolvedValue(undefined as any);
    const completed = vi.spyOn(reservationLifecycleService, 'onReservationCompleted').mockResolvedValue(undefined as any);

    await reservationSeriesService.updateSession(
      'res-s1',
      { bookingDate: '2026-12-20T02:00:00Z', status: 'completed' },
      'default-tenant',
    );

    expect(resched).toHaveBeenCalledTimes(1);
    expect(resched).toHaveBeenCalledWith('res-s1', updatedRow.booking_date, 'default-tenant', { skipLoyalty: true });
    expect(completed).toHaveBeenCalledTimes(1);
    expect(completed).toHaveBeenCalledWith(expect.objectContaining({
      reservationId: 'res-s1',
      tenantId: 'default-tenant',
      bookingDate: updatedRow.booking_date,
    }));
  });

  it('D2: reschedule tanpa completed -> reschedule boleh apply loyalty (skipLoyalty false/undefined)', async () => {
    const updatedRow: any = {
      id: 'res-s2',
      tenant_id: 'default-tenant',
      customer_id: 'cust-1',
      status: 'confirmed',
      booking_date: new Date('2026-12-21T02:00:00Z'),
      treatment_category: 'babyspa',
    };
    vi.spyOn(prisma.reservation, 'update').mockResolvedValue(updatedRow as any);
    const resched = vi.spyOn(followUpService, 'onReservationRescheduled').mockResolvedValue(undefined as any);
    const completed = vi.spyOn(reservationLifecycleService, 'onReservationCompleted').mockResolvedValue(undefined as any);
    const auto = vi.spyOn(loyaltyService, 'applyAutoLoyaltyForReservation').mockResolvedValue({ applied: false, reason: 'disabled' } as any);

    await reservationSeriesService.updateSession(
      'res-s2',
      { bookingDate: '2026-12-21T02:00:00Z', status: 'confirmed' },
      'default-tenant',
    );

    expect(resched).toHaveBeenCalledTimes(1);
    expect(resched).toHaveBeenCalledWith('res-s2', updatedRow.booking_date, 'default-tenant', { skipLoyalty: false });
    expect(completed).not.toHaveBeenCalled();
    // status confirmed + didReschedule => cabang bawah (applyAuto langsung) dilewati
    expect(auto).not.toHaveBeenCalled();
  });
});
