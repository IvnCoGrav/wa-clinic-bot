import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { buildApp } from '../../src/app';
import { customerService } from '../../src/services/customer.service';
import { conversationService } from '../../src/services/conversation.service';
import { getLiveChatHub } from '../../src/services/live-chat-hub.service';
import { pinSyncService } from '../../src/services/pin-sync.service';
import { prisma } from '../../src/db/client';
import { FastifyInstance } from 'fastify';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';

const ADMIN_KEY = 'test_admin_key_pin_contract';

/**
 * Audit Pin Percakapan (2026-12-14) — Fase 1.
 *
 * Tiga kontrak yang dikunci:
 * 1. DB offline: memory fallback TIDAK boleh diklaim "tersimpan" (`degraded:true`)
 *    dan TIDAK boleh menyiarkan status sematan palsu ke dashboard lain.
 * 2. Target state wajib eksplisit: body tanpa `isPinned` boolean ditolak (400),
 *    sehingga tidak ada baca-then-write yang bisa balapan (TOCTOU).
 * 3. "Tidak ditemukan" harus jujur: DB tidak terjangkau = 503, bukan 404 menyesatkan.
 */
describe('Live Chat pin percakapan — kontrak deterministik & anti status palsu', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    process.env.ADMIN_API_KEY = ADMIN_KEY;
    app = buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    // Jangan biarkan riwayat panggilan test sebelumnya bocor antar-kasus.
    vi.clearAllMocks();
    // Fase 4: pre-check dimock 'unavailable' agar fokus kontrak lama
    // (degraded/400/404/503) tidak bergantung pada bacaan WAHA/DB.
    vi.spyOn(pinSyncService, 'precheckPinAction').mockResolvedValue({ status: 'unavailable' });
    // Default setiap test: DB offline (paritas perilaku setup test global).
    vi.mocked(prisma.conversation.findUnique).mockRejectedValue(new Error('Database offline'));
    vi.mocked(prisma.conversation.findFirst).mockRejectedValue(new Error('Database offline'));
    vi.mocked(prisma.conversation.updateMany).mockRejectedValue(new Error('Database offline'));
  });

  const setupConversation = async (name: string) => {
    const phone = `628811${Date.now().toString().slice(-7)}`;
    const customer = await customerService.getOrCreateCustomer(phone, name, DEFAULT_TENANT_ID);
    return conversationService.getOrCreateConversation(customer.id, DEFAULT_TENANT_ID);
  };

  const captureEvents = async (fn: () => Promise<any>) => {
    const events: any[] = [];
    const unsubscribe = await getLiveChatHub().subscribe(DEFAULT_TENANT_ID, (e) => events.push(e));
    try {
      const result = await fn();
      // Beri ruang microtask untuk publish fire-and-forget.
      await new Promise((r) => setTimeout(r, 10));
      return { result, events };
    } finally {
      unsubscribe();
    }
  };

  const pin = (id: string, payload?: any) =>
    app.inject({
      method: 'PATCH',
      url: `/api/admin/live-chat/conversations/${id}/pin`,
      headers: { 'x-api-key': ADMIN_KEY },
      ...(payload !== undefined ? { payload } : {}),
    });

  it('DB offline: balas degraded + TIDAK menyiarkan status sematan palsu', async () => {
    const conv = await setupConversation('Bunda Pin Offline');
    const { result, events } = await captureEvents(() => pin(conv.id, { isPinned: true }));

    expect(result.statusCode).toBe(200);
    const body = JSON.parse(result.body);
    expect(body.success).toBe(true);
    expect(body.degraded).toBe(true);
    expect(
      events.some((e) => e?.type === 'conversation.updated' && e?.payload?.isPinned === true)
    ).toBe(false);

    // Memory fallback tetap menerapkan target agar UI lokal tidak diam.
    const after = await conversationService.getConversationById(conv.id, DEFAULT_TENANT_ID);
    expect(after?.is_pinned).toBe(true);
  });

  it('menolak body tanpa isPinned (anti TOCTOU) dan tidak menulis apa pun', async () => {
    const conv = await setupConversation('Bunda Pin Tanpa Body');
    const res = await pin(conv.id);
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toContain('isPinned');
    expect(prisma.conversation.updateMany).not.toHaveBeenCalled();
  });

  it('menolak isPinned bertipe string (klien lama/typo tidak boleh menebak state)', async () => {
    const conv = await setupConversation('Bunda Pin String');
    const res = await pin(conv.id, { isPinned: 'true' });
    expect(res.statusCode).toBe(400);
    expect(prisma.conversation.updateMany).not.toHaveBeenCalled();
  });

  it('DB up: menyimpan target eksplisit dan menyiarkan SSE isPinned', async () => {
    const conv = await setupConversation('Bunda Pin DB Up');
    // Pin idempoten: target true walau state lokal masih false.
    vi.mocked(prisma.conversation.updateMany).mockResolvedValue({ count: 1 } as any);
    vi.mocked(prisma.conversation.findFirst).mockResolvedValue({
      id: conv.id,
      tenant_id: DEFAULT_TENANT_ID,
      is_pinned: true,
      current_state: 'INITIAL',
    } as any);

    const { result, events } = await captureEvents(() => pin(conv.id, { isPinned: true }));

    expect(result.statusCode).toBe(200);
    const body = JSON.parse(result.body);
    expect(body.degraded).toBeUndefined();
    expect(body.isPinned).toBe(true);
    expect(prisma.conversation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: conv.id, tenant_id: DEFAULT_TENANT_ID },
        data: expect.objectContaining({ is_pinned: true }),
      })
    );
    expect(
      events.some((e) => e?.type === 'conversation.updated' && e?.payload?.isPinned === true)
    ).toBe(true);
  });

  it('unpin (isPinned:false) menyimpan pinned_at null', async () => {
    const conv = await setupConversation('Bunda Unpin DB Up');
    vi.mocked(prisma.conversation.updateMany).mockResolvedValue({ count: 1 } as any);
    vi.mocked(prisma.conversation.findFirst).mockResolvedValue({
      id: conv.id,
      tenant_id: DEFAULT_TENANT_ID,
      is_pinned: false,
      pinned_at: null,
    } as any);

    const res = await pin(conv.id, { isPinned: false });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).isPinned).toBe(false);
    expect(prisma.conversation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ is_pinned: false, pinned_at: null }),
      })
    );
  });

  it('ADVERSARIAL tenant lain: tidak ada tulis, respond 404 jujur', async () => {
    vi.mocked(prisma.conversation.updateMany).mockResolvedValue({ count: 0 } as any);
    vi.mocked(prisma.conversation.findFirst).mockResolvedValue(null as any);

    const res = await pin('conv-milik-tenant-lain', { isPinned: true });

    expect(res.statusCode).toBe(404);
    expect(prisma.conversation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'conv-milik-tenant-lain', tenant_id: DEFAULT_TENANT_ID } })
    );
  });

  it('ADVERSARIAL DB mati + baris tidak ada di memori: 503 jujur, bukan 404 menyesatkan', async () => {
    const res = await pin('conv-tidak-dikenal', { isPinned: true });

    expect(res.statusCode).toBe(503);
    const body = JSON.parse(res.body);
    expect(body.degraded).toBe(true);
  });
});
