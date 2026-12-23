import { describe, it, expect, vi, beforeEach } from 'vitest';
import { resolveContactPolicy } from '../../src/utils/customer-bypass';
import { matchAdClickAndFireContact } from '../../src/services/ad-attribution.service';
import { prisma } from '../../src/db/client';

const TENANT = 'default-tenant';

describe('ContactPolicy adoption (S1) - guard points use resolveContactPolicy', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('policy field mapping: staf diblokir, pasien lolos, sandbox/bypass sesuai policy', () => {
    const staff = resolveContactPolicy({ id: 's1', phone: '6281', is_internal_staff: true, status: 'active' });
    expect(staff.allowFollowUpAndMql).toBe(false);
    expect(staff.allowAdAttributionAndCapi).toBe(false);
    expect(staff.allowGoogleContactsSync).toBe(false);
    expect(staff.allowPatientAnalyticsAndExport).toBe(false);
    expect(staff.allowAutoReservation).toBe(false);
    expect(staff.allowAiBot).toBe(false);

    const patient = resolveContactPolicy({ id: 'p1', phone: '6282', status: 'active', is_internal_staff: false, is_admin_labeled: false });
    expect(patient.allowFollowUpAndMql).toBe(true);
    expect(patient.allowAdAttributionAndCapi).toBe(true);
    expect(patient.allowGoogleContactsSync).toBe(true);
    expect(patient.allowPatientAnalyticsAndExport).toBe(true);
    expect(patient.allowAutoReservation).toBe(true);
    expect(patient.allowAiBot).toBe(true);

    const sandbox = resolveContactPolicy({ id: 'q1', phone: '6283', is_sandbox_test: true, status: 'active' });
    expect(sandbox.allowFollowUpAndMql).toBe(false);
    // Sandbox boleh melewati linking atribusi (alur QA end-to-end), tapi CAPI aktual
    // ke Meta tetap diblokir defense-in-depth di capi.service.ts.
    expect(sandbox.allowAdAttributionAndCapi).toBe(true);
    expect(sandbox.allowPatientAnalyticsAndExport).toBe(false);

    const adminLabeled = resolveContactPolicy({ id: 'a1', phone: '6284', is_admin_labeled: true, status: 'active' });
    expect(adminLabeled.allowFollowUpAndMql).toBe(false);
    expect(adminLabeled.allowGoogleContactsSync).toBe(true); // admin CS: sync kontak boleh
    expect(adminLabeled.allowPatientAnalyticsAndExport).toBe(true);
  });

  it('ad-attribution: staf internal diblokir (policy allowAdAttributionAndCapi=false)', async () => {
    const res = await matchAdClickAndFireContact({
      bodyText: 'Halo [PROMO1]',
      isNewCustomerRecord: false,
      customer: { id: 's1', phone: '628111', is_internal_staff: true },
      tenantId: TENANT,
    });
    expect(res.matched).toBe(false);
  });

  it('ad-attribution: pasien biasa tidak diblokir oleh policy staf', async () => {
    const res = await matchAdClickAndFireContact({
      bodyText: 'Halo biasa tanpa kode',
      isNewCustomerRecord: false,
      customer: { id: 'p1', phone: '6281320751812', is_internal_staff: false, status: 'active' },
      tenantId: TENANT,
    });
    // no tracking code -> not matched, but not blocked by staff policy (returns strippedText same)
    expect(res.matched).toBe(false);
    expect(res.strippedText).toBe('Halo biasa tanpa kode');
  });

  it('follow-up-lifecycle: staf diblokir createNoPurchaseFollowUps (allowFollowUpAndMql=false)', async () => {
    const { followUpLifecycleService } = await import('../../src/services/follow-up-lifecycle.service');
    // mock prisma customer lookup to return staff
    const findUnique = vi.fn().mockResolvedValue({
      id: 'staff-cust', phone: '628111', name: 'Staf', is_internal_staff: true, status: 'active', labels: [],
    });
    (prisma as any).customer = { ...(prisma as any).customer, findUnique };
    const findFirst = vi.fn().mockResolvedValue(null);
    (prisma as any).reservation = { ...(prisma as any).reservation, findFirst };
    (prisma as any).followUp = { ...(prisma as any).followUp, create: vi.fn(), update: vi.fn(), findFirst: vi.fn().mockResolvedValue(null) };

    await followUpLifecycleService.createNoPurchaseFollowUps('staff-cust', TENANT);
    // should not create follow-up because staff blocked
    expect((prisma as any).followUp.create).not.toHaveBeenCalled();
  });

  it('follow-up-lifecycle: pasien lolos guard policy (lanjut ke cek reservasi)', async () => {
    const { followUpLifecycleService } = await import('../../src/services/follow-up-lifecycle.service');
    const findUnique = vi.fn().mockResolvedValue({
      id: 'cust-p', phone: '6281320751812', name: 'Pasien', is_internal_staff: false, is_sandbox_test: false, is_admin_labeled: false, status: 'active', labels: [],
    });
    (prisma as any).customer = { ...(prisma as any).customer, findUnique };
    // has active reservation -> will return early for that reason, but it means it passed policy guard
    const findFirst = vi.fn().mockResolvedValue({ id: 'res1' });
    (prisma as any).reservation = { ...(prisma as any).reservation, findFirst };
    const create = vi.fn();
    (prisma as any).followUp = { ...(prisma as any).followUp, create, update: vi.fn(), findFirst: vi.fn().mockResolvedValue(null) };

    await followUpLifecycleService.createNoPurchaseFollowUps('cust-p', TENANT);
    // passed policy guard; blocked by "has reservation" not by policy
    expect(findFirst).toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('reservation-core: staf internal diblokir oleh policy allowAutoReservation=false', async () => {
    const { reservationCoreService } = await import('../../src/services/reservation-core.service');
    (prisma as any).customer = {
      ...(prisma as any).customer,
      findFirst: vi.fn().mockResolvedValue({
        id: 'staff-1', phone: '628111', name: 'Staf', status: 'active',
        is_internal_staff: true, is_sandbox_test: false, is_admin_labeled: false, labels: [],
      }),
    };
    await expect(
      reservationCoreService.saveReservation({
        tenantId: TENANT,
        customerId: 'staff-1',
        customerName: 'Staf',
        phone: '628111',
        service: 'Baby Spa',
        chatId: '628111@c.us',
        bookingDate: new Date('2026-12-25T10:00:00Z'),
        source: 'BOT',
      } as any)
    ).rejects.toThrow('INTERNAL_STAFF_RESERVATION_BLOCKED');
  });

  it('reservation-core: pasien biasa lolos guard staf (tidak dilempar INTERNAL_STAFF_RESERVATION_BLOCKED)', async () => {
    const { reservationCoreService } = await import('../../src/services/reservation-core.service');
    (prisma as any).customer = {
      ...(prisma as any).customer,
      findFirst: vi.fn().mockResolvedValue({
        id: 'cust-1', phone: '6281320751812', name: 'Pasien', status: 'active',
        is_internal_staff: false, is_sandbox_test: false, is_admin_labeled: false, labels: [],
      }),
    };
    // Lanjut melewati guard staf; akan gagal di tahap berikutnya (DB mock) tapi BUKAN karena blokir staf.
    let err: any = null;
    try {
      await reservationCoreService.saveReservation({
        tenantId: TENANT,
        customerId: 'cust-1',
        customerName: 'Pasien',
        phone: '6281320751812',
        service: 'Baby Spa',
        chatId: '6281320751812@c.us',
        bookingDate: new Date('2026-12-25T10:00:00Z'),
        source: 'BOT',
      } as any);
    } catch (e: any) {
      err = e;
    }
    expect(String(err?.message || '')).not.toContain('INTERNAL_STAFF_RESERVATION_BLOCKED');
  });

  it('capi sendCapiEvent: staf internal diblokir (allowAdAttributionAndCapi=false)', async () => {
    const { capiService } = await import('../../src/services/capi.service');
    const res = await capiService.sendCapiEvent({
      eventName: 'Contact',
      customer: { id: 's1', phone: '628111', is_internal_staff: true },
      tenantId: TENANT,
    } as any);
    expect(res.success).toBe(false);
    expect(String(res.message || '')).toContain('Skipped');
  });

  it('capi sendCapiEvent: pasien biasa tidak diblokir oleh guard staf/policy', async () => {
    const { capiService } = await import('../../src/services/capi.service');
    // Pasien biasa melewati guard (boleh gagal karena config/meta, tapi bukan karena skip policy)
    const res = await capiService.sendCapiEvent({
      eventName: 'Contact',
      customer: { id: 'p1', phone: '6281320751812', is_internal_staff: false, status: 'active', is_admin_labeled: false },
      tenantId: TENANT,
    } as any);
    expect(String(res.message || '')).not.toContain('Skipped: Sandbox, dummy test, or non-customer bypass contact');
  });
});

