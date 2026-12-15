import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { prisma } from '../../src/db/client';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';
import { followUpEngineService } from '../../src/services/follow-up-engine.service';
import { followUpService, CANCEL_REASON } from '../../src/services/follow-up.service';
import { typingService } from '../../src/services/typing.service';
import { AlertService } from '../../src/services/alert.service';
import { WhatsappProviderHealthService } from '../../src/services/whatsapp-provider-health.service';
import { whatsappProviderService } from '../../src/services/whatsapp-provider.service';
import { resetGateway } from '../../src/integrations/whatsapp/factory';
import { messageService } from '../../src/services/message.service';
import { getWibMinutes } from '../../src/services/followup-schedule-allocator';

// Phase 5: penyebaran backlog saat provider pulih + penutup half-open probe.
const TENANT = DEFAULT_TENANT_ID;
// 09:00 WIB — slot hari pertama penuh (deterministik untuk hitungan hari).
const FAKE_NOW = new Date('2026-12-21T02:00:00.000Z');

function failureResult(kind: string, code: string, message: string, httpStatus?: number) {
  return {
    success: false,
    bubblesSent: 0,
    error: message,
    failure: {
      kind,
      code,
      message,
      ...(httpStatus !== undefined ? { httpStatus } : {}),
      retryable: kind === 'PROVIDER_DOWN' || kind === 'RATE_LIMIT',
    },
  } as any;
}

function makeDueItems(count: number, overrides: any = {}) {
  const base = Date.now() - 60_000;
  return Array.from({ length: count }, (_, i) => ({
    id: `fu-${i}`,
    tenant_id: TENANT,
    customer_id: `cust-${i}`,
    type: 'NO_PURCHASE',
    stage: 1,
    scheduled_at: new Date(base + i * 1000),
    created_at: new Date(base - 1000),
    status: 'QUEUED',
    attempts: 0,
    next_retry_at: null,
    last_error_code: null,
    last_error_class: null,
    customer: {
      id: `cust-${i}`,
      phone: `62812000000${String(i).padStart(2, '0')}`,
      name: 'Bunda Uji',
      children: [],
      labels: [],
      is_sandbox_test: false,
      is_admin_labeled: false,
      conversations: [{ last_message_at: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000), is_human_handling: false }],
    },
    reservation: null,
    ...overrides,
  }));
}

function matchesWhere(item: any, where: any): boolean {
  if (!where) return true;
  if (where.tenant_id && item.tenant_id !== where.tenant_id) return false;
  if (where.id?.notIn && where.id.notIn.includes(item.id)) return false;
  if (Array.isArray(where.type?.notIn) && where.type.notIn.includes(item.type)) return false;
  if (typeof where.status === 'string' && item.status !== where.status) return false;
  if (Array.isArray(where.status?.in) && !where.status.in.includes(item.status)) return false;
  const sa = where.scheduled_at;
  if (sa) {
    const t = new Date(item.scheduled_at).getTime();
    if (sa.lt && !(t < new Date(sa.lt).getTime())) return false;
    if (sa.lte && !(t <= new Date(sa.lte).getTime())) return false;
    if (sa.gte && !(t >= new Date(sa.gte).getTime())) return false;
    if (sa.gt && !(t > new Date(sa.gt).getTime())) return false;
  }
  if (Array.isArray(where.OR)) {
    // Filter retry due: {next_retry_at:null} | {next_retry_at:{lte:now}}
    const retryOr = where.OR.some((c: any) => 'next_retry_at' in c);
    if (retryOr) {
      const ok = where.OR.some((c: any) => {
        if (c.next_retry_at === null) return item.next_retry_at == null;
        if (c.next_retry_at?.lte) return item.next_retry_at != null && new Date(item.next_retry_at).getTime() <= new Date(c.next_retry_at.lte).getTime();
        return false;
      });
      if (!ok) return false;
    }
    // OR customer (prune bypass) tidak dipakai di findMany/findFirst test ini.
  }
  return true;
}

function sortRows(rows: any[], orderBy: any) {
  if (!orderBy) return rows;
  const keys = Array.isArray(orderBy) ? orderBy : [orderBy];
  return [...rows].sort((a, b) => {
    for (const k of keys) {
      const field = Object.keys(k)[0];
      const av = a[field] ? new Date(a[field]).getTime() : 0;
      const bv = b[field] ? new Date(b[field]).getTime() : 0;
      if (av !== bv) return av - bv;
    }
    return 0;
  });
}

