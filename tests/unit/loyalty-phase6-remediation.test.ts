import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loyaltyService } from '../../src/services/loyalty.service';
import { prisma } from '../../src/db/client';
import * as tenantSettingsConfig from '../../src/config/tenant-settings.config';

function setup(opts: {
  reservation?: any;
  completedCount?: number;
  customer?: any;
  activeClaim?: any;
  anyLedgerRow?: any;
  enabled?: boolean;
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
  const created: any[] = [];
  const customer: any = opts.customer ?? {
    loyalty_offset: 0,
    children: [{ id: 'c1', name: 'Adek', birth_date: new Date('2024-12-15T00:00:00Z') }],
    loyalty_redemptions: activeClaim ? [activeClaim] : [],
  };
  const tx: any = {
    reservation: {
      findFirst: vi.fn(async () => reservationRow),
      count: vi.fn(async () => opts.completedCount ?? 3),
      update: vi.fn(async ({ data }: any) => { reservationRow = { ...reservationRow, ...data }; return reservationRow; }),
    },
    customer: { findFirst: vi.fn(async () => customer) },
    loyaltyRedemption: {
      findFirst: vi.fn(async (args: any) => {
        const w = args?.where ?? {};
        if (w.reservation_id) {
          const hasStatusFilter = !!w.status;
          if (hasStatusFilter) return activeClaim && activeClaim.status !== 'VOIDED' && activeClaim.status !== 'LAPSED' ? activeClaim : null;
          if (opts.anyLedgerRow !== undefined) return opts.anyLedgerRow;
          return activeClaim ?? null;
        }
        if (w.active_claim_key) {
          const key = String(w.active_claim_key);
          return created.find((c) => c.active_claim_key === key) ?? null;
        }
        return null;
      }),
      findMany: vi.fn(async () => []),
      create: vi.fn(async ({ data }: any) => { created.push(data); activeClaim = { id: `claim-${created.length}`, ...data }; return data; }),
      update: vi.fn(async ({ where, data }: any) => { if (activeClaim && String(activeClaim.id) === String(where.id)) Object.assign(activeClaim, data); return activeClaim; }),
      updateMany: vi.fn(async () => ({ count: 0 })),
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
  vi.spyOn(prisma, '$transaction').mockImplementation(async (cb: any) => cb(tx));
  return { created, getReservation: () => reservationRow, nonLapseCreated: () => created.filter((c) => !String(c.active_claim_key ?? '').startsWith('lapse:')) };
}

describe('[AG] Fase 6 remediation — loyalty legacy/override/pause-resume', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('K-1: legacy + manualDiscountAmount sama dengan existing (0) -> legacy_preserved, metadata tidak berubah', async () => {
    const h = setup({
      reservation: { discount_amount: 0, loyalty_discount_pct: 30, loyalty_redemption_type: 'milestone', pre_loyalty_discount_amount: null },
      anyLedgerRow: null,
      activeClaim: null,
    });
    const res = await loyaltyService.applyAutoLoyaltyForReservation({
      tenantId: 'default-tenant', reservationId: 'res-1', manualDiscountAmount: 0,
    });
    expect(res.applied).toBe(false);
    expect(res.reason).toBe('legacy_preserved');
    expect(h.nonLapseCreated()).toHaveLength(0);
    expect(h.getReservation()).toMatchObject({ discount_amount: 0, loyalty_discount_pct: 30, loyalty_redemption_type: 'milestone' });
  });

  it('K-1: legacy + manualDiscountAmount berbeda dari existing -> legacy_manual_override, metadata dibersihkan, tanpa klaim retroaktif', async () => {
    const h = setup({
      reservation: { discount_amount: 7000, loyalty_discount_pct: 30, loyalty_redemption_type: 'milestone', pre_loyalty_discount_amount: null, purchase_value: 200000 },
      anyLedgerRow: null,
      activeClaim: null,
    });
    const res = await loyaltyService.applyAutoLoyaltyForReservation({
      tenantId: 'default-tenant', reservationId: 'res-1', manualDiscountAmount: 0,
    });
    expect(res.applied).toBe(false);
    expect(res.reason).toBe('legacy_manual_override');
    expect(h.nonLapseCreated()).toHaveLength(0);
    // override manual diterapkan (0), metadata loyalty dibersihkan; TANPA klaim retroaktif
    expect(h.getReservation()).toMatchObject({ discount_amount: null, loyalty_discount_pct: null, loyalty_redemption_type: null, pre_loyalty_discount_amount: null });
  });

  it('K-2: Fase-2 tanpa manual (pct ada, pre_loyalty null) tapi ADA ledger VOIDED -> BUKAN legacy, klaim dibuat ulang (pause->resume / cancel->reactivate)', async () => {
    const h = setup({
      reservation: { discount_amount: 60000, loyalty_discount_pct: 30, loyalty_redemption_type: 'milestone', pre_loyalty_discount_amount: null, purchase_value: 200000, status: 'confirmed' },
      activeClaim: null, // tidak ada klaim aktif (sudah di-VOID saat pause/cancel)
      anyLedgerRow: { id: 'old-voided', status: 'VOIDED', reservation_id: 'res-1' }, // ada jejak ledger
      completedCount: 3,
    });
    const res = await loyaltyService.applyAutoLoyaltyForReservation({
      tenantId: 'default-tenant', reservationId: 'res-1', trigger: 'series_resume',
    });
    expect(res.applied).toBe(true);
    expect(res.reason).toBe('applied');
    expect(h.nonLapseCreated().length).toBeGreaterThanOrEqual(1);
  });

  it('K-2: legacy asli (tanpa ledger & tanpa pernah ada ledger) tetap preserved', async () => {
    const h = setup({
      reservation: { discount_amount: 99999, loyalty_discount_pct: 30, loyalty_redemption_type: 'birthday', pre_loyalty_discount_amount: null },
      activeClaim: null,
      anyLedgerRow: null,
    });
    const res = await loyaltyService.applyAutoLoyaltyForReservation({ tenantId: 'default-tenant', reservationId: 'res-1' });
    expect(res.applied).toBe(false);
    expect(res.reason).toBe('legacy_preserved');
    expect(h.nonLapseCreated()).toHaveLength(0);
    expect(h.getReservation()).toMatchObject({ discount_amount: 99999, loyalty_discount_pct: 30, loyalty_redemption_type: 'birthday' });
  });
});
