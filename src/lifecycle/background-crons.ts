import { trackInterval, trackTimeout, clearIntervalTracked, clearTimeoutTracked } from './interval-registry';
import {
  notifyCronFailureIfNeeded,
  recordCronFailure,
  recordCronRunnerHeartbeat,
  recordCronSkip,
  recordCronStart,
  recordCronSuccess,
  reconcileStaleHeartbeatsOnLeaderBoot,
} from './cron-health';
import { incrementLogMetric } from '../utils/log-sink';
import { logBestEffortError } from '../utils/safe-catch';

const inFlightCronTasks = new Set<string>();
const inFlightCronPromises = new Set<Promise<void>>();

/**
 * Gerbang kepemimpinan cron tingkat modul.
 * Default `true` = perilaku lama (app monolith / unit test memanggil
 * createExclusiveCronTask langsung tanpa lock).
 */
let cronLeadershipActive = true;
let cronWorkersRegistered = false;let standbyRetryTimer: NodeJS.Timeout | null = null;
let standbyAlertTimer: NodeJS.Timeout | null = null;
let leaseLossBound = false;
let runnerHeartbeatTimer: NodeJS.Timeout | null = null;
let runnerHeartbeatMs = 30_000;

/** Kontrak minimal lock yang dibutuhkan (memungkinkan injeksi pada unit test). */
export interface CronLockLike {
  tryAcquireLock(): Promise<boolean>;
  isLeader?(): boolean;
  onLeaseLost?(listener: () => void): unknown;
}

export function isCronLeadershipActive(): boolean {
  return cronLeadershipActive;
}

/** Helper test: kembalikan state modul ke kondisi awal. */
export async function runAdWatchdogCycle(): Promise<void> {
  const [{ adWatchdogService }, { getAllTenantIds }] = await Promise.all([
    import('../services/ad-watchdog.service'),
    import('../services/media.service'),
  ]);
  const tenants = await getAllTenantIds();
  for (const tId of tenants) {
    const res = await adWatchdogService.checkAndNotify(tId);
    if (res.sent) {
      console.log(`🎯 [AD WATCHDOG] Alert dispatched for tenant ${tId}: ${res.signal}`);
    }
  }
}

export function resetCronLeadershipForTest(): void {
  cronLeadershipActive = true;
  cronWorkersRegistered = false;
  leaseLossBound = false;
  runnerHeartbeatMs = 30_000;
  registrationFn = () => registerCronWorkers();
  clearStandbyTimers();
  stopRunnerHeartbeat();
}

/**
 * Membungkus task cron agar tidak berjalan tumpang tindih jika putaran sebelumnya belum selesai (Ar-007).
 * Gerbang kepemimpinan: saat lease hilang, seluruh cron berhenti mengeksekusi
 * (mencegah eksekusi ganda bersama leader baru) tanpa membongkar timer.
 */
export function createExclusiveCronTask(name: string, fn: () => Promise<void> | void): () => Promise<void> {
  return async () => {
    if (!cronLeadershipActive) return;
    if (inFlightCronTasks.has(name)) {
      recordCronSkip(name);
      console.warn(`[CRON MUTEX] Task '${name}' masih berjalan dari putaran sebelumnya. Melewatkan putaran ini.`);
      return;
    }
    inFlightCronTasks.add(name);
    const startedAt = Date.now();
    recordCronStart(name);
    const run = (async () => {
      await fn();
    })();
    inFlightCronPromises.add(run);
    try {
      await run;
      recordCronSuccess(name, Date.now() - startedAt);
    } catch (err: any) {
      const consecutiveFailures = recordCronFailure(name, Date.now() - startedAt, err);
      incrementLogMetric('cronFailures');
      console.error(`[CRON ERROR] Task '${name}' gagal:`, err?.message || err);
      // K-005: kegagalan beruntun menjadi alert, bukan hanya log.
      await notifyCronFailureIfNeeded(name, consecutiveFailures, err);
    } finally {
      inFlightCronPromises.delete(run);
      inFlightCronTasks.delete(name);
    }
  };
}

/** Helper untuk observability & testing (Ar-007) */
export function isCronTaskInFlight(name: string): boolean {
  return inFlightCronTasks.has(name);
}

export function resetInFlightCronTasks(): void {
  inFlightCronTasks.clear();
  inFlightCronPromises.clear();
}

/**
 * K-010: tunggu job cron yang sedang berjalan selesai sebelum proses mati.
 * Mengembalikan true bila semua selesai dalam batas waktu.
 */
export async function drainInFlightCronTasks(timeoutMs = 8000): Promise<boolean> {
  if (inFlightCronPromises.size === 0) return true;
  const pending = Array.from(inFlightCronPromises);
  const timer = new Promise<false>((resolve) => setTimeout(() => resolve(false), Math.max(0, timeoutMs)));
  const all = Promise.allSettled(pending).then(() => true as const);
  return Promise.race([all, timer]);
}

/** Helper: jalankan fn sekali dengan jitter acak 0-30 detik, lalu setInterval normal.
 *  Mencegah semua cron start bareng saat boot (thundering herd). */
