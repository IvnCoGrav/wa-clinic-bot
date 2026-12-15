/**
 * log-sink.ts — Pintu tunggal (single entry point) seluruh logging forensik.
 *
 * Menerima log dari console.*, Fastify Pino stream, Prisma event bridge,
 * safe-catch, dan process guards; melakukan redaksi secret + PII, menyertakan
 * correlationId dari AsyncLocalStorage, lalu menulis ke ring buffer (Admin UI)
 * dan rotating disk files (`logs/app-YYYY-MM-DD.log`).
 */

import fs from 'fs';
import path from 'path';
import { hashPiiPhone, sanitizeLogPayload } from './logger-sanitizer';
import { getLogDateString } from './log-date';
import { contextStorage } from './context';

export type LogLevel = 'log' | 'info' | 'warn' | 'error';

export interface LogEntry {
  id: number;
  ts: string;
  level: LogLevel;
  msg: string;
}

export type LogMetricKey =
  | 'silentCatchLogged'
  | 'cronFailures'
  | 'trackingFallback'
  | 'redisTransitionErrors'
  | 'fatalRestarts';

export interface LogSinkStats {
  log: number;
  info: number;
  warn: number;
  error: number;
  logDropped: number;
  logWriteFailures: number;
  silentCatchLogged: number;
  cronFailures: number;
  trackingFallback: number;
  redisTransitionErrors: number;
  fatalRestarts: number;
  queueLength: number;
  totalBytes: number;
}

export interface LogSinkConfig {
  logsDir: string;
  maxFileBytes: number;
  maxTotalBytes: number;
  maxQueueLines: number;
  allowFileWriteInTest: boolean;
}

const MAX_ENTRIES = 500;
const MAX_LOG_RETENTION_DAYS = 60;
const DEFAULT_MAX_FILE_MB = 10;
const DEFAULT_MAX_TOTAL_MB = 200;
const DEFAULT_MAX_QUEUE_LINES = 5000;
const WRITE_FAILURE_LOG_COOLDOWN_MS = 60_000;

const PHONE_PATTERN = /(?:\+?62|0)8[1-9]\d{6,11}/g;

const buffer: LogEntry[] = [];
let nextId = 1;
let writeQueue: string[] = [];
let isFlushing = false;
let rawStderrWriter: ((...args: unknown[]) => void) | null = null;
let lastWriteFailureLogAt = 0;

export function createUnrefFlushScheduler(
  hasPending: () => boolean,
  onFlush: () => Promise<void>,
  delayMs = 250
): { schedule: () => void; clear: () => void } {
  let timer: NodeJS.Timeout | null = null;
  const clear = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const schedule = () => {
    if (timer || !hasPending()) return;
    timer = setTimeout(() => {
      timer = null;
      void onFlush();
    }, delayMs);
    if ((timer as any).unref) {
      (timer as any).unref();
    }
  };
  return { schedule, clear };
}

const flushScheduler = createUnrefFlushScheduler(
  () => writeQueue.length > 0,
  () => flushWriteQueue()
);

let metrics = {
  logDropped: 0,
  logWriteFailures: 0,
  silentCatchLogged: 0,
  cronFailures: 0,
  trackingFallback: 0,
  redisTransitionErrors: 0,
  fatalRestarts: 0,
};

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function getDefaultConfig(): LogSinkConfig {
  return {
    logsDir: path.resolve(process.cwd(), 'logs'),
    maxFileBytes: parsePositiveInt(process.env.LOG_MAX_FILE_MB, DEFAULT_MAX_FILE_MB) * 1024 * 1024,
    maxTotalBytes: parsePositiveInt(process.env.LOG_MAX_TOTAL_MB, DEFAULT_MAX_TOTAL_MB) * 1024 * 1024,
    maxQueueLines: parsePositiveInt(process.env.LOG_MAX_QUEUE_LINES, DEFAULT_MAX_QUEUE_LINES),
    allowFileWriteInTest: false,
  };
}

let config: LogSinkConfig = getDefaultConfig();

export function setRawStderrWriter(writer: (...args: unknown[]) => void): void {
  rawStderrWriter = writer;
}

export function getRawStderrWriter(): ((...args: unknown[]) => void) | null {
  return rawStderrWriter;
}

export function configureLogSinkForTest(overrides: Partial<LogSinkConfig>): void {
  config = { ...getDefaultConfig(), ...overrides };
}

export function resetLogSinkForTest(): void {
  flushScheduler.clear();
  writeQueue = [];
  isFlushing = false;
  lastWriteFailureLogAt = 0;
  metrics = {
    logDropped: 0,
    logWriteFailures: 0,
    silentCatchLogged: 0,
    cronFailures: 0,
    trackingFallback: 0,
    redisTransitionErrors: 0,
    fatalRestarts: 0,
  };
  config = getDefaultConfig();
}

