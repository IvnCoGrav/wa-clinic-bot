import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios from 'axios';
import { WahaClient } from '../../src/integrations/waha/client';

vi.mock('axios');
const mockedAxios = vi.mocked(axios, true);

function newClient(session = 'default'): WahaClient {
  process.env.WAHA_SESSION = session;
  delete process.env.WAHA_BASE_URL;
  return new WahaClient();
}

function forceRealHttp() {
  vi.spyOn(WahaClient.prototype as any, 'shouldMock', 'get').mockReturnValue(false);
}

describe('WahaClient.getFavoriteChatIds', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('mengembalikan ids dari payload {ids:[]}', async () => {
    forceRealHttp();
    mockedAxios.get.mockResolvedValueOnce({ data: { ids: ['a@lid', 'b@g.us'], count: 2 } } as any);
    const client = newClient('default');
    const res = await client.getFavoriteChatIds();
    expect(res).toEqual({ ok: true, ids: ['a@lid', 'b@g.us'] });
    expect(mockedAxios.get).toHaveBeenCalledTimes(1);
    const url = (mockedAxios.get.mock.calls[0] as any[])[0] as string;
    expect(url).toContain('/api/default/chats/favorites');
  });

  it('menerima response array langsung', async () => {
    forceRealHttp();
    mockedAxios.get.mockResolvedValueOnce({ data: ['x@c.us', 'y@lid'] } as any);
    const client = newClient();
    const res = await client.getFavoriteChatIds();
    expect(res).toEqual({ ok: true, ids: ['x@c.us', 'y@lid'] });
  });

  it('menerima key favorites sebagai fallback', async () => {
    forceRealHttp();
    mockedAxios.get.mockResolvedValueOnce({ data: { favorites: [{ id: 'a@lid' }, { id: 'b@g.us' }] } } as any);
    const client = newClient();
    const res = await client.getFavoriteChatIds();
    expect(res).toEqual({ ok: true, ids: ['a@lid', 'b@g.us'] });
  });

  it('HTTP error -> {ok:false} tanpa throw', async () => {
    forceRealHttp();
    mockedAxios.get.mockRejectedValueOnce({ response: { status: 500 }, message: 'boom' });
    const client = newClient();
    const res = await client.getFavoriteChatIds();
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain('boom');
  });

  it('mode mock -> {ok:true, ids:[]}', async () => {
    vi.spyOn(WahaClient.prototype as any, 'shouldMock', 'get').mockReturnValue(true);
    const client = newClient();
    const res = await client.getFavoriteChatIds();
    expect(res).toEqual({ ok: true, ids: [] });
    expect(mockedAxios.get).not.toHaveBeenCalled();
  });
});

describe('WahaClient.setFavorites', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('PUT full-list dengan ids + expectedIds', async () => {
    forceRealHttp();
    mockedAxios.put = vi.fn().mockResolvedValueOnce({ data: { ids: ['a@lid', 'b@g.us'], count: 2 } } as any) as any;
    const client = newClient('default');
    const res = await client.setFavorites!(['a@lid', 'b@g.us'], ['a@lid']);
    expect(res).toEqual({ ok: true, ids: ['a@lid', 'b@g.us'], count: 2 });
    expect(mockedAxios.put).toHaveBeenCalledTimes(1);
    const [url, body] = (mockedAxios.put as any).mock.calls[0];
    expect(url).toContain('/api/default/chats/favorites');
    expect(body).toEqual({ ids: ['a@lid', 'b@g.us'], expectedIds: ['a@lid'] });
  });

  it('HTTP 409 conflict -> {ok:false, conflict:true, ids}', async () => {
    forceRealHttp();
    mockedAxios.put = vi.fn().mockRejectedValueOnce({
      response: { status: 409, data: { ids: ['x@lid'], count: 1, message: 'Favorites changed on another device.' } },
      message: 'conflict',
    }) as any;
    const client = newClient();
    const res = await client.setFavorites!(['a@lid'], ['b@lid']);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect((res as any).conflict).toBe(true);
      expect((res as any).ids).toEqual(['x@lid']);
    }
  });

  it('HTTP 500 -> {ok:false,status:500} tanpa throw', async () => {
    forceRealHttp();
    mockedAxios.put = vi.fn().mockRejectedValueOnce({
      response: { status: 500, data: { message: 'boom' } },
      message: 'boom',
    }) as any;
    const client = newClient();
    const res = await client.setFavorites!(['a@lid']);
    expect(res).toEqual({ ok: false, error: 'boom', status: 500 });
  });

  it('mode mock update mockFavoriteIds dan getFavoriteChatIds mengembalikan list', async () => {
    vi.spyOn(WahaClient.prototype as any, 'shouldMock', 'get').mockReturnValue(true);
    const client = newClient();
    const res = await client.setFavorites!(['628111111111@lid', '628222222222@lid']);
    expect(res).toEqual({ ok: true, ids: ['628111111111@lid', '628222222222@lid'], count: 2 });
    const got = await client.getFavoriteChatIds();
    expect(got).toEqual({ ok: true, ids: ['628111111111@lid', '628222222222@lid'] });
    expect(mockedAxios.put).not.toHaveBeenCalled();
  });

  it('payload ids bukan array -> error tanpa throw', async () => {
    forceRealHttp();
    mockedAxios.put = vi.fn() as any;
    const client = newClient();
    const res = await client.setFavorites!(undefined as any);
    expect(res.ok).toBe(false);
    expect(mockedAxios.put).not.toHaveBeenCalled();
  });
});
