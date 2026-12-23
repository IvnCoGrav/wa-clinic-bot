import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../src/db/client';
import { customerService } from '../../src/services/customer.service';
import { loyaltyService } from '../../src/services/loyalty.service';
import { executeGetLoyaltyStatus } from '../../src/v3/tools/get-loyalty-status.tool';
import { reservationSeriesService } from '../../src/services/reservation-series.service';
import { auditService } from '../../src/services/audit.service';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';
import { buildApp } from '../../src/app';
import * as tenantSettingsConfig from '../../src/config/tenant-settings.config';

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

const ADMIN_KEY = 'test_admin_key_phase5b';

describe('Phase 5B - S2 updateCustomer children birth_date_source', () => {
  it('memory fallback: same birthDate preserves estimated; different -> confirmed; null -> clear; undefined -> preserve', async () => {
    // Gunakan fallback in-memory alami (DB offline di test setup) agar tidak bergantung pada bentuk repo mock.
    vi.mocked(prisma.customer.findFirst).mockRejectedValue(new Error('Database offline'));
    vi.mocked(prisma.customer.create).mockRejectedValue(new Error('Database offline'));
    vi.mocked(prisma.customer.update).mockRejectedValue(new Error('Database offline'));
    vi.mocked(prisma.child.findMany).mockRejectedValue(new Error('Database offline'));
    vi.mocked(prisma.child.update).mockRejectedValue(new Error('Database offline'));
    vi.mocked(prisma.child.create).mockRejectedValue(new Error('Database offline'));
    vi.mocked(prisma.child.delete).mockRejectedValue(new Error('Database offline'));

    const phone = '6281200007702';
    const created: any = await customerService.getOrCreateCustomer(phone, 'Bunda S2', DEFAULT_TENANT_ID);
    const customerId = created.id;

    let c: any = await customerService.updateCustomer(customerId, { children: [{ name: 'Adek', birthDate: '2024-12-15' }] } as any, DEFAULT_TENANT_ID);
    expect(c.children[0].birth_date_source).toBe('confirmed');

    // simulasikan source estimated (seperti hasil parser)
    c.children[0].birth_date_source = 'estimated';
    c = await customerService.updateCustomer(customerId, { children: [{ id: c.children[0].id, name: 'Adek', birthDate: '2024-12-15' }] } as any, DEFAULT_TENANT_ID);
    expect(c.children[0].birth_date_source).toBe('estimated');

    c = await customerService.updateCustomer(customerId, { children: [{ id: c.children[0].id, name: 'Adek', birthDate: '2024-12-20' }] } as any, DEFAULT_TENANT_ID);
    // [Fase 6][S-2] storage dinormalisasi (Date/ISO) tapi nilai tanggal harus sama.
    expect(new Date(c.children[0].birth_date).toISOString().slice(0, 10)).toBe('2024-12-20');
    expect(c.children[0].birth_date_source).toBe('confirmed');

    c = await customerService.updateCustomer(customerId, { children: [{ id: c.children[0].id, name: 'Adek' }] } as any, DEFAULT_TENANT_ID);
    expect(new Date(c.children[0].birth_date).toISOString().slice(0, 10)).toBe('2024-12-20');
    expect(c.children[0].birth_date_source).toBe('confirmed');

    c = await customerService.updateCustomer(customerId, { children: [{ id: c.children[0].id, name: 'Adek', birthDate: null }] } as any, DEFAULT_TENANT_ID);
    expect(c.children[0].birth_date).toBeNull();
    expect(c.children[0].birth_date_source).toBeNull();
  });
});

