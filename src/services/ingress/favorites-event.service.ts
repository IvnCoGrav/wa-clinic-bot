import type { WahaWebhookEvent } from '../../integrations/waha/types';
import { whatsappFavoritesService } from '../whatsapp-favorites.service';
import { getLiveChatHub } from '../live-chat-hub.service';
import { logBestEffortError } from '../../utils/safe-catch';

/**
 * Handler event favorites.update dari WAHA (App State favoritesAction field 56).
 * Payload: { ids: string[], count: number, initialSync: boolean } (objek, bukan array).
 * Full-list: selalu replace source of truth + proyeksikan ke customer_labels Favorites.
 */
export async function handleFavoritesUpdateEvent(event: WahaWebhookEvent, tenantId: string): Promise<void> {
  try {
    const payload: any = (event as any)?.payload;
    if (!payload || !Array.isArray(payload.ids)) {
      console.warn(`[FAVORITES EVENT] IGNORED payload tidak valid tenant=${tenantId}`);
      return;
    }
    const res = await whatsappFavoritesService.applyFavoritesList({
      tenantId,
      rawList: payload.ids,
      source: 'webhook',
      eventTimestamp: (event as any)?.timestamp ?? null,
      eventId: (event as any)?.id ?? null,
    });
    console.log(
      `[FAVORITES EVENT] OK tenant=${tenantId} status=${res.status} stored=${res.stored} projected=${res.projected} unresolved=${res.unresolved}`
    );

    const shouldPublish =
      res.status === 'applied' ||
      res.status === 'empty_clear' ||
      (res.status === 'partial' && ((res.stored ?? 0) > 0 || (res.projected ?? 0) > 0));
    if (shouldPublish) {
      try {
        const hub = getLiveChatHub();
        await hub.publish({
          type: 'favorites.updated',
          tenantId,
          payload: { source: 'webhook' },
        });
      } catch (err) {
        logBestEffortError('favorites_event.sse_publish', err, { tenantId });
      }
    }
  } catch (err: any) {
    console.warn(`[FAVORITES EVENT] Failed: tenant=${tenantId}:`, err?.message || err);
  }
}
