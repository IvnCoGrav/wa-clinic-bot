import { describe, it, expect, afterEach, vi } from 'vitest';
import axios from 'axios';
import { WahaClient } from '../../src/integrations/waha/client';

/**
 * Baca targeted status pin WAHA (Fase 2 plan 2026-12-15-pin-reverse-sync).
 *
 * Kontrak yang dikunci:
 * 1. getChatPinsByIds → POST /api/{session}/chats/overview dengan
 *    {pagination:{limit,offset:0,merge:false}, filter:{ids:[...]}}.
 * 2. Hanya {id, pinnedKnown, pinned} yang keluar — field sensitif _chat
 *    (tcToken, contactPrimaryIdentityKey, webhookUrl) tidak boleh bocor
 *    ke hasil maupun log.
 * 3. Guard: input kosong / melebihi PIN_SYNC_MAX_TARGET_IDS (default 8)
 *    → ok:false TANPA memanggil axios.
 * 4. HTTP error/timeout → ok:false (tidak melempar).
 * 5. Lookup LID (pn→lid & lid→pn) hanya string valid '@lid'.
 */

// Mode non-mock: shouldMock membaca env secara live (getter), jadi HTTP
// sungguhan dimatikan hanya di dalam file ini lewat spy axios.
function useRealMode() {
  process.env.NODE_ENV = 'development';
  process.env.WAHA_MOCK = 'false';
}
function useMockMode() {
  process.env.NODE_ENV = 'test';
  delete process.env.WAHA_MOCK;
}

