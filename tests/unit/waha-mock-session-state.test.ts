import { describe, it, expect, beforeEach } from 'vitest';
import { WahaClient } from '../../src/integrations/waha/client';

/**
 * Kontrak mock WAHA (WAHA_MOCK=true / NODE_ENV=test).
 *
 * Sebelum perbaikan ini mock mengembalikan `WORKING` untuk SEMUA pertanyaan
 * status dan `stop`/`delete` tidak mengubah apa pun, sehingga tombol
 * "Putuskan Koneksi" di dashboard lokal selalu tampak gagal (badge kembali
 * hijau). Mock WAJIB meniru mesin status WAHA: start → WORKING,
 * stop → STOPPED, delete → DISCONNECTED.
 */
describe('WahaClient mock — mesin status session', () => {
  beforeEach(() => {
    process.env.WAHA_MOCK = 'true';
  });

  it('default tetap WORKING agar alur dev (kirim pesan) tidak rusak', async () => {
    const client = new WahaClient({ session: 'mock-default' });
    expect(await client.getSessionStatus('mock-default')).toBe('WORKING');
  });

  it('stopSession menurunkan status ke STOPPED, bukan tetap WORKING', async () => {
    const client = new WahaClient({ session: 'mock-stop' });
    await client.startSession('mock-stop');

    expect(await client.stopSession('mock-stop')).toBe(true);
    expect(await client.getSessionStatus('mock-stop')).toBe('STOPPED');
    // Session yang STOPPED masih ada (belum logout penuh).
    expect(await client.getSession('mock-stop')).not.toBeNull();
  });

  it('disconnect penuh (stop lalu delete) menghasilkan DISCONNECTED', async () => {
    const client = new WahaClient({ session: 'mock-disconnect' });
    await client.stopSession('mock-disconnect');
    await client.deleteSession('mock-disconnect');

    expect(await client.getSessionStatus('mock-disconnect')).toBe('DISCONNECTED');
    // Session yang sudah dihapus tidak boleh diklaim ada — startSessionForTenant
    // bergantung pada sinyal ini untuk membuat ulang session.
    expect(await client.getSession('mock-disconnect')).toBeNull();
  });

  it('start setelah delete mengembalikan session ke WORKING', async () => {
    const client = new WahaClient({ session: 'mock-restart' });
    await client.deleteSession('mock-restart');
    expect(await client.getSessionStatus('mock-restart')).toBe('DISCONNECTED');

    expect(await client.startSession('mock-restart')).toBe('WORKING');
    expect(await client.getSessionStatus('mock-restart')).toBe('WORKING');
  });

  it('ADVERSARIAL: status tiap session terisolasi (tenant lain tidak ikut putus)', async () => {
    const client = new WahaClient({ session: 'tenant-a' });
    await client.stopSession('tenant-a');

    expect(await client.getSessionStatus('tenant-a')).toBe('STOPPED');
    expect(await client.getSessionStatus('tenant-b')).toBe('WORKING');
  });

  it('ADVERSARIAL: tanpa argumen memakai session milik client, bukan session acak', async () => {
    const client = new WahaClient({ session: 'tenant-x' });
    await client.deleteSession();

    expect(await client.getSessionStatus()).toBe('DISCONNECTED');
    expect(await client.getSessionStatus('lain')).toBe('WORKING');
  });

  it('ADVERSARIAL: createSession menandai session baru belum tersambung', async () => {
    const client = new WahaClient({ session: 'mock-created' });
    expect(await client.createSession('mock-created')).toBe('CREATED');
    expect(await client.getSessionStatus('mock-created')).toBe('STOPPED');
  });
});
