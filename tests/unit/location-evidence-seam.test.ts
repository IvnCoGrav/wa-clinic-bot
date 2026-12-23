import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';

// Mock HANYA resolveGoogleMapsUrl (satu-satunya bagian yang menyentuh jaringan).
// Fungsi murni lain (extractGoogleMapsUrls, extractCoordinatesFromUrlString,
// parseLatLngPair, ...) tetap asli agar seam diuji apa adanya.
vi.mock('../../src/utils/google-maps-url-resolver', async () => {
  const actual = await vi.importActual<any>('../../src/utils/google-maps-url-resolver');
  return { ...actual, resolveGoogleMapsUrl: vi.fn() };
});

import {
  extractLocationEvidence,
  hasLocationEvidence,
  evidenceMatchesIncoming,
} from '../../src/domain/location-evidence';
import { resolveEffectiveLocationSource } from '../../src/domain/location-source';
import {
  resolveLocationFromEvidence,
  resolveFirstMapsUrlInText,
} from '../../src/services/location-resolver.service';
import { resolveGoogleMapsUrl } from '../../src/utils/google-maps-url-resolver';
import { geocodingService } from '../../src/integrations/google-maps/geocoding';
import { deliveryService } from '../../src/services/delivery.service';

// Hanya mock yang dibuat file ini yang dipulihkan. JANGAN `vi.restoreAllMocks()`:
// itu juga me-reset mock prisma global dari tests/setup.ts.
const activeSpies: any[] = [];
function trackSpy<T>(spy: T): T {
  activeSpies.push(spy);
  return spy;
}
function spy<T extends object, K extends keyof T>(obj: T, key: K): any {
  return trackSpy(vi.spyOn(obj as any, key as any));
}
afterEach(() => {
  while (activeSpies.length > 0) {
    const s = activeSpies.pop();
    try {
      s?.mockRestore?.();
    } catch {
      // noop
    }
  }
});

describe('extractLocationEvidence', () => {
  it('URL shortlink maps.app.goo.gl → maps_url', () => {
    const url = extractLocationEvidence('ini lokasi saya https://maps.app.goo.gl/AbCdEf123 ya').find(
      (e) => e.kind === 'maps_url'
    );
    expect(url?.raw).toBe('https://maps.app.goo.gl/AbCdEf123');
    expect(url?.source).toBe('url_coords');
  });

  it('URL Google Maps dengan @lat,lng → lat/lng terisi', () => {
    const url = extractLocationEvidence(
      'https://www.google.com/maps/place/Asian+Conveksi/@-7.33,112.68,17z'
    ).find((e) => e.kind === 'maps_url');
    expect(url?.lat).toBe(-7.33);
    expect(url?.lng).toBe(112.68);
  });

  it('geo: URI pathname valid → geo_uri dengan source geo_coords', () => {
    const geo = extractLocationEvidence('tolong antar ke geo:-7.3389,112.7521 ya').find(
      (e) => e.kind === 'geo_uri'
    );
    expect(geo).toMatchObject({
      kind: 'geo_uri',
      lat: -7.3389,
      lng: 112.7521,
      source: 'geo_coords',
    });
  });

  it('geo: URI dengan ?q= memprioritaskan q', () => {
    const geo = extractLocationEvidence('geo:-7.1,112.7?q=-7.3389,112.7521').find(
      (e) => e.kind === 'geo_uri'
    );
    expect(geo?.lat).toBe(-7.3389);
    expect(geo?.lng).toBe(112.7521);
  });

  it('geo:abc tidak valid → tidak ada evidence', () => {
    expect(extractLocationEvidence('geo:abc')).toEqual([]);
  });

  it('kalimat alamat tanpa bukti → tidak ada evidence', () => {
    expect(extractLocationEvidence('rumah saya di Jl. Melati No 5, Wonokromo')).toEqual([]);
  });

  it('[LOCATION: Lat .., Lng ..] → pin_coords', () => {
    const pin = extractLocationEvidence('[LOCATION: Lat -7.3389, Lng 112.7521]').find(
      (e) => e.kind === 'pin_coords'
    );
    expect(pin).toMatchObject({ lat: -7.3389, lng: 112.7521, source: 'pin_text' });
  });

  it('[Shared Location: ..] & koordinat telanjang → pin_coords', () => {
    expect(
      extractLocationEvidence('[Shared Location: -7.1, 112.7]').find((e) => e.kind === 'pin_coords')
    ).toMatchObject({ lat: -7.1, lng: 112.7 });
    expect(extractLocationEvidence('titiknya -7.33, 112.68').find((e) => e.kind === 'pin_coords')).toMatchObject({
      lat: -7.33,
      lng: 112.68,
    });
  });

  it('pasangan harga bukan pin', () => {
    expect(extractLocationEvidence('harga 75.000, 100.000')).toEqual([]);
  });

  it('plus code telanjang tidak di-parse (keputusan plan)', () => {
    expect(extractLocationEvidence('patokannya JP96+9WG dekat masjid')).toEqual([]);
  });

  it('deduplikasi by kind+raw', () => {
    const ev = extractLocationEvidence('https://maps.app.goo.gl/x https://maps.app.goo.gl/x');
    expect(ev.filter((e) => e.kind === 'maps_url')).toHaveLength(1);
  });
});