// Fake store followUp: menghormati filter where dasar agar perilaku query teruji,
// bukan sekadar mockResolvedValue buta.
function installFakeStore(initialItems: any[]) {
  const store = new Map<string, any>(initialItems.map((it) => [it.id, it]));

  const findManySpy = vi.spyOn(prisma.followUp, 'findMany').mockImplementation(async (args: any) => {
    let rows = [...store.values()].filter((it) => matchesWhere(it, args?.where));
    rows = sortRows(rows, args?.orderBy);
    if (typeof args?.take === 'number') rows = rows.slice(0, args.take);
    if (args?.select?.scheduled_at && Object.keys(args.select).length === 1) {
      return rows.map((r) => ({ scheduled_at: r.scheduled_at })) as any;
    }
    if (args?.select?.id) return rows.map((r) => ({ id: r.id })) as any;
    return rows as any;
  });

  const findFirstSpy = vi.spyOn(prisma.followUp, 'findFirst').mockImplementation(async (args: any) => {
    const rows = sortRows([...store.values()].filter((it) => matchesWhere(it, args?.where)), args?.orderBy);
    const row = rows[0] ?? null;
    if (!row) return null as any;
    if (args?.select?.id) return { id: row.id } as any;
    return row as any;
  });

  const updateSpy = vi.spyOn(prisma.followUp, 'update').mockImplementation(async (args: any) => {
    const item = store.get(args.where.id);
    if (item) Object.assign(item, args.data);
    return item as any;
  });

  const updateManySpy = vi.spyOn(prisma.followUp, 'updateMany').mockImplementation(async (args: any) => {
    const { where, data } = args ?? {};
    // Klaim tunggal executeFollowUpDetailed (by id).
    if (typeof where?.id === 'string') {
      const item = store.get(where.id);
      if (!item) return { count: 0 } as any;
      if (Array.isArray(where.status?.in) && !where.status.in.includes(item.status)) return { count: 0 } as any;
      Object.assign(item, data);
      return { count: 1 } as any;
    }
    // Sweep EXPIRED_PENDING.
    if (data?.cancel_reason === CANCEL_REASON.EXPIRED_PENDING) {
      let count = 0;
      for (const item of store.values()) {
        if (matchesWhere(item, where)) { Object.assign(item, data); count++; }
      }
      return { count } as any;
    }
    // Prune bypass dan updateMany lain: kontak test bukan bypass → 0.
    return { count: 0 } as any;
  });

  return { store, findManySpy, findFirstSpy, updateSpy, updateManySpy };
}

function setupRescheduleStore(items: any[]) {
  vi.spyOn(prisma.tenant, 'findUnique').mockResolvedValue(null as any);
  return installFakeStore(items);
}

function overdueItem(id: string, scheduledAt: Date, overrides: any = {}) {
  return {
    id,
    tenant_id: TENANT,
    customer_id: `cust-${id}`,
    type: 'NO_PURCHASE',
    stage: 1,
    scheduled_at: scheduledAt,
    created_at: new Date(scheduledAt.getTime() - 1000),
    status: 'QUEUED',
    attempts: 1,
    next_retry_at: new Date(scheduledAt.getTime() + 15 * 60 * 1000),
    last_error_code: '500',
    last_error_class: 'PROVIDER_DOWN',
    customer: { id: `cust-${id}` },
    ...overrides,
  };
}

