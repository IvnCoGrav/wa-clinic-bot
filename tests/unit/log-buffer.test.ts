import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  installLogBuffer,
  getLogBuffer,
  getLogBufferStats,
  getLogPipelineStats,
  isLogBufferInstalled,
  configureLogBufferForTest,
  resetLogBufferForTest,
  flushLogSinkSync,
} from '../../src/utils/log-buffer';

describe('Log Buffer (utils/log-buffer)', () => {
  let tmpDir: string;

  beforeEach(() => {
    installLogBuffer();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-log-buffer-test-'));
  });

  afterEach(() => {
    resetLogBufferForTest();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  it('menangkap console.log / warn / error', () => {
    console.log('hello-debug');
    console.warn('careful-debug');
    console.error('boom-debug');
    const entries = getLogBuffer(50, 'all');
    expect(entries.some((e) => e.level === 'log' && e.msg.includes('hello-debug'))).toBe(true);
    expect(entries.some((e) => e.level === 'warn' && e.msg.includes('careful-debug'))).toBe(true);
    expect(entries.some((e) => e.level === 'error' && e.msg.includes('boom-debug'))).toBe(true);
  });

  it('objek & Error diserialize aman', () => {
    console.log('obj-debug', { a: 1, b: 'x' }, new Error('kaboom-debug'));
    const hit = getLogBuffer(50, 'all').find((e) => e.msg.includes('obj-debug'));
    expect(hit).toBeTruthy();
    expect(hit!.msg).toContain('kaboom-debug');
    expect(hit!.msg).toContain('a');
  });

  it('filter level bekerja (terbaru duluan)', () => {
    console.error('only-error-xyz');
    const errs = getLogBuffer(10, 'error');
    expect(errs[0].level).toBe('error');
    const logs = getLogBuffer(10, 'log');
    expect(logs.some((e) => e.msg.includes('only-error-xyz'))).toBe(false);
  });

  it('stats menghitung per level', () => {
    console.log('stats-a-debug');
    console.warn('stats-b-debug');
    const s = getLogBufferStats();
    expect(s.log).toBeGreaterThan(0);
    expect(s.warn).toBeGreaterThan(0);
  });

  it('installed true setelah install, idempoten', () => {
    expect(isLogBufferInstalled()).toBe(true);
  });

  it('PR-0.1: rotasi ukuran file & rollover app-YYYY-MM-DD.N.log tidak melebihi batas per file', () => {
    configureLogBufferForTest({
      logsDir: tmpDir,
      maxFileBytes: 4096,
      maxTotalBytes: 1024 * 1024,
      maxQueueLines: 15000,
      allowFileWriteInTest: true,
    });

    for (let i = 0; i < 400; i++) {
      console.log(`rotasi-entry-${i}-` + 'x'.repeat(80));
    }
    flushLogSinkSync();

    const files = fs.readdirSync(tmpDir).filter((f) => f.startsWith('app-') && f.endsWith('.log'));
    expect(files.length).toBeGreaterThan(1);
    expect(files.some((f) => /\.\d+\.log$/.test(f))).toBe(true);
    for (const f of files) {
      const size = fs.statSync(path.join(tmpDir, f)).size;
      expect(size).toBeLessThanOrEqual(4096);
    }
  });

  it('PR-0.1: menuliskan 10.000 baris menjaga total direktori <= maxTotalBytes dan file <= maxFileBytes', () => {
    configureLogBufferForTest({
      logsDir: tmpDir,
      maxFileBytes: 32 * 1024,
      maxTotalBytes: 160 * 1024,
      maxQueueLines: 12000,
      allowFileWriteInTest: true,
    });

    for (let i = 0; i < 10000; i++) {
      console.log(`bulk-entry-${i}-payload`);
    }
    flushLogSinkSync();

    const files = fs.readdirSync(tmpDir).filter((f) => f.startsWith('app-') && f.endsWith('.log'));
    const totalBytes = files.reduce((sum, f) => sum + fs.statSync(path.join(tmpDir, f)).size, 0);
    expect(files.length).toBeGreaterThanOrEqual(1);
    for (const f of files) {
      expect(fs.statSync(path.join(tmpDir, f)).size).toBeLessThanOrEqual(32 * 1024);
    }
    expect(totalBytes).toBeLessThanOrEqual(160 * 1024);
  });

  it('PR-0.1: queue cap membuang baris tertua dan menaikkan logDropped counter', () => {
    configureLogBufferForTest({
      logsDir: tmpDir,
      maxFileBytes: 1024 * 1024,
      maxTotalBytes: 2 * 1024 * 1024,
      maxQueueLines: 10,
      allowFileWriteInTest: true,
    });

    for (let i = 0; i < 18; i++) {
      console.log(`drop-test-${i}`);
    }
    const statsBeforeFlush = getLogPipelineStats();
    expect(statsBeforeFlush.logDropped).toBe(8);
    expect(statsBeforeFlush.queueLength).toBe(10);

    flushLogSinkSync();
    const statsAfterFlush = getLogPipelineStats();
    expect(statsAfterFlush.queueLength).toBe(0);

    const files = fs.readdirSync(tmpDir).filter((f) => f.endsWith('.log'));
    const content = fs.readFileSync(path.join(tmpDir, files[0]), 'utf8');
    expect(content).not.toContain('drop-test-0"');
    expect(content).toContain('drop-test-17');
  });

  it('PR-0.1: kegagalan tulis disk tidak melempar exception dan menaikkan logWriteFailures', () => {
    // Buat file biasa dengan nama logsDir agar mkdir/appendFile gagal deterministik
    const blockingFile = path.join(tmpDir, 'not-a-dir');
    fs.writeFileSync(blockingFile, 'blocker');

    configureLogBufferForTest({
      logsDir: blockingFile,
      maxFileBytes: 4096,
      maxTotalBytes: 8192,
      maxQueueLines: 100,
      allowFileWriteInTest: true,
    });

    expect(() => {
      console.error('disk-fail-probe');
      flushLogSinkSync();
    }).not.toThrow();

    const stats = getLogPipelineStats();
    expect(stats.logWriteFailures).toBeGreaterThan(0);
  });
});
