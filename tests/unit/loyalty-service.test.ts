import { describe, expect, it, vi, beforeEach } from 'vitest';
import { loyaltyService } from '../../src/services/loyalty.service';
import { prisma } from '../../src/db/client';
import * as tenantSettingsConfig from '../../src/config/tenant-settings.config';

describe('[AG] loyalty.service (offline safety, validasi & void)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('buildTrackingPath: menghasilkan path relatif bersih dengan nomor ter-normalisasi', () => {
    expect(loyaltyService.buildTrackingPath('0812-3456-7890')).toBe('/loyalty/6281234567890');
    expect(loyaltyService.buildTrackingPath('+6281234567890', 'klinik-cabang')).toBe(
      '/loyalty/klinik-cabang/6281234567890'
    );
  });

  it('getPublicLoyaltyByPhone: menolak format nomor invalid tanpa menyentuh DB', async () => {
    const res = await loyaltyService.getPublicLoyaltyByPhone('default-tenant', 'invalid-phone');
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('INVALID_PHONE');
    }
  });

  it('getPublicLoyaltyByPhone: mengembalikan DISABLED jika fitur loyalty nonaktif di tenant', async () => {
    vi.spyOn(tenantSettingsConfig, 'getLoyaltySettings').mockResolvedValue({
      ...tenantSettingsConfig.DEFAULT_LOYALTY_SETTINGS,
      enabled: false,
    });
    const res = await loyaltyService.getPublicLoyaltyByPhone('default-tenant', '081234567890');
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('DISABLED');
    }
  });

  it('getPublicLoyaltyByPhone: saat DB offline mengembalikan DB_UNAVAILABLE (bukan 0 treatment palsu)', async () => {
    vi.spyOn(tenantSettingsConfig, 'getLoyaltySettings').mockResolvedValue({
      ...tenantSettingsConfig.DEFAULT_LOYALTY_SETTINGS,
      enabled: true,
    });
    vi.spyOn(prisma.customer, 'findFirst').mockRejectedValue(new Error('Database offline'));
    const res = await loyaltyService.getPublicLoyaltyByPhone('default-tenant', '081234567890');
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('DB_UNAVAILABLE');
    }
  });

  it('getPublicLoyaltyByPhone: count terpisah dari history — count 63 dipakai state, history tetap maks 50', async () => {
    vi.spyOn(tenantSettingsConfig, 'getLoyaltySettings').mockResolvedValue({
      ...tenantSettingsConfig.DEFAULT_LOYALTY_SETTINGS,
      enabled: true,
      guidanceEnabled: false,
    });
    vi.spyOn(prisma.customer, 'findFirst').mockResolvedValue({
      id: 'cust-1',
      name: 'Bunda Uji',
      phone: '6281234567890',
      loyalty_offset: 0,
      children: [],
      loyalty_redemptions: [],
    } as any);
    const countSpy = vi.spyOn(prisma.reservation, 'count').mockResolvedValue(63 as any);
    const historyRows = Array.from({ length: 50 }, () => ({
      booking_date: new Date('2026-12-01T02:00:00Z'),
      created_at: new Date('2026-12-01T02:00:00Z'),
      treatment_detail: 'Pijat Bayi',
      treatment_category: 'baby',
      mom_stage: null,
      loyalty_discount_pct: null,
      loyalty_redemption_type: null,
      assigned_staff: { name: 'Bidan A' },
    }));
    const findManySpy = vi.spyOn(prisma.reservation, 'findMany').mockResolvedValue(historyRows as any);
    vi.spyOn(prisma.reservation, 'findFirst').mockResolvedValue(null as any);
    vi.spyOn(prisma.tenant, 'findUnique').mockResolvedValue(null as any);

    const res = await loyaltyService.getPublicLoyaltyByPhone('default-tenant', '081234567890');

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(countSpy).toHaveBeenCalledWith({
      where: { tenant_id: 'default-tenant', customer_id: 'cust-1', status: 'completed', counts_for_loyalty: true },
    });
    // [AG] Fase 2: history pun memakai filter counts_for_loyalty yang sama.
    expect((findManySpy.mock.calls[0][0] as any).where).toMatchObject({ status: 'completed', counts_for_loyalty: true });
    expect((findManySpy.mock.calls[0][0] as any).take).toBe(50);
    expect(res.data.state.totalCompletedCount).toBe(63);
    expect(res.data.history).toHaveLength(50);
    expect(res.data.history.length).toBeLessThanOrEqual(50);
  });

  it('getPublicLoyaltyByPhone: tanpa reservasi mendatang -> referenceDateBasis current_month (S-5)', async () => {
    vi.spyOn(tenantSettingsConfig, 'getLoyaltySettings').mockResolvedValue({
      ...tenantSettingsConfig.DEFAULT_LOYALTY_SETTINGS,
      enabled: true,
      guidanceEnabled: false,
    });
    vi.spyOn(prisma.customer, 'findFirst').mockResolvedValue({
      id: 'cust-1',
      name: 'Bunda Uji',
      phone: '6281234567890',
      loyalty_offset: 0,
      children: [],
      loyalty_redemptions: [],
    } as any);
    vi.spyOn(prisma.reservation, 'count').mockResolvedValue(2 as any);
    vi.spyOn(prisma.reservation, 'findMany').mockResolvedValue([] as any);
    // Tidak ada reservasi mendatang
    vi.spyOn(prisma.reservation, 'findFirst').mockResolvedValue(null as any);
    vi.spyOn(prisma.tenant, 'findUnique').mockResolvedValue(null as any);

    const res = await loyaltyService.getPublicLoyaltyByPhone('default-tenant', '081234567890');

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.referenceDateBasis).toBe('current_month');
    expect(res.data.upcomingReservation).toBeNull();
  });

  it('getCustomerLoyaltySummary: opts.referenceDate diteruskan ke kalkulator (null = ultah tidak eligible)', async () => {
    vi.spyOn(tenantSettingsConfig, 'getLoyaltySettings').mockResolvedValue({
      ...tenantSettingsConfig.DEFAULT_LOYALTY_SETTINGS,
      enabled: true,
      guidanceEnabled: false,
    });
    vi.spyOn(prisma.customer, 'findFirst').mockResolvedValue({
      id: 'cust-1',
      phone: '6281234567890',
      name: 'Bunda Uji',
      loyalty_offset: 0,
      loyalty_notes: null,
      children: [{ id: 'c1', name: 'Adek', birth_date: new Date('2025-12-15T00:00:00Z') }],
      loyalty_redemptions: [],
    } as any);
    vi.spyOn(prisma.reservation, 'findMany').mockResolvedValue(
      Array.from({ length: 3 }, (_, i) => ({
        id: `r${i + 1}`,
        booking_date: new Date('2026-12-01T02:00:00Z'),
        created_at: new Date('2026-12-01T02:00:00Z'),
        treatment_detail: 'Pijat Bayi',
        treatment_category: 'baby',
        loyalty_discount_pct: null,
        loyalty_redemption_type: null,
      })) as any
    );

    const bookingDes = await loyaltyService.getCustomerLoyaltySummary('default-tenant', 'cust-1', {
      referenceDate: new Date('2026-12-09T02:00:00Z'),
    });
    expect(bookingDes?.state.birthdayEligible).toBe(true);
    expect(bookingDes?.state.nextDiscount?.discountPct).toBe(30);
    expect(bookingDes?.state.nextDiscount?.redemptionType).toBe('birthday');
    expect(bookingDes?.history).toHaveLength(3);

    const noReference = await loyaltyService.getCustomerLoyaltySummary('default-tenant', 'cust-1', {
      referenceDate: null,
    });
    expect(noReference?.state.birthdayEligible).toBe(false);
    expect(noReference?.state.nextDiscount?.discountPct).toBe(10);
    expect(noReference?.state.nextDiscount?.redemptionType).toBe('milestone');

    // Tanpa opts, perilaku lama (fallback now) tidak error.
    const legacy = await loyaltyService.getCustomerLoyaltySummary('default-tenant', 'cust-1');
    expect(legacy?.state.totalCompletedCount).toBe(3);
  });

  it('[AG] Fase 2: getCustomerLoyaltySummary hanya menghitung completed counts_for_loyalty=true', async () => {
    vi.spyOn(tenantSettingsConfig, 'getLoyaltySettings').mockResolvedValue({
      ...tenantSettingsConfig.DEFAULT_LOYALTY_SETTINGS,
      enabled: true,
      guidanceEnabled: false,
    });
    vi.spyOn(prisma.customer, 'findFirst').mockResolvedValue({
      id: 'cust-1',
      phone: '6281234567890',
      name: 'Bunda Uji',
      loyalty_offset: 0,
      loyalty_notes: null,
      children: [],
      loyalty_redemptions: [],
    } as any);
    const findManySpy = vi.spyOn(prisma.reservation, 'findMany').mockResolvedValue([] as any);

    const res = await loyaltyService.getCustomerLoyaltySummary('default-tenant', 'cust-1');
    expect(res?.state.totalCompletedCount).toBe(0);
    expect((findManySpy.mock.calls[0][0] as any).where).toMatchObject({
      tenant_id: 'default-tenant',
      customer_id: 'cust-1',
      status: 'completed',
      counts_for_loyalty: true,
    });
  });

  it('voidLoyaltyForReservation: memperbarui status VOIDED dan active_claim_key = null tanpa DELETE', async () => {
    const updateManySpy = vi.fn().mockResolvedValue({ count: 1 });
    (prisma as any).loyaltyRedemption = { updateMany: updateManySpy };

    await loyaltyService.voidLoyaltyForReservation('tenant-a', 'res-123', 'reservation_cancelled');

    expect(updateManySpy).toHaveBeenCalledTimes(1);
    const callArg = updateManySpy.mock.calls[0][0];
    expect(callArg.where).toEqual({
      tenant_id: 'tenant-a',
      reservation_id: 'res-123',
      status: { in: ['PENDING', 'CONFIRMED'] },
    });
    expect(callArg.data.status).toBe('VOIDED');
    expect(callArg.data.active_claim_key).toBeNull();
    expect(callArg.data.void_reason).toBe('reservation_cancelled');
  });
});
