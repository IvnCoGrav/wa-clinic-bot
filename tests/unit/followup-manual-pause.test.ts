import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Fastify from 'fastify';
import { prisma } from '../../src/db/client';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';
import {
  parseFollowUpPauseConfig,
  resolveFollowUpPauseState,
} from '../../src/config/followup-scheduling';
import { followUpEngineService } from '../../src/services/follow-up-engine.service';
import { typingService } from '../../src/services/typing.service';
import { messageService } from '../../src/services/message.service';
import { AlertService } from '../../src/services/alert.service';
import { WhatsappProviderHealthService } from '../../src/services/whatsapp-provider-health.service';
import { whatsappProviderService } from '../../src/services/whatsapp-provider.service';
import { resetGateway, createTestGateway } from '../../src/integrations/whatsapp/factory';
import { followUpAdminRoutes } from '../../src/routes/admin/follow-up.subroute';
import { FollowUpService, followUpService, CANCEL_REASON } from '../../src/services/follow-up.service';
import { auditService, AuditService } from '../../src/services/audit.service';

// Phase 6: pause manual pengiriman follow-up (Tenant.settings.followUpPause).
const TENANT = DEFAULT_TENANT_ID;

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
let sendSpy: any;
let updateSpy: any;
let findManySpy: any;

function setupEngineHarness(settings: any, items: any[], sendResult: any = { success: true, bubblesSent: 1 } as any) {
  resetGateway();
  process.env.NODE_ENV = 'test';
  delete process.env.FOLLOWUP_PROVIDER_GUARD_ENABLED;

  vi.spyOn(whatsappProviderService, 'isOutboundCutOff').mockResolvedValue(false as any);
  vi.spyOn(prisma.tenant, 'findUnique').mockResolvedValue({ settings, updated_at: null } as any);
  vi.spyOn(prisma.followUp, 'count').mockResolvedValue(0 as any);
  vi.spyOn(prisma.followUp, 'updateMany').mockResolvedValue({ count: 1 } as any);
  vi.spyOn(prisma.reservation, 'findFirst').mockResolvedValue(null as any);
  vi.spyOn(prisma.followUpTemplate, 'findFirst').mockResolvedValue(null as any);
  vi.spyOn(prisma.followUp, 'findUnique').mockResolvedValue({ status: 'QUEUED', scheduled_at: new Date() } as any);
  updateSpy = vi.spyOn(prisma.followUp, 'update').mockResolvedValue({} as any);
  findManySpy = vi.spyOn(prisma.followUp, 'findMany').mockImplementation(async (args: any) => {
    const take = typeof args?.take === 'number' ? args.take : items.length;
    return items.slice(0, take) as any;
  });
  sendSpy = vi.spyOn(typingService, 'simulateHumanReply').mockResolvedValue(sendResult);
  vi.spyOn(messageService, 'logMessage').mockResolvedValue({} as any);
  acquireSpy = vi.spyOn(WhatsappProviderHealthService.prototype, 'acquireSendPermission').mockResolvedValue('ALLOW' as any);
  snapshotSpy = vi.spyOn(WhatsappProviderHealthService.prototype, 'snapshot').mockResolvedValue({
    state: 'HEALTHY', consecutiveFailures: 0, suspendedAt: null, suspendReason: null,
    probeAllowedAt: null, cooldownMinutes: 30, lastErrorCode: null, lastRecoveryAt: null,
  } as any);
  vi.spyOn(WhatsappProviderHealthService.prototype, 'recordSuccess').mockResolvedValue(undefined as any);
  vi.spyOn(WhatsappProviderHealthService.prototype, 'recordFailure').mockResolvedValue({ suspended: false, consecutiveFailures: 0 } as any);
  vi.spyOn(AlertService.prototype, 'notifyAlert').mockResolvedValue({ sent: true, channel: 'console' } as any);
}

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.FOLLOWUP_PROVIDER_GUARD_ENABLED;
  resetGateway();
});

