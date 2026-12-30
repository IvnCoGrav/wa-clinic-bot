import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { prisma } from '../../src/db/client';

const resolvePhoneForLidMock = vi.fn();
const resolveLidForPhoneMock = vi.fn();
const getWahaClientForTenantMock = vi.fn();
const runExclusiveMock = vi.fn(async (_key: string, fn: () => Promise<any>) => fn());
const applyLabelAssociationRowChangeMock = vi.fn();

vi.mock('../../src/services/label-identity.service', () => ({
  labelIdentityService: {
    resolvePhoneForLid: (...args: any[]) => resolvePhoneForLidMock(...args),
    resolveLidForPhone: (...args: any[]) => resolveLidForPhoneMock(...args),
  },
}));

vi.mock('../../src/integrations/whatsapp/factory', () => ({
  getWahaClientForTenant: (...args: any[]) => getWahaClientForTenantMock(...args),
}));

vi.mock('../../src/services/customer-label-state.service', () => ({
  customerLabelStateService: {
    runExclusive: (...args: any[]) => runExclusiveMock(...args),
    applyLabelAssociationRowChange: (...args: any[]) => applyLabelAssociationRowChangeMock(...args),
  },
}));

import { whatsappFavoritesService, persistFavoritesSnapshot, ensureFavoritesLabel } from '../../src/services/whatsapp-favorites.service';

const TENANT = 'default-tenant';

