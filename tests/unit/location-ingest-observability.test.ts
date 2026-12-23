import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  locationIngestService,
  logLocationIngestResult,
  logLocationIngestThrown,
} from '../../src/services/location-ingest.service';
import { customerService } from '../../src/services/customer.service';
import { prisma } from '../../src/db/client';

vi.mock('../../src/services/customer.service', () => ({
  customerService: {
    updateCustomerLocation: vi.fn(),
    markShareLocationSent: vi.fn(),
  },
}));

vi.mock('../../src/services/audit.service', () => ({
  auditService: {
    logAdminAction: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock('../../src/services/delivery.service', () => ({
  getDeliveryTiersFromDb: vi.fn().mockResolvedValue([]),
  deliveryService: {
    calculateDelivery: vi.fn().mockResolvedValue({ distanceKm: 6.86, ongkir: 5000, isOutOfCoverage: false }),
  },
}));

vi.mock('../../src/integrations/google-maps/geocoding', () => ({
  geocodingService: {
    reverseGeocode: vi.fn().mockResolvedValue({
      kelurahan: 'Sambikerep',
      kecamatan: 'Sambikerep',
      kota: 'Surabaya',
      zipcode: '60219',
    }),
  },
}));

/**
 * 6F: observabilitas ingest lokasi. Skip/invalid/catch TIDAK BOLEH senyap:
 * setiap outcome punya event log terstruktur yang bisa diaudit dari logs/.
 */
const TENANT = 'default-tenant';

const customerFixture = () => ({
  id: 'cust-obs-1',
  tenant_id: TENANT,
  phone: '6288000000014',
  lat: -7.35,
  lng: 112.78,
  distance_km: null,
  ongkir: null,
  share_location_sent: true,
});

const parseEvents = (spy: any, event: string): any[] =>
  spy.mock.calls
    .map((c: any[]) => {
      try {
        return JSON.parse(String(c[0]));
      } catch {
        return null;
      }
    })
    .filter((e: any) => e?.event === event);

describe('6F.1: ingest lokasi selalu menghasilkan event log (tidak ada skip senyap)', () => {
  let logSpy: any;
  let warnSpy: any;
  let errSpy: any;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(customerService.updateCustomerLocation).mockResolvedValue({} as any);
    vi.mocked(customerService.markShareLocationSent).mockResolvedValue({} as any);
    (prisma.customer.findFirst as any).mockReset().mockRejectedValue(new Error('Database offline'));
    (prisma.customer.updateMany as any).mockReset().mockRejectedValue(new Error('Database offline'));
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy.mockRestore();
    warnSpy.mockRestore();
    errSpy.mockRestore();
  });

  it('invalid_coords di-skip TAPI tercatat LOCATION_INGEST_INVALID_COORDS (nomor tersamar)', async () => {
    const res = await locationIngestService.ingestGpsPin({
      customer: customerFixture(),
      incomingMessage: { type: 'location', location: { latitude: 0, longitude: 0 } },
      tenantId: TENANT,
    });

    expect(res).toEqual({ status: 'skipped', reason: 'invalid_coords' });
    const events = parseEvents(warnSpy, 'LOCATION_INGEST_INVALID_COORDS');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event: 'LOCATION_INGEST_INVALID_COORDS',
      phoneMasked: '6288****014',
      lat: 0,
      lng: 0,
    });
    expect(typeof events[0].timestamp).toBe('string');
  });

  it('choke point mencatat SEMUA outcome: skipped DAN saved (LOCATION_INGEST_RESULT)', () => {
    logLocationIngestResult({ status: 'skipped', reason: 'not_gps_pin' }, '628123456789', 'webhook');
    logLocationIngestResult({ status: 'saved', reason: 'gps_pin' }, '628123456789', 'webhook');

    const events = parseEvents(logSpy, 'LOCATION_INGEST_RESULT');
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      status: 'skipped',
      reason: 'not_gps_pin',
      status_ctx: 'webhook',
      phoneMasked: '6281****789',
    });
    expect(events[1]).toMatchObject({ status: 'saved', reason: 'gps_pin', status_ctx: 'webhook' });
  });

  it('exception di choke point dicatat LOCATION_INGEST_THROWN via console.error', () => {
    logLocationIngestThrown(new Error('lookup meledak'), '628123456789', 'webhook');

    const events = parseEvents(errSpy, 'LOCATION_INGEST_THROWN');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event: 'LOCATION_INGEST_THROWN',
      error: 'lookup meledak',
      status_ctx: 'webhook',
      phoneMasked: '6281****789',
    });
  });

  it('kegagalan simpan address_candidate dicatat LOCATION_CANDIDATE_SAVE_FAILED', async () => {
    (prisma.customer.findFirst as any).mockReset().mockResolvedValue({ preferences: {} });
    (prisma.customer.updateMany as any).mockReset().mockRejectedValue(new Error('candidate write failed'));

    const res = await locationIngestService.ingestGpsPin({
      customer: customerFixture(),
      incomingMessage: {
        type: 'location',
        location: { latitude: -7.9, longitude: 112.9, address: 'Jl. Jauh No. 1' },
      },
      tenantId: TENANT,
    });

    expect(res.status).toBe('saved');
    const events = parseEvents(errSpy, 'LOCATION_CANDIDATE_SAVE_FAILED');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event: 'LOCATION_CANDIDATE_SAVE_FAILED',
      customerId: 'cust-obs-1',
      error: 'candidate write failed',
    });
  });
});
