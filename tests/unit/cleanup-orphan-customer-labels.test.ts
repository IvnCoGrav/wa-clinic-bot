import { describe, expect, it, vi } from 'vitest';
import { cleanupOrphanCustomerLabels } from '../../scripts/cleanup-orphan-customer-labels';

type LabelRow = { id: string; name: string; tenant_id?: string };

type CustomerLabelRow = {
  customer_id: string;
  label_id: string;
  customer?: {
    id?: string;
    tenant_id?: string;
    phone?: string | null;
    is_hold_labeled?: boolean | null;
    is_admin_labeled?: boolean | null;
  } | null;
  label?: { id?: string; name?: string | null } | null;
};

function makePrismaMock(args: {
  labels: LabelRow[];
  customerLabelRows: CustomerLabelRow[];
  deleteManyResult?: { count: number } | ((params: any) => { count: number } | Promise<{ count: number }>);
}) {
  const deleteMany = vi.fn(async (params: any) => {
    if (typeof args.deleteManyResult === 'function') {
      return await args.deleteManyResult(params);
    }
    return args.deleteManyResult ?? { count: 0 };
  });

  const labelDelete = vi.fn(async () => {
    throw new Error('label.delete should not be called');
  });
  const labelUpdate = vi.fn(async () => {
    throw new Error('label.update should not be called');
  });

  const findManyLabels = vi.fn(async (params: any) => {
    const tenantId = params?.where?.tenant_id;
    if (!tenantId) return args.labels;
    return args.labels.filter((l) => l.tenant_id === tenantId);
  });

  const findManyCustomerLabels = vi.fn(async (params: any) => {
    const inIds: string[] = params?.where?.label_id?.in ?? [];
    const tenantId = params?.where?.customer?.tenant_id;
    return args.customerLabelRows.filter((row) => {
      if (!inIds.includes(row.label_id)) return false;
      if (tenantId && row.customer?.tenant_id !== tenantId) return false;
      return true;
    });
  });

  return {
    label: {
      findMany: findManyLabels,
      delete: labelDelete,
      update: labelUpdate,
    },
    customerLabel: {
      findMany: findManyCustomerLabels,
      deleteMany,
    },
    _spies: { deleteMany, labelDelete, labelUpdate, findManyLabels, findManyCustomerLabels },
  };
}