describe('whatsappFavoritesService.applyFavoritesList', () => {
  const origFavFindMany = (prisma as any).whatsappFavorite.findMany;
  const origFavDeleteMany = (prisma as any).whatsappFavorite.deleteMany;
  const origFavCreateMany = (prisma as any).whatsappFavorite.createMany;
  const origSyncFindUnique = (prisma as any).whatsappFavoriteSync.findUnique;
  const origSyncUpsert = (prisma as any).whatsappFavoriteSync.upsert;
  const origLabelFindFirst = (prisma.label as any).findFirst;
  const origLabelFindMany = (prisma.label as any).findMany;
  const origLabelCreate = (prisma.label as any).create;
  const origCustomerFindMany = (prisma.customer as any).findMany;
  const origCustomerLabelFindMany = (prisma.customerLabel as any).findMany;
  const origTx = (prisma as any).$transaction;
  const origTenantFindUnique = (prisma.tenant as any).findUnique;
  const origConversationFindFirst = (prisma.conversation as any).findFirst;

  let txFavDeleteMany: any;
  let txFavCreateMany: any;
  let txSyncUpsert: any;

  beforeEach(() => {
    resolvePhoneForLidMock.mockReset();
    resolveLidForPhoneMock.mockReset();
    getWahaClientForTenantMock.mockReset();
    runExclusiveMock.mockReset().mockImplementation(async (_key: string, fn: () => Promise<any>) => fn());
    applyLabelAssociationRowChangeMock.mockReset();

    txFavDeleteMany = vi.fn().mockResolvedValue({ count: 0 });
    txFavCreateMany = vi.fn().mockResolvedValue({ count: 0 });
    txSyncUpsert = vi.fn().mockResolvedValue({});

    (prisma as any).whatsappFavorite.findMany = vi.fn().mockResolvedValue([]);
    (prisma as any).whatsappFavorite.deleteMany = vi.fn().mockResolvedValue({ count: 0 });
    (prisma as any).whatsappFavorite.createMany = vi.fn().mockResolvedValue({ count: 0 });
    (prisma as any).whatsappFavoriteSync.findUnique = vi.fn().mockResolvedValue(null);
    (prisma as any).whatsappFavoriteSync.upsert = vi.fn().mockResolvedValue({});
    (prisma.label as any).findFirst = vi.fn().mockResolvedValue({ id: 'fav-label-id', name: 'Favorites' });
    (prisma.label as any).findMany = vi.fn().mockResolvedValue([]);
    (prisma.label as any).create = vi.fn().mockResolvedValue({ id: 'fav-label-id', name: 'Favorites' });
    (prisma.customer as any).findMany = vi.fn().mockResolvedValue([]);
    (prisma.customerLabel as any).findMany = vi.fn().mockResolvedValue([]);
    (prisma as any).$transaction = vi.fn(async (cb: any) =>
      cb({
        whatsappFavorite: { deleteMany: txFavDeleteMany, createMany: txFavCreateMany },
        whatsappFavoriteSync: { upsert: txSyncUpsert },
      })
    );
    (prisma.tenant as any).findUnique = vi.fn().mockResolvedValue({ sync_favorites_to_whatsapp: false, whatsapp_provider: 'WAHA' });
    (prisma.conversation as any).findFirst = vi.fn().mockResolvedValue(null);
  });

  afterEach(() => {
    (prisma as any).whatsappFavorite.findMany = origFavFindMany;
    (prisma as any).whatsappFavorite.deleteMany = origFavDeleteMany;
    (prisma as any).whatsappFavorite.createMany = origFavCreateMany;
    (prisma as any).whatsappFavoriteSync.findUnique = origSyncFindUnique;
    (prisma as any).whatsappFavoriteSync.upsert = origSyncUpsert;
    (prisma.label as any).findFirst = origLabelFindFirst;
    (prisma.label as any).findMany = origLabelFindMany;
    (prisma.label as any).create = origLabelCreate;
    (prisma.customer as any).findMany = origCustomerFindMany;
    (prisma.customerLabel as any).findMany = origCustomerLabelFindMany;
    (prisma as any).$transaction = origTx;
    (prisma.tenant as any).findUnique = origTenantFindUnique;
    (prisma.conversation as any).findFirst = origConversationFindFirst;
    vi.restoreAllMocks();
  });

  it('full list replace: deleteMany + createMany posisi benar', async () => {
    (prisma.customer as any).findMany.mockResolvedValue([{ id: 'c1', phone: '628111111111' }]);
    (prisma.customerLabel as any).findMany.mockResolvedValue([]);

    const res = await whatsappFavoritesService.applyFavoritesList({
      tenantId: TENANT,
      rawList: ['628111111111@s.whatsapp.net', '628222222222@s.whatsapp.net'],
      source: 'webhook',
      eventTimestamp: Date.now(),
      eventId: 'evt-1',
    });

    expect(res.status).toBe('applied');
    expect(res.stored).toBe(2);
    expect(txFavDeleteMany).toHaveBeenCalledWith({ where: { tenant_id: TENANT } });
    expect(txFavCreateMany).toHaveBeenCalledTimes(1);
    const data = txFavCreateMany.mock.calls[0][0].data;
    expect(data.map((d: any) => ({ jid: d.jid, position: d.position }))).toEqual([
      { jid: '628111111111@s.whatsapp.net', position: 0 },
      { jid: '628222222222@s.whatsapp.net', position: 1 },
    ]);
    expect(data.every((d: any) => d.tenant_id === TENANT && d.updated_at instanceof Date)).toBe(true);
  });

  it('tambah 2 favorit -> 2 baris source, 2 projected add', async () => {
    (prisma.customer as any).findMany.mockResolvedValue([
      { id: 'c1', phone: '628111111111' },
      { id: 'c2', phone: '628222222222' },
    ]);
    (prisma.customerLabel as any).findMany.mockResolvedValue([]);

    const res = await whatsappFavoritesService.applyFavoritesList({
      tenantId: TENANT,
      rawList: ['628111111111@s.whatsapp.net', '628222222222@s.whatsapp.net'],
      source: 'webhook',
      eventTimestamp: Date.now(),
    });

    expect(res.status).toBe('applied');
    expect(res.projected).toBe(2);
    const adds = applyLabelAssociationRowChangeMock.mock.calls.filter((c: any[]) => c[0].added === true);
    expect(adds.map((c: any[]) => c[0].customerId).sort()).toEqual(['c1', 'c2']);
  });

  it('unfavorite 1 dari 2 -> hanya 1 row projection dihapus (id yang tepat)', async () => {
    (prisma.customer as any).findMany.mockResolvedValue([{ id: 'c1', phone: '628111111111' }]);
    (prisma.customerLabel as any).findMany.mockResolvedValue([
      { customer_id: 'c1' },
      { customer_id: 'c2' },
    ]);

    const res = await whatsappFavoritesService.applyFavoritesList({
      tenantId: TENANT,
      rawList: ['628111111111@s.whatsapp.net'],
      source: 'webhook',
      eventTimestamp: Date.now(),
    });

    expect(res.status).toBe('applied');
    const removes = applyLabelAssociationRowChangeMock.mock.calls.filter((c: any[]) => c[0].added === false);
    const adds = applyLabelAssociationRowChangeMock.mock.calls.filter((c: any[]) => c[0].added === true);
    expect(removes).toHaveLength(1);
    expect(removes[0][0]).toEqual({ customerId: 'c2', labelId: 'fav-label-id', added: false });
    expect(adds).toHaveLength(0);
  });

  it('list kosong -> source kosong & semua customer_labels Favorites tenant dihapus', async () => {
    (prisma.customer as any).findMany.mockResolvedValue([]);
    (prisma.customerLabel as any).findMany.mockResolvedValue([
      { customer_id: 'c1' },
      { customer_id: 'c2' },
    ]);

    const res = await whatsappFavoritesService.applyFavoritesList({
      tenantId: TENANT,
      rawList: [],
      source: 'webhook',
      eventTimestamp: Date.now(),
    });

    expect(res.status).toBe('empty_clear');
    expect(res.stored).toBe(0);
    // source sudah sama (keduanya kosong) -> snapshot/cursor tidak ditulis ulang
    expect(txFavDeleteMany).not.toHaveBeenCalled();
    expect(txFavCreateMany).not.toHaveBeenCalled();
    expect(txSyncUpsert).not.toHaveBeenCalled();
    // tapi drift proyeksi tetap dibersihkan
    const removes = applyLabelAssociationRowChangeMock.mock.calls.filter((c: any[]) => c[0].added === false);
    expect(removes.map((c: any[]) => c[0].customerId).sort()).toEqual(['c1', 'c2']);
  });

  it('LID terpetakan ke customer sama dengan PN dedupe (satu projected)', async () => {
    resolvePhoneForLidMock.mockResolvedValue({ phone: '628111111111', source: 'db' });
    (prisma.customer as any).findMany.mockResolvedValue([{ id: 'c1', phone: '628111111111' }]);
    (prisma.customerLabel as any).findMany.mockResolvedValue([]);

    const res = await whatsappFavoritesService.applyFavoritesList({
      tenantId: TENANT,
      rawList: ['628111111111@s.whatsapp.net', '65154721022180@lid'],
      source: 'webhook',
      eventTimestamp: Date.now(),
    });

    expect(res.status).toBe('applied');
    expect(res.stored).toBe(2);
    const adds = applyLabelAssociationRowChangeMock.mock.calls.filter((c: any[]) => c[0].added === true);
    expect(adds).toHaveLength(1);
    expect(adds[0][0].customerId).toBe('c1');
  });

  it('LID tak terpetakan -> tetap tersimpan di source, tidak ada row customer_labels, unresolved=1', async () => {
    resolvePhoneForLidMock.mockResolvedValue(null);
    (prisma.customer as any).findMany.mockResolvedValue([]);
    (prisma.customerLabel as any).findMany.mockResolvedValue([]);

    const res = await whatsappFavoritesService.applyFavoritesList({
      tenantId: TENANT,
      rawList: ['99999999999999@lid'],
      source: 'webhook',
      eventTimestamp: Date.now(),
    });

    expect(res.status).toBe('applied');
    expect(res.stored).toBe(1);
    expect(res.unresolved).toBe(1);
    expect(applyLabelAssociationRowChangeMock).not.toHaveBeenCalled();
    expect(txFavCreateMany).toHaveBeenCalledTimes(1);
  });

  it('grup -> tersimpan di source, tidak diproyeksikan', async () => {
    (prisma.customer as any).findMany.mockResolvedValue([]);
    (prisma.customerLabel as any).findMany.mockResolvedValue([]);

    const res = await whatsappFavoritesService.applyFavoritesList({
      tenantId: TENANT,
      rawList: ['120363001122334455@g.us'],
      source: 'webhook',
      eventTimestamp: Date.now(),
    });

    expect(res.status).toBe('applied');
    expect(res.stored).toBe(1);
    expect(res.unresolved).toBe(0);
    expect(applyLabelAssociationRowChangeMock).not.toHaveBeenCalled();
    expect(txFavCreateMany.mock.calls[0][0].data[0].jid).toBe('120363001122334455@g.us');
  });

  it('stale timestamp lebih lama -> stale, tidak ada write', async () => {
    (prisma as any).whatsappFavoriteSync.findUnique.mockResolvedValue({
      last_event_at: new Date('2026-12-28T10:00:00.000Z'),
    });

    const res = await whatsappFavoritesService.applyFavoritesList({
      tenantId: TENANT,
      rawList: ['628111111111@s.whatsapp.net'],
      source: 'webhook',
      eventTimestamp: new Date('2026-12-28T09:00:00.000Z').getTime(),
    });

    expect(res.status).toBe('stale');
    expect((prisma as any).$transaction).not.toHaveBeenCalled();
    expect(applyLabelAssociationRowChangeMock).not.toHaveBeenCalled();
  });

  it('eventTs === last_event_at -> stale (reason event_not_newer), tidak ada write', async () => {
    (prisma as any).whatsappFavoriteSync.findUnique.mockResolvedValue({
      last_event_at: new Date('2026-12-28T10:00:00.000Z'),
    });

    const res = await whatsappFavoritesService.applyFavoritesList({
      tenantId: TENANT,
      rawList: ['628111111111@s.whatsapp.net'],
      source: 'webhook',
      eventTimestamp: new Date('2026-12-28T10:00:00.000Z').getTime(),
    });

    expect(res.status).toBe('stale');
    expect(res.reason).toBe('event_not_newer');
    expect((prisma as any).$transaction).not.toHaveBeenCalled();
    expect(applyLabelAssociationRowChangeMock).not.toHaveBeenCalled();
  });

  it('malformed payload -> ignored, tidak ada write/clear', async () => {
    const res = await whatsappFavoritesService.applyFavoritesList({
      tenantId: TENANT,
      rawList: 'not-array',
      source: 'webhook',
      eventTimestamp: Date.now(),
    });

    expect(res).toEqual({ status: 'ignored', stored: 0, projected: 0, unresolved: 0, reason: 'malformed_payload' });
    expect((prisma as any).$transaction).not.toHaveBeenCalled();
  });

  it('label internal Favorites belum ada -> auto-provision label lalu proyeksi add berhasil', async () => {
    (prisma.label as any).findFirst.mockResolvedValue(null);
    (prisma.label as any).findMany.mockResolvedValue([]);
    (prisma.label as any).create.mockResolvedValue({ id: 'new-fav-label-id', name: 'Favorites' });
    (prisma.customer as any).findMany.mockResolvedValue([{ id: 'c1', phone: '628111111111' }]);
    (prisma.customerLabel as any).findMany.mockResolvedValue([]);

    const res = await whatsappFavoritesService.applyFavoritesList({
      tenantId: TENANT,
      rawList: ['628111111111@s.whatsapp.net'],
      source: 'webhook',
      eventTimestamp: Date.now(),
    });

    expect(res.status).toBe('applied');
    expect(res.stored).toBe(1);
    expect(res.projected).toBe(1);
    expect((prisma.label as any).create).toHaveBeenCalledWith({
      data: { tenant_id: TENANT, name: 'Favorites' },
      select: { id: true, name: true },
    });
    const adds = applyLabelAssociationRowChangeMock.mock.calls.filter((c: any[]) => c[0].added === true);
    expect(adds).toHaveLength(1);
    expect(adds[0][0]).toEqual({ customerId: 'c1', labelId: 'new-fav-label-id', added: true });
  });

  it('label Favorites ada dengan kapitalisasi/karakter tak terlihat berbeda -> pakai existing, tidak create duplikat', async () => {
    (prisma.label as any).findFirst.mockResolvedValue(null);
    (prisma.label as any).findMany.mockResolvedValue([
      { id: 'variant-label-id', name: '\u200eFAVORITES\u200f' },
    ]);
    (prisma.customer as any).findMany.mockResolvedValue([{ id: 'c1', phone: '628111111111' }]);
    (prisma.customerLabel as any).findMany.mockResolvedValue([]);

    const res = await whatsappFavoritesService.applyFavoritesList({
      tenantId: TENANT,
      rawList: ['628111111111@s.whatsapp.net'],
      source: 'webhook',
      eventTimestamp: Date.now(),
    });

    expect(res.status).toBe('applied');
    expect((prisma.label as any).create).not.toHaveBeenCalled();
    const adds = applyLabelAssociationRowChangeMock.mock.calls.filter((c: any[]) => c[0].added === true);
    expect(adds).toHaveLength(1);
    expect(adds[0][0]).toEqual({ customerId: 'c1', labelId: 'variant-label-id', added: true });
  });

  it('label gagal diprovision (DB error) -> source tersimpan, partial label_not_found, warning', async () => {
    (prisma.label as any).findFirst.mockResolvedValue(null);
    (prisma.label as any).findMany.mockRejectedValue(new Error('Database offline'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await whatsappFavoritesService.applyFavoritesList({
      tenantId: TENANT,
      rawList: ['628111111111@s.whatsapp.net'],
      source: 'webhook',
      eventTimestamp: Date.now(),
    });

    expect(res.status).toBe('partial');
    expect(res.reason).toBe('label_not_found');
    expect(res.stored).toBe(1);
    expect(res.projected).toBe(0);
    expect((prisma as any).$transaction).toHaveBeenCalledTimes(1);
    expect(applyLabelAssociationRowChangeMock).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalled();
  });

  it('DB error saat findUnique sync -> tidak throw ke pemanggil (ignored db_error)', async () => {
    (prisma as any).whatsappFavoriteSync.findUnique.mockRejectedValue(new Error('Database offline'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await whatsappFavoritesService.applyFavoritesList({
      tenantId: TENANT,
      rawList: ['628111111111@s.whatsapp.net'],
      source: 'webhook',
      eventTimestamp: Date.now(),
    });

    expect(res.status).toBe('ignored');
    expect(res.reason).toBe('db_error');
    expect(warnSpy).toHaveBeenCalled();
  });

  it('eventTimestamp null dari sync API diterima', async () => {
    (prisma.customer as any).findMany.mockResolvedValue([]);

    const res = await whatsappFavoritesService.applyFavoritesList({
      tenantId: TENANT,
      rawList: ['628111111111@s.whatsapp.net'],
      source: 'waha_api',
      eventTimestamp: null,
      eventId: null,
    });

    expect(res.status).toBe('applied');
    expect(txSyncUpsert).toHaveBeenCalledTimes(1);
    const upsertArg = txSyncUpsert.mock.calls[0][0];
    expect(upsertArg.update.last_event_at).toBeInstanceOf(Date);
  });

  it('dua event bersamaan memakai lock tenant yang sama (runExclusive key favorites-sync:tenant)', async () => {
    (prisma.customer as any).findMany.mockResolvedValue([]);

    await Promise.all([
      whatsappFavoritesService.applyFavoritesList({
        tenantId: TENANT,
        rawList: ['628111111111@s.whatsapp.net'],
        source: 'webhook',
        eventTimestamp: 1000,
      }),
      whatsappFavoritesService.applyFavoritesList({
        tenantId: TENANT,
        rawList: ['628222222222@s.whatsapp.net'],
        source: 'webhook',
        eventTimestamp: 2000,
      }),
    ]);

    expect(runExclusiveMock).toHaveBeenCalled();
    const keys = runExclusiveMock.mock.calls.map((c: any[]) => c[0]);
    expect(keys.every((k: string) => k === `favorites-sync:${TENANT}`)).toBe(true);
  });

  it('eventTs > last_event_at -> applied (kontrol positif)', async () => {
    (prisma as any).whatsappFavoriteSync.findUnique.mockResolvedValue({
      last_event_at: new Date('2026-12-28T10:00:00.000Z'),
    });
    (prisma.customer as any).findMany.mockResolvedValue([]);

    const res = await whatsappFavoritesService.applyFavoritesList({
      tenantId: TENANT,
      rawList: ['628111111111@s.whatsapp.net'],
      source: 'webhook',
      eventTimestamp: new Date('2026-12-28T10:00:01.000Z').getTime(),
    });

    expect(res.status).toBe('applied');
    expect((prisma as any).$transaction).toHaveBeenCalledTimes(1);
  });

  it('boot reconcile race: observedAt lebih lama dari last_event_at -> stale superseded_by_newer_write, tidak ada write', async () => {
    (prisma as any).whatsappFavoriteSync.findUnique.mockResolvedValue({
      last_event_at: new Date('2026-12-28T02:59:37.900Z'),
    });

    const res = await whatsappFavoritesService.applyFavoritesList({
      tenantId: TENANT,
      rawList: [],
      source: 'boot',
      eventTimestamp: null,
      observedAt: new Date('2026-12-28T02:59:35.400Z'),
    });

    expect(res.status).toBe('stale');
    expect(res.reason).toBe('superseded_by_newer_write');
    expect((prisma as any).$transaction).not.toHaveBeenCalled();
    expect(txFavCreateMany).not.toHaveBeenCalled();
    expect(txFavDeleteMany).not.toHaveBeenCalled();
    expect(applyLabelAssociationRowChangeMock).not.toHaveBeenCalled();
  });

  it('reconcile snapshot dengan observedAt > last_event_at -> applied normal', async () => {
    (prisma as any).whatsappFavoriteSync.findUnique.mockResolvedValue({
      last_event_at: new Date('2026-12-28T02:59:35.400Z'),
    });
    (prisma.customer as any).findMany.mockResolvedValue([]);

    const res = await whatsappFavoritesService.applyFavoritesList({
      tenantId: TENANT,
      rawList: ['628111111111@s.whatsapp.net'],
      source: 'waha_api',
      eventTimestamp: null,
      observedAt: new Date('2026-12-28T02:59:37.900Z'),
    });

    expect(res.status).toBe('applied');
    expect((prisma as any).$transaction).toHaveBeenCalledTimes(1);
  });

  it('no-op identik: stored = desired, proyeksi sudah sama -> noop, tanpa write/cursor/proyeksi', async () => {
    (prisma as any).whatsappFavorite.findMany.mockResolvedValue([
      { jid: '628111111111@s.whatsapp.net' },
    ]);
    (prisma.customer as any).findMany.mockResolvedValue([{ id: 'c1', phone: '628111111111' }]);
    (prisma.customerLabel as any).findMany.mockResolvedValue([{ customer_id: 'c1' }]);

    const res = await whatsappFavoritesService.applyFavoritesList({
      tenantId: TENANT,
      rawList: ['628111111111@s.whatsapp.net'],
      source: 'webhook',
      eventTimestamp: Date.now(),
    });

    expect(res).toEqual({ status: 'noop', stored: 1, projected: 0, unresolved: 0 });
    expect(txFavDeleteMany).not.toHaveBeenCalled();
    expect(txFavCreateMany).not.toHaveBeenCalled();
    expect(txSyncUpsert).not.toHaveBeenCalled();
    expect(applyLabelAssociationRowChangeMock).not.toHaveBeenCalled();
  });

  it('no-op sumber sama tapi drift proyeksi -> proyeksi diperbaiki, cursor TIDAK disentuh', async () => {
    (prisma as any).whatsappFavorite.findMany.mockResolvedValue([
      { jid: '628111111111@s.whatsapp.net' },
    ]);
    (prisma.customer as any).findMany.mockResolvedValue([{ id: 'c1', phone: '628111111111' }]);
    (prisma.customerLabel as any).findMany.mockResolvedValue([]); // drift: label missing

    const res = await whatsappFavoritesService.applyFavoritesList({
      tenantId: TENANT,
      rawList: ['628111111111@s.whatsapp.net'],
      source: 'webhook',
      eventTimestamp: Date.now(),
    });

    expect(res.status).toBe('applied');
    expect(res.projected).toBe(1);
    const adds = applyLabelAssociationRowChangeMock.mock.calls.filter((c: any[]) => c[0].added === true);
    expect(adds.map((c: any[]) => c[0].customerId)).toEqual(['c1']);
    expect(txSyncUpsert).not.toHaveBeenCalled();
    expect(txFavDeleteMany).not.toHaveBeenCalled();
    expect(txFavCreateMany).not.toHaveBeenCalled();
  });

  it('proyeksi gagal (satu applyLabelAssociationRowChange reject) -> partial + projectionFailed, snapshot tetap tersimpan', async () => {
    (prisma as any).whatsappFavorite.findMany.mockResolvedValue([]);
    (prisma.customer as any).findMany.mockResolvedValue([
      { id: 'c1', phone: '628111111111' },
      { id: 'c2', phone: '628222222222' },
    ]);
    (prisma.customerLabel as any).findMany.mockResolvedValue([]);
    applyLabelAssociationRowChangeMock
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('db fail'));

    const res = await whatsappFavoritesService.applyFavoritesList({
      tenantId: TENANT,
      rawList: ['628111111111@s.whatsapp.net', '628222222222@s.whatsapp.net'],
      source: 'webhook',
      eventTimestamp: Date.now(),
    });

    expect(res.status).toBe('partial');
    expect(res.reason).toBe('projection_partial');
    expect(res.projectionFailed).toBe(1);
    expect(res.projected).toBe(1);
    expect((prisma as any).$transaction).toHaveBeenCalledTimes(1);
    expect(txFavCreateMany).toHaveBeenCalledTimes(1);
  });

  it('flag OFF + webhook apply list -> tetap applied (inbound tidak tergantung flag)', async () => {
    (prisma.tenant as any).findUnique.mockResolvedValue({ sync_favorites_to_whatsapp: false, whatsapp_provider: 'WAHA' });
    (prisma.customer as any).findMany.mockResolvedValue([{ id: 'c1', phone: '628111111111' }]);
    (prisma.customerLabel as any).findMany.mockResolvedValue([]);

    const res = await whatsappFavoritesService.applyFavoritesList({
      tenantId: TENANT,
      rawList: ['628111111111@s.whatsapp.net'],
      source: 'webhook',
      eventTimestamp: Date.now(),
    });

    expect(res.status).toBe('applied');
    expect(res.projected).toBe(1);
    expect((prisma.tenant as any).findUnique).not.toHaveBeenCalled();
  });
});

describe('whatsappFavoritesService.reconcileFromWaha', () => {
  const origTenantFindUnique = (prisma.tenant as any).findUnique;
  const origLabelFindFirst = (prisma.label as any).findFirst;
  const origCustomerFindMany = (prisma.customer as any).findMany;
  const origCustomerLabelFindMany = (prisma.customerLabel as any).findMany;
  const origTx = (prisma as any).$transaction;
  const origSyncFindUnique = (prisma as any).whatsappFavoriteSync.findUnique;
  const origSyncUpsert = (prisma as any).whatsappFavoriteSync.upsert;

  beforeEach(() => {
    resolvePhoneForLidMock.mockReset();
    getWahaClientForTenantMock.mockReset();
    runExclusiveMock.mockReset().mockImplementation(async (_key: string, fn: () => Promise<any>) => fn());
    applyLabelAssociationRowChangeMock.mockReset();

    (prisma.tenant as any).findUnique = vi.fn().mockResolvedValue({ whatsapp_provider: 'WAHA' });
    (prisma.label as any).findFirst = vi.fn().mockResolvedValue({ id: 'fav-label-id', name: 'Favorites' });
    (prisma.customer as any).findMany = vi.fn().mockResolvedValue([]);
    (prisma.customerLabel as any).findMany = vi.fn().mockResolvedValue([]);
    (prisma as any).whatsappFavoriteSync.findUnique = vi.fn().mockResolvedValue(null);
    (prisma as any).whatsappFavoriteSync.upsert = vi.fn().mockResolvedValue({});
    (prisma as any).$transaction = vi.fn(async (cb: any) =>
      cb({
        whatsappFavorite: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }), createMany: vi.fn().mockResolvedValue({ count: 0 }) },
        whatsappFavoriteSync: { upsert: vi.fn().mockResolvedValue({}) },
      })
    );
  });

  afterEach(() => {
    (prisma.tenant as any).findUnique = origTenantFindUnique;
    (prisma.label as any).findFirst = origLabelFindFirst;
    (prisma.customer as any).findMany = origCustomerFindMany;
    (prisma.customerLabel as any).findMany = origCustomerLabelFindMany;
    (prisma as any).$transaction = origTx;
    (prisma as any).whatsappFavoriteSync.findUnique = origSyncFindUnique;
    (prisma as any).whatsappFavoriteSync.upsert = origSyncUpsert;
    vi.restoreAllMocks();
  });

  it('reconcileFromWaha non-ok -> unavailable dan stored tidak berubah', async () => {
    getWahaClientForTenantMock.mockResolvedValue({
      getFavoriteChatIds: vi.fn().mockResolvedValue({ ok: false, error: 'timeout' }),
    });

    const res = await whatsappFavoritesService.reconcileFromWaha(TENANT, 'admin_sync');

    expect(res.status).toBe('unavailable');
    expect((prisma as any).$transaction).not.toHaveBeenCalled();
  });

  it('provider WABA -> disabled', async () => {
    (prisma.tenant as any).findUnique.mockResolvedValue({ whatsapp_provider: 'WABA' });

    const res = await whatsappFavoritesService.reconcileFromWaha(TENANT, 'admin_sync');

    expect(res).toEqual({ status: 'disabled', reason: 'provider_waba' });
    expect(getWahaClientForTenantMock).not.toHaveBeenCalled();
  });

  it('tenant lookup error -> unavailable', async () => {
    (prisma.tenant as any).findUnique.mockRejectedValue(new Error('Database offline'));

    const res = await whatsappFavoritesService.reconcileFromWaha(TENANT, 'boot');

    expect(res.status).toBe('unavailable');
    expect(res.reason).toBe('db_or_runtime_error');
  });

  it('tenant tidak ditemukan -> unavailable', async () => {
    (prisma.tenant as any).findUnique.mockResolvedValue(null);

    const res = await whatsappFavoritesService.reconcileFromWaha(TENANT, 'admin_sync');

    expect(res.status).toBe('unavailable');
    expect(res.reason).toBe('tenant_not_found');
  });

  it('client tanpa getFavoriteChatIds -> unavailable', async () => {
    getWahaClientForTenantMock.mockResolvedValue({});

    const res = await whatsappFavoritesService.reconcileFromWaha(TENANT, 'admin_sync');

    expect(res.status).toBe('unavailable');
    expect(res.reason).toBe('client_missing_getFavoriteChatIds');
  });

  it('sukses reconcile -> apply full list dari WAHA', async () => {
    getWahaClientForTenantMock.mockResolvedValue({
      getFavoriteChatIds: vi.fn().mockResolvedValue({ ok: true, ids: ['628111111111@s.whatsapp.net'] }),
    });
    (prisma.customer as any).findMany.mockResolvedValue([{ id: 'c1', phone: '628111111111' }]);

    const res = await whatsappFavoritesService.reconcileFromWaha(TENANT, 'admin_sync');

    expect(res.status).toBe('ok');
    expect(res.count).toBe(1);
    expect((prisma as any).$transaction).toHaveBeenCalledTimes(1);
  });

  it('reconcileFromWaha meneruskan observedAt sebelum GET WAHA selesai (race) -> superseded jadi ok tanpa write', async () => {
    let resolveGet: ((v: any) => void) | null = null;
    const getFavoriteChatIds = vi.fn().mockImplementation(() => new Promise((resolve) => { resolveGet = resolve; }));
    getWahaClientForTenantMock.mockResolvedValue({ getFavoriteChatIds });

    const promise = whatsappFavoritesService.reconcileFromWaha(TENANT, 'boot');
    await new Promise((r) => setTimeout(r, 10));

    // Saat GET WAHA masih in-flight, event baru menulis last_event_at lebih baru.
    (prisma as any).whatsappFavoriteSync.findUnique.mockResolvedValue({
      last_event_at: new Date(Date.now() + 60_000),
    });

    expect(resolveGet).not.toBeNull();
    (resolveGet as any)({ ok: true, ids: [] });

    const res = await promise;
    expect(res.status).toBe('ok');
    expect(res.reason).toBe('superseded_by_newer_write');
    expect((prisma as any).$transaction).not.toHaveBeenCalled();
    expect(applyLabelAssociationRowChangeMock).not.toHaveBeenCalled();
  });
});