describe('WahaClient.getChatPinsByIds — targeted read', () => {
  const origNodeEnv = process.env.NODE_ENV;
  const origMock = process.env.WAHA_MOCK;
  const origMax = process.env.PIN_SYNC_MAX_TARGET_IDS;

  const restoreEnv = (key: string, value: string | undefined) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };

  afterEach(() => {
    restoreEnv('NODE_ENV', origNodeEnv);
    restoreEnv('WAHA_MOCK', origMock);
    restoreEnv('PIN_SYNC_MAX_TARGET_IDS', origMax);
    vi.restoreAllMocks();
  });

  it('POST overview dengan payload benar; parsing pinned angka / null / kunci absen', async () => {
    useRealMode();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const postSpy = vi.spyOn(axios, 'post').mockResolvedValue({
      data: [
        { _chat: { id: '6288235780925@s.whatsapp.net', pinned: 1734300000000 } },
        { _chat: { id: '65154721022180@lid', pinned: null } },
        { _chat: { id: '628999000111@s.whatsapp.net' } },
      ],
    } as any);
    const client = new WahaClient({ session: 'default' });

    const result = await client.getChatPinsByIds([
      '6288235780925@s.whatsapp.net',
      '65154721022180@lid',
      '628999000111@s.whatsapp.net',
    ]);

    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(String(postSpy.mock.calls[0][0])).toContain('/api/default/chats/overview');
    expect(postSpy.mock.calls[0][1]).toEqual({
      pagination: { limit: 3, offset: 0, merge: false },
      filter: { ids: ['6288235780925@s.whatsapp.net', '65154721022180@lid', '628999000111@s.whatsapp.net'] },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.rows).toEqual([
        { id: '6288235780925@s.whatsapp.net', pinnedKnown: true, pinned: 1734300000000 },
        { id: '65154721022180@lid', pinnedKnown: true, pinned: null },
        { id: '628999000111@s.whatsapp.net', pinnedKnown: false, pinned: null },
      ]);
    }
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('ADVERSARIAL: field sensitif _chat tidak bocor ke hasil maupun log', async () => {
    useRealMode();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const postSpy = vi.spyOn(axios, 'post').mockResolvedValue({
      data: [
        {
          _chat: {
            id: '6288235780925@s.whatsapp.net',
            pinned: 1734300000000,
            tcToken: 'SECRET-TC-TOKEN',
            contactPrimaryIdentityKey: 'SECRET-IDENTITY-KEY',
            webhookUrl: 'https://secret-webhook.example/hook',
          },
        },
      ],
    } as any);
    const client = new WahaClient({ session: 'default' });

    const result = await client.getChatPinsByIds(['6288235780925@s.whatsapp.net']);

    expect(postSpy).toHaveBeenCalledTimes(1);
    const resultJson = JSON.stringify(result);
    expect(resultJson).not.toContain('SECRET-TC-TOKEN');
    expect(resultJson).not.toContain('SECRET-IDENTITY-KEY');
    expect(resultJson).not.toContain('secret-webhook.example');
    expect(resultJson).not.toContain('tcToken');
    expect(resultJson).not.toContain('contactPrimaryIdentityKey');
    expect(resultJson).not.toContain('webhookUrl');
    const logOutput = [...warnSpy.mock.calls, ...logSpy.mock.calls].map((c) => String(c)).join(' ');
    expect(logOutput).not.toContain('SECRET-TC-TOKEN');
    expect(logOutput).not.toContain('SECRET-IDENTITY-KEY');
  });

  it('ADVERSARIAL: HTTP 500 → ok:false, log hanya status tanpa payload sensitif', async () => {
    useRealMode();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const postSpy = vi.spyOn(axios, 'post').mockRejectedValue(
      Object.assign(new Error('Request failed with status code 500'), {
        response: { status: 500, data: { tcToken: 'SECRET-TC-TOKEN', contactPrimaryIdentityKey: 'SECRET-IDENTITY-KEY' } },
        code: 'ERR_BAD_RESPONSE',
      })
    );
    const client = new WahaClient({ session: 'default' });

    const result = await client.getChatPinsByIds(['6288235780925@s.whatsapp.net']);

    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.rows).toEqual([]);
      expect(result.error).toBeTruthy();
    }
    expect(JSON.stringify(result)).not.toContain('SECRET');
    const warnOutput = warnSpy.mock.calls.map((c) => c.map(String).join(' ')).join(' ');
    expect(warnOutput).toContain('500');
    expect(warnOutput).not.toContain('SECRET-TC-TOKEN');
    expect(warnOutput).not.toContain('SECRET-IDENTITY-KEY');
  });

  it('ADVERSARIAL: timeout → ok:false tanpa melempar', async () => {
    useRealMode();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(axios, 'post').mockRejectedValue(
      Object.assign(new Error('timeout of 15000ms exceeded'), { code: 'ECONNABORTED' })
    );
    const client = new WahaClient({ session: 'default' });

    const result = await client.getChatPinsByIds(['6288235780925@s.whatsapp.net']);

    expect(result.ok).toBe(false);
  });

  it('ADVERSARIAL: 20 id melebihi batas → ok:false TANPA axios', async () => {
    useRealMode();
    delete process.env.PIN_SYNC_MAX_TARGET_IDS;
    const postSpy = vi.spyOn(axios, 'post').mockResolvedValue({ data: [] } as any);
    const client = new WahaClient({ session: 'default' });
    const ids = Array.from({ length: 20 }, (_, i) => `628000000${String(i).padStart(3, '0')}@s.whatsapp.net`);

    const result = await client.getChatPinsByIds(ids);

    expect(result.ok).toBe(false);
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('ADVERSARIAL: array kosong / hanya whitespace → ok:false TANPA axios', async () => {
    useRealMode();
    const postSpy = vi.spyOn(axios, 'post').mockResolvedValue({ data: [] } as any);
    const client = new WahaClient({ session: 'default' });

    expect((await client.getChatPinsByIds([])).ok).toBe(false);
    expect((await client.getChatPinsByIds(['   ', ''])).ok).toBe(false);
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('dedupe: id duplikat dan spasi di-trim, limit = jumlah unik', async () => {
    useRealMode();
    const postSpy = vi.spyOn(axios, 'post').mockResolvedValue({
      data: { value: [{ _chat: { id: '6288235780925@s.whatsapp.net', pinned: 0 } }] },
    } as any);
    const client = new WahaClient({ session: 'default' });

    const result = await client.getChatPinsByIds([
      ' 6288235780925@s.whatsapp.net ',
      '6288235780925@s.whatsapp.net',
    ]);

    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(postSpy.mock.calls[0][1]).toEqual({
      pagination: { limit: 1, offset: 0, merge: false },
      filter: { ids: ['6288235780925@s.whatsapp.net'] },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      // pinned 0 → pinnedKnown true, pinned 0 (normalisasi unpin adalah domain Fase 3)
      expect(result.rows).toEqual([{ id: '6288235780925@s.whatsapp.net', pinnedKnown: true, pinned: 0 }]);
    }
  });

  it('ADVERSARIAL: baris tanpa id dibuang; pinned non-numerik → null', async () => {
    useRealMode();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(axios, 'post').mockResolvedValue({
      data: [
        { _chat: { pinned: 123 } },
        { _chat: { id: 42, pinned: 123 } },
        { _chat: { id: '6288235780925@s.whatsapp.net', pinned: 'bukan-angka' } },
        null,
      ],
    } as any);
    const client = new WahaClient({ session: 'default' });

    const result = await client.getChatPinsByIds(['6288235780925@s.whatsapp.net']);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.rows).toEqual([{ id: '6288235780925@s.whatsapp.net', pinnedKnown: true, pinned: null }]);
    }
  });

  it('mode mock: chat di mockPinnedChats → known+pinned angka; lainnya tidak dikenal', async () => {
    useMockMode();
    const client = new WahaClient({ session: 'mock-pin-read' });
    client.mockPinnedChats.add('6288235780925@c.us');

    const result = await client.getChatPinsByIds([
      '6288235780925@s.whatsapp.net',
      '65154721022180@lid',
    ]);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.rows[0].id).toBe('6288235780925@s.whatsapp.net');
      expect(result.rows[0].pinnedKnown).toBe(true);
      expect(typeof result.rows[0].pinned).toBe('number');
      expect(result.rows[1]).toEqual({ id: '65154721022180@lid', pinnedKnown: false, pinned: null });
    }
  });
});

