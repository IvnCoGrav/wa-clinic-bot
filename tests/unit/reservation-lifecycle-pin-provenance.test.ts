import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../src/db/client', () => ({
  prisma: {
    reservation: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
  },
}));

vi.mock('../../src/services/customer.service', () => ({
  customerService: {
    updateCustomerName: vi.fn(),
    getCustomerById: vi.fn(),
    upsertSavedAddress: vi.fn(),
    updateCustomerLocation: vi.fn(),
    updateCustomerZipcodeIfEmpty: vi.fn(),
    recalculateCustomerLtv: vi.fn(),
    markShareLocationSent: vi.fn(),
  },
}));

vi.mock('../../src/services/follow-up.service', () => ({
  followUpService: { onReservationCreated: vi.fn() },
}));

vi.mock('../../src/services/google-contacts.service', () => ({
  googleContactsService: { syncCustomer: vi.fn() },
}));

vi.mock('../../src/services/location-resolver.service', async (importOriginal) => {
  const actual = await importOriginal<any>();
  return { ...actual, resolveFirstLocationEvidenceInText: vi.fn() };
});

vi.mock('../../src/services/delivery.service', () => ({
  deliveryService: { calculateDelivery: vi.fn() },
  getDeliveryTiersFromDb: vi.fn(),
}));

vi.mock('../../src/integrations/google-maps/geocoding', async (importOriginal) => {
  const actual = await importOriginal<any>();
  return { ...actual, geocodingService: { ...actual.geocodingService, geocodeText: vi.fn() } };
});

vi.mock('../../src/utils/gazetteer', async (importOriginal) => {
  const actual = await importOriginal<any>();
  return { ...actual, getGazetteerCoordinates: vi.fn(), isCityHomonymKecamatan: vi.fn() };
});

import { prisma } from '../../src/db/client';
import { customerService } from '../../src/services/customer.service';
import { reservationLifecycleService } from '../../src/services/reservation-lifecycle.service';
import { resolveFirstLocationEvidenceInText } from '../../src/services/location-resolver.service';
import { deliveryService } from '../../src/services/delivery.service';
import { geocodingService } from '../../src/integrations/google-maps/geocoding';
import { getGazetteerCoordinates, isCityHomonymKecamatan } from '../../src/utils/gazetteer';
import { followUpService } from '../../src/services/follow-up.service';
import { googleContactsService } from '../../src/services/google-contacts.service';

const CUST = 'cust-lifecycle-pin';
const BASE_PARAMS = {
  customerId: CUST,
  reservationId: 'res-lifecycle-pin',
  tenantId: 'default-tenant',
  chatId: '', // kosong → lewati label lifecycle (fokus test provenance)
  customerName: undefined,
  kecamatan: 'Karangpilang',
  kelurahan: 'Kebraon',
  kota: 'Surabaya',
  address: 'Jl. Kebraon No. 1',
};

