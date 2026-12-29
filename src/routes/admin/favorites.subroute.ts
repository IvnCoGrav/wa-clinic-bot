import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { whatsappFavoritesService } from '../../services/whatsapp-favorites.service';
import { resolveSessionTenantId } from './route-helpers';
import { auditService } from '../../services/audit.service';
import { logBestEffortError } from '../../utils/safe-catch';
import { getLiveChatHub } from '../../services/live-chat-hub.service';

export async function favoritesAdminRoutes(fastify: FastifyInstance) {
  fastify.get('/api/admin/favorites', async (request: FastifyRequest, reply: FastifyReply) => {
    const tenantId = resolveSessionTenantId(request);
    try {
      const data = await whatsappFavoritesService.getStoredFavorites(tenantId);
      return reply.status(200).send({ success: true, data });
    } catch (err: any) {
      return reply.status(503).send({ success: false, error: 'Gagal membaca daftar favorites.' });
    }
  });

  fastify.post('/api/admin/favorites/sync', async (request: FastifyRequest, reply: FastifyReply) => {
    const tenantId = resolveSessionTenantId(request);
    const result = await whatsappFavoritesService.reconcileFromWaha(tenantId, 'admin_sync');
    try {
      await auditService.logAdminAction({
        apiKey: (request as any).adminKeyUsed,
        adminIdentity: (request as any).adminIdentity,
        tenantId,
        action: 'FAVORITES_SYNC',
        targetId: tenantId,
        payload: { status: result.status, count: result.count ?? null },
        ipAddress: request.ip,
      });
    } catch (err) {
      logBestEffortError('favorites_admin.audit', err, { tenantId, action: 'FAVORITES_SYNC' });
    }

    if (result.status === 'ok') {
      try {
        const hub = getLiveChatHub();
        await hub.publish({
          type: 'favorites.updated',
          tenantId,
          payload: { source: 'admin_sync' },
        });
      } catch (err) {
        logBestEffortError('favorites_admin.sync_sse', err, { tenantId });
      }
    }

    return reply.status(200).send({ success: result.status === 'ok', data: result });
  });

  fastify.patch('/api/admin/live-chat/conversations/:id/favorite', async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = request.params as { id: string };
    const body = (request.body || {}) as { isFavorite?: boolean };
    const tenantId = resolveSessionTenantId(request);

    if (typeof body.isFavorite !== 'boolean') {
      return reply.status(400).send({ success: false, error: 'Body wajib memuat isFavorite (boolean).' });
    }

    const result = await whatsappFavoritesService.setFavoriteForConversation(tenantId, id, body.isFavorite);

    if (result.status === 'not_found') return reply.status(404).send({ success: false, error: 'Percakapan tidak ditemukan.' });
    if (result.status === 'no_phone') return reply.status(422).send({ success: false, error: 'Nomor WhatsApp pelanggan tidak ditemukan.' });
    if (result.status === 'no_lid') return reply.status(422).send({ success: false, code: 'FAVORITES_NO_LID', wahaSync: result.wahaSync, error: result.message });
    if (result.status === 'limit') return reply.status(422).send({ success: false, code: 'FAVORITES_LIMIT', error: `Maksimal ${result.max} chat favorit di WhatsApp.` });
    if (result.status === 'disabled') return reply.status(409).send({ success: false, code: 'FAVORITES_SYNC_DISABLED', wahaSync: 'disabled', error: result.message });
    if (result.status === 'conflict') return reply.status(409).send({ success: false, code: 'FAVORITES_CONFLICT', wahaSync: 'conflict', error: result.message });
    if (result.status === 'failed') return reply.status(503).send({ success: false, code: 'FAVORITES_SYNC_FAILED', wahaSync: 'failed', error: result.message });

    const isNoop = result.status === 'already';
    if (!isNoop) {
      try {
        const hub = getLiveChatHub();
        await hub.publish({
          type: 'favorites.updated',
          tenantId,
          payload: { source: 'admin' },
        });
      } catch (err) {
        logBestEffortError('favorites_admin.toggle_sse', err, { tenantId, conversationId: id });
      }

      try {
        await auditService.logAdminAction({
          apiKey: (request as any).adminKeyUsed,
          adminIdentity: (request as any).adminIdentity,
          tenantId,
          action: 'FAVORITES_TOGGLE',
          targetId: id,
          payload: { isFavorite: result.isFavorite, status: result.status, wahaSync: result.wahaSync },
          ipAddress: request.ip,
        });
      } catch (err) {
        logBestEffortError('favorites_admin.toggle_audit', err, { tenantId, conversationId: id, action: 'FAVORITES_TOGGLE' });
      }
    }

    return reply.status(200).send({
      success: true,
      isFavorite: result.isFavorite,
      wahaSync: result.wahaSync,
      message: result.message,
    });
  });
}
