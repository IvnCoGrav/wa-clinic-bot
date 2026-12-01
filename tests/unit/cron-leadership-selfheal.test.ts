import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  startBackgroundCrons,
  createExclusiveCronTask,
  resetCronLeadershipForTest,
  isCronLeadershipActive,
  isCronWorkersRegistered,
} from '../../src/lifecycle/background-crons';
import { clearAllIntervals } from '../../src/lifecycle/interval-registry';

/**
 * Insiden 2026-12-01: worker restart < 60 dtk (lease lama masih aktif) masuk
 * standby dan TIDAK PERNAH mencoba lagi → container "Up" tetapi seluruh cron
 * mati (zombie). Test ini mengunci perilaku self-healing:
 * standby → retry → mengambil alih → register TEPAT SEKALI, dan shutdown
 * benar-benar menghentikan timer retry.
 */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(cond: () => boolean, timeoutMs = 2000): Promise<boolean> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (cond()) return true;
    await sleep(5);
  }
  return cond();
}

describe('Cron leadership self-healing (A-002)', () => {
  beforeEach(() => {
    resetCronLeadershipForTest();
    clearAllIntervals();
  });

  afterEach(() => {
    clearAllIntervals();
    resetCronLeadershipForTest();
    vi.restoreAllMocks();
  });

  it('standby lalu berhasil mengambil alih lease → register cron tepat 1x dan retry berhenti', async () => {
    let attempts = 0;
    const lock = {
      // Gagal 2x (lease lama belum kedaluwarsa), berhasil pada percobaan ke-3.
      tryAcquireLock: vi.fn(async () => {
        attempts += 1;
        return attempts >= 3;
      }),
    };
    const registerWorkers = vi.fn();

    startBackgroundCrons({ lock, retryIntervalMs: 10, registerWorkers });

    const registered = await waitFor(() => registerWorkers.mock.calls.length === 1);
    expect(registered).toBe(true);
    expect(isCronLeadershipActive()).toBe(true);
    expect(isCronWorkersRegistered()).toBe(true);

    // Setelah leader aktif, retry timer harus berhenti: tidak ada panggilan baru.
    const callsAfterTakeover = lock.tryAcquireLock.mock.calls.length;
    await sleep(80);
    expect(lock.tryAcquireLock.mock.calls.length).toBe(callsAfterTakeover);
    expect(registerWorkers).toHaveBeenCalledTimes(1);
  });

  it('tetap standby: clearAllIntervals (shutdown) menghentikan retry tanpa registrasi cron', async () => {
    const lock = { tryAcquireLock: vi.fn(async () => false) };
    const registerWorkers = vi.fn();

    startBackgroundCrons({ lock, retryIntervalMs: 10, registerWorkers });
    expect(await waitFor(() => lock.tryAcquireLock.mock.calls.length >= 2)).toBe(true);
    expect(registerWorkers).not.toHaveBeenCalled();

    clearAllIntervals();
    const callsAtShutdown = lock.tryAcquireLock.mock.calls.length;
    await sleep(80);

    expect(lock.tryAcquireLock.mock.calls.length).toBe(callsAtShutdown);
    expect(registerWorkers).not.toHaveBeenCalled();
    expect(isCronLeadershipActive()).toBe(false);
  });

  it('lease hilang saat berjalan → cron lokal berhenti mengeksekusi (anti eksekusi ganda)', async () => {
    let lossListener: (() => void) | null = null;
    const lock = {
      tryAcquireLock: vi.fn(async () => true),
      onLeaseLost: vi.fn((listener: () => void) => {
        lossListener = listener;
      }),
    };
    const registerWorkers = vi.fn();

    startBackgroundCrons({ lock, retryIntervalMs: 60_000, registerWorkers });
    expect(await waitFor(() => registerWorkers.mock.calls.length === 1)).toBe(true);
    expect(lossListener).not.toBeNull();

    const task = vi.fn(async () => {});
    const exclusiveTask = createExclusiveCronTask('unit-lease-loss-task', task);

    await exclusiveTask();
    expect(task).toHaveBeenCalledTimes(1);

    // Simulasikan lease diambil proses lain.
    (lossListener as unknown as () => void)();

    expect(isCronLeadershipActive()).toBe(false);
    await exclusiveTask();
    expect(task).toHaveBeenCalledTimes(1); // tidak bertambah
  });
});
