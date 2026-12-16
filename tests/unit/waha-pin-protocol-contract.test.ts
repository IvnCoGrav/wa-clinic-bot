import { describe, it, expect, afterEach, vi } from 'vitest';
import axios from 'axios';
import { WahaClient } from '../../src/integrations/waha/client';

/**
 * Kontrak endpoint pinChat (#387, Fase A plan 2026-12-15).
 *
 * Klien aplikasi HANYA memilih endpoint HTTP `/pin` atau `/unpin` —
 * operasi protokol App State (`OP.SET` + `pinned`) adalah urusan WAHA/Baileys,
 * bukan klien. Test ini mengunci pemilihan endpoint itu lewat jalur HTTP
 * nyata (axios di-spy, tidak ada panggilan WAHA sungguhan) dengan mematikan
 * mode mock (`NODE_ENV` non-test + `WAHA_MOCK=false`) hanya di dalam file ini.
 * Perilaku `shouldMock` produksi tidak diubah.
 */
describe('WahaClient.pinChat — kontrak endpoint standar', () => {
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

  it('pin → POST /chats/{jid}/pin dan unpin → POST /chats/{jid}/unpin', async () => {
    process.env.NODE_ENV = 'development';
    process.env.WAHA_MOCK = 'false';
    const postSpy = vi.spyOn(axios, 'post').mockResolvedValue({ data: {} } as any);
    const client = new WahaClient({ session: 'default' });

    await client.pinChat('628123456789@s.whatsapp.net', true);
    await client.pinChat('628123456789@s.whatsapp.net', false);

    expect(postSpy).toHaveBeenCalledTimes(2);
    expect(String(postSpy.mock.calls[0][0])).toMatch(/\/api\/default\/chats\/.*\/pin$/);
    expect(String(postSpy.mock.calls[0][0])).not.toMatch(/unpin$/);
    expect(String(postSpy.mock.calls[1][0])).toMatch(/\/api\/default\/chats\/.*\/unpin$/);
  });

  it('@c.us diteruskan sebagai PN@c.us ter-encode (resolusi LID tanggung jawab overlay WAHA, bukan klien)', async () => {
    process.env.NODE_ENV = 'development';
    process.env.WAHA_MOCK = 'false';
    // resolvePrimaryJid untuk PN tidak boleh menyentuh jaringan; mock get
    // dipasang sebagai penjaga bila jalur itu berubah, agar test ini tidak
    // pernah melakukan panggilan WAHA sungguhan.
    const getSpy = vi.spyOn(axios, 'get').mockResolvedValue({ data: {} } as any);
    const postSpy = vi.spyOn(axios, 'post').mockResolvedValue({ data: {} } as any);
    const client = new WahaClient({ session: 'default' });

    await client.pinChat('6288235780925@c.us', true);
    await client.pinChat('6288235780925@c.us', false);

    expect(postSpy).toHaveBeenCalledTimes(2);
    expect(String(postSpy.mock.calls[0][0])).toContain('6288235780925%40c.us');
    expect(String(postSpy.mock.calls[0][0])).toMatch(/\/pin$/);
    expect(String(postSpy.mock.calls[1][0])).toContain('6288235780925%40c.us');
    expect(String(postSpy.mock.calls[1][0])).toMatch(/\/unpin$/);
    // Klien TIDAK mengklaim resolusi LID untuk input PN: URL klien tetap PN,
    // bukan @lid. Pemetaan PN→LID untuk index pin_v1 adalah kontrak overlay WAHA.
    expect(String(postSpy.mock.calls[0][0])).not.toContain('%40lid');
    expect(String(postSpy.mock.calls[1][0])).not.toContain('%40lid');
    void getSpy;
  });

  it('@lid yang tidak terpetakan oleh kontak WAHA diteruskan apa adanya untuk pin dan unpin', async () => {
    process.env.NODE_ENV = 'development';
    process.env.WAHA_MOCK = 'false';
    // resolvePrimaryJid(@lid) memanggil getPhoneNumberFromLid → axios.get.
    // Mock mengembalikan data kosong (tidak ada PN) TANPA jaringan nyata,
    // sehingga fallback klien adalah JID @lid asli apa adanya.
    const getSpy = vi.spyOn(axios, 'get').mockResolvedValue({ data: {} } as any);
    const postSpy = vi.spyOn(axios, 'post').mockResolvedValue({ data: {} } as any);
    const client = new WahaClient({ session: 'default' });

    await client.pinChat('65154721022180@lid', true);
    await client.pinChat('65154721022180@lid', false);

    // Bukti jalur resolusi memang lewat mock, bukan jaringan nyata.
    expect(getSpy).toHaveBeenCalled();
    expect(postSpy).toHaveBeenCalledTimes(2);
    expect(String(postSpy.mock.calls[0][0])).toContain('65154721022180%40lid');
    expect(String(postSpy.mock.calls[0][0])).toMatch(/\/pin$/);
    expect(String(postSpy.mock.calls[1][0])).toContain('65154721022180%40lid');
    expect(String(postSpy.mock.calls[1][0])).toMatch(/\/unpin$/);
  });

  it('ADVERSARIAL: HTTP 500 pada pin @lid → false, tidak melempar, URL tetap @lid ter-encode', async () => {
    process.env.NODE_ENV = 'development';
    process.env.WAHA_MOCK = 'false';
    vi.spyOn(axios, 'get').mockResolvedValue({ data: {} } as any);
    const postSpy = vi.spyOn(axios, 'post').mockRejectedValue(
      Object.assign(new Error('Request failed with status code 500'), { response: { status: 500 } })
    );
    const client = new WahaClient({ session: 'default' });

    const result = await client.pinChat('65154721022180@lid', true);

    expect(result).toBe(false);
    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(String(postSpy.mock.calls[0][0])).toContain('65154721022180%40lid');
    expect(String(postSpy.mock.calls[0][0])).toMatch(/\/pin$/);
  });

  it('pin gagal (WAHA menolak) → false, tidak melempar', async () => {
    process.env.NODE_ENV = 'development';
    process.env.WAHA_MOCK = 'false';
    vi.spyOn(axios, 'post').mockRejectedValue(new Error('Request failed with status code 500'));
    const client = new WahaClient({ session: 'default' });
    const result = await client.pinChat('628123456789@s.whatsapp.net', false);
    expect(result).toBe(false);
  });
});
