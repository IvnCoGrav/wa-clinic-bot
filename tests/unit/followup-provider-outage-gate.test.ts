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

// Phase 4: gerbang outage provider — break batch, retry terjadwal, kill-switch perilaku lama.
const TENANT = DEFAULT_TENANT_ID;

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

function makeItems(count: number, overrides: any = {}, tenantId: string = TENANT) {
  const base = Date.now() - 60_000;
  return Array.from({ length: count }, (_, i) => ({
    id: `fu-${tenantId}-${i}`,
    tenant_id: tenantId,
    customer_id: `cust-${i}`,
    type: 'NO_PURCHASE',
    stage: 1,
    scheduled_at: new Date(base + i * 1000),
    created_at: new Date(base - 1000),
    status: 'QUEUED',
    attempts: 0,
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

let acquireSpy: any;
let snapshotSpy: any;
let recordFailureSpy: any;
let recordSuccessSpy: any;
let alertSpy: any;
let sendSpy: any;
let findManySpy: any;
let updateSpy: any;

function setupHarness(items: any[], sendResult: any) {
  resetGateway();
  process.env.NODE_ENV = 'test';
  delete process.env.FOLLOWUP_PROVIDER_GUARD_ENABLED;
  delete process.env.FOLLOWUP_MAX_ATTEMPTS;
  delete process.env.FOLLOWUP_RETRY_BACKOFF_MINUTES;
  delete process.env.FOLLOWUP_RATE_LIMIT_BACKOFF_MINUTES;
  delete process.env.FOLLOWUP_RETRY_MAX_AGE_DAYS;

  vi.spyOn(whatsappProviderService, 'isOutboundCutOff').mockResolvedValue(false as any);
  vi.spyOn(prisma.tenant, 'findUnique').mockResolvedValue(null as any);
  vi.spyOn(prisma.followUp, 'count').mockResolvedValue(0 as any);
  vi.spyOn(prisma.followUp, 'updateMany').mockResolvedValue({ count: 1 } as any);
  vi.spyOn(prisma.reservation, 'findFirst').mockResolvedValue(null as any);
  vi.spyOn(prisma.followUpTemplate, 'findFirst').mockResolvedValue(null as any);
  vi.spyOn(prisma.followUp, 'findUnique').mockResolvedValue({ status: 'QUEUED', scheduled_at: new Date() } as any);
  updateSpy = vi.spyOn(prisma.followUp, 'update').mockResolvedValue({} as any);

  // Mock DB menghormati `take` (penting untuk tick PROBE).
  findManySpy = vi.spyOn(prisma.followUp, 'findMany').mockImplementation(async (args: any) => {
    const take = typeof args?.take === 'number' ? args.take : items.length;
    return items.slice(0, take) as any;
  });

  sendSpy = vi.spyOn(typingService, 'simulateHumanReply').mockResolvedValue(sendResult);
  vi.spyOn(messageService, 'logMessage').mockResolvedValue({} as any);

  acquireSpy = vi.spyOn(WhatsappProviderHealthService.prototype, 'acquireSendPermission').mockResolvedValue('ALLOW' as any);
  snapshotSpy = vi.spyOn(WhatsappProviderHealthService.prototype, 'snapshot').mockResolvedValue({
    state: 'SUSPENDED', consecutiveFailures: 2, suspendedAt: new Date(), suspendReason: '500',
    probeAllowedAt: new Date(Date.now() + 30 * 60 * 1000), cooldownMinutes: 30, lastErrorCode: '500', lastRecoveryAt: null,
  } as any);
  recordFailureSpy = vi.spyOn(WhatsappProviderHealthService.prototype, 'recordFailure').mockResolvedValue({ suspended: false, consecutiveFailures: 1 } as any);
  recordSuccessSpy = vi.spyOn(WhatsappProviderHealthService.prototype, 'recordSuccess').mockResolvedValue(undefined as any);
  alertSpy = vi.spyOn(AlertService.prototype, 'notifyAlert').mockResolvedValue({ sent: true, channel: 'console' } as any);
}

function updatesByStatus(status: string) {
  return updateSpy.mock.calls.filter((c: any) => c[0]?.data?.status === status);
}

beforeEach(() => { /* setup per test di setupHarness */ });
afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.FOLLOWUP_PROVIDER_GUARD_ENABLED;
  delete process.env.FOLLOWUP_RETRY_MAX_AGE_DAYS;
  resetGateway();
});

describe('Phase 4 — followup provider outage gate', () => {
  it('1. PROVIDER_DOWN 20 item: kirim 1x lalu break, tanpa FAILED, item pertama QUEUED+next_retry_at', async () => {
    setupHarness(makeItems(20), failureResult('PROVIDER_DOWN', '500', 'WAHA down', 500));
    const processed = await followUpEngineService.processDueFollowUps(TENANT);
    expect(processed).toBe(0);
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(updatesByStatus('FAILED')).toHaveLength(0);
    const queued = updatesByStatus('QUEUED');
    expect(queued).toHaveLength(1);
    expect(queued[0][0].data.next_retry_at).toBeInstanceOf(Date);
    expect(queued[0][0].data.last_error_class).toBe('PROVIDER_DOWN');
    expect(recordFailureSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('2. PROVIDER_DOWN attempt pertama: backoff 15 menit', async () => {
    const before = Date.now();
    setupHarness(makeItems(1), failureResult('PROVIDER_DOWN', '500', 'WAHA down', 500));
    await followUpEngineService.processDueFollowUps(TENANT);
    const after = Date.now();
    const nextRetryAt = updatesByStatus('QUEUED')[0][0].data.next_retry_at.getTime();
    expect(nextRetryAt).toBeGreaterThanOrEqual(before + 14 * 60 * 1000);
    expect(nextRetryAt).toBeLessThanOrEqual(after + 16 * 60 * 1000);
  });

  it('3. RATE_LIMIT: backoff 60 menit dan break batch', async () => {
    const before = Date.now();
    setupHarness(makeItems(20), failureResult('RATE_LIMIT', '429', 'rate limit', 429));
    await followUpEngineService.processDueFollowUps(TENANT);
    const after = Date.now();
    expect(sendSpy).toHaveBeenCalledTimes(1);
    const queued = updatesByStatus('QUEUED');
    expect(queued).toHaveLength(1);
    const nextRetryAt = queued[0][0].data.next_retry_at.getTime();
    expect(nextRetryAt).toBeGreaterThanOrEqual(before + 59 * 60 * 1000);
    expect(nextRetryAt).toBeLessThanOrEqual(after + 61 * 60 * 1000);
    expect(queued[0][0].data.last_error_class).toBe('RATE_LIMIT');
    expect(recordFailureSpy).toHaveBeenCalledTimes(1);
    expect(recordFailureSpy.mock.calls[0][2].kind).toBe('RATE_LIMIT');
  });

  it('4. RATE_LIMIT berulang antar-tick tidak memblokir tick berikutnya (tidak suspend)', async () => {
    setupHarness(makeItems(3), failureResult('RATE_LIMIT', '429', 'rate limit', 429));
    await followUpEngineService.processDueFollowUps(TENANT);
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(recordFailureSpy.mock.results[0].value).toBeDefined();
    // Tick berikutnya: izin tetap ALLOW dari health (rate-limit tidak menaikkan suspend).
    const processed2 = await followUpEngineService.processDueFollowUps(TENANT);
    expect(processed2).toBe(0);
    expect(sendSpy).toHaveBeenCalledTimes(2);
    expect(acquireSpy).toHaveBeenCalledTimes(2);
  });

  it('5. RECIPIENT_INVALID: SKIPPED + alasan kanonis, tanpa recordFailure/alert', async () => {
    setupHarness(makeItems(1), failureResult('RECIPIENT_INVALID', '131026', 'undeliverable'));
    await followUpEngineService.processDueFollowUps(TENANT);
    const skipped = updatesByStatus('SKIPPED');
    expect(skipped).toHaveLength(1);
    expect(skipped[0][0].data.cancel_reason).toBe(CANCEL_REASON.RECIPIENT_INVALID);
    expect(skipped[0][0].data.last_error_class).toBe('RECIPIENT_INVALID');
    expect(recordFailureSpy).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('6. CONTENT_REJECTED: FAILED final + tepat 1 alert', async () => {
    setupHarness(makeItems(1), failureResult('CONTENT_REJECTED', '131047', 'template ditolak'));
    await followUpEngineService.processDueFollowUps(TENANT);
    expect(updatesByStatus('FAILED')).toHaveLength(1);
    expect(updatesByStatus('FAILED')[0][0].data.last_error_class).toBe('CONTENT_REJECTED');
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(recordFailureSpy).not.toHaveBeenCalled();
  });

  it('7. attempts=2 + PROVIDER_DOWN (max 3): FAILED final + 1 alert', async () => {
    const items = makeItems(1, { attempts: 2 });
    setupHarness(items, failureResult('PROVIDER_DOWN', '500', 'WAHA down', 500));
    await followUpEngineService.processDueFollowUps(TENANT);
    expect(updatesByStatus('QUEUED')).toHaveLength(0);
    expect(updatesByStatus('FAILED')).toHaveLength(1);
    expect(updatesByStatus('FAILED')[0][0].data.attempts).toBe(3);
    expect(alertSpy).toHaveBeenCalledTimes(1);
  });

  it('8. attempts=1 + PROVIDER_DOWN: QUEUED retry dengan backoff 30 menit', async () => {
    const before = Date.now();
    const items = makeItems(1, { attempts: 1 });
    setupHarness(items, failureResult('PROVIDER_DOWN', '500', 'WAHA down', 500));
    await followUpEngineService.processDueFollowUps(TENANT);
    const after = Date.now();
    const queued = updatesByStatus('QUEUED');
    expect(queued).toHaveLength(1);
    expect(queued[0][0].data.attempts).toBe(2);
    const nextRetryAt = queued[0][0].data.next_retry_at.getTime();
    expect(nextRetryAt).toBeGreaterThanOrEqual(before + 29 * 60 * 1000);
    expect(nextRetryAt).toBeLessThanOrEqual(after + 31 * 60 * 1000);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('9. Gate BLOCKED: 0 kirim, return 0, snapshot dibaca', async () => {
    setupHarness(makeItems(20), failureResult('PROVIDER_DOWN', '500', 'WAHA down', 500));
    acquireSpy.mockResolvedValue('BLOCKED' as any);
    const processed = await followUpEngineService.processDueFollowUps(TENANT);
    expect(processed).toBe(0);
    expect(sendSpy).not.toHaveBeenCalled();
    expect(findManySpy).not.toHaveBeenCalled();
    expect(snapshotSpy).toHaveBeenCalledWith(TENANT, 'WAHA');
  });

  it('10. Tick PROBE: take 1 — hanya 1 kirim walau 20 due', async () => {
    setupHarness(makeItems(20), { success: true, bubblesSent: 1 } as any);
    acquireSpy.mockResolvedValue('PROBE' as any);
    const processed = await followUpEngineService.processDueFollowUps(TENANT);
    expect(processed).toBe(1);
    // Phase 5: findMany recovery-reschedule kini mendahului query due pada tick PROBE,
    // jadi query due dicari dari panggilan yang membawa take: 1 (bukan index [0]).
    const dueCall = findManySpy.mock.calls.find((c: any) => c[0]?.take === 1);
    expect(dueCall?.[0].take).toBe(1);
    expect(sendSpy).toHaveBeenCalledTimes(1);
  });

  it('11. Kill-switch false: 20 percobaan, 20 FAILED + 20 alert, tanpa recordFailure/break', async () => {
    setupHarness(makeItems(20), failureResult('PROVIDER_DOWN', '500', 'WAHA down', 500));
    process.env.FOLLOWUP_PROVIDER_GUARD_ENABLED = 'false';
    await followUpEngineService.processDueFollowUps(TENANT);
    expect(sendSpy).toHaveBeenCalledTimes(20);
    expect(updatesByStatus('FAILED')).toHaveLength(20);
    expect(updatesByStatus('QUEUED')).toHaveLength(0);
    expect(alertSpy).toHaveBeenCalledTimes(20);
    expect(recordFailureSpy).not.toHaveBeenCalled();
    expect(acquireSpy).not.toHaveBeenCalled();
  });

  it('12. Kill-switch false pada executeDetailed langsung: retryable tetap FAILED', async () => {
    const items = makeItems(1);
    setupHarness(items, failureResult('PROVIDER_DOWN', '500', 'WAHA down', 500));
    process.env.FOLLOWUP_PROVIDER_GUARD_ENABLED = 'false';
    const outcome = await followUpEngineService.executeFollowUpDetailed(items[0], TENANT);
    expect(outcome.sent).toBe(false);
    expect(outcome.failure?.kind).toBe('PROVIDER_DOWN');
    expect(updatesByStatus('FAILED')).toHaveLength(1);
    expect(updatesByStatus('QUEUED')).toHaveLength(0);
    expect(alertSpy).toHaveBeenCalledTimes(1);
  });

  it('13. Query due memfilter next_retry_at masa depan (null atau <= now)', async () => {
    setupHarness(makeItems(1), { success: true, bubblesSent: 1 } as any);
    await followUpEngineService.processDueFollowUps(TENANT);
    const where = findManySpy.mock.calls[0][0].where;
    expect(where.OR).toBeDefined();
    expect(where.OR).toEqual(expect.arrayContaining([
      { next_retry_at: null },
      { next_retry_at: { lte: expect.any(Date) } },
    ]));
  });

  it('14. executeFollowUp tetap boolean true saat sukses', async () => {
    const items = makeItems(1);
    setupHarness(items, { success: true, bubblesSent: 1 } as any);
    const result = await followUpService.executeFollowUp(items[0], TENANT);
    expect(typeof result).toBe('boolean');
    expect(result).toBe(true);
  });

  it('15. executeFollowUp tetap boolean false saat gagal provider', async () => {
    const items = makeItems(1);
    setupHarness(items, failureResult('PROVIDER_DOWN', '500', 'WAHA down', 500));
    const result = await followUpService.executeFollowUp(items[0], TENANT);
    expect(typeof result).toBe('boolean');
    expect(result).toBe(false);
    expect(updatesByStatus('QUEUED')).toHaveLength(1);
  });

  it('16. Sukses lewat processDue: recordSuccess dipanggil per item terkirim', async () => {
    setupHarness(makeItems(3), { success: true, bubblesSent: 1 } as any);
    const processed = await followUpEngineService.processDueFollowUps(TENANT);
    expect(processed).toBe(3);
    expect(recordSuccessSpy).toHaveBeenCalledTimes(3);
    expect(recordSuccessSpy).toHaveBeenCalledWith(TENANT, 'WAHA');
    expect(recordFailureSpy).not.toHaveBeenCalled();
  });

  it('17. Isolasi tenant: izin, query, dan recordSuccess memakai tenant yang diminta', async () => {
    setupHarness(makeItems(2, {}, 'tenant-b'), { success: true, bubblesSent: 1 } as any);
    await followUpEngineService.processDueFollowUps('tenant-b');
    expect(acquireSpy.mock.calls[0][0]).toBe('tenant-b');
    expect(findManySpy.mock.calls[0][0].where.tenant_id).toBe('tenant-b');
    expect(recordSuccessSpy.mock.calls[0][0]).toBe('tenant-b');
  });

  it('18. D1 regression: followUpService.processDueFollowUps break + persist via seam service', async () => {
    setupHarness(makeItems(20), failureResult('PROVIDER_DOWN', '500', 'WAHA down', 500));
    const processed = await followUpService.processDueFollowUps(TENANT);
    expect(processed).toBe(0);
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(updatesByStatus('FAILED')).toHaveLength(0);
    const queued = updatesByStatus('QUEUED');
    expect(queued).toHaveLength(1);
    expect(queued[0][0].where.id).toBe('fu-default-tenant-0');
    expect(queued[0][0].data.next_retry_at).toBeInstanceOf(Date);
    expect(recordFailureSpy).toHaveBeenCalledTimes(1);
  });

  it('19. UNKNOWN non-retryable: FAILED + alert, batch lanjut ke item berikutnya', async () => {
    setupHarness(makeItems(2), failureResult('UNKNOWN', '400', 'bad request', 400));
    await followUpEngineService.processDueFollowUps(TENANT);
    expect(sendSpy).toHaveBeenCalledTimes(2);
    expect(updatesByStatus('FAILED')).toHaveLength(2);
    expect(alertSpy).toHaveBeenCalledTimes(2);
    expect(recordFailureSpy).not.toHaveBeenCalled();
  });

  it('20. Phase 9 S-1 CUTOFF: tidak ubah status/attempts, tidak alert, hanya lepas klaim', async () => {
    setupHarness(makeItems(1), failureResult('CUTOFF', 'WAHA_INTERNAL_CUTOFF', 'cut-off aktif'));
    const processed = await followUpEngineService.processDueFollowUps(TENANT);
    expect(processed).toBe(0);
    expect(updatesByStatus('FAILED')).toHaveLength(0);
    expect(updatesByStatus('QUEUED')).toHaveLength(0);
    expect(updatesByStatus('SKIPPED')).toHaveLength(0);
    const claimRelease = updateSpy.mock.calls.filter((c: any) => c[0]?.data?.processing_claimed_at === null && !('status' in (c[0]?.data ?? {})) && !('attempts' in (c[0]?.data ?? {})));
    expect(claimRelease.length).toBeGreaterThanOrEqual(1);
    expect(claimRelease[0][0].data).toEqual({ processing_claimed_at: null });
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('22. Phase 10 N-1 sesi WAHA STOPPED: 0 kirim, recordFailure PROVIDER_DOWN, return 0', async () => {
    setupHarness(makeItems(20), { success: true, bubblesSent: 1 } as any);
    vi.spyOn(whatsappProviderService, 'getSessionStatusForTenant').mockResolvedValue('STOPPED' as any);
    const processed = await followUpEngineService.processDueFollowUps(TENANT);
    expect(processed).toBe(0);
    expect(sendSpy).not.toHaveBeenCalled();
    expect(recordFailureSpy).toHaveBeenCalledTimes(1);
    expect(recordFailureSpy.mock.calls[0][0]).toBe(TENANT);
    expect(recordFailureSpy.mock.calls[0][1]).toBe('WAHA');
    expect(recordFailureSpy.mock.calls[0][2].kind).toBe('PROVIDER_DOWN');
    expect(recordFailureSpy.mock.calls[0][2].code).toBe('WAHA_SESSION_STOPPED');
    expect(acquireSpy).not.toHaveBeenCalled();
  });

  it('23. Phase 10 N-1/Phase 11 M-1 sesi tidak terbaca (null, resolusi sesi gagal): fail-open, alur normal — beda dari DISCONNECTED (WAHA tak terjangkau, diblokir gate)', async () => {
    setupHarness(makeItems(1), { success: true, bubblesSent: 1 } as any);
    vi.spyOn(whatsappProviderService, 'getSessionStatusForTenant').mockResolvedValue(null as any);
    const processed = await followUpEngineService.processDueFollowUps(TENANT);
    expect(processed).toBe(1);
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(recordFailureSpy).not.toHaveBeenCalled();
  });

  it('24. Phase 10 N-1 sesi WORKING: alur normal', async () => {
    setupHarness(makeItems(1), { success: true, bubblesSent: 1 } as any);
    vi.spyOn(whatsappProviderService, 'getSessionStatusForTenant').mockResolvedValue('WORKING' as any);
    const processed = await followUpEngineService.processDueFollowUps(TENANT);
    expect(processed).toBe(1);
    expect(sendSpy).toHaveBeenCalledTimes(1);
  });

  it('25. Phase 10 N-2 item retry-wait (next_retry_at terisi) umur >48 jam TIDAK di-SKIP OVERDUE_48H', async () => {
    const old = new Date(Date.now() - 72 * 60 * 60 * 1000);
    const items = makeItems(1, { scheduled_at: old, next_retry_at: new Date(Date.now() - 60_000) });
    setupHarness(items, { success: true, bubblesSent: 1 } as any);
    vi.spyOn(whatsappProviderService, 'getSessionStatusForTenant').mockResolvedValue('WORKING' as any);
    const processed = await followUpEngineService.processDueFollowUps(TENANT);
    expect(processed).toBe(1);
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(updatesByStatus('SKIPPED')).toHaveLength(0);
  });

  it('26. Phase 10 N-2 item tanpa next_retry_at umur >48 jam tetap di-SKIP OVERDUE_48H', async () => {
    const old = new Date(Date.now() - 72 * 60 * 60 * 1000);
    const items = makeItems(1, { scheduled_at: old, next_retry_at: null });
    setupHarness(items, { success: true, bubblesSent: 1 } as any);
    vi.spyOn(whatsappProviderService, 'getSessionStatusForTenant').mockResolvedValue('WORKING' as any);
    const processed = await followUpEngineService.processDueFollowUps(TENANT);
    expect(processed).toBe(0);
    expect(sendSpy).not.toHaveBeenCalled();
    const skipped = updatesByStatus('SKIPPED');
    expect(skipped).toHaveLength(1);
    expect(skipped[0][0].data.cancel_reason).toBe(CANCEL_REASON.OVERDUE_48H);
  });

  it('27. Phase 9 S-4 RATE_LIMIT 5× beruntun: tetap QUEUED, attempts tetap 0, tanpa FAILED/alert', async () => {
    setupHarness(makeItems(1), failureResult('RATE_LIMIT', '429', 'rate limit', 429));
    for (let i = 0; i < 5; i++) {
      await followUpEngineService.processDueFollowUps(TENANT);
    }
    expect(sendSpy).toHaveBeenCalledTimes(5);
    expect(updatesByStatus('FAILED')).toHaveLength(0);
    expect(alertSpy).not.toHaveBeenCalled();
    const queued = updatesByStatus('QUEUED');
    expect(queued).toHaveLength(5);
    for (const call of queued) {
      expect(call[0].data.attempts).toBe(0);
      expect(call[0].data.last_error_class).toBe('RATE_LIMIT');
      expect(call[0].data.next_retry_at).toBeInstanceOf(Date);
    }
  });

  it('28. Phase 11 S-1 retry-wait 15 hari (> plafon 14 hari): CANCELLED + PROVIDER_STALE, tanpa kirim', async () => {
    const old = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
    const items = makeItems(1, { scheduled_at: old, next_retry_at: new Date(Date.now() - 60_000) });
    setupHarness(items, { success: true, bubblesSent: 1 } as any);
    vi.spyOn(whatsappProviderService, 'getSessionStatusForTenant').mockResolvedValue('WORKING' as any);
    const processed = await followUpEngineService.processDueFollowUps(TENANT);
    expect(processed).toBe(0);
    expect(sendSpy).not.toHaveBeenCalled();
    const cancelled = updatesByStatus('CANCELLED');
    expect(cancelled).toHaveLength(1);
    expect(cancelled[0][0].data.cancel_reason).toBe(CANCEL_REASON.PROVIDER_STALE);
    expect(cancelled[0][0].data.processing_claimed_at).toBeNull();
    expect(cancelled[0][0].data.next_retry_at).toBeNull();
    expect(updatesByStatus('SKIPPED')).toHaveLength(0);
  });

  it('29. Phase 11 S-1 retry-wait 3 hari (< plafon 14 hari): tetap diproses, tidak di-cancel walau >48 jam', async () => {
    const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    const items = makeItems(1, { scheduled_at: old, next_retry_at: new Date(Date.now() - 60_000) });
    setupHarness(items, { success: true, bubblesSent: 1 } as any);
    vi.spyOn(whatsappProviderService, 'getSessionStatusForTenant').mockResolvedValue('WORKING' as any);
    const processed = await followUpEngineService.processDueFollowUps(TENANT);
    expect(processed).toBe(1);
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(updatesByStatus('CANCELLED')).toHaveLength(0);
    expect(updatesByStatus('SKIPPED')).toHaveLength(0);
  });
});
