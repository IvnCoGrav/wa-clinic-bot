import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  appendLog,
  flushLogSinkSync,
  getLogBuffer,
  getLogSinkStats,
  incrementLogMetric,
  redactSecretsAndPii,
  configureLogSinkForTest,
  resetLogSinkForTest,
} from '../../src/utils/log-sink';
import { logBestEffortError, resetSafeCatchForTest } from '../../src/utils/safe-catch';
import { contextStorage } from '../../src/utils/context';

describe('Log Sink (PR-1.1)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-log-sink-'));
    configureLogSinkForTest({
      logsDir: tmpDir,
      maxFileBytes: 1024 * 1024,
      maxTotalBytes: 4 * 1024 * 1024,
      maxQueueLines: 1000,
      allowFileWriteInTest: true,
    });
  });

  afterEach(() => {
    resetLogSinkForTest();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  it('meredaksi Bearer token, sk-* key, URL DB berpassword, query param sensitif, cookie, dan nomor HP', () => {
    const raw =
      'Auth Bearer secret-jwt-123 key=sk-proj-abcdef123456 url=postgres://admin:rahasiaPass@db.internal:5432/prod?token=tok999&ok=1 password=mypassword12 Cookie: session=xyz987 phone=6281234567890';
    const clean = redactSecretsAndPii(raw);
    expect(clean).not.toContain('secret-jwt-123');
    expect(clean).not.toContain('sk-proj-abcdef123456');
    expect(clean).not.toContain('rahasiaPass');
    expect(clean).not.toContain('tok999');
    expect(clean).not.toContain('mypassword123');
    expect(clean).not.toContain('xyz987');
    expect(clean).not.toContain('6281234567890');
    expect(clean).toContain('[REDACTED_SECRET]');
    expect(clean).toContain('ok=1');
    expect(clean).toContain('628***');
  });

  it('menyertakan correlationId otomatis dari AsyncLocalStorage ke ring buffer dan file disk', () => {
    contextStorage.run({ correlationId: 'corr-pr11-abc' }, () => {
      appendLog('error', 'sample-sink-error', { source: 'test' });
    });
    flushLogSinkSync();

    const entries = getLogBuffer(20, 'error');
    const hit = entries.find((e) => e.msg.includes('sample-sink-error'));
    expect(hit).toBeTruthy();
    expect(hit!.msg).toContain('corr-pr11-abc');

    const files = fs.readdirSync(tmpDir).filter((f) => f.endsWith('.log'));
    expect(files.length).toBe(1);
    const content = fs.readFileSync(path.join(tmpDir, files[0]), 'utf8');
    expect(content).toContain('corr-pr11-abc');
    expect(content).toContain('sample-sink-error');
  });

  it('melacak metrik counter log pipeline (silentCatchLogged, cronFailures, trackingFallback, redisTransitionErrors, fatalRestarts)', () => {
    incrementLogMetric('silentCatchLogged');
    incrementLogMetric('cronFailures', 2);
    incrementLogMetric('trackingFallback');
    incrementLogMetric('redisTransitionErrors');
    incrementLogMetric('fatalRestarts');

    const stats = getLogSinkStats();
    expect(stats.silentCatchLogged).toBe(1);
    expect(stats.cronFailures).toBe(2);
    expect(stats.trackingFallback).toBe(1);
    expect(stats.redisTransitionErrors).toBe(1);
    expect(stats.fatalRestarts).toBe(1);
  });

  it('Fase 6 Soak: 10.000 error berulang ditahan (3x burst) lalu melaporkan suppressedLast5m setelah >5 menit', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-02T10:00:00.000Z'));
      resetSafeCatchForTest();

      const err = new Error('Redis socket hang up');
      for (let i = 0; i < 10_000; i++) {
        logBestEffortError('soak.redis', err);
      }
      flushLogSinkSync();

      expect(getLogSinkStats().silentCatchLogged).toBe(3);

      // Maju >5 menit dan kirim 1 error lagi -> wajib menyertakan suppressedLast5m=9997
      vi.setSystemTime(new Date('2026-12-02T10:06:00.000Z'));
      logBestEffortError('soak.redis', err);
      flushLogSinkSync();

      expect(getLogSinkStats().silentCatchLogged).toBe(4);
      const logs = getLogBuffer(20, 'warn').filter((e) => e.msg.includes('soak.redis'));
      const latest = logs[0];
      expect(latest.msg).toContain('suppressedLast5m');
      expect(latest.msg).toContain('9997');
    } finally {
      vi.useRealTimers();
      resetSafeCatchForTest();
    }
  });

  it('Fase 6 Disk-Full: gagal tulis disk tidak membuat proses crash dan menaikkan logWriteFailures', () => {
    const appendSpy = vi.spyOn(fs, 'appendFileSync').mockImplementation(() => {
      const err: any = new Error('ENOSPC: no space left on device');
      err.code = 'ENOSPC';
      throw err;
    });

    expect(() => {
      appendLog('error', 'disk-full-probe-1');
      appendLog('error', 'disk-full-probe-2');
      flushLogSinkSync();
    }).not.toThrow();

    expect(appendSpy).toHaveBeenCalled();
    expect(getLogSinkStats().logWriteFailures).toBeGreaterThanOrEqual(1);
    appendSpy.mockRestore();
  });
});
