import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { conversationService, buildConversationUpdatedPayload } from '../../services/conversation.service';
import { getLiveChatHub } from '../../services/live-chat-hub.service';
import { resolveSessionTenantId } from './route-helpers';
import { logRouteError } from '../shared/route-error-logger';
import { logBestEffortError } from '../../utils/safe-catch';
import { whatsappProviderService } from '../../services/whatsapp-provider.service';
import { pinSyncService, type PinPrecheckResult } from '../../services/pin-sync.service';

/**
 * livechat-pin.route.ts — Semat/lepas sematan percakapan (Pin/Unpin).
 *
 * Dipisah dari `livechat.subroute.ts` (2026-12-14) agar file induk tetap di
 * bawah batas 1500 baris (mandat Anti-Bloat / anti God Object). Pin percakapan
 * tersimpan internal (DB + SSE). Sinkronisasi ke WhatsApp via WAHA App State
 * HANYA bila flag tenant `sync_pin_to_whatsapp` aktif (#387) — default ON
 * sejak 2026-12-30 (permintaan user), sebelumnya OFF (#387).
 *
 * Route ini sengaja tidak mengakses Prisma: seluruh baca/tulis lewat
 * `conversationService` (architecture gate: budget Prisma route = 0).
 */

/**
 * PATCH /api/admin/live-chat/conversations/:id/pin
 * Alias backward-compat: PATCH /api/admin/conversations/:id/pin
 * Menyematkan / melepas sematan percakapan (Pin/Unpin).
 */
