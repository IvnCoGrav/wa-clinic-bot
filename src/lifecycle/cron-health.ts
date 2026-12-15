import { logBestEffortError } from '../utils/safe-catch';
/**
 * cron-health.ts — Status & alert kegagalan background cron (K-005).
 *
 * Masalah yang diselesaikan:
 * - Sebelumnya kegagalan cron hanya `console.error`, tidak pernah menjadi status
 *   yang bisa diperiksa operator maupun alert.
 * - "Hijau" hanya berarti proses hidup; cron bisa gagal berbulan-bulan tanpa ada
 *   yang tahu.
 *
 * Desain:
 * - Registry in-memory per proses (cron hanya berjalan di leader, lihat
 *   `cron-advisory-lock.ts`), sehingga tidak butuh tabel baru/migrasi.
 * - Setiap task dicatat: mulai, selesai, durasi, status, jumlah kegagalan
 *   beruntun, dan pesan error terakhir.
 * - Status diekspos lewat `GET /api/admin/health` dan probe `/ready`.
 * - Kegagalan beruntun >= ambang (`CRON_FAILURE_ALERT_THRESHOLD`, default 3)
 *   memicu `alertService` (Telegram/emergency log) dengan tipe
 *   `CRON_JOB_FAILED`.
 */

export type CronRunStatus = 'SUCCESS' | 'FAILED' | 'SKIPPED';

export interface CronJobHealth {
  name: string;
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  lastDurationMs: number | null;
  lastStatus: CronRunStatus | null;
  consecutiveFailures: number;
  totalRuns: number;
  totalFailures: number;
  skippedRuns: number;
  lastError: string | null;
}

export interface CronHealthSnapshot {
  status: 'OK' | 'DEGRADED' | 'NO_JOBS';
  checkedAt: string;
  alertThreshold: number;
  failingJobs: string[];
  jobs: CronJobHealth[];
}

const registry = new Map<string, CronJobHealth>();

const DEFAULT_FAILURE_ALERT_THRESHOLD = 3;
const HEARTBEAT_INSTANCE_ID = `${process.pid}`;

/**
 * Baris virtual di `cron_job_heartbeats` yang menandakan "ada leader cron hidup".
 * Ditulis oleh leader setiap `CRON_RUNNER_HEARTBEAT_MS`. Dipakai `/ready` agar
 * container worker yang hidup tapi TIDAK memegang lease (standby/zombie) tidak
 * pernah dilaporkan READY — insiden 2026-12-01.
 */
export const RUNNER_HEARTBEAT_JOB = '__cron_runner__';

/** Antrean tulis per job agar upsert start/success tidak commit tidak berurutan. */
const heartbeatChains = new Map<string, Promise<void>>();

/**
 * Tulis heartbeat ke DB agar proses app bisa membaca status cron worker (G8).
 *
 * FONDASIONAL (insiden 2026-12-01): sebelumnya setiap pemanggilan menembak
 * `upsert` fire-and-forget. Dua upsert (start lalu success) bisa commit tidak
 * berurutan pada connection pool > 1 sehingga baris berakhir
 * `last_status = NULL` + `last_finished_at < last_started_at` → job dianggap
 * "stuck" selamanya TANPA proses pernah crash. Sekarang:
 * 1. Tulis diantrekan per job (serial, urutan terjamin dalam satu proses).
 * 2. Guard monotonik: baris yang lebih baru (proses lain) tidak ditimpa.
 */
function persistHeartbeat(job: CronJobHealth): void {
  const snapshot: CronJobHealth = { ...job };
  const previous = heartbeatChains.get(job.name) ?? Promise.resolve();
  const next = previous
    .then(() => writeHeartbeat(snapshot))
    .catch((_scErr1) => logBestEffortError('cron_health.best_effort', _scErr1));
  heartbeatChains.set(job.name, next);
}