describe('Phase 6 — parser/resolver pause manual', () => {
  it('1. parseFollowUpPauseConfig: null→nonaktif, string "true"→aktif, reason di-trim & dipotong 200, pausedAt invalid→null', () => {
    expect(parseFollowUpPauseConfig(null)).toEqual({ enabled: false, reason: null, pausedAt: null, pausedBy: null });
    expect(parseFollowUpPauseConfig(undefined).enabled).toBe(false);
    expect(parseFollowUpPauseConfig({ enabled: 'true' }).enabled).toBe(true);
    expect(parseFollowUpPauseConfig({ enabled: ' TRUE ' }).enabled).toBe(true);
    expect(parseFollowUpPauseConfig({ enabled: true, reason: '  Provider gangguan  ' }).reason).toBe('Provider gangguan');
    const long = parseFollowUpPauseConfig({ enabled: true, reason: 'x'.repeat(250) });
    expect(long.reason).toHaveLength(200);
    expect(parseFollowUpPauseConfig({ enabled: true, pausedAt: 'bukan-tanggal' }).pausedAt).toBeNull();
    const validIso = new Date().toISOString();
    expect(parseFollowUpPauseConfig({ enabled: true, pausedAt: validIso, pausedBy: '  Admin  ' })).toMatchObject({ pausedAt: validIso, pausedBy: 'Admin' });
    expect(parseFollowUpPauseConfig({ enabled: true, pausedBy: '   ' }).pausedBy).toBeNull();
    expect(parseFollowUpPauseConfig('bukan-objek').enabled).toBe(false);
  });

  it('2. resolveFollowUpPauseState memetakan enabled→paused dengan benar', () => {
    expect(resolveFollowUpPauseState({ enabled: true, reason: 'r', pausedAt: 'a', pausedBy: 'Admin' }))
      .toEqual({ paused: true, reason: 'r', pausedAt: 'a', pausedBy: 'Admin' });
    expect(resolveFollowUpPauseState({ enabled: false, reason: null, pausedAt: null, pausedBy: null }).paused).toBe(false);
  });
});

