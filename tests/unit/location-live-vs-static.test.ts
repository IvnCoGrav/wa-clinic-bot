import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { buildPinIncomingMessage, locationIngestService } from '../../src/services/location-ingest.service';
import { customerService } from '../../src/services/customer.service';
import { geocodingService } from '../../src/integrations/google-maps/geocoding';
import { deliveryService } from '../../src/services/delivery.service';

const TENANT = 'default-tenant';
const HOUSE_LAT = -7.35;
const HOUSE_LNG = 112.78;

let seq = 0;
async function seedCustomer(overrides: Record<string, any> = {}): Promise<any> {
  const phone = `62877${(seq++).toString().padStart(8, '0')}`;
  const c: any = await customerService.getOrCreateCustomer(phone, 'Bunda Live', TENANT);
  Object.assign(c, overrides);
  const mem = customerService.getMemoryCustomers();
  mem.set(c.phone, c);
  mem.set(c.id, c);
  return c;
}

describe('buildPinIncomingMessage (Fase 6D)', () => {
  it('meneruskan isLive & accuracyM serta menandai tipe live_location', () => {
    const msg = buildPinIncomingMessage({
      latitude: '-7.3564516847907635',
      longitude: 112.78985794633627,
      address: '  Jl. Rungkut No. 1 ',
      name: ' Rumah Bunda ',
      isLive: true,
      accuracyM: 12.5,
    });

    expect(msg.type).toBe('live_location');
    expect(msg.location).toEqual({
      latitude: -7.3564516847907635,
      longitude: 112.78985794633627,
      isLive: true,
      accuracyM: 12.5,
      address: 'Jl. Rungkut No. 1',
      name: 'Rumah Bunda',
    });
  });

  it('pin statis tetap type location tanpa field isLive/accuracy (backward compatible)', () => {
    const msg = buildPinIncomingMessage({ latitude: -7.1, longitude: 112.1 });
    expect(msg.type).toBe('location');
    expect(msg.location).toEqual({ latitude: -7.1, longitude: 112.1 });
  });

  it('accuracyM bukan angka finite dibuang (NaN / string / null)', () => {
    expect(buildPinIncomingMessage({ latitude: -7.1, longitude: 112.1, accuracyM: NaN }).location.accuracyM).toBeUndefined();
    expect(buildPinIncomingMessage({ latitude: -7.1, longitude: 112.1, accuracyM: null }).location.accuracyM).toBeUndefined();
    expect(buildPinIncomingMessage({ latitude: -7.1, longitude: 112.1, accuracyM: '10' as any }).location.accuracyM).toBeUndefined();
  });
});

