/**
 * clientErrorReporter.ts — Pelapor error frontend ke backend (/api/admin/client-errors
 * atau /api/staff/client-errors) dengan scrubbing PII/token, dedup fingerprint,
 * batching, dan pengaman agar tidak berjalan saat test offline.
 */

export interface ClientErrorPayload {
  message: string;
  stack?: string;
  route?: string;
  buildVersion?: string;
  kind?: string;
  scope?: string;
}

const REPORT_COOLDOWN_MS = 30_000;
const MAX_BATCH = 20;
const FLUSH_DELAY_MS = 1000;

const recentFingerprints = new Map<string, number>();
let queue: ClientErrorPayload[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let installed = false;
let forceEnableForTest = false;

export function configureClientErrorReporterForTest(opts: { forceEnable?: boolean }): void {
  forceEnableForTest = Boolean(opts.forceEnable);
}

export function resetClientErrorReporterForTest(): void {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  queue = [];
  recentFingerprints.clear();
  installed = false;
  forceEnableForTest = false;
}

function isTestEnvironment(): boolean {
  if (forceEnableForTest) {
    return typeof window === 'undefined' || typeof fetch !== 'function';
  }
  try {
    if (typeof process !== 'undefined' && process.env?.NODE_ENV === 'test') return true;
    const metaEnv = (import.meta as any)?.env;
    if (metaEnv && metaEnv.MODE === 'test') return true;
  } catch {
    // safe-catch-ok: fallback deteksi environment
  }
  return typeof window === 'undefined' || typeof fetch !== 'function';
}

function scrubClientText(raw: string): string {
  if (!raw) return raw;
  return raw
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, '$1[REDACTED]')
    .replace(/(\b(?:token|password|secret|api[_-]?key)\s*[=:]\s*)[^\s&"',;)}\]]+/gi, '$1[REDACTED]')
    .replace(/(?:\+?62|0)8[1-9]\d{6,11}/g, '[PHONE]');
}

function resolveEndpoint(): string {
  const pathname = typeof window !== 'undefined' ? window.location.pathname : '';
  if (pathname.startsWith('/admin/staff') || pathname.startsWith('/staff')) {
    return '/api/staff/client-errors';
  }
  return '/api/admin/client-errors';
}

export function flushClientErrors(keepalive = false): void {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (queue.length === 0 || isTestEnvironment()) {
    queue = [];
    return;
  }

  const batch = queue.splice(0, MAX_BATCH);
  const endpoint = resolveEndpoint();

  try {
    void fetch(endpoint, {
      method: 'POST',
      credentials: 'include',
      keepalive,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ errors: batch }),
    }).catch(() => {
      // safe-catch-ok: pengiriman telemetri error frontend tidak boleh memicu loop error
    });
  } catch {
    // safe-catch-ok: guard sinkron jika fetch diblokir browser
  }
}

export function reportClientError(input: ClientErrorPayload | unknown, defaultScope?: string): void {
  if (isTestEnvironment()) return;

  let item: ClientErrorPayload;
  if (input && typeof input === 'object' && 'message' in input && typeof (input as any).message === 'string') {
    const raw = input as ClientErrorPayload;
    item = {
      message: scrubClientText(raw.message).slice(0, 500),
      stack: raw.stack ? scrubClientText(raw.stack).slice(0, 1500) : undefined,
      route: raw.route || (typeof window !== 'undefined' ? window.location.pathname : '/'),
      buildVersion: raw.buildVersion,
      kind: raw.kind || 'error',
      scope: raw.scope || defaultScope,
    };
  } else {
    const err = input instanceof Error ? input : new Error(String(input || 'Unknown client error'));
    item = {
      message: scrubClientText(err.message || 'Unknown client error').slice(0, 500),
      stack: err.stack ? scrubClientText(err.stack).slice(0, 1500) : undefined,
      route: typeof window !== 'undefined' ? window.location.pathname : '/',
      kind: 'error',
      scope: defaultScope,
    };
  }

  if (!item.message) return;

  const now = Date.now();
  const fp = `${item.kind || 'error'}:${item.scope || ''}:${item.message.slice(0, 80)}`;
  const lastAt = recentFingerprints.get(fp) || 0;
  if (now - lastAt < REPORT_COOLDOWN_MS) return;

  if (recentFingerprints.size > 500) {
    recentFingerprints.clear();
  }
  recentFingerprints.set(fp, now);

  if (queue.length >= MAX_BATCH) {
    queue.shift();
  }
  queue.push(item);

  if (!flushTimer) {
    flushTimer = setTimeout(() => flushClientErrors(false), FLUSH_DELAY_MS);
  }
}

export function installGlobalErrorReporter(): void {
  if (installed || isTestEnvironment()) return;
  installed = true;

  window.addEventListener('error', (event) => {
    reportClientError({
      message: event.message || event.error?.message || 'Uncaught window error',
      stack: event.error?.stack,
      kind: 'window.error',
      scope: event.filename ? `${event.filename}:${event.lineno}` : undefined,
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    const msg = reason instanceof Error ? reason.message : String(reason || 'Unhandled promise rejection');
    const stack = reason instanceof Error ? reason.stack : undefined;
    reportClientError({
      message: msg,
      stack,
      kind: 'unhandledrejection',
    });
  });

  window.addEventListener('pagehide', () => flushClientErrors(true));
}