describe('cleanupOrphanCustomerLabels', () => {
  it('dry-run: menghitung orphan Hold/Admin saja, tidak menyentuh Favorites/non-status, tanpa delete', async () => {
    const prisma = makePrismaMock({
      labels: [
        { id: 'lbl-hold', name: 'Hold', tenant_id: 't1' },
        { id: 'lbl-admin', name: 'Admin (CS)', tenant_id: 't1' },
        { id: 'lbl-fav', name: 'Favorites', tenant_id: 't1' },
        { id: 'lbl-pending', name: 'Pending Payment', tenant_id: 't1' },
      ],
      customerLabelRows: [
        {
          customer_id: 'c-orphan-hold',
          label_id: 'lbl-hold',
          customer: { id: 'c-orphan-hold', tenant_id: 't1', phone: '6281', is_hold_labeled: false, is_admin_labeled: false },
          label: { id: 'lbl-hold', name: 'Hold' },
        },
        {
          customer_id: 'c-valid-hold',
          label_id: 'lbl-hold',
          customer: { id: 'c-valid-hold', tenant_id: 't1', phone: '6282', is_hold_labeled: true, is_admin_labeled: false },
          label: { id: 'lbl-hold', name: 'Hold' },
        },
        {
          customer_id: 'c-orphan-admin',
          label_id: 'lbl-admin',
          customer: { id: 'c-orphan-admin', tenant_id: 't1', phone: '6283', is_hold_labeled: false, is_admin_labeled: false },
          label: { id: 'lbl-admin', name: 'Admin (CS)' },
        },
        {
          customer_id: 'c-fav',
          label_id: 'lbl-fav',
          customer: { id: 'c-fav', tenant_id: 't1', phone: '6284', is_hold_labeled: false, is_admin_labeled: false },
          label: { id: 'lbl-fav', name: 'Favorites' },
        },
        {
          customer_id: 'c-pending',
          label_id: 'lbl-pending',
          customer: { id: 'c-pending', tenant_id: 't1', phone: '6285', is_hold_labeled: false, is_admin_labeled: false },
          label: { id: 'lbl-pending', name: 'Pending Payment' },
        },
      ],
    });

    const result = await cleanupOrphanCustomerLabels({ apply: false, prismaClient: prisma });

    expect(result.mode).toBe('dry-run');
    expect(result.statusLabels).toBe(2);
    expect(result.scannedRows).toBe(3); // Hold+Hold+Admin; Favorites/Pending tidak masuk query status
    expect(result.orphanRows).toBe(2);
    expect(result.deletedRows).toBe(0);
    expect(result.samples).toHaveLength(2);
    expect(result.samples.map((s) => `${s.kind}:${s.customer_id}:${s.label_id}`).sort()).toEqual([
      'admin:c-orphan-admin:lbl-admin',
      'hold:c-orphan-hold:lbl-hold',
    ]);

    expect(prisma._spies.deleteMany).not.toHaveBeenCalled();
    expect(prisma._spies.labelDelete).not.toHaveBeenCalled();
    expect(prisma._spies.labelUpdate).not.toHaveBeenCalled();

    // Pastikan query customerLabel hanya untuk label status (Hold/Admin), bukan Favorites/Pending.
    const whereArg = prisma._spies.findManyCustomerLabels.mock.calls[0]?.[0]?.where;
    expect(whereArg.label_id.in.sort()).toEqual(['lbl-admin', 'lbl-hold']);
  });

  it('apply: menghapus hanya orphan Hold/Admin dengan OR pasangan; baris valid/Favorites tidak dihapus', async () => {
    const prisma = makePrismaMock({
      labels: [
        { id: 'lbl-hold', name: 'Hold', tenant_id: 't1' },
        { id: 'lbl-admin', name: 'Admin (CS)', tenant_id: 't1' },
        { id: 'lbl-fav', name: 'Favorites', tenant_id: 't1' },
      ],
      customerLabelRows: [
        {
          customer_id: 'c-orphan-hold',
          label_id: 'lbl-hold',
          customer: { id: 'c-orphan-hold', tenant_id: 't1', phone: '6281', is_hold_labeled: false, is_admin_labeled: false },
          label: { id: 'lbl-hold', name: 'Hold' },
        },
        {
          customer_id: 'c-valid-hold',
          label_id: 'lbl-hold',
          customer: { id: 'c-valid-hold', tenant_id: 't1', phone: '6282', is_hold_labeled: true, is_admin_labeled: false },
          label: { id: 'lbl-hold', name: 'Hold' },
        },
        {
          customer_id: 'c-orphan-admin',
          label_id: 'lbl-admin',
          customer: { id: 'c-orphan-admin', tenant_id: 't1', phone: '6283', is_hold_labeled: false, is_admin_labeled: false },
          label: { id: 'lbl-admin', name: 'Admin (CS)' },
        },
        {
          customer_id: 'c-fav',
          label_id: 'lbl-fav',
          customer: { id: 'c-fav', tenant_id: 't1', phone: '6284', is_hold_labeled: false, is_admin_labeled: false },
          label: { id: 'lbl-fav', name: 'Favorites' },
        },
      ],
      deleteManyResult: async (params: any) => ({ count: params?.where?.OR?.length ?? 0 }),
    });

    const result = await cleanupOrphanCustomerLabels({ apply: true, prismaClient: prisma });

    expect(result.mode).toBe('apply');
    expect(result.orphanRows).toBe(2);
    expect(result.deletedRows).toBe(2);
    expect(prisma._spies.deleteMany).toHaveBeenCalledTimes(1);

    const deleteArg = prisma._spies.deleteMany.mock.calls[0]?.[0];
    const orPairs = deleteArg?.where?.OR ?? [];
    expect(orPairs).toEqual(
      expect.arrayContaining([
        { customer_id: 'c-orphan-hold', label_id: 'lbl-hold' },
        { customer_id: 'c-orphan-admin', label_id: 'lbl-admin' },
      ]),
    );
    expect(orPairs).toHaveLength(2);
    // Pastikan baris valid / Favorites tidak ikut.
    expect(orPairs).not.toEqual(expect.arrayContaining([{ customer_id: 'c-valid-hold', label_id: 'lbl-hold' }]));
    expect(orPairs).not.toEqual(expect.arrayContaining([{ customer_id: 'c-fav', label_id: 'lbl-fav' }]));

    expect(prisma._spies.labelDelete).not.toHaveBeenCalled();
    expect(prisma._spies.labelUpdate).not.toHaveBeenCalled();
  });

  it('tenantId filter: hanya memproses tenant target dan label.findMany difilter tenant', async () => {
    const prisma = makePrismaMock({
      labels: [
        { id: 'lbl-hold-t1', name: 'Hold', tenant_id: 't1' },
        { id: 'lbl-hold-t2', name: 'Hold', tenant_id: 't2' },
      ],
      customerLabelRows: [
        {
          customer_id: 'c-t1',
          label_id: 'lbl-hold-t1',
          customer: { id: 'c-t1', tenant_id: 't1', phone: '6281', is_hold_labeled: false, is_admin_labeled: false },
          label: { id: 'lbl-hold-t1', name: 'Hold' },
        },
        {
          customer_id: 'c-t2',
          label_id: 'lbl-hold-t2',
          customer: { id: 'c-t2', tenant_id: 't2', phone: '6282', is_hold_labeled: false, is_admin_labeled: false },
          label: { id: 'lbl-hold-t2', name: 'Hold' },
        },
      ],
      deleteManyResult: { count: 1 },
    });

    const result = await cleanupOrphanCustomerLabels({ apply: true, tenantId: 't1', prismaClient: prisma });

    expect(prisma._spies.findManyLabels).toHaveBeenCalledWith({
      where: { tenant_id: 't1' },
      select: { id: true, name: true, tenant_id: true },
    });
    expect(result.tenantId).toBe('t1');
    expect(result.statusLabels).toBe(1);
    expect(result.scannedRows).toBe(1);
    expect(result.orphanRows).toBe(1);
    expect(result.deletedRows).toBe(1);

    const deleteArg = prisma._spies.deleteMany.mock.calls[0]?.[0];
    expect(deleteArg.where.OR).toEqual([{ customer_id: 'c-t1', label_id: 'lbl-hold-t1' }]);
  });

  it('tanpa label Hold/Admin: statusLabels=0, orphanRows=0, tanpa query customerLabel/deleteMany', async () => {
    const prisma = makePrismaMock({
      labels: [
        { id: 'lbl-fav', name: 'Favorites', tenant_id: 't1' },
        { id: 'lbl-pending', name: 'Pending Payment', tenant_id: 't1' },
      ],
      customerLabelRows: [],
    });

    const result = await cleanupOrphanCustomerLabels({ apply: true, prismaClient: prisma });

    expect(result.statusLabels).toBe(0);
    expect(result.orphanRows).toBe(0);
    expect(result.deletedRows).toBe(0);
    expect(result.samples).toEqual([]);
    expect(prisma._spies.findManyCustomerLabels).not.toHaveBeenCalled();
    expect(prisma._spies.deleteMany).not.toHaveBeenCalled();
  });

  it('adversarial: Holding/Pending/Favorites bukan orphan; null/undefined bukan false; Skip orphan admin saat boolean false', async () => {
    const prisma = makePrismaMock({
      labels: [
        { id: 'lbl-holding', name: 'Holding', tenant_id: 't1' },
        { id: 'lbl-pending', name: 'Pending Payment', tenant_id: 't1' },
        { id: 'lbl-fav', name: 'Favorites', tenant_id: 't1' },
        { id: 'lbl-hold', name: 'Hold', tenant_id: 't1' },
        { id: 'lbl-skip', name: 'Skip', tenant_id: 't1' },
      ],
      customerLabelRows: [
        {
          customer_id: 'c-holding',
          label_id: 'lbl-holding',
          customer: { id: 'c-holding', tenant_id: 't1', phone: '6281', is_hold_labeled: false, is_admin_labeled: false },
          label: { id: 'lbl-holding', name: 'Holding' },
        },
        {
          customer_id: 'c-pending',
          label_id: 'lbl-pending',
          customer: { id: 'c-pending', tenant_id: 't1', phone: '6282', is_hold_labeled: false, is_admin_labeled: false },
          label: { id: 'lbl-pending', name: 'Pending Payment' },
        },
        {
          customer_id: 'c-fav',
          label_id: 'lbl-fav',
          customer: { id: 'c-fav', tenant_id: 't1', phone: '6283', is_hold_labeled: false, is_admin_labeled: false },
          label: { id: 'lbl-fav', name: 'Favorites' },
        },
        {
          customer_id: 'c-hold-null',
          label_id: 'lbl-hold',
          customer: { id: 'c-hold-null', tenant_id: 't1', phone: '6284', is_hold_labeled: null, is_admin_labeled: false },
          label: { id: 'lbl-hold', name: 'Hold' },
        },
        {
          customer_id: 'c-hold-undef',
          label_id: 'lbl-hold',
          customer: { id: 'c-hold-undef', tenant_id: 't1', phone: '6285', is_hold_labeled: undefined, is_admin_labeled: false },
          label: { id: 'lbl-hold', name: 'Hold' },
        },
        {
          customer_id: 'c-skip-orphan',
          label_id: 'lbl-skip',
          customer: { id: 'c-skip-orphan', tenant_id: 't1', phone: '6286', is_hold_labeled: false, is_admin_labeled: false },
          label: { id: 'lbl-skip', name: 'Skip' },
        },
        {
          customer_id: 'c-skip-valid',
          label_id: 'lbl-skip',
          customer: { id: 'c-skip-valid', tenant_id: 't1', phone: '6287', is_hold_labeled: false, is_admin_labeled: true },
          label: { id: 'lbl-skip', name: 'Skip' },
        },
      ],
    });

    const result = await cleanupOrphanCustomerLabels({ apply: false, prismaClient: prisma });

    // Status labels yang terdeteksi hanya Hold & Skip (bukan Holding/Pending/Favorites)
    expect(result.statusLabels).toBe(2);
    // Hanya row status labels yang discan (hold-null, hold-undef, skip-orphan, skip-valid)
    expect(result.scannedRows).toBe(4);
    // Hanya Skip orphan yang lolos (boolean === false). Hold null/undefined bukan orphan.
    expect(result.orphanRows).toBe(1);
    expect(result.samples).toEqual([
      {
        customer_id: 'c-skip-orphan',
        label_id: 'lbl-skip',
        label_name: 'Skip',
        kind: 'admin',
        phone: '6286',
      },
    ]);

    const whereArg = prisma._spies.findManyCustomerLabels.mock.calls[0]?.[0]?.where;
    expect(whereArg.label_id.in.sort()).toEqual(['lbl-hold', 'lbl-skip']);
    expect(prisma._spies.deleteMany).not.toHaveBeenCalled();
  });

  it('chunking: >200 orphan dihapus dalam beberapa batch deleteMany, deletedRows akumulatif', async () => {
    const labels = [{ id: 'lbl-hold', name: 'Hold', tenant_id: 't1' }];
    const customerLabelRows: CustomerLabelRow[] = [];
    for (let i = 0; i < 205; i++) {
      const customerId = `c-${String(i).padStart(4, '0')}`;
      customerLabelRows.push({
        customer_id: customerId,
        label_id: 'lbl-hold',
        customer: { id: customerId, tenant_id: 't1', phone: `628${i}`, is_hold_labeled: false, is_admin_labeled: false },
        label: { id: 'lbl-hold', name: 'Hold' },
      });
    }

    const prisma = makePrismaMock({
      labels,
      customerLabelRows,
      deleteManyResult: async (params: any) => ({ count: params?.where?.OR?.length ?? 0 }),
    });

    const result = await cleanupOrphanCustomerLabels({ apply: true, prismaClient: prisma });

    expect(result.orphanRows).toBe(205);
    expect(result.deletedRows).toBe(205);
    expect(result.samples).toHaveLength(20);
    expect(prisma._spies.deleteMany).toHaveBeenCalledTimes(2);

    const firstBatch = prisma._spies.deleteMany.mock.calls[0]?.[0]?.where?.OR;
    const secondBatch = prisma._spies.deleteMany.mock.calls[1]?.[0]?.where?.OR;
    expect(firstBatch).toHaveLength(200);
    expect(secondBatch).toHaveLength(5);

    // Semua pasangan unik terhapus.
    const allPairs = [...firstBatch, ...secondBatch].map((p: any) => `${p.customer_id}|${p.label_id}`);
    expect(new Set(allPairs).size).toBe(205);
  });
});
