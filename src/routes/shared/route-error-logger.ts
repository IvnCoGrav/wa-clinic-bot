import type { FastifyRequest } from 'fastify';
import { appendLog } from '../../utils/log-sink';

/**
 * Mencatat error route HTTP 500 secara terstruktur tanpa mengubah kontrak respons
 * yang sudah ada (`reply.status(500).send(...)` tetap dijalankan oleh pemanggil).
 *
 * Jika dijalankan melalui `buildApp()`, `request.log.error` sudah dijembatani ke
 * `log-sink` via `createFastifyLogSinkStream()`. Jika dijalankan pada Fastify
 * standalone (unit test), fallback menulis langsung ke `appendLog` agar jejak
 * error tetap dapat diaudit.
 */
export function logRouteError(request: FastifyRequest, err: unknown, label: string): void {
  const errObj = err instanceof Error ? err : new Error(String(err || 'Unknown route error'));
  const hdr = request.headers['x-request-id'];
  const headerCorrId = Array.isArray(hdr) ? hdr[0] : hdr;
  const correlationId = (headerCorrId && String(headerCorrId).trim()) || String(request.id || '');
  const method = request.method;
  const url = request.url;

  try {
    request.log.error(
      {
        err: errObj,
        label,
        method,
        url,
        ...(correlationId ? { correlationId } : {}),
      },
      `[${label}] ${errObj.message}`
    );
  } catch {
    // safe-catch-ok: fallback ke appendLog bila Pino logger tidak tersedia pada mock request
  }

  const hasBridge = Boolean((request.server as any)?.__hasLogSinkStream);
  if (!hasBridge && process.env.LOG_SINK_MODE !== 'console') {
    appendLog('error', `[${label}] ${errObj.message}`, {
      source: 'route',
      method,
      url,
      ...(correlationId ? { correlationId } : {}),
      stack: errObj.stack ? errObj.stack.slice(0, 1200) : undefined,
    });
  }
}