describe('hasLocationEvidence', () => {
  const oldMapsRegex = /maps\.app\.goo\.gl|goo\.gl\/maps|google\.com\/maps/i;

  it.each([
    'https://maps.app.goo.gl/abc',
    'https://goo.gl/maps/abc',
    'https://www.google.com/maps/place/x',
    'https://maps.google.com/maps?q=-7.3,112.7',
  ])('paritas regex lama: %s', (text) => {
    expect(oldMapsRegex.test(text)).toBe(true);
    expect(hasLocationEvidence(text)).toBe(true);
  });

  it('superset: domain Google negara (co.id) dikenali seam walau regex lama tidak', () => {
    const text = 'https://maps.google.co.id/maps?q=-7.3,112.7';
    expect(oldMapsRegex.test(text)).toBe(false);
    expect(hasLocationEvidence(text)).toBe(true);
  });

  it('kasus baru: share.google', () => {
    expect(hasLocationEvidence('https://share.google/abc')).toBe(true);
  });

  it('kasus baru: geo: URI', () => {
    expect(hasLocationEvidence('shareloc geo:-7.3,112.7')).toBe(true);
  });

  it('teks biasa tanpa bukti → false', () => {
    expect(hasLocationEvidence('halo bidan, mau tanya jadwal')).toBe(false);
  });

  it('URL tanpa skema bukan bukti (tidak pernah bisa di-resolve)', () => {
    expect(hasLocationEvidence('lihat google.com/maps ya')).toBe(false);
  });
});

describe('evidenceMatchesIncoming', () => {
  const url = 'https://maps.app.goo.gl/turnLama';

  it('URL dari turn lama tidak lolos', () => {
    expect(evidenceMatchesIncoming({ kind: 'maps_url', raw: url, url }, 'pesan turn ini tanpa link')).toBe(
      false
    );
  });

  it('URL dari pesan turn ini lolos', () => {
    expect(evidenceMatchesIncoming({ kind: 'maps_url', raw: url, url }, `shareloc ${url}`)).toBe(true);
  });

  it('geo URI dari pesan turn ini lolos', () => {
    expect(
      evidenceMatchesIncoming({ kind: 'geo_uri', raw: 'geo:-7.3,112.7' }, 'ini geo:-7.3,112.7')
    ).toBe(true);
  });

  it('pin dari pesan ini lolos', () => {
    expect(
      evidenceMatchesIncoming({ kind: 'pin_coords', lat: -7.3389, lng: 112.7521 }, '[LOCATION: Lat -7.3389, Lng 112.7521]')
    ).toBe(true);
  });

  it('pin karangan LLM (angka tidak ada di pesan) tidak lolos', () => {
    expect(
      evidenceMatchesIncoming({ kind: 'pin_coords', lat: -7.4, lng: 112.8 }, '[LOCATION: Lat -7.3389, Lng 112.7521]')
    ).toBe(false);
  });
});

