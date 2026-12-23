import { describe, expect, it, vi, beforeEach } from 'vitest';
import { loyaltyService, LoyaltyInputError } from '../../src/services/loyalty.service';
import { prisma } from '../../src/db/client';
import * as tenantSettingsConfig from '../../src/config/tenant-settings.config';

/**
 * [AG] Fase 2: adjustCustomerLoyaltyBaseline adversarial.
 * - mapping slot dari config.milestones (BUKAN default treatment 4)
 * - input tak valid -> LoyaltyInputError 400 sebelum mutasi
 * - sinkronisasi diff append-only (void) + idempoten
 */
function setupBaseline(opts: { existingOffline?: any[]; completedCount?: number } = {}) {
  const rows: any[] = (opts.existingOffline ?? []).map((r) => ({ ...r }));
  const created: any[] = [];
  const updated: any[] = [];

  const tx: any = {
    customer: { updateMany: vi.fn(async () => ({ count: 1 })) },
    reservation: { count: vi.fn(async () => opts.completedCount ?? 0) },
    loyaltyRedemption: {
      findMany: vi.fn(async () => rows.filter((r) => r.status === 'PENDING' || r.status === 'CONFIRMED')),
      findFirst: vi.fn(async ({ where }: any) => {
        if (where?.active_claim_key) {
          return rows.find((r) => r.active_claim_key && r.active_claim_key === where.active_claim_key) ?? null;
        }
        if (Array.isArray(where?.OR)) {
          for (const cond of where.OR) {
            if (cond.active_claim_key) {
              const found = rows.find((r) => r.active_claim_key && r.active_claim_key === cond.active_claim_key);
              if (found) return found;
            } else {
              const found = rows.find((r) =>
                r.tenant_id === cond.tenant_id &&
                r.customer_id === cond.customer_id &&
                r.cycle_number === cond.cycle_number &&
                r.treatment_number === cond.treatment_number &&
                r.source === cond.source &&
                (cond.status?.in ? cond.status.in.includes(r.status) : r.status === cond.status)
              );
              if (found) return found;
            }
          }
          return null;
        }
        return null;
      }),
      create: vi.fn(async ({ data }: any) => {
        const row = { id: `new-${rows.length + 1}`, ...data };
        rows.push(row);
        created.push(data);
        return row;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        updated.push({ where, data });
        const row = rows.find((r) => String(r.id) === String(where.id));
        if (row) Object.assign(row, data);
        return row;
      }),
    },
  };

  vi.spyOn(tenantSettingsConfig, 'getLoyaltySettings').mockResolvedValue({
    ...tenantSettingsConfig.DEFAULT_LOYALTY_SETTINGS,
    enabled: true,
    guidanceEnabled: false,
  } as any);
  vi.spyOn(loyaltyService, 'getCustomerLoyaltySummary').mockResolvedValue({} as any);
  const txSpy = vi.spyOn(prisma, '$transaction').mockImplementation(async (cb: any) => cb(tx));
  return { tx, txSpy, rows, created, updated };
}

function offlineRow(id: string, pct: number, treatmentNumber: number) {
  return {
    id,
    tenant_id: 'default-tenant',
    customer_id: 'cust-1',
    cycle_number: 1,
    treatment_number: treatmentNumber,
    discount_pct: pct,
    redemption_type: 'milestone',
    source: 'offline_card',
    status: 'CONFIRMED',
    // [Fase 6] key format slot (baru)
    active_claim_key: `default-tenant:cust-1:1:${treatmentNumber}`,
  };
}

