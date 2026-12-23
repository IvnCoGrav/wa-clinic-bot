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

import { ToolExecutionPipeline } from '../../src/v3/agent/pipeline/tool-pipeline';
import { locationIngestService } from '../../src/services/location-ingest.service';
import { geocodingService } from '../../src/integrations/google-maps/geocoding';
import { deliveryService } from '../../src/services/delivery.service';
import {
  extractGoogleMapsUrls,
  resolveGoogleMapsUrl,
  extractAddressQueryFromUrlString,
} from '../../src/utils/google-maps-url-resolver';

const URL_MAPS = 'https://maps.app.goo.gl/ABC123';
const LAT = -7.3912345;
const LNG = 112.7112345;

const BASE_LOCATION = {
  kelurahan: 'Sambikerep',
  kecamatan: 'Sambikerep',
  kota: 'Surabaya',
  lat: LAT,
  lng: LNG,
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

function baseInput(overrides: any = {}): any {
  return {
    toolCalls: [
      {
        id: 'call-pin-1',
        function: {
          name: 'calculate_delivery',
          arguments: JSON.stringify({ locationText: URL_MAPS }),
        },
      },
    ],
    assistantMessage: { role: 'assistant', content: null, tool_calls: [] },
    session: { cartItems: [] },
    tenantId: 'default-tenant',
    customerId: 'cust-pin-1',
    phone: '6281',
    conversationId: 'conv-pin-1',
    chatId: '6281@c.us',
    conversationHistory: [],
    cleanIncomingText: `ini shareloc ${URL_MAPS}`,
    grounding: {
      phase: 'GENERAL',
      phaseDirective: '',
      hasScheduleSignal: false,
      hasFallInjury: false,
      hasVaccineSignal: false,
      timeHint: null,
      retrievedChunks: [],
      emptyKnowledgeResult: false,
      bundleCompositionNote: null,
      preGroundingBlock: '',
    },
    seenChunkKeys: new Set<string>(),
    retrievedChunks: [],
    messages: [{ role: 'system', content: 'sys' }],
    ...overrides,
  };
}

describe('ToolExecutionPipeline — persist pin V3 (Fase 6C.3)', () => {
  let persistSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.mocked(extractGoogleMapsUrls).mockReset().mockReturnValue([URL_MAPS]);
    vi.mocked(resolveGoogleMapsUrl).mockReset().mockResolvedValue({
      success: true,
      lat: LAT,
      lng: LNG,
    } as any);
    vi.mocked(extractAddressQueryFromUrlString).mockReset().mockReturnValue(undefined);
    vi.spyOn(geocodingService, 'reverseGeocode').mockResolvedValue(BASE_LOCATION as any);
    vi.spyOn(deliveryService, 'calculateDelivery').mockResolvedValue(DELIVERY as any);
    persistSpy = vi
      .spyOn(locationIngestService, 'persistResolvedPin')
      .mockResolvedValue({ status: 'saved', reason: 'gps_pin' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('turn berisi URL → persistResolvedPin dipanggil SEKALI dengan lat/lng persis + tenant scoping', async () => {
    const out = await ToolExecutionPipeline.execute(baseInput());

    expect(out.executedTools[0].name).toBe('calculate_delivery');
    expect(out.executedTools[0].result.success).toBe(true);
    expect(persistSpy).toHaveBeenCalledTimes(1);
    expect(persistSpy.mock.calls[0][0]).toMatchObject({
      customerId: 'cust-pin-1',
      tenantId: 'default-tenant',
      lat: LAT,
      lng: LNG,
      kind: 'url_coords',
      source: 'chat_v3',
      markShareSent: true,
    });
  });

  it('URL dari pesan lama (tidak ada di cleanIncomingText) → TIDAK dipanggil + log event', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await ToolExecutionPipeline.execute(baseInput({ cleanIncomingText: 'halo kak' }));

    expect(persistSpy).not.toHaveBeenCalled();
    const logged = logSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged).toContain('V3_PIN_PERSIST_SKIPPED_NOT_IN_TURN');
  });

  it('persist melempar → alur tool tetap mengembalikan hasil sukses', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    persistSpy.mockRejectedValueOnce(new Error('boom persist'));

    const out = await ToolExecutionPipeline.execute(baseInput());

    expect(out.executedTools[0].result.success).toBe(true);
    expect(persistSpy).toHaveBeenCalledTimes(1);
    const warned = warnSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(warned).toContain('V3_PIN_PERSIST_FAILED');
  });

  it('tanpa customerId (bukan customer percakapan) → TIDAK dipanggil', async () => {
    await ToolExecutionPipeline.execute(baseInput({ customerId: undefined }));

    expect(persistSpy).not.toHaveBeenCalled();
  });
});
