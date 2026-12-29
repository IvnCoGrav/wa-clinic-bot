import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { prisma } from '../../src/db/client';
import { LabelReconciliationService } from '../../src/services/label-reconciliation.service';
import { labelSyncService } from '../../src/services/label-sync.service';
import { getCustomerRepository, InMemoryCustomerRepository } from '../../src/repositories/customer.repository';

describe('LabelReconciliationService - cap & flag guard', () => {
  const origTenantFind = (prisma.tenant as any).findUnique;
  const origLabelFindFirst = (prisma.label as any).findFirst;
  const origCustomerFindMany = (prisma.customer as any).findMany;
  const origCustomerUpdate = (prisma.customer as any).update;

  beforeEach(() => {
    (prisma.tenant as any).findUnique = vi.fn();
    (prisma.label as any).findFirst = vi.fn();
    (prisma.customer as any).findMany = vi.fn();
    (prisma.customer as any).update = vi.fn().mockResolvedValue({});
  });

  afterEach(() => {
    (prisma.tenant as any).findUnique = origTenantFind;
    (prisma.label as any).findFirst = origLabelFindFirst;
    (prisma.customer as any).findMany = origCustomerFindMany;
    (prisma.customer as any).update = origCustomerUpdate;
    vi.restoreAllMocks();
  });

  it('flag OFF -> 0 panggilan seam WAHA dan tidak ada warning batas 25 yang menyesatkan', async () => {
    (prisma.tenant as any).findUnique.mockResolvedValue({ sync_labels_to_whatsapp: false, whatsapp_provider: 'WAHA' });
    (prisma.label as any).findFirst.mockResolvedValue({ id: 'lbl-hold' });
    // 30 customer drift (lebih dari 25)
    const drifters = Array.from({ length: 30 }, (_, i) => ({ id: 'c' + i, phone: '6281' + i, is_hold_labeled: false }));
    const repo = getCustomerRepository() as InMemoryCustomerRepository;
    for (const d of drifters) repo.seed({ id: d.id, phone: d.phone, tenant_id: 't1', is_hold_labeled: false, is_admin_labeled: false });
    (prisma.customer as any).findMany
      .mockResolvedValueOnce(drifters) // pendingCustomers
      .mockResolvedValueOnce([]); // nonHoldCustomers

    const spy = vi.spyOn(labelSyncService, 'syncCustomerLabelsToWhatsApp').mockResolvedValue({ status: 'disabled' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const svc = new LabelReconciliationService();
    const res = await svc.reconcileLabels('t1');

    expect(res.driftsFound).toBe(30);
    expect(res.driftsFixed).toBe(30);
    expect(spy).toHaveBeenCalledTimes(0);
    expect(warn.mock.calls.some((c) => String(c[0]).includes('dibatasi 25'))).toBe(false);
  });

  it('flag ON + >25 drift -> seam WAHA dipanggil maksimal 25 kali', async () => {
    (prisma.tenant as any).findUnique.mockResolvedValue({ sync_labels_to_whatsapp: true, whatsapp_provider: 'WAHA' });
    (prisma.label as any).findFirst.mockResolvedValue({ id: 'lbl-hold' });
    const drifters = Array.from({ length: 30 }, (_, i) => ({ id: 'c' + i, phone: '6281' + i, is_hold_labeled: false }));
    const repo = getCustomerRepository() as InMemoryCustomerRepository;
    for (const d of drifters) repo.seed({ id: d.id, phone: d.phone, tenant_id: 't1', is_hold_labeled: false, is_admin_labeled: false });
    (prisma.customer as any).findMany
      .mockResolvedValueOnce(drifters)
      .mockResolvedValueOnce([]);

    const spy = vi.spyOn(labelSyncService, 'syncCustomerLabelsToWhatsApp').mockResolvedValue({ status: 'ok' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const svc = new LabelReconciliationService();
    const res = await svc.reconcileLabels('t1');

    expect(res.driftsFound).toBe(30);
    expect(res.driftsFixed).toBe(30);
    expect(spy).toHaveBeenCalledTimes(25);
    expect(warn.mock.calls.some((c) => String(c[0]).includes('dibatasi 25'))).toBe(true);
  });

  it('Hold belum dipetakan (waha_label_id null) -> skip tanpa panggil seam WAHA', async () => {
    (prisma.tenant as any).findUnique.mockResolvedValue({ sync_labels_to_whatsapp: true, whatsapp_provider: 'WAHA' });
    (prisma.label as any).findFirst.mockResolvedValue(null); // tidak ada hold terpetakan
    const drifters = [{ id: 'c1', phone: '6281', is_hold_labeled: false }];
    const repo = getCustomerRepository() as InMemoryCustomerRepository;
    for (const d of drifters) repo.seed({ id: d.id, phone: d.phone, tenant_id: 't1', is_hold_labeled: false, is_admin_labeled: false });
    (prisma.customer as any).findMany
      .mockResolvedValueOnce(drifters)
      .mockResolvedValueOnce([]);

    const spy = vi.spyOn(labelSyncService, 'syncCustomerLabelsToWhatsApp').mockResolvedValue({ status: 'ok' });

    const svc = new LabelReconciliationService();
    const res = await svc.reconcileLabels('t1');

    expect(res.driftsFound).toBe(1);
    expect(res.driftsFixed).toBe(1);
    expect(spy).not.toHaveBeenCalled();
  });
});
