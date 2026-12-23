import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { wahaHistorySyncService } from '../../src/services/waha-history-sync.service';
import { wahaClient } from '../../src/integrations/waha/client';
import { customerService } from '../../src/services/customer.service';
import { messageService } from '../../src/services/message.service';
import { locationIngestService } from '../../src/services/location-ingest.service';
import { geocodingService } from '../../src/integrations/google-maps/geocoding';
import { deliveryService } from '../../src/services/delivery.service';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';

const LAT_FULL = -7.3564516847907635;
const LNG_FULL = 112.78985794633627;

// Override singleton WAHA client (metode di prototype, bukan di-spread).
const mockChats = vi.fn();
const mockMessages = vi.fn();
const mockDownloadMedia = vi.fn();
const mockPhoneFromLid = vi.fn();
const mockGetContact = vi.fn();
Object.assign(wahaClient, {
  getChats: mockChats,
  getMessages: mockMessages,
  downloadMedia: mockDownloadMedia,
  getPhoneNumberFromLid: mockPhoneFromLid,
  getContact: mockGetContact,
});

function chat(id: string, name?: string) {
  return { id, name };
}

function mockChatsPaging(allChats: Array<{ id: string; name?: string }>) {
  mockChats.mockImplementation(async (opts?: { limit?: number; offset?: number }) => {
    const limit = opts?.limit ?? 20;
    const offset = opts?.offset ?? 0;
    return allChats.slice(offset, offset + limit);
  });
}

let phoneSeq = 0;
function uniquePhone(): string {
  return `62817${String(Date.now()).slice(-6)}${(phoneSeq++).toString().padStart(2, '0')}`;
}

let msgSeq = 0;
function uniqueMsgId(): string {
  return `hist_${Date.now()}_${msgSeq++}`;
}

function locationMsg(
  id: string,
  opts: {
    fromMe?: boolean;
    timestamp?: number;
    live?: boolean;
    latitude?: number;
    longitude?: number;
    address?: string;
    name?: string;
    accuracy?: number;
    type?: string;
  } = {}
): any {
  const latitude = opts.latitude ?? LAT_FULL;
  const longitude = opts.longitude ?? LNG_FULL;
  const inner = opts.live
    ? {
        liveLocationMessage: {
          degreesLatitude: latitude,
          degreesLongitude: longitude,
          address: opts.address,
          name: opts.name,
          accuracyInMeters: opts.accuracy,
        },
      }
    : {
        locationMessage: {
          degreesLatitude: latitude,
          degreesLongitude: longitude,
          address: opts.address,
          name: opts.name,
        },
      };
  return {
    id,
    fromMe: opts.fromMe ?? false,
    timestamp: opts.timestamp ?? 1800000000,
    body: '',
    type: opts.type ?? (opts.live ? 'live_location' : 'location'),
    _data: { message: inner },
  };
}

async function runOneChat(messages: any[]): Promise<{ phone: string; result: any }> {
  const phone = uniquePhone();
  mockChatsPaging([chat(`${phone}@c.us`, 'Bunda History')]);
  mockMessages.mockResolvedValue(messages);
  const result = await wahaHistorySyncService.syncChats(50, 0, 100, DEFAULT_TENANT_ID);
  return { phone, result };
}

async function seedCustomerWithLocation(prefs: Record<string, any>, coords: { lat: number | null; lng: number | null }) {
  const phone = uniquePhone();
  const c: any = await customerService.getOrCreateCustomer(phone, 'Bunda Punya Pin', DEFAULT_TENANT_ID);
  Object.assign(c, { ...coords, preferences: prefs });
  const mem = customerService.getMemoryCustomers();
  mem.set(c.phone, c);
  mem.set(c.id, c);
  return c;
}

