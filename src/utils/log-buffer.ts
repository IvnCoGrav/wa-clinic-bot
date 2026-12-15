/**
 * Log Buffer — adapter console.* menuju log-sink tunggal (src/utils/log-sink.ts).
 * Mempertahankan seluruh API ekspor lama agar pemanggil eksisting tetap kompatibel.
 */

import {
  appendLog,
  cleanOldLogFiles,
  configureLogSinkForTest,
  flushLogSink,
  flushLogSinkSync,
  getLogBuffer,
  getLogBufferStats,
  getLogSinkStats,
  LogEntry,
  LogLevel,
  LogSinkStats,
  rehydrateLogSink,
  resetLogSinkForTest,
  safeStringifyLogArg,
  setRawStderrWriter,
} from './log-sink';

export type { LogEntry, LogLevel, LogSinkStats as LogPipelineStats };
export {
  cleanOldLogFiles,
  flushLogSink,
  flushLogSinkSync,
  getLogBuffer,
  getLogBufferStats,
  getLogSinkStats as getLogPipelineStats,
  configureLogSinkForTest as configureLogBufferForTest,
  resetLogSinkForTest as resetLogBufferForTest,
  rehydrateLogSink as rehydrateLogBuffer,
};

let installed = false;

export function installLogBuffer(): void {
  if (installed) return;
  installed = true;

  const orig = {
    log: console.log.bind(console),
    info: console.info.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console),
  };
  setRawStderrWriter(orig.error);

  const forward = (level: LogLevel, args: unknown[]) => {
    const rawMsg = args.map((a) => safeStringifyLogArg(a)).join(' ');
    appendLog(level, rawMsg);
  };

  console.log = (...args: unknown[]) => {
    forward('log', args);
    orig.log(...args);
  };
  console.info = (...args: unknown[]) => {
    forward('info', args);
    orig.info(...args);
  };
  console.warn = (...args: unknown[]) => {
    forward('warn', args);
    orig.warn(...args);
  };
  console.error = (...args: unknown[]) => {
    forward('error', args);
    orig.error(...args);
  };
}

export function isLogBufferInstalled(): boolean {
  return installed;
}