export function trackIntervalStaggered(fn: () => Promise<void>, intervalMs: number): NodeJS.Timeout {
  const jitter = Math.floor(Math.random() * 30_000); // 0-30 detik
  const starter = trackTimeout(() => {
    fn().catch((err) => logBestEffortError('cron.staggered_init', err));
    trackInterval(fn, intervalMs);
  }, jitter);
  return starter;
}

export interface StartBackgroundCronsOptions {
  /** Interval percobaan ulang saat standby (default env `CRON_LOCK_RETRY_MS` / 20 dtk). */
  retryIntervalMs?: number;
  /** Injeksi lock pada unit test. */
  lock?: CronLockLike;
  /** Injeksi registrasi cron pada unit test (default `registerCronWorkers`). */
  registerWorkers?: () => void;
  /** Interval denyut liveness leader (default env `CRON_RUNNER_HEARTBEAT_MS` / 30 dtk). */
  runnerHeartbeatMs?: number;
}

let registrationFn: () => void = () => registerCronWorkers();

export function isCronWorkersRegistered(): boolean {
  return cronWorkersRegistered;
}

function resolveRetryIntervalMs(override?: number): number {
  if (override && Number.isFinite(override) && override > 0) return override;
  const parsed = parseInt(process.env.CRON_LOCK_RETRY_MS || '', 10);
  return Number.isFinite(parsed) && parsed >= 1_000 ? parsed : 20_000;
}

function resolveRunnerHeartbeatMs(override?: number): number {
  if (override && Number.isFinite(override) && override >= 5_000) return override;
  const parsed = parseInt(process.env.CRON_RUNNER_HEARTBEAT_MS || '', 10);
  return Number.isFinite(parsed) && parsed >= 5_000 ? parsed : 30_000;
}

function resolveStandbyAlertMs(): number {
  const parsed = parseInt(process.env.CRON_STANDBY_ALERT_MS || '', 10);
  return Number.isFinite(parsed) && parsed >= 10_000 ? parsed : 300_000;
}

function clearStandbyTimers(): void {
  clearIntervalTracked(standbyRetryTimer);
  standbyRetryTimer = null;
  clearTimeoutTracked(standbyAlertTimer);
  standbyAlertTimer = null;
}

/** Hentikan denyut leader (dipakai saat lease hilang agar /ready tidak hijau palsu). */
function stopRunnerHeartbeat(): void {
  clearIntervalTracked(runnerHeartbeatTimer);
  runnerHeartbeatTimer = null;
}

function startRunnerHeartbeatIfNeeded(): void {
  if (runnerHeartbeatTimer) return;
  recordCronRunnerHeartbeat();
  runnerHeartbeatTimer = trackInterval(() => recordCronRunnerHeartbeat(), runnerHeartbeatMs);
  if ((runnerHeartbeatTimer as any).unref) (runnerHeartbeatTimer as any).unref();
}

/** Leader aktif: jalankan heartbeat liveness, rekonsiliasi, lalu daftarkan cron. */
async function activateLeadership(reason: 'BOOT' | 'TAKEOVER'): Promise<void> {
  cronLeadershipActive = true;
  clearStandbyTimers();

  if (cronWorkersRegistered) {
    startRunnerHeartbeatIfNeeded();
    console.log(`[CRON RUNNER] Lease diperoleh kembali (${reason}); cron lokal diaktifkan kembali.`);
    return;
  }

  cronWorkersRegistered = true;

  const reconciled = await reconcileStaleHeartbeatsOnLeaderBoot();
  if (reconciled > 0) {
    console.warn(
      `[CRON RUNNER] ${reconciled} heartbeat job in-flight dari proses sebelumnya direkonsiliasi ke FAILED (tidak lagi memblokir readiness).`
    );
  }

  startRunnerHeartbeatIfNeeded();

  registrationFn();
}

/** Standby: coba ambil alih lease secara berkala + alert bila terlalu lama. */
function enterStandby(lock: CronLockLike, retryIntervalMs: number): void {
  cronLeadershipActive = false;
  stopRunnerHeartbeat();
  clearStandbyTimers();
  console.log(
    `🛡️ [CRON RUNNER] Standby mode: proses lain memegang lease. Mencoba ulang setiap ${Math.round(retryIntervalMs / 1000)} dtk.`
  );

  standbyRetryTimer = trackInterval(async () => {
    if (cronLeadershipActive) return;
    try {
      const acquired = await lock.tryAcquireLock();
      if (!acquired) return;
      console.log(
        '[CRON RUNNER] Berhasil mengambil alih lease setelah standby — mendaftarkan cron lokal.'
      );
      await activateLeadership('TAKEOVER');
    } catch (err: any) {
      console.warn('[CRON RUNNER] Percobaan ulang lease gagal:', err?.message || err);
    }
  }, retryIntervalMs);

  standbyAlertTimer = trackTimeout(async () => {
    if (cronLeadershipActive) return;
    try {
      const { alertService, AlertType, AlertSeverity } = await import('../services/alert.service');
      await alertService.notifyAlert({
        type: AlertType.CRON_LEADER_STANDBY,
        severity: AlertSeverity.CRITICAL,
        message:
          'Worker hidup tetapi TIDAK memegang lease cron (standby) lebih dari batas waktu. ' +
          'Seluruh cron/sweep berhenti berjalan. Periksa container worker lain atau baris cron_leases.',
        metadata: { standbyAlertMs: resolveStandbyAlertMs() },
      });
    } catch (err: any) {
      console.error('[CRON RUNNER] Gagal mengirim alert standby:', err?.message || err);
    }
  }, resolveStandbyAlertMs());
}