describe('WahaHistorySyncService — ingest lokasi history (Fase 6D/D8)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockChats.mockReset();
    mockMessages.mockReset();
    mockDownloadMedia.mockReset();
    mockPhoneFromLid.mockReset();
    mockGetContact.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('static location history: ingest sekali source history, lat/lng apa adanya, payloadRaw.location tersimpan, tanpa downloadMedia', async () => {
    const ingestSpy = vi
      .spyOn(locationIngestService, 'ingestGpsPin')
      .mockResolvedValue({ status: 'saved', reason: 'gps_pin' });
    const id = uniqueMsgId();

    const { phone, result } = await runOneChat([
      locationMsg(id, { address: 'Jl. Rungkut No. 1', name: 'Rumah Bunda' }),
    ]);

    expect(result.success).toBe(true);
    expect(result.syncedChats).toBe(1);
    expect(ingestSpy).toHaveBeenCalledTimes(1);
    const arg: any = ingestSpy.mock.calls[0][0];
    expect(arg.source).toBe('history');
    expect(arg.tenantId).toBe(DEFAULT_TENANT_ID);
    expect(arg.customer.phone).toBe(phone);
    expect(arg.messageTimestamp).toBeInstanceOf(Date);
    expect(arg.incomingMessage).toMatchObject({
      type: 'location',
      location: {
        latitude: LAT_FULL,
        longitude: LNG_FULL,
        address: 'Jl. Rungkut No. 1',
        name: 'Rumah Bunda',
      },
    });
    // Lokasi BUKAN media: file tidak boleh diunduh.
    expect(mockDownloadMedia).not.toHaveBeenCalled();

    const saved = messageService.getMemoryMessages().find((m: any) => m.wa_message_id === id);
    expect(saved?.payload_raw?.location).toMatchObject({ latitude: LAT_FULL, longitude: LNG_FULL });
  });

  it('live location history: tidak terbuang, isLive:true, accuracy diteruskan, konten [LIVE_LOCATION]', async () => {
    const ingestSpy = vi
      .spyOn(locationIngestService, 'ingestGpsPin')
      .mockResolvedValue({ status: 'saved', reason: 'gps_pin' });
    const id = uniqueMsgId();

    await runOneChat([locationMsg(id, { live: true, accuracy: 15, address: 'Jl Live', name: 'Live Bunda' })]);

    expect(ingestSpy).toHaveBeenCalledTimes(1);
    const arg: any = ingestSpy.mock.calls[0][0];
    expect(arg.incomingMessage.type).toBe('live_location');
    expect(arg.incomingMessage.location).toMatchObject({
      latitude: LAT_FULL,
      longitude: LNG_FULL,
      isLive: true,
      accuracyM: 15,
      address: 'Jl Live',
      name: 'Live Bunda',
    });

    const saved = messageService.getMemoryMessages().find((m: any) => m.wa_message_id === id);
    expect(saved?.content).toBe('[LIVE_LOCATION]');
    expect(saved?.payload_raw?.location?.isLive).toBe(true);
    expect(mockDownloadMedia).not.toHaveBeenCalled();
  });

  it('pesan duplikat tidak di-ingest (dedupe menang sebelum ingest)', async () => {
    vi.spyOn(messageService, 'isDuplicateMessage').mockResolvedValue(true);
    const ingestSpy = vi
      .spyOn(locationIngestService, 'ingestGpsPin')
      .mockResolvedValue({ status: 'saved', reason: 'gps_pin' });

    await runOneChat([locationMsg(uniqueMsgId())]);

    expect(ingestSpy).not.toHaveBeenCalled();
  });

  it('outbound location (fromMe) tidak di-ingest walau payload tersimpan', async () => {
    const ingestSpy = vi
      .spyOn(locationIngestService, 'ingestGpsPin')
      .mockResolvedValue({ status: 'saved', reason: 'gps_pin' });
    const id = uniqueMsgId();

    await runOneChat([locationMsg(id, { fromMe: true })]);

    expect(ingestSpy).not.toHaveBeenCalled();
    const saved = messageService.getMemoryMessages().find((m: any) => m.wa_message_id === id);
    expect(saved?.direction).toBe('OUTBOUND');
  });

  it('history lebih tua dari location_updated_at & sudah ada GPS → tidak ingest, chat tetap synced', async () => {
    const c = await seedCustomerWithLocation(
      { location_updated_at: '2026-12-01T00:00:00.000Z' },
      { lat: -7.36, lng: 112.79 }
    );
    const updateSpy = vi.spyOn(customerService, 'updateCustomerLocation');
    const markSpy = vi.spyOn(customerService, 'markShareLocationSent');

    mockChatsPaging([chat(`${c.phone}@c.us`, 'Bunda Punya Pin')]);
    // 1700000000 = 2023-11-14, lebih tua dari pin tersimpan.
    mockMessages.mockResolvedValue([locationMsg(uniqueMsgId(), { timestamp: 1700000000 })]);

    const result = await wahaHistorySyncService.syncChats(50, 0, 100, DEFAULT_TENANT_ID);

    expect(result.syncedChats).toBe(1);
    expect(result.syncedMessages).toBe(1);
    expect(updateSpy).not.toHaveBeenCalled();
    expect(markSpy).not.toHaveBeenCalled();
    const fresh: any = await customerService.getCustomerById(c.id, DEFAULT_TENANT_ID);
    expect(fresh.lat).toBe(-7.36);
    expect(fresh.lng).toBe(112.79);
  });

  it('belum ada GPS → history tetap di-ingest, dan markShareLocationSent TIDAK dipanggil (D8)', async () => {
    const c = await seedCustomerWithLocation(
      { location_updated_at: '2026-12-01T00:00:00.000Z' },
      { lat: null, lng: null }
    );
    const updateSpy = vi.spyOn(customerService, 'updateCustomerLocation').mockResolvedValue({} as any);
    const markSpy = vi.spyOn(customerService, 'markShareLocationSent').mockResolvedValue({} as any);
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

    mockChatsPaging([chat(`${c.phone}@c.us`, 'Bunda Tanpa Pin')]);
    mockMessages.mockResolvedValue([locationMsg(uniqueMsgId(), { timestamp: 1700000000 })]);

    const result = await wahaHistorySyncService.syncChats(50, 0, 100, DEFAULT_TENANT_ID);

    expect(result.syncedChats).toBe(1);
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(markSpy).not.toHaveBeenCalled();
  });

  it('error ingest tidak menghentikan pencatatan pesan/chat (chatSynced tetap)', async () => {
    vi.spyOn(locationIngestService, 'ingestGpsPin').mockRejectedValue(new Error('boom ingest'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const { result } = await runOneChat([locationMsg(uniqueMsgId())]);

    expect(result.success).toBe(true);
    expect(result.syncedChats).toBe(1);
    expect(result.syncedMessages).toBe(1);
    const logged = warnSpy.mock.calls.some((call) => String(call[0] || '').includes('HISTORY_LOCATION_INGEST_ERROR'));
    expect(logged).toBe(true);
  });
});