export function incrementLogMetric(key: LogMetricKey, delta = 1): void {
  metrics[key] += delta;
}

/**
 * Redaksi secret (Bearer, sk-*, URL DB berpassword, query param sensitif, cookie, password/token)
 * serta nomor HP (PII) sebelum entri ditulis ke ring buffer maupun file disk.
 */
export function redactSecretsAndPii(input: string): string {
  if (!input) return input;
  let out = input;

  // URL dengan credentials: postgres://user:pass@host -> postgres://user:[REDACTED_SECRET]@host
  out = out.replace(/([a-z][a-z0-9+.-]*:\/\/[^:\s/@]+:)([^@\s/]+)(@)/gi, '$1[REDACTED_SECRET]$3');
  // Bearer token
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, '$1[REDACTED_SECRET]');
  // sk-* API keys (OpenAI/DeepSeek/dll)
  out = out.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_SECRET]');
  // Cookie header values
  out = out.replace(/(\b(?:set-)?cookie\s*[:=]\s*)([^\s;\r\n]+(?:\s*;\s*[^\s;\r\n]+)*)/gi, '$1[REDACTED_SECRET]');
  // Query string / key=value sensitif (password, token, access_token, secret, api_key, apikey)
  out = out.replace(
    /(\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|token|authorization)\s*[=:]\s*)(["']?)[^\s&"',;)}\]]+\2/gi,
    '$1[REDACTED_SECRET]'
  );
  // PII nomor HP
  out = out.replace(PHONE_PATTERN, (match) => hashPiiPhone(match));

  return out;
}

export function safeStringifyLogArg(v: unknown): string {
  if (v instanceof Error) return `${v.name}: ${v.message}${v.stack ? '\n' + v.stack : ''}`;
  if (typeof v === 'string') return v;
  try {
    if (typeof v === 'object' && v !== null) {
      const sanitized = sanitizeLogPayload(v);
      const s = JSON.stringify(sanitized);
      return s || String(v);
    }
    return String(v);
  } catch {
    return String(v);
  }
}

function shouldWriteDisk(): boolean {
  return process.env.NODE_ENV !== 'test' || config.allowFileWriteInTest;
}

function reportWriteFailure(err: unknown): void {
  metrics.logWriteFailures += 1;
  const now = Date.now();
  if (now - lastWriteFailureLogAt < WRITE_FAILURE_LOG_COOLDOWN_MS) return;
  lastWriteFailureLogAt = now;
  const msg = err instanceof Error ? err.message : String(err);
  if (rawStderrWriter) {
    rawStderrWriter(`[LOG BUFFER WRITE ERROR] total=${metrics.logWriteFailures}: ${msg}`);
  }
}

function ensureLogsDir(): void {
  if (!fs.existsSync(config.logsDir)) {
    fs.mkdirSync(config.logsDir, { recursive: true });
  }
}

function getAppLogFilePath(d = new Date()): string {
  return path.join(config.logsDir, `app-${getLogDateString(d)}.log`);
}

function nextRotatedFilePath(dateStr: string): string {
  let index = 1;
  while (fs.existsSync(path.join(config.logsDir, `app-${dateStr}.${index}.log`))) {
    index += 1;
  }
  return path.join(config.logsDir, `app-${dateStr}.${index}.log`);
}

function listAppLogFiles(): Array<{ name: string; fullPath: string; size: number; mtimeMs: number }> {
  if (!fs.existsSync(config.logsDir)) return [];
  const entries = fs.readdirSync(config.logsDir);
  const files: Array<{ name: string; fullPath: string; size: number; mtimeMs: number }> = [];
  for (const name of entries) {
    if (!name.startsWith('app-') || !name.endsWith('.log')) continue;
    const fullPath = path.join(config.logsDir, name);
    try {
      const st = fs.statSync(fullPath);
      if (st.isFile()) {
        files.push({ name, fullPath, size: st.size, mtimeMs: st.mtimeMs });
      }
    } catch {
      // safe-catch-ok: file log bisa saja sedang di-rotate/dihapus paralel saat stat
    }
  }
  return files;
}

