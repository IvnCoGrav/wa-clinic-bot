import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { getLiveChatHub } from '../../services/live-chat-hub.service';
import { createMonotonicSseSequencer } from '../../utils/sse-sequence';
import { sanitizeStaffHubPayload } from '../../utils/pii-masker';
import { createSseCleanup } from '../../utils/sse-lifecycle';
import { resolveSessionTenantId } from './route-helpers';

/**
 * Fase 0.4: penomoran event SSE monotonik proses-wide (bukan acak). Klien admin
 * memakai id ini untuk mendeteksi gap saat tab tidur lalu bangun; bila gap
 * terdeteksi klien merekonsiliasi via loadChats/loadThread (lihat LiveChatMonitor).
 */
const liveChatSseSeq = createMonotonicSseSequencer();

/**
 * GET /api/admin/live-chat/events — Server-Sent Events real-time Live Chat.
 *
 * Dipisah dari `livechat.subroute.ts` (2026-12-01) agar file induk tetap di
 * bawah batas 1500 baris dan lifecycle SSE punya satu seam kanonis
 * (`src/utils/sse-lifecycle.ts`).
 *
 * A-004: penutupan koneksi oleh klien (refresh/navigasi SPA) BUKAN error server.
 * `logLevel: 'silent'` mematikan access/error log per-request untuk route ini;
 * error nyata tetap dicatat lewat console.*.
 */
export function registerLiveChatEventsRoute(fastify: FastifyInstance): void {
  fastify.get(
    '/api/admin/live-chat/events',
    { logLevel: 'silent' },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const tenantId = (request as any).adminSession?.tenant_id || resolveSessionTenantId(request);

      reply.hijack();

      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform, no-store',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      reply.raw.write('retry: 3000\n\n');

      let closed = false;
      let unsubscribe: (() => void) | null = null;

      // Event staf (GPS/nama+alamat pasien) hanya untuk peran operasional.
      const STAFF_OPS_EVENTS = new Set([
        'staff.telemetry_updated',
        'staff.task_assigned',
        'staff.delay_alert',
      ]);
      const role = String((request as any).staffRole || '').toUpperCase();
      const canSeeStaffOps = !role || role === 'SUPER_ADMIN' || role === 'SPV_CS';
      const seesFullPhone = !role || role === 'SUPER_ADMIN' || role === 'SPV_CS' || role === 'ADMIN_CS';

      const sendEvent = (event: any) => {
        if (closed) return;
        if (STAFF_OPS_EVENTS.has(event.type) && !canSeeStaffOps) return;
        try {
          const eventId = liveChatSseSeq.next();
          let payload = event.payload || {};
          if (
            event.type === 'message.created' ||
            event.type === 'message.updated' ||
            event.type === 'message.status_updated'
          ) {
            payload = sanitizeStaffHubPayload(payload, event.type, { maskPhone: !seesFullPhone });
          }
          const data = JSON.stringify(payload);
          reply.raw.write(`id: ${eventId}\nevent: ${event.type}\ndata: ${data}\n\n`);
        } catch (err: any) {
          console.error('[LIVE CHAT SSE] Failed to serialize event:', err.message);
        }
      };

      const heartbeat = setInterval(() => {
        if (closed) return;
        try {
          reply.raw.write('event: ping\ndata: {}\n\n');
        } catch {
          cleanup();
        }
      }, 10000);
      if ((heartbeat as any).unref) (heartbeat as any).unref();

      const cleanup = createSseCleanup({
        raw: reply.raw,
        heartbeat,
        unsubscribe: () => unsubscribe?.(),
        onClose: () => {
          closed = true;
        },
      });
      request.raw.once('close', cleanup);
      reply.raw.once('close', cleanup);
      // 'error' pada socket (ECONNRESET/premature close) bukan kegagalan handler.
      reply.raw.once('error', cleanup);

      try {
        unsubscribe = await getLiveChatHub().subscribe(tenantId, sendEvent);
        if (closed) cleanup();
      } catch (err: any) {
        console.error('[LIVE CHAT SSE] Subscribe hub gagal:', err.message);
        cleanup();
      }
    }
  );
}