describe('WahaClient.getLidLookupForPhone / getLidLookupForLid', () => {
  const origNodeEnv = process.env.NODE_ENV;
  const origMock = process.env.WAHA_MOCK;

  const restoreEnv = (key: string, value: string | undefined) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };

  afterEach(() => {
    restoreEnv('NODE_ENV', origNodeEnv);
    restoreEnv('WAHA_MOCK', origMock);
    vi.restoreAllMocks();
  });

  it('getLidLookupForPhone: parsing sukses, URL /lids/pn/{digits}', async () => {
    useRealMode();
    const getSpy = vi.spyOn(axios, 'get').mockResolvedValue({
      data: { lid: '65154721022180@lid', pn: '6288235780925@c.us' },
    } as any);
    const client = new WahaClient({ session: 'default' });

    const result = await client.getLidLookupForPhone('6288235780925');

    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(String(getSpy.mock.calls[0][0])).toContain('/api/default/lids/pn/6288235780925');
    expect(result).toEqual({ ok: true, lid: '65154721022180@lid', pn: '6288235780925@c.us' });
  });

  it('getLidLookupForPhone: input berformat +62/spasi/strip disanitasi ke digits saja', async () => {
    useRealMode();
    const getSpy = vi.spyOn(axios, 'get').mockResolvedValue({
      data: { lid: '65154721022180@lid', pn: '6288235780925@c.us' },
    } as any);
    const client = new WahaClient({ session: 'default' });

    await client.getLidLookupForPhone('+62 882-3578-0925');

    expect(String(getSpy.mock.calls[0][0])).toContain('/api/default/lids/pn/6288235780925');
  });

  it('ADVERSARIAL: lid tanpa suffix @lid ditolak (null), pn non-string → null', async () => {
    useRealMode();
    vi.spyOn(axios, 'get').mockResolvedValue({
      data: { lid: '6288235780925@s.whatsapp.net', pn: 12345 },
    } as any);
    const client = new WahaClient({ session: 'default' });

    const result = await client.getLidLookupForPhone('6288235780925');

    expect(result).toEqual({ ok: true, lid: null, pn: null });
  });

  it('ADVERSARIAL: nomor kosong → ok:false TANPA axios', async () => {
    useRealMode();
    const getSpy = vi.spyOn(axios, 'get').mockResolvedValue({ data: {} } as any);
    const client = new WahaClient({ session: 'default' });

    const result = await client.getLidLookupForPhone('  --  ');

    expect(result.ok).toBe(false);
    expect(getSpy).not.toHaveBeenCalled();
  });

  it('ADVERSARIAL: HTTP error lookup phone → ok:false, payload sensitif tidak bocor', async () => {
    useRealMode();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(axios, 'get').mockRejectedValue(
      Object.assign(new Error('Request failed with status code 500'), {
        response: { status: 500, data: { tcToken: 'SECRET-TC-TOKEN' } },
      })
    );
    const client = new WahaClient({ session: 'default' });

    const result = await client.getLidLookupForPhone('6288235780925');

    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain('SECRET');
    const warnOutput = warnSpy.mock.calls.map((c) => c.map(String).join(' ')).join(' ');
    expect(warnOutput).not.toContain('SECRET-TC-TOKEN');
  });

  it('getLidLookupForLid: parsing sukses, URL /lids/{lid ter-encode}', async () => {
    useRealMode();
    const getSpy = vi.spyOn(axios, 'get').mockResolvedValue({
      data: { lid: '65154721022180@lid', pn: '6288235780925@c.us' },
    } as any);
    const client = new WahaClient({ session: 'default' });

    const result = await client.getLidLookupForLid('65154721022180@lid');

    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(String(getSpy.mock.calls[0][0])).toContain('/api/default/lids/65154721022180%40lid');
    expect(result).toEqual({ ok: true, lid: '65154721022180@lid', pn: '6288235780925@c.us' });
  });

  it('ADVERSARIAL: input bukan @lid → ok:false TANPA axios', async () => {
    useRealMode();
    const getSpy = vi.spyOn(axios, 'get').mockResolvedValue({ data: {} } as any);
    const client = new WahaClient({ session: 'default' });

    expect((await client.getLidLookupForLid('6288235780925@s.whatsapp.net')).ok).toBe(false);
    expect((await client.getLidLookupForLid('')).ok).toBe(false);
    expect(getSpy).not.toHaveBeenCalled();
  });

  it('ADVERSARIAL: HTTP error lookup lid → ok:false tanpa payload', async () => {
    useRealMode();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(axios, 'get').mockRejectedValue(
      Object.assign(new Error('Request failed with status code 404'), {
        response: { status: 404, data: { secret: 'SECRET-VALUE' } },
      })
    );
    const client = new WahaClient({ session: 'default' });

    const result = await client.getLidLookupForLid('65154721022180@lid');

    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain('SECRET');
  });

  it('mode mock: lookup phone → pn @c.us; lookup lid → lid apa adanya', async () => {
    useMockMode();
    const client = new WahaClient({ session: 'mock-lid' });

    expect(await client.getLidLookupForPhone('6288235780925')).toEqual({
      ok: true, lid: null, pn: '6288235780925@c.us',
    });
    expect(await client.getLidLookupForLid('65154721022180@lid')).toEqual({
      ok: true, lid: '65154721022180@lid', pn: null,
    });
  });
});