export function registerLiveChatPinRoutes(fastify: FastifyInstance): void {
  const togglePinConversationHandler = async (
    request: FastifyRequest<{
      Params: { id: string };
      Body: { isPinned?: boolean };
    }>,
    reply: FastifyReply
  ) => {
    const { id } = request.params;
    const { isPinned } = request.body || {};
    const tenantId = resolveSessionTenantId(request);

    // Kontrak deterministik: target state wajib eksplisit (anti TOCTOU).
    if (typeof isPinned !== 'boolean') {
      return reply.status(400).send({
        success: false,
        error: 'Body wajib memuat isPinned (boolean).',
      });
    }

    // Pre-check read-only (Fase 4): baca status pin WA satu percakapan.
    // Bila WA sudah sesuai target, write WAHA dilewati (branch 'already'
    // di bawah). Gagal baca tidak memblokir: fallback aksi normal.
    let precheck: PinPrecheckResult = { status: 'unknown' };
    try {
      precheck = await pinSyncService.precheckPinAction(tenantId, id, isPinned);
    } catch (precheckErr) {
      logBestEffortError('livechat.pin_precheck', precheckErr);
      precheck = { status: 'unavailable' };
    }

    try {
      const updated = await conversationService.togglePinConversation(id, tenantId, isPinned);
      const status = await conversationService.getPinStatus(id, tenantId);

      if (!updated) {
        // Bedakan "tidak ada" vs "DB tidak terjangkau" — memory fallback buta.
        if (!status.reachable) {
          return reply.status(503).send({
            success: false,
            degraded: true,
            error: 'Database belum tersedia; status sematan belum bisa disimpan.',
          });
        }
        if (!status.exists) {
          return reply.status(404).send({ success: false, error: 'Percakapan tidak ditemukan.' });
        }
        return reply.status(503).send({
          success: false,
          degraded: true,
          error: 'Status sematan belum bisa disimpan; coba lagi.',
        });
      }

      // GERBANG paritas T-01: memory fallback tidak boleh diklaim "tersimpan",
      // dan status sematan palsu tidak boleh disiarkan ke dashboard lain.
      if (!status.reachable || !status.exists || status.isPinned !== isPinned) {
        return reply.status(200).send({
          success: true,
          degraded: true,
          isPinned: updated.is_pinned,
          message: 'Status sematan disimpan lokal, tetapi database belum tersinkron.',
        });
      }

      // Broadcast update via LiveChatHub
      try {
        const hub = getLiveChatHub();
        await hub.publish({
          type: 'conversation.updated',
          tenantId,
          payload: buildConversationUpdatedPayload(updated),
        });
      } catch (_scErr4) { logBestEffortError('livechat.livechat_hub', _scErr4); }

      // Pre-check 'already': WhatsApp sudah sesuai target — jangan kirim
      // write pin/unpin lagi. State lokal + SSE di atas sudah diselaraskan.
      if (precheck.status === 'already') {
        return reply.status(200).send({
          success: true,
          isPinned: updated.is_pinned,
          wahaSync: 'already',
          wahaAlreadySynced: true,
          status: isPinned ? 'already_pinned' : 'already_unpinned',
          message: isPinned
            ? 'Percakapan sudah disematkan di WhatsApp.'
            : 'Percakapan sudah tidak disematkan di WhatsApp.',
        });
      }
      if (precheck.status === 'unknown' || precheck.status === 'unavailable') {
        console.warn(`[PIN PRECHECK] tenant=${tenantId} conv=${id} status=${precheck.status} -> fallback aksi normal`);
      }

      // Sinkronisasi pin ke WhatsApp (App State) — hanya bila flag tenant aktif.
      // Kegagalan sinkron TIDAK membatalkan pin internal; dilaporkan jujur
      // sebagai `wahaSync` agar UI tidak mengklaim WhatsApp sudah berubah.
      let wahaSync: 'ok' | 'failed' | 'disabled' = 'disabled';
      let wahaSyncError: string | undefined;
      try {
        const syncResult = await whatsappProviderService.syncPinToWhatsAppForConversation(tenantId, id, isPinned);
        wahaSync = syncResult.status;
        wahaSyncError = syncResult.error;
      } catch (syncErr: any) {
        wahaSync = 'failed';
        wahaSyncError = syncErr?.message || 'Sinkronisasi pin ke WhatsApp gagal.';
        logBestEffortError('livechat.pin_whatsapp_sync', syncErr);
      }

      return reply.status(200).send({
        success: true,
        isPinned: updated.is_pinned,
        wahaSync,
        ...(wahaSyncError ? { wahaSyncError } : {}),
        message: updated.is_pinned ? 'Percakapan berhasil disematkan.' : 'Sematan percakapan dilepas.',
      });
    } catch (err: any) {
      logRouteError(request, err, 'admin.livechat.pin');
      return reply.status(500).send({ success: false, error: err.message || 'Gagal mengubah status sematan' });
    }
  };

  fastify.patch('/api/admin/live-chat/conversations/:id/pin', togglePinConversationHandler);
  fastify.patch('/api/admin/conversations/:id/pin', togglePinConversationHandler);

  // Refresh status pin satu percakapan dari WhatsApp (request-driven,
  // targeted — DIPICU dashboard saat percakapan dibuka / tab terlihat /
  // SSE reconnect; TIDAK ADA cron/polling). Tenant dari sesi (helper
  // existing); route terdaftar di dalam adminRoutes sehingga preHandler
  // auth + RBAC scope admin berlaku sama seperti route pin PATCH.
  fastify.post('/api/admin/live-chat/conversations/:id/pin/refresh', async (request, reply) => {
    const { id } = request.params as { id: string };
    const tenantId = resolveSessionTenantId(request);
    try {
      const result = await pinSyncService.refreshConversationPin(tenantId, id);
      if (result.status === 'not_found') {
        return reply.status(404).send({ success: false, error: 'Percakapan tidak ditemukan.' });
      }
      return reply.status(200).send({ success: true, ...result });
    } catch (err: any) {
      logRouteError(request, err, 'admin.livechat.pin_refresh');
      return reply.status(500).send({ success: false, error: err?.message || 'Gagal menyegarkan status sematan.' });
    }
  });
}
