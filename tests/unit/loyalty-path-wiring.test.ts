import { describe, expect, it, vi, beforeEach } from 'vitest';
import { buildApp } from '../../src/app';
import { prisma } from '../../src/db/client';
import { reservationCoreService } from '../../src/services/reservation-core.service';
import { loyaltyService } from '../../src/services/loyalty.service';
import { reservationSeriesService } from '../../src/services/reservation-series.service';
import { auditService } from '../../src/services/audit.service';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';

vi.mock('../../src/services/reservation-lifecycle.service', () => ({
  reservationLifecycleService: {
    onReservationCreated: vi.fn().mockResolvedValue(undefined),
    onReservationCompleted: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock('../../src/services/follow-up.service', () => ({
  followUpService: {
    createReservationFollowUps: vi.fn().mockResolvedValue(undefined),
    onReservationRescheduled: vi.fn().mockResolvedValue(undefined),
    onReservationCancelled: vi.fn().mockResolvedValue(undefined),
  },
}));

import { reservationLifecycleService } from '../../src/services/reservation-lifecycle.service';
import { followUpService } from '../../src/services/follow-up.service';
import { followUpLifecycleService } from '../../src/services/follow-up-lifecycle.service';

const ADMIN_KEY = 'test_admin_key_bulk_complete';
const SLOT = new Date('2026-09-09T02:30:00.000Z');

const baseParams = {
  tenantId: DEFAULT_TENANT_ID,
  customerId: 'cust-1',
  chatId: '6281@c.us',
  treatmentCategory: 'BABY' as const,
  treatmentDetail: 'Pijat Bayi Ceria',
  source: 'ADMIN_PANEL' as const,
  bookingDate: SLOT,
};

describe('[AG] Fase 2 wiring jalur: saveReservation modes', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('created: applyAuto dipanggil (recomputePending=false, trigger booking) dan updatedReservation dipakai', async () => {
    vi.mocked(prisma.reservation.findMany).mockResolvedValue([]);
    vi.mocked(prisma.reservation.create).mockResolvedValue({
      id: 'new-1', status: 'confirmed', treatment_detail: 'Pijat Bayi Ceria',
    } as any);
    const auto = vi.spyOn(loyaltyService, 'applyAutoLoyaltyForReservation').mockResolvedValue({
      applied: true, reason: 'applied', reservation: { id: 'new-1', status: 'confirmed', loyalty_discount_pct: 30, discount_amount: 30000 },
    } as any);

    const res = await reservationCoreService.saveReservation({ ...baseParams, purchaseValue: 100000, discountAmount: 5000 });

    expect(auto).toHaveBeenCalledWith({
      tenantId: DEFAULT_TENANT_ID,
      reservationId: 'new-1',
      manualDiscountAmount: 5000,
      recomputePending: false,
      trigger: 'booking',
    });
    expect((res.reservation as any).loyalty_discount_pct).toBe(30);
  });

  it('merged (BOT): applyAuto dipanggil dengan recomputePending=true', async () => {
    vi.mocked(prisma.reservation.findMany).mockResolvedValue([
      { id: 'existing-1', booking_date: SLOT, duration_minutes: 60, treatment_category: 'BABY', treatment_detail: 'Pijat Bayi Ceria', purchase_value: 160000, assigned_staff_id: null },
    ] as any);
    vi.mocked(prisma.reservation.update).mockResolvedValue({ id: 'existing-1', status: 'confirmed' } as any);
    const auto = vi.spyOn(loyaltyService, 'applyAutoLoyaltyForReservation').mockResolvedValue({ applied: false, reason: 'disabled' } as any);

    await reservationCoreService.saveReservation({ ...baseParams, source: 'BOT' });

    expect(auto).toHaveBeenCalledWith(expect.objectContaining({
      reservationId: 'existing-1', recomputePending: true, trigger: 'booking', manualDiscountAmount: undefined,
    }));
  });

  it('reactivated (request_id cancelled): applyAuto dipanggil recomputePending=true', async () => {
    vi.mocked(prisma.reservation.findFirst).mockResolvedValue({
      id: 're-1', status: 'cancelled', booking_date: SLOT,
    } as any);
    vi.mocked(prisma.reservation.update).mockResolvedValue({ id: 're-1', status: 'confirmed' } as any);
    const auto = vi.spyOn(loyaltyService, 'applyAutoLoyaltyForReservation').mockResolvedValue({ applied: false, reason: 'disabled' } as any);

    await reservationCoreService.saveReservation({ ...baseParams, source: 'WEBHOOK', requestId: 'req-re-1' });

    expect(auto).toHaveBeenCalledWith(expect.objectContaining({ reservationId: 're-1', recomputePending: true, trigger: 'booking' }));
  });

  it('idempotent (request_id aktif): applyAuto TIDAK dipanggil', async () => {
    vi.mocked(prisma.reservation.findFirst).mockResolvedValue({
      id: 'idem-1', status: 'confirmed', booking_date: SLOT,
    } as any);
    const auto = vi.spyOn(loyaltyService, 'applyAutoLoyaltyForReservation').mockResolvedValue({ applied: false, reason: 'disabled' } as any);

    const res = await reservationCoreService.saveReservation({ ...baseParams, source: 'WEBHOOK', requestId: 'req-idem-1' });

    expect(res.isNew).toBe(false);
    expect(res.reservation.id).toBe('idem-1');
    expect(auto).not.toHaveBeenCalled();
  });
});

describe('[AG] Fase 2 wiring jalur: route admin dispatch-crud', () => {
  beforeEach(() => {
    process.env.ADMIN_API_KEY = ADMIN_KEY;
    vi.restoreAllMocks();
  });

  function setupDispatchPatch(existing: any) {
    const updated: any = { ...existing, status: existing.status };
    vi.mocked(prisma.reservation.findFirst)
      .mockResolvedValueOnce(existing)
      .mockResolvedValueOnce(updated);
    const updateSpy = vi.mocked(prisma.reservation.update).mockResolvedValue(updated);
    vi.spyOn(auditService, 'logAdminAction').mockResolvedValue(undefined as any);
    return { updated, updateSpy };
  }

  const existingHold: any = {
    id: 'res-hold-1',
    tenant_id: DEFAULT_TENANT_ID,
    customer_id: 'cust-1',
    status: 'hold',
    booking_date: new Date('2026-12-20T02:00:00Z'),
    treatment_category: 'BABY',
    treatment_detail: 'Pijat Bayi',
    assigned_staff_id: null,
    purchase_value: 200000,
    discount_amount: null,
    raw_text: '[HOLD] Pijat Bayi',
    google_calendar_event_id: 'evt-existing',
    customer: { id: 'cust-1', name: 'Bunda Uji', phone: '6281234567890', children: [] },
  };

  it('body loyaltyDiscountPct diabaikan: TIDAK ada claim by body, updateData bersih dari field loyalty', async () => {
    const { updateSpy } = setupDispatchPatch({ ...existingHold, status: 'confirmed' });
    const claim = vi.spyOn(loyaltyService, 'claimLoyaltyForReservation').mockResolvedValue({ ok: true } as any);

    const app = buildApp();
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/admin/reservation/res-hold-1',
      headers: { 'x-api-key': ADMIN_KEY, 'content-type': 'application/json' },
      payload: { loyaltyDiscountPct: 30, loyaltyRedemptionType: 'birthday' },
    });

    expect(res.statusCode).toBe(200);
    expect(claim).not.toHaveBeenCalled();
    const updateData = (updateSpy.mock.calls[0][0] as any).data;
    expect(updateData.loyalty_discount_pct).toBeUndefined();
    expect(updateData.loyalty_redemption_type).toBeUndefined();
  });

  it('hold -> confirmed: applyAuto recomputePending trigger update', async () => {
    setupDispatchPatch(existingHold);
    const auto = vi.spyOn(loyaltyService, 'applyAutoLoyaltyForReservation').mockResolvedValue({ applied: false, reason: 'disabled' } as any);

    const app = buildApp();
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/admin/reservation/res-hold-1',
      headers: { 'x-api-key': ADMIN_KEY, 'content-type': 'application/json' },
      payload: { status: 'confirmed' },
    });

    expect(res.statusCode).toBe(200);
    expect(auto).toHaveBeenCalledWith(expect.objectContaining({
      reservationId: 'res-hold-1', recomputePending: true, trigger: 'update',
    }));
  });
});

