import { describe, it, expect, afterEach } from 'vitest';
import { isQueueJobStale, resolveQueueJobMaxAgeMs } from '../../src/utils/queue-job-age';

/** Default gerbang umur job (kontrak: 6 jam, selaras isJobExpired). */
const DEFAULT_QUEUE_JOB_MAX_AGE_MS = 6 * 60 * 60 * 1000;

/**
 * Gerbang umur job antrean (insiden replay 2026-12-14).
 *
 * Redis lokal menyimpan ±2.300 job sisa test berbulan-bulan. Saat WAHA
 * kembali WORKING, monitor me-resume antrean dan BullMQ mengeksekusi SEMUA
 * job lama sebagai pesan nyata: 4.160 customer sintetis masuk DB. Gerbang ini
 * memastikan job yang sudah kedaluwarsa DIBUANG, bukan dibalas ke customer.
 */
describe('queue-job-age — gerbang umur job', () => {
  const NOW = Date.parse('2026-12-14T09:00:00.000Z');
  const HOUR = 60 * 60 * 1000;

  afterEach(() => {
    delete process.env.QUEUE_JOB_MAX_AGE_MS;
  });

  it('job berumur 3 bulan (sisa test) → stale', () => {
    expect(isQueueJobStale(NOW - 90 * 24 * HOUR, { now: NOW })).toBe(true);
  });

  it('job berumur 5 menit (pesan nyata baru) → tidak stale', () => {
    expect(isQueueJobStale(NOW - 5 * 60 * 1000, { now: NOW })).toBe(false);
  });

  it('tepat di batas 6 jam → masih diproses (hanya LEBIH dari batas yang dibuang)', () => {
    expect(isQueueJobStale(NOW - DEFAULT_QUEUE_JOB_MAX_AGE_MS, { now: NOW })).toBe(false);
    expect(isQueueJobStale(NOW - DEFAULT_QUEUE_JOB_MAX_AGE_MS - 1, { now: NOW })).toBe(true);
  });

  it('ADVERSARIAL: timestamp tidak valid (0/undefined/NaN) → JANGAN buang job', () => {
    // Job tanpa metadata waktu tidak boleh dibuang: kehilangan pesan nyata
    // jauh lebih berbahaya daripada membalas satu pesan lama.
    expect(isQueueJobStale(0, { now: NOW })).toBe(false);
    expect(isQueueJobStale(undefined, { now: NOW })).toBe(false);
    expect(isQueueJobStale(null, { now: NOW })).toBe(false);
    expect(isQueueJobStale(Number.NaN, { now: NOW })).toBe(false);
    expect(isQueueJobStale(-1, { now: NOW })).toBe(false);
  });

  it('ADVERSARIAL: timestamp di masa depan (clock skew) → tidak dibuang', () => {
    expect(isQueueJobStale(NOW + HOUR, { now: NOW })).toBe(false);
  });

  it('ADVERSARIAL: ambang 0 / negatif berarti gerbang DIMATIKAN secara eksplisit', () => {
    const threeMonthsOld = NOW - 90 * 24 * HOUR;
    expect(isQueueJobStale(threeMonthsOld, { now: NOW, maxAgeMs: 0 })).toBe(false);
    expect(isQueueJobStale(threeMonthsOld, { now: NOW, maxAgeMs: -5 })).toBe(false);
  });

  it('ambang kustom dipatuhi (mis. 30 menit)', () => {
    const thirtyMin = 30 * 60 * 1000;
    expect(isQueueJobStale(NOW - 31 * 60 * 1000, { now: NOW, maxAgeMs: thirtyMin })).toBe(true);
    expect(isQueueJobStale(NOW - 29 * 60 * 1000, { now: NOW, maxAgeMs: thirtyMin })).toBe(false);
  });

  it('env QUEUE_JOB_MAX_AGE_MS valid → dipakai', () => {
    process.env.QUEUE_JOB_MAX_AGE_MS = String(HOUR);
    expect(resolveQueueJobMaxAgeMs()).toBe(HOUR);
  });

  it('ADVERSARIAL: env tidak valid / negatif → jatuh ke default 6 jam (bukan 0 yang mematikan gerbang)', () => {
    expect(resolveQueueJobMaxAgeMs({} as NodeJS.ProcessEnv)).toBe(DEFAULT_QUEUE_JOB_MAX_AGE_MS);
    process.env.QUEUE_JOB_MAX_AGE_MS = 'abc';
    expect(resolveQueueJobMaxAgeMs()).toBe(DEFAULT_QUEUE_JOB_MAX_AGE_MS);
    process.env.QUEUE_JOB_MAX_AGE_MS = '-1000';
    expect(resolveQueueJobMaxAgeMs()).toBe(DEFAULT_QUEUE_JOB_MAX_AGE_MS);
    process.env.QUEUE_JOB_MAX_AGE_MS = 'NaN';
    expect(resolveQueueJobMaxAgeMs()).toBe(DEFAULT_QUEUE_JOB_MAX_AGE_MS);
  });

  it('env QUEUE_JOB_MAX_AGE_MS=0 → gerbang dimatikan sesuai permintaan eksplisit operator', () => {
    process.env.QUEUE_JOB_MAX_AGE_MS = '0';
    expect(resolveQueueJobMaxAgeMs()).toBe(0);
  });
});
