import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { buildApp } from '../../src/app';
import { customerService } from '../../src/services/customer.service';
import { conversationService } from '../../src/services/conversation.service';
import { whatsappProviderService } from '../../src/services/whatsapp-provider.service';
import { pinSyncService } from '../../src/services/pin-sync.service';
import { getLiveChatHub } from '../../src/services/live-chat-hub.service';
import { FastifyInstance } from 'fastify';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';

const ADMIN_KEY = 'test_admin_key_pin_precheck';
const PHONE = '6288235780925';

/**
 * Fase 4 (plan 2026-12-15-pin-reverse-sync): pre-check targeted di
 * PATCH /pin. Bila WhatsApp sudah sesuai target ('already'), write WAHA
 * dilewati; sisanya (differs/unknown/unavailable/disabled/throw)
 * fallback ke blok sync existing. Route-level: pinSyncService +
 * conversationService + whatsappProviderService di-mock (pola
 * livechat-pin-whatsapp-sync.test.ts).
 */
describe('PATCH pin — precheck already & fallback (Fase 4)', () => {
  let app: FastifyInstance;
  let baseConversation: any;
  let lastPinned = true;
  let toggleExists = true;

  beforeAll(async () => {
    process.env.ADMIN_API_KEY = ADMIN_KEY;
    app = buildApp();
    await app.ready();

    const phone = `628811${Date.now().toString().slice(-7)}`;
    const customer = await customerService.getOrCreateCustomer(phone, 'Pin Precheck Tester', DEFAULT_TENANT_ID);
    baseConversation = await conversationService.getOrCreateConversation(customer.id, DEFAULT_TENANT_ID);
  });

  afterAll(async () => {
    await app.close();
  });

  const pinViaApi = (isPinned: boolean, id = baseConversation.id) =>
    app.inject({
      method: 'PATCH',
      url: `/api/admin/live-chat/conversations/${id}/pin`,
      headers: { 'x-api-key': ADMIN_KEY },
      payload: { isPinned },
    });

  beforeEach(() => {
    toggleExists = true;
    // Hub diredam per-test (hindari bocor Redis antar-worker paralel).
    vi.spyOn(getLiveChatHub() as any, 'publish').mockResolvedValue(undefined);

    vi.spyOn(conversationService, 'togglePinConversation').mockImplementation(
      async (_id: string, _tenantId: string, isPinned: boolean) => {
        lastPinned = isPinned;
        if (!toggleExists) return null;
        return {
          ...baseConversation,
          id: baseConversation.id,
          is_pinned: isPinned,
          pinned_at: isPinned ? new Date() : null,
        };
      }
    );
    vi.spyOn(conversationService, 'getPinStatus').mockImplementation(async () =>
      toggleExists
        ? { reachable: true, exists: true, isPinned: lastPinned }
        : { reachable: true, exists: false, isPinned: false }
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sudah unpinned + PATCH false → already_unpinned, sync tidak dipanggil, SSE sekali', async () => {
    const precheckSpy = vi
      .spyOn(pinSyncService, 'precheckPinAction')
      .mockResolvedValue({ status: 'already', waIsPinned: false, source: 'lid' });
    const syncSpy = vi
      .spyOn(whatsappProviderService, 'syncPinToWhatsAppForConversation')
      .mockResolvedValue({ status: 'ok' });
    const publishSpy = getLiveChatHub().publish as any;

    const res = await pinViaApi(false);
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.isPinned).toBe(false);
    expect(body.wahaSync).toBe('already');
    expect(body.wahaAlreadySynced).toBe(true);
    expect(body.status).toBe('already_unpinned');
    expect(body.message).toContain('sudah tidak disematkan di WhatsApp');
    expect(precheckSpy).toHaveBeenCalledWith(DEFAULT_TENANT_ID, baseConversation.id, false);
    expect(syncSpy).not.toHaveBeenCalled();
    expect(publishSpy).toHaveBeenCalledTimes(1);
    expect(conversationService.togglePinConversation).toHaveBeenCalledWith(
      baseConversation.id,
      DEFAULT_TENANT_ID,
      false
    );
  });

  it('sudah pinned + PATCH true → already_pinned + message sudah disematkan', async () => {
    vi.spyOn(pinSyncService, 'precheckPinAction').mockResolvedValue({
      status: 'already',
      waIsPinned: true,
      source: 'pn',
    });
    const syncSpy = vi
      .spyOn(whatsappProviderService, 'syncPinToWhatsAppForConversation')
      .mockResolvedValue({ status: 'ok' });

    const res = await pinViaApi(true);
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.wahaSync).toBe('already');
    expect(body.wahaAlreadySynced).toBe(true);
    expect(body.status).toBe('already_pinned');
    expect(body.message).toContain('sudah disematkan');
    expect(body.isPinned).toBe(true);
    expect(syncSpy).not.toHaveBeenCalled();
  });

  it('beda (differs) → sync dipanggil, wahaSync ok, tanpa field already', async () => {
    vi.spyOn(pinSyncService, 'precheckPinAction').mockResolvedValue({
      status: 'differs',
      waIsPinned: false,
      source: 'lid',
    });
    const syncSpy = vi
      .spyOn(whatsappProviderService, 'syncPinToWhatsAppForConversation')
      .mockResolvedValue({ status: 'ok' });

    const res = await pinViaApi(true);
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.wahaSync).toBe('ok');
    expect(body.wahaAlreadySynced).toBeUndefined();
    expect(body.status).toBeUndefined();
    expect(syncSpy).toHaveBeenCalledWith(DEFAULT_TENANT_ID, baseConversation.id, true);
  });

  it('unknown → fallback sync terpanggil, log fallback tanpa nomor/PII', async () => {
    vi.spyOn(pinSyncService, 'precheckPinAction').mockResolvedValue({ status: 'unknown' });
    const syncSpy = vi
      .spyOn(whatsappProviderService, 'syncPinToWhatsAppForConversation')
      .mockResolvedValue({ status: 'ok' });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await pinViaApi(true);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).wahaSync).toBe('ok');
    expect(syncSpy).toHaveBeenCalled();
    const warnText = warnSpy.mock.calls.map((c: any[]) => c.map(String).join(' ')).join('\n');
    expect(warnText).toContain('fallback aksi normal');
    expect(warnText).not.toContain(PHONE);
  });

  it('unavailable → fallback sync terpanggil', async () => {
    vi.spyOn(pinSyncService, 'precheckPinAction').mockResolvedValue({ status: 'unavailable' });
    const syncSpy = vi
      .spyOn(whatsappProviderService, 'syncPinToWhatsAppForConversation')
      .mockResolvedValue({ status: 'ok' });
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await pinViaApi(false);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).wahaSync).toBe('ok');
    expect(syncSpy).toHaveBeenCalledWith(DEFAULT_TENANT_ID, baseConversation.id, false);
  });

  it('precheck melempar → fallback sync terpanggil (bukan 500)', async () => {
    vi.spyOn(pinSyncService, 'precheckPinAction').mockRejectedValue(new Error('precheck boom'));
    const syncSpy = vi
      .spyOn(whatsappProviderService, 'syncPinToWhatsAppForConversation')
      .mockResolvedValue({ status: 'ok' });
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await pinViaApi(true);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).wahaSync).toBe('ok');
    expect(syncSpy).toHaveBeenCalled();
  });

  it('flag OFF / precheck disabled → wahaSync disabled', async () => {
    vi.spyOn(pinSyncService, 'precheckPinAction').mockResolvedValue({ status: 'disabled' });
    // Seam sync sendiri yang menjamin nol panggilan WAHA saat flag OFF
    // (diuji di whatsapp-pin-sync.test.ts); di sini route meneruskan
    // status disabled apa adanya.
    vi.spyOn(whatsappProviderService, 'syncPinToWhatsAppForConversation').mockResolvedValue({
      status: 'disabled',
    });

    const res = await pinViaApi(true);
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.wahaSync).toBe('disabled');
    expect(body.wahaAlreadySynced).toBeUndefined();
  });

  it('percakapan tidak ada / tenant lain → 404', async () => {
    toggleExists = false;
    vi.spyOn(pinSyncService, 'precheckPinAction').mockResolvedValue({ status: 'not_found' });
    const syncSpy = vi
      .spyOn(whatsappProviderService, 'syncPinToWhatsAppForConversation')
      .mockResolvedValue({ status: 'ok' });

    const res = await pinViaApi(true, 'conv-tidak-ada-precheck');
    expect(res.statusCode).toBe(404);
    expect(JSON.parse(res.body).success).toBe(false);
    expect(syncSpy).not.toHaveBeenCalled();
  });

  it('body invalid → 400 tanpa precheck', async () => {
    const precheckSpy = vi.spyOn(pinSyncService, 'precheckPinAction');

    const res = await app.inject({
      method: 'PATCH',
      url: `/api/admin/live-chat/conversations/${baseConversation.id}/pin`,
      headers: { 'x-api-key': ADMIN_KEY },
      payload: { isPinned: 'true' },
    });
    expect(res.statusCode).toBe(400);
    expect(precheckSpy).not.toHaveBeenCalled();
    expect(conversationService.togglePinConversation).not.toHaveBeenCalled();
  });
});
