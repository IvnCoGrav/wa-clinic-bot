import { describe, it, expect, afterEach, vi } from 'vitest';
import { QueueService, QueuePayload } from '../../src/services/queue.service';
import { stateMachine } from '../../src/state-machine/machine';
import { customerService } from '../../src/services/customer.service';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';

/**
 * Isolasi test terhadap Redis NYATA (insiden replay 2026-12-14).
 *
 * Karena Redis lokal hidup, setiap test yang men-enqueue pesan menulis job
 * nyata ke `bull:message_queue_shard_*`. Job itu tidak pernah dikuras saat
 * test selesai dan menumpuk berbulan-bulan; ketika server dev me-resume
 * antrean, job test diproses sebagai pesan customer sungguhan.
 *
 * Kontrak baru: di NODE_ENV=test, QueueService DILARANG membuat koneksi
 * Redis kecuali di-opt-in eksplisit lewat QUEUE_TEST_REDIS=true.
 */
describe('QueueService — isolasi test terhadap Redis nyata', () => {
  afterEach(() => {
    delete process.env.QUEUE_TEST_REDIS;
  });

  it('NODE_ENV=test tanpa opt-in → TIDAK membuat koneksi Redis sama sekali', async () => {
    expect(process.env.NODE_ENV).toBe('test');
    process.env.QUEUE_TEST_REDIS = undefined;

    const svc = new QueueService();
    // Klien Redis tidak boleh dibangun; kalau dibangun, job test akan bocor
    // ke antrean bersama lagi.
    expect((svc as any).redisClient).toBeNull();
    expect(svc.isRedisEnabled()).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((svc as any).redisClient).toBeNull();
    expect(svc.isRedisEnabled()).toBe(false);

    await svc.close();
  });

  it('ADVERSARIAL: QUEUE_TEST_REDIS=true → jalur Redis tetap boleh dipakai (opt-in eksplisit)', async () => {
    process.env.QUEUE_TEST_REDIS = 'true';

    const svc = new QueueService();
    expect((svc as any).redisClient).not.toBeNull();

    await svc.close();
    await svc.forceDisconnectRedis();
    expect(svc.isRedisEnabled()).toBe(false);
  });

  it('ADVERSARIAL: job kedaluwarsa di jalur fallback memori TIDAK diproses', async () => {
    const delay = process.env.QUEUE_JOB_MAX_AGE_MS;
    process.env.QUEUE_JOB_MAX_AGE_MS = String(60 * 60 * 1000); // 1 jam
    try {
      const svc = new QueueService();
      await svc.forceDisconnectRedis();
      const internals = svc as any;
      internals.memoryQueues.clear();
      internals.memoryProcessing.clear();

      const processSpy = vi.spyOn(stateMachine, 'processMessage').mockResolvedValue(undefined as any);

      // Seed customer asli lewat service (DB offline -> memory store) agar
      // resolveFreshContext melewati jalur getCustomerById, sama seperti
      // pola tests/unit/queue.test.ts. Id palsu membuat job masuk retry.
      const expiredCustomer = await customerService.getOrCreateCustomer('628123999001', 'Expired', DEFAULT_TENANT_ID);
      const freshCustomer = await customerService.getOrCreateCustomer('628123999002', 'Fresh', DEFAULT_TENANT_ID);

      const expired: QueuePayload = {
        tenantId: DEFAULT_TENANT_ID,
        customerId: expiredCustomer.id,
        phone: '628123999001',
        incomingMessage: { id: 'expired-1', text: { body: 'halo lama' } },
        enqueuedAt: Date.now() - 3 * 24 * 60 * 60 * 1000,
      };
      const fresh: QueuePayload = {
        tenantId: DEFAULT_TENANT_ID,
        customerId: freshCustomer.id,
        phone: '628123999002',
        incomingMessage: { id: 'fresh-1', text: { body: 'halo baru' } },
        enqueuedAt: Date.now(),
      };

      await svc.enqueueMessage(expired);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(processSpy).not.toHaveBeenCalled();

      await svc.enqueueMessage(fresh);
      // Job baru boleh diproses; yang kedaluwarsa tetap dibuang.
      await vi.waitFor(
        () => {
          expect(processSpy).toHaveBeenCalledTimes(1);
        },
        { timeout: 5000, interval: 20 }
      );

      processSpy.mockRestore();
      await svc.close();
    } finally {
      if (delay === undefined) delete process.env.QUEUE_JOB_MAX_AGE_MS;
      else process.env.QUEUE_JOB_MAX_AGE_MS = delay;
    }
  });
});
