import { describe, it, expect, beforeEach, vi } from 'vitest';
import { buildApp } from '../../src/app';
import { prisma } from '../../src/db/client';
import { auditService } from '../../src/services/audit.service';

describe('POST /api/admin/reservation/:id/unmark-legacy-payment', () => {
  const app = buildApp();
  const ADMIN_KEY = 'test_admin_key_unmark';

  beforeEach(() => {
    vi.restoreAllMocks();
    process.env.ADMIN_API_KEY = ADMIN_KEY;
  });

  it('menolak bila reason terlalu pendek', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/reservation/res-1/unmark-legacy-payment',
      headers: { 'x-api-key': ADMIN_KEY },
      payload: { reason: 'x' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('menolak bila sudah verified', async () => {
    (prisma.reservation.findFirst as any).mockResolvedValue({
      id: 'res-1', purchase_occurred_at: new Date(), payment_verified_at: new Date(), proof_url: null,
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/reservation/res-1/unmark-legacy-payment',
      headers: { 'x-api-key': ADMIN_KEY },
      payload: { reason: 'data lama salah' },
    });
    expect(res.statusCode).toBe(409);
  });

  it('menolak bila ada proof_url', async () => {
    (prisma.reservation.findFirst as any).mockResolvedValue({
      id: 'res-1', purchase_occurred_at: new Date(), payment_verified_at: null, proof_url: 'https://x/proof.jpg', receipt_reference: null, receipt_amount: null,
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/reservation/res-1/unmark-legacy-payment',
      headers: { 'x-api-key': ADMIN_KEY },
      payload: { reason: 'data lama salah' },
    });
    expect(res.statusCode).toBe(409);
  });

  it('menolak bila ada receipt_reference/receipt_amount (bukti pembayaran)', async () => {
    (prisma.reservation.findFirst as any).mockResolvedValue({
      id: 'res-1', purchase_occurred_at: new Date(), payment_verified_at: null, proof_url: null, receipt_reference: 'REF-123', receipt_amount: 150000,
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/reservation/res-1/unmark-legacy-payment',
      headers: { 'x-api-key': ADMIN_KEY },
      payload: { reason: 'data lama salah' },
    });
    expect(res.statusCode).toBe(409);
  });

  it('berhasil unmark legacy anomaly tanpa bukti', async () => {
    const occurred = new Date('2026-11-01T00:00:00Z');
    (prisma.reservation.findFirst as any).mockResolvedValue({
      id: 'res-1', purchase_occurred_at: occurred, payment_verified_at: null, proof_url: null, receipt_reference: null, receipt_amount: null,
    });
    (prisma.reservation.updateMany as any).mockResolvedValue({ count: 1 });
    const auditSpy = vi.spyOn(auditService, 'logAdminAction').mockResolvedValue({} as any);

    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/reservation/res-1/unmark-legacy-payment',
      headers: { 'x-api-key': ADMIN_KEY },
      payload: { reason: 'belum bayar, data lama tercemar' },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    const updateArg = (prisma.reservation.updateMany as any).mock.calls[0][0];
    expect(updateArg.where).toEqual(expect.objectContaining({ id: 'res-1', payment_verified_at: null }));
    expect(updateArg.where.tenant_id).toBeTruthy();
    expect(updateArg.data.purchase_occurred_at).toBeNull();
    expect(updateArg.data.payment_verified_at).toBeUndefined();
    expect(auditSpy).toHaveBeenCalledWith(expect.objectContaining({ action: 'ADMIN_UNMARK_LEGACY_PAYMENT' }));
  });
});
