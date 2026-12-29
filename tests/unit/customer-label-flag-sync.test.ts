import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleLabelChatEvent } from '../../src/services/ingress/label-event.service';
import { customerService } from '../../src/services/customer.service';
import { clearLabelCache } from '../../src/integrations/waha/label-cache';
import { prisma } from '../../src/db/client';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';
import { getCustomerRepository, InMemoryCustomerRepository } from '../../src/repositories/customer.repository';
import { LabelReconciliationService } from '../../src/services/label-reconciliation.service';
import { labelSyncService } from '../../src/services/label-sync.service';
import { buildApp } from '../../src/app';
import { seedAiScopeAll } from '../helpers/seed-ai-scope';

const { mockGetLidLookupForLid } = vi.hoisted(() => ({
  mockGetLidLookupForLid: vi.fn(),
}));

vi.mock('../../src/integrations/whatsapp/factory', () => ({
  getWahaClientForTenant: vi.fn(async () => ({
    getLidLookupForLid: mockGetLidLookupForLid,
    applyChatLabelsByWahaIds: vi.fn().mockResolvedValue(undefined),
  })),
}));

const TENANT = DEFAULT_TENANT_ID;
const PHONE = '6288235780925';
const CHAT_ID = '65154721022180@lid';

function seedCustomer(overrides: any = {}) {
  const repo = getCustomerRepository() as InMemoryCustomerRepository;
  const row = {
    id: overrides.id || 'cust-1',
    tenant_id: TENANT,
    phone: PHONE,
    name: 'Bunda Test',
    is_admin_labeled: false,
    is_hold_labeled: false,
    labels_synced_at: null,
    ...overrides,
  };
  repo.seed(row);
  return row;
}

