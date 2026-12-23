import { describe, expect, it, vi, beforeEach } from 'vitest';
import { loyaltyService } from '../../src/services/loyalty.service';
import { prisma } from '../../src/db/client';
import * as tenantSettingsConfig from '../../src/config/tenant-settings.config';

/**
 * [AG] Fase 2: applyAutoLoyaltyForReservation adversarial.
 * Mock pola existing: prisma di-stub per delegate + $transaction menjalankan
 * callback dengan tx palsu yang memakai delegate yang sama (stateful claim).
 */
function setupAutoApply(opts: {
  reservation?: any;
  completedCount?: number;
  customer?: any;
  activeClaim?: any;
  /** [Fase 6] Baris ledger apa pun (termasuk VOIDED/LAPSED) untuk cek legacy. Default: activeClaim. */
  anyLedgerRow?: any;
  enabled?: boolean;
  createP2002?: boolean;
  lapseKeys?: string[];
} = {}) {
  let reservationRow: any = {
    id: 'res-1',
    tenant_id: 'default-tenant',
    customer_id: 'cust-1',
    status: 'confirmed',
    booking_date: new Date('2026-12-09T02:00:00Z'),
    purchase_value: 200000,
    discount_amount: null,
    loyalty_discount_pct: null,
    loyalty_redemption_type: null,
    pre_loyalty_discount_amount: null,
    counts_for_loyalty: true,
    ...(opts.reservation ?? {}),
  };
  let activeClaim: any = opts.activeClaim ?? null;
  const lapseKeys = new Set<string>(opts.lapseKeys ?? []);
  const created: any[] = [];
  const updatedReservations: any[] = [];
  const updatedClaims: any[] = [];

  const customer: any = opts.customer ?? {
    loyalty_offset: 0,
    children: [{ id: 'c1', name: 'Adek', birth_date: new Date('2024-12-15T00:00:00Z') }],
    loyalty_redemptions: activeClaim ? [activeClaim] : [],
  };

  const tx: any = {
    reservation: {
      findFirst: vi.fn(async () => reservationRow),
      count: vi.fn(async () => opts.completedCount ?? 3),
      update: vi.fn(async ({ data }: any) => {
        reservationRow = { ...reservationRow, ...data };
        updatedReservations.push(reservationRow);
        return reservationRow;
      }),
    },
    customer: {
      findFirst: vi.fn(async () => customer),
    },
    loyaltyRedemption: {
      findFirst: vi.fn(async (args: any) => {
        const w = args?.where ?? {};
        if (w.reservation_id) {
          // Bedakan query "klaim aktif" (ada filter status PENDING/CONFIRMED)
          // dari query "ada ledger apa pun" (tanpa filter status) untuk cek legacy [Fase 6].
          const hasStatusFilter = !!w.status;
          if (hasStatusFilter) {
            return activeClaim && activeClaim.status !== 'VOIDED' && activeClaim.status !== 'LAPSED'
              ? activeClaim
              : null;
          }
          // any-ledger: kembalikan baris apa pun (termasuk VOIDED/LAPSED) bila ada.
          if (opts.anyLedgerRow !== undefined) return opts.anyLedgerRow;
          return activeClaim ?? null;
        }
        if (w.active_claim_key) {
          const key = String(w.active_claim_key);
          if (key.startsWith('lapse:')) return lapseKeys.has(key) ? { active_claim_key: key } : null;
          return created.find((c) => c.active_claim_key === key) ?? null;
        }
        return null;
      }),
      findMany: vi.fn(async () => []),
      create: vi.fn(async ({ data }: any) => {
        const key = String(data.active_claim_key ?? '');
        if (opts.createP2002 && !key.startsWith('lapse:')) {
          const err: any = new Error('Unique constraint failed');
          err.code = 'P2002';
          throw err;
        }
        created.push(data);
        if (key.startsWith('lapse:')) lapseKeys.add(key);
        else activeClaim = { id: `claim-${created.length}`, ...data };
        return data;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        updatedClaims.push({ where, data });
        if (activeClaim && String(activeClaim.id) === String(where.id)) Object.assign(activeClaim, data);
        return activeClaim;
      }),
      updateMany: vi.fn(async () => ({ count: activeClaim ? 1 : 0 })),
    },
  };

  vi.spyOn(tenantSettingsConfig, 'getLoyaltySettings').mockResolvedValue({
    ...tenantSettingsConfig.DEFAULT_LOYALTY_SETTINGS,
    enabled: opts.enabled ?? true,
    guidanceEnabled: false,
  } as any);

  vi.spyOn(prisma.reservation, 'findFirst').mockImplementation(tx.reservation.findFirst);
  vi.spyOn(prisma.reservation, 'count').mockImplementation(tx.reservation.count);
  vi.spyOn(prisma.reservation, 'update').mockImplementation(tx.reservation.update);
  vi.spyOn(prisma.customer, 'findFirst').mockImplementation(tx.customer.findFirst);
  (prisma as any).loyaltyRedemption = tx.loyaltyRedemption;
  const txSpy = vi.spyOn(prisma, '$transaction').mockImplementation(async (cb: any) => cb(tx));

  return {
    tx,
    txSpy,
    created,
    updatedReservations,
    updatedClaims,
    getReservation: () => reservationRow,
    getActiveClaim: () => activeClaim,
    nonLapseCreated: () => created.filter((c) => !String(c.active_claim_key ?? '').startsWith('lapse:')),
    lapseCreated: () => created.filter((c) => String(c.active_claim_key ?? '').startsWith('lapse:')),
  };
}