describe('[AG] Fase 2 adjustCustomerLoyaltyBaseline (validasi config + diff append-only)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('milestone tanpa treatmentNumber diturunkan dari config (20% -> treatment 8, BUKAN default 4)', async () => {
    const h = setupBaseline();
    await loyaltyService.adjustCustomerLoyaltyBaseline('default-tenant', 'cust-1', {
      offset: 0,
      usedOfflineSlots: [{ discountPct: 20, redemptionType: 'milestone' }],
    });
    expect(h.created).toHaveLength(1);
    expect(h.created[0]).toMatchObject({ discount_pct: 20, treatment_number: 8, redemption_type: 'milestone', source: 'offline_card' });
  });

  it('pct tak dikenal (99%) ditolak 400 sebelum transaksi apa pun', async () => {
    const h = setupBaseline();
    await expect(
      loyaltyService.adjustCustomerLoyaltyBaseline('default-tenant', 'cust-1', {
        offset: 0,
        usedOfflineSlots: [{ discountPct: 99, redemptionType: 'milestone' }],
      })
    ).rejects.toBeInstanceOf(LoyaltyInputError);
    await expect(
      loyaltyService.adjustCustomerLoyaltyBaseline('default-tenant', 'cust-1', {
        offset: 0,
        usedOfflineSlots: [{ discountPct: 99, redemptionType: 'milestone' }],
      })
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(h.txSpy).not.toHaveBeenCalled();
    expect(h.created).toHaveLength(0);
  });

  it('treatmentNumber milestone yang tidak cocok dengan pct-nya ditolak', async () => {
    const h = setupBaseline();
    await expect(
      loyaltyService.adjustCustomerLoyaltyBaseline('default-tenant', 'cust-1', {
        offset: 0,
        usedOfflineSlots: [{ discountPct: 10, treatmentNumber: 8, redemptionType: 'milestone' }],
      })
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(h.txSpy).not.toHaveBeenCalled();
  });

  it('birthday tanpa treatmentNumber ditolak; pct birthday salah juga ditolak', async () => {
    const h = setupBaseline();
    await expect(
      loyaltyService.adjustCustomerLoyaltyBaseline('default-tenant', 'cust-1', {
        offset: 0,
        usedOfflineSlots: [{ discountPct: 30, redemptionType: 'birthday' }],
      })
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      loyaltyService.adjustCustomerLoyaltyBaseline('default-tenant', 'cust-1', {
        offset: 0,
        usedOfflineSlots: [{ discountPct: 20, treatmentNumber: 5, redemptionType: 'birthday' }],
      })
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(h.txSpy).not.toHaveBeenCalled();
  });

  it('birthday valid memakai treatmentNumber kiriman + pct config', async () => {
    const h = setupBaseline();
    await loyaltyService.adjustCustomerLoyaltyBaseline('default-tenant', 'cust-1', {
      offset: 0,
      usedOfflineSlots: [{ discountPct: 30, treatmentNumber: 5, redemptionType: 'birthday' }],
    });
    expect(h.created[0]).toMatchObject({ discount_pct: 30, treatment_number: 5, redemption_type: 'birthday' });
  });

  it('diff: slot offline yang tidak lagi dipilih di-VOID append-only (baseline_sync_removed)', async () => {
    const h = setupBaseline({ existingOffline: [offlineRow('row-10', 10, 4), offlineRow('row-20', 20, 8)] });
    await loyaltyService.adjustCustomerLoyaltyBaseline('default-tenant', 'cust-1', {
      offset: 0,
      usedOfflineSlots: [{ discountPct: 10, redemptionType: 'milestone' }],
    });
    expect(h.updated).toHaveLength(1);
    expect(h.updated[0].where).toEqual({ id: 'row-20' });
    expect(h.updated[0].data).toMatchObject({ status: 'VOIDED', active_claim_key: null, void_reason: 'baseline_sync_removed' });
    expect(h.created).toHaveLength(0);
    expect(h.rows.find((r) => r.id === 'row-10').status).toBe('CONFIRMED');
  });

  it('diff tambah baru saja + panggilan kedua idempoten penuh (tanpa create/void baru)', async () => {
    const h = setupBaseline({ existingOffline: [offlineRow('row-10', 10, 4)] });
    const payload = {
      offset: 0,
      usedOfflineSlots: [
        { discountPct: 10, redemptionType: 'milestone' as const },
        { discountPct: 20, redemptionType: 'milestone' as const },
      ],
    };
    await loyaltyService.adjustCustomerLoyaltyBaseline('default-tenant', 'cust-1', payload);
    expect(h.created).toHaveLength(1);
    expect(h.created[0]).toMatchObject({ discount_pct: 20, treatment_number: 8 });

    await loyaltyService.adjustCustomerLoyaltyBaseline('default-tenant', 'cust-1', payload);
    expect(h.created).toHaveLength(1);
    expect(h.updated).toHaveLength(0);
  });

  it('usedOfflineSlots undefined: offset saja, tidak ada void/create slot', async () => {
    const h = setupBaseline({ existingOffline: [offlineRow('row-10', 10, 4)] });
    await loyaltyService.adjustCustomerLoyaltyBaseline('default-tenant', 'cust-1', { offset: 2 });
    expect(h.tx.loyaltyRedemption.findMany).not.toHaveBeenCalled();
    expect(h.created).toHaveLength(0);
    expect(h.updated).toHaveLength(0);
    expect(h.rows[0].status).toBe('CONFIRMED');
  });

  it('usedOfflineSlots [] eksplisit: semua slot offline aktif di-void', async () => {
    const h = setupBaseline({ existingOffline: [offlineRow('row-10', 10, 4)] });
    await loyaltyService.adjustCustomerLoyaltyBaseline('default-tenant', 'cust-1', { offset: 0, usedOfflineSlots: [] });
    expect(h.updated).toHaveLength(1);
    expect(h.rows[0].status).toBe('VOIDED');
    expect(h.created).toHaveLength(0);
  });
  it('[Fase 6][S-1] row aktif dengan key lama (format pct) dinormalkan ke key slot saat masih diinginkan', async () => {
    const oldKeyRow = {
      id: 'row-old',
      tenant_id: 'default-tenant',
      customer_id: 'cust-1',
      cycle_number: 1,
      treatment_number: 8,
      discount_pct: 20,
      redemption_type: 'milestone',
      source: 'offline_card',
      status: 'CONFIRMED',
      active_claim_key: 'default-tenant:cust-1:1:20',
    };
    const h = setupBaseline({ existingOffline: [oldKeyRow] });
    await loyaltyService.adjustCustomerLoyaltyBaseline('default-tenant', 'cust-1', {
      offset: 0,
      usedOfflineSlots: [{ discountPct: 20, redemptionType: 'milestone' }],
    });
    expect(h.created).toHaveLength(0);
    expect(h.updated).toHaveLength(1);
    expect(h.updated[0]).toMatchObject({ where: { id: 'row-old' }, data: { active_claim_key: 'default-tenant:cust-1:1:8' } });
  });

});
