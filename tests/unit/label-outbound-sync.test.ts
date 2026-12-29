import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { prisma } from '../../src/db/client';
import { wahaClient, WahaClient } from '../../src/integrations/waha/client';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';
import { getWahaClientForTenant } from '../../src/integrations/whatsapp/factory';
import { labelSyncService } from '../../src/services/label-sync.service';

vi.mock('../../src/integrations/whatsapp/factory', async (importOriginal) => {
  const actual = await importOriginal<any>();
  const { wahaClient } = await import('../../src/integrations/waha/client');
  return {
    ...actual,
    getWahaClientForTenant: vi.fn(async () => wahaClient),
  };
});

describe('labelSyncService.syncCustomerLabelsToWhatsApp - kontrak opt-in', () => {
  const origTenantFind = (prisma.tenant as any).findUnique;
  const origLabelFindMany = (prisma.label as any).findMany;
  const origCustomerFind = (prisma.customer as any).findUnique;

  beforeEach(() => {
    (prisma.tenant as any).findUnique = vi.fn();
    (prisma.label as any).findMany = vi.fn();
    (prisma.customer as any).findUnique = vi.fn();
    const factoryMock = getWahaClientForTenant as any;
    factoryMock.mockClear();
    factoryMock.mockImplementation(async () => wahaClient);
  });

  afterEach(() => {
    (prisma.tenant as any).findUnique = origTenantFind;
    (prisma.label as any).findMany = origLabelFindMany;
    (prisma.customer as any).findUnique = origCustomerFind;
    vi.restoreAllMocks();
  });

  const mockTenant = (sync: boolean, provider: string = 'WAHA') => {
    (prisma.tenant.findUnique as any).mockResolvedValue({
      sync_labels_to_whatsapp: sync,
      whatsapp_provider: provider,
    });
  };

  it('1. flag OFF -> disabled, tidak ada panggilan WAHA', async () => {
    mockTenant(false);
    const spy = vi.spyOn(wahaClient as any, 'applyChatLabelsByWahaIds').mockResolvedValue(true);

    const res = await labelSyncService.syncCustomerLabelsToWhatsApp({
      tenantId: DEFAULT_TENANT_ID,
      phone: '628123456789',
      addLabelIds: ['lbl-1'],
      origin: 'test',
    });

    expect(res).toEqual({ status: 'disabled' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('2. tenant lookup reject (DB offline) -> disabled, nol panggilan WAHA', async () => {
    (prisma.tenant.findUnique as any).mockRejectedValue(new Error('Database offline'));
    const spy = vi.spyOn(wahaClient as any, 'applyChatLabelsByWahaIds').mockResolvedValue(true);

    const res = await labelSyncService.syncCustomerLabelsToWhatsApp({
      tenantId: DEFAULT_TENANT_ID,
      phone: '628123456789',
      addLabelIds: ['lbl-1'],
      origin: 'test',
    });

    expect(res).toEqual({ status: 'disabled' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('3. provider WABA + flag true -> disabled', async () => {
    mockTenant(true, 'WABA');
    const spy = vi.spyOn(wahaClient as any, 'applyChatLabelsByWahaIds').mockResolvedValue(true);

    const res = await labelSyncService.syncCustomerLabelsToWhatsApp({
      tenantId: DEFAULT_TENANT_ID,
      phone: '628123456789',
      addLabelIds: ['lbl-1'],
      origin: 'test',
    });

    expect(res).toEqual({ status: 'disabled' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('4. flag ON + label punya waha_label_id -> apply dipanggil dengan chatId JID', async () => {
    mockTenant(true);
    (prisma.label.findMany as any).mockResolvedValue([
      { id: 'lbl-hold', name: 'Hold', waha_label_id: '7' },
    ]);
    const spy = vi.spyOn(wahaClient as any, 'applyChatLabelsByWahaIds').mockResolvedValue(true);

    const res = await labelSyncService.syncCustomerLabelsToWhatsApp({
      tenantId: DEFAULT_TENANT_ID,
      phone: '628123456789',
      addLabelIds: ['lbl-hold'],
      origin: 'test',
    });

    expect(res).toEqual({ status: 'ok' });
    expect(spy).toHaveBeenCalledWith('628123456789@s.whatsapp.net', ['7'], []);
  });

  it('5. flag ON + label internal waha_label_id null -> skipped, nol panggilan WAHA (anti fallback nama)', async () => {
    mockTenant(true);
    (prisma.label.findMany as any).mockResolvedValue([
      { id: 'lbl-hold', name: 'Hold', waha_label_id: null },
    ]);
    const spy = vi.spyOn(wahaClient as any, 'applyChatLabelsByWahaIds').mockResolvedValue(true);

    const res = await labelSyncService.syncCustomerLabelsToWhatsApp({
      tenantId: DEFAULT_TENANT_ID,
      phone: '628123456789',
      addLabelIds: ['lbl-hold'],
      origin: 'test',
    });

    expect(res.status).toBe('skipped');
    expect(res.reason).toBe('waha_label_id_belum_dipetakan');
    expect(spy).not.toHaveBeenCalled();
  });

  it('6. flag ON + WAHA return false -> failed (bukan klaim sukses), tidak throw', async () => {
    mockTenant(true);
    (prisma.label.findMany as any).mockResolvedValue([
      { id: 'lbl-hold', name: 'Hold', waha_label_id: '7' },
    ]);
    vi.spyOn(wahaClient as any, 'applyChatLabelsByWahaIds').mockResolvedValue(false);

    const res = await labelSyncService.syncCustomerLabelsToWhatsApp({
      tenantId: DEFAULT_TENANT_ID,
      phone: '628123456789',
      addLabelIds: ['lbl-hold'],
      origin: 'test',
    });

    expect(res).toEqual({ status: 'failed', reason: 'waha_menolak' });
  });

  it('7. flag ON + applyChatLabelsByWahaIds throw -> failed, tidak throw', async () => {
    mockTenant(true);
    (prisma.label.findMany as any).mockResolvedValue([
      { id: 'lbl-hold', name: 'Hold', waha_label_id: '7' },
    ]);
    vi.spyOn(wahaClient as any, 'applyChatLabelsByWahaIds').mockRejectedValue(new Error('boom'));

    const res = await labelSyncService.syncCustomerLabelsToWhatsApp({
      tenantId: DEFAULT_TENANT_ID,
      phone: '628123456789',
      addLabelIds: ['lbl-hold'],
      origin: 'test',
    });

    expect(res.status).toBe('failed');
    expect(String(res.reason || '')).toContain('boom');
  });

  it('8. add & remove bersamaan -> argumen add/remove dipetakan benar', async () => {
    mockTenant(true);
    (prisma.label.findMany as any).mockResolvedValue([
      { id: 'lbl-hold', name: 'Hold', waha_label_id: '7' },
      { id: 'lbl-admin', name: 'Admin', waha_label_id: '9' },
    ]);
    const spy = vi.spyOn(wahaClient as any, 'applyChatLabelsByWahaIds').mockResolvedValue(true);

    const res = await labelSyncService.syncCustomerLabelsToWhatsApp({
      tenantId: DEFAULT_TENANT_ID,
      phone: '628123456789',
      addLabelIds: ['lbl-hold'],
      removeLabelIds: ['lbl-admin'],
      origin: 'test',
    });

    expect(res).toEqual({ status: 'ok' });
    expect(spy).toHaveBeenCalledWith('628123456789@s.whatsapp.net', ['7'], ['9']);
  });

  it('9. phone @lid -> chatId diteruskan apa adanya (tanpa suffix ganda)', async () => {
    mockTenant(true);
    (prisma.label.findMany as any).mockResolvedValue([
      { id: 'lbl-hold', name: 'Hold', waha_label_id: '7' },
    ]);
    const spy = vi.spyOn(wahaClient as any, 'applyChatLabelsByWahaIds').mockResolvedValue(true);

    const res = await labelSyncService.syncCustomerLabelsToWhatsApp({
      tenantId: DEFAULT_TENANT_ID,
      phone: '65154721022180@lid',
      addLabelIds: ['lbl-hold'],
      origin: 'test',
    });

    expect(res).toEqual({ status: 'ok' });
    expect(spy).toHaveBeenCalledWith('65154721022180@lid', ['7'], []);
    const calledChatId = String(spy.mock.calls[0][0]);
    expect(calledChatId).not.toContain('@lid@');
    expect(calledChatId).not.toContain('@s.whatsapp.net');
  });

  it('10. no-op (add/remove kosong) -> noop, nol panggilan WAHA', async () => {
    mockTenant(true);
    const spy = vi.spyOn(wahaClient as any, 'applyChatLabelsByWahaIds').mockResolvedValue(true);

    const res = await labelSyncService.syncCustomerLabelsToWhatsApp({
      tenantId: DEFAULT_TENANT_ID,
      phone: '628123456789',
      addLabelIds: [],
      removeLabelIds: [],
      origin: 'test',
    });

    expect(res).toEqual({ status: 'noop' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('11. idempotensi mock client: panggil 2x add id sama -> mockChatLabelIds tetap 1 elemen', async () => {
    const client = new WahaClient();
    (client as any).session = 'default';
    client.mockChatLabelIds.clear();

    const ok1 = await client.applyChatLabelsByWahaIds('628123456789@s.whatsapp.net', ['7'], []);
    const ok2 = await client.applyChatLabelsByWahaIds('628123456789@s.whatsapp.net', ['7'], []);

    expect(ok1).toBe(true);
    expect(ok2).toBe(true);
    // Key disimpan dalam bentuk JID yang sudah dinormalisasi (resolveActiveJid -> @c.us).
    const stored = client.mockChatLabelIds.get('628123456789@c.us') || client.mockChatLabelIds.get('628123456789@s.whatsapp.net');
    expect(stored).toEqual(['7']);
  });

  it('12. addLabelNames resolve nama internal case-insensitive -> apply WAHA by ID', async () => {
    mockTenant(true);
    (prisma.label.findMany as any).mockResolvedValue([
      { id: 'lbl-hold', name: 'Hold', waha_label_id: '7' },
    ]);
    const spy = vi.spyOn(wahaClient as any, 'applyChatLabelsByWahaIds').mockResolvedValue(true);

    const res = await labelSyncService.syncCustomerLabelsToWhatsApp({
      tenantId: DEFAULT_TENANT_ID,
      phone: '628123456789',
      addLabelNames: ['hold'],
      origin: 'test_name_resolve',
    });

    expect(res).toEqual({ status: 'ok' });
    expect(spy).toHaveBeenCalledWith('628123456789@s.whatsapp.net', ['7'], []);
  });

  it('13. addLabelNames nama tidak ketemu di DB -> skipped (fail-closed), nol panggilan WAHA', async () => {
    mockTenant(true);
    (prisma.label.findMany as any).mockResolvedValue([]);
    const spy = vi.spyOn(wahaClient as any, 'applyChatLabelsByWahaIds').mockResolvedValue(true);

    const res = await labelSyncService.syncCustomerLabelsToWhatsApp({
      tenantId: DEFAULT_TENANT_ID,
      phone: '628123456789',
      addLabelNames: ['admin'],
      origin: 'test_name_not_found',
    });

    expect(res).toEqual({ status: 'skipped', reason: 'label_internal_tidak_ditemukan' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('14. addLabelNames "Admin (CS)" resolve ke label internal admin kanonis (bukan shorthand "admin")', async () => {
    mockTenant(true);
    (prisma.label.findMany as any).mockResolvedValue([
      { id: 'lbl-admin', name: 'Admin (CS)', waha_label_id: '9' },
    ]);
    const spy = vi.spyOn(wahaClient as any, 'applyChatLabelsByWahaIds').mockResolvedValue(true);

    const res = await labelSyncService.syncCustomerLabelsToWhatsApp({
      tenantId: DEFAULT_TENANT_ID,
      phone: '628123456789',
      addLabelNames: ['Admin (CS)'],
      removeLabelNames: [],
      origin: 'test_admin_canonical',
    });

    expect(res).toEqual({ status: 'ok' });
    expect(spy).toHaveBeenCalledWith('628123456789@s.whatsapp.net', ['9'], []);
  });

  it('15. removeLabelNames resolve nama internal -> remove ID WAHA yang benar', async () => {
    mockTenant(true);
    (prisma.label.findMany as any).mockResolvedValue([
      { id: 'lbl-admin', name: 'Admin (CS)', waha_label_id: '9' },
    ]);
    const spy = vi.spyOn(wahaClient as any, 'applyChatLabelsByWahaIds').mockResolvedValue(true);

    const res = await labelSyncService.syncCustomerLabelsToWhatsApp({
      tenantId: DEFAULT_TENANT_ID,
      phone: '628123456789',
      addLabelNames: [],
      removeLabelNames: ['Admin (CS)'],
      origin: 'test_remove_admin',
    });

    expect(res).toEqual({ status: 'ok' });
    expect(spy).toHaveBeenCalledWith('628123456789@s.whatsapp.net', [], ['9']);
  });
});
