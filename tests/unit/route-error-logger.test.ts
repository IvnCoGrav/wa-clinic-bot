import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify from 'fastify';
import { getLogBuffer, resetLogSinkForTest, configureLogSinkForTest, flushLogSinkSync } from '../../src/utils/log-sink';

describe('Route Error Logger (PR-2.1)', () => {
  beforeEach(() => {
    configureLogSinkForTest({ allowFileWriteInTest: false });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetLogSinkForTest();
  });

  it('mencatat error route tanpa mengubah kontrak respons HTTP 500 existing', async () => {
    const { logRouteError } = await import('../../src/routes/shared/route-error-logger');
    const app = Fastify();
    app.get('/api/test-contract-500', async (request, reply) => {
      try {
        throw new Error('gagal-query-kontrak-test');
      } catch (err: any) {
        logRouteError(request, err, 'test.contract');
        return reply.status(500).send({ success: false, message: err?.message });
      }
    });

    const res = await app.inject({
      method: 'GET',
      url: '/api/test-contract-500',
      headers: { 'x-request-id': 'corr-route-201' },
    });

    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ success: false, message: 'gagal-query-kontrak-test' });
    flushLogSinkSync();

    const hits = getLogBuffer(50, 'error').filter((e) => e.msg.includes('gagal-query-kontrak-test'));
    expect(hits.length).toBe(1);
    expect(hits[0].msg).toContain('test.contract');
    await app.close();
  });

  it('PR-2.6 kontrak nyata: route aiHealthAdminRoutes tetap mengembalikan { success: false, error } 500 dan mencatat log', async () => {
    const { telemetryService } = await import('../../src/services/telemetry.service');
    vi.spyOn(telemetryService, 'getHealthSummary').mockImplementationOnce(() => {
      throw new Error('telemetry-boom-contract');
    });
    const { aiHealthAdminRoutes } = await import('../../src/routes/admin/ai-health.subroute');

    const app = Fastify();
    await app.register(aiHealthAdminRoutes);

    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/system/ai-health',
      headers: { 'x-request-id': 'corr-ai-health-500' },
    });

    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ success: false, error: 'telemetry-boom-contract' });
    flushLogSinkSync();

    const hits = getLogBuffer(50, 'error').filter((e) => e.msg.includes('telemetry-boom-contract'));
    expect(hits.length).toBe(1);
    expect(hits[0].msg).toContain('admin.ai-health');
    await app.close();
  });
});