describe('persistFavoritesSnapshot (helper)', () => {
  it('menulis delete+create+upsert secara atomik pada tx', async () => {
    const tx = {
      whatsappFavorite: {
        deleteMany: vi.fn().mockResolvedValue({ count: 2 }),
        createMany: vi.fn().mockResolvedValue({ count: 2 }),
      },
      whatsappFavoriteSync: {
        upsert: vi.fn().mockResolvedValue({}),
      },
    };
    const now = new Date('2026-12-28T10:00:00.000Z');
    await persistFavoritesSnapshot(tx as any, {
      tenantId: 'default-tenant',
      normalizedIds: ['628111111111@s.whatsapp.net', '628222222222@lid'],
      eventTs: now,
      eventId: 'evt-x',
      now,
    });

    expect(tx.whatsappFavorite.deleteMany).toHaveBeenCalledWith({ where: { tenant_id: 'default-tenant' } });
    expect(tx.whatsappFavorite.createMany).toHaveBeenCalledWith({
      data: [
        { tenant_id: 'default-tenant', jid: '628111111111@s.whatsapp.net', position: 0, updated_at: now },
        { tenant_id: 'default-tenant', jid: '628222222222@lid', position: 1, updated_at: now },
      ],
      skipDuplicates: true,
    });
    expect(tx.whatsappFavoriteSync.upsert).toHaveBeenCalledTimes(1);
  });
});