describe('Phase 5B - S5 referenceDateBasis', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  function mockSettings() {
    vi.spyOn(tenantSettingsConfig, 'getLoyaltySettings').mockResolvedValue({
      enabled: true, cycleLength: 12, birthdayDiscountPct: 30, birthdayMinTreatmentCount: 4,
      milestones: [{ treatmentNumber: 4, discountPct: 10 }, { treatmentNumber: 8, discountPct: 20 }, { treatmentNumber: 12, discountPct: 30 }],
      applyOrder: 'max', policyVersion: 'v2', maxBirthdayChildrenPerCycle: 1,
    } as any);
  }

  it('getCustomerLoyaltySummary uses upcoming booking as referenceDateBasis', async () => {
    mockSettings();
    vi.mocked(prisma.customer.findFirst).mockResolvedValue({
      id: 'cust-1', phone: '62812', name: 'Bunda', loyalty_offset: 0,
      children: [{ id: 'ch1', name: 'Adek', birth_date: new Date('2024-12-15T00:00:00Z') }],
      loyalty_redemptions: [], loyalty_notes: null,
    } as any);
    vi.mocked(prisma.reservation.findMany).mockResolvedValue([] as any);
    vi.mocked(prisma.reservation.count).mockResolvedValue(3 as any);
    vi.mocked(prisma.reservation.findFirst).mockResolvedValue({ booking_date: new Date('2026-12-20T02:00:00Z') } as any);

    const summary = await loyaltyService.getCustomerLoyaltySummary(DEFAULT_TENANT_ID, 'cust-1');
    expect(summary).not.toBeNull();
    expect(summary!.referenceDateBasis).toBe('upcoming_booking');
  });

  it('getCustomerLoyaltySummary falls back to current_month when no upcoming booking', async () => {
    mockSettings();
    vi.mocked(prisma.customer.findFirst).mockResolvedValue({
      id: 'cust-1', phone: '62812', name: 'Bunda', loyalty_offset: 0,
      children: [], loyalty_redemptions: [], loyalty_notes: null,
    } as any);
    vi.mocked(prisma.reservation.findMany).mockResolvedValue([] as any);
    vi.mocked(prisma.reservation.count).mockResolvedValue(0 as any);
    vi.mocked(prisma.reservation.findFirst).mockResolvedValue(null as any);

    const summary = await loyaltyService.getCustomerLoyaltySummary(DEFAULT_TENANT_ID, 'cust-1');
    expect(summary).not.toBeNull();
    expect(summary!.referenceDateBasis).toBe('current_month');
  });

  it('public loyalty returns referenceDateBasis upcoming_booking when upcoming booking exists', async () => {
    mockSettings();
    vi.mocked(prisma.customer.findFirst).mockResolvedValue({
      id: 'cust-1', phone: '6281234567890', name: 'Bunda', loyalty_offset: 0,
      children: [], loyalty_redemptions: [],
    } as any);
    vi.mocked(prisma.reservation.count).mockResolvedValue(0 as any);
    vi.mocked(prisma.reservation.findMany).mockResolvedValue([] as any);
    vi.mocked(prisma.reservation.findFirst).mockResolvedValue({ booking_date: new Date('2026-12-20T02:00:00Z'), status: 'confirmed', treatment_detail: 'Pijat', treatment_category: 'BABY', mom_stage: null, assigned_staff: null } as any);
    (prisma as any).tenant = { findFirst: vi.fn().mockResolvedValue({ phone_number: '628111', name: 'Klinik' }) };

    const result = await loyaltyService.getPublicLoyaltyByPhone(DEFAULT_TENANT_ID, '6281234567890');
    if (!result.ok) throw new Error(`expected ok result, got ${(result as any).code}:${(result as any).message}`);
    expect(result.ok).toBe(true);
    expect((result.data as any).referenceDateBasis).toBe('upcoming_booking');
  });

  it('[Fase 6][S-5] referenceDate eksplisit dari form -> basis explicit_booking_date (bukan upcoming_booking)', async () => {
    mockSettings();
    vi.mocked(prisma.customer.findFirst).mockResolvedValue({
      id: 'cust-1', phone: '62812', name: 'Bunda', loyalty_offset: 0,
      children: [], loyalty_redemptions: [], loyalty_notes: null,
    } as any);
    vi.mocked(prisma.reservation.findMany).mockResolvedValue([] as any);
    vi.mocked(prisma.reservation.count).mockResolvedValue(0 as any);
    vi.mocked(prisma.reservation.findFirst).mockResolvedValue(null as any);

    const summary = await loyaltyService.getCustomerLoyaltySummary(DEFAULT_TENANT_ID, 'cust-1', { referenceDate: new Date('2026-12-20T02:00:00Z') });
    expect(summary).not.toBeNull();
    expect(summary!.referenceDateBasis).toBe('explicit_booking_date');
  });

  it('tool AI shows current_month marker', async () => {
    mockSettings();
    vi.spyOn(loyaltyService, 'getCustomerLoyaltySummary').mockResolvedValue({
      state: { completedInCycle: 3, cycleLength: 12, currentCycle: 1, nextTreatmentNumber: 4, remainingPool: [10,20,30], birthdayEligible: false, birthdayDisplay: null, nextDiscount: { discountPct: 10 } },
      trackingPath: '/loyalty/62812',
      referenceDateBasis: 'current_month',
    } as any);

    const out = await executeGetLoyaltyStatus({ tenantId: DEFAULT_TENANT_ID, customerId: 'cust-1', phone: '62812' } as any);
    expect(out.success).toBe(true);
    expect((out as any).instruction).toContain('bulan saat ini');
  });
});

