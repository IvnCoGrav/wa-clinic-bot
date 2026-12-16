import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { prisma } from '../../src/db/client';
import { pinSyncService } from '../../src/services/pin-sync.service';
import { conversationService } from '../../src/services/conversation.service';
import { getWahaClientForTenant } from '../../src/integrations/whatsapp/factory';
import {
  setLiveChatHub,
  liveChatHubService,
} from '../../src/services/live-chat-hub.service';

// Pre-check pin (Fase 3 plan 2026-12-15-pin-reverse-sync): read-only sebelum
// PATCH /pin. Tanpa grace, tanpa tulis DB, tanpa SSE. Mock penuh (prisma
// offline setup ditimpa, factory, hub) — tanpa DB/network nyata.
vi.mock('../../src/integrations/whatsapp/factory', async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    getWahaClientForTenant: vi.fn(),
  };
});

describe('pinSyncService.precheckPinAction', () => {
  const TENANT = 'tenant-pin-precheck';
  const CONV = 'conv-pin-precheck-1';
  const PHONE = '6288235780925';
  const LID = '65154721022180@lid';
  const TS = 1734300000000;

  const origTenantFind = (prisma.tenant as any).findUnique;
  const origConvFindFirst = (prisma.conversation as any).findFirst;
  const origConvFindMany = (prisma.conversation as any).findMany;
  const origConvUpdateMany = (prisma.conversation as any).updateMany;
  const origConvUpdate = (prisma.conversation as any).update;

  let tenantFind: any;
  let convFindFirst: any;
  let convFindMany: any;
  let convUpdateMany: any;
  let convUpdate: any;
  let fakeClient: any;
  let fakeHub: any;
  let applySpy: any;
  let logSpy: any;
  let warnSpy: any;

  const baseConv = (overrides: Record<string, any> = {}) => ({
    id: CONV,
    is_pinned: false,
    pinned_at: null,
    pin_state_changed_at: new Date(Date.now() - 3600_000),
    customer: { phone: PHONE },
    ...overrides,
  });

  const setupTenant = (opts: { flag?: boolean; provider?: string } = {}) => {
    tenantFind.mockResolvedValue({
      sync_pin_to_whatsapp: opts.flag ?? true,
      whatsapp_provider: opts.provider ?? 'WAHA',
    });
  };

  const rowsOk = (rows: any[]) => ({ ok: true, rows });
  const waPinnedRows = () =>
    rowsOk([
      { id: LID, pinnedKnown: true, pinned: TS },
      { id: `${PHONE}@s.whatsapp.net`, pinnedKnown: true, pinned: null },
      { id: `${PHONE}@c.us`, pinnedKnown: true, pinned: null },
    ]);
  const waUnpinnedRows = () =>
    rowsOk([
      { id: LID, pinnedKnown: true, pinned: null },
      { id: `${PHONE}@s.whatsapp.net`, pinnedKnown: true, pinned: TS },
    ]);

  const allConsoleOutput = () =>
    [...(logSpy?.mock.calls || []), ...(warnSpy?.mock.calls || [])]
      .map((c: any[]) => c.map(String).join(' '))
      .join('\n');

  beforeEach(() => {
    tenantFind = vi.fn();
    convFindFirst = vi.fn();
    convFindMany = vi.fn().mockResolvedValue([]);
    convUpdateMany = vi.fn().mockResolvedValue({ count: 0 });
    convUpdate = vi.fn().mockResolvedValue({});
    (prisma.tenant as any).findUnique = tenantFind;
    (prisma.conversation as any).findFirst = convFindFirst;
    (prisma.conversation as any).findMany = convFindMany;
    (prisma.conversation as any).updateMany = convUpdateMany;
    (prisma.conversation as any).update = convUpdate;

    fakeClient = {
      getChatPinsByIds: vi.fn(),
      getLidLookupForPhone: vi.fn().mockResolvedValue({ ok: true, lid: LID, pn: `${PHONE}@c.us` }),
      getLidLookupForLid: vi.fn().mockResolvedValue({ ok: true, lid: LID, pn: `${PHONE}@c.us` }),
      getChats: vi.fn().mockResolvedValue([]),
      getChatsPinPage: vi.fn().mockResolvedValue([]),
    };
    (getWahaClientForTenant as any).mockReset();
    (getWahaClientForTenant as any).mockImplementation(async () => fakeClient);

    fakeHub = { publish: vi.fn().mockResolvedValue(undefined) };
    setLiveChatHub(fakeHub as any);

    applySpy = vi.spyOn(conversationService, 'applyExternalPinState');

    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    delete process.env.PIN_SYNC_GRACE_SECONDS;
    pinSyncService.__clearCachesForTest();
  });

  afterEach(() => {
    (prisma.tenant as any).findUnique = origTenantFind;
    (prisma.conversation as any).findFirst = origConvFindFirst;
    (prisma.conversation as any).findMany = origConvFindMany;
    (prisma.conversation as any).updateMany = origConvUpdateMany;
    (prisma.conversation as any).update = origConvUpdate;
    setLiveChatHub(liveChatHubService);
    vi.restoreAllMocks();
  });

  const expectNoWriteNoSseNoScan = () => {
    expect(applySpy).not.toHaveBeenCalled();
    expect(fakeHub.publish).not.toHaveBeenCalled();
    expect(convUpdateMany).not.toHaveBeenCalled();
    expect(convUpdate).not.toHaveBeenCalled();
    expect(fakeClient.getChats).not.toHaveBeenCalled();
    expect(fakeClient.getChatsPinPage).not.toHaveBeenCalled();
    expect(convFindMany).not.toHaveBeenCalled();
  };

  it('WA sudah pinned + target true → already (source lid), tanpa tulis/SSE/scan', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv());
    fakeClient.getChatPinsByIds.mockResolvedValue(waPinnedRows());

    const result = await pinSyncService.precheckPinAction(TENANT, CONV, true);

    expect(result).toEqual({ status: 'already', waIsPinned: true, source: 'lid' });
    expect(fakeClient.getChatPinsByIds).toHaveBeenCalledTimes(1);
    expectNoWriteNoSseNoScan();
    expect(allConsoleOutput()).toContain('[PIN PRECHECK]');
    expect(allConsoleOutput()).toContain('status=already');
  });

  it('WA sudah unpinned + target false → already waIsPinned=false', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv({ is_pinned: true, pinned_at: new Date(TS) }));
    fakeClient.getChatPinsByIds.mockResolvedValue(waUnpinnedRows());

    const result = await pinSyncService.precheckPinAction(TENANT, CONV, false);

    expect(result).toEqual({ status: 'already', waIsPinned: false, source: 'lid' });
    expectNoWriteNoSseNoScan();
  });

  it('WA pinned tetapi target false → differs', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv());
    fakeClient.getChatPinsByIds.mockResolvedValue(waPinnedRows());

    const result = await pinSyncService.precheckPinAction(TENANT, CONV, false);

    expect(result).toEqual({ status: 'differs', waIsPinned: true, source: 'lid' });
    expectNoWriteNoSseNoScan();
  });

  it('WA unpinned tetapi target true → differs', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv());
    fakeClient.getChatPinsByIds.mockResolvedValue(waUnpinnedRows());

    const result = await pinSyncService.precheckPinAction(TENANT, CONV, true);

    expect(result).toEqual({ status: 'differs', waIsPinned: false, source: 'lid' });
    expectNoWriteNoSseNoScan();
  });

  it('ADVERSARIAL tanpa grace: pin_state_changed_at baru tetap already/differs (bukan skipped)', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv({ pin_state_changed_at: new Date() }));
    fakeClient.getChatPinsByIds.mockResolvedValue(waPinnedRows());

    await expect(pinSyncService.precheckPinAction(TENANT, CONV, true)).resolves.toMatchObject({
      status: 'already',
    });
    await expect(pinSyncService.precheckPinAction(TENANT, CONV, false)).resolves.toMatchObject({
      status: 'differs',
    });
    expectNoWriteNoSseNoScan();
  });

  it('flag OFF → disabled tanpa WAHA', async () => {
    setupTenant({ flag: false });
    convFindFirst.mockResolvedValue(baseConv());

    const result = await pinSyncService.precheckPinAction(TENANT, CONV, true);

    expect(result).toEqual({ status: 'disabled' });
    expect(getWahaClientForTenant).not.toHaveBeenCalled();
    expect(fakeClient.getChatPinsByIds).not.toHaveBeenCalled();
    expectNoWriteNoSseNoScan();
  });

  it('provider WABA → disabled tanpa factory', async () => {
    setupTenant({ flag: true, provider: 'WABA' });
    convFindFirst.mockResolvedValue(baseConv());

    const result = await pinSyncService.precheckPinAction(TENANT, CONV, true);

    expect(result).toEqual({ status: 'disabled' });
    expect(getWahaClientForTenant).not.toHaveBeenCalled();
    expectNoWriteNoSseNoScan();
  });

  it('percakapan tenant lain / tidak ada → not_found', async () => {
    setupTenant();
    convFindFirst.mockImplementation(async (args: any) => {
      const where = args?.where || {};
      return where.id === CONV && where.tenant_id === TENANT ? baseConv() : null;
    });
    fakeClient.getChatPinsByIds.mockResolvedValue(waPinnedRows());

    const result = await pinSyncService.precheckPinAction('tenant-lain', CONV, true);

    expect(result).toEqual({ status: 'not_found' });
    expect(fakeClient.getChatPinsByIds).not.toHaveBeenCalled();
    expectNoWriteNoSseNoScan();
  });

  it('WAHA ok:false → unavailable, tanpa tulis/SSE, tidak throw', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv());
    fakeClient.getChatPinsByIds.mockResolvedValue({ ok: false, rows: [], error: 'WAHA down' });

    await expect(pinSyncService.precheckPinAction(TENANT, CONV, true)).resolves.toEqual({
      status: 'unavailable',
    });
    expectNoWriteNoSseNoScan();
  });

  it('LID lookup gagal → unavailable, getChatPinsByIds tidak dipanggil', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv());
    fakeClient.getLidLookupForPhone.mockResolvedValue({ ok: false, error: 'gagal' });

    const result = await pinSyncService.precheckPinAction(TENANT, CONV, true);

    expect(result).toEqual({ status: 'unavailable' });
    expect(fakeClient.getChatPinsByIds).not.toHaveBeenCalled();
    expectNoWriteNoSseNoScan();
  });

  it('semua baris pinnedKnown=false → unknown', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv());
    fakeClient.getChatPinsByIds.mockResolvedValue(
      rowsOk([
        { id: LID, pinnedKnown: false, pinned: null },
        { id: `${PHONE}@s.whatsapp.net`, pinnedKnown: false, pinned: null },
      ])
    );

    const result = await pinSyncService.precheckPinAction(TENANT, CONV, true);

    expect(result).toEqual({ status: 'unknown' });
    expectNoWriteNoSseNoScan();
  });

  it('phone kosong → unknown tanpa factory', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv({ customer: { phone: '' } }));

    const result = await pinSyncService.precheckPinAction(TENANT, CONV, true);

    expect(result).toEqual({ status: 'unknown' });
    expect(getWahaClientForTenant).not.toHaveBeenCalled();
    expectNoWriteNoSseNoScan();
  });

  it('DB error → unavailable tanpa throw', async () => {
    setupTenant();
    convFindFirst.mockRejectedValue(new Error('Database offline'));

    await expect(pinSyncService.precheckPinAction(TENANT, CONV, true)).resolves.toEqual({
      status: 'unavailable',
    });
    expectNoWriteNoSseNoScan();
  });

  it('single-flight: dua precheck bersamaan → getChatPinsByIds sekali', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv());
    let resolveRows: ((v: any) => void) | undefined;
    fakeClient.getChatPinsByIds.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRows = resolve;
        })
    );

    const p1 = pinSyncService.precheckPinAction(TENANT, CONV, true);
    const p2 = pinSyncService.precheckPinAction(TENANT, CONV, true);
    await vi.waitFor(() => expect(fakeClient.getChatPinsByIds).toHaveBeenCalled());
    resolveRows!(waPinnedRows());
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1).toEqual({ status: 'already', waIsPinned: true, source: 'lid' });
    expect(r2).toEqual({ status: 'already', waIsPinned: true, source: 'lid' });
    expect(fakeClient.getChatPinsByIds).toHaveBeenCalledTimes(1);
    expect(fakeClient.getLidLookupForPhone).toHaveBeenCalledTimes(1);
    expectNoWriteNoSseNoScan();
  });

  it('refresh dan precheck bersamaan berbagi read single-flight yang sama', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv({ is_pinned: true, pinned_at: new Date(TS) }));
    fakeClient.getChatPinsByIds.mockResolvedValue(waPinnedRows());
    const applyImpl = vi
      .spyOn(conversationService, 'applyExternalPinState')
      .mockResolvedValue({ outcome: 'updated', conversation: baseConv({ is_pinned: true }) } as any);

    const [pre, ref] = await Promise.all([
      pinSyncService.precheckPinAction(TENANT, CONV, true),
      pinSyncService.refreshConversationPin(TENANT, CONV),
    ]);

    expect(pre.status).toBe('already');
    expect(ref.status).toBe('unchanged');
    expect(fakeClient.getChatPinsByIds).toHaveBeenCalledTimes(1);
    expect(applyImpl).not.toHaveBeenCalled();
  });

  it('ADVERSARIAL: payload sensitif pada baris tidak bocor ke hasil/log', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv());
    fakeClient.getChatPinsByIds.mockResolvedValue(
      rowsOk([
        {
          id: LID,
          pinnedKnown: true,
          pinned: TS,
          tcToken: 'SECRET-TC-TOKEN',
          contactPrimaryIdentityKey: 'SECRET-IDENTITY-KEY',
        },
      ])
    );

    const result = await pinSyncService.precheckPinAction(TENANT, CONV, true);

    expect(result.status).toBe('already');
    const combined = JSON.stringify(result) + allConsoleOutput();
    expect(combined).not.toContain('SECRET-TC-TOKEN');
    expect(combined).not.toContain('SECRET-IDENTITY-KEY');
    expect(combined).not.toContain('tcToken');
    expect(combined).not.toContain('contactPrimaryIdentityKey');
    expect(combined).not.toContain(PHONE);
    expect(combined).not.toContain('65154721022180');
  });

  it('phone @lid: precheck memakai baris LID, lookupForPhone tidak dipanggil', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv({ customer: { phone: LID } }));
    fakeClient.getChatPinsByIds.mockResolvedValue(rowsOk([{ id: LID, pinnedKnown: true, pinned: null }]));

    const result = await pinSyncService.precheckPinAction(TENANT, CONV, false);

    expect(result).toEqual({ status: 'already', waIsPinned: false, source: 'lid' });
    expect(fakeClient.getLidLookupForPhone).not.toHaveBeenCalled();
    expect(fakeClient.getLidLookupForLid).toHaveBeenCalledWith(LID);
    expectNoWriteNoSseNoScan();
  });
});
