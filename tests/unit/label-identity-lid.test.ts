import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleLabelChatEvent } from '../../src/services/ingress/label-event.service';
import { customerService } from '../../src/services/customer.service';
import { clearLabelCache, getCachedLidPhone } from '../../src/integrations/waha/label-cache';
import { prisma } from '../../src/db/client';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';
import { labelIdentityService } from '../../src/services/label-identity.service';

const { mockGetLidLookupForLid, mockGetLidLookupForPhone } = vi.hoisted(() => ({
  mockGetLidLookupForLid: vi.fn(),
  mockGetLidLookupForPhone: vi.fn(),
}));

vi.mock('../../src/integrations/whatsapp/factory', () => ({
  getWahaClientForTenant: vi.fn(async () => ({
    getLidLookupForLid: mockGetLidLookupForLid,
    getLidLookupForPhone: mockGetLidLookupForPhone,
  })),
}));

/**
 * Fase 2 plan label-outbound-lid-aware + Fase 2 hold-label-sync:
 * identitas LID persisten + pemetaan label berbasis ID.
 * Mapped label -> applyCustomerLabelAssociation (generik). Legacy -> setLabelFlags.
 * Offline: Prisma mock global reject "Database offline" (tests/setup.ts). Spy per-kasus.
 */
describe('label identity LID-aware (fase 2)', () => {
  beforeEach(() => {
    clearLabelCache();
    vi.clearAllMocks();
    mockGetLidLookupForLid.mockReset();
    mockGetLidLookupForPhone.mockReset();
  });

  it('1) cache dingin + DB punya row -> phone terpakai, applyCustomerLabelAssociation dipanggil dengan phone (bukan digit LID)', async () => {
    vi.spyOn(prisma.whatsappLidMap, 'findUnique').mockResolvedValueOnce({ phone: '6288235780925' } as any);
    vi.spyOn(prisma.label, 'findFirst').mockResolvedValueOnce({ id: 'lbl_hold', name: 'Hold' } as any);
    const spy = vi.spyOn(customerService, 'applyCustomerLabelAssociation').mockResolvedValue(undefined as any);

    await handleLabelChatEvent({
      event: 'label.chat.added',
      session: 'default',
      payload: { chatId: '65154721022180@lid', labelId: '7', label: { id: '7', name: 'Hold' } },
    } as any, DEFAULT_TENANT_ID);

    expect(spy).toHaveBeenCalledWith({
      tenantId: DEFAULT_TENANT_ID,
      phone: '6288235780925',
      labelId: 'lbl_hold',
      labelName: 'Hold',
      added: true,
    });
    expect(mockGetLidLookupForLid).not.toHaveBeenCalled();
  });

  it('2) cache dingin + DB kosong + getLidLookupForLid ok -> resolve + whatsappLidMap.upsert dipanggil (persist)', async () => {
    vi.spyOn(prisma.whatsappLidMap, 'findUnique').mockRejectedValueOnce(new Error('Database offline'));
    vi.spyOn(prisma.whatsappLidMap, 'upsert').mockResolvedValueOnce({} as any);
    vi.spyOn(prisma.label, 'findFirst').mockResolvedValueOnce({ id: 'lbl_hold', name: 'Hold' } as any);
    mockGetLidLookupForLid.mockResolvedValueOnce({ ok: true, lid: '65154721022180@lid', pn: '6288235780925@c.us' });
    const spy = vi.spyOn(customerService, 'applyCustomerLabelAssociation').mockResolvedValue(undefined as any);

    await handleLabelChatEvent({
      event: 'label.chat.added',
      session: 'default',
      payload: { chatId: '65154721022180@lid', labelId: '7', label: { id: '7', name: 'Hold' } },
    } as any, DEFAULT_TENANT_ID);

    expect(mockGetLidLookupForLid).toHaveBeenCalledWith('65154721022180@lid');
    expect(prisma.whatsappLidMap.upsert).toHaveBeenCalled();
    expect(spy).toHaveBeenCalledWith({
      tenantId: DEFAULT_TENANT_ID,
      phone: '6288235780925',
      labelId: 'lbl_hold',
      labelName: 'Hold',
      added: true,
    });
    expect(getCachedLidPhone('65154721022180@lid')).toBe('6288235780925');
  });

  it('3) cache dingin + DB kosong + lookup pn null -> tidak ada setLabelFlags/apply, log DIBUANG', async () => {
    vi.spyOn(prisma.whatsappLidMap, 'findUnique').mockRejectedValueOnce(new Error('Database offline'));
    vi.spyOn(prisma.whatsappLidMap, 'upsert').mockResolvedValue({} as any);
    mockGetLidLookupForLid.mockResolvedValueOnce({ ok: true, lid: '99900011122233@lid', pn: null });
    const spySet = vi.spyOn(customerService, 'setLabelFlags').mockResolvedValue(undefined as any);
    const spyApply = vi.spyOn(customerService, 'applyCustomerLabelAssociation').mockResolvedValue(undefined as any);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await handleLabelChatEvent({
      event: 'label.chat.added',
      session: 'default',
      payload: { chatId: '99900011122233@lid', labelId: '7', label: { id: '7', name: 'Hold' } },
    } as any, DEFAULT_TENANT_ID);

    expect(spySet).not.toHaveBeenCalled();
    expect(spyApply).not.toHaveBeenCalled();
    expect(warn.mock.calls.some((c) => String(c[0]).includes('DIBUANG'))).toBe(true);
  });

  it('4) labelId ada + mapping DB -> label found -> flags sesuai; tidak ada name matching', async () => {
    // cache lid sudah diisi via DB row
    vi.spyOn(prisma.whatsappLidMap, 'findUnique').mockResolvedValueOnce({ phone: '628111222333' } as any);
    vi.spyOn(prisma.label, 'findFirst').mockResolvedValueOnce({ id: 'lbl_admin', name: 'Admin' } as any);
    const spy = vi.spyOn(customerService, 'applyCustomerLabelAssociation').mockResolvedValue(undefined as any);

    await handleLabelChatEvent({
      event: 'label.chat.added',
      session: 'default',
      payload: { chatId: '777888999000@lid', labelId: '42', label: { id: '42', name: 'Nama Acak Tidak Dipakai' } },
    } as any, DEFAULT_TENANT_ID);

    expect(spy).toHaveBeenCalledWith({
      tenantId: DEFAULT_TENANT_ID,
      phone: '628111222333',
      labelId: 'lbl_admin',
      labelName: 'Admin',
      added: true,
    });
    // pastikan query mapping pakai waha_label_id (ID), bukan name
    expect(prisma.label.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ waha_label_id: '42' }),
    }));
  });

  it('5) labelId ada + mapping DB null (DB online, unmapped) -> event diabaikan, log IGNORED waha_label_id', async () => {
    vi.spyOn(prisma.whatsappLidMap, 'findUnique').mockResolvedValueOnce({ phone: '628111222333' } as any);
    vi.spyOn(prisma.label, 'findFirst').mockResolvedValueOnce(null as any);
    const spySet = vi.spyOn(customerService, 'setLabelFlags').mockResolvedValue(undefined as any);
    const spyApply = vi.spyOn(customerService, 'applyCustomerLabelAssociation').mockResolvedValue(undefined as any);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await handleLabelChatEvent({
      event: 'label.chat.added',
      session: 'default',
      payload: { chatId: '777888999001@lid', labelId: '99', label: { id: '99', name: 'Hold' } },
    } as any, DEFAULT_TENANT_ID);

    expect(spySet).not.toHaveBeenCalled();
    expect(spyApply).not.toHaveBeenCalled();
    expect(warn.mock.calls.some((c) => String(c[0]).includes('IGNORED waha_label_id=99'))).toBe(true);
  });

  it('6) dua event berurutan (added lalu deleted) dengan ID sama -> applyCustomerLabelAssociation true lalu false', async () => {
    vi.spyOn(prisma.whatsappLidMap, 'findUnique').mockResolvedValue({ phone: '6288235780925' } as any);
    vi.spyOn(prisma.label, 'findFirst').mockResolvedValue({ id: 'lbl_hold', name: 'Hold' } as any);
    const spy = vi.spyOn(customerService, 'applyCustomerLabelAssociation').mockResolvedValue(undefined as any);

    await handleLabelChatEvent({
      event: 'label.chat.added',
      session: 'default',
      payload: { chatId: '65154721022180@lid', labelId: '7', label: { id: '7', name: 'Hold' } },
    } as any, DEFAULT_TENANT_ID);
    await handleLabelChatEvent({
      event: 'label.chat.deleted',
      session: 'default',
      payload: { chatId: '65154721022180@lid', labelId: '7', label: { id: '7', name: 'Hold' } },
    } as any, DEFAULT_TENANT_ID);

    expect(spy).toHaveBeenNthCalledWith(1, {
      tenantId: DEFAULT_TENANT_ID,
      phone: '6288235780925',
      labelId: 'lbl_hold',
      labelName: 'Hold',
      added: true,
    });
    expect(spy).toHaveBeenNthCalledWith(2, {
      tenantId: DEFAULT_TENANT_ID,
      phone: '6288235780925',
      labelId: 'lbl_hold',
      labelName: 'Hold',
      added: false,
    });
  });

  it('7) payload tanpa label object tapi labelId valid -> tetap diproses (mapping ID)', async () => {
    vi.spyOn(prisma.whatsappLidMap, 'findUnique').mockResolvedValueOnce({ phone: '628555666777' } as any);
    vi.spyOn(prisma.label, 'findFirst').mockResolvedValueOnce({ id: 'lbl_hold', name: 'Hold' } as any);
    const spy = vi.spyOn(customerService, 'applyCustomerLabelAssociation').mockResolvedValue(undefined as any);

    await handleLabelChatEvent({
      event: 'label.chat.added',
      session: 'default',
      payload: { chatId: '12345678901234@lid', labelId: '7' },
    } as any, DEFAULT_TENANT_ID);

    expect(spy).toHaveBeenCalledWith({
      tenantId: DEFAULT_TENANT_ID,
      phone: '628555666777',
      labelId: 'lbl_hold',
      labelName: 'Hold',
      added: true,
    });
  });

  it('8) label.chat.added untuk @lid tak terpetakan tidak membuat customer/phone 65154... (anti entitas palsu)', async () => {
    vi.spyOn(prisma.whatsappLidMap, 'findUnique').mockRejectedValueOnce(new Error('Database offline'));
    mockGetLidLookupForLid.mockResolvedValueOnce({ ok: false, error: 'not found' });
    const spySet = vi.spyOn(customerService, 'setLabelFlags').mockResolvedValue(undefined as any);
    const spyApply = vi.spyOn(customerService, 'applyCustomerLabelAssociation').mockResolvedValue(undefined as any);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await handleLabelChatEvent({
      event: 'label.chat.added',
      session: 'default',
      payload: { chatId: '65154721022180@lid', labelId: '7', label: { id: '7', name: 'Hold' } },
    } as any, DEFAULT_TENANT_ID);

    expect(spySet).not.toHaveBeenCalled();
    expect(spyApply).not.toHaveBeenCalled();
    // pastikan tidak pernah dipanggil dengan digit LID
    for (const call of spyApply.mock.calls) {
      expect(String((call[0] as any)?.phone || '')).not.toContain('65154721022180');
    }
    expect(warn.mock.calls.some((c) => String(c[0]).includes('DIBUANG'))).toBe(true);
  });
});

