import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { buildApp } from '../../src/app';
import { whatsappFavoritesService } from '../../src/services/whatsapp-favorites.service';
import { FastifyInstance } from 'fastify';
import { queueService } from '../../src/services/queue.service';
import { seedAiScopeAll } from '../helpers/seed-ai-scope';
import { getLiveChatHub } from '../../src/services/live-chat-hub.service';

describe('Webhook favorites.update', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    process.env.HUMANIZER_ENABLED = 'false';
    process.env.LLM_API_KEY = 'mock_llm_key';
    process.env.WAHA_API_KEY = 'my_waha_api_key_secret';
    process.env.ADMIN_API_KEY = 'test_admin_key_123';
    process.env.ENABLE_LEGACY_LABEL_SCRAPE_TRIGGER = 'false';
    await seedAiScopeAll();
    app = buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await queueService.close();
  });

  it('favorites.update valid -> 200 FAVORITES_EVENT_PROCESSED, service dipanggil, dan SSE favorites.updated dipublish', async () => {
    const spy = vi.spyOn(whatsappFavoritesService, 'applyFavoritesList').mockResolvedValueOnce({
      status: 'applied',
      stored: 1,
      projected: 1,
      unresolved: 0,
    } as any);
    const hub = getLiveChatHub();
    const publishSpy = vi.spyOn(hub, 'publish').mockResolvedValue(undefined as any);

    const ts = 1712345678;
    const res = await app.inject({
      method: 'POST',
      url: '/webhook',
      payload: {
        event: 'favorites.update',
        session: 'default',
        timestamp: ts,
        payload: { ids: ['65154721022180@lid'], count: 1, initialSync: false },
      },
    });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ status: 'FAVORITES_EVENT_PROCESSED' });
    expect(spy).toHaveBeenCalledTimes(1);
    const arg = spy.mock.calls[0][0] as any;
    expect(arg.tenantId).toBeTruthy();
    expect(arg.rawList).toEqual(['65154721022180@lid']);
    expect(arg.source).toBe('webhook');
    expect(arg.eventTimestamp).toBe(ts);

    const favPublish = publishSpy.mock.calls.filter((c: any[]) => c[0]?.type === 'favorites.updated');
    expect(favPublish.length).toBe(1);
    expect(favPublish[0][0].payload).toEqual({ source: 'webhook' });

    spy.mockRestore();
    publishSpy.mockRestore();
  });

  it('favorites.update payload ids bukan array -> 200, service tidak dipanggil, SSE tidak dipublish (ignored/malformed)', async () => {
    const spy = vi.spyOn(whatsappFavoritesService, 'applyFavoritesList').mockResolvedValueOnce({
      status: 'applied',
      stored: 0,
      projected: 0,
      unresolved: 0,
    } as any);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const hub = getLiveChatHub();
    const publishSpy = vi.spyOn(hub, 'publish').mockResolvedValue(undefined as any);

    const res = await app.inject({
      method: 'POST',
      url: '/webhook',
      payload: {
        event: 'favorites.update',
        session: 'default',
        timestamp: Date.now(),
        payload: { ids: 'x' },
      },
    });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ status: 'FAVORITES_EVENT_PROCESSED' });
    expect(spy).not.toHaveBeenCalled();
    expect(warnSpy.mock.calls.some((c) => String(c[0]).includes('[FAVORITES EVENT] IGNORED'))).toBe(true);

    const favPublish = publishSpy.mock.calls.filter((c: any[]) => c[0]?.type === 'favorites.updated');
    expect(favPublish.length).toBe(0);

    spy.mockRestore();
    warnSpy.mockRestore();
    publishSpy.mockRestore();
  });

  it('favorites.update service mengembalikan stale/ignored -> SSE favorites.updated TIDAK dipublish', async () => {
    const hub = getLiveChatHub();
    const publishSpy = vi.spyOn(hub, 'publish').mockResolvedValue(undefined as any);

    for (const status of ['stale', 'ignored'] as const) {
      publishSpy.mockClear();
      const spy = vi.spyOn(whatsappFavoritesService, 'applyFavoritesList').mockResolvedValueOnce({
        status,
        stored: 0,
        projected: 0,
        unresolved: 0,
      } as any);

      const res = await app.inject({
        method: 'POST',
        url: '/webhook',
        payload: {
          event: 'favorites.update',
          session: 'default',
          timestamp: Date.now(),
          payload: { ids: ['65154721022180@lid'] },
        },
      });

      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body)).toEqual({ status: 'FAVORITES_EVENT_PROCESSED' });
      const favPublish = publishSpy.mock.calls.filter((c: any[]) => c[0]?.type === 'favorites.updated');
      expect(favPublish.length).toBe(0);
      spy.mockRestore();
    }

    publishSpy.mockRestore();
  });

  it('favorites.update service mengembalikan noop -> SSE favorites.updated TIDAK dipublish', async () => {
    const spy = vi.spyOn(whatsappFavoritesService, 'applyFavoritesList').mockResolvedValueOnce({
      status: 'noop',
      stored: 1,
      projected: 0,
      unresolved: 0,
    } as any);
    const hub = getLiveChatHub();
    const publishSpy = vi.spyOn(hub, 'publish').mockResolvedValue(undefined as any);

    const res = await app.inject({
      method: 'POST',
      url: '/webhook',
      payload: {
        event: 'favorites.update',
        session: 'default',
        timestamp: Date.now(),
        payload: { ids: ['65154721022180@lid'] },
      },
    });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ status: 'FAVORITES_EVENT_PROCESSED' });
    const favPublish = publishSpy.mock.calls.filter((c: any[]) => c[0]?.type === 'favorites.updated');
    expect(favPublish.length).toBe(0);

    spy.mockRestore();
    publishSpy.mockRestore();
  });

  it('label.chat.added existing tetap LABEL_EVENT_PROCESSED', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/webhook',
      payload: {
        event: 'label.chat.added',
        session: 'default',
        payload: { labelId: '6', chatId: '6281234567890@c.us', label: { id: '6', name: 'hold', color: 1 } },
      },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ status: 'LABEL_EVENT_PROCESSED' });
  });
});
