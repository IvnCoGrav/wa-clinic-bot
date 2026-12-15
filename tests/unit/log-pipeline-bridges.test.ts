import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

process.env.DISABLE_REDIS = 'true';

import {
  configureLogSinkForTest,
  resetLogSinkForTest,
  getLogBuffer,
  getLogSinkStats,
  flushLogSinkSync,
} from '../../src/utils/log-sink';

describe('Log Pipeline Bridges & Guards (PR-1.2 s.d. PR-1.5)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-log-bridges-'));
    configureLogSinkForTest({
      logsDir: tmpDir,
      maxFileBytes: 1024 * 1024,
      maxTotalBytes: 4 * 1024 * 1024,
      maxQueueLines: 1000,
      allowFileWriteInTest: true,
    });
  });

  afterEach(() => {
    delete process.env.LOG_SINK_MODE;
    delete process.env.SILENT_CATCH_LOG;
    delete process.env.LOG_OFFLINE_MOCK_ERRORS;
    delete process.env.EXIT_ON_UNHANDLED_REJECTION;
    resetLogSinkForTest();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  it('PR-1.2: error Fastify yang masuk app.setErrorHandler masuk tepat 1x ke logBuffer + file dengan correlationId', async () => {
    const { buildApp } = await import('../../src/app');
    const app = buildApp();
    app.get('/__test_boom_500', async () => {
      throw new Error('ledakan-unik-500-test');
    });

    const res = await app.inject({
      method: 'GET',
      url: '/__test_boom_500',
      headers: { 'x-request-id': 'corr-fastify-500-xyz' },
    });
    expect(res.statusCode).toBe(500);
    flushLogSinkSync();

    const hits = getLogBuffer(100, 'error').filter((e) => e.msg.includes('ledakan-unik-500-test'));
    expect(hits.length).toBe(1);
    expect(hits[0].msg).toContain('corr-fastify-500-xyz');

    const files = fs.readdirSync(tmpDir).filter((f) => f.endsWith('.log'));
    expect(files.length).toBe(1);
    const diskText = fs.readFileSync(path.join(tmpDir, files[0]), 'utf8');
    expect(diskText).toContain('ledakan-unik-500-test');
    expect(diskText).toContain('corr-fastify-500-xyz');
    await app.close();
  });

  it('PR-1.3: bridge Prisma meneruskan error umum ke logSink & membedakan P2002 retry trackingCode', async () => {
    const { attachPrismaLogBridge, runWithTrackingCodeRetryContext } = await import('../../src/db/prisma-log-bridge');
    const handlers: Record<string, (e: any) => void> = {};
    const mockPrisma = {
      $on: (event: string, cb: (e: any) => void) => {
        handlers[event] = cb;
      },
    };
    attachPrismaLogBridge(mockPrisma);

    handlers.error?.({ message: 'Connection pool exhausted in test-prisma' });
    runWithTrackingCodeRetryContext(() => {
      handlers.error?.({
        message: 'Unique constraint failed on the fields: (`tenant_id`,`trackingCode`)',
      });
    });
    handlers.error?.({
      message: 'Unique constraint failed on the fields: (`tenant_id`,`phone`)',
    });

    flushLogSinkSync();
    const errs = getLogBuffer(50, 'error');
    const warns = getLogBuffer(50, 'warn');

    expect(errs.some((e) => e.msg.includes('Connection pool exhausted in test-prisma'))).toBe(true);
    expect(errs.some((e) => e.msg.includes('(`tenant_id`,`phone`)'))).toBe(true);
    expect(errs.some((e) => e.msg.includes('(`tenant_id`,`trackingCode`)'))).toBe(false);
    expect(warns.some((e) => e.msg.includes('[PRISMA P2002 RETRY]'))).toBe(true);
  });

  it('PR-1.4: process guards mencatat FATAL + flush ke disk sebelum exit pada uncaughtException & unhandledRejection', async () => {
    const { handleFatalProcessError } = await import('../../src/lifecycle/process-guards');
    const exitSpy = vi.fn();

    handleFatalProcessError('uncaughtException', new Error('fatal-uncaught-boom'), { exit: exitSpy });
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(getLogSinkStats().fatalRestarts).toBe(1);

    const files = fs.readdirSync(tmpDir).filter((f) => f.endsWith('.log'));
    const disk1 = fs.readFileSync(path.join(tmpDir, files[0]), 'utf8');
    expect(disk1).toContain('FATAL');
    expect(disk1).toContain('fatal-uncaught-boom');

    exitSpy.mockClear();
    process.env.EXIT_ON_UNHANDLED_REJECTION = 'false';
    handleFatalProcessError('unhandledRejection', new Error('fatal-unhandled-stay'), { exit: exitSpy });
    expect(exitSpy).not.toHaveBeenCalled();

    delete process.env.EXIT_ON_UNHANDLED_REJECTION;
    handleFatalProcessError('unhandledRejection', new Error('fatal-unhandled-exit'), { exit: exitSpy });
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('PR-1.5: safe-catch rate-limit fingerprint, mengabaikan mock Database offline default, dan menghormati SILENT_CATCH_LOG=off', async () => {
    const { logBestEffortError, resetSafeCatchForTest } = await import('../../src/utils/safe-catch');
    resetSafeCatchForTest();

    // Mock offline default -> skip
    logBestEffortError('test.offline', new Error('Database offline'));
    expect(getLogSinkStats().silentCatchLogged).toBe(0);

    // Rate limit: 3 pertama lolos dalam window, ke-4 dst ditahan
    for (let i = 0; i < 6; i++) {
      logBestEffortError('test.scope', new Error('timeout-ke-vendor'));
    }
    expect(getLogSinkStats().silentCatchLogged).toBe(3);

    // Rollback SILENT_CATCH_LOG=off
    process.env.SILENT_CATCH_LOG = 'off';
    logBestEffortError('test.off', new Error('should-not-log'));
    expect(getLogSinkStats().silentCatchLogged).toBe(3);
  });
});