describe('Phase 5 — rescheduleOverdueFollowUps untuk recovery provider', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(FAKE_NOW);
    process.env.NODE_ENV = 'test';
  });

  it('1. 300 backlog maxPerDay 40 → 8 hari, <=40/hari, step efektif 11 menit', async () => {
    const items = Array.from({ length: 300 }, (_, i) =>
      overdueItem(`fu-${i}`, new Date(FAKE_NOW.getTime() - 2 * 24 * 60 * 60 * 1000 + i * 1000)));
    const { updateSpy } = setupRescheduleStore(items);

    const res = await followUpService.rescheduleOverdueFollowUps(TENANT, { maxPerDay: 40 });

    expect(res.rescheduledCount).toBe(300);
    expect(res.daysCount).toBe(8);
    expect(Object.values(res.distribution).every((n) => n <= 40)).toBe(true);
    const slots = updateSpy.mock.calls
      .map((c: any) => c[0]?.data?.scheduled_at as Date)
      .filter(Boolean)
      .sort((a, b) => a.getTime() - b.getTime());
    expect(slots.length).toBe(300);
    // Dua slot pertama di hari yang sama berjarak stepMin = floor(450/40) = 11 menit.
    expect(getWibMinutes(slots[1]) - getWibMinutes(slots[0])).toBe(11);
  });

  it('2. Item melewati staleCap 14 hari → CANCELLED PROVIDER_STALE (bukan HOLIDAY_STALE)', async () => {
    const stale = overdueItem('fu-stale', new Date(FAKE_NOW.getTime() - 20 * 24 * 60 * 60 * 1000));
    const { updateSpy } = setupRescheduleStore([stale]);

    const res = await followUpService.rescheduleOverdueFollowUps(TENANT, {
      maxPerDay: 40,
      staleCapDays: 14,
      staleCancelReason: CANCEL_REASON.PROVIDER_STALE,
    });

    expect(res.staleCancelledCount).toBe(1);
    expect(res.rescheduledCount).toBe(0);
    const call = updateSpy.mock.calls.find((c: any) => c[0]?.where?.id === 'fu-stale');
    expect(call?.[0].data.status).toBe('CANCELLED');
    expect(call?.[0].data.cancel_reason).toBe(CANCEL_REASON.PROVIDER_STALE);
    expect(call?.[0].data.cancel_reason).not.toBe(CANCEL_REASON.HOLIDAY_STALE);
    expect(stale.status).toBe('CANCELLED');
  });

  it('3. Item reschedule dibersihkan dari state retry lama (next_retry_at/last_error_*)', async () => {
    const item = overdueItem('fu-1', new Date(FAKE_NOW.getTime() - 2 * 24 * 60 * 60 * 1000));
    const { updateSpy } = setupRescheduleStore([item]);

    await followUpService.rescheduleOverdueFollowUps(TENANT, { maxPerDay: 40 });

    const call = updateSpy.mock.calls.find((c: any) => c[0]?.where?.id === 'fu-1');
    expect(call?.[0].data.scheduled_at).toBeInstanceOf(Date);
    expect(call?.[0].data.next_retry_at).toBeNull();
    expect(call?.[0].data.last_error_code).toBeNull();
    expect(call?.[0].data.last_error_class).toBeNull();
    expect(item.next_retry_at).toBeNull();
    expect(item.last_error_code).toBeNull();
    expect(item.last_error_class).toBeNull();
  });

  it('4. excludeIds dihormati: kandidat probe tidak berubah scheduled_at', async () => {
    const probe = overdueItem('fu-probe', new Date(FAKE_NOW.getTime() - 2 * 24 * 60 * 60 * 1000));
    const other = overdueItem('fu-other', new Date(FAKE_NOW.getTime() - 2 * 24 * 60 * 60 * 1000 + 1000));
    const originalProbeSlot = new Date(probe.scheduled_at);
    const { updateSpy, findManySpy } = setupRescheduleStore([probe, other]);

    const res = await followUpService.rescheduleOverdueFollowUps(TENANT, {
      maxPerDay: 40,
      excludeIds: ['fu-probe'],
    });

    expect(res.rescheduledCount).toBe(1);
    expect(probe.scheduled_at.getTime()).toBe(originalProbeSlot.getTime());
    expect(updateSpy.mock.calls.some((c: any) => c[0]?.where?.id === 'fu-probe')).toBe(false);
    const overdueWhere = findManySpy.mock.calls.find((c: any) => c[0]?.where?.scheduled_at?.lt)?.[0].where;
    expect(overdueWhere.id).toEqual({ notIn: ['fu-probe'] });
  });

  it('6. maxPerDay dihormati: tidak ada hari melebihi kuota', async () => {
    const items = Array.from({ length: 90 }, (_, i) =>
      overdueItem(`fu-${i}`, new Date(FAKE_NOW.getTime() - 2 * 24 * 60 * 60 * 1000 + i * 1000)));
    setupRescheduleStore(items);

    const res = await followUpService.rescheduleOverdueFollowUps(TENANT, { maxPerDay: 30 });

    expect(res.rescheduledCount).toBe(90);
    expect(res.daysCount).toBe(3);
    expect(Object.values(res.distribution).every((n) => n <= 30)).toBe(true);
  });

  it('7. Item FAILED/SENT tidak ikut dijadwal ulang', async () => {
    const failed = overdueItem('fu-failed', new Date(FAKE_NOW.getTime() - 2 * 24 * 60 * 60 * 1000), { status: 'FAILED' });
    const sent = overdueItem('fu-sent', new Date(FAKE_NOW.getTime() - 2 * 24 * 60 * 60 * 1000 + 1000), { status: 'SENT' });
    const queued = overdueItem('fu-queued', new Date(FAKE_NOW.getTime() - 2 * 24 * 60 * 60 * 1000 + 2000));
    const { updateSpy, findManySpy } = setupRescheduleStore([failed, sent, queued]);

    const res = await followUpService.rescheduleOverdueFollowUps(TENANT, { maxPerDay: 40 });

    expect(res.rescheduledCount).toBe(1);
    expect(updateSpy.mock.calls.map((c: any) => c[0].where.id)).toEqual(['fu-queued']);
    expect(failed.status).toBe('FAILED');
    expect(sent.status).toBe('SENT');
    const overdueWhere = findManySpy.mock.calls.find((c: any) => c[0]?.where?.scheduled_at?.lt)?.[0].where;
    expect(overdueWhere.status).toEqual({ in: ['PENDING', 'QUEUED'] });
  });
});