describe('ReservationLifecycleService — provenance auto-distance (Fase 6C.4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.reservation.findUnique).mockResolvedValue({
      customer_address_id: null,
      customer_address: null,
      treatment_category: 'BABY',
    } as any);
    vi.mocked(prisma.reservation.update).mockResolvedValue({} as any);
    vi.mocked(customerService.updateCustomerName).mockResolvedValue({} as any);
    vi.mocked(customerService.getCustomerById).mockResolvedValue({
      id: CUST,
      kelurahan: 'Kebraon',
      kecamatan: 'Karangpilang',
      preferences: { address: 'Jl Lama' },
      distance_km: null,
      lat: null,
      lng: null,
    } as any);
    vi.mocked(customerService.upsertSavedAddress).mockResolvedValue({ id: 'card-new' } as any);
    vi.mocked(customerService.updateCustomerLocation).mockResolvedValue({} as any);
    vi.mocked(customerService.updateCustomerZipcodeIfEmpty).mockResolvedValue(true as any);
    vi.mocked(customerService.recalculateCustomerLtv).mockResolvedValue(undefined as any);
    vi.mocked(followUpService.onReservationCreated).mockResolvedValue(undefined as any);
    vi.mocked(googleContactsService.syncCustomer).mockResolvedValue(undefined as any);
    vi.mocked(deliveryService.calculateDelivery).mockResolvedValue({
      distanceKm: 8.4,
      ongkir: 15000,
      isOutOfCoverage: false,
    } as any);
    vi.mocked(geocodingService.geocodeText).mockResolvedValue({ isPrecise: false } as any);
    vi.mocked(getGazetteerCoordinates).mockReturnValue(null as any);
    vi.mocked(isCityHomonymKecamatan).mockReturnValue(false);
    vi.mocked(resolveFirstLocationEvidenceInText).mockResolvedValue(null);
  });

  it('URL Maps di alamat form → updateCustomerLocation menerima isNativePin + gps_pin + pinMeta', async () => {
    const addressWithUrl = 'https://maps.app.goo.gl/ABC123';
    vi.mocked(resolveFirstLocationEvidenceInText).mockResolvedValue({
      success: true,
      lat: -7.3912345,
      lng: 112.7112345,
      source: 'url_coords',
      kelurahan: 'Kebraon',
      kecamatan: 'Karangpilang',
      kota: 'Surabaya',
    } as any);

    await reservationLifecycleService.onReservationCreated({
      ...BASE_PARAMS,
      address: addressWithUrl,
    } as any);

    await vi.waitFor(() => expect(customerService.updateCustomerLocation).toHaveBeenCalled());
    const call = vi.mocked(customerService.updateCustomerLocation).mock.calls.at(-1)!;
    expect(call[1]).toMatchObject({
      isNativePin: true,
      locationSource: 'gps_pin',
      pinMeta: { kind: 'url_coords' },
      lat: -7.3912345,
      lng: 112.7112345,
    });
    expect(resolveFirstLocationEvidenceInText).toHaveBeenCalledWith(
      expect.stringContaining(addressWithUrl),
      'default-tenant'
    );
  });

  it('geo URI → pinMeta geo_coords; pin teks → pinMeta pin_text', async () => {
    vi.mocked(resolveFirstLocationEvidenceInText).mockResolvedValue({
      success: true,
      lat: -7.3912345,
      lng: 112.7112345,
      source: 'geo_coords',
    } as any);
    await reservationLifecycleService.onReservationCreated({ ...BASE_PARAMS } as any);
    await vi.waitFor(() => expect(customerService.updateCustomerLocation).toHaveBeenCalled());
    expect(vi.mocked(customerService.updateCustomerLocation).mock.calls.at(-1)![1]).toMatchObject({
      pinMeta: { kind: 'geo_coords' },
    });

    vi.mocked(customerService.updateCustomerLocation).mockClear();
    vi.mocked(resolveFirstLocationEvidenceInText).mockResolvedValue({
      success: true,
      lat: -7.3912345,
      lng: 112.7112345,
      source: 'pin_coords',
    } as any);
    await reservationLifecycleService.onReservationCreated({ ...BASE_PARAMS } as any);
    await vi.waitFor(() => expect(customerService.updateCustomerLocation).toHaveBeenCalled());
    expect(vi.mocked(customerService.updateCustomerLocation).mock.calls.at(-1)![1]).toMatchObject({
      pinMeta: { kind: 'pin_text' },
    });
  });

  it('teks alamat hasil geocode presisi → estimated_area (bukan gps_pin)', async () => {
    vi.mocked(geocodingService.geocodeText).mockResolvedValue({
      isPrecise: true,
      lat: -7.39,
      lng: 112.71,
      kelurahan: 'Kebraon',
      kecamatan: 'Karangpilang',
      kota: 'Surabaya',
    } as any);

    await reservationLifecycleService.onReservationCreated({ ...BASE_PARAMS } as any);

    await vi.waitFor(() => expect(customerService.updateCustomerLocation).toHaveBeenCalled());
    const data = vi.mocked(customerService.updateCustomerLocation).mock.calls.at(-1)![1] as any;
    expect(data.locationSource).toBe('estimated_area');
    expect(data.isNativePin).toBeUndefined();
    expect(data.isEstimatedCentroid).toBeUndefined();
  });

  it('gazetteer → isEstimatedCentroid true + labelSource centroid + estimated_area', async () => {
    vi.mocked(getGazetteerCoordinates).mockReturnValue({
      lat: -7.4,
      lng: 112.7,
      kecamatan: 'Buduran',
      kota: 'Sidoarjo',
      kelurahan: 'Buduran',
      zipcode: '61252',
    } as any);

    await reservationLifecycleService.onReservationCreated({ ...BASE_PARAMS } as any);

    await vi.waitFor(() => expect(customerService.updateCustomerLocation).toHaveBeenCalled());
    const data = vi.mocked(customerService.updateCustomerLocation).mock.calls.at(-1)![1] as any;
    expect(data).toMatchObject({
      isEstimatedCentroid: true,
      labelSource: 'centroid',
      locationSource: 'estimated_area',
      lat: -7.4,
      lng: 112.7,
    });
    expect(data.isNativePin).toBeUndefined();
  });

  it('jalur ini TIDAK memanggil markShareLocationSent', async () => {
    const markSpy = vi.mocked((customerService as any).markShareLocationSent);
    vi.mocked(resolveFirstLocationEvidenceInText).mockResolvedValue({
      success: true,
      lat: -7.3912345,
      lng: 112.7112345,
      source: 'url_coords',
    } as any);

    await reservationLifecycleService.onReservationCreated({ ...BASE_PARAMS } as any);
    await vi.waitFor(() => expect(customerService.updateCustomerLocation).toHaveBeenCalled());

    expect(markSpy).not.toHaveBeenCalled();
  });
});