describe('labelIdentityService.resolveLidForPhone (Phase 3)', () => {
  beforeEach(() => {
    clearLabelCache();
    vi.clearAllMocks();
    mockGetLidLookupForLid.mockReset();
    mockGetLidLookupForPhone.mockReset();
  });

  it('DB hit -> return lid dari DB tanpa WAHA', async () => {
    vi.spyOn(prisma.whatsappLidMap, 'findFirst').mockResolvedValueOnce({ lid: '65154721022180@lid' } as any);
    const res = await labelIdentityService.resolveLidForPhone(DEFAULT_TENANT_ID, '628111222333');
    expect(res).toEqual({ lid: '65154721022180@lid', source: 'db' });
    expect(mockGetLidLookupForPhone).not.toHaveBeenCalled();
  });

  it('DB miss + WAHA hit -> persist mapping dan return lid', async () => {
    vi.spyOn(prisma.whatsappLidMap, 'findFirst').mockResolvedValueOnce(null as any);
    vi.spyOn(prisma.whatsappLidMap, 'upsert').mockResolvedValueOnce({} as any);
    mockGetLidLookupForPhone.mockResolvedValueOnce({ ok: true, lid: '65154721022180@lid', pn: '628111222333@c.us' });

    const res = await labelIdentityService.resolveLidForPhone(DEFAULT_TENANT_ID, '628111222333');

    expect(mockGetLidLookupForPhone).toHaveBeenCalledWith('628111222333');
    expect(prisma.whatsappLidMap.upsert).toHaveBeenCalled();
    expect(res).toEqual({ lid: '65154721022180@lid', source: 'waha_lids' });
  });

  it('WAHA gagal -> null (fail-closed)', async () => {
    vi.spyOn(prisma.whatsappLidMap, 'findFirst').mockRejectedValueOnce(new Error('Database offline'));
    mockGetLidLookupForPhone.mockResolvedValueOnce({ ok: false, error: 'not found' });

    const res = await labelIdentityService.resolveLidForPhone(DEFAULT_TENANT_ID, '628111222333');

    expect(res).toBeNull();
  });

  it('phone invalid -> null tanpa lookup', async () => {
    const spy = vi.spyOn(prisma.whatsappLidMap, 'findFirst').mockResolvedValue(null as any);
    const res = await labelIdentityService.resolveLidForPhone(DEFAULT_TENANT_ID, '123');
    expect(res).toBeNull();
    expect(spy).not.toHaveBeenCalled();
    expect(mockGetLidLookupForPhone).not.toHaveBeenCalled();
  });
});