describe('Phase 5 — runProviderRecoveryReschedule (dedupe + best-effort)', () => {
  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    delete process.env.FOLLOWUP_RECOVERY_DEDUPE_MINUTES;
    vi.spyOn(prisma.tenant, 'findUnique').mockResolvedValue(null as any);
  });

  it('5. Dedupe 60 menit: recovery 30 menit lalu → reschedule tidak dipanggil', async () => {
    const now = new Date();
    vi.spyOn(WhatsappProviderHealthService.prototype, 'snapshot').mockResolvedValue({
      state: 'HEALTHY', consecutiveFailures: 0, suspendedAt: null, suspendReason: null,
      probeAllowedAt: null, cooldownMinutes: 30, lastErrorCode: null,
      lastRecoveryAt: new Date(now.getTime() - 30 * 60 * 1000),
    } as any);
    const rescheduleSpy = vi.spyOn(followUpService, 'rescheduleOverdueFollowUps')
      .mockResolvedValue({ rescheduledCount: 5, daysCount: 1, distribution: {}, staleCancelledCount: 0 } as any);

    const out = await (followUpEngineService as any).runProviderRecoveryReschedule(TENANT, 'WAHA', now, {});

    expect(out).toEqual({ rescheduled: 0, days: 0 });
    expect(rescheduleSpy).not.toHaveBeenCalled();
  });

  it('8. Error DB/allocator → tidak melempar, return {rescheduled:0, days:0}', async () => {
    vi.spyOn(WhatsappProviderHealthService.prototype, 'snapshot').mockResolvedValue({
      state: 'HEALTHY', consecutiveFailures: 0, suspendedAt: null, suspendReason: null,
      probeAllowedAt: null, cooldownMinutes: 30, lastErrorCode: null, lastRecoveryAt: null,
    } as any);
    vi.spyOn(followUpService, 'rescheduleOverdueFollowUps').mockRejectedValue(new Error('allocator boom'));

    const out = await (followUpEngineService as any).runProviderRecoveryReschedule(TENANT, 'WAHA', new Date(), {});

    expect(out).toEqual({ rescheduled: 0, days: 0 });
  });
});

