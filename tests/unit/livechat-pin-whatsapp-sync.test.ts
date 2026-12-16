import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { buildApp } from '../../src/app';
import { customerService } from '../../src/services/customer.service';
import { conversationService } from '../../src/services/conversation.service';
import { whatsappProviderService } from '../../src/services/whatsapp-provider.service';
import { pinSyncService } from '../../src/services/pin-sync.service';
import { getLiveChatHub } from '../../src/services/live-chat-hub.service';
import { FastifyInstance } from 'fastify';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';

const ADMIN_KEY = 'test_admin_key_pin_sync';

/**
 * Route pin + sinkronisasi WhatsApp (#387, Fase 5).
 *
 * Kontrak: pin internal yang sudah terverifikasi tersimpan TIDAK PERNAH
 * dibatalkan oleh kegagalan WAHA. Hasil sinkron dilaporkan apa adanya lewat
 * field `wahaSync` ('ok' | 'failed' | 'disabled') — bukan klaim sukses palsu.
 */
describe('PATCH pin percakapan — pelaporan wahaSync yang jujur', () => {
  let app: FastifyInstance;
  let baseConversation: any;

  beforeAll(async () => {
    process.env.ADMIN_API_KEY = ADMIN_KEY;
    app = buildApp();
    await app.ready();

    const phone = `628811${Date.now().toString().slice(-7)}`;
    const customer = await customerService.getOrCreateCustomer(phone, 'Pin Sync Tester', DEFAULT_TENANT_ID);
    baseConversation = await conversationService.getOrCreateConversation(customer.id, DEFAULT_TENANT_ID);
  });

  afterAll(async () => {
    await app.close();
  });

  const pinViaApi = (isPinned: boolean) =>
    app.inject({
      method: 'PATCH',
      url: `/api/admin/live-chat/conversations/${baseConversation.id}/pin`,
      headers: { 'x-api-key': ADMIN_KEY },
      payload: { isPinned },
    });

  beforeEach(() => {
    // Matikan publish ke Redis di file ini: hub memakai Redis bersama, dan
    // event dari worker ini bisa bocor ke test lain yang berjalan paralel
    // (mis. livechat-pin-degraded yang mengassert TIDAK ada broadcast).
    // Dipasang di beforeEach (bukan beforeAll) karena afterEach memulihkan mock.
    vi.spyOn(getLiveChatHub() as any, 'publish').mockResolvedValue(undefined);
    // Fase 4: pre-check dimock deterministik agar 4 kasus lama fokus ke
    // blok sync existing (disabled = lanjut ke sync seperti perilaku lama).
    vi.spyOn(pinSyncService, 'precheckPinAction').mockResolvedValue({ status: 'disabled' });

    let lastPinned = true;
    vi.spyOn(conversationService, 'togglePinConversation').mockImplementation(
      async (_id: string, _tenantId: string, isPinned: boolean) => {
        lastPinned = isPinned;
        return {
          ...baseConversation,
          id: baseConversation.id,
          is_pinned: isPinned,
          pinned_at: isPinned ? new Date() : null,
        };
      }
    );
    vi.spyOn(conversationService, 'getPinStatus').mockImplementation(async () => ({
      reachable: true,
      exists: true,
      isPinned: lastPinned,
    }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sinkron OK → 200 dengan wahaSync:"ok" dan service terpanggil dengan argumen benar', async () => {
    const syncSpy = vi
      .spyOn(whatsappProviderService, 'syncPinToWhatsAppForConversation')
      .mockResolvedValue({ status: 'ok' });

    const res = await pinViaApi(true);
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.isPinned).toBe(true);
    expect(body.wahaSync).toBe('ok');
    expect(body.wahaSyncError).toBeUndefined();
    expect(syncSpy).toHaveBeenCalledWith(DEFAULT_TENANT_ID, baseConversation.id, true);
  });

  it('ADVERSARIAL: WAHA gagal → tetap 200 (pin internal sah) dengan wahaSync:"failed" + alasan', async () => {
    vi.spyOn(whatsappProviderService, 'syncPinToWhatsAppForConversation').mockResolvedValue({
      status: 'failed',
      error: 'WAHA menolak sinkronisasi pin (sesi tidak aktif).',
    });

    const res = await pinViaApi(true);
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.isPinned).toBe(true);
    expect(body.wahaSync).toBe('failed');
    expect(body.wahaSyncError).toContain('menolak');
  });

  it('ADVERSARIAL: service sinkron melempar → tetap 200 wahaSync:"failed", bukan 500', async () => {
    vi.spyOn(whatsappProviderService, 'syncPinToWhatsAppForConversation').mockRejectedValue(
      new Error('koneksi WAHA putus')
    );

    const res = await pinViaApi(false);
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.wahaSync).toBe('failed');
    expect(body.wahaSyncError).toContain('koneksi WAHA putus');
  });

  it('ADVERSARIAL Fase 4: precheck already → sync WAHA TIDAK dipanggil, 200 sudah sesuai', async () => {
    vi.spyOn(pinSyncService, 'precheckPinAction').mockResolvedValue({
      status: 'already',
      waIsPinned: false,
      source: 'lid',
    });
    const syncSpy = vi
      .spyOn(whatsappProviderService, 'syncPinToWhatsAppForConversation')
      .mockResolvedValue({ status: 'ok' });

    const res = await pinViaApi(false);
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.wahaSync).toBe('already');
    expect(body.wahaAlreadySynced).toBe(true);
    expect(body.status).toBe('already_unpinned');
    expect(body.isPinned).toBe(false);
    expect(syncSpy).not.toHaveBeenCalled();
  });

  it('flag tenant OFF → wahaSync:"disabled" tanpa field error', async () => {
    vi.spyOn(whatsappProviderService, 'syncPinToWhatsAppForConversation').mockResolvedValue({
      status: 'disabled',
    });

    const res = await pinViaApi(true);
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.wahaSync).toBe('disabled');
    expect(body.wahaSyncError).toBeUndefined();
  });
});
