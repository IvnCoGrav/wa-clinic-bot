import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { buildApp } from '../../src/app';
import { pinSyncService } from '../../src/services/pin-sync.service';
import { FastifyInstance } from 'fastify';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';

const ADMIN_KEY = 'test_admin_key_pin_refresh';

/**
 * Fase 4: POST /api/admin/live-chat/conversations/:id/pin/refresh —
 * route tipis di atas pinSyncService.refreshConversationPin.
 * Tenant dari sesi; auth/RBAC dari preHandler adminRoutes (pola sama
 * seperti route pin PATCH).
 */
describe('POST pin/refresh — route refresh on-demand (Fase 4)', () => {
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
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const refreshViaApi = (id: string, withKey = true) =>
    app.inject({
      method: 'POST',
      url: `/api/admin/live-chat/conversations/${id}/pin/refresh`,
      headers: withKey ? { 'x-api-key': ADMIN_KEY } : {},
    });

  it('updated → 200 success + field hasil, tenant dari sesi', async () => {
    const spy = vi.spyOn(pinSyncService, 'refreshConversationPin').mockResolvedValue({
      status: 'updated',
      conversationId: 'conv-refresh-1',
      isPinned: true,
      pinnedAt: '2026-12-15T00:00:00.000Z',
      known: true,
      source: 'lid',
    });

    const res = await refreshViaApi('conv-refresh-1');
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.status).toBe('updated');
    expect(body.isPinned).toBe(true);
    expect(body.pinnedAt).toBe('2026-12-15T00:00:00.000Z');
    expect(spy).toHaveBeenCalledWith(DEFAULT_TENANT_ID, 'conv-refresh-1');
  });

  it('unchanged → 200 unchanged dengan isPinned', async () => {
    vi.spyOn(pinSyncService, 'refreshConversationPin').mockResolvedValue({
      status: 'unchanged',
      conversationId: 'conv-refresh-2',
      isPinned: false,
      pinnedAt: null,
      known: true,
      source: 'pn',
    });

    const res = await refreshViaApi('conv-refresh-2');
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.status).toBe('unchanged');
    expect(body.isPinned).toBe(false);
  });

  it('disabled (flag OFF) → 200 disabled', async () => {
    vi.spyOn(pinSyncService, 'refreshConversationPin').mockResolvedValue({
      status: 'disabled',
      conversationId: 'conv-refresh-3',
    });

    const res = await refreshViaApi('conv-refresh-3');
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).status).toBe('disabled');
  });

  it('unavailable → 200 unavailable (bukan error HTTP)', async () => {
    vi.spyOn(pinSyncService, 'refreshConversationPin').mockResolvedValue({
      status: 'unavailable',
      conversationId: 'conv-refresh-4',
    });

    const res = await refreshViaApi('conv-refresh-4');
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).status).toBe('unavailable');
  });

  it('not_found → 404 Percakapan tidak ditemukan.', async () => {
    vi.spyOn(pinSyncService, 'refreshConversationPin').mockResolvedValue({
      status: 'not_found',
      conversationId: 'conv-hilang',
    });

    const res = await refreshViaApi('conv-hilang');
    expect(res.statusCode).toBe(404);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(false);
    expect(body.error).toContain('tidak ditemukan');
  });

  it('service melempar → 500 dengan pesan', async () => {
    vi.spyOn(pinSyncService, 'refreshConversationPin').mockRejectedValue(new Error('boom refresh'));

    const res = await refreshViaApi('conv-refresh-5');
    expect(res.statusCode).toBe(500);
    expect(JSON.parse(res.body).error).toContain('boom refresh');
  });

  it('tanpa auth → 401 dan service tidak dipanggil', async () => {
    const spy = vi.spyOn(pinSyncService, 'refreshConversationPin');

    const res = await refreshViaApi('conv-refresh-6', false);
    expect(res.statusCode).toBe(401);
    expect(spy).not.toHaveBeenCalled();
  });
});
