import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { prisma } from '../../src/db/client';
import {
  getCronRunnerLivenessAsync,
  recordCronRunnerHeartbeat,
  recordCronStart,
  recordCronSuccess,
  reconcileStaleHeartbeatsOnLeaderBoot,
  resetCronHealth,
  RUNNER_HEARTBEAT_JOB,
} from '../../src/lifecycle/cron-health';

/**
 * Insiden 2026-12-01 (/ready 503 persisten):
 * 1. Baris heartbeat "in-flight" milik proses yang mati membuat job dianggap
 *    stuck selamanya — rekonsiliasi WAJIB menulis `last_finished_at`, bukan
 *    hanya `last_status`.
 * 2. Worker zombie (hidup tanpa lease) tidak pernah menulis denyut liveness,
 *    sehingga /ready harus bisa membedakan "leader hidup" dari "baris job lama
 *    yang kebetulan SUCCESS".
 * 3. Upsert start/success yang fire-and-forget bisa commit tidak berurutan.
 */

const flush = async () => {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};

describe('Cron heartbeat: rekonsiliasi, liveness, dan urutan tulis', () => {
  beforeEach(() => {
    resetCronHealth();
  });

  afterEach(() => {
    delete process.env.CRON_RUNNER_STALE_MS;
    resetCronHealth();
    vi.restoreAllMocks();
  });

  it('rekonsiliasi menulis last_finished_at + FAILED untuk heartbeat in-flight (bukan hanya status)', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 2 });
    (prisma as any).cronJobHeartbeat = { updateMany, create: vi.fn(), upsert: vi.fn() };

    const reconciled = await reconcileStaleHeartbeatsOnLeaderBoot();

    expect(reconciled).toBe(2);
    expect(updateMany).toHaveBeenCalledTimes(1);
    const arg = updateMany.mock.calls[0][0];
    // Hanya baris yang benar-benar pernah mulai, dan bukan baris virtual leader.
    expect(arg.where).toMatchObject({
      job_name: { not: RUNNER_HEARTBEAT_JOB },
      last_status: null,
      last_started_at: { not: null },
    });
    // Kunci perbaikan: last_finished_at harus diisi agar deteksi "stuck" hilang.
    expect(arg.data.last_status).toBe('FAILED');
    expect(arg.data.last_finished_at).toBeInstanceOf(Date);
    expect(arg.data.last_error).toContain('Interrupted');
    expect(arg.data.consecutive_failures).toEqual({ increment: 1 });
  });

  it('rekonsiliasi tidak melempar saat DB offline', async () => {
    (prisma as any).cronJobHeartbeat = {
      updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
    };
    await expect(reconcileStaleHeartbeatsOnLeaderBoot()).resolves.toBe(0);
  });

  it('liveness: denyut leader segar → leader hidup', async () => {
    process.env.CRON_RUNNER_STALE_MS = '60000';
    (prisma as any).cronJobHeartbeat = {
      findUnique: vi.fn().mockResolvedValue({
        job_name: RUNNER_HEARTBEAT_JOB,
        last_started_at: new Date(Date.now() - 5_000),
        last_finished_at: new Date(Date.now() - 2_000),
      }),
    };

    const liveness = await getCronRunnerLivenessAsync();
    expect(liveness.leader).toBe(true);
    expect(liveness.reason).toBe('LEADER_ALIVE');
  });

  it('liveness: denyut leader basi (worker zombie) → leader mati', async () => {
    process.env.CRON_RUNNER_STALE_MS = '60000';
    (prisma as any).cronJobHeartbeat = {
      findUnique: vi.fn().mockResolvedValue({
        job_name: RUNNER_HEARTBEAT_JOB,
        last_started_at: new Date(Date.now() - 60 * 60_000),
        last_finished_at: new Date(Date.now() - 60 * 60_000),
      }),
    };

    const liveness = await getCronRunnerLivenessAsync();
    expect(liveness.leader).toBe(false);
    expect(liveness.reason).toBe('LEADER_HEARTBEAT_STALE');
  });

  it('liveness: belum ada denyut / delegate tidak mendukung → null (jangan 503 palsu)', async () => {
    (prisma as any).cronJobHeartbeat = { findUnique: vi.fn().mockResolvedValue(null) };
    expect((await getCronRunnerLivenessAsync()).leader).toBeNull();

    (prisma as any).cronJobHeartbeat = { findMany: vi.fn() };
    const unsupported = await getCronRunnerLivenessAsync();
    expect(unsupported.leader).toBeNull();
    expect(unsupported.reason).toBe('LIVENESS_UNSUPPORTED');
  });

  it('tulis heartbeat diantrekan per job: start dicatat sebelum success, guard monotonik dipakai', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const create = vi.fn();
    (prisma as any).cronJobHeartbeat = { updateMany, create, upsert: vi.fn() };

    recordCronStart('job-order');
    recordCronSuccess('job-order', 12);
    await flush();

    expect(updateMany).toHaveBeenCalledTimes(2);
    const startCall = updateMany.mock.invocationCallOrder[0];
    const successCall = updateMany.mock.invocationCallOrder[1];
    expect(startCall).toBeLessThan(successCall);

    expect(updateMany.mock.calls[0][0].data.last_status).toBeNull();
    expect(updateMany.mock.calls[1][0].data.last_status).toBe('SUCCESS');
    // Guard monotonik: hanya menimpa baris yang started_at-nya lebih lama/null.
    expect(updateMany.mock.calls[1][0].where.OR).toEqual([
      { last_started_at: null },
      { last_started_at: { lte: expect.any(Date) } },
    ]);
    // updateMany berhasil → tidak perlu create (menghindari tabrakan P2002).
    expect(create).not.toHaveBeenCalled();
  });

  it('heartbeat leader virtual memakai delegate yang sama tanpa masuk registry job', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    (prisma as any).cronJobHeartbeat = { updateMany, create: vi.fn(), upsert: vi.fn() };

    recordCronRunnerHeartbeat();
    await flush();

    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany.mock.calls[0][0].where.job_name).toBe(RUNNER_HEARTBEAT_JOB);
    // Snapshot job publik tidak boleh menampilkan baris virtual.
    const { getCronHealthSnapshot } = await import('../../src/lifecycle/cron-health');
    expect(getCronHealthSnapshot().jobs.map((j) => j.name)).not.toContain(RUNNER_HEARTBEAT_JOB);
  });
});