describe('resolveLocationFromEvidence (geocoding/delivery di-mock)', () => {
  beforeEach(() => {
    vi.mocked(resolveGoogleMapsUrl).mockReset();
    spy(geocodingService, 'reverseGeocode').mockResolvedValue({
      kelurahan: 'Gedangan',
      kecamatan: 'Gedangan',
      kota: 'Kabupaten Sidoarjo',
      zipcode: '61254',
      formattedAddress: 'Gedangan, Sidoarjo',
      isPrecise: true,
    } as any);
    spy(geocodingService, 'geocodeText').mockResolvedValue({
      isPrecise: true,
      lat: -7.39,
      lng: 112.71,
      kelurahan: 'Gedangan',
      kecamatan: 'Gedangan',
      kota: 'Kabupaten Sidoarjo',
      zipcode: '61254',
      formattedAddress: 'Gedangan',
    } as any);
    spy(deliveryService, 'calculateDelivery').mockResolvedValue({
      distanceKm: 8.45,
      ongkir: 15000,
      normalPrice: 25000,
      isOutOfCoverage: false,
    } as any);
  });

  it('geo → source geo_coords tanpa memanggil resolver jaringan', async () => {
    const ev = extractLocationEvidence('geo:-7.3389,112.7521').find((e) => e.kind === 'geo_uri')!;
    const res = await resolveLocationFromEvidence(ev, 'default-tenant');
    expect(res.success).toBe(true);
    expect(res.source).toBe('geo_coords');
    expect(res.lat).toBe(-7.3389);
    expect(res.lng).toBe(112.7521);
    expect(res.ongkir).toBe(15000);
    expect(resolveGoogleMapsUrl).not.toHaveBeenCalled();
  });

  it('pin → source pin_coords', async () => {
    const ev = extractLocationEvidence('[LOCATION: Lat -7.3389, Lng 112.7521]').find(
      (e) => e.kind === 'pin_coords'
    )!;
    const res = await resolveLocationFromEvidence(ev, 'default-tenant');
    expect(res.success).toBe(true);
    expect(res.source).toBe('pin_coords');
  });

  it('url dengan koordinat → source url_coords', async () => {
    vi.mocked(resolveGoogleMapsUrl).mockResolvedValue({
      success: true,
      lat: -7.33,
      lng: 112.68,
      rawUrl: 'u',
      resolvedUrl: 'u',
    });
    const ev = extractLocationEvidence('https://www.google.com/maps/place/x/@-7.33,112.68,17z').find(
      (e) => e.kind === 'maps_url'
    )!;
    const res = await resolveLocationFromEvidence(ev, 'default-tenant');
    expect(res.success).toBe(true);
    expect(res.source).toBe('url_coords');
    expect(res.lat).toBe(-7.33);
  });

  it('url tanpa koordinat tetapi addressQuery → url_text_geocoded', async () => {
    vi.mocked(resolveGoogleMapsUrl).mockResolvedValue({
      success: false,
      addressQuery: 'Waterplace Residence',
    });
    const ev = extractLocationEvidence('https://www.google.com/maps/search/Waterplace+Residence').find(
      (e) => e.kind === 'maps_url'
    )!;
    const res = await resolveLocationFromEvidence(ev, 'default-tenant');
    expect(res.success).toBe(true);
    expect(res.source).toBe('url_text_geocoded');
    expect(res.addressQueryUsed).toBe('Waterplace Residence');
  });

  it('wrapper resolveFirstMapsUrlInText hanya memproses maps URL (backward-compatible)', async () => {
    vi.mocked(resolveGoogleMapsUrl).mockResolvedValue({ success: true, lat: -7.33, lng: 112.68 });
    const res = await resolveFirstMapsUrlInText(
      'pin -7.33, 112.68 dan https://maps.app.goo.gl/x',
      'default-tenant'
    );
    expect(res?.source).toBe('url_coords');
    expect(res?.lat).toBe(-7.33);
  });
});

describe('location-source normalisasi sumber', () => {
  it('geo_coords & pin_coords dikelompokkan ke gps_pin', () => {
    expect(resolveEffectiveLocationSource('geo_coords')).toBe('gps_pin');
    expect(resolveEffectiveLocationSource('pin_coords')).toBe('gps_pin');
    expect(resolveEffectiveLocationSource('url_coords')).toBe('gps_pin');
  });
});

