import { describe, expect, it, vi, beforeEach } from 'vitest';
import { buildApp } from '../../src/app';
import { prisma } from '../../src/db/client';
import { loyaltyService } from '../../src/services/loyalty.service';
import { reservationLifecycleService } from '../../src/services/reservation-lifecycle.service';
import { followUpService } from '../../src/services/follow-up.service';
import { sheetsSyncService } from '../../src/services/sheets/sheets-sync.service';
import { auditService } from '../../src/services/audit.service';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';

const ADMIN_KEY = 'test_admin_key_bulk_complete';

describe('[AG] Fase 2 completion tanpa booking_date: confirm loyalty tetap jalan', () => {
  beforeEach(() => {
    process.env.ADMIN_API_KEY = ADMIN_KEY;
    vi.restoreAllMocks();
  });

  it('lifecycle null-date: confirm dipanggil, efek follow-up/sheets TIDAK jalan', async () => {
    const confirm = vi.spyOn(loyaltyService, 'confirmLoyaltyForReservation').mockResolvedValue(undefined as any);
    const followUps = vi.spyOn(followUpService, 'createReservationFollowUps').mockResolvedValue(undefined as any);
    const nextFu = vi.spyOn(followUpService, 'createNextTreatmentFollowUps').mockResolvedValue(undefined as any);
    const sheets = vi.spyOn(sheetsSyncService, 'enqueue').mockResolvedValue(undefined as any);

    await reservationLifecycleService.onReservationCompleted({
      customerId: 'cust-1',
      reservationId: 'res-nodate',
      bookingDate: null,
      treatmentCategory: 'BABY',
      tenantId: DEFAULT_TENANT_ID,
    });

    expect(confirm).toHaveBeenCalledWith(DEFAULT_TENANT_ID, 'res-nodate');
    expect(followUps).not.toHaveBeenCalled();
    expect(nextFu).not.toHaveBeenCalled();
    expect(sheets).not.toHaveBeenCalled();
  });

  it('lifecycle dengan tanggal: confirm tetap jalan DAN follow-up jalan seperti sebelumnya', async () => {
    const confirm = vi.spyOn(loyaltyService, 'confirmLoyaltyForReservation').mockResolvedValue(undefined as any);
    const followUps = vi.spyOn(followUpService, 'createReservationFollowUps').mockResolvedValue(undefined as any);
    const nextFu = vi.spyOn(followUpService, 'createNextTreatmentFollowUps').mockResolvedValue(undefined as any);
    vi.spyOn(sheetsSyncService, 'enqueue').mockResolvedValue(undefined as any);
    vi.mocked(prisma.conversation.findFirst).mockResolvedValue(null as any);
    vi.mocked(prisma.reservation.findUnique).mockResolvedValue(null as any);

    await reservationLifecycleService.onReservationCompleted({
      customerId: 'cust-1',
      reservationId: 'res-dated',
      bookingDate: new Date('2026-12-01T02:00:00Z'),
      treatmentCategory: 'BABY',
      tenantId: DEFAULT_TENANT_ID,
    });

    expect(confirm).toHaveBeenCalledWith(DEFAULT_TENANT_ID, 'res-dated');
    expect(followUps).toHaveBeenCalledTimes(1);
    expect(nextFu).toHaveBeenCalledTimes(1);
  });

  it('confirm: metadata pct tanpa ledger aktif TIDAK dibuatkan klaim baru senyap (hanya warn)', async () => {
    const claimSpy = vi.spyOn(loyaltyService, 'claimLoyaltyForReservation').mockResolvedValue({ ok: true } as any);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    (prisma as any).loyaltyRedemption = {
      updateMany: vi.fn(async () => ({ count: 0 })),
      findFirst: vi.fn(async () => null),
    };
    vi.mocked(prisma.reservation.findFirst).mockResolvedValue({
      id: 'res-legacy',
      customer_id: 'cust-1',
      purchase_value: 200000,
      loyalty_discount_pct: 20,
      loyalty_redemption_type: 'milestone',
    } as any);

    await loyaltyService.confirmLoyaltyForReservation(DEFAULT_TENANT_ID, 'res-legacy');

    expect(claimSpy).not.toHaveBeenCalled();
    expect(warnSpy.mock.calls.some((c) => String(c[0]).includes('tanpa ledger aktif'))).toBe(true);
  });

  it('route PATCH /complete tanpa booking_date: lifecycle dipanggil dengan bookingDate null', async () => {
    vi.mocked(prisma.reservation.findFirst).mockResolvedValueOnce({
      id: 'res-complete-nodate',
      tenant_id: DEFAULT_TENANT_ID,
      customer_id: 'cust-1',
      status: 'confirmed',
      booking_date: null,
      treatment_category: 'BABY',
      assigned_staff_id: 'staff-1',
    } as any);
    vi.mocked(prisma.reservation.update).mockResolvedValueOnce({
      id: 'res-complete-nodate',
      status: 'completed',
      tenant_id: DEFAULT_TENANT_ID,
      customer_id: 'cust-1',
    } as any);
    vi.mocked(prisma.conversation.findFirst).mockResolvedValue(null as any);
    const lifecycle = vi.spyOn(reservationLifecycleService, 'onReservationCompleted').mockResolvedValue(undefined as any);
    vi.spyOn(auditService, 'logAdminAction').mockResolvedValue(undefined as any);

    const app = buildApp();
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/admin/reservation/res-complete-nodate/complete',
      headers: { 'x-api-key': ADMIN_KEY, 'content-type': 'application/json' },
      payload: {},
    });

    expect(res.statusCode).toBe(200);
    expect(lifecycle).toHaveBeenCalledWith(expect.objectContaining({ reservationId: 'res-complete-nodate', bookingDate: null }));
  });

  it('route PATCH dispatch-crud status completed tanpa booking_date: lifecycle tetap dipanggil (bookingDate null)', async () => {
    const existing: any = {
      id: 'res-edit-nodate',
      tenant_id: DEFAULT_TENANT_ID,
      customer_id: 'cust-1',
      status: 'confirmed',
      booking_date: null,
      treatment_category: 'BABY',
      treatment_detail: 'Pijat Bayi',
      assigned_staff_id: 'staff-1',
      assigned_staff: null,
      purchase_value: 200000,
      discount_amount: null,
      raw_text: '[Admin Manual] BABY: Pijat Bayi',
      google_calendar_event_id: null,
      customer: { id: 'cust-1', name: 'Bunda Uji', phone: '6281234567890', children: [] },
    };
    const updated: any = { ...existing, status: 'completed' };
    vi.mocked(prisma.reservation.findFirst)
      .mockResolvedValueOnce(existing)
      .mockResolvedValueOnce(updated);
    vi.mocked(prisma.reservation.update).mockResolvedValueOnce(updated);
    const lifecycle = vi.spyOn(reservationLifecycleService, 'onReservationCompleted').mockResolvedValue(undefined as any);
    vi.spyOn(auditService, 'logAdminAction').mockResolvedValue(undefined as any);

    const app = buildApp();
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/admin/reservation/res-edit-nodate',
      headers: { 'x-api-key': ADMIN_KEY, 'content-type': 'application/json' },
      payload: { status: 'completed' },
    });

    expect(res.statusCode).toBe(200);
    expect(lifecycle).toHaveBeenCalledWith(expect.objectContaining({ reservationId: 'res-edit-nodate', bookingDate: null }));
  });
});