describe('Phase 5 — tick PROBE: urutan recovery dan penutup half-open', () => {
  let recordSuccessSpy: any;
  let recordFailureSpy: any;
  let confirmProbeSpy: any;
  let rejectProbeSpy: any;
  let sendSpy: any;

  function setupProbeHarness(items: any[], sendResult: any, opts: { mockRecovery?: boolean } = {}) {
    resetGateway();
    process.env.NODE_ENV = 'test';
    delete process.env.FOLLOWUP_PROVIDER_GUARD_ENABLED;

    vi.spyOn(whatsappProviderService, 'isOutboundCutOff').mockResolvedValue(false as any);
    vi.spyOn(prisma.tenant, 'findUnique').mockResolvedValue(null as any);
    vi.spyOn(prisma.followUp, 'count').mockResolvedValue(0 as any);
    vi.spyOn(prisma.reservation, 'findFirst').mockResolvedValue(null as any);
    vi.spyOn(prisma.followUpTemplate, 'findFirst').mockResolvedValue(null as any);
    vi.spyOn(prisma.followUp, 'findUnique').mockResolvedValue({ status: 'QUEUED', scheduled_at: new Date() } as any);

    const fake = installFakeStore(items);

    sendSpy = vi.spyOn(typingService, 'simulateHumanReply').mockResolvedValue(sendResult);
    vi.spyOn(messageService, 'logMessage').mockResolvedValue({} as any);
    vi.spyOn(AlertService.prototype, 'notifyAlert').mockResolvedValue({ sent: true, channel: 'console' } as any);

    vi.spyOn(WhatsappProviderHealthService.prototype, 'acquireSendPermission').mockResolvedValue('PROBE' as any);
    vi.spyOn(WhatsappProviderHealthService.prototype, 'snapshot').mockResolvedValue({
      state: 'SUSPENDED', consecutiveFailures: 2, suspendedAt: new Date(), suspendReason: '500',
      probeAllowedAt: new Date(), cooldownMinutes: 30, lastErrorCode: '500', lastRecoveryAt: null,
    } as any);
    recordSuccessSpy = vi.spyOn(WhatsappProviderHealthService.prototype, 'recordSuccess').mockResolvedValue(undefined as any);
    recordFailureSpy = vi.spyOn(WhatsappProviderHealthService.prototype, 'recordFailure').mockResolvedValue({ suspended: false, consecutiveFailures: 1 } as any);
    confirmProbeSpy = vi.spyOn(WhatsappProviderHealthService.prototype, 'confirmProbe').mockResolvedValue({ recovered: true } as any);
    rejectProbeSpy = vi.spyOn(WhatsappProviderHealthService.prototype, 'rejectProbe').mockResolvedValue(undefined as any);

    let recoverySpy: any = null;
    if (opts.mockRecovery) {
      recoverySpy = vi.spyOn(followUpEngineService as any, 'runProviderRecoveryReschedule')
        .mockResolvedValue({ rescheduled: 0, days: 0 } as any);
    }
    return { ...fake, recoverySpy };
  }

  it('9. Urutan kritis: recovery reschedule SEBELUM sweep EXPIRED_PENDING', async () => {
    const { updateManySpy, recoverySpy } = setupProbeHarness(makeDueItems(3), { success: true, bubblesSent: 1 } as any, { mockRecovery: true });

    await followUpEngineService.processDueFollowUps(TENANT);

    expect(recoverySpy).toHaveBeenCalledTimes(1);
    const expiredIdx = updateManySpy.mock.calls.findIndex((c: any) => c[0]?.data?.cancel_reason === CANCEL_REASON.EXPIRED_PENDING);
    expect(expiredIdx).toBeGreaterThanOrEqual(0);
    const recoveryOrder = recoverySpy.mock.invocationCallOrder[0];
    const expiredOrder = updateManySpy.mock.invocationCallOrder[expiredIdx];
    expect(recoveryOrder).toBeLessThan(expiredOrder);
  });

  it('10. Tick PROBE 20 due: simulateHumanReply tepat 1x, kandidat terkirim walau backlog baru dijadwal ulang', async () => {
    const items = makeDueItems(20);
    const candidateId = items[0].id;
    const { store } = setupProbeHarness(items, { success: true, bubblesSent: 1 } as any, { mockRecovery: false });

    const processed = await followUpEngineService.processDueFollowUps(TENANT);

    expect(processed).toBe(1);
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(store.get(candidateId)?.status).toBe('SENT');
    // 19 item lain sudah disebar ke masa depan oleh recovery (bukan ikut terkirim sekarang).
    const others = items.slice(1);
    expect(others.every((it) => new Date(it.scheduled_at).getTime() > Date.now())).toBe(true);
  });

  it('11. Probe sukses → confirmProbe, recordSuccess TIDAK dipanggil', async () => {
    setupProbeHarness(makeDueItems(3), { success: true, bubblesSent: 1 } as any, { mockRecovery: true });

    const processed = await followUpEngineService.processDueFollowUps(TENANT);

    expect(processed).toBe(1);
    expect(confirmProbeSpy).toHaveBeenCalledTimes(1);
    expect(confirmProbeSpy).toHaveBeenCalledWith(TENANT, 'WAHA');
    expect(recordSuccessSpy).not.toHaveBeenCalled();
    expect(rejectProbeSpy).not.toHaveBeenCalled();
    expect(recordFailureSpy).not.toHaveBeenCalled();
  });

  it('12. Probe gagal PROVIDER_DOWN → rejectProbe, recordFailure TIDAK dipanggil', async () => {
    setupProbeHarness(makeDueItems(3), failureResult('PROVIDER_DOWN', '500', 'WAHA down', 500), { mockRecovery: true });

    const processed = await followUpEngineService.processDueFollowUps(TENANT);

    expect(processed).toBe(0);
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(rejectProbeSpy).toHaveBeenCalledTimes(1);
    expect(rejectProbeSpy).toHaveBeenCalledWith(TENANT, 'WAHA');
    expect(recordFailureSpy).not.toHaveBeenCalled();
    expect(confirmProbeSpy).not.toHaveBeenCalled();
    expect(recordSuccessSpy).not.toHaveBeenCalled();
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  delete process.env.FOLLOWUP_PROVIDER_GUARD_ENABLED;
  delete process.env.FOLLOWUP_RECOVERY_DEDUPE_MINUTES;
  resetGateway();
});