describe('Phase 5B - S6 wiring transitions', () => {
  beforeEach(() => {
    process.env.ADMIN_API_KEY = ADMIN_KEY;
    vi.restoreAllMocks();
  });

  it('PATCH /confirm calls applyAutoLoyaltyForReservation', async () => {
    const existing: any = { id: 'r1', tenant_id: DEFAULT_TENANT_ID, customer_id: 'cust-1', status: 'pending', purchase_value: 100000, discount_amount: 0, pre_loyalty_discount_amount: null, loyalty_discount_pct: null };
    const updated: any = { ...existing, status: 'confirmed' };
    vi.mocked(prisma.reservation.findFirst).mockResolvedValueOnce(existing).mockResolvedValueOnce(updated);
    vi.mocked(prisma.reservation.update).mockResolvedValue(updated);
    vi.spyOn(auditService, 'logAdminAction').mockResolvedValue(undefined as any);
    const auto = vi.spyOn(loyaltyService, 'applyAutoLoyaltyForReservation').mockResolvedValue({ applied: false, reason: 'disabled' } as any);

    const app = await buildApp();
    const res = await app.inject({ method: 'PATCH', url: '/api/admin/reservation/r1/confirm', headers: { 'x-api-key': ADMIN_KEY } });
    expect(res.statusCode).toBe(200);
    expect(auto).toHaveBeenCalledWith(expect.objectContaining({ reservationId: 'r1', recomputePending: true }));
    await app.close();
  });

  it('PATCH /status hold->confirmed calls applyAuto (hold aktif, booking_date valid)', async () => {
    const now = new Date();
    const futureBooking = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000); // +3 hari
    const existing: any = {
      id: 'r2',
      tenant_id: DEFAULT_TENANT_ID,
      customer_id: 'cust-1',
      status: 'hold',
      purchase_value: 100000,
      discount_amount: 0,
      pre_loyalty_discount_amount: null,
      loyalty_discount_pct: null,
      booking_date: futureBooking,
      created_at: now,
    };
    const updated: any = { ...existing, status: 'confirmed' };
    vi.mocked(prisma.reservation.findFirst).mockResolvedValue(existing);
    vi.mocked(prisma.reservation.update).mockResolvedValue(updated);
    vi.spyOn(auditService, 'logAdminAction').mockResolvedValue(undefined as any);
    const auto = vi.spyOn(loyaltyService, 'applyAutoLoyaltyForReservation').mockResolvedValue({ applied: false, reason: 'disabled' } as any);

    const app = await buildApp();
    const res = await app.inject({ method: 'PATCH', url: '/api/admin/reservation/r2/status', headers: { 'x-api-key': ADMIN_KEY }, payload: { status: 'confirmed' } });
    expect(res.statusCode).toBe(200);
    expect(auto).toHaveBeenCalledWith(expect.objectContaining({ reservationId: 'r2', recomputePending: true }));
    await app.close();
  });

  it('PATCH /status pending->confirmed calls applyAuto (kasus terpisah)', async () => {
    const existing: any = { id: 'r2b', tenant_id: DEFAULT_TENANT_ID, customer_id: 'cust-1', status: 'pending', purchase_value: 100000, discount_amount: 0, pre_loyalty_discount_amount: null, loyalty_discount_pct: null, booking_date: new Date('2026-12-20T02:00:00Z') };
    const updated: any = { ...existing, status: 'confirmed' };
    vi.mocked(prisma.reservation.findFirst).mockResolvedValue(existing);
    vi.mocked(prisma.reservation.update).mockResolvedValue(updated);
    vi.spyOn(auditService, 'logAdminAction').mockResolvedValue(undefined as any);
    const auto = vi.spyOn(loyaltyService, 'applyAutoLoyaltyForReservation').mockResolvedValue({ applied: false, reason: 'disabled' } as any);

    const app = await buildApp();
    const res = await app.inject({ method: 'PATCH', url: '/api/admin/reservation/r2b/status', headers: { 'x-api-key': ADMIN_KEY }, payload: { status: 'confirmed' } });
    expect(res.statusCode).toBe(200);
    expect(auto).toHaveBeenCalledWith(expect.objectContaining({ reservationId: 'r2b', recomputePending: true }));
    await app.close();
  });

  it('resumeSeries calls applyAuto for pending item', async () => {
    (prisma as any).reservationSeries = (prisma as any).reservationSeries || { findFirst: vi.fn(), update: vi.fn() };
    const series: any = { id: 's1', tenant_id: DEFAULT_TENANT_ID, status: 'paused', reservations: [{ id: 'r-pending', status: 'paused', purchase_value: 100000, discount_amount: 0, pre_loyalty_discount_amount: null, loyalty_discount_pct: null }] };
    vi.mocked((prisma as any).reservationSeries.findFirst).mockResolvedValue(series);
    vi.mocked((prisma as any).reservationSeries.update).mockResolvedValue({ ...series, status: 'active' } as any);
    vi.mocked(prisma.reservation.findMany).mockResolvedValue([{ id: 'r-pending', status: 'paused', purchase_value: 100000, discount_amount: 0, pre_loyalty_discount_amount: null, loyalty_discount_pct: null } as any]);
    (prisma as any).$transaction = vi.fn(async (fn: any) => fn(prisma));
    vi.spyOn(auditService, 'logAdminAction').mockResolvedValue(undefined as any);
    const auto = vi.spyOn(loyaltyService, 'applyAutoLoyaltyForReservation').mockResolvedValue({ applied: false, reason: 'disabled' } as any);

    const res = await reservationSeriesService.resumeSeries('s1', DEFAULT_TENANT_ID);
    expect(res).toBeTruthy();
    expect(auto).toHaveBeenCalledWith(expect.objectContaining({ reservationId: 'r-pending', recomputePending: true }));
  });

  it('pauseSeries voids PENDING with series_paused and does not touch legacy discount', async () => {
    (prisma as any).reservationSeries = (prisma as any).reservationSeries || { findFirst: vi.fn(), update: vi.fn() };
    const series: any = { id: 's2', tenant_id: DEFAULT_TENANT_ID, status: 'active', reservations: [
      { id: 'r-pending', status: 'pending', tenant_id: DEFAULT_TENANT_ID, customer_id: 'cust-1', purchase_value: 100000, discount_amount: 50000, pre_loyalty_discount_amount: null, loyalty_discount_pct: 10, loyalty_redemption_id: null },
    ] };
    vi.mocked((prisma as any).reservationSeries.findFirst).mockResolvedValue(series);
    vi.mocked((prisma as any).reservationSeries.update).mockResolvedValue({ ...series, status: 'paused' } as any);
    vi.mocked(prisma.reservation.findMany).mockResolvedValue(series.reservations as any);
    (prisma as any).$transaction = vi.fn(async (fn: any) => fn(prisma));
    vi.spyOn(auditService, 'logAdminAction').mockResolvedValue(undefined as any);
    const voidSpy = vi.spyOn(loyaltyService, 'voidLoyaltyForReservation').mockResolvedValue(true as any);
    // [Fase 6][K-2] Legacy asli = pct ada DAN tidak ada ledger sama sekali.
    vi.spyOn(loyaltyService, 'hasAnyLoyaltyLedger').mockResolvedValue(false);
    const updateSpy = vi.mocked(prisma.reservation.update).mockResolvedValue({} as any);

    const res = await reservationSeriesService.pauseSeries('s2', DEFAULT_TENANT_ID);
    expect(res).toBeTruthy();
    expect(voidSpy).toHaveBeenCalledWith(DEFAULT_TENANT_ID, 'r-pending', 'series_paused', ['PENDING']);
    // legacy asli (tanpa ledger) => jangan bersihkan field diskon loyalty
    const loyaltyClearCalls = updateSpy.mock.calls.filter((c: any[]) => {
      const d = (c?.[0] as any)?.data;
      return d && Object.prototype.hasOwnProperty.call(d, 'loyalty_discount_pct') && d.loyalty_discount_pct === null && Object.prototype.hasOwnProperty.call(d, 'pre_loyalty_discount_amount');
    });
    expect(loyaltyClearCalls).toHaveLength(0);
  });
});
