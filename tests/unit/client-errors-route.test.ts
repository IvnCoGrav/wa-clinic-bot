import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Fastify from 'fastify';
import { getLogBuffer, resetLogSinkForTest, configureLogSinkForTest, flushLogSinkSync } from '../../src/utils/log-sink';

describe('Client Errors Endpoint & Health Log Counters (PR-1.6)', () => {
  beforeEach(() => {
    configureLogSinkForTest({ allowFileWriteInTest: false });
  });

  afterEach(() => {
    resetLogSinkForTest();
  });

  it('menerima batch client error tervalidasi, meneruskan ke logSink dengan redaksi PII/secret, dan menolak payload kosong', async () => {
    const { registerClientErrorRoute } = await import('../../src/routes/shared/client-errors.route');
    const app = Fastify();
    registerClientErrorRoute(app, '/api/admin/client-errors');

    const badRes = await app.inject({
      method: 'POST',
      url: '/api/admin/client-errors',
      payload: { errors: [] },
    });
    expect(badRes.statusCode).toBe(400);

    const okRes = await app.inject({
      method: 'POST',
      url: '/api/admin/client-errors',
      headers: { 'x-request-id': 'corr-fe-101' },
      payload: {
        errors: [
          {
            message: 'TypeError: Cannot read properties of undefined Bearer secret-fe-token phone=6281234567890',
            stack: 'TypeError: boom\n    at StaffToday.tsx:42',
            route: '/admin/reservations',
            buildVersion: 'v1.16.0',
            kind: 'unhandledrejection',
          },
        ],
      },
    });
    expect(okRes.statusCode).toBe(202);
    flushLogSinkSync();

    const hits = getLogBuffer(50, 'error').filter((e) => e.msg.includes('[CLIENT_ERROR]'));
    expect(hits.length).toBe(1);
    expect(hits[0].msg).toContain('/admin/reservations');
    expect(hits[0].msg).not.toContain('secret-fe-token');
    expect(hits[0].msg).not.toContain('6281234567890');
    await app.close();
  });
});
