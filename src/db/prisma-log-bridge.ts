import { AsyncLocalStorage } from 'async_hooks';
import { appendLog, getRawStderrWriter } from '../utils/log-sink';

const trackingCodeRetryStorage = new AsyncLocalStorage<boolean>();

export function runWithTrackingCodeRetryContext<T>(fn: () => T): T {
  return trackingCodeRetryStorage.run(true, fn);
}

function mapPrismaLogArgs(event: any): string {
  if (!event) return 'Unknown Prisma event';
  if (typeof event === 'string') return event;
  return String(event.message || event.target || JSON.stringify(event));
}

export function attachPrismaLogBridge(client: any): void {
  if (!client || typeof client.$on !== 'function') return;

  client.$on('error', (e: any) => {
    const msg = mapPrismaLogArgs(e);
    const inTrackingRetry = trackingCodeRetryStorage.getStore() === true;
    const isTrackingCodeP2002 =
      inTrackingRetry && /Unique constraint failed/i.test(msg) && /trackingCode/i.test(msg);

    if (isTrackingCodeP2002) {
      appendLog('warn', '[PRISMA P2002 RETRY] Tracking code collision retry');
      return;
    }

    const line = `[PRISMA ERROR] ${msg}`;
    if (process.env.LOG_SINK_MODE !== 'console') {
      appendLog('error', line);
    }
    const rawErr = getRawStderrWriter();
    if (rawErr) {
      rawErr(line);
    } else if (process.env.NODE_ENV !== 'test') {
      process.stderr.write(`${line}\n`);
    }
  });

  client.$on('warn', (e: any) => {
    const msg = mapPrismaLogArgs(e);
    if (process.env.LOG_SINK_MODE !== 'console') {
      appendLog('warn', `[PRISMA WARN] ${msg}`);
    }
  });
}
