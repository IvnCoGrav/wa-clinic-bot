import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { installLogBuffer } from '../../src/utils/log-buffer';
import {
  configureLogSinkForTest,
  resetLogSinkForTest,
  getLogBuffer,
  getLogSinkStats,
  flushLogSinkSync,
} from '../../src/utils/log-sink';
import { resetSafeCatchForTest } from '../../src/utils/safe-catch';

describe('Fase 3 — Jalur Kritis Observability (PR-3.1 s.d. PR-3.6)', () => {
  beforeEach(() => {
    installLogBuffer();
    process.env.DISABLE_REDIS = 'true';
    process.env.LOG_OFFLINE_MOCK_ERRORS = 'true';
    configureLogSinkForTest({ allowFileWriteInTest: false });
    resetSafeCatchForTest();
  });

  afterEach(() => {
    delete process.env.LOG_OFFLINE_MOCK_ERRORS;
    vi.restoreAllMocks();
    resetLogSinkForTest();
  });

  it('PR-3.1: turnRepository.persistInbound idempoten (upsert tenant+provider+inboundMessageId) dan throw saat throwOnError=true', async () => {
    const { prisma } = await import('../../src/db/client');
    const { turnRepository } = await import('../../src/repositories/turn.repository');

    const updateManySpy = vi.spyOn((prisma as any).inboundTurn, 'updateMany').mockResolvedValue({ count: 0 });
    const upsertSpy = vi.spyOn((prisma as any).inboundTurn, 'upsert').mockResolvedValue({});

    await turnRepository.persistInbound({
      tenantId: 't-waba',
      provider: 'WABA',
      inboundMessageId: 'wamid-123',
      throwOnError: true,
    });
    expect(updateManySpy).toHaveBeenCalledTimes(1);
    expect(upsertSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          tenant_id_provider_inbound_message_id: {
            tenant_id: 't-waba',
            provider: 'WABA',
            inbound_message_id: 'wamid-123',
          },
        },
      })
    );

    upsertSpy.mockRejectedValueOnce(new Error('db-write-down'));
    await expect(
      turnRepository.persistInbound({
        tenantId: 't-waba',
        provider: 'WABA',
        inboundMessageId: 'wamid-124',
        throwOnError: true,
      })
    ).rejects.toThrow('db-write-down');
  });

  it('PR-3.3: ad-watchdog gagal tercatat sebagai FAILED di cron-health + naikkan cronFailures counter', async () => {
    const { registerCronWorkers, resetCronLeadershipForTest, resetInFlightCronTasks } = await import(
      '../../src/lifecycle/background-crons'
    );
    const { getCronHealthSnapshot, resetCronHealth } = await import('../../src/lifecycle/cron-health');
    const { adWatchdogService } = await import('../../src/services/ad-watchdog.service');
    const mediaSvc = await import('../../src/services/media.service');

    resetCronLeadershipForTest();
    resetInFlightCronTasks();
    resetCronHealth();

    vi.spyOn(mediaSvc, 'getAllTenantIds').mockResolvedValue(['default-tenant']);
    vi.spyOn(adWatchdogService, 'checkAndNotify').mockRejectedValueOnce(new Error('watchdog-query-boom'));

    // Jalankan callback exclusive cron task ad-watchdog via createExclusiveCronTask langsung
    const { createExclusiveCronTask } = await import('../../src/lifecycle/background-crons');
    const { runAdWatchdogCycle } = await import('../../src/lifecycle/background-crons');
    const task = createExclusiveCronTask('ad-watchdog', () => runAdWatchdogCycle());
    await task();

    const snap = getCronHealthSnapshot();
    const job = snap.jobs.find((j) => j.name === 'ad-watchdog');
    expect(job?.lastStatus).toBe('FAILED');
    expect(job?.consecutiveFailures).toBe(1);
    expect(getLogSinkStats().cronFailures).toBeGreaterThanOrEqual(1);
    void registerCronWorkers;
  });

  it('PR-3.4: distributed-kv Redis error mencatat log saat transisi sehat->error (cooldown anti-banjir) dan naikkan redisTransitionErrors', async () => {
    const { DistributedKv } = await import('../../src/utils/distributed-kv');
    const listeners: Record<string, (err?: any) => void> = {};
    const fakeRedis: any = {
      status: 'ready',
      on: (ev: string, cb: (err?: any) => void) => {
        listeners[ev] = cb;
      },
      connect: vi.fn().mockResolvedValue(undefined),
      get: vi.fn().mockResolvedValue('1'),
      set: vi.fn().mockResolvedValue('OK'),
      del: vi.fn().mockResolvedValue(1),
      quit: vi.fn().mockResolvedValue('OK'),
    };

    const kv = new DistributedKv({ redisFactory: () => fakeRedis });
    await kv.get('probe-key'); // triggers ensureRedis + healthy=true

    listeners.error?.(new Error('ECONNREFUSED 6379'));
    listeners.error?.(new Error('ECONNREFUSED 6379'));
    listeners.error?.(new Error('ECONNREFUSED 6379'));
    flushLogSinkSync();

    expect(getLogSinkStats().redisTransitionErrors).toBe(1);
    const logs = getLogBuffer(50, 'error').filter((e) => e.msg.includes('ECONNREFUSED 6379'));
    expect(logs.length).toBe(1);
  });

  it('PR-3.5: generateTrackingCode mencatat log ringkas retry/eskalasi & trackingFallback saat DB error', async () => {
    const { generateTrackingCode, trackingRoutes } = await import('../../src/routes/tracking.route');
    const Fastify = (await import('fastify')).default;
    const { prisma } = await import('../../src/db/client');

    const p2002 = Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
    const mockDb: any = {
      adClick: {
        create: vi
          .fn()
          .mockRejectedValueOnce(p2002)
          .mockRejectedValueOnce(p2002)
          .mockResolvedValueOnce({ id: 'ac-1', trackingCode: 'ab' }),
      },
    };

    const res = await generateTrackingCode({ tenant_id: 'default-tenant' }, mockDb);
    expect(res.trackingCode).toHaveLength(2);
    flushLogSinkSync();
    const retryLogs = getLogBuffer(50, 'info').filter((e) => e.msg.includes('[TRACKING]') && e.msg.includes('retry=2'));
    expect(retryLogs.length).toBe(1);

    // Fallback memory saat DB offline pada POST /api/tracking/click
    process.env.TRACKING_API_KEY = 'test-tracking-key-35';
    vi.spyOn(prisma.adClick, 'create').mockRejectedValue(new Error('db-connection-reset'));
    const app = Fastify();
    await app.register(trackingRoutes);
    const clickRes = await app.inject({
      method: 'POST',
      url: '/api/tracking/click',
      headers: { 'x-tracking-api-key': 'test-tracking-key-35' },
      payload: { tenantId: 'default-tenant' },
    });
    expect(clickRes.statusCode).toBe(200);
    expect(getLogSinkStats().trackingFallback).toBe(1);
    const fbLogs = getLogBuffer(50, 'error').filter((e) => e.msg.includes('[TRACKING FALLBACK]'));
    expect(fbLogs.length).toBe(1);
    await app.close();
  });

  it('PR-3.1b: WABA webhook fail-closed di NODE_ENV=production saat persistInbound gagal, lalu Meta retry tetap idempoten', async () => {
    const crypto = await import('node:crypto');
    const Fastify = (await import('fastify')).default;
    const { wabaWebhookRoutes } = await import('../../src/routes/waba-webhook.route');
    const { wabaTenantService } = await import('../../src/services/waba-tenant.service');
    const { customerService } = await import('../../src/services/customer.service');
    const { conversationService } = await import('../../src/services/conversation.service');
    const { messageService } = await import('../../src/services/message.service');
    const { queueService } = await import('../../src/services/queue.service');
    const { burstCoalesceService } = await import('../../src/services/burst-coalesce.service');
    const { turnRepository } = await import('../../src/repositories/turn.repository');
    const { AiEligibilityConfigService } = await import('../../src/config/ai-eligibility-config');
    const { AiCustomerScope } = await import('@prisma/client');

    const prevNodeEnv = process.env.NODE_ENV;
    const prevSecret = process.env.WABA_APP_SECRET;
    const prevBurst = process.env.BURST_COALESCE_MS;

    const app = Fastify();
    await app.register(wabaWebhookRoutes);

    try {
      process.env.NODE_ENV = 'production';
      process.env.WABA_APP_SECRET = 'waba-fc-secret';
      process.env.BURST_COALESCE_MS = '0';

      await AiEligibilityConfigService.saveConfig('tenant-waba-fc', {
        ai_customer_scope: AiCustomerScope.ALL,
        ai_scope_cutoff_at: new Date(0),
      });

      vi.spyOn(wabaTenantService, 'resolveTenantByPhoneNumberId').mockResolvedValue('tenant-waba-fc');
      vi.spyOn(customerService, 'getCustomerByPhone').mockResolvedValue(null);
      vi.spyOn(customerService, 'getOrCreateCustomer').mockResolvedValue({
        id: 'cust-fc-1',
        phone: '6281234567890',
        status: 'active',
      } as any);
      vi.spyOn(conversationService, 'getOrCreateConversation').mockResolvedValue({
        id: 'conv-fc-1',
        is_human_handling: false,
        is_escalated: false,
      } as any);
      vi.spyOn(conversationService, 'updateLastCustomerMessageAt').mockResolvedValue(undefined as any);
      vi.spyOn(conversationService, 'checkAndApplyAutoRelease').mockImplementation((c: any) => ({
        released: false,
        updatedConversation: c,
      }));
      vi.spyOn(burstCoalesceService, 'maybeCoalesce').mockResolvedValue({ handled: false });
      const enqueueSpy = vi.spyOn(queueService, 'enqueueMessage').mockResolvedValue(undefined as any);
      const claimSpy = vi.spyOn(messageService, 'claimMessageId');

      const persistSpy = vi
        .spyOn(turnRepository, 'persistInbound')
        .mockRejectedValueOnce(new Error('persist-inbound-db-down'))
        .mockResolvedValueOnce(undefined);

      const rawPayload = JSON.stringify({
        object: 'whatsapp_business_account',
        entry: [
          {
            changes: [
              {
                value: {
                  metadata: { phone_number_id: 'pn-fc-1' },
                  contacts: [{ wa_id: '6281234567890', profile: { name: 'Bunda FC' } }],
                  messages: [
                    {
                      from: '6281234567890',
                      id: 'wamid-fc-1',
                      timestamp: String(Math.floor(Date.now() / 1000)),
                      type: 'text',
                      text: { body: 'Halo kak mau tanya' },
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      const sig = `sha256=${crypto.createHmac('sha256', 'waba-fc-secret').update(rawPayload).digest('hex')}`;

      const failRes = await app.inject({
        method: 'POST',
        url: '/api/webhook/waba',
        payload: rawPayload,
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig },
      });

      expect(failRes.statusCode).toBe(500);
      expect(enqueueSpy).not.toHaveBeenCalled();
      expect(claimSpy).not.toHaveBeenCalled();
      expect(persistSpy).toHaveBeenCalledWith(
        expect.objectContaining({ provider: 'WABA', inboundMessageId: 'wamid-fc-1', throwOnError: true })
      );
      flushLogSinkSync();
      const errLogs = getLogBuffer(50, 'error').filter((e) => e.msg.includes('waba.persist_inbound'));
      expect(errLogs.length).toBeGreaterThanOrEqual(1);

      // Meta retry setelah DB pulih → sukses 200, idempotent turnId, messageId diklaim
      const retryRes = await app.inject({
        method: 'POST',
        url: '/api/webhook/waba',
        payload: rawPayload,
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig },
      });
      expect(retryRes.statusCode).toBe(200);
      expect(enqueueSpy).toHaveBeenCalledTimes(1);
      expect(claimSpy).toHaveBeenCalledWith('wamid-fc-1', 'tenant-waba-fc');
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevSecret === undefined) delete process.env.WABA_APP_SECRET;
      else process.env.WABA_APP_SECRET = prevSecret;
      if (prevBurst === undefined) delete process.env.BURST_COALESCE_MS;
      else process.env.BURST_COALESCE_MS = prevBurst;
      await app.close();
    }
  });

  it('PR-3.6: reservationCoreService.saveReservation mencatat logBestEffortError saat syncReservationItems gagal', async () => {
    const { prisma } = await import('../../src/db/client');
    const { reservationCoreService } = await import('../../src/services/reservation-core.service');
    const { reservationLifecycleService } = await import('../../src/services/reservation-lifecycle.service');

    vi.spyOn(prisma, '$transaction').mockImplementation(async (fn: any) =>
      fn({ ...(prisma as any), $executeRaw: vi.fn().mockResolvedValue(1) })
    );
    vi.spyOn(prisma.staff, 'count').mockResolvedValue(3);
    vi.spyOn(prisma.reservation, 'findMany').mockResolvedValue([]);
    vi.spyOn(prisma.reservation, 'findFirst').mockResolvedValue(null);
    vi.spyOn(prisma.reservation, 'count').mockResolvedValue(0);
    vi.spyOn(prisma.reservation, 'create').mockResolvedValue({
      id: 'res-log-1',
      tenant_id: 'default-tenant',
      customer_id: 'cust-log-1',
      treatment_detail: 'Baby Massage',
      treatment_category: 'BABY',
      booking_date: new Date('2027-01-15T03:00:00.000Z'),
      status: 'confirmed',
      raw_text: '',
    } as any);
    vi.spyOn((prisma as any).reservationItem, 'deleteMany').mockResolvedValue({ count: 0 });
    vi.spyOn((prisma as any).reservationItem, 'createMany').mockRejectedValue(new Error('items-fk-error'));
    vi.spyOn(reservationLifecycleService, 'onReservationCreated').mockResolvedValue(undefined as any);

    const out = await reservationCoreService.saveReservation({
      tenantId: 'default-tenant',
      customerId: 'cust-log-1',
      bookingDate: new Date('2027-01-15T03:00:00.000Z'),
      treatmentDetail: 'Baby Massage',
      treatmentCategory: 'BABY',
      source: 'ADMIN_PANEL',
      force: true,
    });

    expect(out.reservation.id).toBe('res-log-1');
    flushLogSinkSync();
    const syncLogs = getLogBuffer(50, 'warn').filter((e) => e.msg.includes('reservation.sync_items'));
    expect(syncLogs.length).toBe(1);
    expect(syncLogs[0].msg).toContain('items-fk-error');
  });
});