async function writeHeartbeat(job: CronJobHealth): Promise<void> {
  const { prisma } = await import('../db/client');
  const delegate = (prisma as any).cronJobHeartbeat;
  if (!delegate) return;

  const data = {
    instance_id: HEARTBEAT_INSTANCE_ID,
    last_started_at: job.lastStartedAt ? new Date(job.lastStartedAt) : null,
    last_finished_at: job.lastFinishedAt ? new Date(job.lastFinishedAt) : null,
    last_status: job.lastStatus,
    last_error: job.lastError,
    consecutive_failures: job.consecutiveFailures,
  };

  // Tanpa info waktu mulai tidak ada dasar perbandingan → upsert biasa.
  if (!data.last_started_at || typeof delegate.updateMany !== 'function' || typeof delegate.create !== 'function') {
    if (typeof delegate.upsert !== 'function') return;
    await delegate.upsert({
      where: { job_name: job.name },
      update: data,
      create: { job_name: job.name, ...data },
    });
    return;
  }

  const updated = await delegate.updateMany({
    where: {
      job_name: job.name,
      OR: [
        { last_started_at: null },
        { last_started_at: { lte: data.last_started_at } },
      ],
    },
    data,
  });
  if (updated && Number(updated.count) > 0) return;

  // Baris belum ada → buat. Bila ternyata sudah ada (baris lebih baru / balapan),
  // create gagal P2002 dan sengaja diabaikan: data lama yang lebih baru menang.
  try {
    await delegate.create({ data: { job_name: job.name, ...data } });
  } catch (_scErr2) {
    logBestEffortError('cron_health.best_effort', _scErr2);
  }
}


function ensureJob(name: string): CronJobHealth {
  let job = registry.get(name);
  if (!job) {
    job = {
      name,
      lastStartedAt: null,
      lastFinishedAt: null,
      lastDurationMs: null,
      lastStatus: null,
      consecutiveFailures: 0,
      totalRuns: 0,
      totalFailures: 0,
      skippedRuns: 0,
      lastError: null,
    };
    registry.set(name, job);
  }
  return job;
}