describe('whatsappFavoritesService.setFavoriteForConversation', () => {
  const origFavFindMany = (prisma as any).whatsappFavorite.findMany;
  const origFavDeleteMany = (prisma as any).whatsappFavorite.deleteMany;
  const origFavCreateMany = (prisma as any).whatsappFavorite.createMany;
  const origSyncFindUnique = (prisma as any).whatsappFavoriteSync.findUnique;
  const origSyncUpsert = (prisma as any).whatsappFavoriteSync.upsert;
  const origLabelFindFirst = (prisma.label as any).findFirst;
  const origCustomerFindMany = (prisma.customer as any).findMany;
  const origCustomerLabelFindMany = (prisma.customerLabel as any).findMany;
  const origTx = (prisma as any).$transaction;
  const origTenantFindUnique = (prisma.tenant as any).findUnique;
  const origConversationFindFirst = (prisma.conversation as any).findFirst;

  let txFavDeleteMany: any;
  let txFavCreateMany: any;
  let txSyncUpsert: any;
  let setFavoritesMock: any;

  beforeEach(() => {
    resolvePhoneForLidMock.mockReset();
    resolveLidForPhoneMock.mockReset();
    getWahaClientForTenantMock.mockReset();
    runExclusiveMock.mockReset().mockImplementation(async (_key: string, fn: () => Promise<any>) => fn());
    applyLabelAssociationRowChangeMock.mockReset();

    txFavDeleteMany = vi.fn().mockResolvedValue({ count: 0 });
    txFavCreateMany = vi.fn().mockResolvedValue({ count: 0 });
    txSyncUpsert = vi.fn().mockResolvedValue({});
    setFavoritesMock = vi.fn().mockResolvedValue({ ok: true, ids: ['65154721022180@lid'], count: 1 });

    (prisma as any).whatsappFavorite.findMany = vi.fn().mockResolvedValue([]);
    (prisma as any).whatsappFavorite.deleteMany = vi.fn().mockResolvedValue({ count: 0 });
    (prisma as any).whatsappFavorite.createMany = vi.fn().mockResolvedValue({ count: 0 });
    (prisma as any).whatsappFavoriteSync.findUnique = vi.fn().mockResolvedValue(null);
    (prisma as any).whatsappFavoriteSync.upsert = vi.fn().mockResolvedValue({});
    (prisma.label as any).findFirst = vi.fn().mockResolvedValue({ id: 'fav-label-id', name: 'Favorites' });
    (prisma.customer as any).findMany = vi.fn().mockResolvedValue([]);
    (prisma.customerLabel as any).findMany = vi.fn().mockResolvedValue([]);
    (prisma as any).$transaction = vi.fn(async (cb: any) =>
      cb({
        whatsappFavorite: { deleteMany: txFavDeleteMany, createMany: txFavCreateMany },
        whatsappFavoriteSync: { upsert: txSyncUpsert },
      })
    );
    (prisma.tenant as any).findUnique = vi.fn().mockResolvedValue({ sync_favorites_to_whatsapp: true, whatsapp_provider: 'WAHA' });
    (prisma.conversation as any).findFirst = vi.fn().mockResolvedValue({ id: 'conv-1', customer: { phone: '628111111111' } });
    resolveLidForPhoneMock.mockResolvedValue({ lid: '65154721022180@lid', source: 'db' });
    getWahaClientForTenantMock.mockResolvedValue({ setFavorites: setFavoritesMock, getFavoriteChatIds: vi.fn().mockResolvedValue({ ok: true, ids: [] }) });
  });

  afterEach(() => {
    (prisma as any).whatsappFavorite.findMany = origFavFindMany;
    (prisma as any).whatsappFavorite.deleteMany = origFavDeleteMany;
    (prisma as any).whatsappFavorite.createMany = origFavCreateMany;
    (prisma as any).whatsappFavoriteSync.findUnique = origSyncFindUnique;
    (prisma as any).whatsappFavoriteSync.upsert = origSyncUpsert;
    (prisma.label as any).findFirst = origLabelFindFirst;
    (prisma.customer as any).findMany = origCustomerFindMany;
    (prisma.customerLabel as any).findMany = origCustomerLabelFindMany;
    (prisma as any).$transaction = origTx;
    (prisma.tenant as any).findUnique = origTenantFindUnique;
    (prisma.conversation as any).findFirst = origConversationFindFirst;
    vi.restoreAllMocks();
  });

  it('flag OFF -> disabled, nol WAHA, nol write', async () => {
    (prisma.tenant as any).findUnique.mockResolvedValue({ sync_favorites_to_whatsapp: false, whatsapp_provider: 'WAHA' });
    const res = await whatsappFavoritesService.setFavoriteForConversation(TENANT, 'conv-1', true);
    expect(res.status).toBe('disabled');
    expect(getWahaClientForTenantMock).not.toHaveBeenCalled();
    expect(setFavoritesMock).not.toHaveBeenCalled();
    expect((prisma as any).$transaction).not.toHaveBeenCalled();
  });

  it('provider WABA -> disabled', async () => {
    (prisma.tenant as any).findUnique.mockResolvedValue({ sync_favorites_to_whatsapp: true, whatsapp_provider: 'WABA' });
    const res = await whatsappFavoritesService.setFavoriteForConversation(TENANT, 'conv-1', true);
    expect(res.status).toBe('disabled');
    expect(getWahaClientForTenantMock).not.toHaveBeenCalled();
  });

  it('conversation tidak ada -> not_found', async () => {
    (prisma.conversation as any).findFirst.mockResolvedValue(null);
    const res = await whatsappFavoritesService.setFavoriteForConversation(TENANT, 'conv-x', true);
    expect(res.status).toBe('not_found');
  });

  it('tanpa phone -> no_phone', async () => {
    (prisma.conversation as any).findFirst.mockResolvedValue({ id: 'conv-1', customer: { phone: '' } });
    const res = await whatsappFavoritesService.setFavoriteForConversation(TENANT, 'conv-1', true);
    expect(res.status).toBe('no_phone');
  });

  it('LID tak terpetakan -> no_lid tanpa WAHA call (keputusan user: PN fallback ditolak)', async () => {
    resolveLidForPhoneMock.mockResolvedValue(null);
    const res = await whatsappFavoritesService.setFavoriteForConversation(TENANT, 'conv-1', true);
    expect(res.status).toBe('no_lid');
    expect(getWahaClientForTenantMock).not.toHaveBeenCalled();
    expect(setFavoritesMock).not.toHaveBeenCalled();
  });

  it('add favorite via LID -> setFavorites full-list append + expectedIds current', async () => {
    (prisma as any).whatsappFavorite.findMany
      .mockResolvedValueOnce([{ jid: '628999999999@s.whatsapp.net', position: 0, updated_at: new Date() }]) // getStoredFavorites
      .mockResolvedValueOnce([{ jid: '628999999999@s.whatsapp.net' }]); // expectedCurrentIds check inside apply
    (prisma.customer as any).findMany.mockResolvedValue([{ id: 'c1', phone: '628111111111' }]);
    setFavoritesMock.mockResolvedValue({ ok: true, ids: ['628999999999@s.whatsapp.net', '65154721022180@lid'], count: 2 });

    const res = await whatsappFavoritesService.setFavoriteForConversation(TENANT, 'conv-1', true);

    expect(res).toEqual(expect.objectContaining({ status: 'ok', isFavorite: true, wahaSync: 'ok' }));
    expect(setFavoritesMock).toHaveBeenCalledWith(
      ['628999999999@s.whatsapp.net', '65154721022180@lid'],
      ['628999999999@s.whatsapp.net']
    );
  });

  it('remove favorite matched PN/lid -> desired excludes hanya match', async () => {
    (prisma as any).whatsappFavorite.findMany
      .mockResolvedValueOnce([
        { jid: '120363001122334455@g.us', position: 0, updated_at: new Date() },
        { jid: '65154721022180@lid', position: 1, updated_at: new Date() },
      ])
      .mockResolvedValueOnce([{ jid: '120363001122334455@g.us' }, { jid: '65154721022180@lid' }]);
    setFavoritesMock.mockResolvedValue({ ok: true, ids: ['120363001122334455@g.us'], count: 1 });

    const res = await whatsappFavoritesService.setFavoriteForConversation(TENANT, 'conv-1', false);

    expect(res).toEqual(expect.objectContaining({ status: 'ok', isFavorite: false, wahaSync: 'ok' }));
    expect(setFavoritesMock).toHaveBeenCalledWith(
      ['120363001122334455@g.us'],
      ['120363001122334455@g.us', '65154721022180@lid']
    );
  });

  it('already favorite -> heal projection, no setFavorites', async () => {
    (prisma as any).whatsappFavorite.findMany.mockResolvedValue([{ jid: '65154721022180@lid', position: 0, updated_at: new Date() }]);
    (prisma.customer as any).findMany.mockResolvedValue([{ id: 'c1', phone: '628111111111' }]);

    const res = await whatsappFavoritesService.setFavoriteForConversation(TENANT, 'conv-1', true);

    expect(res).toEqual(expect.objectContaining({ status: 'already', isFavorite: true, wahaSync: 'already' }));
    expect(setFavoritesMock).not.toHaveBeenCalled();
    expect(txSyncUpsert).not.toHaveBeenCalled();
  });

  it('already not favorite -> heal projection, no setFavorites', async () => {
    (prisma as any).whatsappFavorite.findMany.mockResolvedValue([{ jid: '628999999999@s.whatsapp.net', position: 0, updated_at: new Date() }]);

    const res = await whatsappFavoritesService.setFavoriteForConversation(TENANT, 'conv-1', false);

    expect(res).toEqual(expect.objectContaining({ status: 'already', isFavorite: false, wahaSync: 'already' }));
    expect(setFavoritesMock).not.toHaveBeenCalled();
    expect(txSyncUpsert).not.toHaveBeenCalled();
  });

  it('>100 favorites -> limit, tanpa WAHA call', async () => {
    const items = Array.from({ length: 100 }, (_, i) => ({ jid: `6281${String(i).padStart(8, '0')}@s.whatsapp.net`, position: i, updated_at: new Date() }));
    (prisma as any).whatsappFavorite.findMany.mockResolvedValue(items);

    const res = await whatsappFavoritesService.setFavoriteForConversation(TENANT, 'conv-1', true);

    expect(res).toEqual({ status: 'limit', max: 100 });
    expect(setFavoritesMock).not.toHaveBeenCalled();
  });

  it('WAHA conflict 409 -> status conflict, reconcile, tanpa tulis lokal', async () => {
    (prisma as any).whatsappFavorite.findMany.mockResolvedValue([]);
    setFavoritesMock.mockResolvedValue({ ok: false, conflict: true, ids: ['x@lid'], count: 1, error: 'conflict' });
    const reconcileSpy = vi.spyOn(whatsappFavoritesService, 'reconcileFromWaha').mockResolvedValue({ status: 'ok', count: 1 });

    const res = await whatsappFavoritesService.setFavoriteForConversation(TENANT, 'conv-1', true);

    expect(res.status).toBe('conflict');
    expect((prisma as any).$transaction).not.toHaveBeenCalled();
    expect(reconcileSpy).toHaveBeenCalledWith(TENANT, 'admin_sync');
  });

  it('WAHA error -> failed, tanpa tulis lokal', async () => {
    (prisma as any).whatsappFavorite.findMany.mockResolvedValue([]);
    setFavoritesMock.mockResolvedValue({ ok: false, error: 'boom', status: 500 });

    const res = await whatsappFavoritesService.setFavoriteForConversation(TENANT, 'conv-1', true);

    expect(res.status).toBe('failed');
    expect((prisma as any).$transaction).not.toHaveBeenCalled();
  });

  it('baseline mismatch saat apply -> conflict, reconcile, tanpa overwrite', async () => {
    (prisma as any).whatsappFavorite.findMany
      .mockResolvedValueOnce([]) // getStoredFavorites
      .mockResolvedValueOnce([{ jid: '628999999999@s.whatsapp.net' }]); // CAS sees changed list
    setFavoritesMock.mockResolvedValue({ ok: true, ids: ['65154721022180@lid'], count: 1 });
    const reconcileSpy = vi.spyOn(whatsappFavoritesService, 'reconcileFromWaha').mockResolvedValue({ status: 'ok', count: 1 });

    const res = await whatsappFavoritesService.setFavoriteForConversation(TENANT, 'conv-1', true);

    expect(res.status).toBe('conflict');
    expect(reconcileSpy).toHaveBeenCalledWith(TENANT, 'admin_sync');
  });

  it('double add (idempotent) saat sudah favorite -> already tanpa WAHA', async () => {
    (prisma as any).whatsappFavorite.findMany.mockResolvedValue([{ jid: '65154721022180@lid', position: 0, updated_at: new Date() }]);

    const res1 = await whatsappFavoritesService.setFavoriteForConversation(TENANT, 'conv-1', true);
    const res2 = await whatsappFavoritesService.setFavoriteForConversation(TENANT, 'conv-1', true);

    expect(res1.status).toBe('already');
    expect(res2.status).toBe('already');
    expect(setFavoritesMock).not.toHaveBeenCalled();
  });

  it('remove match PN lama tanpa mapping LID tetap bisa (remove tidak butuh LID)', async () => {
    resolveLidForPhoneMock.mockResolvedValue(null);
    (prisma as any).whatsappFavorite.findMany
      .mockResolvedValueOnce([{ jid: '628111111111@s.whatsapp.net', position: 0, updated_at: new Date() }]) // getStoredFavorites
      .mockResolvedValueOnce([{ jid: '628111111111@s.whatsapp.net' }]); // CAS
    setFavoritesMock.mockResolvedValue({ ok: true, ids: [], count: 0 });

    const res = await whatsappFavoritesService.setFavoriteForConversation(TENANT, 'conv-1', false);

    expect(res).toEqual(expect.objectContaining({ status: 'ok', isFavorite: false, wahaSync: 'ok' }));
    expect(setFavoritesMock).toHaveBeenCalledWith([], ['628111111111@s.whatsapp.net']);
  });
});