function enforceTotalLogBudget(activeFilePath: string): void {
  const files = listAppLogFiles();
  let totalBytes = files.reduce((sum, f) => sum + f.size, 0);
  if (totalBytes <= config.maxTotalBytes) return;

  const sorted = files.slice().sort((a, b) => {
    if (a.fullPath === activeFilePath && b.fullPath !== activeFilePath) return 1;
    if (b.fullPath === activeFilePath && a.fullPath !== activeFilePath) return -1;
    if (a.mtimeMs !== b.mtimeMs) return a.mtimeMs - b.mtimeMs;
    return a.name.localeCompare(b.name);
  });

  for (const f of sorted) {
    if (totalBytes <= config.maxTotalBytes) break;
    if (f.fullPath === activeFilePath && sorted.length > 1) continue;
    try {
      fs.unlinkSync(f.fullPath);
      totalBytes -= f.size;
    } catch (err) {
      reportWriteFailure(err);
    }
  }
}

function writeChunkWithRotationSync(lines: string[]): void {
  if (lines.length === 0) return;
  ensureLogsDir();
  const now = new Date();
  const dateStr = getLogDateString(now);
  const activePath = getAppLogFilePath(now);

  let currentSize = 0;
  try {
    if (fs.existsSync(activePath)) {
      currentSize = fs.statSync(activePath).size;
    }
  } catch {
    currentSize = 0;
  }

  let batch: string[] = [];
  let batchBytes = 0;

  const flushBatch = () => {
    if (batch.length === 0) return;
    const payload = batch.join('\n') + '\n';
    fs.appendFileSync(activePath, payload, 'utf8');
    currentSize += Buffer.byteLength(payload, 'utf8');
    batch = [];
    batchBytes = 0;
  };

  for (const line of lines) {
    const lineWithNlBytes = Buffer.byteLength(line, 'utf8') + 1;
    if (currentSize + batchBytes + lineWithNlBytes > config.maxFileBytes && (currentSize > 0 || batch.length > 0)) {
      flushBatch();
      if (fs.existsSync(activePath) && currentSize > 0) {
        const rotatedPath = nextRotatedFilePath(dateStr);
        fs.renameSync(activePath, rotatedPath);
        currentSize = 0;
      }
    }
    batch.push(line);
    batchBytes += lineWithNlBytes;
  }

  flushBatch();
  enforceTotalLogBudget(activePath);
}

async function flushWriteQueue(): Promise<void> {
  if (isFlushing || writeQueue.length === 0) return;
  if (!shouldWriteDisk()) {
    writeQueue = [];
    return;
  }

  isFlushing = true;
  const chunk = writeQueue.splice(0, writeQueue.length);
  try {
    writeChunkWithRotationSync(chunk);
  } catch (err) {
    reportWriteFailure(err);
  } finally {
    isFlushing = false;
    if (writeQueue.length > 0) {
      flushScheduler.schedule();
    }
  }
}

export async function flushLogSink(): Promise<void> {
  flushScheduler.clear();
  await flushWriteQueue();
}

export function flushLogSinkSync(): void {
  flushScheduler.clear();
  if (!shouldWriteDisk()) {
    writeQueue = [];
    return;
  }
  if (writeQueue.length === 0) return;
  const chunk = writeQueue.splice(0, writeQueue.length);
  try {
    writeChunkWithRotationSync(chunk);
  } catch (err) {
    reportWriteFailure(err);
  }
}

/**
 * Ingest tunggal seluruh log sistem. Tidak pernah melempar exception.
 */
export function appendLog(level: LogLevel, rawMsg: string, meta?: Record<string, unknown>): void {
  try {
    const store = contextStorage.getStore();
    const correlationId =
      (meta?.correlationId ? String(meta.correlationId) : undefined) || store?.correlationId;

    const cleanMeta = meta ? sanitizeLogPayload(meta) : undefined;
    const hasMetaKeys = cleanMeta && Object.keys(cleanMeta).length > 0;
    let combined = rawMsg;

    if (correlationId && !combined.includes(correlationId)) {
      combined = `[CorrelationID: ${correlationId}] ${combined}`;
    }
    if (hasMetaKeys) {
      combined = `${combined} ${JSON.stringify(cleanMeta)}`;
    }

    const msg = redactSecretsAndPii(combined);
    const ts = new Date().toISOString();
    const entry: LogEntry = { id: nextId++, ts, level, msg };

    buffer.push(entry);
    if (buffer.length > MAX_ENTRIES) {
      buffer.splice(0, buffer.length - MAX_ENTRIES);
    }

    if (shouldWriteDisk()) {
      const fileObj: Record<string, unknown> = { ts, level, msg };
      if (correlationId) fileObj.correlationId = correlationId;
      const fileLine = JSON.stringify(fileObj);

      if (writeQueue.length >= config.maxQueueLines) {
        writeQueue.shift();
        metrics.logDropped += 1;
      }
      writeQueue.push(fileLine);

      if (writeQueue.length >= 100) {
        flushScheduler.clear();
        void flushWriteQueue();
      } else {
        flushScheduler.schedule();
      }
    }
  } catch (err) {
    reportWriteFailure(err);
  }
}