describe('Phase 6 — gate pause di worker', () => {
  const pausedSettings = {
    followUpPause: { enabled: true, reason: 'Provider gangguan', pausedAt: new Date().toISOString(), pausedBy: 'Admin' },
  };

  it('3. Pause aktif → processDueFollowUps return 0, tidak kirim, tidak ada mutasi status item', async () => {
    setupEngineHarness(pausedSettings, makeItems(3));
    const processed = await followUpEngineService.processDueFollowUps(TENANT);
    expect(processed).toBe(0);
    expect(sendSpy).not.toHaveBeenCalled();
    expect(updateSpy).not.toHaveBeenCalled();
    expect(findManySpy).not.toHaveBeenCalled();
  });

  it('4. Pause aktif + provider SUSPENDED → acquireSendPermission tidak dipanggil (gate pause menang)', async () => {
    setupEngineHarness(pausedSettings, makeItems(3));
    acquireSpy.mockResolvedValue('BLOCKED' as any);
    snapshotSpy.mockResolvedValue({
      state: 'SUSPENDED', consecutiveFailures: 2, suspendedAt: new Date(), suspendReason: '500',
      probeAllowedAt: new Date(Date.now() + 30 * 60 * 1000), cooldownMinutes: 30, lastErrorCode: '500', lastRecoveryAt: null,
    } as any);
    const processed = await followUpEngineService.processDueFollowUps(TENANT);
    expect(processed).toBe(0);
    expect(acquireSpy).not.toHaveBeenCalled();
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it('5. Pause nonaktif → alur normal (gate health dipanggil, kirim jalan)', async () => {
    setupEngineHarness({ followUpPause: { enabled: false, reason: null, pausedAt: null, pausedBy: null } }, makeItems(2));
    const processed = await followUpEngineService.processDueFollowUps(TENANT);
    expect(processed).toBe(2);
    expect(acquireSpy).toHaveBeenCalledWith(TENANT, 'WAHA', expect.any(Date));
    expect(sendSpy).toHaveBeenCalledTimes(2);
  });
});

describe('Phase 6 — endpoint delivery-control', () => {
  let app: any;

  beforeEach(async () => {
    app = Fastify();
    await app.register(followUpAdminRoutes);
  });

  afterEach(async () => {
    if (app) await app.close();
  });

  function setupRouteBase(settings: any) {
    vi.spyOn(prisma.tenant, 'findUnique').mockResolvedValue({ settings, updated_at: null } as any);
    vi.spyOn(AuditService.prototype, 'logAdminAction').mockResolvedValue(undefined as any);
    // auditService adalah singleton; spy pada prototype menembus pemanggilan route.
    return vi.spyOn(prisma.tenant, 'update').mockResolvedValue({} as any);
  }

  it('6. GET delivery-control → etaDays 8 untuk backlog 300 & maxPerDay 40, bentuk response sesuai', async () => {
    setupRouteBase({
      followUpPause: { enabled: true, reason: 'Provider gangguan', pausedAt: new Date().toISOString(), pausedBy: 'Admin' },
      followUpQuota: { maxPerDay: 40 },
    });
    vi.spyOn(prisma.followUp, 'count').mockResolvedValue(300 as any);
    const snap = { state: 'HEALTHY', consecutiveFailures: 0, suspendedAt: null, suspendReason: null, probeAllowedAt: null, cooldownMinutes: 30, lastErrorCode: null, lastRecoveryAt: null };
    vi.spyOn(WhatsappProviderHealthService.prototype, 'snapshot').mockImplementation(async (_t: string, p: string) => ({ ...snap, provider: p } as any));

    const res = await app.inject({ method: 'GET', url: '/api/admin/follow-ups/delivery-control' });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.data.pause).toMatchObject({ paused: true, reason: 'Provider gangguan', pausedBy: 'Admin' });
    expect(body.data.providerHealth.WAHA).toBeDefined();
    expect(body.data.providerHealth.WABA).toBeDefined();
    expect(body.data.backlogCount).toBe(300);
    expect(body.data.maxPerDay).toBe(40);
    expect(body.data.etaDays).toBe(8);
  });

  it('7. GET saat prisma.followUp.count melempar → backlogCount 0, status tetap 200', async () => {
    setupRouteBase({ followUpQuota: { maxPerDay: 40 } });
    vi.spyOn(prisma.followUp, 'count').mockRejectedValue(new Error('DB down') as any);
    vi.spyOn(WhatsappProviderHealthService.prototype, 'snapshot').mockResolvedValue({ state: 'HEALTHY' } as any);

    const res = await app.inject({ method: 'GET', url: '/api/admin/follow-ups/delivery-control' });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.data.backlogCount).toBe(0);
    expect(body.data.etaDays).toBe(0);
    expect(body.data.pause.paused).toBe(false);
  });

  it('8. PATCH pause true + reason → settings followUpPause tertulis (enabled, pausedAt, pausedBy actor) + audit FOLLOWUP_PAUSE_TOGGLE', async () => {
    const tenantUpdateSpy = setupRouteBase({});
    const auditSpy = vi.spyOn(auditService, 'logAdminAction').mockResolvedValue(undefined as any);

    const res = await app.inject({
      method: 'PATCH',
      url: '/api/admin/follow-ups/delivery-control',
      payload: { paused: true, reason: 'Provider gangguan' },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.data.pause.enabled).toBe(true);
    expect(body.data.pause.reason).toBe('Provider gangguan');
    expect(body.data.pause.pausedAt).toBeTruthy();
    expect(body.data.pause.pausedBy).toBe('Admin');

    expect(tenantUpdateSpy).toHaveBeenCalledTimes(1);
    const written = tenantUpdateSpy.mock.calls[0][0].data.settings.followUpPause;
    expect(written.enabled).toBe(true);
    expect(written.reason).toBe('Provider gangguan');
    expect(written.pausedAt).toEqual(expect.any(String));
    expect(written.pausedBy).toBe('Admin');

    expect(auditSpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'FOLLOWUP_PAUSE_TOGGLE',
      payload: expect.objectContaining({ paused: true, reason: 'Provider gangguan', tenantId: expect.any(String) }),
    }));
  });

  it('9. PATCH pause true tanpa reason → 400 dan tidak menulis settings / tidak audit', async () => {
    const tenantUpdateSpy = setupRouteBase({});
    const auditSpy = vi.spyOn(auditService, 'logAdminAction').mockResolvedValue(undefined as any);

    const res = await app.inject({
      method: 'PATCH',
      url: '/api/admin/follow-ups/delivery-control',
      payload: { paused: true },
    });
    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(false);
    expect(tenantUpdateSpy).not.toHaveBeenCalled();
    expect(auditSpy).not.toHaveBeenCalled();
  });

  it('10. PATCH pause false → settings enabled:false/reason:null/pausedAt:null, lalu alur kirim kembali normal', async () => {
    const tenantUpdateSpy = setupRouteBase({
      followUpPause: { enabled: true, reason: 'Provider gangguan', pausedAt: new Date().toISOString(), pausedBy: 'Admin' },
    });
    vi.spyOn(auditService, 'logAdminAction').mockResolvedValue(undefined as any);

    const res = await app.inject({
      method: 'PATCH',
      url: '/api/admin/follow-ups/delivery-control',
      payload: { paused: false },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.data.pause).toMatchObject({ enabled: false, reason: null, pausedAt: null, pausedBy: null });

    expect(tenantUpdateSpy).toHaveBeenCalledTimes(1);
    const writtenSettings = tenantUpdateSpy.mock.calls[0][0].data.settings;
    expect(writtenSettings.followUpPause).toMatchObject({ enabled: false, reason: null, pausedAt: null, pausedBy: null });

    await app.close();
    // Alur kirim kembali normal dengan settings hasil unpause.
    setupEngineHarness(writtenSettings, makeItems(1));
    const processed = await followUpEngineService.processDueFollowUps(TENANT);
    expect(processed).toBe(1);
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(acquireSpy).toHaveBeenCalled();
  });

  it('11. PATCH paused bukan boolean → 400 dan tidak menulis settings', async () => {
    const tenantUpdateSpy = setupRouteBase({});
    const auditSpy = vi.spyOn(auditService, 'logAdminAction').mockResolvedValue(undefined as any);

    const res = await app.inject({
      method: 'PATCH',
      url: '/api/admin/follow-ups/delivery-control',
      payload: { paused: 'true', reason: 'x' },
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).success).toBe(false);
    expect(tenantUpdateSpy).not.toHaveBeenCalled();
    expect(auditSpy).not.toHaveBeenCalled();
  });

  it('12. PATCH pause dengan reason > 200 karakter → 400 dan tidak menulis settings', async () => {
    const tenantUpdateSpy = setupRouteBase({});

    const res = await app.inject({
      method: 'PATCH',
      url: '/api/admin/follow-ups/delivery-control',
      payload: { paused: true, reason: 'y'.repeat(201) },
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).success).toBe(false);
    expect(tenantUpdateSpy).not.toHaveBeenCalled();
  });

  it('13. Phase 9 S-2 PATCH pause false dari keadaan paused → reschedule dipanggil SEBELUM settings ditulis + resumeReschedule di response/audit', async () => {
    const tenantUpdateSpy = setupRouteBase({
      followUpPause: { enabled: true, reason: 'Provider gangguan', pausedAt: new Date().toISOString(), pausedBy: 'Admin' },
    });
    const auditSpy = vi.spyOn(auditService, 'logAdminAction').mockResolvedValue(undefined as any);
    const rescheduleSpy = vi.spyOn(FollowUpService.prototype, 'rescheduleOverdueAfterPause')
      .mockResolvedValue({ rescheduledCount: 2, daysCount: 1, staleCancelledCount: 3 } as any);

    const res = await app.inject({
      method: 'PATCH',
      url: '/api/admin/follow-ups/delivery-control',
      payload: { paused: false },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.data.pause).toMatchObject({ enabled: false, reason: null, pausedAt: null, pausedBy: null });
    expect(body.data.resumeReschedule).toEqual({ rescheduledCount: 2, daysCount: 1, staleCancelledCount: 3 });
    expect(rescheduleSpy).toHaveBeenCalledWith(expect.any(String));
    expect(tenantUpdateSpy).toHaveBeenCalledTimes(1);
    // Urutan wajib: reschedule backlog overdue sebelum pause dimatikan di settings.
    expect(rescheduleSpy.mock.invocationCallOrder[0]).toBeLessThan(tenantUpdateSpy.mock.invocationCallOrder[0]);
    expect(auditSpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'FOLLOWUP_PAUSE_TOGGLE',
      payload: expect.objectContaining({ paused: false, resumeReschedule: { rescheduledCount: 2, daysCount: 1, staleCancelledCount: 3 } }),
    }));
  });

  it('14. Phase 9 S-2 rescheduleOverdueAfterPause mendelegasikan ke rescheduleOverdueFollowUps (source manual)', async () => {
    vi.spyOn(prisma.tenant, 'findUnique').mockResolvedValue({ settings: { followUpQuota: { maxPerDay: 40 } }, updated_at: null } as any);
    const overdueSpy = vi.spyOn(FollowUpService.prototype, 'rescheduleOverdueFollowUps')
      .mockResolvedValue({ rescheduledCount: 3, daysCount: 2, distribution: {}, staleCancelledCount: 1 } as any);
    const result = await followUpService.rescheduleOverdueAfterPause(TENANT);
    expect(result).toEqual({ rescheduledCount: 3, daysCount: 2, staleCancelledCount: 1 });
    expect(overdueSpy).toHaveBeenCalledWith(TENANT, expect.objectContaining({ source: 'manual', maxPerDay: 40, staleCancelReason: CANCEL_REASON.PAUSE_STALE }));
    expect(CANCEL_REASON.PAUSE_STALE).toBe('Kadaluarsa: backlog melewati batas simpan saat pause manual');
  });

  it('14b. Phase 11 S-2 rescheduleOverdueAfterPause dengan staleCancelReason PROVIDER_STALE (jalur reset) meneruskan label provider', async () => {
    vi.spyOn(prisma.tenant, 'findUnique').mockResolvedValue({ settings: { followUpQuota: { maxPerDay: 40 } }, updated_at: null } as any);
    const overdueSpy = vi.spyOn(FollowUpService.prototype, 'rescheduleOverdueFollowUps')
      .mockResolvedValue({ rescheduledCount: 1, daysCount: 1, distribution: {}, staleCancelledCount: 2 } as any);
    const result = await followUpService.rescheduleOverdueAfterPause(TENANT, { staleCancelReason: CANCEL_REASON.PROVIDER_STALE });
    expect(result).toEqual({ rescheduledCount: 1, daysCount: 1, staleCancelledCount: 2 });
    expect(overdueSpy).toHaveBeenCalledWith(TENANT, expect.objectContaining({ source: 'manual', maxPerDay: 40, staleCancelReason: CANCEL_REASON.PROVIDER_STALE }));
    expect(CANCEL_REASON.PROVIDER_STALE).toBe('Kadaluarsa: backlog melewati batas simpan saat pemulihan provider');
  });

  it('15. Phase 9 reset endpoint: POST valid → reset() dipanggil + audit FOLLOWUP_PROVIDER_HEALTH_RESET, 200', async () => {
    setupRouteBase({});
    const auditSpy = vi.spyOn(auditService, 'logAdminAction').mockResolvedValue(undefined as any);
    const resetSpy = vi.spyOn(WhatsappProviderHealthService.prototype, 'reset').mockResolvedValue(undefined as any);

    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/follow-ups/delivery-control/reset',
      payload: { provider: 'WAHA', reason: 'provider pulih manual' },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).success).toBe(true);
    expect(resetSpy).toHaveBeenCalledWith(expect.any(String), 'WAHA', expect.any(String), 'provider pulih manual');
    expect(auditSpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'FOLLOWUP_PROVIDER_HEALTH_RESET',
      payload: expect.objectContaining({ provider: 'WAHA', reason: 'provider pulih manual' }),
    }));
  });

  it('16. Phase 9 reset endpoint: provider invalid / reason kosong → 400, reset tidak dipanggil', async () => {
    setupRouteBase({});
    const resetSpy = vi.spyOn(WhatsappProviderHealthService.prototype, 'reset').mockResolvedValue(undefined as any);

    const badProvider = await app.inject({
      method: 'POST',
      url: '/api/admin/follow-ups/delivery-control/reset',
      payload: { provider: 'XX', reason: 'alasan' },
    });
    expect(badProvider.statusCode).toBe(400);
    expect(JSON.parse(badProvider.body).success).toBe(false);

    const emptyReason = await app.inject({
      method: 'POST',
      url: '/api/admin/follow-ups/delivery-control/reset',
      payload: { provider: 'WABA', reason: '   ' },
    });
    expect(emptyReason.statusCode).toBe(400);
    expect(JSON.parse(emptyReason.body).success).toBe(false);
    expect(resetSpy).not.toHaveBeenCalled();
  });

  it('17. Phase 10 N-3/Phase 11 S-2+S-3 reset endpoint saat SUSPENDED: rescheduleOverdueAfterPause(PROVIDER_STALE) SEBELUM reset() + resumeReschedule di response/audit', async () => {
    setupRouteBase({});
    const auditSpy = vi.spyOn(auditService, 'logAdminAction').mockResolvedValue(undefined as any);
    const resetSpy = vi.spyOn(WhatsappProviderHealthService.prototype, 'reset').mockResolvedValue(undefined as any);
    const snapshotSpy = vi.spyOn(WhatsappProviderHealthService.prototype, 'snapshot').mockResolvedValue({
      state: 'SUSPENDED', consecutiveFailures: 2, suspendedAt: new Date(), suspendReason: '500',
      probeAllowedAt: new Date(Date.now() + 30 * 60 * 1000), cooldownMinutes: 30, lastErrorCode: '500', lastRecoveryAt: null,
    } as any);
    const rescheduleSpy = vi.spyOn(FollowUpService.prototype, 'rescheduleOverdueAfterPause')
      .mockResolvedValue({ rescheduledCount: 5, daysCount: 2, staleCancelledCount: 1 } as any);

    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/follow-ups/delivery-control/reset',
      payload: { provider: 'WAHA', reason: 'provider pulih manual' },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.data.resumeReschedule).toEqual({ rescheduledCount: 5, daysCount: 2, staleCancelledCount: 1 });
    expect(snapshotSpy).toHaveBeenCalledWith(expect.any(String), 'WAHA');
    expect(rescheduleSpy).toHaveBeenCalledWith(expect.any(String), { staleCancelReason: CANCEL_REASON.PROVIDER_STALE });
    expect(resetSpy).toHaveBeenCalledWith(expect.any(String), 'WAHA', expect.any(String), 'provider pulih manual');
    expect(rescheduleSpy.mock.invocationCallOrder[0]).toBeLessThan(resetSpy.mock.invocationCallOrder[0]);
    expect(auditSpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'FOLLOWUP_PROVIDER_HEALTH_RESET',
      payload: expect.objectContaining({ provider: 'WAHA', resumeReschedule: { rescheduledCount: 5, daysCount: 2, staleCancelledCount: 1 } }),
    }));
  });

  it('18. Phase 10 N-5 reset endpoint: reason >500 karakter → 400, reset/reschedule tidak dipanggil', async () => {
    setupRouteBase({});
    const resetSpy = vi.spyOn(WhatsappProviderHealthService.prototype, 'reset').mockResolvedValue(undefined as any);
    const rescheduleSpy = vi.spyOn(FollowUpService.prototype, 'rescheduleOverdueAfterPause')
      .mockResolvedValue({ rescheduledCount: 0, daysCount: 0, staleCancelledCount: 0 } as any);

    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/follow-ups/delivery-control/reset',
      payload: { provider: 'WAHA', reason: 'x'.repeat(501) },
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).success).toBe(false);
    expect(resetSpy).not.toHaveBeenCalled();
    expect(rescheduleSpy).not.toHaveBeenCalled();
  });

  it('19. Phase 10 N-5 reset endpoint: provider tidak sama gateway aktif tenant (WABA) → 400, reset tidak dipanggil', async () => {
    setupRouteBase({});
    const resetSpy = vi.spyOn(WhatsappProviderHealthService.prototype, 'reset').mockResolvedValue(undefined as any);
    const rescheduleSpy = vi.spyOn(FollowUpService.prototype, 'rescheduleOverdueAfterPause')
      .mockResolvedValue({ rescheduledCount: 0, daysCount: 0, staleCancelledCount: 0 } as any);
    resetGateway();
    createTestGateway({ providerType: 'WABA' } as any, TENANT);

    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/follow-ups/delivery-control/reset',
      payload: { provider: 'WAHA', reason: 'salah provider' },
    });
    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(false);
    expect(body.error).toContain('WABA');
    expect(resetSpy).not.toHaveBeenCalled();
    expect(rescheduleSpy).not.toHaveBeenCalled();
  });

  it('20. Phase 11 S-3 reset endpoint saat HEALTHY: reschedule TIDAK dipanggil, resumeReschedule null di response/audit, reset tetap jalan', async () => {
    setupRouteBase({});
    const auditSpy = vi.spyOn(auditService, 'logAdminAction').mockResolvedValue(undefined as any);
    const resetSpy = vi.spyOn(WhatsappProviderHealthService.prototype, 'reset').mockResolvedValue(undefined as any);
    const snapshotSpy = vi.spyOn(WhatsappProviderHealthService.prototype, 'snapshot').mockResolvedValue({
      state: 'HEALTHY', consecutiveFailures: 0, suspendedAt: null, suspendReason: null,
      probeAllowedAt: null, cooldownMinutes: 30, lastErrorCode: null, lastRecoveryAt: null,
    } as any);
    const rescheduleSpy = vi.spyOn(FollowUpService.prototype, 'rescheduleOverdueAfterPause')
      .mockResolvedValue({ rescheduledCount: 9, daysCount: 9, staleCancelledCount: 9 } as any);

    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/follow-ups/delivery-control/reset',
      payload: { provider: 'WAHA', reason: 'reset saat sehat' },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.data.resumeReschedule).toBeNull();
    expect(snapshotSpy).toHaveBeenCalledWith(expect.any(String), 'WAHA');
    expect(rescheduleSpy).not.toHaveBeenCalled();
    expect(resetSpy).toHaveBeenCalledWith(expect.any(String), 'WAHA', expect.any(String), 'reset saat sehat');
    expect(auditSpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'FOLLOWUP_PROVIDER_HEALTH_RESET',
      payload: expect.objectContaining({ provider: 'WAHA', resumeReschedule: null }),
    }));
  });
});