describe('ingestGpsPin — live location vs pin statis (D5-live)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(geocodingService, 'reverseGeocode').mockResolvedValue({
      kelurahan: 'Sambikerep',
      kecamatan: 'Sambikerep',
      kota: 'Surabaya',
      zipcode: '60219',
    } as any);
    vi.spyOn(deliveryService, 'calculateDelivery').mockResolvedValue({
      distanceKm: 6.86,
      ongkir: 5000,
      isOutOfCoverage: false,
    } as any);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('live location: koordinat snapshot terbaru tersimpan + pinMeta live, teks alamat/landmark TIDAK ditimpa', async () => {
    const c = await seedCustomer({
      lat: HOUSE_LAT,
      lng: HOUSE_LNG,
      preferences: { address: 'Jl Lama', landmark: 'Landmark Lama' },
    });

    const res = await locationIngestService.ingestGpsPin({
      customer: c,
      incomingMessage: buildPinIncomingMessage({
        latitude: -7.3502,
        longitude: 112.7803,
        address: 'Jl Baru',
        name: 'Nama Baru',
        isLive: true,
        accuracyM: 8,
      }),
      tenantId: TENANT,
    });

    expect(res.status).toBe('saved');
    expect(res.reason).toBe('gps_pin');

    const fresh: any = await customerService.getCustomerById(c.id, TENANT);
    // Koordinat tetap snapshot terbaru...
    expect(fresh.lat).toBeCloseTo(-7.3502, 10);
    expect(fresh.lng).toBeCloseTo(112.7803, 10);
    expect(fresh.location_source).toBe('gps_pin');
    // ...tetapi teks alamat/landmark lama tidak boleh ditimpa live location.
    expect(fresh.preferences.address).toBe('Jl Lama');
    expect(fresh.preferences.landmark).toBe('Landmark Lama');
    expect(fresh.preferences.location_pin_source).toBe('live_location');
    expect(fresh.preferences.location_pin_is_live).toBe(true);
    expect(fresh.preferences.location_pin_accuracy_m).toBe(8);
  });

  it('pin statis di rumah yang sama TETAP boleh menimpa teks alamat (kontrol, bukan regresi)', async () => {
    const c = await seedCustomer({
      lat: HOUSE_LAT,
      lng: HOUSE_LNG,
      preferences: { address: 'Jl Lama', landmark: 'Landmark Lama' },
    });

    const res = await locationIngestService.ingestGpsPin({
      customer: c,
      incomingMessage: buildPinIncomingMessage({
        latitude: -7.3502,
        longitude: 112.7803,
        address: 'Jl Baru',
        name: 'Nama Baru',
      }),
      tenantId: TENANT,
    });

    expect(res.status).toBe('saved');
    const fresh: any = await customerService.getCustomerById(c.id, TENANT);
    expect(fresh.preferences.address).toBe('Jl Baru');
    expect(fresh.preferences.location_pin_source).toBe('whatsapp_pin');
    expect(fresh.preferences.location_pin_is_live).toBe(false);
  });

  it('live location jauh (>150 m) tetap tidak menimpa teks alamat utama', async () => {
    const c = await seedCustomer({
      lat: HOUSE_LAT,
      lng: HOUSE_LNG,
      preferences: { address: 'Jl Lama' },
    });

    const res = await locationIngestService.ingestGpsPin({
      customer: c,
      incomingMessage: buildPinIncomingMessage({
        latitude: -7.4,
        longitude: 112.85,
        address: 'Jl Jauh',
        isLive: true,
      }),
      tenantId: TENANT,
    });

    expect(res.status).toBe('saved');
    const fresh: any = await customerService.getCustomerById(c.id, TENANT);
    expect(fresh.preferences.address).toBe('Jl Lama');
  });

  it('history guard D8: pesan lebih tua dari location_updated_at & ada GPS → skipped history_older_than_current_pin', async () => {
    const c = await seedCustomer({
      lat: HOUSE_LAT,
      lng: HOUSE_LNG,
      preferences: { location_updated_at: '2026-12-01T00:00:00.000Z' },
    });

    const res = await locationIngestService.ingestGpsPin({
      customer: c,
      incomingMessage: buildPinIncomingMessage({ latitude: -7.36, longitude: 112.79 }),
      tenantId: TENANT,
      source: 'history',
      messageTimestamp: '2023-11-14T00:00:00.000Z',
    });

    expect(res).toEqual({ status: 'skipped', reason: 'history_older_than_current_pin' });
  });

  it('history guard D8: pesan lebih baru dari location_updated_at → tetap diproses', async () => {
    const c = await seedCustomer({
      lat: HOUSE_LAT,
      lng: HOUSE_LNG,
      preferences: { location_updated_at: '2023-01-01T00:00:00.000Z' },
    });

    const res = await locationIngestService.ingestGpsPin({
      customer: c,
      incomingMessage: buildPinIncomingMessage({ latitude: -7.36, longitude: 112.79 }),
      tenantId: TENANT,
      source: 'history',
      messageTimestamp: '2026-12-01T00:00:00.000Z',
    });

    expect(res.status).toBe('saved');
  });

  it('history guard D8 (fail-closed): ada GPS tetapi location_updated_at tidak ada → skipped', async () => {
    const c = await seedCustomer({ lat: HOUSE_LAT, lng: HOUSE_LNG, preferences: {} });

    const res = await locationIngestService.ingestGpsPin({
      customer: c,
      incomingMessage: buildPinIncomingMessage({ latitude: -7.36, longitude: 112.79 }),
      tenantId: TENANT,
      source: 'history',
      messageTimestamp: '2026-12-01T00:00:00.000Z',
    });

    expect(res).toEqual({ status: 'skipped', reason: 'history_timestamp_unknown' });
    const fresh: any = await customerService.getCustomerById(c.id, TENANT);
    expect(fresh.lat).toBe(HOUSE_LAT);
    expect(fresh.lng).toBe(HOUSE_LNG);
  });

  it('history guard D8 (fail-closed): ada GPS tetapi location_updated_at invalid → skipped', async () => {
    const c = await seedCustomer({
      lat: HOUSE_LAT,
      lng: HOUSE_LNG,
      preferences: { location_updated_at: 'bukan-tanggal' },
    });

    const res = await locationIngestService.ingestGpsPin({
      customer: c,
      incomingMessage: buildPinIncomingMessage({ latitude: -7.36, longitude: 112.79 }),
      tenantId: TENANT,
      source: 'history',
      messageTimestamp: '2026-12-01T00:00:00.000Z',
    });

    expect(res).toEqual({ status: 'skipped', reason: 'history_timestamp_unknown' });
  });

  it('history guard D8 (fail-closed): ada GPS tetapi messageTimestamp tidak ada → skipped', async () => {
    const c = await seedCustomer({
      lat: HOUSE_LAT,
      lng: HOUSE_LNG,
      preferences: { location_updated_at: '2026-12-01T00:00:00.000Z' },
    });

    const res = await locationIngestService.ingestGpsPin({
      customer: c,
      incomingMessage: buildPinIncomingMessage({ latitude: -7.36, longitude: 112.79 }),
      tenantId: TENANT,
      source: 'history',
    });

    expect(res).toEqual({ status: 'skipped', reason: 'history_timestamp_unknown' });
  });

  it('history guard D8: belum ada GPS → history tetap di-ingest walau timestamp tidak diketahui', async () => {
    const c = await seedCustomer({ preferences: {} });

    const res = await locationIngestService.ingestGpsPin({
      customer: c,
      incomingMessage: buildPinIncomingMessage({ latitude: -7.36, longitude: 112.79 }),
      tenantId: TENANT,
      source: 'history',
    });

    expect(res.status).toBe('saved');
  });
});