describe('ensureFavoritesLabel (auto-provision idempoten)', () => {
  const origLabelFindFirst = (prisma.label as any).findFirst;
  const origLabelFindMany = (prisma.label as any).findMany;
  const origLabelCreate = (prisma.label as any).create;

  beforeEach(() => {
    (prisma.label as any).findFirst = vi.fn().mockResolvedValue(null);
    (prisma.label as any).findMany = vi.fn().mockResolvedValue([]);
    (prisma.label as any).create = vi.fn();
  });

  afterEach(() => {
    (prisma.label as any).findFirst = origLabelFindFirst;
    (prisma.label as any).findMany = origLabelFindMany;
    (prisma.label as any).create = origLabelCreate;
    vi.restoreAllMocks();
  });

  it('membuat label saat belum ada', async () => {
    (prisma.label as any).create.mockResolvedValue({ id: 'new-id', name: 'Favorites' });

    const res = await ensureFavoritesLabel('tenant-a');

    expect(res).toEqual({ id: 'new-id', name: 'Favorites' });
    expect((prisma.label as any).create).toHaveBeenCalledTimes(1);
    expect((prisma.label as any).create).toHaveBeenCalledWith({
      data: { tenant_id: 'tenant-a', name: 'Favorites' },
      select: { id: true, name: true },
    });
  });

  it('idempoten: label sudah ada -> tidak create duplikat', async () => {
    (prisma.label as any).findFirst.mockResolvedValue({ id: 'existing-id', name: 'Favorites' });

    const res = await ensureFavoritesLabel('tenant-a');

    expect(res).toEqual({ id: 'existing-id', name: 'Favorites' });
    expect((prisma.label as any).create).not.toHaveBeenCalled();
  });

  it('variasi kapitalisasi/karakter tak terlihat -> memakai existing, tidak create duplikat', async () => {
    (prisma.label as any).findFirst.mockResolvedValue(null);
    (prisma.label as any).findMany.mockResolvedValue([{ id: 'variant-id', name: '\u200efavorites\u200f' }]);

    const res = await ensureFavoritesLabel('tenant-a');

    expect(res).toEqual({ id: 'variant-id', name: '\u200efavorites\u200f' });
    expect((prisma.label as any).create).not.toHaveBeenCalled();
  });

  it('balapan unique constraint (P2002) -> ambil label yang sudah dibuat proses lain', async () => {
    (prisma.label as any).create.mockRejectedValue(Object.assign(new Error('duplicate'), { code: 'P2002' }));
    (prisma.label as any).findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'raced-id', name: 'Favorites' });

    const res = await ensureFavoritesLabel('tenant-a');

    expect(res).toEqual({ id: 'raced-id', name: 'Favorites' });
  });

  it('tenant berbeda mendapat label Favorites sendiri (tenant-scoped)', async () => {
    (prisma.label as any).create.mockImplementation(async ({ data }: any) => ({
      id: `id-${data.tenant_id}`,
      name: data.name,
    }));

    const a = await ensureFavoritesLabel('tenant-a');
    const b = await ensureFavoritesLabel('tenant-b');

    expect(a).toEqual({ id: 'id-tenant-a', name: 'Favorites' });
    expect(b).toEqual({ id: 'id-tenant-b', name: 'Favorites' });
    expect((prisma.label as any).create).toHaveBeenCalledTimes(2);
    expect((prisma.label as any).create.mock.calls.map((c: any[]) => c[0].data.tenant_id)).toEqual([
      'tenant-a',
      'tenant-b',
    ]);
  });
});

