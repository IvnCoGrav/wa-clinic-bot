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