describe('[AG] Fase 2 wiring jalur: reservation series', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('createSeries: applyAuto per sesi dengan manual = discount_amount sesi', async () => {
    const day = 24 * 3600 * 1000;
    const d1 = new Date(Date.now() + 7 * day);
    const d2 = new Date(Date.now() + 14 * day);
    const tx: any = {
      reservationSeries: {
        create: vi.fn(async ({ data }: any) => ({ id: 'series-1', created_at: new Date(), ...data })),
      },
      reservation: {
        findMany: vi.fn(async () => []),
        count: vi.fn(async () => 0),
        create: vi.fn(async ({ data }: any) => ({ id: `res-${data.session_number}`, ...data })),
      },
      reservationItem: { create: vi.fn(async () => ({})) },
    };
    vi.spyOn(prisma, '$transaction').mockImplementation(async (cb: any) => cb(tx));
    vi.mocked(prisma.reservation.findUnique).mockResolvedValue(null as any);
    vi.mocked(prisma.customer.findUnique).mockResolvedValue(null as any);
    const auto = vi.spyOn(loyaltyService, 'applyAutoLoyaltyForReservation').mockResolvedValue({ applied: false, reason: 'disabled' } as any);

    const result = await reservationSeriesService.createSeries({
      customerId: 'cust-1',
      treatmentName: 'Paket Pijat Bayi',
      totalSessions: 2,
      purchaseValue: 200000,
      discountAmount: 20000,
      sessions: [
        { sessionNumber: 1, bookingDate: d1 },
        { sessionNumber: 2, bookingDate: d2 },
      ],
    }, DEFAULT_TENANT_ID);

    expect(result.reservations).toHaveLength(2);
    expect(auto).toHaveBeenCalledTimes(2);
    expect(auto).toHaveBeenCalledWith(expect.objectContaining({ reservationId: 'res-1', manualDiscountAmount: 10000, trigger: 'series_create' }));
    expect(auto).toHaveBeenCalledWith(expect.objectContaining({ reservationId: 'res-2', manualDiscountAmount: 10000, trigger: 'series_create' }));
  });

  it('updateSession completed: onReservationCompleted dipanggil (bookingDate sesi)', async () => {
    const bookingDate = new Date('2027-01-10T02:00:00Z');
    vi.mocked(prisma.reservation.update).mockResolvedValue({
      id: 'res-s1', customer_id: 'cust-1', tenant_id: DEFAULT_TENANT_ID,
      booking_date: bookingDate, treatment_category: 'BABY', status: 'completed',
    } as any);

    await reservationSeriesService.updateSession('res-s1', { status: 'completed' }, DEFAULT_TENANT_ID);

    expect((reservationLifecycleService as any).onReservationCompleted).toHaveBeenCalledWith(expect.objectContaining({
      reservationId: 'res-s1', customerId: 'cust-1', bookingDate,
    }));
  });

  it('updateSession cancelled: onReservationCancelled dipanggil', async () => {
    vi.mocked(prisma.reservation.update).mockResolvedValue({
      id: 'res-s2', customer_id: 'cust-1', booking_date: new Date('2027-01-10T02:00:00Z'), status: 'cancelled',
    } as any);

    await reservationSeriesService.updateSession('res-s2', { status: 'cancelled' }, DEFAULT_TENANT_ID);

    expect((followUpService as any).onReservationCancelled).toHaveBeenCalledWith('res-s2', DEFAULT_TENANT_ID);
  });

  it('onReservationRescheduled (satu titik semua jalur): applyAuto trigger reschedule recompute', async () => {
    const auto = vi.spyOn(loyaltyService, 'applyAutoLoyaltyForReservation').mockResolvedValue({ applied: false, reason: 'disabled' } as any);
    await followUpLifecycleService.onReservationRescheduled('res-s9', new Date('2027-02-01T02:00:00Z'), DEFAULT_TENANT_ID);
    expect(auto).toHaveBeenCalledWith(expect.objectContaining({
      reservationId: 'res-s9', recomputePending: true, trigger: 'reschedule', tenantId: DEFAULT_TENANT_ID,
    }));
  });

  it('updateSession pending/confirmed: applyAuto recompute', async () => {
    vi.mocked(prisma.reservation.update).mockResolvedValue({
      id: 'res-s3', customer_id: 'cust-1', booking_date: new Date('2027-01-10T02:00:00Z'), status: 'pending',
    } as any);
    const auto = vi.spyOn(loyaltyService, 'applyAutoLoyaltyForReservation').mockResolvedValue({ applied: false, reason: 'disabled' } as any);

    await reservationSeriesService.updateSession('res-s3', { status: 'pending' }, DEFAULT_TENANT_ID);

    expect(auto).toHaveBeenCalledWith(expect.objectContaining({ reservationId: 'res-s3', recomputePending: true, trigger: 'update' }));
  });
});