describe('[AG] Fase 2 applyAutoLoyaltyForReservation (adversarial)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('loyalty menang tanpa manual: klaim birthday 30% dibuat PENDING + metadata reservasi', async () => {
    const h = setupAutoApply({ completedCount: 3 });
    const res = await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1' });
    expect(res.applied).toBe(true);
    expect(res.discountPct).toBe(30);
    expect(res.discountAmount).toBe(60000);
    expect(res.redemptionType).toBe('birthday');
    expect(h.nonLapseCreated()).toHaveLength(1);
    expect(h.nonLapseCreated()[0]).toMatchObject({
      discount_pct: 30,
      discount_amount: 60000,
      redemption_type: 'birthday',
      status: 'PENDING',
      source: 'reservation',
      child_id: 'c1',
      active_claim_key: 'default-tenant:cust-1:1:4',
    });
    expect(h.getReservation()).toMatchObject({ discount_amount: 60000, loyalty_discount_pct: 30, loyalty_redemption_type: 'birthday', pre_loyalty_discount_amount: null });
  });

  it('manual menang: voucher tidak dikonsumsi, reservasi tetap diskon manual', async () => {
    const h = setupAutoApply({ completedCount: 3 });
    const res = await loyaltyService.applyAutoLoyaltyForReservation({
      tenantId: 'default-tenant', reservationId: 'res-1', manualDiscountAmount: 70000,
    });
    expect(res.applied).toBe(false);
    expect(res.reason).toBe('manual_discount_wins');
    expect(h.nonLapseCreated()).toHaveLength(0);
    expect(h.getReservation()).toMatchObject({ discount_amount: 70000, loyalty_discount_pct: null, loyalty_redemption_type: null, pre_loyalty_discount_amount: null });
  });

  it('tie dimenangkan manual (loyalty_amount == manual tidak mengklaim voucher)', async () => {
    const h = setupAutoApply({ completedCount: 3 });
    const res = await loyaltyService.applyAutoLoyaltyForReservation({
      tenantId: 'default-tenant', reservationId: 'res-1', manualDiscountAmount: 60000,
    });
    expect(res.applied).toBe(false);
    expect(res.reason).toBe('manual_discount_wins');
    expect(h.nonLapseCreated()).toHaveLength(0);
    expect(h.getReservation().discount_amount).toBe(60000);
  });

  it('loyalty menang atas manual kecil: pre_loyalty menyimpan manual', async () => {
    const h = setupAutoApply({ completedCount: 3 });
    const res = await loyaltyService.applyAutoLoyaltyForReservation({
      tenantId: 'default-tenant', reservationId: 'res-1', manualDiscountAmount: 10000,
    });
    expect(res.applied).toBe(true);
    expect(h.getReservation()).toMatchObject({ discount_amount: 60000, loyalty_discount_pct: 30, pre_loyalty_discount_amount: 10000 });
  });

  it('legacy (pct lama, pre null, tanpa ledger, tanpa param manual): dipertahankan apa adanya (K-1, keputusan owner #3)', async () => {
    const h = setupAutoApply({
      completedCount: 3,
      reservation: { discount_amount: 99999, loyalty_discount_pct: 30, loyalty_redemption_type: 'birthday', pre_loyalty_discount_amount: null },
    });
    const res = await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1' });
    expect(res.applied).toBe(false);
    expect(res.reason).toBe('legacy_preserved');
    expect(h.nonLapseCreated()).toHaveLength(0);
    // nominal/metadata legacy tidak diubah
    expect(h.getReservation()).toMatchObject({ discount_amount: 99999, loyalty_discount_pct: 30, loyalty_redemption_type: 'birthday' });
  });

  it('tenant disabled: tanpa mutasi apa pun', async () => {
    const h = setupAutoApply({ enabled: false });
    const res = await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1' });
    expect(res).toEqual({ applied: false, reason: 'disabled' });
    expect(h.txSpy).not.toHaveBeenCalled();
    expect(h.created).toHaveLength(0);
  });

  it('cancelled/rejected terminal dan reservasi hilang tidak bermutasi', async () => {
    const h1 = setupAutoApply({ reservation: { status: 'cancelled' } });
    expect((await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1' })).reason).toBe('terminal');
    expect(h1.txSpy).not.toHaveBeenCalled();

    vi.restoreAllMocks();
    const h2 = setupAutoApply({ reservation: { status: 'rejected' } });
    expect((await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1' })).reason).toBe('terminal');
    expect(h2.txSpy).not.toHaveBeenCalled();

    vi.restoreAllMocks();
    const h3 = setupAutoApply({});
    (prisma.reservation.findFirst as any).mockResolvedValue(null);
    expect((await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'missing' })).reason).toBe('reservation_missing');
    expect(h3.created).toHaveLength(0);
  });

  it('idempoten 2x: panggilan kedua tidak membuat klaim kedua', async () => {
    const h = setupAutoApply({ completedCount: 3 });
    const first = await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1' });
    const second = await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1' });
    expect(first.applied).toBe(true);
    expect(second.applied).toBe(true);
    expect(second.reason).toBe('idempotent');
    expect(h.nonLapseCreated()).toHaveLength(1);
  });

  it('booking_date null: ulang tahun tidak eligible, milestone 10% tetap jalan', async () => {
    const h = setupAutoApply({ completedCount: 3, reservation: { booking_date: null } });
    const res = await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1' });
    expect(res.applied).toBe(true);
    expect(res.discountPct).toBe(10);
    expect(res.redemptionType).toBe('milestone');
    expect(h.nonLapseCreated()[0]).toMatchObject({ discount_pct: 10, child_id: null });
  });

  it('P2002 conflict: booking tetap ada, hasil conflict tanpa klaim baru', async () => {
    const h = setupAutoApply({ completedCount: 3, createP2002: true });
    const res = await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1' });
    expect(res).toEqual({ applied: false, reason: 'conflict' });
    expect(h.nonLapseCreated()).toHaveLength(0);
    const stillThere = await prisma.reservation.findFirst({ where: { id: 'res-1' } } as any);
    expect(stillThere?.id).toBe('res-1');
  });

  it('recompute Des->Jan (tukar-tempat Fase 1 terbalik): birthday 30% di-step8 void, milestone 20% dibuat', async () => {
    const claim: any = {
      id: 'claim-1', cycle_number: 1, treatment_number: 8, discount_pct: 30,
      discount_amount: 60000, redemption_type: 'birthday', status: 'PENDING',
      reservation_id: 'res-1', active_claim_key: 'default-tenant:cust-1:1:30',
    };
    const h = setupAutoApply({
      completedCount: 7,
      activeClaim: claim,
      reservation: { booking_date: new Date('2027-01-09T02:00:00Z') },
    });
    const res = await loyaltyService.applyAutoLoyaltyForReservation({
      tenantId: 'default-tenant', reservationId: 'res-1', recomputePending: true, trigger: 'reschedule',
    });
    expect(res.applied).toBe(true);
    expect(res.discountPct).toBe(20);
    expect(h.getActiveClaim()).toMatchObject({ discount_pct: 20, redemption_type: 'milestone' });
    expect(h.updatedClaims.some((u: any) => u.data?.void_reason === 'auto_reconcile')).toBe(true);
    expect(h.getReservation()).toMatchObject({ discount_amount: 40000, loyalty_discount_pct: 20 });
  });

  it('recompute Jan->Des: milestone 20% void, birthday 30% mengambil slot milestone (tukar-tempat)', async () => {
    const claim: any = {
      id: 'claim-1', cycle_number: 1, treatment_number: 8, discount_pct: 20,
      discount_amount: 40000, redemption_type: 'milestone', status: 'PENDING',
      reservation_id: 'res-1', active_claim_key: 'default-tenant:cust-1:1:20',
    };
    const h = setupAutoApply({ completedCount: 7, activeClaim: claim });
    const res = await loyaltyService.applyAutoLoyaltyForReservation({
      tenantId: 'default-tenant', reservationId: 'res-1', recomputePending: true, trigger: 'reschedule',
    });
    expect(res.applied).toBe(true);
    expect(res.discountPct).toBe(30);
    expect(res.redemptionType).toBe('birthday');
    expect(h.nonLapseCreated().at(-1)).toMatchObject({ discount_pct: 30, redemption_type: 'birthday', child_id: 'c1', treatment_number: 8 });
  });

  it('recompute pct/type sama: nominal saja diperbarui, klaim tidak di-void/dibuat ulang', async () => {
    const claim: any = {
      id: 'claim-1', cycle_number: 1, treatment_number: 4, discount_pct: 30,
      discount_amount: 60000, redemption_type: 'birthday', status: 'PENDING',
      reservation_id: 'res-1', active_claim_key: 'default-tenant:cust-1:1:30',
    };
    const h = setupAutoApply({
      completedCount: 3,
      activeClaim: claim,
      reservation: { purchase_value: 300000 },
    });
    const res = await loyaltyService.applyAutoLoyaltyForReservation({
      tenantId: 'default-tenant', reservationId: 'res-1', recomputePending: true, trigger: 'update',
    });
    expect(res.applied).toBe(true);
    expect(h.updatedClaims).toHaveLength(1);
    expect(h.updatedClaims[0].data).toEqual({ discount_amount: 90000 });
    expect(h.nonLapseCreated()).toHaveLength(0);
    expect(h.getReservation().discount_amount).toBe(90000);
  });

  it('recompute lalu P2002: klaim lama ter-void terkompensasi reservasi ke manual + metadata null', async () => {
    const claim: any = {
      id: 'claim-1', cycle_number: 1, treatment_number: 8, discount_pct: 30,
      discount_amount: 60000, redemption_type: 'birthday', status: 'PENDING',
      reservation_id: 'res-1', active_claim_key: 'default-tenant:cust-1:1:30',
    };
    const h = setupAutoApply({
      completedCount: 7,
      activeClaim: claim,
      createP2002: true,
      reservation: { booking_date: new Date('2027-01-09T02:00:00Z') },
    });
    const res = await loyaltyService.applyAutoLoyaltyForReservation({
      tenantId: 'default-tenant', reservationId: 'res-1', recomputePending: true, trigger: 'reschedule',
    });
    expect(res).toEqual({ applied: false, reason: 'conflict' });
    expect(h.getActiveClaim().status).toBe('VOIDED');
    expect(h.getReservation()).toMatchObject({ discount_amount: null, loyalty_discount_pct: null, loyalty_redemption_type: null, pre_loyalty_discount_amount: null });
  });

  it('LAPSED idempoten: milestone terlewat dicatat sekali (nominal 0, kunci lapse:) meski dipanggil 2x', async () => {
    const h = setupAutoApply({
      completedCount: 5,
      customer: { loyalty_offset: 0, children: [], loyalty_redemptions: [] },
    });
    await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1' });
    await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1' });
    expect(h.lapseCreated()).toHaveLength(1);
    expect(h.lapseCreated()[0]).toMatchObject({
      status: 'LAPSED',
      source: 'milestone_lapse',
      discount_amount: 0,
      reservation_id: null,
      treatment_number: 4,
      discount_pct: 10,
      active_claim_key: 'lapse:default-tenant:cust-1:1:4',
    });
    expect(h.nonLapseCreated()).toHaveLength(0);
  });

  it('klaim CONFIRMED tidak pernah di-void oleh recompute', async () => {
    const claim: any = {
      id: 'claim-1', cycle_number: 1, treatment_number: 4, discount_pct: 30,
      discount_amount: 60000, redemption_type: 'birthday', status: 'CONFIRMED',
      reservation_id: 'res-1', active_claim_key: 'default-tenant:cust-1:1:30',
    };
    const h = setupAutoApply({ completedCount: 3, activeClaim: claim, reservation: { booking_date: new Date('2027-01-09T02:00:00Z') } });
    const res = await loyaltyService.applyAutoLoyaltyForReservation({
      tenantId: 'default-tenant', reservationId: 'res-1', recomputePending: true, trigger: 'reschedule',
    });
    expect(res.reason).toBe('idempotent');
    expect(h.updatedClaims).toHaveLength(0);
    expect(h.nonLapseCreated()).toHaveLength(0);
  });
});
