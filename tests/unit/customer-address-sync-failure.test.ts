import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { customerService } from '../../src/services/customer.service';
import { auditService } from '../../src/services/audit.service';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';

vi.mock('../../src/services/audit.service', () => ({
  auditService: {
    logAdminAction: vi.fn().mockResolvedValue({}),
  },
}));

const TENANT = DEFAULT_TENANT_ID;

/**
 * 6F.2: kegagalan sinkron buku alamat setelah update lokasi TIDAK BOLEH senyap
 * dan TIDAK BOLEH menggagalkan updateCustomer (kontrak best-effort).
 */
describe('6F.2: kegagalan sync buku alamat → event + audit, updateCustomer tidak throw', () => {
  let errSpy: any;

  beforeEach(() => {
    vi.clearAllMocks();
    errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    errSpy.mockRestore();
    vi.restoreAllMocks();
  });

  it('updateCustomer tetap resolve walau sync gagal; CUSTOMER_ADDRESS_SYNC_FAILED + audit tercatat', async () => {
    const phone = `62879000${String(Date.now()).slice(-6)}`;
    const created: any = await customerService.getOrCreateCustomer(phone, 'Bunda Sync Fail', TENANT);
    const persistSpy = vi
      .spyOn(customerService as any, 'persistSavedAddresses')
      .mockRejectedValue(new Error('address book write failed'));

    try {
      const res = await customerService.updateCustomer(created.id, { lat: -7.31, lng: 112.81 }, TENANT);

      expect(res).toBeTruthy();
      const line = errSpy.mock.calls
        .map((c: any[]) => String(c[0]))
        .find((l: string) => l.includes('CUSTOMER_ADDRESS_SYNC_FAILED'));
      expect(line).toBeTruthy();
      expect(JSON.parse(line!)).toMatchObject({
        event: 'CUSTOMER_ADDRESS_SYNC_FAILED',
        scope: 'updateCustomer',
        error: 'address book write failed',
      });
      expect(auditService.logAdminAction).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'CUSTOMER_ADDRESS_SYNC_FAILED',
          targetId: created.id,
          payload: expect.objectContaining({ scope: 'updateCustomer', error: 'address book write failed' }),
        })
      );
    } finally {
      persistSpy.mockRestore();
    }
  });
});