/** Saat lease hilang (diambil proses lain / heartbeat gagal), berhenti jadi leader. */
function bindLeaseLoss(lock: CronLockLike, retryIntervalMs: number): void {
  if (leaseLossBound || typeof lock.onLeaseLost !== 'function') return;
  leaseLossBound = true;
  lock.onLeaseLost(() => {
    console.warn(
      '[CRON RUNNER] Lease cron hilang — eksekusi cron lokal DIHENTIKAN agar tidak terjadi eksekusi ganda.'
    );
    enterStandby(lock, retryIntervalMs);
  });
}

/**
 * Registrasi terpusat seluruh background cron, worker & sweeps operasional klinik.
 * Dipanggil oleh:
 * 1. src/app.ts (mode monolith / SEPARATE_WORKER !== 'true')
 * 2. src/worker.ts (mode separated worker / SEPARATE_WORKER === 'true')
 *
 * FONDASIONAL (insiden 2026-12-01): sebelumnya lease hanya dicoba SEKALI saat
 * boot. Container worker yang restart <60 dtk (lease lama masih aktif) masuk
 * standby dan TIDAK PERNAH mencoba lagi → zombie: container "Up", cron mati.
 * Sekarang standby di-retry berkala sampai lease kedaluwarsa dan berhasil
 * diambil alih.
 */
export function startBackgroundCrons(options: StartBackgroundCronsOptions = {}): void {
  const retryIntervalMs = resolveRetryIntervalMs(options.retryIntervalMs);
  runnerHeartbeatMs = resolveRunnerHeartbeatMs(options.runnerHeartbeatMs);
  if (options.registerWorkers) registrationFn = options.registerWorkers;
  const lockPromise: Promise<CronLockLike> = options.lock
    ? Promise.resolve(options.lock)
    : import('./cron-advisory-lock').then(({ cronAdvisoryLock }) => cronAdvisoryLock as unknown as CronLockLike);

  lockPromise
    .then(async (lock) => {
      bindLeaseLoss(lock, retryIntervalMs);
      const isLeader = await lock.tryAcquireLock();
      if (!isLeader) {
        enterStandby(lock, retryIntervalMs);
        return;
      }
      await activateLeadership('BOOT');
    })
    .catch((err) => {
      console.warn('[CRON LOCK WARN] Gagal inisiasi lock:', err?.message);
      if (process.env.NODE_ENV !== 'production') {
        cronLeadershipActive = true;
        registerCronWorkers();
      }
    });
}