describe('customer-location-refresh paritas teks lama', () => {
  const baseCustomer = {
    id: 'cust-parity-1',
    tenant_id: 'default-tenant',
    phone: '6281234567890',
    name: 'Bunda Parity',
    kelurahan: 'Gedangan',
    kecamatan: 'Gedangan',
    kota: 'Kabupaten Sidoarjo',
    lat: -7.3,
    lng: 112.7,
    distance_km: 5,
    ongkir: 5000,
    is_out_of_coverage: false,
    share_location_sent: true,
    preferences: {},
  };

  beforeEach(() => {
    spy(geocodingService, 'reverseGeocode').mockResolvedValue({
      kelurahan: 'Gedangan',
      kecamatan: 'Gedangan',
      kota: 'Kabupaten Sidoarjo',
      zipcode: '61254',
      isPrecise: true,
    } as any);
    spy(deliveryService, 'calculateDelivery').mockResolvedValue({
      distanceKm: 8.45,
      ongkir: 15000,
      normalPrice: 25000,
      isOutOfCoverage: false,
    } as any);
  });

  async function refreshWithText(content: string) {
    const { prisma } = await import('../../src/db/client');
    const { resetCustomerRepository, getCustomerRepository } = await import(
      '../../src/repositories/customer.repository'
    );
    resetCustomerRepository();
    spy(getCustomerRepository(), 'update').mockImplementation(
      async (_id: string, patch: any) => ({ ...baseCustomer, ...patch }) as any
    );
    vi.mocked((prisma as any).customer.findUnique).mockResolvedValue(baseCustomer as any);
    vi.mocked((prisma as any).conversation.findMany).mockResolvedValue([{ id: 'conv1' }] as any);
    vi.mocked((prisma as any).message.findMany).mockResolvedValue([
      {
        id: 'm1',
        conversation_id: 'conv1',
        tenant_id: 'default-tenant',
        direction: 'INBOUND',
        content,
        sender_type: 'CUSTOMER',
        sender_name: 'Bunda',
        payload_raw: {},
        created_at: new Date(),
      },
    ] as any);
    const { customerService } = await import('../../src/services/customer.service');
    return customerService.refreshCustomerLocationAndOngkir('cust-parity-1', 'default-tenant');
  }

  it('[LOCATION SHARE: Lat -7.1, Lng 112.7] tetap terdeteksi', async () => {
    const res = await refreshWithText('[LOCATION SHARE: Lat -7.1, Lng 112.7]');
    expect(res.success).toBe(true);
    expect(res.data?.lat).toBeCloseTo(-7.1);
    expect(res.data?.lng).toBeCloseTo(112.7);
  });

  it('[Shared Location: -7.1, 112.7] tetap terdeteksi', async () => {
    const res = await refreshWithText('[Shared Location: -7.1, 112.7]');
    expect(res.success).toBe(true);
    expect(res.data?.lat).toBeCloseTo(-7.1);
  });
});

describe('webhook route: bukti lokasi memicu enrich', () => {
  let app: any;

  beforeAll(async () => {
    process.env.HUMANIZER_ENABLED = 'false';
    process.env.LLM_API_KEY = 'mock_llm_key';
    process.env.WAHA_API_KEY = 'my_waha_api_key_secret';
    process.env.ENABLE_WAHA_HOLD_LABEL = 'false';
    const { seedAiScopeAll } = await import('../helpers/seed-ai-scope');
    await seedAiScopeAll();
    const { buildApp } = await import('../../src/app');
    app = buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    const { queueService } = await import('../../src/services/queue.service');
    await queueService.close();
    delete process.env.ENABLE_WAHA_HOLD_LABEL;
  });

  it('pesan berisi geo: URI saat human handling memicu enrichSync', async () => {
    const { customerService } = await import('../../src/services/customer.service');
    const { conversationService } = await import('../../src/services/conversation.service');
    const { humanBackgroundEnrichmentService } = await import(
      '../../src/services/human-background-enrichment.service'
    );
    const enrichSpy = spy(humanBackgroundEnrichmentService, 'enrichSync').mockResolvedValue({
      enriched: false,
      reason: 'test',
    } as any);

    const phone = `62877${Date.now().toString().slice(-7)}`;
    const customer = await customerService.getOrCreateCustomer(phone, 'Bunda Geo', 'default-tenant');
    const conv = await conversationService.getOrCreateConversation(customer.id, 'default-tenant');
    await conversationService.updateConversationState(
      conv.id,
      { isHumanHandling: true, humanHandlingSince: new Date() },
      'default-tenant'
    );

    const res = await app.inject({
      method: 'POST',
      url: '/webhook',
      payload: {
        event: 'message',
        session: 'default',
        payload: {
          id: `geo_${Date.now()}`,
          from: `${phone}@c.us`,
          fromMe: false,
          timestamp: Math.floor(Date.now() / 1000),
          body: 'ini lokasi saya geo:-7.3,112.7',
        },
      },
    });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ status: 'HUMAN_HANDLING_ACTIVE_SILENT' });
    expect(enrichSpy).toHaveBeenCalled();
  });
});
