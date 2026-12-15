import crypto from 'crypto';
import { appendLog, flushLogSinkSync, getRawStderrWriter, incrementLogMetric } from '../utils/log-sink';

let guardsRegistered = false;

export type FatalKind = 'uncaughtException' | 'unhandledRejection';

function buildFatalFingerprint(kind: FatalKind, message: string): string {
  return crypto.createHash('sha256').update(`${kind}:${message}`).digest('hex').slice(0, 12);
}

export function handleFatalProcessError(
  kind: FatalKind,
  errOrReason: unknown,
  opts?: { exit?: (code: number) => void }
): void {
  const errObj = errOrReason instanceof Error ? errOrReason : new Error(String(errOrReason));
  const message = errObj.message || String(errOrReason);
  const fingerprint = buildFatalFingerprint(kind, message);
  const fatalLine = `[FATAL][${kind}][fp:${fingerprint}] ${message}`;

  incrementLogMetric('fatalRestarts');
  appendLog('error', fatalLine, {
    kind,
    fingerprint,
    stack: errObj.stack ? errObj.stack.slice(0, 1500) : undefined,
  });

  const stderrWriter = getRawStderrWriter();
  if (stderrWriter) {
    stderrWriter(fatalLine, errObj.stack || '');
  } else {
    process.stderr.write(`${fatalLine}\n${errObj.stack || ''}\n`);
  }

  flushLogSinkSync();

  if (kind === 'unhandledRejection' && process.env.EXIT_ON_UNHANDLED_REJECTION === 'false') {
    return;
  }

  const exitFn = opts?.exit || ((code: number) => process.exit(code));
  exitFn(1);
}

export function registerProcessGuards(): void {
  if (guardsRegistered) return;
  guardsRegistered = true;

  process.on('uncaughtException', (err: Error) => {
    handleFatalProcessError('uncaughtException', err);
  });

  process.on('unhandledRejection', (reason: unknown) => {
    handleFatalProcessError('unhandledRejection', reason);
  });
}
