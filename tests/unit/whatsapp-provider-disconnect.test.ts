import { describe, it, expect, beforeEach, vi } from 'vitest';
import { wahaClient } from '../../src/integrations/waha/client';
import { whatsappProviderService } from '../../src/services/whatsapp-provider.service';

/**
 * Kontrak "Putuskan Koneksi WAHA" harus JUJUR.
 *
 * Sebelum perbaikan ini `disconnectSessionForTenant` mengabaikan hasil
 * `stopSession`/`deleteSession` lalu selalu mengembalikan pesan
 * "Session WAHA telah terputus", walaupun WAHA masih melaporkan WORKING.
 * Akibatnya dashboard menampilkan toast sukses lalu badge kembali hijau,
 * dan audit log mencatat disconnect yang tidak pernah terjadi.
 */
describe('whatsappProviderService.disconnectSessionForTenant — kontrak jujur', () => {
  const tenantId = 'default-tenant';

  beforeEach(() => {
    vi.restoreAllMocks();
    process.env.WAHA_SESSION = 'default';
  });

  it('WAHA masih WORKING setelah stop+delete → disconnected:false, tanpa klaim sukses', async () => {
    vi.spyOn(wahaClient, 'stopSession').mockResolvedValue(true);
    vi.spyOn(wahaClient, 'deleteSession').mockResolvedValue(true);
    vi.spyOn(wahaClient, 'getSessionStatus').mockResolvedValue('WORKING');

    const data = await whatsappProviderService.disconnectSessionForTenant(tenantId);

    expect(data.disconnected).toBe(false);
    expect(data.status).toBe('WORKING');
    // Pesan tidak boleh berbunyi "telah terputus" bila status masih aktif.
    expect(data.message).not.toMatch(/telah terputus/i);
    expect(data.message).toContain('WORKING');
  });

  it('status STOPPED → disconnected:true & terverifikasi', async () => {
    vi.spyOn(wahaClient, 'stopSession').mockResolvedValue(true);
    vi.spyOn(wahaClient, 'deleteSession').mockResolvedValue(true);
    vi.spyOn(wahaClient, 'getSessionStatus').mockResolvedValue('STOPPED');

    const data = await whatsappProviderService.disconnectSessionForTenant(tenantId);

    expect(data.disconnected).toBe(true);
    expect(data.verified).toBe(true);
    expect(data.status).toBe('STOPPED');
  });

  it('session benar-benar hilang (DISCONNECTED) → disconnected:true', async () => {
    vi.spyOn(wahaClient, 'stopSession').mockResolvedValue(true);
    vi.spyOn(wahaClient, 'deleteSession').mockResolvedValue(true);
    vi.spyOn(wahaClient, 'getSessionStatus').mockResolvedValue('DISCONNECTED');

    const data = await whatsappProviderService.disconnectSessionForTenant(tenantId);

    expect(data.disconnected).toBe(true);
    expect(data.verified).toBe(true);
  });

  it('ADVERSARIAL: SCAN_QR_CODE berarti session masih ada → disconnected:false', async () => {
    vi.spyOn(wahaClient, 'stopSession').mockResolvedValue(false);
    vi.spyOn(wahaClient, 'deleteSession').mockResolvedValue(false);
    vi.spyOn(wahaClient, 'getSessionStatus').mockResolvedValue('SCAN_QR_CODE');

    const data = await whatsappProviderService.disconnectSessionForTenant(tenantId);

    expect(data.disconnected).toBe(false);
    expect(data.status).toBe('SCAN_QR_CODE');
  });

  it('ADVERSARIAL: FAILED berarti session rusak tapi masih ada → jangan klaim terputus', async () => {
    vi.spyOn(wahaClient, 'stopSession').mockResolvedValue(false);
    vi.spyOn(wahaClient, 'deleteSession').mockResolvedValue(false);
    vi.spyOn(wahaClient, 'getSessionStatus').mockResolvedValue('FAILED');

    const data = await whatsappProviderService.disconnectSessionForTenant(tenantId);

    expect(data.disconnected).toBe(false);
    expect(data.message).toContain('FAILED');
  });

  it('ADVERSARIAL: WAHA tidak bisa dihubungi → verified:false dan pesan mengaku belum terverifikasi', async () => {
    vi.spyOn(wahaClient, 'stopSession').mockRejectedValue(new Error('ECONNREFUSED'));
    vi.spyOn(wahaClient, 'deleteSession').mockRejectedValue(new Error('ECONNREFUSED'));
    vi.spyOn(wahaClient, 'getSessionStatus').mockRejectedValue(new Error('ECONNREFUSED'));

    const data = await whatsappProviderService.disconnectSessionForTenant(tenantId);

    expect(data.disconnected).toBe(true);
    expect(data.verified).toBe(false);
    expect(data.message).toMatch(/tidak dapat diverifikasi/i);
  });

  it('ADVERSARIAL: stop/delete mengembalikan false tapi session sudah hilang → tetap sukses jujur', async () => {
    vi.spyOn(wahaClient, 'stopSession').mockResolvedValue(false);
    vi.spyOn(wahaClient, 'deleteSession').mockResolvedValue(false);
    vi.spyOn(wahaClient, 'getSessionStatus').mockResolvedValue('DISCONNECTED');

    const data = await whatsappProviderService.disconnectSessionForTenant(tenantId);

    expect(data.disconnected).toBe(true);
  });
});
