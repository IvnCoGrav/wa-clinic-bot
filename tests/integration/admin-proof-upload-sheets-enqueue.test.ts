import { describe, it, expect, beforeEach, vi } from 'vitest';
import { buildApp } from '../../src/app';
import { prisma } from '../../src/db/client';
import { auditService } from '../../src/services/audit.service';
import { sheetsSyncService } from '../../src/services/sheets/sheets-sync.service';
import { mediaService } from '../../src/services/media.service';

describe('Admin proof upload -> Sheets enqueue (PUT /api/admin/reservation/:id/proof)', () => {
  const app = buildApp();
  const ADMIN_KEY = 'test_admin_key_proof_enqueue';

  beforeEach(() => {
    vi.restoreAllMocks();
    process.env.ADMIN_API_KEY = ADMIN_KEY;
    vi.spyOn(auditService, 'logAdminAction').mockResolvedValue({} as any);
    vi.spyOn(mediaService, 'resizeImageToMax').mockResolvedValue(Buffer.from('resized'));
    vi.spyOn(mediaService, 'savePaymentProof').mockResolvedValue({
      hdPath: '/tmp/proof.jpg',
      hdUrl: '/media/payment-proofs/default-tenant/proof.jpg',
      sizeBytes: 10,
    } as any);
  });

  it('status completed -> enqueue Sheets terpanggil', async () => {
    const enqueueSpy = vi.spyOn(sheetsSyncService, 'enqueue').mockResolvedValue({} as any);
    (prisma.reservation.findFirst as any).mockResolvedValue({
      id: 'res-proof-1',
      tenant_id: 'default-tenant',
      status: 'completed',
      proof_url: null,
    });
    (prisma.reservation.update as any).mockResolvedValue({
      id: 'res-proof-1',
      tenant_id: 'default-tenant',
      status: 'completed',
      proof_url: '/media/payment-proofs/default-tenant/proof.jpg',
    });

    const res = await app.inject({
      method: 'PUT',
      url: '/api/admin/reservation/res-proof-1/proof',
      headers: { 'x-api-key': ADMIN_KEY },
      payload: { imageB64: 'data:image/jpeg;base64,QUJD', mimeType: 'image/jpeg', fileName: 'proof.jpg' },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    await vi.waitFor(() => {
      expect(enqueueSpy).toHaveBeenCalledWith('res-proof-1', 'default-tenant');
    });
  });

  it('status confirmed -> tidak enqueue Sheets', async () => {
    const enqueueSpy = vi.spyOn(sheetsSyncService, 'enqueue').mockResolvedValue({} as any);
    (prisma.reservation.findFirst as any).mockResolvedValue({
      id: 'res-proof-2',
      tenant_id: 'default-tenant',
      status: 'confirmed',
      proof_url: null,
    });
    (prisma.reservation.update as any).mockResolvedValue({
      id: 'res-proof-2',
      tenant_id: 'default-tenant',
      status: 'confirmed',
      proof_url: '/media/payment-proofs/default-tenant/proof.jpg',
    });

    const res = await app.inject({
      method: 'PUT',
      url: '/api/admin/reservation/res-proof-2/proof',
      headers: { 'x-api-key': ADMIN_KEY },
      payload: { imageB64: 'data:image/jpeg;base64,QUJD', mimeType: 'image/jpeg', fileName: 'proof.jpg' },
    });

    expect(res.statusCode).toBe(200);
    // Flush microtask dynamic import; tidak ada enqueue yang boleh muncul.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(enqueueSpy).not.toHaveBeenCalled();
  });

  it('status completed + remove proof -> tetap enqueue Sheets (refresh)', async () => {
    const enqueueSpy = vi.spyOn(sheetsSyncService, 'enqueue').mockResolvedValue({} as any);
    (prisma.reservation.findFirst as any).mockResolvedValue({
      id: 'res-proof-3',
      tenant_id: 'default-tenant',
      status: 'completed',
      proof_url: '/media/payment-proofs/default-tenant/old.jpg',
    });
    (prisma.reservation.update as any).mockResolvedValue({
      id: 'res-proof-3',
      tenant_id: 'default-tenant',
      status: 'completed',
      proof_url: null,
    });

    const res = await app.inject({
      method: 'PUT',
      url: '/api/admin/reservation/res-proof-3/proof',
      headers: { 'x-api-key': ADMIN_KEY },
      payload: { remove: true },
    });

    expect(res.statusCode).toBe(200);
    await vi.waitFor(() => {
      expect(enqueueSpy).toHaveBeenCalledWith('res-proof-3', 'default-tenant');
    });
  });
});