describe('reconcileFromWaha boot self-heal label Favorites', () => {
  const origTenantFindUnique = (prisma.tenant as any).findUnique;
  const origLabelFindFirst = (prisma.label as any).findFirst;
  const origLabelFindMany = (prisma.label as any).findMany;
  const origLabelCreate = (prisma.label as any).create;
  const origCustomerFindMany = (prisma.customer as any).findMany;
  const origCustomerLabelFindMany = (prisma.customerLabel as any).findMany;
  const origFavFindMany = (prisma as any).whatsappFavorite.findMany;
  const origSyncFindUnique = (prisma as any).whatsappFavoriteSync.findUnique;
  const origTx = (prisma as any).$transaction;

  beforeEach(() => {
    resolvePhoneForLidMock.mockReset();
    getWahaClientForTenantMock.mockReset();
    runExclusiveMock.mockReset().mockImplementation(async (_key: string, fn: () => Promise<any>) => fn());
    applyLabelAssociationRowChangeMock.mockReset();

    (prisma.tenant as any).findUnique = vi.fn().mockResolvedValue({ whatsapp_provider: 'WAHA' });
    (prisma.label as any).findFirst = vi.fn().mockResolvedValue(null);
    (prisma.label as any).findMany = vi.fn().mockResolvedValue([]);
    (prisma.label as any).create = vi.fn().mockResolvedValue({ id: 'boot-fav-label-id', name: 'Favorites' });
    (prisma.customer as any).findMany = vi.fn().mockResolvedValue([]);
    (prisma.customerLabel as any).findMany = vi.fn().mockResolvedValue([]);
    (prisma as any).whatsappFavorite.findMany = vi.fn().mockResolvedValue([]);
    (prisma as any).whatsappFavoriteSync.findUnique = vi.fn().mockResolvedValue(null);
    (prisma as any).$transaction = vi.fn(async (cb: any) =>
      cb({
        whatsappFavorite: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }), createMany: vi.fn().mockResolvedValue({ count: 0 }) },
        whatsappFavoriteSync: { upsert: vi.fn().mockResolvedValue({}) },
      })
    );
  });

  afterEach(() => {
    (prisma.tenant as any).findUnique = origTenantFindUnique;
    (prisma.label as any).findFirst = origLabelFindFirst;
    (prisma.label as any).findMany = origLabelFindMany;
    (prisma.label as any).create = origLabelCreate;
    (prisma.customer as any).findMany = origCustomerFindMany;
    (prisma.customerLabel as any).findMany = origCustomerLabelFindMany;
    (prisma as any).whatsappFavorite.findMany = origFavFindMany;
    (prisma as any).whatsappFavoriteSync.findUnique = origSyncFindUnique;
    (prisma as any).$transaction = origTx;
    vi.restoreAllMocks();
  });

  it('reconcile boot saat label belum ada -> ensure label + proyeksi customer_labels', async () => {
    getWahaClientForTenantMock.mockResolvedValue({
      getFavoriteChatIds: vi.fn().mockResolvedValue({ ok: true, ids: ['628111111111@s.whatsapp.net'] }),
    });
    (prisma.customer as any).findMany.mockResolvedValue([{ id: 'c1', phone: '628111111111' }]);

    const res = await whatsappFavoritesService.reconcileFromWaha(TENANT, 'boot');

    expect(res.status).toBe('ok');
    expect((prisma.label as any).create).toHaveBeenCalledTimes(1);
    const adds = applyLabelAssociationRowChangeMock.mock.calls.filter((c: any[]) => c[0].added === true);
    expect(adds).toHaveLength(1);
    expect(adds[0][0]).toEqual({ customerId: 'c1', labelId: 'boot-fav-label-id', added: true });
  });

  it('reconcile boot saat WAHA unavailable tetap self-heal dari whatsapp_favorites tersimpan', async () => {
    getWahaClientForTenantMock.mockResolvedValue({
      getFavoriteChatIds: vi.fn().mockResolvedValue({ ok: false, error: 'timeout' }),
    });
    (prisma as any).whatsappFavorite.findMany.mockResolvedValue([{ jid: '628111111111@s.whatsapp.net' }]);
    (prisma.customer as any).findMany.mockResolvedValue([{ id: 'c1', phone: '628111111111' }]);

    const res = await whatsappFavoritesService.reconcileFromWaha(TENANT, 'boot');

    expect(res.status).toBe('unavailable');
    expect((prisma.label as any).create).toHaveBeenCalledTimes(1);
    const adds = applyLabelAssociationRowChangeMock.mock.calls.filter((c: any[]) => c[0].added === true);
    expect(adds).toHaveLength(1);
    expect(adds[0][0]).toEqual({ customerId: 'c1', labelId: 'boot-fav-label-id', added: true });
  });
});
