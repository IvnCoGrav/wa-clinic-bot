import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { buildApp } from '../../src/app';
import { FastifyInstance } from 'fastify';
import { whatsappFavoritesService } from '../../src/services/whatsapp-favorites.service';
import { auditService } from '../../src/services/audit.service';
import { getLiveChatHub } from '../../src/services/live-chat-hub.service';

describe('Admin Favorites API', () => {
  let app: FastifyInstance;
  const adminKey = 'test-admin-key-favorites';

  beforeAll(async () => {
    process.env.ADMIN_API_KEY = adminKey;
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /api/admin/favorites -> 401 tanpa auth', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/admin/favorites' });
    expect(res.statusCode).toBe(401);
  });

  it('GET /api/admin/favorites -> 200 data tersimpan', async () => {
    const spy = vi.spyOn(whatsappFavoritesService, 'getStoredFavorites').mockResolvedValueOnce({
      tenantId: 'default-tenant',
      source: [],
      lastEventAt: null,
      lastEventId: null,
      count: 0,
    } as any);

    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/favorites',
      headers: { 'x-api-key': adminKey },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.payload);
    expect(body.success).toBe(true);
    expect(body.data.count).toBe(0);
    expect(Array.isArray(body.data.source)).toBe(true);
    spy.mockRestore();
  });

  it('POST /api/admin/favorites/sync -> memanggil service dan mengembalikan status ok', async () => {
    const syncSpy = vi.spyOn(whatsappFavoritesService, 'reconcileFromWaha').mockResolvedValueOnce({
      status: 'ok',
      count: 2,
    } as any);
    const auditSpy = vi.spyOn(auditService, 'logAdminAction').mockResolvedValueOnce(undefined as any);

    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/favorites/sync',
      headers: { 'x-api-key': adminKey },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.payload);
    expect(body.success).toBe(true);
    expect(body.data.status).toBe('ok');
    expect(body.data.count).toBe(2);
    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(syncSpy.mock.calls[0][1]).toBe('admin_sync');
    expect(auditSpy).toHaveBeenCalledTimes(1);
    const auditArg = auditSpy.mock.calls[0][0] as any;
    expect(auditArg.action).toBe('FAVORITES_SYNC');

    syncSpy.mockRestore();
    auditSpy.mockRestore();
  });

  it('POST /api/admin/favorites/sync -> provider WABA disabled', async () => {
    const syncSpy = vi.spyOn(whatsappFavoritesService, 'reconcileFromWaha').mockResolvedValueOnce({
      status: 'disabled',
      reason: 'provider_not_waha',
    } as any);
    vi.spyOn(auditService, 'logAdminAction').mockResolvedValueOnce(undefined as any);

    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/favorites/sync',
      headers: { 'x-api-key': adminKey },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.payload);
    expect(body.success).toBe(false);
    expect(body.data.status).toBe('disabled');

    syncSpy.mockRestore();
    vi.restoreAllMocks();
  });

  it('PATCH /api/admin/live-chat/conversations/:id/favorite -> 401 tanpa auth', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/admin/live-chat/conversations/conv-1/favorite',
      payload: { isFavorite: true },
    });
    expect(res.statusCode).toBe(401);
  });

  it('PATCH favorite -> 400 bila body isFavorite bukan boolean', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/admin/live-chat/conversations/conv-1/favorite',
      headers: { 'x-api-key': adminKey },
      payload: { isFavorite: 'yes' },
    });
    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.payload);
    expect(body.success).toBe(false);
  });

  it('PATCH favorite -> 200 ok, publish SSE favorites.updated, dan audit', async () => {
    const svcSpy = vi.spyOn(whatsappFavoritesService, 'setFavoriteForConversation').mockResolvedValueOnce({
      status: 'ok',
      isFavorite: true,
      wahaSync: 'ok',
      message: 'Percakapan ditambahkan ke Favorit WhatsApp.',
    } as any);
    const auditSpy = vi.spyOn(auditService, 'logAdminAction').mockResolvedValueOnce(undefined as any);
    const publishSpy = vi.spyOn(getLiveChatHub(), 'publish').mockResolvedValue(undefined as any);

    const res = await app.inject({
      method: 'PATCH',
      url: '/api/admin/live-chat/conversations/conv-123/favorite',
      headers: { 'x-api-key': adminKey },
      payload: { isFavorite: true },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.payload);
    expect(body).toMatchObject({ success: true, isFavorite: true, wahaSync: 'ok' });
    expect(svcSpy).toHaveBeenCalledWith('default-tenant', 'conv-123', true);

    const favPublish = publishSpy.mock.calls.filter((c: any[]) => c[0]?.type === 'favorites.updated');
    expect(favPublish.length).toBe(1);
    expect(favPublish[0][0].payload).toEqual({ source: 'admin' });

    expect(auditSpy).toHaveBeenCalledTimes(1);
    const auditArg = auditSpy.mock.calls[0][0] as any;
    expect(auditArg.action).toBe('FAVORITES_TOGGLE');
    expect(auditArg.targetId).toBe('conv-123');
    expect(auditArg.payload).toMatchObject({ isFavorite: true, status: 'ok', wahaSync: 'ok' });

    svcSpy.mockRestore();
    auditSpy.mockRestore();
    publishSpy.mockRestore();
  });

  it('PATCH favorite -> 200 already (wahaSync already) TANPA publish SSE dan TANPA audit (no-op)', async () => {
    const svcSpy = vi.spyOn(whatsappFavoritesService, 'setFavoriteForConversation').mockResolvedValueOnce({
      status: 'already',
      isFavorite: false,
      wahaSync: 'already',
      message: 'Percakapan sudah tidak ada di Favorit WhatsApp.',
    } as any);
    const auditSpy = vi.spyOn(auditService, 'logAdminAction').mockResolvedValue(undefined as any);
    const publishSpy = vi.spyOn(getLiveChatHub(), 'publish').mockResolvedValue(undefined as any);

    const res = await app.inject({
      method: 'PATCH',
      url: '/api/admin/live-chat/conversations/conv-123/favorite',
      headers: { 'x-api-key': adminKey },
      payload: { isFavorite: false },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.payload);
    expect(body).toMatchObject({ success: true, isFavorite: false, wahaSync: 'already' });
    const favPublish = publishSpy.mock.calls.filter((c: any[]) => c[0]?.type === 'favorites.updated');
    expect(favPublish.length).toBe(0);
    expect(auditSpy).not.toHaveBeenCalled();

    svcSpy.mockRestore();
    auditSpy.mockRestore();
    publishSpy.mockRestore();
    vi.restoreAllMocks();
  });

  it('PATCH favorite -> mapping status error (disabled/conflict/failed/not_found/no_phone/limit)', async () => {
    const cases: Array<{ status: any; code: number; extra?: any }> = [
      { status: { status: 'disabled', wahaSync: 'disabled', message: 'off' }, code: 409 },
      { status: { status: 'conflict', wahaSync: 'conflict', message: 'conflict' }, code: 409 },
      { status: { status: 'failed', wahaSync: 'failed', message: 'fail' }, code: 503 },
      { status: { status: 'not_found' }, code: 404 },
      { status: { status: 'no_phone' }, code: 422 },
      { status: { status: 'no_lid', wahaSync: 'failed', message: 'no lid' }, code: 422 },
      { status: { status: 'limit', max: 100 }, code: 422 },
    ];

    for (const c of cases) {
      const svcSpy = vi.spyOn(whatsappFavoritesService, 'setFavoriteForConversation').mockResolvedValueOnce(c.status as any);
      const publishSpy = vi.spyOn(getLiveChatHub(), 'publish').mockResolvedValue(undefined as any);

      const res = await app.inject({
        method: 'PATCH',
        url: '/api/admin/live-chat/conversations/conv-123/favorite',
        headers: { 'x-api-key': adminKey },
        payload: { isFavorite: true },
      });

      expect(res.statusCode).toBe(c.code);
      const body = JSON.parse(res.payload);
      expect(body.success).toBe(false);
      const favPublish = publishSpy.mock.calls.filter((call: any[]) => call[0]?.type === 'favorites.updated');
      expect(favPublish.length).toBe(0);

      svcSpy.mockRestore();
      publishSpy.mockRestore();
    }
  });
});
