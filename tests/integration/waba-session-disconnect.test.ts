import { describe, it, expect, beforeEach, vi } from 'vitest';
import { buildApp } from '../../src/app';
import { resetGateway } from '../../src/integrations/whatsapp/factory';
import { wahaClient } from '../../src/integrations/waha/client';
import { auditService } from '../../src/services/audit.service';

vi.mock('../../src/integrations/waha/client', () => ({
  wahaClient: {
    getSessionStatus: vi.fn(),
    stopSession: vi.fn(),
    deleteSession: vi.fn(),
  },
}));

/**
 * Gerbang HTTP: "Putuskan Koneksi" hanya boleh dibalas sukses bila WAHA
 * benar-benar tidak lagi melaporkan session aktif. Kegagalan harus terlihat
 * sebagai 502 + audit *_FAILED, bukan sukses palsu.
 */
describe('POST /api/admin/whatsapp-provider/session/disconnect — gerbang jujur', () => {
  const app = buildApp();
  const headers = { 'x-api-key': 'test_admin_key_999' };

  beforeEach(() => {
    vi.restoreAllMocks();
    resetGateway();
    process.env.ADMIN_API_KEY = 'test_admin_key_999';
    process.env.WAHA_SESSION = 'default';
    vi.mocked(wahaClient.stopSession).mockResolvedValue(true);
    vi.mocked(wahaClient.deleteSession).mockResolvedValue(true);
    vi.mocked(wahaClient.getSessionStatus).mockResolvedValue('DISCONNECTED');
  });

  it('200 + audit WAHA_SESSION_DISCONNECT hanya saat session benar-benar hilang', async () => {
    const audit = vi.spyOn(auditService, 'logAdminAction').mockResolvedValue(undefined);

    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/whatsapp-provider/session/disconnect',
      headers,
      payload: {},
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.data.disconnected).toBe(true);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'WAHA_SESSION_DISCONNECT' })
    );
  });

  it('ADVERSARIAL: WAHA masih WORKING → 502, success:false, audit _FAILED (bukan audit sukses)', async () => {
    vi.mocked(wahaClient.getSessionStatus).mockResolvedValue('WORKING');
    const audit = vi.spyOn(auditService, 'logAdminAction').mockResolvedValue(undefined);

    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/whatsapp-provider/session/disconnect',
      headers,
      payload: {},
    });

    expect(res.statusCode).toBe(502);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(false);
    expect(body.data.disconnected).toBe(false);
    expect(body.error).toContain('WORKING');
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'WAHA_SESSION_DISCONNECT_FAILED' })
    );
    expect(audit).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: 'WAHA_SESSION_DISCONNECT' })
    );
  });

  it('ADVERSARIAL: WAHA mati total → 200 verified:false (perintah terkirim, status belum pasti)', async () => {
    vi.mocked(wahaClient.stopSession).mockRejectedValue(new Error('ECONNREFUSED'));
    vi.mocked(wahaClient.deleteSession).mockRejectedValue(new Error('ECONNREFUSED'));
    vi.mocked(wahaClient.getSessionStatus).mockRejectedValue(new Error('ECONNREFUSED'));
    const audit = vi.spyOn(auditService, 'logAdminAction').mockResolvedValue(undefined);

    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/whatsapp-provider/session/disconnect',
      headers,
      payload: {},
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.data.verified).toBe(false);
    expect(body.message).toMatch(/tidak dapat diverifikasi/i);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'WAHA_SESSION_DISCONNECT',
        payload: expect.objectContaining({ verified: false }),
      })
    );
  });
});
