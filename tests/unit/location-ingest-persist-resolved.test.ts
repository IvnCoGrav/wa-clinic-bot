import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { prisma } from '../../src/db/client';
import { customerService } from '../../src/services/customer.service';
import { locationIngestService } from '../../src/services/location-ingest.service';
import { geocodingService } from '../../src/integrations/google-maps/geocoding';
import { deliveryService } from '../../src/services/delivery.service';

const TENANT = 'default-tenant';
const LAT_FULL = -7.3564516847907635;
const LNG_FULL = 112.78985794633627;

let seq = 0;
async function seedCustomer(overrides: Record<string, any> = {}): Promise<any> {
  const phone = `62879${(seq++).toString().padStart(8, '0')}`;
  const c: any = await customerService.getOrCreateCustomer(phone, 'Bunda Pin', TENANT);
  Object.assign(c, overrides);
  const mem = customerService.getMemoryCustomers();
  mem.set(c.phone, c);
  mem.set(c.id, c);
  return c;
}

const PRECOMPUTED = {
  kelurahan: 'Sambikerep',
  kecamatan: 'Sambikerep',
  kota: 'Surabaya',
  zipcode: '60219',
  distanceKm: 6.86,
  ongkir: 5000,
  isOutOfCoverage: false,
};

describe('persistResolvedPin — seam persist kanonis (Fase 6C.2)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(prisma.customer.findFirst).mockReset().mockRejectedValue(new Error('Database offline'));
    vi.mocked(prisma.customer.updateMany).mockReset().mockRejectedValue(new Error('Database offline'));
  });

  it('menyimpan lat/lng presisi penuh + location_source gps_pin + location_pin_source', async () => {
    const c = await seedCustomer();
    const revSpy = vi.spyOn(geocodingService, 'reverseGeocode');
    const delSpy = vi.spyOn(deliveryService, 'calculateDelivery');

    const res = await locationIngestService.persistResolvedPin({
      customerId: c.id,
      tenantId: TENANT,
      lat: LAT_FULL,
      lng: LNG_FULL,
      kind: 'url_coords',
      rawAddress: 'Jl. Contoh No. 1',
      precomputed: PRECOMPUTED,
      markShareSent: false,
      source: 'chat_v3',
    });

    expect(res.status).toBe('saved');
    // precomputed → TIDAK ada panggilan geocoding/delivery ulang.
    expect(revSpy).not.toHaveBeenCalled();
    expect(delSpy).not.toHaveBeenCalled();

    const fresh: any = await customerService.getCustomerById(c.id, TENANT);
    expect(fresh.lat).toBe(LAT_FULL);
    expect(fresh.lng).toBe(LNG_FULL);
    expect(fresh.location_source).toBe('gps_pin');
    expect(fresh.preferences.location_pin_source).toBe('url_coords');
    expect(fresh.preferences.location_pin_is_live).toBe(false);
    expect(fresh.preferences.location_pin_captured_at).toBeTruthy();
    // DILARANG menulis field milik verifikasi lapangan staf.
    expect(fresh.preferences.location_accuracy_m).toBeUndefined();
  });

  it('idempoten: panggilan kedua dengan pin sama → already_current', async () => {
    const c = await seedCustomer();
    const params: any = {
      customerId: c.id,
      tenantId: TENANT,
      lat: LAT_FULL,
      lng: LNG_FULL,
      kind: 'pin_text',
      rawAddress: 'Jl. Pin No. 5',
      precomputed: PRECOMPUTED,
      markShareSent: false,
      source: 'chat_v3',
    };

    expect((await locationIngestService.persistResolvedPin(params)).status).toBe('saved');
    const second = await locationIngestService.persistResolvedPin(params);
    expect(second.status).toBe('skipped');
    expect(second.reason).toBe('already_current');
  });

  it('markShareSent:false TIDAK memanggil markShareLocationSent; true memanggil', async () => {
    const markSpy = vi
      .spyOn(customerService, 'markShareLocationSent')
      .mockResolvedValue({} as any);

    const c1 = await seedCustomer();
    await locationIngestService.persistResolvedPin({
      customerId: c1.id,
      tenantId: TENANT,
      lat: LAT_FULL,
      lng: LNG_FULL,
      kind: 'pin_text',
      precomputed: PRECOMPUTED,
      markShareSent: false,
    });
    expect(markSpy).not.toHaveBeenCalled();

    const c2 = await seedCustomer();
    await locationIngestService.persistResolvedPin({
      customerId: c2.id,
      tenantId: TENANT,
      lat: LAT_FULL,
      lng: LNG_FULL,
      kind: 'url_coords',
      precomputed: PRECOMPUTED,
      markShareSent: true,
    });
    expect(markSpy).toHaveBeenCalledTimes(1);
    expect(markSpy).toHaveBeenCalledWith(c2.id, TENANT);
  });

  it('pin >150 m → address_candidate terisi & teks alamat profil tidak ditimpa', async () => {
    const c = await seedCustomer({
      lat: -7.3,
      lng: 112.8,
      preferences: { address: 'Jl Lama' },
    });
    vi.mocked(prisma.customer.findFirst).mockResolvedValue(c as any);
    const updateManySpy = vi.mocked(prisma.customer.updateMany).mockResolvedValue({ count: 1 } as any);

    const res = await locationIngestService.persistResolvedPin({
      customerId: c.id,
      tenantId: TENANT,
      lat: -7.35,
      lng: 112.85,
      kind: 'whatsapp_pin',
      rawAddress: 'Jl Baru',
      precomputed: PRECOMPUTED,
      markShareSent: false,
    });

    expect(res.status).toBe('saved');
    const candidateCall = updateManySpy.mock.calls.find(
      (call) => (call[0] as any)?.data?.preferences?.address_candidate
    );
    expect(candidateCall).toBeDefined();
    expect((candidateCall![0] as any).data.preferences.address_candidate).toMatchObject({
      address: 'Jl Baru',
      reason: 'far_pin_conflict',
    });

    const fresh: any = await customerService.getCustomerById(c.id, TENANT);
    expect(fresh.preferences.address).toBe('Jl Lama');
  });

  it('koordinat tidak valid → skipped invalid_coords tanpa menyentuh customer', async () => {
    const res = await locationIngestService.persistResolvedPin({
      customerId: 'cust-any',
      tenantId: TENANT,
      lat: NaN,
      lng: 112.7,
      kind: 'url_coords',
    });
    expect(res).toEqual({ status: 'skipped', reason: 'invalid_coords' });
  });
});