/** Ambang kegagalan beruntun sebelum alert dikirim. */
export function getCronFailureAlertThreshold(): number {
  const parsed = parseInt(process.env.CRON_FAILURE_ALERT_THRESHOLD || '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_FAILURE_ALERT_THRESHOLD;
}

export function recordCronStart(name: string): void {
  const job = ensureJob(name);
  job.lastStartedAt = new Date().toISOString();
  job.lastStatus = null;
  persistHeartbeat(job);
}

export function recordCronSuccess(name: string, durationMs: number): void {
  const job = ensureJob(name);
  job.lastFinishedAt = new Date().toISOString();
  job.lastDurationMs = Math.max(0, Math.round(durationMs));
  job.lastStatus = 'SUCCESS';
  job.consecutiveFailures = 0;
  job.totalRuns += 1;
  job.lastError = null;
  persistHeartbeat(job);
}

/**
 * Mencatat kegagalan. Mengembalikan jumlah kegagalan beruntun agar pemanggil
 * bisa memutuskan pengiriman alert.
 */
export function recordCronFailure(name: string, durationMs: number, error: unknown): number {
  const job = ensureJob(name);
  job.lastFinishedAt = new Date().toISOString();
  job.lastDurationMs = Math.max(0, Math.round(durationMs));
  job.lastStatus = 'FAILED';
  job.consecutiveFailures += 1;
  job.totalRuns += 1;
  job.totalFailures += 1;
  job.lastError = error instanceof Error ? error.message : String(error ?? 'unknown error');
  persistHeartbeat(job);
  return job.consecutiveFailures;
}

/** Mencatat putaran yang dilewati karena putaran sebelumnya masih berjalan. */
export function recordCronSkip(name: string): void {
  const job = ensureJob(name);
  job.skippedRuns += 1;
  persistHeartbeat(job);
}

export function getCronJobHealth(name: string): CronJobHealth | null {
  const job = registry.get(name);
  return job ? { ...job } : null;
}

export function getCronHealthSnapshot(): CronHealthSnapshot {
  const threshold = getCronFailureAlertThreshold();
  const jobs = Array.from(registry.values())
    .map((job) => ({ ...job }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const failingJobs = jobs
    .filter((job) => job.consecutiveFailures >= threshold)
    .map((job) => job.name);

  const status: CronHealthSnapshot['status'] = jobs.length === 0
    ? 'NO_JOBS'
    : failingJobs.length > 0
      ? 'DEGRADED'
      : 'OK';

  return {
    status,
    checkedAt: new Date().toISOString(),
    alertThreshold: threshold,
    failingJobs,
    jobs,
  };
}

export function isCronHealthDegraded(): boolean {
  return getCronHealthSnapshot().status === 'DEGRADED';
}

/**
 * Snapshot lintas proses (G8): baca heartbeat worker dari DB. Jika tabel kosong
 * atau DB offline, jatuh ke registry in-memory proses ini.
 */
export async function getCronHealthSnapshotAsync(): Promise<CronHealthSnapshot> {
  try {
    const { prisma } = await import('../db/client');
    const delegate = (prisma as any).cronJobHeartbeat;
    if (delegate?.findMany) {
      const rows = (await delegate.findMany()) as any[];
      if (rows.length > 0) {
        const threshold = getCronFailureAlertThreshold();
        const staleMs = Math.max(60_000, parseInt(process.env.CRON_HEARTBEAT_STUCK_MS || '900000', 10));
        const now = Date.now();
        const jobs: CronJobHealth[] = rows
          .filter((row) => String(row.job_name) !== RUNNER_HEARTBEAT_JOB)
          .map((row) => ({
            name: String(row.job_name),
            lastStartedAt: row.last_started_at ? new Date(row.last_started_at).toISOString() : null,
            lastFinishedAt: row.last_finished_at ? new Date(row.last_finished_at).toISOString() : null,
            lastDurationMs: null,
            lastStatus: (row.last_status as CronRunStatus | null) ?? null,
            consecutiveFailures: Number(row.consecutive_failures || 0),
            totalRuns: 0,
            totalFailures: 0,
            skippedRuns: 0,
            lastError: row.last_error ?? null,
          }))
          .sort((a, b) => a.name.localeCompare(b.name));

        const failingJobs = jobs
          .filter((job) => {
            if (job.consecutiveFailures >= threshold) return true;
            const started = job.lastStartedAt ? Date.parse(job.lastStartedAt) : null;
            const finished = job.lastFinishedAt ? Date.parse(job.lastFinishedAt) : null;
            const stuck = started !== null && (finished === null || started > finished) && now - started > staleMs;
            return stuck;
          })
          .map((job) => job.name);

        return {
          status: failingJobs.length > 0 ? 'DEGRADED' : 'OK',
          checkedAt: new Date().toISOString(),
          alertThreshold: threshold,
          failingJobs,
          jobs,
        };
      }
    }
  } catch (_scErr2) {
    logBestEffortError('cron_health.best_effort', _scErr2);
  }
  return getCronHealthSnapshot();
}

/** Helper untuk test/restart — mengosongkan registry. */
export function resetCronHealth(): void {
  registry.clear();
  heartbeatChains.clear();
}

/**
 * Denyut "leader cron hidup". Ditulis leader setiap `CRON_RUNNER_HEARTBEAT_MS`
 * (default 30 dtk) ke baris virtual `__cron_runner__`. Bukan job bisnis: tidak
 * masuk registry in-memory dan diabaikan oleh snapshot job.
 */
export function recordCronRunnerHeartbeat(): void {
  const nowIso = new Date().toISOString();
  persistHeartbeat({
    name: RUNNER_HEARTBEAT_JOB,
    lastStartedAt: nowIso,
    lastFinishedAt: nowIso,
    lastDurationMs: 0,
    lastStatus: 'SUCCESS',
    consecutiveFailures: 0,
    totalRuns: 0,
    totalFailures: 0,
    skippedRuns: 0,
    lastError: null,
  });
}

export interface CronRunnerLiveness {
  /** true = leader hidup; false = leader hilang/basi; null = tidak bisa diperiksa. */
  leader: boolean | null;
  reason: string;
  lastHeartbeatAt: string | null;
}

/** Ambang basi denyut leader (default 120 dtk; wajib > interval denyut 30 dtk). */
function getCronRunnerStaleMs(): number {
  const parsed = parseInt(process.env.CRON_RUNNER_STALE_MS || '', 10);
  return Number.isFinite(parsed) && parsed >= 15_000 ? parsed : 120_000;
}

/**
 * Cek apakah ada leader cron yang benar-benar hidup (bukan sekadar "baris job
 * terakhir SUCCESS"). Menutup celah zombie standby: worker hidup tanpa lease
 * tidak menulis denyut → liveness basi → `/ready` NOT_READY.
 *
 * `leader: null` dipakai bila delegate tidak mendukung pemeriksaan; pemanggil
 * WAJIB jatuh ke aturan lama agar tidak menghasilkan 503 palsu.
 */
export async function getCronRunnerLivenessAsync(): Promise<CronRunnerLiveness> {
  try {
    const { prisma } = await import('../db/client');
    const delegate = (prisma as any).cronJobHeartbeat;
    if (!delegate?.findUnique) {
      return { leader: null, reason: 'LIVENESS_UNSUPPORTED', lastHeartbeatAt: null };
    }
    const row = await delegate.findUnique({ where: { job_name: RUNNER_HEARTBEAT_JOB } });
    const at = row?.last_finished_at || row?.last_started_at;
    if (!at) {
      return { leader: null, reason: 'NO_LEADER_HEARTBEAT', lastHeartbeatAt: null };
    }
    const lastHeartbeatAt = new Date(at).toISOString();
    const age = Date.now() - Date.parse(lastHeartbeatAt);
    const staleMs = getCronRunnerStaleMs();
    return {
      leader: age <= staleMs,
      reason: age <= staleMs ? 'LEADER_ALIVE' : 'LEADER_HEARTBEAT_STALE',
      lastHeartbeatAt,
    };
  } catch (err: any) {
    console.warn('[CRON HEALTH] Gagal memeriksa liveness leader:', err?.message || err);
    return { leader: null, reason: 'LIVENESS_UNAVAILABLE', lastHeartbeatAt: null };
  }
}

/**
 * Rekonsiliasi baris heartbeat "in-flight" milik proses sebelumnya.
 *
 * Insiden 2026-12-01: worker mati di tengah job → baris tertinggal dengan
 * `last_started_at` terisi dan `last_finished_at` lebih tua/NULL. Deteksi
 * "stuck" di `getCronHealthSnapshotAsync` berbasis `started > finished`, jadi
 * baris tersebut membuat `/ready` DEGRADED sampai jadwal berikutnya (bisa
 * berjam-jam). Rekonsiliasi WAJIB menulis `last_finished_at` — bukan hanya
 * `last_status` — agar kondisi "stuck" benar-benar hilang, sementara kegagalan
 * tetap tercatat eksplisit di `last_error`.
 *
 * Dipanggil SEKALI saat leader baru aktif, sebelum cron lokal didaftarkan.
 */
export async function reconcileStaleHeartbeatsOnLeaderBoot(): Promise<number> {
  try {
    const { prisma } = await import('../db/client');
    const delegate = (prisma as any).cronJobHeartbeat;
    if (!delegate?.updateMany) return 0;
    const result = await delegate.updateMany({
      where: {
        job_name: { not: RUNNER_HEARTBEAT_JOB },
        last_status: null,
        last_started_at: { not: null },
      },
      data: {
        last_status: 'FAILED',
        last_finished_at: new Date(),
        last_error:
          'Interrupted by previous worker restart/crash (direkonsiliasi saat leader cron baru aktif)',
        consecutive_failures: { increment: 1 },
      },
    });
    return Number(result?.count || 0);
  } catch (err: any) {
    console.warn('[CRON HEALTH] Rekonsiliasi heartbeat gagal:', err?.message || err);
    return 0;
  }
}


/**
 * Mengirim alert bila kegagalan beruntun melewati ambang. Aman dipanggil pada
 * setiap kegagalan: `alertService` sudah punya cooldown + agregasi.
 */
export async function notifyCronFailureIfNeeded(
  name: string,
  consecutiveFailures: number,
  error: unknown
): Promise<boolean> {
  if (consecutiveFailures < getCronFailureAlertThreshold()) return false;
  const message = error instanceof Error ? error.message : String(error ?? 'unknown error');
  try {
    const { alertService, AlertType, AlertSeverity } = await import('../services/alert.service');
    await alertService.notifyAlert({
      type: AlertType.CRON_JOB_FAILED,
      severity: AlertSeverity.CRITICAL,
      message: `Background cron '${name}' gagal ${consecutiveFailures}x beruntun: ${message}`,
      metadata: { cronJob: name, consecutiveFailures },
    });
    return true;
  } catch (alertErr: any) {
    console.error('[CRON HEALTH] Gagal mengirim alert kegagalan cron:', alertErr?.message || alertErr);
    return false;
  }
}
