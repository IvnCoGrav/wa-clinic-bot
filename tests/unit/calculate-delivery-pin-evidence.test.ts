import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../src/utils/google-maps-url-resolver', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/utils/google-maps-url-resolver')>();
  return {
    ...actual,
    extractGoogleMapsUrls: vi.fn(),
    resolveGoogleMapsUrl: vi.fn(),
    extractAddressQueryFromUrlString: vi.fn(),
  };
});

import {
  executeCalculateDelivery,
  applyFeeInformationHiding,
} from '../../src/v3/tools/calculate-delivery.tool';
import { ToolExecutionPipeline } from '../../src/v3/agent/pipeline/tool-pipeline';
import { geocodingService } from '../../src/integrations/google-maps/geocoding';
import { deliveryService } from '../../src/services/delivery.service';
import {
  extractGoogleMapsUrls,
  resolveGoogleMapsUrl,
  extractAddressQueryFromUrlString,
} from '../../src/utils/google-maps-url-resolver';

const URL_MAPS = 'https://maps.app.goo.gl/ABC123';
const BASE_LOCATION = {
  kelurahan: 'Sambikerep',
  kecamatan: 'Sambikerep',
  kota: 'Surabaya',
  lat: -7.39,
  lng: 112.71,
  isPrecise: true,
  zipcode: '60219',
};
const DELIVERY = {
  distanceKm: 6.86,
  ongkir: 5000,
  normalPrice: 10000,
  promoPrice: 5000,
  isOutOfCoverage: false,
  maxCoverageKm: 30,
  freeTierKm: 5,
};

describe('calculate_delivery — bukti pin internal (Fase 6C.1)', () => {
  beforeEach(() => {
    vi.mocked(extractGoogleMapsUrls).mockReset().mockReturnValue([]);
    vi.mocked(resolveGoogleMapsUrl).mockReset();
    vi.mocked(extractAddressQueryFromUrlString).mockReset().mockReturnValue(undefined);
    vi.spyOn(geocodingService, 'geocodeText').mockResolvedValue(BASE_LOCATION as any);
    vi.spyOn(geocodingService, 'reverseGeocode').mockResolvedValue(BASE_LOCATION as any);
    vi.spyOn(deliveryService, 'calculateDelivery').mockResolvedValue(DELIVERY as any);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('URL Maps berkoordinat → __internalPinEvidence url_coords dengan lat/lng persis', async () => {
    vi.mocked(extractGoogleMapsUrls).mockReturnValue([URL_MAPS]);
    vi.mocked(resolveGoogleMapsUrl).mockResolvedValue({
      success: true,
      lat: -7.123456789,
      lng: 112.987654321,
    } as any);

    const res: any = await executeCalculateDelivery({ locationText: `shareloc ${URL_MAPS}` });

    expect(res.success).toBe(true);
    expect(res.__internalPinEvidence).toEqual({
      lat: -7.123456789,
      lng: 112.987654321,
      kind: 'url_coords',
      rawEvidence: URL_MAPS,
    });
  });

  it('pin teks [LOCATION: ...] → __internalPinEvidence pin_text', async () => {
    const res: any = await executeCalculateDelivery({
      locationText: '[LOCATION: Lat -7.3389, Lng 112.7521]',
    });

    expect(res.success).toBe(true);
    expect(res.__internalPinEvidence).toMatchObject({
      lat: -7.3389,
      lng: 112.7521,
      kind: 'pin_text',
    });
    expect(res.__internalPinEvidence.isLive).toBeUndefined();
  });

  it('live location [LIVE_LOCATION: ...] → isLive true', async () => {
    const res: any = await executeCalculateDelivery({
      locationText: '[LIVE_LOCATION: Lat -7.3389, Lng 112.7521]',
    });

    expect(res.success).toBe(true);
    expect(res.__internalPinEvidence).toMatchObject({ kind: 'pin_text', isLive: true });
  });

  it('alamat tersimpan (savedAddress) → TIDAK ada __internalPinEvidence', async () => {
    const res: any = await executeCalculateDelivery({
      locationText: 'rumah',
      savedAddress: {
        id: 'addr-1',
        label: 'Rumah',
        address: 'Jl. Sawotratap',
        kelurahan: 'Sawotratap',
        kecamatan: 'Gedangan',
        kota: 'Kabupaten Sidoarjo',
        lat: -7.39,
        lng: 112.71,
      },
    });

    expect(res.success).toBe(true);
    expect(res.__internalPinEvidence).toBeUndefined();
  });

  it('geocode teks biasa → TIDAK ada __internalPinEvidence', async () => {
    const res: any = await executeCalculateDelivery({ locationText: 'Sawotratap' });

    expect(res.success).toBe(true);
    expect(res.__internalPinEvidence).toBeUndefined();
  });

  it('applyFeeInformationHiding mempertahankan __internalPinEvidence', () => {
    const ev = {
      lat: -7.1,
      lng: 112.7,
      kind: 'pin_text' as const,
      rawEvidence: '-7.1,112.7',
    };
    const out = applyFeeInformationHiding(
      {
        success: true,
        isPrecise: true,
        isOutOfCoverage: false,
        message: 'm',
        ongkirNormal: 10000,
        ongkirPromo: 8000,
        distanceKm: 5,
        __internalPinEvidence: ev,
      },
      false
    );

    expect(out.__internalPinEvidence).toEqual(ev);
    expect(out.ongkirNormal).toBeUndefined();
    expect(out.__internalOngkirNormal).toBe(10000);
  });

  it('buildLlmSafeToolPayload men-strip __internalPinEvidence dari payload LLM', async () => {
    const res: any = await executeCalculateDelivery({
      locationText: '[LOCATION: Lat -7.3389, Lng 112.7521]',
    });
    expect(res.__internalPinEvidence).toBeDefined();

    const safe: any = ToolExecutionPipeline.buildLlmSafeToolPayload('calculate_delivery', res);
    expect(safe.__internalPinEvidence).toBeUndefined();
    expect(safe.success).toBe(true);
  });
});
