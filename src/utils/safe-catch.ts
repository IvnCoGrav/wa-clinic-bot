import { appendLog, getRawStderrWriter, incrementLogMetric } from './log-sink';

interface FingerprintState {
  windowStart: number;
  countInWindow: number;
  burstUsed: boolean;
  suppressed: number;
  lastReportAt: number;
}

const WINDOW_MS = 60_000;
const SUPPRESSED_REPORT_MS = 5 * 60_000;
const MAX_TRACKED_FINGERPRINTS = 2000;

const fingerprintMap = new Map<string, FingerprintState>();

export function resetSafeCatchForTest(): void {
  fingerprintMap.clear();
}

function pruneMapIfNeeded(): void {
  if (fingerprintMap.size <= MAX_TRACKED_FINGERPRINTS) return;
  const oldestKey = fingerprintMap.keys().next().value;
  if (oldestKey !== undefined) {
    fingerprintMap.delete(oldestKey);
  }
}

/**
 * Logger terstruktur untuk blok catch best-effort (fail-soft).
 * Tidak pernah melempar exception; membatasi banjir log per fingerprint
 * (3x di jendela 60 detik pertama, lalu maksimal 1x/60 detik) dan menyertakan
 * jumlah error yang ditahan setiap 5 menit.
 */
export function logBestEffortError(
  scope: string,
  err: unknown,
  meta?: Record<string, unknown>,
  opts?: { level?: 'warn' | 'error' }
): void {
  if (process.env.SILENT_CATCH_LOG === 'off') return;

  const message = err instanceof Error ? err.message : String(err || 'unknown error');
  if (
    process.env.NODE_ENV === 'test' &&
    process.env.LOG_OFFLINE_MOCK_ERRORS !== 'true' &&
    /Database offline/i.test(message)
  ) {
    return;
  }

  const now = Date.now();
  const fp = `${scope}:${message.slice(0, 80)}`;
  let state = fingerprintMap.get(fp);

  if (!state) {
    pruneMapIfNeeded();
    state = {
      windowStart: now,
      countInWindow: 0,
      burstUsed: false,
      suppressed: 0,
      lastReportAt: now,
    };
    fingerprintMap.set(fp, state);
  } else if (now - state.windowStart >= WINDOW_MS) {
    if (state.countInWindow >= 3) {
      state.burstUsed = true;
    }
    state.windowStart = now;
    state.countInWindow = 0;
  }

  const windowLimit = state.burstUsed ? 1 : 3;
  if (state.countInWindow >= windowLimit) {
    state.suppressed += 1;
    return;
  }

  state.countInWindow += 1;
  let suppressedNote: number | undefined;
  if (state.suppressed > 0 && now - state.lastReportAt >= SUPPRESSED_REPORT_MS) {
    suppressedNote = state.suppressed;
    state.suppressed = 0;
    state.lastReportAt = now;
  }

  const level = opts?.level || 'warn';
  const payloadMeta: Record<string, unknown> = {
    ...(meta || {}),
    ...(suppressedNote ? { suppressedLast5m: suppressedNote } : {}),
  };

  incrementLogMetric('silentCatchLogged');
  const line = `[SAFE-CATCH:${scope}] ${message}`;
  appendLog(level, line, Object.keys(payloadMeta).length > 0 ? payloadMeta : undefined);

  const rawWriter = getRawStderrWriter();
  if (rawWriter && process.env.NODE_ENV !== 'test') {
    rawWriter(line);
  }
}
