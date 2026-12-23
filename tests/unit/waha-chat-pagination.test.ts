import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios from 'axios';
import { WahaClient } from '../../src/integrations/waha/client';
import {
  collectAllChats,
  collectAllChatsWithMeta,
  collectAllChatsStrict,
  collectAllChatsStrictWithMeta,
  type WahaChatPageOptions,
} from '../../src/integrations/waha/chat-pagination';

vi.mock('axios');
const mockedAxios = vi.mocked(axios);

function newClient(session = 'default'): WahaClient {
  process.env.WAHA_SESSION = session;
  delete process.env.WAHA_BASE_URL;
  return new WahaClient();
}

function forceRealHttp() {
  vi.spyOn(WahaClient.prototype as any, 'shouldMock', 'get').mockReturnValue(false);
}

function makeChats(count: number, prefix = '6281') {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}${String(i).padStart(9, '0')}@s.whatsapp.net`,
    conversationTimestamp: 1797242071 - i,
  }));
}

/** fetchPage yang meniru WAHA asli: menghormati limit/offset (bukan daftar statis). */
function pagingFetch(allChats: Array<{ id: string }>, seenOffsets?: number[]) {
  return vi.fn(async (opts: WahaChatPageOptions) => {
    const limit = opts.limit ?? 20;
    const offset = opts.offset ?? 0;
    seenOffsets?.push(offset);
    return allChats.slice(offset, offset + limit);
  });
}

describe('collectAllChats — paginasi daftar chat WAHA', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('1.052 chat dengan pageSize 500 → 3 halaman, offset [0, 500, 1000]', async () => {
    const offsets: number[] = [];
    const fetchPage = pagingFetch(makeChats(1052), offsets);

    const result = await collectAllChats(fetchPage, { pageSize: 500, pageDelayMs: 0 });

    expect(result).toHaveLength(1052);
    expect(offsets).toEqual([0, 500, 1000]);
  });

  it('kelipatan pas (1.000 chat, pageSize 500) → halaman kosong berikutnya berhenti', async () => {
    const fetchPage = pagingFetch(makeChats(1000));

    const result = await collectAllChats(fetchPage, { pageSize: 500, pageDelayMs: 0 });

    expect(result).toHaveLength(1000);
    expect(fetchPage).toHaveBeenCalledTimes(3); // halaman ke-3 kosong
  });

  it('provider mengabaikan offset → berhenti, TIDAK infinite loop (dedupe + added===0)', async () => {
    const firstPage = makeChats(20);
    const fetchPage = vi.fn(async () => firstPage); // selalu halaman yang sama

    const result = await collectAllChats(fetchPage, { pageSize: 20, pageDelayMs: 0 });

    expect(result).toHaveLength(20);
    expect(fetchPage).toHaveBeenCalledTimes(2); // halaman duplikat kedua → stop
  });

  it('shouldContinue false setelah halaman pertama → hasil hanya halaman pertama', async () => {
    const fetchPage = pagingFetch(makeChats(600));
    let allow = true;

    const result = await collectAllChats(fetchPage, {
      pageSize: 200,
      pageDelayMs: 0,
      shouldContinue: () => allow,
      onPage: () => {
        allow = false;
      },
    });

    expect(result).toHaveLength(200);
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it('maxChats membatasi di tengah halaman', async () => {
    const fetchPage = pagingFetch(makeChats(600));

    const result = await collectAllChats(fetchPage, {
      pageSize: 100,
      maxChats: 250,
      pageDelayMs: 0,
    });

    expect(result).toHaveLength(250);
  });

  it('chat tanpa id / id duplikat dalam satu halaman dilewati', async () => {
    const dupes = [
      { id: '628111111111@c.us' },
      { id: '628111111111@c.us' },
      { id: '   ' },
      { id: '628222222222@c.us' },
    ];
    const fetchPage = vi.fn(async () => dupes);

    const result = await collectAllChats(fetchPage, { pageSize: 4, pageDelayMs: 0 });

    expect(result.map((c) => c.id)).toEqual(['628111111111@c.us', '628222222222@c.us']);
  });

  it('onPage dipanggil dengan progres terkumpul + offset berikutnya', async () => {
    const fetchPage = pagingFetch(makeChats(450));
    const seen: Array<{ collected: number; nextOffset: number }> = [];

    await collectAllChats(fetchPage, {
      pageSize: 200,
      pageDelayMs: 0,
      onPage: (collected, nextOffset) => seen.push({ collected, nextOffset }),
    });

    expect(seen).toEqual([
      { collected: 200, nextOffset: 200 },
      { collected: 400, nextOffset: 400 },
      { collected: 450, nextOffset: 450 },
    ]);
  });
});

describe('WahaClient.getChats — parameter wajib dikirim ke WAHA', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('mengirim limit, offset, sortBy=conversationTimestamp, sortOrder=desc', async () => {
    forceRealHttp();
    mockedAxios.get.mockResolvedValueOnce({ data: makeChats(3) } as any);

    const client = newClient();
    const result = await client.getChats({ limit: 3, offset: 6 });

    expect(result).toHaveLength(3);
    expect(mockedAxios.get).toHaveBeenCalledTimes(1);
    const url = (mockedAxios.get as any).mock.calls[0][0] as string;
    const config = (mockedAxios.get as any).mock.calls[0][1];
    expect(url).toContain('/api/default/chats');
    expect(config.params).toEqual({
      limit: 3,
      offset: 6,
      sortBy: 'conversationTimestamp',
      sortOrder: 'desc',
    });
  });

  it('menormalkan limit/offset tidak valid (nol, negatif, NaN)', async () => {
    forceRealHttp();
    mockedAxios.get.mockResolvedValue({ data: [] } as any);

    const client = newClient();
    await client.getChats({ limit: 0, offset: -5 });
    await client.getChats({ limit: Number.NaN, offset: Number.NaN });

    const first = (mockedAxios.get as any).mock.calls[0][1];
    const second = (mockedAxios.get as any).mock.calls[1][1];
    expect(first.params.limit).toBe(1);
    expect(first.params.offset).toBe(0);
    expect(second.params.limit).toBe(20); // NaN → fallback default 20
    expect(second.params.offset).toBe(0); // NaN → fallback 0
  });

  it('response bukan array → [] tanpa crash', async () => {
    forceRealHttp();
    mockedAxios.get.mockResolvedValue({ data: { unexpected: true } } as any);

    const client = newClient();
    await expect(client.getChats({ limit: 5 })).resolves.toEqual([]);
  });

  it('getAllChats membaca seluruh halaman lewat getChats asli (tanpa HTTP palsu)', async () => {
    forceRealHttp();
    const all = makeChats(450);
    mockedAxios.get.mockImplementation(async (_url: string, config: any) => {
      const { limit, offset } = config.params;
      return { data: all.slice(offset, offset + limit) } as any;
    });

    const client = newClient();
    const result = await client.getAllChats({ pageSize: 200, pageDelayMs: 0 });

    expect(result).toHaveLength(450);
    expect(mockedAxios.get).toHaveBeenCalledTimes(3);
  });

  it('gagal jaringan di halaman ke-2 → getAllChats reject, bukan dianggap daftar habis', async () => {
    forceRealHttp();
    const all = makeChats(450);
    mockedAxios.get
      .mockImplementationOnce(async (_url: string, config: any) => {
        const { limit, offset } = config.params;
        return { data: all.slice(offset, offset + limit) } as any;
      })
      .mockRejectedValueOnce(new Error('WAHA timeout'));

    const client = newClient();
    await expect(client.getAllChats({ pageSize: 200, pageDelayMs: 0 })).rejects.toThrow('WAHA timeout');
  });

  it('mode mock menghormati limit/offset (250 chat tidak terpotong di 200)', async () => {
    const client = newClient();
    (client as any).mockChats = makeChats(250);

    const result = await client.getAllChats({ pageSize: 200, pageDelayMs: 0 });

    expect(result).toHaveLength(250);
  });
});

describe('S5 pagination truncated meta', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('maxChats=5, 3 halaman -> truncated true, chats length 5', async () => {
    const fetchPage = vi.fn(async (opts: WahaChatPageOptions) => {
      const limit = opts.limit ?? 2;
      const offset = opts.offset ?? 0;
      const all = makeChats(10, '6285');
      return all.slice(offset, offset + limit);
    });

    const result = await collectAllChatsWithMeta(fetchPage, { pageSize: 2, maxChats: 5, pageDelayMs: 0 });
    expect(result.truncated).toBe(true);
    expect(result.chats).toHaveLength(5);
    expect(result.maxChats).toBe(5);
  });

  it('halaman habis sebelum cap -> truncated false', async () => {
    const all = makeChats(4, '6286');
    const fetchPage = pagingFetch(all);
    const result = await collectAllChatsWithMeta(fetchPage, { pageSize: 2, maxChats: 10, pageDelayMs: 0 });
    expect(result.truncated).toBe(false);
    expect(result.chats).toHaveLength(4);
  });

  it('wrapper lama collectAllChats tetap mengembalikan array', async () => {
    const all = makeChats(3, '6287');
    const fetchPage = pagingFetch(all);
    const result = await collectAllChats(fetchPage, { pageSize: 2, maxChats: 10, pageDelayMs: 0 });
    expect(Array.isArray(result)).toBe(true);
    expect(result).toHaveLength(3);
  });

  it('strict wrapper lama tetap throw saat error halaman', async () => {
    const fetchPage = vi.fn(async () => [] as any[]);
    const getError = () => new Error('network fail');
    const setError = vi.fn();
    await expect(collectAllChatsStrict(fetchPage, getError, setError, { pageSize: 2, pageDelayMs: 0 })).rejects.toThrow('network fail');
  });

  it('strictWithMeta mengembalikan meta saat sukses', async () => {
    const all = makeChats(3, '6288');
    const fetchPage = pagingFetch(all);
    const result = await collectAllChatsStrictWithMeta(fetchPage, () => null, () => {}, { pageSize: 2, maxChats: 10, pageDelayMs: 0 });
    expect(result.truncated).toBe(false);
    expect(result.chats).toHaveLength(3);
  });
});
