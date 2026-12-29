import { describe, it, expect, beforeEach, vi } from 'vitest';
import { prisma } from '../../src/db/client';
import { StaffReservationService } from '../../src/services/staff-reservation.service';
import { reservationStatusService } from '../../src/services/reservation-status.service';

describe('completeTask payment gate (Fase 2)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  const base = {
    reservationId: 'res-gate-1',
    staffId: 'staff-1',
    tenantId: 'default-tenant',
    staffName: 'Bidan A',
  };

  function mockRes(overrides: any = {}) {
    (prisma.reservation.findUnique as any).mockResolvedValue({
      id: 'res-gate-1',
      tenant_id: 'default-tenant',
      customer_id: 'cust-1',
      status: 'confirmed',
      assigned_staff_id: 'staff-1',
      booking_date: new Date('2026-11-10T03:00:00Z'),
      purchase_occurred_at: null,
      payment_verified_at: null,
      proof_url: null,
      payment_method: null,
      receipt_amount: null,
      receipt_reference: null,
      ...overrides,
    });
  }

  it('unpaid ditolak', async () => {
    mockRes();
    const res = await StaffReservationService.completeTask(base);
    expect(res.success).toBe(false);
    expect(res.requiresPayment).toBe(true);
    expect(res.paymentStatus).toBe('TAGIH_DI_TEMPAT');
  });

  it('bukti pending (PERLU_VERIFIKASI, proof ada) boleh selesai', async () => {
    mockRes({ proof_url: '/media/payment-proofs/x.jpg', payment_method: 'Transfer BCA' });
    vi.spyOn(reservationStatusService, 'applyTransition').mockResolvedValue({ ok: true, reservation: { id: 'res-gate-1', status: 'completed' } } as any);
    const res = await StaffReservationService.completeTask(base);
    expect(res.success).toBe(true);
  });

  it('legacy anomaly (purchase_occurred_at ada, tanpa bukti, belum verified) ditolak tanpa forceUnpaid', async () => {
    mockRes({ purchase_occurred_at: new Date('2026-11-01T00:00:00Z'), proof_url: null });
    const res = await StaffReservationService.completeTask(base);
    expect(res.success).toBe(false);
    expect(res.requiresPayment).toBe(false);
    expect(res.paymentStatus).toBe('PERLU_VERIFIKASI');
  });

  it('legacy anomaly boleh selesai dengan forceUnpaid dan mencatat audit', async () => {
    mockRes({ purchase_occurred_at: new Date('2026-11-01T00:00:00Z'), proof_url: null });
    vi.spyOn(reservationStatusService, 'applyTransition').mockResolvedValue({ ok: true, reservation: { id: 'res-gate-1', status: 'completed' } } as any);
    const auditMod = await import('../../src/services/audit.service');
    const auditSpy = vi.spyOn(auditMod.auditService, 'logAdminAction').mockResolvedValue({} as any);
    const res = await StaffReservationService.completeTask({ ...base, forceUnpaid: true });
    expect(res.success).toBe(true);
    expect(auditSpy).toHaveBeenCalled();
    const payload = (auditSpy.mock.calls[0][0] as any).payload;
    expect(payload.legacyPaymentAnomaly).toBe(true);
    expect(payload.forcedUnpaid).toBe(true);
  });

  it('verified lunas lolos', async () => {
    mockRes({ purchase_occurred_at: new Date('2026-11-10T01:00:00Z'), payment_verified_at: new Date('2026-11-10T01:05:00Z') });
    vi.spyOn(reservationStatusService, 'applyTransition').mockResolvedValue({ ok: true, reservation: { id: 'res-gate-1', status: 'completed' } } as any);
    const res = await StaffReservationService.completeTask(base);
    expect(res.success).toBe(true);
  });
});
