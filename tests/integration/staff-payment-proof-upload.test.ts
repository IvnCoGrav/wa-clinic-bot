import { describe, it, expect, beforeEach, vi } from 'vitest';
import { buildApp } from '../../src/app';
import { prisma } from '../../src/db/client';
import { StaffAuthService } from '../../src/services/staff-auth.service';
import * as staffPaymentProofService from '../../src/services/staff-payment-proof.service';

describe('POST /api/staff/reservations/:id/payment-proof', () => {
  const app = buildApp();

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('menolak bila belum ada catatan pembayaran (TAGIH_DI_TEMPAT)', async () => {
    vi.spyOn(StaffAuthService, 'validateSession').mockResolvedValue({ staff: { id: 's1', name: 'Bidan', role: 'therapist', tenant_id: 'default-tenant' } } as any);
    (prisma.reservation.findUnique as any).mockResolvedValue({
      id: 'res-1', tenant_id: 'default-tenant', assigned_staff_id: 's1', status: 'completed',
      purchase_occurred_at: null, payment_verified_at: null, proof_url: null,
    });

    const res = await app.inject({
      method: 'POST',
      url: '/api/staff/reservations/res-1/payment-proof',
      headers: { cookie: 'staff_session=test' },
      payload: { proofImageB64: 'data:image/jpeg;base64,AAAA' },
    });

    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(false);
  });

  it('menerima unggah bukti susulan pada reservasi LUNAS_TERVERIFIKASI (tanpa ubah kolom kasir)', async () => {
    vi.spyOn(StaffAuthService, 'validateSession').mockResolvedValue({ staff: { id: 's1', name: 'Bidan', role: 'therapist', tenant_id: 'default-tenant' } } as any);
    vi.spyOn(staffPaymentProofService, 'attachStaffPaymentProof').mockResolvedValue({
      success: true,
      data: { reservationId: 'res-1', proofUrl: '/media/payment-proofs/x.jpg', paymentStatus: 'LUNAS' },
    } as any);

    const res = await app.inject({
      method: 'POST',
      url: '/api/staff/reservations/res-1/payment-proof',
      headers: { cookie: 'staff_session=test' },
      payload: { proofImageB64: 'data:image/jpeg;base64,AAAA' },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.data.paymentStatus).toBe('LUNAS');
  });
});
