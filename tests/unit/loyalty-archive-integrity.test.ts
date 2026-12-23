import { describe, expect, it, vi, beforeEach } from 'vitest';
import { prisma } from '../../src/db/client';
import { reservationArchiveService } from '../../src/services/reservation-archive.service';
import { loyaltyService } from '../../src/services/loyalty.service';
import { customerService } from '../../src/services/customer.service';
import { auditService } from '../../src/services/audit.service';
import { followUpService } from '../../src/services/follow-up.service';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';

const TENANT = DEFAULT_TENANT_ID;

function mockPostArchiveEffects() {
  vi.spyOn(customerService, 'recalculateCustomerLtv').mockResolvedValue(0 as any);
  vi.spyOn(auditService, 'logAdminAction').mockResolvedValue({} as any);
  vi.spyOn(followUpService, 'onReservationCancelled').mockResolvedValue(undefined as any);
}

describe('[AG] Fase 2 integritas arsip loyalty (void sebelum delete + restore relink)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('archive: klaim loyalty di-VOID di dalam tx SEBELUM reservation.delete (urutan panggilan)', async () => {
    const order: string[] = [];
    const mockRes: any = {
      id: 'res-arch-loy',
      tenant_id: TENANT,
      customer_id: 'cust-1',
      treatment_category: 'BABY',
      treatment_detail: 'Pijat Bayi',
      booking_date: new Date('2026-12-01T02:00:00Z'),
      status: 'confirmed',
      raw_text: 'Pijat Bayi',
      purchase_value: 200000,
      discount_amount: 40000,
      loyalty_discount_pct: 20,
      loyalty_redemption_type: 'milestone',
      pre_loyalty_discount_amount: null,
      counts_for_loyalty: true,
      customer: { id: 'cust-1', name: 'Bunda Sarah', phone: '6281234567890', kelurahan: null, kecamatan: null, kota: null },
      items: [],
      children: [],
      follow_ups: [],
      assigned_staff_id: null,
      google_calendar_event_id: null,
    };
    vi.spyOn(prisma.reservation, 'findFirst').mockResolvedValue(mockRes as any);

    let loyaltyVoidArgs: any = null;
    let snapshotPayload: any = null;
    vi.spyOn(prisma, '$transaction').mockImplementation(async (cb: any) =>
      cb({
        reservationArchive: {
          create: vi.fn(async ({ data }: any) => {
            order.push('archive.create');
            snapshotPayload = data.payload;
            return { id: 'arch-1' };
          }),
        },
        child: { updateMany: vi.fn(async () => { order.push('child.unlink'); return { count: 0 }; }) },
        loyaltyRedemption: {
          updateMany: vi.fn(async (args: any) => {
            order.push('loyalty.void');
            loyaltyVoidArgs = args;
            return { count: 1 };
          }),
        },
        reservation: { delete: vi.fn(async () => { order.push('reservation.delete'); return mockRes; }) },
      })
    );
    mockPostArchiveEffects();

    const result = await reservationArchiveService.archiveReservation({ id: 'res-arch-loy', tenantId: TENANT });

    expect(result.success).toBe(true);
    expect(order).toEqual(['archive.create', 'child.unlink', 'loyalty.void', 'reservation.delete']);
    expect(loyaltyVoidArgs.where).toEqual({
      tenant_id: TENANT,
      reservation_id: 'res-arch-loy',
      status: { in: ['PENDING', 'CONFIRMED'] },
    });
    expect(loyaltyVoidArgs.data).toMatchObject({ status: 'VOIDED', active_claim_key: null, void_reason: 'reservation_archived:res-arch-loy' });
    // Snapshot ikut membawa field Fase 2.
    expect(snapshotPayload.reservation).toMatchObject({ pre_loyalty_discount_amount: null, counts_for_loyalty: true, loyalty_discount_pct: 20 });
  });

  function setupRestore(opts: { candidate: any; createP2002?: boolean; reservationStatus?: string }) {
    let restoredRow: any = null;
    const payloadRes: any = {
      id: 'res-restored-loy',
      tenant_id: TENANT,
      customer_id: 'cust-1',
      treatment_category: 'BABY',
      treatment_detail: 'Pijat Bayi',
      booking_date: '2026-12-01T02:00:00.000Z',
      status: opts.reservationStatus ?? 'confirmed',
      purchase_value: 200000,
      discount_amount: 40000,
      loyalty_discount_pct: 20,
      loyalty_redemption_type: 'milestone',
      pre_loyalty_discount_amount: 10000,
      counts_for_loyalty: true,
      created_at: '2026-12-01T02:00:00.000Z',
    };
    const mockArchive: any = {
      id: 'arch-loy-1',
      tenant_id: TENANT,
      reservation_id: 'res-restored-loy',
      restored_at: null,
      restore_until: new Date(Date.now() + 30 * 24 * 3600 * 1000),
      payload: { schemaVersion: 2, reservation: payloadRes, items: [], children: [], followUps: [] },
    };
    vi.spyOn(prisma.reservationArchive, 'findFirst').mockResolvedValue(mockArchive as any);
    vi.spyOn(prisma.reservation, 'findFirst').mockImplementation(async () => restoredRow);
    const reservationUpdate = vi.spyOn(prisma.reservation, 'update').mockResolvedValue({} as any);

    vi.spyOn(prisma, '$transaction').mockImplementation(async (cb: any) =>
      cb({
        reservation: {
          create: vi.fn(async ({ data }: any) => {
            restoredRow = { ...data };
            return restoredRow;
          }),
        },
        reservationItem: { create: vi.fn(async () => ({})) },
        child: { updateMany: vi.fn(async () => ({ count: 0 })) },
        followUp: { findFirst: vi.fn(async () => null), create: vi.fn(async () => ({})), update: vi.fn(async () => ({})) },
        reservationArchive: { update: vi.fn(async () => ({ ...mockArchive, restored_at: new Date() })) },
      })
    );

    const created: any[] = [];
    (prisma as any).loyaltyRedemption = {
      findFirst: vi.fn(async (args: any) => {
        const w = args?.where ?? {};
        if (w.void_reason) return opts.candidate;
        return null; // belum ada klaim aktif
      }),
      create: vi.fn(async ({ data }: any) => {
        if (opts.createP2002) {
          const err: any = new Error('unique');
          err.code = 'P2002';
          throw err;
        }
        created.push(data);
        return data;
      }),
    };
    mockPostArchiveEffects();
    return { created, reservationUpdate, getRestoredRow: () => restoredRow };
  }

  const candidateFixture = {
    id: 'voided-1',
    customer_id: 'cust-1',
    cycle_number: 1,
    treatment_number: 8,
    discount_pct: 20,
    discount_amount: 40000,
    redemption_type: 'milestone',
    source: 'reservation',
    policy_version: 1,
    child_id: null,
    status: 'VOIDED',
    void_reason: 'reservation_archived:res-restored-loy',
  };

  it('restore relink: kandidat VOIDED arsip dikloning menjadi klaim aktif baru', async () => {
    const h = setupRestore({ candidate: candidateFixture });
    const res = await reservationArchiveService.restoreReservation({ archiveId: 'arch-loy-1', tenantId: TENANT });
    expect(res.success).toBe(true);
    expect(h.created).toHaveLength(1);
    expect(h.created[0]).toMatchObject({
      tenant_id: TENANT,
      customer_id: 'cust-1',
      reservation_id: 'res-restored-loy',
      cycle_number: 1,
      treatment_number: 8,
      discount_pct: 20,
      discount_amount: 40000,
      redemption_type: 'milestone',
      status: 'PENDING',
      active_claim_key: `${TENANT}:cust-1:1:8`,
    });
    // Field Fase 2 ikut ter-restore ke baris reservasi.
    expect(h.getRestoredRow()).toMatchObject({ pre_loyalty_discount_amount: 10000, counts_for_loyalty: true });
  });

  it('restore konflik P2002: metadata reservasi dibersihkan ke manual, restore tetap sukses', async () => {
    const h = setupRestore({ candidate: candidateFixture, createP2002: true });
    const res = await reservationArchiveService.restoreReservation({ archiveId: 'arch-loy-1', tenantId: TENANT });
    expect(res.success).toBe(true);
    expect(h.created).toHaveLength(0);
    expect(h.reservationUpdate).toHaveBeenCalledTimes(1);
    expect((h.reservationUpdate.mock.calls[0][0] as any).data).toMatchObject({
      discount_amount: 10000,
      loyalty_discount_pct: null,
      loyalty_redemption_type: null,
      pre_loyalty_discount_amount: null,
    });
  });

  it('arsip lama tanpa kandidat: hanya warn, JANGAN mengarang klaim / mengubah metadata', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = setupRestore({ candidate: null });
    const res = await reservationArchiveService.restoreReservation({ archiveId: 'arch-loy-1', tenantId: TENANT });
    expect(res.success).toBe(true);
    expect(h.created).toHaveLength(0);
    expect(h.reservationUpdate).not.toHaveBeenCalled();
    expect(warnSpy.mock.calls.some((c) => String(c[0]).includes('tanpa kandidat'))).toBe(true);
  });

  it('restoreLoyaltyAfterArchive langsung: reservasi completed -> kloning CONFIRMED', async () => {
    vi.spyOn(prisma.reservation, 'findFirst').mockResolvedValue({
      id: 'res-x',
      customer_id: 'cust-1',
      status: 'completed',
      purchase_value: 200000,
      discount_amount: 40000,
      loyalty_discount_pct: 20,
      loyalty_redemption_type: 'milestone',
      pre_loyalty_discount_amount: null,
    } as any);
    const created: any[] = [];
    (prisma as any).loyaltyRedemption = {
      findFirst: vi.fn(async (args: any) => (args?.where?.void_reason ? candidateFixture : null)),
      create: vi.fn(async ({ data }: any) => { created.push(data); return data; }),
    };
    const out = await loyaltyService.restoreLoyaltyAfterArchive({ tenantId: TENANT, reservationId: 'res-x' });
    expect(out).toEqual({ ok: true, reason: 'restored' });
    expect(created[0].status).toBe('CONFIRMED');
  });
});
