import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { prisma } from '../../src/db/client';
import { pinSyncService, PinSyncService } from '../../src/services/pin-sync.service';
import { conversationService } from '../../src/services/conversation.service';
import { getWahaClientForTenant } from '../../src/integrations/whatsapp/factory';
import {
  setLiveChatHub,
  liveChatHubService,
} from '../../src/services/live-chat-hub.service';

// Refresh status pin dari WAHA (Fase 3 plan 2026-12-15-pin-reverse-sync).
// Mock: prisma (setup offline ditimpa per test), factory per-tenant,
// conversationService.applyExternalPinState, dan hub SSE. Tidak ada DB/network
// nyata; assertion membuktikan pemanggilan targeted & tidak adanya scan list.
vi.mock('../../src/integrations/whatsapp/factory', async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    getWahaClientForTenant: vi.fn(),
  };
});

describe('pinSyncService.refreshConversationPin', () => {
  const TENANT = 'tenant-pin-refresh';
  const CONV = 'conv-pin-refresh-1';
  const PHONE = '6288235780925';
  const LID = '65154721022180@lid';
  const TS = 1734300000000;
  const OLD_CHANGED = new Date(Date.now() - 3600_000);
  const OLD_PINNED = new Date(TS - 86400_000);

  const origTenantFind = (prisma.tenant as any).findUnique;
  const origConvFindFirst = (prisma.conversation as any).findFirst;
  const origConvFindMany = (prisma.conversation as any).findMany;
  const origConvUpdateMany = (prisma.conversation as any).updateMany;
  const origGrace = process.env.PIN_SYNC_GRACE_SECONDS;
  const origLidTtl = process.env.PIN_LID_CACHE_SECONDS;

  let tenantFind: any;
  let convFindFirst: any;
  let convFindMany: any;
  let convUpdateMany: any;
  let fakeClient: any;
  let fakeHub: any;
  let applySpy: any;
  let logSpy: any;
  let warnSpy: any;

  const baseConv = (overrides: Record<string, any> = {}) => ({
    id: CONV,
    is_pinned: false,
    pinned_at: null,
    pin_state_changed_at: OLD_CHANGED,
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
  const lidPinnedRows = () =>
    rowsOk([
      { id: `${PHONE}@s.whatsapp.net`, pinnedKnown: true, pinned: null },
      { id: `${PHONE}@c.us`, pinnedKnown: true, pinned: null },
      { id: LID, pinnedKnown: true, pinned: TS },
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
    (prisma.tenant as any).findUnique = tenantFind;
    (prisma.conversation as any).findFirst = convFindFirst;
    (prisma.conversation as any).findMany = convFindMany;
    (prisma.conversation as any).updateMany = convUpdateMany;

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

    applySpy = vi.spyOn(conversationService, 'applyExternalPinState').mockImplementation(
      async (id: string, tenantId: string, target: any) =>
        ({
          outcome: 'updated',
          conversation: {
            id,
            tenant_id: tenantId,
            customer_id: 'cust-refresh-1',
            current_state: 'INITIAL',
            is_pinned: target.isPinned,
            pinned_at: target.pinnedAt,
            pin_state_changed_at: new Date(),
          },
        }) as any
    );

    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    delete process.env.PIN_SYNC_GRACE_SECONDS;
    delete process.env.PIN_LID_CACHE_SECONDS;
    pinSyncService.__clearCachesForTest();
  });

  afterEach(() => {
    (prisma.tenant as any).findUnique = origTenantFind;
    (prisma.conversation as any).findFirst = origConvFindFirst;
    (prisma.conversation as any).findMany = origConvFindMany;
    (prisma.conversation as any).updateMany = origConvUpdateMany;
    setLiveChatHub(liveChatHubService);
    if (origGrace === undefined) delete process.env.PIN_SYNC_GRACE_SECONDS;
    else process.env.PIN_SYNC_GRACE_SECONDS = origGrace;
    if (origLidTtl === undefined) delete process.env.PIN_LID_CACHE_SECONDS;
    else process.env.PIN_LID_CACHE_SECONDS = origLidTtl;
    vi.restoreAllMocks();
  });

  it('singleton pinSyncService adalah instance PinSyncService', () => {
    expect(pinSyncService).toBeInstanceOf(PinSyncService);
  });

  it('LID ter-pin menang atas PN null → updated, pinnedAt dari timestamp, SSE terkirim payload benar, tanpa scan list', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv());
    fakeClient.getChatPinsByIds.mockResolvedValue(lidPinnedRows());

    const result = await pinSyncService.refreshConversationPin(TENANT, CONV);

    expect(result).toEqual({
      status: 'updated',
      conversationId: CONV,
      isPinned: true,
      pinnedAt: new Date(TS).toISOString(),
      known: true,
      source: 'lid',
    });
    // Anti-boros: targeted read 1 percakapan, tidak pernah scan daftar.
    expect(fakeClient.getChatPinsByIds).toHaveBeenCalledTimes(1);
    const ids = fakeClient.getChatPinsByIds.mock.calls[0][0] as string[];
    expect(ids).toContain(LID);
    expect(ids).toContain(`${PHONE}@s.whatsapp.net`);
    expect(ids).toContain(`${PHONE}@c.us`);
    expect(ids.length).toBeLessThanOrEqual(4);
    expect(fakeClient.getChats).not.toHaveBeenCalled();
    expect(fakeClient.getChatsPinPage).not.toHaveBeenCalled();
    expect(convFindMany).not.toHaveBeenCalled();
    // CAS dipanggil dengan target WA + expected lokal lama.
    expect(applySpy).toHaveBeenCalledTimes(1);
    const [applyId, applyTenant, applyTarget, applyExpected] = applySpy.mock.calls[0];
    expect(applyId).toBe(CONV);
    expect(applyTenant).toBe(TENANT);
    expect(applyTarget.isPinned).toBe(true);
    expect(applyTarget.pinnedAt.getTime()).toBe(TS);
    expect(applyExpected.isPinned).toBe(false);
    expect(applyExpected.pinnedAt).toBeNull();
    expect(applyExpected.pinStateChangedAt.getTime()).toBe(OLD_CHANGED.getTime());
    // SSE publish sekali dengan payload builder nyata.
    expect(fakeHub.publish).toHaveBeenCalledTimes(1);
    const evt = fakeHub.publish.mock.calls[0][0];
    expect(evt.type).toBe('conversation.updated');
    expect(evt.tenantId).toBe(TENANT);
    expect(evt.payload.conversationId).toBe(CONV);
    expect(evt.payload.isPinned).toBe(true);
    expect(new Date(evt.payload.pinnedAt).getTime()).toBe(TS);
    expect(allConsoleOutput()).toContain('[PIN REFRESH]');
    expect(allConsoleOutput()).toContain('status=updated');
  });

  it('LID null (unpin) menang atas PN timestamp lama → updated unpin, pinnedAt null', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(
      baseConv({ is_pinned: true, pinned_at: OLD_PINNED })
    );
    fakeClient.getChatPinsByIds.mockResolvedValue(
      rowsOk([
        { id: LID, pinnedKnown: true, pinned: null },
        { id: `${PHONE}@s.whatsapp.net`, pinnedKnown: true, pinned: TS },
        { id: `${PHONE}@c.us`, pinnedKnown: true, pinned: TS },
      ])
    );

    const result = await pinSyncService.refreshConversationPin(TENANT, CONV);

    expect(result.status).toBe('updated');
    expect(result.isPinned).toBe(false);
    expect(result.pinnedAt).toBeNull();
    expect(result.source).toBe('lid');
    const target = applySpy.mock.calls[0][2];
    expect(target).toEqual({ isPinned: false, pinnedAt: null });
    const evt = fakeHub.publish.mock.calls[0][0];
    expect(evt.payload.isPinned).toBe(false);
    expect(evt.payload.pinnedAt).toBeNull();
  });

  it('ADVERSARIAL: semua baris pinnedKnown=false → unknown, tanpa tulis DB/SSE', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv());
    fakeClient.getChatPinsByIds.mockResolvedValue(
      rowsOk([
        { id: LID, pinnedKnown: false, pinned: null },
        { id: `${PHONE}@s.whatsapp.net`, pinnedKnown: false, pinned: null },
        { id: `${PHONE}@c.us`, pinnedKnown: false, pinned: null },
      ])
    );

    const result = await pinSyncService.refreshConversationPin(TENANT, CONV);

    expect(result).toEqual({ status: 'unknown', conversationId: CONV, known: false });
    expect(applySpy).not.toHaveBeenCalled();
    expect(fakeHub.publish).not.toHaveBeenCalled();
    expect(convUpdateMany).not.toHaveBeenCalled();
  });

  it('ADVERSARIAL: baris WAHA tidak kembali sama sekali → unknown', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv());
    fakeClient.getChatPinsByIds.mockResolvedValue(rowsOk([]));

    const result = await pinSyncService.refreshConversationPin(TENANT, CONV);

    expect(result.status).toBe('unknown');
    expect(applySpy).not.toHaveBeenCalled();
    expect(fakeHub.publish).not.toHaveBeenCalled();
  });

  it('flag OFF → disabled, factory/WAHA tidak dipanggil sama sekali', async () => {
    setupTenant({ flag: false });
    convFindFirst.mockResolvedValue(baseConv());

    const result = await pinSyncService.refreshConversationPin(TENANT, CONV);

    expect(result).toEqual({ status: 'disabled', conversationId: CONV });
    expect(getWahaClientForTenant).not.toHaveBeenCalled();
    expect(fakeClient.getChatPinsByIds).not.toHaveBeenCalled();
    expect(fakeClient.getLidLookupForPhone).not.toHaveBeenCalled();
    expect(applySpy).not.toHaveBeenCalled();
    expect(fakeHub.publish).not.toHaveBeenCalled();
  });

  it('provider WABA (flag ON) → disabled, factory/WAHA tidak dipanggil', async () => {
    setupTenant({ flag: true, provider: 'WABA' });
    convFindFirst.mockResolvedValue(baseConv());

    const result = await pinSyncService.refreshConversationPin(TENANT, CONV);

    expect(result.status).toBe('disabled');
    expect(getWahaClientForTenant).not.toHaveBeenCalled();
    expect(fakeClient.getChatPinsByIds).not.toHaveBeenCalled();
  });

  it('tenant tidak ditemukan → disabled (fail-safe, tanpa WAHA)', async () => {
    tenantFind.mockResolvedValue(null);
    convFindFirst.mockResolvedValue(baseConv());

    const result = await pinSyncService.refreshConversationPin(TENANT, CONV);

    expect(result.status).toBe('disabled');
    expect(getWahaClientForTenant).not.toHaveBeenCalled();
  });

  it('isolasi tenant: percakapan tenant lain → not_found; client diambil per tenant pemanggil', async () => {
    setupTenant();
    const row = baseConv();
    convFindFirst.mockImplementation(async (args: any) => {
      const where = args?.where || {};
      return where.id === CONV && where.tenant_id === TENANT ? row : null;
    });
    fakeClient.getChatPinsByIds.mockResolvedValue(lidPinnedRows());

    const other = await pinSyncService.refreshConversationPin('tenant-lain', CONV);
    expect(other).toEqual({ status: 'not_found', conversationId: CONV });
    expect(fakeClient.getChatPinsByIds).not.toHaveBeenCalled();

    (getWahaClientForTenant as any).mockClear();
    const own = await pinSyncService.refreshConversationPin(TENANT, CONV);
    expect(own.status).toBe('updated');
    expect(getWahaClientForTenant).toHaveBeenCalledWith(TENANT);
    expect(getWahaClientForTenant).not.toHaveBeenCalledWith('tenant-lain');
  });

  it('WAHA error (ok:false) → unavailable, DB tidak berubah, tidak throw', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv());
    fakeClient.getChatPinsByIds.mockResolvedValue({ ok: false, rows: [], error: 'WAHA down' });

    await expect(pinSyncService.refreshConversationPin(TENANT, CONV)).resolves.toMatchObject({
      status: 'unavailable',
      conversationId: CONV,
    });
    expect(applySpy).not.toHaveBeenCalled();
    expect(fakeHub.publish).not.toHaveBeenCalled();
    expect(convUpdateMany).not.toHaveBeenCalled();
  });

  it('LID lookup gagal (ok:false) → unavailable, getChatPinsByIds tidak dipanggil', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv());
    fakeClient.getLidLookupForPhone.mockResolvedValue({ ok: false, error: 'lookup gagal' });

    const result = await pinSyncService.refreshConversationPin(TENANT, CONV);

    expect(result.status).toBe('unavailable');
    expect(fakeClient.getChatPinsByIds).not.toHaveBeenCalled();
    expect(applySpy).not.toHaveBeenCalled();
    expect(fakeHub.publish).not.toHaveBeenCalled();
  });

  it('ADVERSARIAL: client melempar exception berisi teks sensitif → unavailable tanpa bocor ke log/return', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv());
    fakeClient.getChatPinsByIds.mockRejectedValue(
      new Error(`timeout SECRET-TC-TOKEN ${PHONE} ${LID}`)
    );

    await expect(pinSyncService.refreshConversationPin(TENANT, CONV)).resolves.toMatchObject({
      status: 'unavailable',
    });
    const out = allConsoleOutput();
    expect(out).not.toContain('SECRET-TC-TOKEN');
    expect(out).not.toContain(PHONE);
    expect(out).not.toContain('65154721022180');
    expect(applySpy).not.toHaveBeenCalled();
  });

  it('DB percakapan error → unavailable, factory tidak dipanggil', async () => {
    setupTenant();
    convFindFirst.mockRejectedValue(new Error('Database offline'));

    const result = await pinSyncService.refreshConversationPin(TENANT, CONV);

    expect(result.status).toBe('unavailable');
    expect(getWahaClientForTenant).not.toHaveBeenCalled();
    expect(applySpy).not.toHaveBeenCalled();
  });

  it('grace: pin_state_changed_at baru → skipped_recent, CAS tidak dipanggil', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv({ pin_state_changed_at: new Date() }));
    fakeClient.getChatPinsByIds.mockResolvedValue(lidPinnedRows());

    const result = await pinSyncService.refreshConversationPin(TENANT, CONV);

    expect(result).toEqual({ status: 'skipped_recent', conversationId: CONV });
    expect(applySpy).not.toHaveBeenCalled();
    expect(fakeHub.publish).not.toHaveBeenCalled();
  });

  it('grace dari env: PIN_SYNC_GRACE_SECONDS=120 menahan perubahan 60 detik lalu', async () => {
    process.env.PIN_SYNC_GRACE_SECONDS = '120';
    setupTenant();
    convFindFirst.mockResolvedValue(
      baseConv({ pin_state_changed_at: new Date(Date.now() - 60_000) })
    );
    fakeClient.getChatPinsByIds.mockResolvedValue(lidPinnedRows());

    const result = await pinSyncService.refreshConversationPin(TENANT, CONV);

    expect(result.status).toBe('skipped_recent');
    expect(applySpy).not.toHaveBeenCalled();
  });

  it('ADVERSARIAL: applyExternalPinState conflict → conflict tanpa SSE', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv());
    fakeClient.getChatPinsByIds.mockResolvedValue(lidPinnedRows());
    applySpy.mockResolvedValue({ outcome: 'conflict' });

    const result = await pinSyncService.refreshConversationPin(TENANT, CONV);

    expect(result).toEqual({ status: 'conflict', conversationId: CONV });
    expect(fakeHub.publish).not.toHaveBeenCalled();
  });

  it('applyExternalPinState error → error tanpa SSE', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv());
    fakeClient.getChatPinsByIds.mockResolvedValue(lidPinnedRows());
    applySpy.mockResolvedValue({ outcome: 'error' });

    const result = await pinSyncService.refreshConversationPin(TENANT, CONV);

    expect(result.status).toBe('error');
    expect(fakeHub.publish).not.toHaveBeenCalled();
  });

  it('idempotensi: state lokal sama dengan WA → unchanged, CAS tidak dipanggil', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(
      baseConv({ is_pinned: true, pinned_at: new Date(TS) })
    );
    fakeClient.getChatPinsByIds.mockResolvedValue(lidPinnedRows());

    const result = await pinSyncService.refreshConversationPin(TENANT, CONV);

    expect(result).toEqual({
      status: 'unchanged',
      conversationId: CONV,
      isPinned: true,
      pinnedAt: new Date(TS).toISOString(),
      known: true,
      source: 'lid',
    });
    expect(applySpy).not.toHaveBeenCalled();
    expect(fakeHub.publish).not.toHaveBeenCalled();
  });

  it('idempotensi unpin: lokal lepas + WA LID null → unchanged', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv());
    fakeClient.getChatPinsByIds.mockResolvedValue(
      rowsOk([
        { id: LID, pinnedKnown: true, pinned: null },
        { id: `${PHONE}@s.whatsapp.net`, pinnedKnown: true, pinned: TS },
      ])
    );

    const result = await pinSyncService.refreshConversationPin(TENANT, CONV);

    expect(result.status).toBe('unchanged');
    expect(result.isPinned).toBe(false);
    expect(result.pinnedAt).toBeNull();
    expect(applySpy).not.toHaveBeenCalled();
  });

  it('single-flight: dua refresh bersamaan untuk id sama → getChatPinsByIds & lookup LID hanya sekali', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv({ is_pinned: true, pinned_at: new Date(TS) }));
    let resolveRows: ((v: any) => void) | undefined;
    fakeClient.getChatPinsByIds.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRows = resolve;
        })
    );

    const p1 = pinSyncService.refreshConversationPin(TENANT, CONV);
    const p2 = pinSyncService.refreshConversationPin(TENANT, CONV);
    await vi.waitFor(() => expect(fakeClient.getChatPinsByIds).toHaveBeenCalled());
    resolveRows!(lidPinnedRows());
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1.status).toBe('unchanged');
    expect(r2.status).toBe('unchanged');
    expect(fakeClient.getChatPinsByIds).toHaveBeenCalledTimes(1);
    expect(fakeClient.getLidLookupForPhone).toHaveBeenCalledTimes(1);
  });

  it('cache LID: panggilan kedua dalam TTL tidak memanggil getLidLookupForPhone lagi', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv({ is_pinned: true, pinned_at: new Date(TS) }));
    fakeClient.getChatPinsByIds.mockResolvedValue(lidPinnedRows());

    const first = await pinSyncService.refreshConversationPin(TENANT, CONV);
    const second = await pinSyncService.refreshConversationPin(TENANT, CONV);

    expect(first.status).toBe('unchanged');
    expect(second.status).toBe('unchanged');
    expect(fakeClient.getLidLookupForPhone).toHaveBeenCalledTimes(1);
    expect(fakeClient.getChatPinsByIds).toHaveBeenCalledTimes(2);
  });

  it('ADVERSARIAL: field sensitif pada baris (tcToken/contactPrimaryIdentityKey) tidak bocor ke return/hub/log', async () => {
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
        {
          id: `${PHONE}@s.whatsapp.net`,
          pinnedKnown: true,
          pinned: null,
          tcToken: 'SECRET-TC-TOKEN',
        },
      ])
    );

    const result = await pinSyncService.refreshConversationPin(TENANT, CONV);

    expect(result.status).toBe('updated');
    const combined = JSON.stringify({ result, hub: fakeHub.publish.mock.calls }) + allConsoleOutput();
    expect(combined).not.toContain('SECRET-TC-TOKEN');
    expect(combined).not.toContain('SECRET-IDENTITY-KEY');
    expect(combined).not.toContain('tcToken');
    expect(combined).not.toContain('contactPrimaryIdentityKey');
    expect(combined).not.toContain(PHONE);
    expect(combined).not.toContain('65154721022180');
  });

  it('phone @lid: lookupForLid memberi PN fallback, lookupForPhone tidak dipanggil, LID otoritatif', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv({ customer: { phone: LID } }));
    fakeClient.getChatPinsByIds.mockResolvedValue(
      rowsOk([
        { id: LID, pinnedKnown: true, pinned: TS },
        { id: `${PHONE}@s.whatsapp.net`, pinnedKnown: true, pinned: null },
      ])
    );

    const result = await pinSyncService.refreshConversationPin(TENANT, CONV);

    expect(result.status).toBe('updated');
    expect(result.source).toBe('lid');
    expect(fakeClient.getLidLookupForLid).toHaveBeenCalledWith(LID);
    expect(fakeClient.getLidLookupForPhone).not.toHaveBeenCalled();
    const ids = fakeClient.getChatPinsByIds.mock.calls[0][0] as string[];
    expect(ids).toContain(LID);
    expect(ids).toContain(`${PHONE}@s.whatsapp.net`);
    expect(ids).toContain(`${PHONE}@c.us`);
  });

  it('phone @lid + lookupForLid gagal → lanjut LID saja (ids hanya LID)', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv({ customer: { phone: LID } }));
    fakeClient.getLidLookupForLid.mockResolvedValue({ ok: false, error: 'tidak ada pn' });
    fakeClient.getChatPinsByIds.mockResolvedValue(
      rowsOk([{ id: LID, pinnedKnown: true, pinned: TS }])
    );

    const result = await pinSyncService.refreshConversationPin(TENANT, CONV);

    expect(result.status).toBe('updated');
    expect(fakeClient.getChatPinsByIds.mock.calls[0][0]).toEqual([LID]);
  });

  it('phone kosong → unknown, factory tidak dipanggil', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv({ customer: { phone: '' } }));

    const result = await pinSyncService.refreshConversationPin(TENANT, CONV);

    expect(result.status).toBe('unknown');
    expect(result.known).toBe(false);
    expect(getWahaClientForTenant).not.toHaveBeenCalled();
    expect(applySpy).not.toHaveBeenCalled();
  });

  it('phone null → unknown, factory tidak dipanggil', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv({ customer: { phone: null } }));

    const result = await pinSyncService.refreshConversationPin(TENANT, CONV);

    expect(result.status).toBe('unknown');
    expect(getWahaClientForTenant).not.toHaveBeenCalled();
  });

  it('phone @c.us → lookup memakai digits polos dan ids memuat kedua format PN + LID', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv({ customer: { phone: `${PHONE}@c.us` } }));
    fakeClient.getChatPinsByIds.mockResolvedValue(
      rowsOk([
        { id: `${PHONE}@s.whatsapp.net`, pinnedKnown: true, pinned: TS },
        { id: `${PHONE}@c.us`, pinnedKnown: true, pinned: TS },
      ])
    );

    const result = await pinSyncService.refreshConversationPin(TENANT, CONV);

    expect(result.status).toBe('updated');
    expect(result.source).toBe('pn');
    expect(fakeClient.getLidLookupForPhone).toHaveBeenCalledWith(PHONE);
    const ids = fakeClient.getChatPinsByIds.mock.calls[0][0] as string[];
    expect(ids).toContain(`${PHONE}@s.whatsapp.net`);
    expect(ids).toContain(`${PHONE}@c.us`);
    expect(ids).toContain(LID);
  });

  it('hub publish melempar → refresh tetap updated (SSE best-effort)', async () => {
    setupTenant();
    convFindFirst.mockResolvedValue(baseConv());
    fakeClient.getChatPinsByIds.mockResolvedValue(lidPinnedRows());
    fakeHub.publish.mockRejectedValue(new Error('hub down'));

    await expect(pinSyncService.refreshConversationPin(TENANT, CONV)).resolves.toMatchObject({
      status: 'updated',
    });
    expect(applySpy).toHaveBeenCalledTimes(1);
  });
});