export function registerCronWorkers(): void {
  // Start label reconciliation cron (Task 7 / flag: ENABLE_LABEL_RECONCILIATION_CRON)
  if (process.env.ENABLE_LABEL_RECONCILIATION_CRON === 'true') {
    const intervalHours = parseInt(process.env.LABEL_RECONCILIATION_INTERVAL_HOURS || '4', 10);
    import('../services/cron.service').then(({ CronService }) => {
      const cron = new CronService();
      trackInterval(
        createExclusiveCronTask('label-reconciliation', () => cron.runLabelReconciliation()),
        intervalHours * 60 * 60 * 1000
      );
      console.log(`🏷️ Label reconciliation cron started (every ${intervalHours}h)`);
    }).catch(e => console.error('[LABEL RECONCILIATION START ERROR]', e));
  }

  // Start Google Sheets sync worker (Fase 3): proses outbox antrean rekapan.
  // Default AKTIF; jalankan sekali saat boot untuk self-healing backlog.
  if (process.env.ENABLE_SHEETS_SYNC_CRON !== 'false') {
    const sheetsIntervalMinutes = parseInt(process.env.SHEETS_SYNC_INTERVAL_MINUTES || '3', 10);
    import('../services/cron.service').then(({ CronService }) => {
      const cron = new CronService();
      const runBoot = createExclusiveCronTask('sheets-sync', () => cron.runSheetsSyncWorker());
      runBoot().catch(e => console.warn('[SHEETS SYNC BOOT WARNING]', (e as Error).message));
      trackIntervalStaggered(runBoot, sheetsIntervalMinutes * 60 * 1000);
      console.log(`📊 Google Sheets sync worker started (every ${sheetsIntervalMinutes}m, staggered)`);
    }).catch(e => console.error('[SHEETS SYNC START ERROR]', e));
  }

  // I-007: Retry sinkronisasi Google Contacts yang gagal (antrean KV bersama).
  // Default AKTIF; jalankan sekali saat boot untuk self-healing backlog.
  if (process.env.ENABLE_GOOGLE_CONTACTS_OUTBOX_CRON !== 'false') {
    const contactsIntervalMinutes = parseInt(process.env.GOOGLE_CONTACTS_OUTBOX_INTERVAL_MINUTES || '5', 10);
    import('../services/google-contacts-outbox.service').then(({ googleContactsOutbox }) => {
      const run = createExclusiveCronTask('google-contacts-outbox', async () => {
        const summary = await googleContactsOutbox.drainAll();
        const totals = Object.values(summary).reduce(
          (acc, r) => {
            acc.succeeded += r.succeeded;
            acc.failed += r.failed;
            acc.dropped += r.dropped;
            return acc;
          },
          { succeeded: 0, failed: 0, dropped: 0 }
        );
        if (totals.succeeded || totals.failed || totals.dropped) {
          console.log(
            `📇 Google Contacts outbox: sukses=${totals.succeeded} gagal=${totals.failed} dibuang=${totals.dropped}`
          );
        }
      });
      run().catch((e) => console.warn('[GOOGLE CONTACTS OUTBOX BOOT WARNING]', (e as Error).message));
      trackIntervalStaggered(run, contactsIntervalMinutes * 60 * 1000);
      console.log(`📇 Google Contacts outbox worker started (every ${contactsIntervalMinutes}m, staggered)`);
    }).catch(e => console.error('[GOOGLE CONTACTS OUTBOX START ERROR]', e));
  }

  // Start media cleanup cron (hapus file media Live Chat yang melebihi retensi)
  if (process.env.ENABLE_MEDIA_CLEANUP_CRON !== 'false') {
    const intervalHours = parseInt(process.env.MEDIA_CLEANUP_INTERVAL_HOURS || '24', 10);
    import('../services/cron.service').then(({ CronService }) => {
      const cron = new CronService();
      const runBoot = createExclusiveCronTask('media-cleanup', () => cron.runMediaCleanup());
      runBoot().catch(e => console.warn('[MEDIA CLEANUP BOOT WARNING]', (e as Error).message));
      trackInterval(runBoot, intervalHours * 60 * 60 * 1000);
      console.log(`🖼️ Media cleanup cron started (every ${intervalHours}h)`);
    }).catch(e => console.error('[MEDIA CLEANUP START ERROR]', e));
  }

  // Start message retention cron (hapus record chat teks yang melebihi retensi)
  if (process.env.ENABLE_MESSAGE_RETENTION_CRON === 'true') {
    const intervalHours = parseInt(process.env.MESSAGE_RETENTION_INTERVAL_HOURS || '24', 10);
    import('../services/cron.service').then(({ CronService }) => {
      const cron = new CronService();
      trackInterval(
        createExclusiveCronTask('message-retention', () => cron.runMessageRetentionCleanup()),
        intervalHours * 60 * 60 * 1000
      );
      console.log(`🧾 Message retention cron started (every ${intervalHours}h)`);
    }).catch(e => console.error('[MESSAGE RETENTION START ERROR]', e));
  }

  // Staff session housekeeping — hapus sesi kedaluarsa tiap 24 jam (ringan, tanpa gate)
  trackInterval(
    createExclusiveCronTask('staff-session-cleanup', async () => {
      const { StaffAuthService } = await import('../services/staff-auth.service');
      await StaffAuthService.cleanExpiredSessions().catch((_scErr2) => logBestEffortError('background_crons.best_effort', _scErr2));
    }),
    24 * 60 * 60 * 1000
  );
  console.log('🧹 Staff session cleanup cron registered (every 24h)');

  // Fase 5r: Pre-Visit Brief bidan (H-30 menit). Default aktif; env 'false' menonaktifkan.
  if (process.env.ENABLE_PRE_VISIT_BRIEF !== 'false') {
    const intervalMinutes = parseInt(process.env.PRE_VISIT_BRIEF_INTERVAL_MINUTES || '10', 10);
    import('../services/cron.service').then(({ CronService }) => {
      const cron = new CronService();
      trackIntervalStaggered(
        createExclusiveCronTask('pre-visit-brief', () => cron.runPreVisitBriefSweep()),
        intervalMinutes * 60 * 1000
      );
      console.log(`📋 Pre-Visit Brief cron started (every ${intervalMinutes}m, staggered)`);
    }).catch(e => console.error('[PRE-VISIT BRIEF START ERROR]', e));
  }

  // Fase 4.2: Auto-expire reservasi hold yang tanggal kunjungannya sudah lewat.
  if (process.env.ENABLE_EXPIRED_HOLD_SWEEP !== 'false') {
    const intervalHours = parseInt(process.env.EXPIRED_HOLD_SWEEP_INTERVAL_HOURS || '6', 10);
    import('../services/cron.service').then(({ CronService }) => {
      const cron = new CronService();
      trackInterval(
        createExclusiveCronTask('expired-hold-sweep', () => cron.runExpiredHoldSweep()),
        intervalHours * 60 * 60 * 1000
      );
      console.log(`♻️ Expired hold sweep cron started (every ${intervalHours}h)`);
    }).catch(e => console.error('[EXPIRED HOLD SWEEP START ERROR]', e));
  }

  // Fase 4: Pembersihan harian arsip reservasi kedaluwarsa (>60 hari retensi). Default aktif.
  if (process.env.ENABLE_RESERVATION_ARCHIVE_PURGE !== 'false') {
    const intervalHours = parseInt(process.env.RESERVATION_ARCHIVE_PURGE_INTERVAL_HOURS || '24', 10);
    import('../services/cron.service').then(({ CronService }) => {
      const cron = new CronService();
      trackInterval(
        createExclusiveCronTask('reservation-archive-purge', async () => { await cron.runReservationArchivePurge(); }),
        intervalHours * 60 * 60 * 1000
      );
      console.log(`🗄️ Reservation archive purge cron started (every ${intervalHours}h)`);
    }).catch(e => console.error('[RESERVATION ARCHIVE PURGE START ERROR]', e));
  }

  // R0.1 — Daily Invariant Monitor (READ-ONLY). Default aktif; env 'false' menonaktifkan.
  if (process.env.ENABLE_INVARIANT_MONITOR !== 'false') {
    const intervalHours = parseInt(process.env.INVARIANT_MONITOR_INTERVAL_HOURS || '24', 10);
    import('../services/daily-invariant-monitor.service').then(({ runDailyInvariantMonitor }) => {
      trackInterval(
        createExclusiveCronTask('invariant-monitor', () => runDailyInvariantMonitor()),
        intervalHours * 60 * 60 * 1000
      );
      console.log(`🔎 Invariant monitor cron started (every ${intervalHours}h)`);
    }).catch(e => console.error('[INVARIANT MONITOR START ERROR]', e));
  }

  // A5 — Sapuan slot jadwal bertumpuk (peringatan dini ke admin, bukan blokir).
  if (process.env.ENABLE_SLOT_OVERLAP_SWEEP !== 'false') {
    const intervalMinutes = Math.max(1, Number(process.env.SLOT_OVERLAP_SWEEP_INTERVAL_MINUTES ?? 15) || 15);
    import('../services/cron.service').then(({ CronService }) => {
      const cron = new CronService();
      trackIntervalStaggered(
        createExclusiveCronTask('slot-overlap-sweep', () => cron.runSlotOverlapSweep()),
        intervalMinutes * 60 * 1000
      );
      console.log(`🔀 Slot overlap sweep cron started (every ${intervalMinutes}m, staggered)`);
    }).catch(e => console.error('[SLOT OVERLAP SWEEP START ERROR]', e));
  }

  // #162e: Auto-close sesi perjalanan terapis yang jadwalnya sudah lewat. Default aktif.
  if (process.env.ENABLE_TRIP_AUTOCLOSE_SWEEP !== 'false') {
    const intervalMinutes = parseInt(process.env.TRIP_AUTOCLOSE_SWEEP_INTERVAL_MINUTES || '15', 10);
    import('../services/cron.service').then(({ CronService }) => {
      const cron = new CronService();
      trackIntervalStaggered(
        createExclusiveCronTask('trip-autoclose-sweep', () => cron.runTripAutoCloseSweep()),
        intervalMinutes * 60 * 1000
      );
      console.log(`🛣️ Trip auto-close sweep cron started (every ${intervalMinutes}m, staggered)`);
    }).catch(e => console.error('[TRIP AUTOCLOSE SWEEP START ERROR]', e));
  }

  // Buffer notifikasi penugasan terapis (5 menit). Default aktif; env 'false' menonaktifkan.
  if (process.env.ENABLE_ASSIGNMENT_NOTIF_SWEEP !== 'false') {
    const intervalMinutes = parseInt(process.env.ASSIGNMENT_NOTIF_SWEEP_INTERVAL_MINUTES || '2', 10);
    import('../services/cron.service').then(({ CronService }) => {
      const cron = new CronService();
      trackIntervalStaggered(
        createExclusiveCronTask('assignment-notif-sweep', () => cron.runAssignmentNotificationSweep()),
        intervalMinutes * 60 * 1000
      );
      console.log(`🔔 Assignment notification sweep cron started (every ${intervalMinutes}m, staggered)`);
    }).catch(e => console.error('[ASSIGNMENT NOTIF SWEEP START ERROR]', e));
  }

  // Pulse alert (Fase 4): sapuan percakapan melewati SLA → tandai butuh respon segera.
  if (process.env.ENABLE_FRUSTRATION_SWEEP !== 'false') {
    const intervalMinutes = parseInt(process.env.FRUSTRATION_SWEEP_INTERVAL_MINUTES || '5', 10);
    import('../services/cron.service').then(({ CronService }) => {
      const cron = new CronService();
      trackIntervalStaggered(
        createExclusiveCronTask('frustration-sweep', () => cron.runFrustrationSweep()),
        intervalMinutes * 60 * 1000
      );
      console.log(`🚨 Frustration sweep cron started (every ${intervalMinutes}m, staggered)`);
    }).catch(e => console.error('[FRUSTRATION SWEEP START ERROR]', e));
  }

  // Pengingat shareloc otomatis (G0-c: default nonaktif di belakang flag ENABLE_SHARELOC_REMINDER_SWEEP=true).
  if (process.env.ENABLE_SHARELOC_REMINDER_SWEEP === 'true') {
    const intervalMinutes = parseInt(process.env.SHARELOC_REMINDER_SWEEP_INTERVAL_MINUTES || '15', 10);
    import('../services/cron.service').then(({ CronService }) => {
      const cron = new CronService();
      trackIntervalStaggered(
        createExclusiveCronTask('shareloc-reminder-sweep', () => cron.runSharelocReminderSweep()),
        intervalMinutes * 60 * 1000
      );
      console.log(`📍 Shareloc reminder sweep cron started (every ${intervalMinutes}m, staggered)`);
    }).catch(e => console.error('[SHARELOC REMINDER SWEEP START ERROR]', e));
  }

  // Departure Watchdog cron (peringatan dini keterlambatan keberangkatan bidan).
  // Default disabled (false) saat deploy pertama; diaktifkan via ENABLE_DELAY_WATCHDOG=true.
  if (process.env.ENABLE_DELAY_WATCHDOG === 'true') {
    const intervalMinutes = Math.max(1, Number(process.env.DELAY_WATCHDOG_INTERVAL_MINUTES || 5) || 5);
    import('../services/cron.service').then(({ CronService }) => {
      const cron = new CronService();
      trackIntervalStaggered(
        createExclusiveCronTask('delay-watchdog', () => cron.runDepartureWatchdogSweep()),
        intervalMinutes * 60 * 1000
      );
      console.log(`⏱️ Departure watchdog sweep cron started (every ${intervalMinutes}m, staggered)`);
    }).catch((e) => console.error('[DELAY WATCHDOG SWEEP START ERROR]', e));
  }

  // Nightly Watchdog (Fase 2r): laporan pengawasan malam 21:00 WIB.
  import('../services/nightly-watchdog.service').then(({ nightlyWatchdogService }) => {
    import('../services/notification-delivery.service').then(({ notificationDeliveryService }) => {
      import('../services/media.service').then(({ getAllTenantIds }) => {
        import('../db/client').then(({ prisma }) => {
          const lastNightlyRunDate = new Map<string, string>();
          trackInterval(
            createExclusiveCronTask('nightly-watchdog', async () => {
              try {
                const nowUtc = new Date();
                const wib = new Date(nowUtc.getTime() + 7 * 60 * 60 * 1000);
                const wibHour = wib.getUTCHours();
                const wibMinute = wib.getUTCMinutes();
                const todayStr = wib.toISOString().slice(0, 10);
                const tenantIds = await getAllTenantIds();
                for (const tId of tenantIds) {
                  const tenant = await prisma.tenant.findUnique({ where: { id: tId } }).catch(() => null);
                  if (!tenant || !tenant.nightly_report_enabled) continue;
                  const targetHour = tenant.nightly_report_hour ?? 21;
                  const targetMinute = tenant.nightly_report_minute ?? 0;
                  const reached = wibHour > targetHour || (wibHour === targetHour && wibMinute >= targetMinute);
                  if (!reached) continue;
                  if (lastNightlyRunDate.get(tId) === todayStr) continue;
                  lastNightlyRunDate.set(tId, todayStr);

                  const data = await nightlyWatchdogService.generate(tId);
                  const dashboardUrl = process.env.ADMIN_DASHBOARD_URL || 'http://localhost:3000';
                  const message = nightlyWatchdogService.formatMessage(tenant.name || tId, data, dashboardUrl);

                  const channels = (tenant.notification_channels && tenant.notification_channels.length > 0)
                    ? tenant.notification_channels
                    : ['TELEGRAM'];

                  if (channels.includes('TELEGRAM') && tenant.telegram_chat_id) {
                    await notificationDeliveryService.send({
                      tenantId: tId,
                      channel: 'TELEGRAM',
                      recipient: tenant.telegram_chat_id,
                      type: 'NIGHTLY_WATCHDOG',
                      title: 'Laporan Malam Operasional',
                      messageContent: message,
                      reportDate: data.reportDateStr,
                      idempotencyKey: `${tId}:NIGHTLY_WATCHDOG:${data.reportDateStr}`,
                      metadata: { summary: data.summary },
                    });
                  }

                  if (channels.includes('WHATSAPP')) {
                    for (const num of tenant.admin_whatsapp_numbers || []) {
                      await notificationDeliveryService.send({
                        tenantId: tId,
                        channel: 'WHATSAPP',
                        recipient: num,
                        type: 'NIGHTLY_WATCHDOG',
                        title: 'Laporan Malam Operasional',
                        messageContent: message,
                        reportDate: data.reportDateStr,
                        idempotencyKey: `${tId}:NIGHTLY_WATCHDOG:WA:${num}:${data.reportDateStr}`,
                        metadata: { summary: data.summary, recipientNumber: num },
                      });
                    }
                  }
                }
              } catch (err: any) {
                console.error('[NIGHTLY WATCHDOG CRON ERROR]', err?.message);
              }
            }),
            15 * 60 * 1000
          );
          console.log('🌙 Nightly Watchdog cron registered (checks every 15m, target 21:00 WIB)');
        }).catch((_scErr4) => logBestEffortError('background_crons.tenant_findUnique', _scErr4));
      }).catch((_scErr3) => logBestEffortError('background_crons.tenant_findUnique', _scErr3));
    }).catch((_scErr2) => logBestEffortError('background_crons.tenant_findUnique', _scErr2));
  }).catch(e => console.error('[NIGHTLY WATCHDOG START ERROR]', e));

  // Start LLM-as-Judge AI quality evaluation cron (interval 6 jam default)
  if (process.env.ENABLE_AI_EVAL_CRON === 'true') {
    const intervalHours = parseInt(process.env.AI_EVAL_INTERVAL_HOURS || '6', 10);
    import('../services/cron.service').then(({ CronService }) => {
      const cron = new CronService();
      trackInterval(
        createExclusiveCronTask('ai-eval', () => cron.runQualityEvaluation()),
        intervalHours * 60 * 60 * 1000
      );
      console.log(`🧪 AI quality evaluation cron started (every ${intervalHours}h)`);
    }).catch(e => console.error('[AI EVAL START ERROR]', e));
  }

  // Start daily chat export cron (regenerate file markdown harian untuk analisa AI)
  if (process.env.ENABLE_CHAT_EXPORT_CRON === 'true') {
    const intervalHours = parseInt(process.env.CHAT_EXPORT_INTERVAL_HOURS || '6', 10);
    import('../services/cron.service').then(({ CronService }) => {
      const cron = new CronService();
      trackInterval(
        createExclusiveCronTask('chat-export', () => cron.runDailyChatExport()),
        intervalHours * 60 * 60 * 1000
      );
      console.log(`📤 Daily chat export cron started (every ${intervalHours}h)`);
    }).catch(e => console.error('[CHAT EXPORT START ERROR]', e));
  }

  // Start Daily Ops Report cron
  import('../services/daily-report.service').then(({ dailyReportService }) => {
    import('../db/client').then(({ prisma }) => {
      import('../services/media.service').then(({ getAllTenantIds }) => {
        trackInterval(
          createExclusiveCronTask('daily-report', async () => {
            try {
              const nowUtc = new Date();
              const wibTime = new Date(nowUtc.getTime() + (7 * 60 * 60 * 1000));
              const currentWibHour = wibTime.getUTCHours();
              
              const envEnabled = process.env.ENABLE_DAILY_REPORT_CRON === 'true';
              const envHour = parseInt(process.env.DAILY_REPORT_HOUR || '7', 10);
              
              const tenants = await getAllTenantIds();
              for (const tId of tenants) {
                const tenant = await prisma.tenant.findUnique({ where: { id: tId } });
                const isEnabled = tenant ? (tenant.daily_report_enabled || envEnabled) : envEnabled;
                const targetHour = tenant ? (tenant.daily_report_hour ?? envHour) : envHour;
                
                if (isEnabled && currentWibHour === targetHour) {
                  await dailyReportService.sendDailyReport(tId);
                }
              }
            } catch (err: any) {
              console.error('[DAILY REPORT CRON ERROR]', err.message);
            }
          }),
          30 * 60 * 1000
        );
        console.log(`📈 Daily Ops Report cron background worker started (checking every 30m WIB)`);
      }).catch((_scErr3) => logBestEffortError('background_crons.tenant_findUnique', _scErr3));
    }).catch((_scErr2) => logBestEffortError('background_crons.tenant_findUnique', _scErr2));
  }).catch(e => console.error('[DAILY REPORT START ERROR]', e));

  // Start Follow-Up Queue Worker & Morning Jobs (setiap 15 menit & pagi 06:00 WIB)
  import('../services/cron.service').then(({ CronService }) => {
    const cron = new CronService();
    
    if (process.env.ENABLE_FOLLOWUP_WORKER === 'true') {
      const followUpIntervalMinutes = parseInt(process.env.FOLLOWUP_WORKER_INTERVAL_MINUTES || '15', 10);
      trackInterval(
        createExclusiveCronTask('followup-worker', () => cron.runFollowUpWorker()),
        followUpIntervalMinutes * 60 * 1000
      );
      console.log(`⏱️ Follow-Up Queue worker started (every ${followUpIntervalMinutes}m)`);
    } else {
      console.log(`🛑 Follow-Up Worker is DISABLED (ENABLE_FOLLOWUP_WORKER is not 'true')`);
    }

    let lastMorningRunDate = '';
    let lastWeeklyBackupRunDate = '';
    trackInterval(
      createExclusiveCronTask('morning-jobs-and-backup', async () => {
        try {
          const nowUtc = new Date();
          const wibTime = new Date(nowUtc.getTime() + 7 * 60 * 60 * 1000);
          const wibHour = wibTime.getUTCHours();
          const wibDay = wibTime.getUTCDay();
          const todayDateStr = wibTime.toISOString().slice(0, 10);

          if (wibHour === 6 && lastMorningRunDate !== todayDateStr) {
            lastMorningRunDate = todayDateStr;
            await cron.runMorningJobs();
          }

          if (wibDay === 1 && wibHour === 2 && lastWeeklyBackupRunDate !== todayDateStr) {
            // Set tanggal HANYA bila sukses; kegagalan boleh dicoba lagi pada
            // tick berikutnya di jendela jam yang sama (bukan menunggu Senin depan).
            const backupResult = await cron.runWeeklyBackup();
            if (backupResult?.success) {
              lastWeeklyBackupRunDate = todayDateStr;
            }
            await cron.runLogRetentionSweep();
          }
        } catch (err: any) {
          console.error('[CRON SCHEDULE ERROR]', err.message);
        }
      }),
      15 * 60 * 1000
    );
    console.log(`🌅 Morning Jobs (06:00 WIB) & Weekly Backup (Senin 02:00 WIB) cron registered`);
  }).catch(e => console.error('[CRON SERVICE START ERROR]', e));

  // Ad Funnel Watchdog cron (Fase 5 / flag: ENABLE_AD_WATCHDOG_CRON)
  if (process.env.ENABLE_AD_WATCHDOG_CRON === 'true') {
    const watchdogIntervalMinutes = parseInt(process.env.AD_WATCHDOG_INTERVAL_MINUTES || '30', 10);
    trackIntervalStaggered(
      createExclusiveCronTask('ad-watchdog', () => runAdWatchdogCycle()),
      watchdogIntervalMinutes * 60 * 1000
    );
    console.log(`🎯 Ad Funnel Watchdog cron started (every ${watchdogIntervalMinutes}m, staggered)`);
  } else {
    console.log(`🛑 Ad Funnel Watchdog cron is DISABLED (ENABLE_AD_WATCHDOG_CRON is not 'true')`);
  }

  // Start Turn Recovery Sweep (Fase 5 - W-001): replay pesan macet setiap 2 menit
  if (process.env.ENABLE_TURN_RECOVERY_CRON !== 'false') {
    const intervalMinutes = parseInt(process.env.TURN_RECOVERY_INTERVAL_MINUTES || '2', 10);
    import('../services/cron.service').then(({ CronService }) => {
      const cron = new CronService();
      trackIntervalStaggered(
        createExclusiveCronTask('turn-recovery-sweep', async () => { await cron.runTurnRecoverySweep(); }),
        intervalMinutes * 60 * 1000
      );
      console.log(`🔄 Turn recovery sweep cron started (every ${intervalMinutes}m, staggered)`);
    }).catch(e => console.error('[TURN RECOVERY START ERROR]', e));
  }

  // K-009: pembersihan data sandbox/QA harian. Default aktif; env 'false' mematikan.
  if (process.env.ENABLE_SANDBOX_CLEANUP_CRON !== 'false') {
    const intervalHours = parseInt(process.env.SANDBOX_CLEANUP_INTERVAL_HOURS || '24', 10);
    import('../services/sandbox-cleanup.service').then(({ cleanupSandboxCustomers }) => {
      trackIntervalStaggered(
        createExclusiveCronTask('sandbox-cleanup', async () => {
          const res = await cleanupSandboxCustomers();
          if (res.deletedCount > 0) {
            console.log(`[SANDBOX CLEANUP] ${res.deletedCount} data uji sandbox dihapus.`);
          }
        }),
        intervalHours * 60 * 60 * 1000
      );
      console.log(`Sandbox cleanup cron started (every ${intervalHours}h, staggered)`);
    }).catch(e => console.error('[SANDBOX CLEANUP START ERROR]', e));
  }

  // K-009: snapshot retensi/insentif bulanan otomatis (tgl 1 mulai 03:00 WIB).
  // Idempoten (upsert) dan tidak menimpa snapshot FINAL yang sudah dibekukan.
  if (process.env.ENABLE_STAFF_RETENTION_SNAPSHOT_CRON !== 'false') {
    let lastSnapshotKey = '';
    import('../services/staff-retention.service').then(({ staffRetentionService }) => {
      import('../services/media.service').then(({ getAllTenantIds }) => {
        trackInterval(
          createExclusiveCronTask('staff-retention-snapshot', async () => {
            const now = new Date();
            const wib = new Date(now.getTime() + 7 * 60 * 60 * 1000);
            if (wib.getUTCDate() !== 1 || wib.getUTCHours() < 3) return;

            const monthKey = wib.toISOString().slice(0, 7);
            if (lastSnapshotKey === monthKey) return;

            const tenantIds = await getAllTenantIds();
            const failures: string[] = [];
            for (const tId of tenantIds) {
              try {
                const res = await staffRetentionService.runScheduledMonthlySnapshot(tId, { now });
                console.log(
                  `[RETENTION SNAPSHOT] tenant ${tId} periode ${res.periodYear}-${res.periodMonth}: ` +
                    (res.skipped ? `dilewati (${res.skipReason})` : `${res.itemCount} staf, status ${res.status}`)
                );
              } catch (err: any) {
                failures.push(`${tId}: ${err?.message || err}`);
              }
            }
            if (failures.length > 0) {
              // Biarkan gagal agar status cron + alert K-005 menangkapnya; key
              // tidak diset sehingga putaran berikutnya mencoba lagi.
              throw new Error(`Snapshot retensi gagal untuk ${failures.length} tenant — ${failures.join('; ')}`);
            }
            lastSnapshotKey = monthKey;
          }),
          60 * 60 * 1000
        );
        console.log('Staff retention snapshot cron registered (tgl 1, mulai 03:00 WIB)');
      }).catch(e => console.error('[RETENTION SNAPSHOT MEDIA SERVICE ERROR]', e));
    }).catch(e => console.error('[RETENTION SNAPSHOT START ERROR]', e));
  }
}
