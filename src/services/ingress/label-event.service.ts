import { customerService } from '../../services/customer.service';
import { invalidateCachedLabels, invalidateCachedLabelsForChat } from '../../integrations/waha/label-cache';
import { parseJidType, normalizeWahaJid } from '../../utils/jid';
import type { WahaWebhookEvent } from '../../integrations/waha/types';
import { labelIdentityService } from '../label-identity.service';

/**
 * Handler event label.chat.added / label.chat.deleted dari WAHA.
 *
 * Meng-update kolom Customer.is_admin_labeled / is_hold_labeled (best-effort)
 * supaya jalur pesan masuk bisa membaca status label dari DB tanpa HTTP call
 * ke WAHA. Label lain di-cache-invalidate supaya fallback getChatLabels segar.
 *
 * M01-08: JID `@lid` adalah ID internal WhatsApp; digit-nya BUKAN nomor HP.
 * Hanya JID bertipe `phone` (atau LID yang sudah dipetakan) yang boleh menandai
 * customer — mencegah pembuatan entitas pelanggan palsu dari LID.
 */
export async function handleLabelChatEvent(event: WahaWebhookEvent, tenantId: string): Promise<void> {
  try {
    const payload: any = event.payload;
    const chatId: string | undefined = payload?.chatId;
    const wahaLabelId: string | undefined = payload?.labelId ?? payload?.label?.id;
    const labelName: string | undefined = payload?.label?.name || payload?.labelName;
    if (!chatId) return;
    if (!wahaLabelId && !labelName) return;

    const jidType = parseJidType(chatId);
    let phone = '';
    let phoneSource = 'chatId_phone';
    const phoneAliases = (): string[] => (phone ? [`${phone}@c.us`, phone] : []);
    if (jidType === 'phone') {
      phone = normalizeWahaJid(chatId);
    } else if (jidType === 'lid') {
      const resolved = await labelIdentityService.resolvePhoneForLid(tenantId, chatId);
      if (!resolved) {
        console.warn(`[LABEL EVENT] JID LID ${chatId} tidak dapat dipetakan ke nomor HP (cache/DB/WAHA) - event "${event.event}" label_id=${wahaLabelId ?? '-'} nama="${labelName ?? '-'}" DIBUANG (cegah entitas palsu).`);
        invalidateCachedLabels(chatId);
        return;
      }
      phone = resolved.phone;
      phoneSource = resolved.source;
    } else {
      // group/broadcast/newsletter: label bukan milik customer perorangan.
      invalidateCachedLabels(chatId);
      return;
    }
    if (!phone) return;

    // Identitas label: WAJIB lewat mapping ID. Fallback nama hanya bila payload tak membawa ID
    // (kompatibilitas payload lawas/non-NOWEB) ATAU DB mapping tak tersedia (degraded mode).
    let flagSource: 'id_map' | 'legacy_name' = 'id_map';
    let flags: { isHold: boolean; isAdmin: boolean } = { isHold: false, isAdmin: false };
    let mappedLabel: { id: string; name: string } | null = null;
    if (wahaLabelId) {
      const res = await labelIdentityService.resolveInternalLabelByWahaId(tenantId, String(wahaLabelId));
      if (res.status === 'found') {
        mappedLabel = { id: res.label.id, name: res.label.name };
        flags = labelIdentityService.classifyInternalLabelFlags(res.label.name);
      } else if (res.status === 'unmapped') {
        console.warn(`[LABEL EVENT] IGNORED waha_label_id=${wahaLabelId} (nama="${labelName ?? '-'}") belum dipetakan ke label internal tenant=${tenantId} - tidak ada fallback nama.`);
        invalidateCachedLabelsForChat(chatId, ...phoneAliases());
        return;
      } else {
        flagSource = 'legacy_name';
      }
    } else {
      flagSource = 'legacy_name';
    }
    if (flagSource === 'legacy_name') {
      if (!labelName) return;
      flags = labelIdentityService.classifyInternalLabelFlags(labelName);
      if (!flags.isHold && !flags.isAdmin) { invalidateCachedLabelsForChat(chatId, ...phoneAliases()); return; }
      console.warn(`[LABEL EVENT] DEGRADED fallback nama label "${labelName}" (waha_label_id=${wahaLabelId ?? '-'} tidak dapat dipetakan via DB).`);
    }
    if (!flags.isHold && !flags.isAdmin && mappedLabel === null) { invalidateCachedLabelsForChat(chatId, ...phoneAliases()); return; }

    const isAdded = event.event === 'label.chat.added';
    let lastErr: any = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        if (mappedLabel) {
          await customerService.applyCustomerLabelAssociation({
            tenantId,
            phone,
            labelId: mappedLabel.id,
            labelName: mappedLabel.name,
            added: isAdded,
          });
        } else {
          await customerService.setLabelFlags(phone, {
            isAdminLabeled: flags.isAdmin ? isAdded : undefined,
            isHoldLabeled: flags.isHold ? isAdded : undefined,
          }, tenantId);
        }
        lastErr = null;
        break;
      } catch (e: any) {
        lastErr = e;
        if (attempt < 3) await new Promise((r) => setTimeout(r, 100 * attempt));
      }
    }
    if (lastErr) throw lastErr;

    console.log(`[LABEL EVENT] OK event=${event.event} chatId=${chatId} phone=${phone} phoneSource=${phoneSource} wahaLabelId=${wahaLabelId ?? '-'} isHold=${flags.isHold} isAdmin=${flags.isAdmin} added=${isAdded} flagSource=${flagSource} labelInternal=${mappedLabel?.name ?? labelName ?? '-'} tenant=${tenantId}`);
    invalidateCachedLabelsForChat(chatId, ...phoneAliases());
  } catch (err: any) {
    console.warn(`[LABEL EVENT] Failed to process label event ${event.event}:`, err?.message || err);
  }
}