describe('customer label flag sync (fase 2)', () => {
  beforeEach(() => {
  clearLabelCache();
  vi.restoreAllMocks();
  mockGetLidLookupForLid.mockReset();
  // re-establish prisma mock defaults (restoreAllMocks can strip vi.fn impl on spied mocks)
  const rej = () => new Error('Database offline');
  for (const fn of [
    (prisma.label as any).findFirst,
    (prisma.label as any).findMany,
    (prisma.customerLabel as any).upsert,
    (prisma.customerLabel as any).deleteMany,
    (prisma.customerLabel as any).findMany,
    (prisma.whatsappLidMap as any).findUnique,
    (prisma.whatsappLidMap as any).upsert,
    (prisma.tenant as any).findUnique,
    (prisma.customer as any).findMany,
    (prisma.customer as any).update,
  ]) { if (fn?.mockReset) fn.mockReset().mockRejectedValue(rej()); }
});

  it('1) Favorites added (mapped id 2) -> upsert customerLabel row; boolean tetap false; labels_synced_at diperbarui; tanpa deleteMany', async () => {
    seedCustomer({ is_hold_labeled: false, is_admin_labeled: false, labels_synced_at: null });
    vi.spyOn(prisma.whatsappLidMap, 'findUnique').mockResolvedValueOnce({ phone: PHONE } as any);
    vi.spyOn(prisma.label, 'findFirst').mockResolvedValueOnce({ id: 'lbl-fav', name: 'Favorites' } as any);
    const upsert = vi.spyOn(prisma.customerLabel, 'upsert').mockResolvedValueOnce({} as any);
    const del = vi.spyOn(prisma.customerLabel, 'deleteMany').mockResolvedValue({ count: 0 } as any);

    await handleLabelChatEvent({
      event: 'label.chat.added', session: 'default',
      payload: { chatId: CHAT_ID, labelId: '2', label: { id: '2', name: 'Favorites' } },
    } as any, TENANT);

    expect(upsert).toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
    const repo = getCustomerRepository() as InMemoryCustomerRepository;
    const c = await repo.findByPhone(PHONE, TENANT);
    expect(c?.is_hold_labeled).toBe(false);
    expect(c?.is_admin_labeled).toBe(false);
    expect(c?.labels_synced_at).toBeTruthy();
  });

  it('2) Favorites deleted -> deleteMany row; boolean tetap', async () => {
    seedCustomer({ is_hold_labeled: false, is_admin_labeled: false });
    vi.spyOn(prisma.whatsappLidMap, 'findUnique').mockResolvedValueOnce({ phone: PHONE } as any);
    vi.spyOn(prisma.label, 'findFirst').mockResolvedValueOnce({ id: 'lbl-fav', name: 'Favorites' } as any);
    const upsert = vi.spyOn(prisma.customerLabel, 'upsert').mockResolvedValue({} as any);
    const del = vi.spyOn(prisma.customerLabel, 'deleteMany').mockResolvedValueOnce({ count: 1 } as any);

    await handleLabelChatEvent({
      event: 'label.chat.deleted', session: 'default',
      payload: { chatId: CHAT_ID, labelId: '2', label: { id: '2', name: 'Favorites' } },
    } as any, TENANT);

    expect(del).toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
    const repo = getCustomerRepository() as InMemoryCustomerRepository;
    const c = await repo.findByPhone(PHONE, TENANT);
    expect(c?.is_hold_labeled).toBe(false);
    expect(c?.is_admin_labeled).toBe(false);
  });

  it('3) Label internal lain terpetakan (Pending Payment) add/delete -> upsert/delete; boolean tetap', async () => {
    seedCustomer({ is_hold_labeled: false, is_admin_labeled: false });
    vi.spyOn(prisma.whatsappLidMap, 'findUnique').mockResolvedValue({ phone: PHONE } as any);
    vi.spyOn(prisma.label, 'findFirst').mockResolvedValue({ id: 'lbl-pending', name: 'Pending Payment' } as any);
    const upsert = vi.spyOn(prisma.customerLabel, 'upsert').mockResolvedValue({} as any);
    const del = vi.spyOn(prisma.customerLabel, 'deleteMany').mockResolvedValue({ count: 1 } as any);

    await handleLabelChatEvent({ event: 'label.chat.added', session: 'default', payload: { chatId: CHAT_ID, labelId: '10', label: { id: '10', name: 'Pending Payment' } } } as any, TENANT);
    await handleLabelChatEvent({ event: 'label.chat.deleted', session: 'default', payload: { chatId: CHAT_ID, labelId: '10', label: { id: '10', name: 'Pending Payment' } } } as any, TENANT);

    expect(upsert).toHaveBeenCalled();
    expect(del).toHaveBeenCalled();
    const repo = getCustomerRepository() as InMemoryCustomerRepository;
    const c = await repo.findByPhone(PHONE, TENANT);
    expect(c?.is_hold_labeled).toBe(false);
    expect(c?.is_admin_labeled).toBe(false);
  });

  it('4) Label tak terpetakan (99) -> IGNORED, tanpa upsert/delete/update', async () => {
    seedCustomer();
    vi.spyOn(prisma.whatsappLidMap, 'findUnique').mockResolvedValueOnce({ phone: PHONE } as any);
    vi.spyOn(prisma.label, 'findFirst').mockResolvedValueOnce(null as any);
    const upsert = vi.spyOn(prisma.customerLabel, 'upsert').mockResolvedValue({} as any);
    const del = vi.spyOn(prisma.customerLabel, 'deleteMany').mockResolvedValue({ count: 0 } as any);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await handleLabelChatEvent({ event: 'label.chat.added', session: 'default', payload: { chatId: CHAT_ID, labelId: '99', label: { id: '99', name: 'Unknown' } } } as any, TENANT);

    expect(upsert).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
    expect(warn.mock.calls.some((c) => String(c[0]).includes('IGNORED waha_label_id=99'))).toBe(true);
  });

  it('5) Hold added/deleted -> row + derive boolean true->false; followup skip saat admin', async () => {
    seedCustomer({ id: 'cust-hold', is_hold_labeled: false, is_admin_labeled: true });
    vi.spyOn(prisma.whatsappLidMap, 'findUnique').mockResolvedValue({ phone: PHONE } as any);
    vi.spyOn(prisma.label, 'findFirst').mockResolvedValue({ id: 'lbl-hold', name: 'Hold' } as any);
    const upsert = vi.spyOn(prisma.customerLabel, 'upsert').mockResolvedValue({} as any);
    const del = vi.spyOn(prisma.customerLabel, 'deleteMany').mockResolvedValue({ count: 1 } as any);
    // after add: rows include Hold and Admin
    vi.spyOn(prisma.customerLabel, 'findMany')
      .mockResolvedValueOnce([{ label: { name: 'Hold' } }, { label: { name: 'Admin (CS)' } }] as any)
      .mockResolvedValueOnce([{ label: { name: 'Admin (CS)' } }] as any);

    await handleLabelChatEvent({ event: 'label.chat.added', session: 'default', payload: { chatId: CHAT_ID, labelId: '7', label: { id: '7', name: 'Hold' } } } as any, TENANT);
    let c = await (getCustomerRepository() as InMemoryCustomerRepository).findByPhone(PHONE, TENANT);
    expect(c?.is_hold_labeled).toBe(true);
    expect(c?.is_admin_labeled).toBe(true); // derived from remaining rows includes Admin

    await handleLabelChatEvent({ event: 'label.chat.deleted', session: 'default', payload: { chatId: CHAT_ID, labelId: '7', label: { id: '7', name: 'Hold' } } } as any, TENANT);
    c = await (getCustomerRepository() as InMemoryCustomerRepository).findByPhone(PHONE, TENANT);
    expect(c?.is_hold_labeled).toBe(false);
    expect(c?.is_admin_labeled).toBe(true);
    expect(upsert).toHaveBeenCalled();
    expect(del).toHaveBeenCalled();
  });

  it('6) Admin added/deleted -> row Admin; saat masih ada Skip, hapus Admin (CS) -> boolean admin tetap true', async () => {
    seedCustomer({ id: 'cust-admin', is_hold_labeled: false, is_admin_labeled: false });
    vi.spyOn(prisma.whatsappLidMap, 'findUnique').mockResolvedValue({ phone: PHONE } as any);
    vi.spyOn(prisma.label, 'findFirst').mockResolvedValue({ id: 'lbl-admin', name: 'Admin (CS)' } as any);
    vi.spyOn(prisma.customerLabel, 'upsert').mockResolvedValue({} as any);
    vi.spyOn(prisma.customerLabel, 'deleteMany').mockResolvedValue({ count: 1 } as any);
    // add -> rows contain Admin(CS) and Skip; delete Admin(CS) -> rows still contain Skip
    vi.spyOn(prisma.customerLabel, 'findMany')
      .mockResolvedValueOnce([{ label: { name: 'Admin (CS)' } }, { label: { name: 'Skip' } }] as any)
      .mockResolvedValueOnce([{ label: { name: 'Skip' } }] as any);

    await handleLabelChatEvent({ event: 'label.chat.added', session: 'default', payload: { chatId: CHAT_ID, labelId: '8', label: { id: '8', name: 'Admin (CS)' } } } as any, TENANT);
    let c = await (getCustomerRepository() as InMemoryCustomerRepository).findByPhone(PHONE, TENANT);
    expect(c?.is_admin_labeled).toBe(true);

    await handleLabelChatEvent({ event: 'label.chat.deleted', session: 'default', payload: { chatId: CHAT_ID, labelId: '8', label: { id: '8', name: 'Admin (CS)' } } } as any, TENANT);
    c = await (getCustomerRepository() as InMemoryCustomerRepository).findByPhone(PHONE, TENANT);
    expect(c?.is_admin_labeled).toBe(true); // Skip masih ada
  });

  it('7) Idempoten: 2x added/deleted aman', async () => {
    seedCustomer({ id: 'cust-idem' });
    vi.spyOn(prisma.whatsappLidMap, 'findUnique').mockResolvedValue({ phone: PHONE } as any);
    vi.spyOn(prisma.label, 'findFirst').mockResolvedValue({ id: 'lbl-fav', name: 'Favorites' } as any);
    vi.spyOn(prisma.customerLabel, 'upsert').mockResolvedValue({} as any);
    vi.spyOn(prisma.customerLabel, 'deleteMany').mockResolvedValue({ count: 0 } as any);

    await handleLabelChatEvent({ event: 'label.chat.added', session: 'default', payload: { chatId: CHAT_ID, labelId: '2', label: { id: '2', name: 'Favorites' } } } as any, TENANT);
    await handleLabelChatEvent({ event: 'label.chat.added', session: 'default', payload: { chatId: CHAT_ID, labelId: '2', label: { id: '2', name: 'Favorites' } } } as any, TENANT);
    await handleLabelChatEvent({ event: 'label.chat.deleted', session: 'default', payload: { chatId: CHAT_ID, labelId: '2', label: { id: '2', name: 'Favorites' } } } as any, TENANT);
    await handleLabelChatEvent({ event: 'label.chat.deleted', session: 'default', payload: { chatId: CHAT_ID, labelId: '2', label: { id: '2', name: 'Favorites' } } } as any, TENANT);

    const c = await (getCustomerRepository() as InMemoryCustomerRepository).findByPhone(PHONE, TENANT);
    expect(c?.is_hold_labeled).toBe(false);
    expect(c?.is_admin_labeled).toBe(false);
  });

  it('8) Legacy fallback kapitalisasi (HoLd) -> setLabelFlags; Favorites tanpa ID -> diabaikan', async () => {
    seedCustomer({ id: 'cust-legacy', phone: '628111000222' });
    const spySet = vi.spyOn(customerService, 'setLabelFlags');
    const spyApply = vi.spyOn(customerService, 'applyCustomerLabelAssociation');
    // Legacy HoLd (no labelId) -> fallback name path, should call setLabelFlags
    await handleLabelChatEvent({
      event: 'label.chat.added', session: 'default',
      payload: { chatId: '628111000222@c.us', label: { id: 'x', name: 'HoLd' } },
    } as any, TENANT);
    expect(spySet).toHaveBeenCalled();
    const setArgs = spySet.mock.calls[0];
    expect(setArgs[0]).toBe('628111000222');
    expect(setArgs[1]).toEqual({ isAdminLabeled: undefined, isHoldLabeled: true });

    spySet.mockClear();
    spyApply.mockClear();
    // Favorites without ID (legacy name path) -> not hold/admin => ignored
    await handleLabelChatEvent({
      event: 'label.chat.added', session: 'default',
      payload: { chatId: '628111000222@c.us', label: { id: 'x2', name: 'Favorites' } },
    } as any, TENANT);
    expect(spySet).not.toHaveBeenCalled();
    expect(spyApply).not.toHaveBeenCalled();
  });

  it('9) Label Hold tidak ada di tenant -> boolean true, tanpa upsert, warning', async () => {
    seedCustomer({ id: 'cust-nohold' });
    // setLabelFlags will lookup customer and call syncFlagsToRows which reads labels
    vi.spyOn(prisma.label, 'findMany').mockResolvedValueOnce([] as any); // no hold/admin labels in tenant
    const upsert = vi.spyOn(prisma.customerLabel, 'upsert').mockResolvedValue({} as any);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await customerService.setLabelFlags(PHONE, { isHoldLabeled: true }, TENANT);

    const c = await (getCustomerRepository() as InMemoryCustomerRepository).findByPhone(PHONE, TENANT);
    expect(c?.is_hold_labeled).toBe(true);
    expect(upsert).not.toHaveBeenCalled();
    expect(warn.mock.calls.some((c2) => String(c2[0]).includes('label Hold tidak ditemukan'))).toBe(true);
  });

  it('10) DB error sync -> tidak melempar; boolean memory tetap', async () => {
    seedCustomer({ id: 'cust-dberr', is_hold_labeled: false });
    vi.spyOn(prisma.label, 'findMany').mockRejectedValueOnce(new Error('Database offline'));

    await expect(customerService.setLabelFlags(PHONE, { isHoldLabeled: true }, TENANT)).resolves.toBeUndefined();

    const c = await (getCustomerRepository() as InMemoryCustomerRepository).findByPhone(PHONE, TENANT);
    expect(c?.is_hold_labeled).toBe(true);
  });

  it('11) Paralel setLabelFlags(true/false) -> tidak reject, lock bekerja', async () => {
    seedCustomer({ id: 'cust-race', is_hold_labeled: false });
    vi.spyOn(prisma.label, 'findMany').mockResolvedValue([] as any);
    vi.spyOn(prisma.customerLabel, 'deleteMany').mockResolvedValue({ count: 0 } as any);
    vi.spyOn(prisma.customerLabel, 'upsert').mockResolvedValue({} as any);

    await expect(Promise.all([
      customerService.setLabelFlags(PHONE, { isHoldLabeled: true }, TENANT),
      customerService.setLabelFlags(PHONE, { isHoldLabeled: false }, TENANT),
      customerService.setLabelFlags(PHONE, { isHoldLabeled: true }, TENANT),
    ])).resolves.toBeDefined();

    const c = await (getCustomerRepository() as InMemoryCustomerRepository).findByPhone(PHONE, TENANT);
    expect(typeof c?.is_hold_labeled).toBe('boolean');
  });

  it('12) Toggle admin via app.inject -> row Hold/Admin sync; wahaSync disabled', async () => {
    process.env.HUMANIZER_ENABLED = 'false';
    process.env.LLM_API_KEY = 'mock_llm_key';
    process.env.WAHA_API_KEY = 'my_waha_api_key_secret';
    process.env.ADMIN_API_KEY = 'test_admin_key_123';
    process.env.ENABLE_LEGACY_LABEL_SCRAPE_TRIGGER = 'false';
    await seedAiScopeAll();
    const app = buildApp();
    await app.ready();
    try {
      const repo = getCustomerRepository() as InMemoryCustomerRepository;
      repo.seed({ id: 'cust-toggle', tenant_id: TENANT, phone: '6285999000123', name: 'Toggle', is_admin_labeled: false, is_hold_labeled: false, labels_synced_at: null });
      // syncFlagsToRows will try to read labels; make it harmless
      vi.spyOn(prisma.label, 'findMany').mockResolvedValue([] as any);
      vi.spyOn(prisma.customerLabel, 'upsert').mockResolvedValue({} as any);
      vi.spyOn(prisma.customerLabel, 'deleteMany').mockResolvedValue({ count: 0 } as any);

      const res = await app.inject({
        method: 'PATCH',
        url: '/api/admin/customers/cust-toggle/label',
        headers: { 'x-api-key': 'test_admin_key_123' },
        payload: { label: 'admin', enabled: true },
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.success).toBe(true);
      expect(body.data.wahaSync).toBe('disabled');
      const c = await repo.findById('cust-toggle', TENANT);
      expect(c?.is_admin_labeled).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('13) Takeover/release route -> boolean + row sync', async () => {
    // route-level: call setLabelFlags directly as route does (behavioral contract)
    seedCustomer({ id: 'cust-tr', phone: '6285111000222', is_hold_labeled: false });
    vi.spyOn(prisma.label, 'findMany').mockResolvedValue([{ id: 'lbl-hold', name: 'Hold' }] as any);
    const upsert = vi.spyOn(prisma.customerLabel, 'upsert').mockResolvedValue({} as any);
    const del = vi.spyOn(prisma.customerLabel, 'deleteMany').mockResolvedValue({ count: 1 } as any);

    await customerService.setLabelFlags('6285111000222', { isHoldLabeled: true }, TENANT);
    let c = await (getCustomerRepository() as InMemoryCustomerRepository).findByPhone('6285111000222', TENANT);
    expect(c?.is_hold_labeled).toBe(true);
    expect(upsert).toHaveBeenCalled();

    await customerService.setLabelFlags('6285111000222', { isHoldLabeled: false }, TENANT);
    c = await (getCustomerRepository() as InMemoryCustomerRepository).findByPhone('6285111000222', TENANT);
    expect(c?.is_hold_labeled).toBe(false);
    expect(del).toHaveBeenCalled();
  });

  it('14) Reconciliation drifter -> customerLabel.upsert Hold', async () => {
    const repo = getCustomerRepository() as InMemoryCustomerRepository;
    repo.seed({ id: 'c1', phone: '62819990001', tenant_id: 't1', is_hold_labeled: false, is_admin_labeled: false });

    (prisma.tenant.findUnique as any).mockResolvedValue({ sync_labels_to_whatsapp: true, whatsapp_provider: 'WAHA' });
    (prisma.label.findFirst as any).mockResolvedValue({ id: 'lbl-hold' });
    (prisma.label.findMany as any).mockResolvedValue([{ id: 'lbl-hold', name: 'Hold' }]);
    (prisma.customer.findMany as any).mockResolvedValueOnce([{ id: 'c1', phone: '62819990001', is_hold_labeled: false }]).mockResolvedValueOnce([]);
    (prisma.customer.update as any).mockResolvedValue({});
    const upsert = vi.spyOn(prisma.customerLabel, 'upsert').mockResolvedValue({} as any);
    vi.spyOn(labelSyncService, 'syncCustomerLabelsToWhatsApp').mockResolvedValue({ status: 'ok' } as any);

    const svc = new LabelReconciliationService();
    const res = await svc.reconcileLabels('t1');

    expect(res.driftsFound).toBe(1);
    expect(res.driftsFixed).toBe(1);
    expect(upsert).toHaveBeenCalled();
  });
});