export async function rehydrateLogSink(): Promise<void> {
  if (process.env.NODE_ENV === 'test') return;

  try {
    ensureLogsDir();
    const todayPath = getAppLogFilePath();
    const loadedEntries: LogEntry[] = [];

    const readEntriesFromFile = async (filePath: string) => {
      if (!fs.existsSync(filePath)) return [];
      let content = '';
      try {
        const stat = await fs.promises.stat(filePath);
        const CHUNK_SIZE = 256 * 1024;
        if (stat.size <= CHUNK_SIZE) {
          content = await fs.promises.readFile(filePath, 'utf8');
        } else {
          const handle = await fs.promises.open(filePath, 'r');
          try {
            const buf = Buffer.alloc(CHUNK_SIZE);
            await handle.read(buf, 0, CHUNK_SIZE, stat.size - CHUNK_SIZE);
            content = buf.toString('utf8');
            const firstNl = content.indexOf('\n');
            if (firstNl !== -1) content = content.slice(firstNl + 1);
          } finally {
            await handle.close();
          }
        }
      } catch {
        return [];
      }

      const lines = content.trim().split('\n').filter(Boolean);
      const entries: LogEntry[] = [];
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line);
          if (parsed.ts && parsed.level && parsed.msg) {
            entries.push({
              id: nextId++,
              ts: parsed.ts,
              level: parsed.level as LogLevel,
              msg: parsed.msg,
            });
          }
        } catch {
          const match = line.match(/^\[(.*?)\]\s*\[(.*?)\]\s*(.*)$/);
          if (match) {
            entries.push({
              id: nextId++,
              ts: match[1],
              level: (match[2].toLowerCase() as LogLevel) || 'log',
              msg: match[3],
            });
          }
        }
      }
      return entries;
    };

    const todayEntries = await readEntriesFromFile(todayPath);
    loadedEntries.push(...todayEntries);

    if (loadedEntries.length < 150) {
      const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const yesterdayPath = getAppLogFilePath(yesterday);
      const yesterdayEntries = await readEntriesFromFile(yesterdayPath);
      loadedEntries.unshift(...yesterdayEntries);
    }

    if (loadedEntries.length > 0) {
      const recent = loadedEntries.slice(-MAX_ENTRIES);
      const existing = [...buffer];
      buffer.length = 0;
      buffer.push(...recent);
      for (const ex of existing) {
        if (!buffer.some((b) => b.ts === ex.ts && b.msg === ex.msg)) {
          buffer.push(ex);
        }
      }
      if (buffer.length > MAX_ENTRIES) {
        buffer.splice(0, buffer.length - MAX_ENTRIES);
      }
    }

    void cleanOldLogFiles();
  } catch (err: any) {
    console.warn('[LOG BUFFER] Gagal rehydrate log buffer:', err?.message || err);
  }
}

export async function cleanOldLogFiles(daysToKeep = MAX_LOG_RETENTION_DAYS): Promise<number> {
  if (!shouldWriteDisk()) return 0;
  let deletedCount = 0;

  try {
    if (!fs.existsSync(config.logsDir)) return 0;
    const files = await fs.promises.readdir(config.logsDir);
    const now = Date.now();
    const maxAgeMs = daysToKeep * 24 * 60 * 60 * 1000;

    for (const file of files) {
      if (!file.startsWith('app-') && !file.startsWith('llm-')) continue;
      const fullPath = path.join(config.logsDir, file);
      try {
        const stats = await fs.promises.stat(fullPath);
        if (now - stats.mtimeMs > maxAgeMs) {
          await fs.promises.unlink(fullPath);
          deletedCount++;
        }
      } catch (err) {
        reportWriteFailure(err);
      }
    }
  } catch (err) {
    reportWriteFailure(err);
  }

  return deletedCount;
}

export function getLogBuffer(limit = 200, level?: LogLevel | 'all'): LogEntry[] {
  const filtered = level && level !== 'all' ? buffer.filter((e) => e.level === level) : buffer;
  return filtered.slice(-limit).reverse();
}

export function getLogBufferStats(): Record<LogLevel, number> {
  const stats: Record<LogLevel, number> = { log: 0, info: 0, warn: 0, error: 0 };
  for (const e of buffer) stats[e.level] += 1;
  return stats;
}

export function getLogSinkStats(): LogSinkStats {
  let totalBytes = 0;
  try {
    totalBytes = listAppLogFiles().reduce((sum, f) => sum + f.size, 0);
  } catch {
    totalBytes = 0;
  }
  return {
    ...getLogBufferStats(),
    ...metrics,
    queueLength: writeQueue.length,
    totalBytes,
  };
}
