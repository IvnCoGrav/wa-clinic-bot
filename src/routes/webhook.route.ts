import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { WahaWebhookEvent } from '../integrations/waha/types';
import { customerService } from '../services/customer.service';
import { conversationService } from '../services/conversation.service';
import { messageService, extractShortMessageId } from '../services/message.service';
import { queueService } from '../services/queue.service';
import { burstCoalesceService } from '../services/burst-coalesce.service';
import { getWahaClientForTenant } from '../integrations/whatsapp/factory';
import { DEFAULT_TENANT_ID } from '../config/tenant';
import { resolveExpectedWebhookSecrets } from '../config/waha-webhook-auth';
import { wahaTenantService } from '../services/waha-tenant.service';
import { ConversationState } from '@prisma/client';
import { abuseDetectionService } from '../services/abuse-detection.service';
import { enforceAiScopeGate } from '../services/ai-scope-gate.service';
import { contextStorage } from '../utils/context';
import { stageLog } from '../utils/stage-logger';
import { prisma } from '../db/client';
import { matchAdClickAndFireContact } from '../services/ad-attribution.service';
import crypto from 'crypto';
import dotenv from 'dotenv';
import { normalizeWahaJid, extractRealPhoneFromWahaPayload, parseJidType } from '../utils/jid';
import { extractWahaLocation } from '../utils/waha-location-parser';
import { parseCanonicalInboundMessage } from '../utils/canonical-message-normalizer';
import { extractWahaAdReferral } from '../integrations/whatsapp/waha-ctwa-referral';
import { inboundEventDedup } from '../services/inbound-event-dedup.service';
import { extractWahaEventMessageId, parseWahaRevokePayload } from '../integrations/waha/message-candidates';
import { logBestEffortError } from '../utils/safe-catch';
export { extractWahaEventMessageId };
import { safeCompare } from '../utils/auth';
import { isBypassLabelName } from '../utils/customer-bypass';
import { locationIngestService, buildPinIncomingMessageFromCanonical, logLocationIngestResult, logLocationIngestThrown, logOutboundLocationNotIngested } from '../services/location-ingest.service';
import {
  classifyStaleInbound,
  logInboundWithoutReply,
  parseProviderTimestamp,
  resolveInboundBypass,
  resolveMaxInboundAgeSeconds,
} from '../services/ingress/inbound-guard.service';
dotenv.config();

// M01-08: handler label dipindah ke service ingress agar route tidak membengkak
// dan logika identitas JID punya seam sendiri. Re-export menjaga kontrak lama.
export { handleLabelChatEvent } from '../services/ingress/label-event.service';
import { handleLabelChatEvent } from '../services/ingress/label-event.service';
import { handleFavoritesUpdateEvent } from '../services/ingress/favorites-event.service';
import { labelIdentityService } from '../services/label-identity.service';


/**
 * ING-09: log pesan outbound dengan retry singkat (3x backoff) agar balasan
 * admin tidak hilang dari tabel Messages/SSE saat DB sesaat sibuk.
 * Tidak pernah melempar; kegagalan terakhir dicatat.
 */
export async function logOutboundMessageWithRetry(
  payload: Parameters<typeof messageService.logMessage>[0],
  attempts = 3
): Promise<void> {
  for (let attempt = 1; attempt <= Math.max(1, attempts); attempt++) {
    try {
      await messageService.logMessage(payload);
      return;
    } catch (err: any) {
      if (attempt >= attempts) {
        console.error(
          `[MESSAGE LOG ERROR] Gagal mencatat outbound setelah ${attempts} percobaan:`,
          err?.message || err
        );
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
    }
  }
}

export async function webhookRoutes(fastify: FastifyInstance) {
  /**
   * POST /webhook
   * Webhook handler untuk event pesan masuk dari WAHA (WhatsApp HTTP API).
   * Termasuk IDEMPOTENCY CHECK (`wa_message_id`) & EXPLICIT GUARD CLAUSE for HUMAN HANDLING.
   */
  fastify.post('/webhook', {
    // SEC-AUDIT-13: kuota tinggi (bukan tanpa batas) agar burst sync WAHA tetap
    // lolos namun flooding CPU/memori tetap terkendali.
    config: { rateLimit: { max: 5000, timeWindow: '1 minute' } },
  }, async (request: FastifyRequest<{ Body: WahaWebhookEvent }>, reply: FastifyReply) => {
    const startTime = Date.now();
    const correlationId = crypto.randomUUID();
    return contextStorage.run({ correlationId }, async () => {
      // --- SECURITY VERIFICATION (X-Webhook-Secret) (SEC-07 + S-015) ---
      // Secret yang sah = turunan per tenant (header X-Tenant-Id dari config WAHA)
      // ATAU global lama (kompatibilitas session yang belum di-sync ulang).
      const webhookSecret = process.env.WAHA_WEBHOOK_SECRET;
      const tenantHeader = String(request.headers['x-tenant-id'] || '');
      const expectedSecrets = resolveExpectedWebhookSecrets(webhookSecret, tenantHeader);
      if (expectedSecrets.length > 0) {
        const clientSecret = (request.headers['x-webhook-secret'] || request.headers['x-waha-signature'] || '') as string;
        const secretValid = Boolean(clientSecret) && expectedSecrets.some((expected) => safeCompare(clientSecret, expected));
        if (!secretValid) {
          console.warn(`[SECURITY WARNING] Unauthorized webhook access attempt from IP: ${request.ip}`);
          return reply.status(401).send({ error: 'Unauthorized: Invalid or missing webhook secret token.' });
        }
      } else {
        // Ar-008: tanpa secret hanya boleh bila diizinkan eksplisit (dev lokal).
        // Jangan bergantung pada string NODE_ENV — staging tanpa secret tetap aman.
        const allowUnsigned = String(process.env.WAHA_ALLOW_UNSIGNED_WEBHOOK || '').toLowerCase() === 'true';
        if (!allowUnsigned) {
          console.warn('[SECURITY WARNING] WAHA webhook secret tidak dikonfigurasi dan unsigned tidak diizinkan — DITOLAK (fail-closed).');
          return reply.status(401).send({ error: 'Unauthorized: webhook secret is not configured.' });
        }
      }

      const event = request.body;

      // --- EVENT LABEL (Task: event-driven label sync) ---
      // WAHA mengirim label.chat.added / label.chat.deleted setiap kali label
      // berubah di WhatsApp Business (termasuk manual oleh admin di aplikasi WA
      // Business). Dipakai untuk meng-update kolom Customer.is_admin_labeled /
      // is_hold_labeled agar jalur pesan masuk tidak perlu memanggil WAHA sama sekali
      // (LabelReconciliationService tetap jalan sebagai safety-net periodik).
      if (!event) {
        return reply.status(200).send({ status: 'IGNORED_EVENT_TYPE' });
      }

      // --- PLAN 8 FASE 4 + P0-1 (audit #199): Tenant enforcement ---
      // Resolve tenant dari WAHA session id. Bila session TIDAK DIKENAL → DITOLAK
      // (200 ack tanpa proses) + alert — DILARANG fallback diam ke DEFAULT_TENANT_ID
      // (vektor lintas-tenant). DB offline → resolver mengembalikan DEFAULT_TENANT_ID
      // demi ketersediaan + alert CRITICAL (lihat waha-tenant.service.ts).
      let resolvedTenantId = DEFAULT_TENANT_ID;
      let tenantName: string | undefined;
      try {
        const eventSession = (event as any)?.session as string | undefined;
        const resolved = await wahaTenantService.resolveTenantBySession(eventSession);
        if (!resolved) {
          console.warn(`[WAHA TENANT] session=${eventSession} tidak dapat di-resolve → webhook DITOLAK (fail-closed).`);
          return reply.status(200).send({ status: 'UNKNOWN_TENANT_REJECTED' });
        }
        resolvedTenantId = resolved;
        // Ambil nama tenant untuk senderName logging (fallback 'Klinik')
        try {
          const { prisma } = await import('../db/client');
          const t = await prisma.tenant.findUnique({ where: { id: resolvedTenantId }, select: { name: true } });
          tenantName = t?.name?.trim();
        } catch (_scErr5) { logBestEffortError('webhook.tenant_findUnique', _scErr5); }
        if (eventSession && resolvedTenantId !== DEFAULT_TENANT_ID) {
          console.log(`[WAHA TENANT] session=${eventSession} → tenant=${resolvedTenantId}`);
        }
      } catch (tenantErr: any) {
        console.warn('[WAHA TENANT] resolusi tenant gagal → DITOLAK (fail-closed):', tenantErr?.message);
        return reply.status(200).send({ status: 'TENANT_RESOLUTION_FAILED' });
      }

      const tenantWaha = await getWahaClientForTenant(resolvedTenantId);

      if (event.event === 'favorites.update') {
        await handleFavoritesUpdateEvent(event, resolvedTenantId);
        return reply.status(200).send({ status: 'FAVORITES_EVENT_PROCESSED' });
      }

      if (event.event === 'label.chat.added' || event.event === 'label.chat.deleted') {
        await handleLabelChatEvent(event, resolvedTenantId);
        return reply.status(200).send({ status: 'LABEL_EVENT_PROCESSED' });
      }

      // --- EVENT MESSAGE.ACK (WAHA Message Delivery & Read Receipts) ---
      if (event.event === 'message.ack') {
        const ackPayload: any = event.payload;
        if (ackPayload) {
          const rawId =
            extractWahaEventMessageId(ackPayload.id) ||
            extractWahaEventMessageId(ackPayload.messageId) ||
            extractWahaEventMessageId(ackPayload.key?.id);

          if (rawId && ackPayload.ack !== undefined) {
            const ackNum = Number(ackPayload.ack);
            let deliveryStatus: 'sent' | 'delivered' | 'read' | 'failed' = 'sent';
            if (ackNum === 2) {
              deliveryStatus = 'delivered';
            } else if (ackNum === 3 || ackNum === 4) {
              deliveryStatus = 'read';
            } else if (ackNum < 0) {
              deliveryStatus = 'failed';
            }
            console.log(`[MESSAGE ACK WEBHOOK] msgId=${rawId}, ack=${ackNum} (${deliveryStatus}), ts=${ackPayload.timestamp}`);
            await messageService.updateDeliveryStatus(
              String(rawId),
              resolvedTenantId,
              deliveryStatus,
              ackPayload.timestamp ? Number(ackPayload.timestamp) : undefined
            );
          }
        }
        return reply.status(200).send({ status: 'ACK_PROCESSED' });
      }

      // --- EVENT MESSAGE REVOKE / DELETED (WAHA Revoke / Delete for Everyone) ---
      // [AG] Tangkap juga event `message.any` bila membawa payload revoke/protocolMessage
      const isRevokeEvent =
        event.event === 'message.revoke' ||
        event.event === 'message.revoked' ||
        ((event.event === 'message' || event.event === 'message.any') && (
          (event.payload as any)?.type === 'revoked' ||
          (event.payload as any)?.subType === 'revoke' ||
          (event.payload as any)?.message?.protocolMessage?.type === 0 ||
          (event.payload as any)?.message?.protocolMessage?.type === 'REVOKE' ||
          (event.payload as any)?.protocolMessage?.type === 0 ||
          (event.payload as any)?.protocolMessage?.type === 'REVOKE'
        ));

      if (isRevokeEvent) {
        const { ignoredNonDirect, targetMsgId, revokedBy } = parseWahaRevokePayload(event.payload);
        if (ignoredNonDirect) {
          return reply.status(200).send({ status: 'REVOKE_IGNORED_NON_DIRECT' });
        }
        if (targetMsgId) {
          console.log(`[MESSAGE REVOKE WEBHOOK] Revoking message wa_message_id=${targetMsgId}`);
          try {
            const updated = await messageService.markMessageDeleted(targetMsgId, resolvedTenantId, revokedBy);
            console.log(`[MESSAGE REVOKED] Seam markMessageDeleted=${updated} for ${targetMsgId}`);
          } catch (revErr: any) {
            console.error('[MESSAGE REVOKE ERROR]', revErr.message);
          }
        }
        return reply.status(200).send({ status: 'REVOKE_PROCESSED' });
      }

      // --- EVENT MESSAGE REACTION (WAHA Message Reaction Inbound/Outbound) ---
      const isReactionEvent =
        event.event === 'message.reaction' ||
        event.event === 'message.reaction.added' ||
        event.event === 'message.reaction.deleted' ||
        (event.event === 'message' && (
          (event.payload as any)?.type === 'reaction' ||
          (event.payload as any)?.subType === 'reaction' ||
          (event.payload as any)?.reaction !== undefined
        ));

      if (isReactionEvent) {
        const reactPayload: any = event.payload || {};
        const reactionObj = typeof reactPayload.reaction === 'object' ? reactPayload.reaction : null;
        const emoji = typeof reactPayload.reaction === 'string'
          ? reactPayload.reaction
          : reactionObj?.text || reactionObj?.emoji || reactPayload.text || '';
        // Prioritas 1: ID pesan target yang diberi reaksi — jangan tertukar dengan ID event reaksi itu sendiri
        const targetMsgId =
          reactionObj?.messageId ||
          reactionObj?.id ||
          reactPayload.messageId ||
          reactPayload.targetMessageId ||
          reactPayload.id?._serialized ||
          reactPayload.id ||
          reactPayload.key?.id;

        const fromMe = !!reactPayload.fromMe || !!reactionObj?.fromMe;
        const senderName = reactPayload._data?.notifyName || reactPayload.notifyName || reactPayload.pushName || reactPayload._data?.pushName || (fromMe ? 'Admin' : undefined);

        if (targetMsgId) {
          // M02-11: dedup SEBELUM mutasi. Kunci memuat target, aktor, emoji, dan
          // timestamp/ID event agar retry WAHA tidak menulis ulang & broadcast ganda.
          const actor = reactPayload.from ? normalizeWahaJid(reactPayload.from) : (fromMe ? 'ME' : 'CUSTOMER');
          const eventStamp = String(
            reactPayload.timestamp || reactPayload.id || reactionObj?.id || (reactPayload as any)?._data?.id || ''
          );
          const reactionKey = `waha:reaction:${resolvedTenantId}:${targetMsgId}:${actor}:${emoji}:${eventStamp}`;
          const firstDelivery = await inboundEventDedup.claimOnce(reactionKey);
          if (!firstDelivery) {
            console.log(`[MESSAGE REACTION WEBHOOK] duplikat diabaikan (${targetMsgId}).`);
            return reply.status(200).send({ status: 'REACTION_DUPLICATE' });
          }
          console.log(`[MESSAGE REACTION WEBHOOK] targetMsgId=${targetMsgId}, emoji="${emoji}", fromMe=${fromMe}`);
          await messageService.addOrUpdateReaction(String(targetMsgId), resolvedTenantId, {
            emoji: emoji || '',
            fromMe,
            senderName,
            actorId: reactPayload.from ? normalizeWahaJid(reactPayload.from) : undefined,
          });
        }
        return reply.status(200).send({ status: 'REACTION_PROCESSED' });
      }

      // --- EVENT MESSAGE EDITED (WAHA Message Edited) ---
      const isEditedEvent =
        event.event === 'message.edited' ||
        (event.event === 'message' && (
          (event.payload as any)?.type === 'edited' ||
          (event.payload as any)?.subType === 'edited' ||
          (event.payload as any)?.message?.protocolMessage?.type === 14 ||
          (event.payload as any)?.protocolMessage?.type === 14
        ));

      if (isEditedEvent) {
        const editPayload: any = event.payload || {};
        // Payload resmi WAHA message.edited: { id (aksi edit), editedMessageId (raw key
        // pesan target), body }. Urutkan editedMessageId lebih dulu agar tidak tertukar
        // dengan id aksi edit; cadangan untuk engine lain yang memakai protocolMessage.
        const targetMsgId =
          editPayload.editedMessageId ||
          editPayload.message?.protocolMessage?.key?.id ||
          editPayload.protocolMessage?.key?.id ||
          editPayload.messageId ||
          editPayload.id?._serialized ||
          editPayload.id ||
          editPayload.key?.id;
        const newBody =
          editPayload.body ||
          editPayload.text?.body ||
          editPayload.text ||
          editPayload.message?.editedMessage?.conversation ||
          editPayload.message?.protocolMessage?.editedMessage?.conversation ||
          editPayload.message?.extendedTextMessage?.text ||
          '';

        if (targetMsgId && newBody) {
          console.log(`[MESSAGE EDITED WEBHOOK] Updating message ${targetMsgId} with new content: "${newBody.slice(0, 30)}..."`);
          try {
            await messageService.updateMessageContent(String(targetMsgId), newBody, resolvedTenantId);
          } catch (editErr: any) {
            console.error('[MESSAGE EDITED ERROR]', editErr.message);
          }
        }
        return reply.status(200).send({ status: 'EDIT_PROCESSED' });
      }

      // Filter hanya event "message" atau "message.any"
      if (event.event !== 'message' && event.event !== 'message.any') {
        return reply.status(200).send({ status: 'IGNORED_EVENT_TYPE' });
      }

      const payload = event.payload;
      if (!payload) {
        return reply.status(200).send({ status: 'IGNORED_EVENT_TYPE' });
      }

      // Early Filter Inbound Duplikat dari message.any:
      // WAHA memancarkan 'message' untuk pesan masuk dan 'message.any' untuk semua pesan.
      // Event 'message.any' yang bukan berasal dari kita (!fromMe) diabaikan di awal agar tidak dobel proses.
      if (event.event === 'message.any' && !payload.fromMe) {
        return reply.status(200).send({ status: 'IGNORED_REDUNDANT_INBOUND_ANY' });
      }

      if (payload.fromMe) {
        // Outbound message dari HP WhatsApp asli / Live Chat / Bot
        const customerJid = payload.chatId || (payload as any).to || payload.from;
        if (customerJid) {
          // Lewati grup WhatsApp & status broadcast
          if (customerJid.includes('@g.us') || customerJid.includes('broadcast') || customerJid.includes('@newsletter')) {
            return reply.status(200).send({ status: 'IGNORED_OUTBOUND_GROUP' });
          }

          let { phone } = extractRealPhoneFromWahaPayload(payload);
          if (!phone || parseJidType(customerJid) === 'lid') {
            if (parseJidType(customerJid) === 'lid') {
              try {
                const pn = await tenantWaha.getPhoneNumberFromLid(customerJid);
                if (pn && parseJidType(`${pn}@c.us`) === 'phone') {
                  phone = pn;
                }
              } catch (_) { logBestEffortError('webhook.best_effort', _); }
            }
          }
          if (!phone && parseJidType(customerJid) === 'phone') {
            phone = normalizeWahaJid(customerJid);
          }

          if (phone && /^\d+$/.test(phone) && !phone.startsWith('6289999')) {
            const pAny = payload as any;
            const outCanonical = parseCanonicalInboundMessage(payload, { customerPhone: phone });
            const isOutboundNonText = outCanonical.type !== 'text';
            const isOutboundImage = outCanonical.type === 'image';
            const isOutboundAudio = outCanonical.type === 'audio' || outCanonical.type === 'voice_note';
            const isOutboundDocument = outCanonical.type === 'document';
            const isOutboundVideo = outCanonical.type === 'video';
            if (outCanonical.type === 'location' || outCanonical.type === 'live_location') logOutboundLocationNotIngested(outCanonical.type, phone);

            const imageCaption =
              pAny.message?.imageMessage?.caption ||
              pAny._data?.message?.imageMessage?.caption ||
              pAny.caption ||
              pAny._data?.caption ||
              pAny.body ||
              '';
            const adminReplyText = imageCaption || payload.body || '';

            // CRITICAL FILTER: Ignore bot automated emergency/waiting templates & device welcome greetings if echoed back
            // S2.1: Data-driven echo patterns via getTenantEchoPatterns (name, greetings, format_visit, clinic_policies)
            // + UNIVERSAL_BOT_ECHO_PREFIXES (tanpa string literal hardcode).
            const { getTenantEchoPatterns, UNIVERSAL_BOT_ECHO_PREFIXES } = await import('../services/capi.service');
            const echoPatterns = await getTenantEchoPatterns(resolvedTenantId);
            const isTechnicalBotMarker = UNIVERSAL_BOT_ECHO_PREFIXES.some(
              (p) => adminReplyText.startsWith(p) || imageCaption.startsWith(p)
            );
            const isDeviceAutoGreeting = echoPatterns.some(
              (p) => p && (adminReplyText.includes(p) || imageCaption.includes(p))
            );

            const isBotAutoReply = isTechnicalBotMarker || isDeviceAutoGreeting;

            if (adminReplyText.trim() || isOutboundNonText) {
              const customer = await customerService.getOrCreateCustomer(phone, undefined, resolvedTenantId);
              const conversation = await conversationService.getOrCreateConversation(customer.id, resolvedTenantId);

              let outboundMedia: any = null;
              const mediaUrlCandidate = pAny.media?.url || pAny._data?.mediaUrl || pAny._data?.deprecatedMms3Url || pAny.media?.deprecatedMms3Url || null;
              const candidateMime = pAny.message?.imageMessage?.mimetype ||
                pAny.message?.audioMessage?.mimetype ||
                pAny.message?.documentMessage?.mimetype ||
                pAny.message?.videoMessage?.mimetype ||
                pAny.media?.mimetype ||
                pAny.media?.mime_type ||
                pAny._data?.mimetype ||
                pAny.mimetype ||
                (isOutboundImage ? 'image/jpeg' : isOutboundAudio ? 'audio/ogg' : isOutboundVideo ? 'video/mp4' : isOutboundDocument ? 'application/pdf' : null);

              if (mediaUrlCandidate) {
                const rawUrl = String(mediaUrlCandidate);
                const urlPath = rawUrl.replace(/^https?:\/\/[^/]+/, '');
                outboundMedia = {
                  url: urlPath,
                  hdUrl: urlPath,
                  mimeType: candidateMime,
                  caption: imageCaption || null,
                  fileName: pAny.media?.filename || pAny.media?.fileName || undefined,
                };
              }

              // 1. Cek duplikasi pesan outbound (apakah ini pesan yang baru saja dikirim oleh bot/sistem)
              const outboundContent = isOutboundNonText
                ? outCanonical.content
                : adminReplyText;

              // F5: penentu UTAMA — wa_message_id yang terdaftar sebagai pesan bot.
              const isKnownBotId = messageService.isKnownBotMessageId(payload.id, resolvedTenantId);
              const isDuplicateOutbound = await messageService.isDuplicateMessage(payload.id, resolvedTenantId);
              const isRecentDuplicate = await messageService.checkAndAttachOutboundDuplicate(
                conversation.id,
                outboundContent,
                payload.id,
                resolvedTenantId,
                60,
                isOutboundNonText
              );
              const isInFlightBot = messageService.isInFlightBotOutbound(
                customerJid || `${phone}@c.us`,
                outboundContent,
                resolvedTenantId
              ) || messageService.isInFlightBotOutbound(
                `${phone}@c.us`,
                outboundContent,
                resolvedTenantId
              ) || messageService.isInFlightBotOutbound(
                `${phone}@c.us`,
                adminReplyText,
                resolvedTenantId
              ) || messageService.isInFlightBotOutbound(
                `${phone}@c.us`,
                imageCaption,
                resolvedTenantId
              );

              if (isKnownBotId || isDuplicateOutbound || isRecentDuplicate || isInFlightBot) {
                if ((isInFlightBot || isKnownBotId) && payload.id) {
                  messageService.isDuplicateMessage(payload.id, resolvedTenantId).catch((_scErr3) => logBestEffortError('webhook.best_effort', _scErr3));
                }
                console.log(`[OUTBOUND DUPLICATE SKIP] Outbound message ${payload.id} already recorded (Bot echo / in-flight / duplicate). Skipping manual reply escalation.`);
                return reply.status(200).send({ status: 'OUTBOUND_DUPLICATE_SKIPPED' });
              }

              // SAFETY NET: Jika ini adalah bot auto reply / pricelist echo, periksa apakah ada bot outbound dalam 30 detik terakhir
              if (isBotAutoReply) {
                try {
                  const recentBotMsg = await prisma.message.findFirst({
                    where: {
                      conversation_id: conversation.id,
                      tenant_id: resolvedTenantId,
                      direction: 'OUTBOUND',
                      sender_type: 'BOT',
                      created_at: { gte: new Date(Date.now() - 30000) },
                    },
                    orderBy: { created_at: 'desc' },
                  });
                  if (recentBotMsg) {
                    if (!recentBotMsg.wa_message_id && payload.id) {
                      // AUDIT FASE 3 (K-03): tenant_id wajib ikut di WHERE.
                      await prisma.message.updateMany({
                        where: { id: recentBotMsg.id, tenant_id: resolvedTenantId },
                        data: { wa_message_id: payload.id },
                      }).catch((_scErr4) => logBestEffortError('webhook.message_updateMany', _scErr4));
                    }
                    console.log(`[OUTBOUND AUTO-REPLY DEDUP] Skipped duplicate bot echo ${payload.id} matching recent bot outbound message in conversation ${conversation.id}.`);
                    return reply.status(200).send({ status: 'OUTBOUND_DUPLICATE_SKIPPED' });
                  }
                } catch (_) { logBestEffortError('webhook.message_findFirst', _); }
              }

              // JIKA BUKAN DUPLIKAT: Pesan ini berasal dari WhatsApp HP asli / bot echo
              // 2. Jika bukan auto-reply bot, proses human handling takeover / timer + auto mark-as-read
              if (!isBotAutoReply) {
                if (conversation.is_human_handling) {
                  // F5.2: await tulis timer sebelum lanjut (hindari race baca-ulang).
                  try {
                    await conversationService.resetHumanHandlingTimer(conversation.id, resolvedTenantId);
                  } catch (err: any) {
                    console.error('[AUTO-RELEASE RESET ERROR] Failed to reset human handling timer:', err);
                  }
                } else {
                  // Jika admin membalas langsung dari HP saat bot aktif, eskalasi ke human handling (takeover)
                  try {
                    const tenantConfig = await prisma.tenant.findUnique({ where: { id: resolvedTenantId } });
                    if (tenantConfig?.manual_reply_escalates !== false) {
                      await conversationService.escalateToHumanHandling(
                        conversation,
                        phone,
                        'Admin membalas manual via aplikasi WhatsApp HP',
                        resolvedTenantId,
                        'manual_reply'
                      );
                    }
                  } catch (_) { logBestEffortError('webhook.tenant_findUnique', _); }
                }
                // Stage 1: auto mark-as-read & broadcast — balasan admin WA HP menandakan sudah dibaca
                try {
                  await messageService.markConversationMessagesAsRead(conversation.id, resolvedTenantId);
                  await conversationService.setManualUnread(conversation.id, resolvedTenantId, false);
                  // Pulse alert SLA: balasan admin dari WA HP memadamkan status frustrasi
                  // (multi-device sync — DB + SSE isFrustrated:false ke seluruh dashboard).
                  // Satu sumber kebenaran: dismissFrustration (tenant-verified + idempoten +
                  // fallback memori + siaran conversation.updated standar).
                  await conversationService.dismissFrustration(conversation.id, resolvedTenantId);
                  const { getLiveChatHub } = await import('../services/live-chat-hub.service');
                  const hub = getLiveChatHub();
                  await hub.publish({
                    type: 'conversation.updated',
                    tenantId: resolvedTenantId,
                    payload: {
                      conversationId: conversation.id,
                      unreadCount: 0,
                      isManualUnread: false,
                      isHumanHandling: true,
                      lastHandledBy: 'human',
                    },
                  });
                } catch (_) { logBestEffortError('webhook.livechat_hub', _); }
              }

              // 3. Self Learning Capture (hanya jika diaktifkan, ada teks, & bukan auto-reply)
              if (process.env.ENABLE_SELF_LEARNING === 'true' && adminReplyText.trim() && !isBotAutoReply) {
                const { selfLearningService } = await import('../services/self-learning.service');
                selfLearningService.processAdminReply(customer.id, conversation.id, adminReplyText, resolvedTenantId)
                  .catch((err) => console.error('[SELF-LEARNING ERROR] Failed to process admin reply:', err));
              }

              // 4. MedicalFaqStaging Capture Hook
              if (conversation.escalation_reason === 'medical_concern' && adminReplyText.trim() && !isBotAutoReply) {
                try {
                  const lastInbound = await messageService.getLastInboundMessage(conversation.id, resolvedTenantId);
                  const rawQuestion = lastInbound?.content || 'Pertanyaan medis customer';
                  await prisma.medicalFaqStaging.create({
                    data: {
                      tenant_id: resolvedTenantId,
                      conversation_id: conversation.id,
                      customer_phone: phone,
                      raw_question: rawQuestion,
                      bidan_raw_reply: adminReplyText,
                      status: 'PENDING',
                    },
                  });
                } catch (err: any) {
                  console.error('[MEDICAL FAQ STAGING ERROR] Failed to create staging record:', err.message);
                }
              }

              const isStaffOutbound = Boolean((customer as any)?.is_internal_staff) || await customerService.isStaffPhoneInTenant(phone, resolvedTenantId, { failOpenOnDbError: true });

              // 5. Admin Outbound Distance & Ongkir Capture Hook (0 LLM Cost) — skip staf internal
              if (adminReplyText.trim() && !isBotAutoReply && !isStaffOutbound) {
                try {
                  const { humanBackgroundEnrichmentService } = await import('../services/human-background-enrichment.service');
                  humanBackgroundEnrichmentService.enrichFromAdminOutboundAsync(adminReplyText, customer.id, resolvedTenantId);
                } catch (err: any) {
                  console.warn('[ADMIN OUTBOUND ENRICH ERROR]', err?.message || err);
                }
              }

              // 5. Log outbound reply ke tabel Messages & broadcast SSE ke Live Chat Panel
              const msgDate = parseProviderTimestamp(payload.timestamp);

              const outboundPayloadRaw: Record<string, any> = outboundMedia
                ? { ...payload, media: outboundMedia }
                : { ...payload };

              if (outCanonical.quoted) {
                outboundPayloadRaw.quoted_message = outCanonical.quoted;
              }

              void logOutboundMessageWithRetry({
                tenantId: resolvedTenantId,
                conversationId: conversation.id,
                direction: 'OUTBOUND',
                content: outboundContent,
                waMessageId: payload.id,
                senderType: isBotAutoReply ? 'BOT' : 'ADMIN',
                senderName: isBotAutoReply ? `Bot (${tenantName || 'Klinik'})` : 'Admin (WhatsApp HP)',
                createdAt: msgDate,
                payloadRaw: outboundPayloadRaw,
              });

              const outTypeLabel = (outCanonical.type || (isOutboundImage ? 'GAMBAR' : 'TEKS')).toUpperCase();
              console.log(`[LIVE CHAT OUTBOUND] Balasan WhatsApp ke ${phone} (${outTypeLabel}) (${isBotAutoReply ? 'BOT' : 'ADMIN'}) tercatat & disiarkan ke Live Chat.`);

              // Background worker: unduh media outbound non-teks dari WhatsApp HP secara asinkron tanpa memblokir webhook
              if (isOutboundNonText && !isBotAutoReply) {
                void (async () => {
                  try {
                    const { mediaService } = await import('../services/media.service');
                    let buffer: Buffer | null = null;
                    const heavyMediaUrl =
                      mediaUrlCandidate ||
                      pAny.media?.url ||
                      pAny._data?.mediaUrl ||
                      pAny._data?.deprecatedMms3Url ||
                      null;

                    if (heavyMediaUrl) {
                      try {
                        buffer = await tenantWaha.fetchUrl(String(heavyMediaUrl));
                      } catch {
                        buffer = null;
                      }
                    }
                    if (!buffer || buffer.length === 0) {
                      buffer = await tenantWaha.downloadMedia(payload.id, customerJid || `${phone}@c.us`);
                    }
                    if (buffer && buffer.length > 0) {
                      const effectiveMime = candidateMime || (isOutboundImage ? 'image/jpeg' : isOutboundAudio ? 'audio/ogg' : 'application/octet-stream');
                      const saved = await mediaService.saveInboundMedia({
                        tenantId: resolvedTenantId,
                        buffer,
                        mimeType: effectiveMime,
                      });
                      await messageService.attachMediaToMessage(conversation.id, payload.id, resolvedTenantId, {
                        url: saved.hdUrl || saved.thumbUrl,
                        hdUrl: saved.hdUrl,
                        thumbUrl: saved.thumbUrl,
                        mimeType: effectiveMime,
                        caption: imageCaption || null,
                        fileName: pAny.media?.filename || pAny.media?.fileName || undefined,
                      });
                      console.log(`[WAHA OUTBOUND MEDIA WORKER] Berhasil menyimpan media outbound ${outCanonical.type} ke lokal & broadcast SSE (${payload.id}).`);
                    }
                  } catch (bgMediaErr: any) {
                    console.warn('[WAHA OUTBOUND MEDIA WORKER ERROR] Gagal mengunduh media outbound di background:', bgMediaErr.message);
                  }
                })();
              }

              // 5. Background Auto-Capture Reservasi dari Konfirmasi Admin (skip staf internal)
              if (!isStaffOutbound) {
              try {
                const { isReservationFormMessage, parseReservationText } = await import('../utils/reservation-text-parser');
                if (isReservationFormMessage(adminReplyText, { tenantId: resolvedTenantId })) {
                  const parseResult = parseReservationText(adminReplyText);
                  if (parseResult.success && parseResult.reservation) {
                    const parsed = parseResult.reservation;
                    const { upsertReservationForm } = await import('../services/reservation-lifecycle.service');
                    await upsertReservationForm({
                      tenantId: resolvedTenantId,
                      customerId: customer.id,
                      chatId: customerJid,
                      treatmentCategory: parsed.treatmentCategory,
                      treatmentDetail: parsed.treatmentDetail,
                      bookingDate: parsed.bookingDate,
                      rawText: adminReplyText,
                      purchaseValue: parsed.payment?.totalPrice || parsed.payment?.treatmentPrice || undefined,
                      babies: parsed.babies || [],
                      customerName: parsed.name,
                      kecamatan: parsed.kec,
                      kota: parsed.kota,
                      // Integritas spasial: parsed.address = alamat jalan lengkap,
                      // DILARANG disalin ke kolom kelurahan (hanya entitas desa
                      // resmi hasil geocoding). Alamat jalan hidup di preferences.address.
                      kelurahan: parsed.kelurahan || undefined,
                      address: parsed.address || undefined,
                      source: 'ADMIN_OUTBOUND_AUTO_CAPTURE',
                    });
                  }
                }
              } catch (adminCaptureErr: any) {
                console.warn('[ADMIN OUTBOUND AUTO-CAPTURE ERROR]', adminCaptureErr.message);
              }
              }

              // 6. CAPI Event Trigger dari Pesan Outbound WhatsApp HP (InitiateCheckout & Purchase) — skip staf internal
              if (!isStaffOutbound) {
              try {
                const { getTenantCapiFormats, fireCapiEvent } = await import('../services/capi.service');
                const formats = await getTenantCapiFormats(resolvedTenantId);
                const replyLower = adminReplyText.toLowerCase();

                // A. InitiateCheckout jika pesan memuat format_checkout
                const checkoutKeyword = formats.formatCheckout.toLowerCase().replace(/\s+/g, ' ').trim();
                if (checkoutKeyword.length > 0 && replyLower.includes(checkoutKeyword)) {
                  let adClick: any;
                  try {
                    adClick = await prisma.adClick.findUnique({ where: { customerId: customer.id } });
                  } catch (_) {
                    adClick = undefined;
                  }
                  fireCapiEvent({
                    eventName: 'InitiateCheckout',
                    customer,
                    adClick: adClick || undefined,
                    tenantId: resolvedTenantId,
                    customData: { source: 'ADMIN_HP_FORM_SENT' },
                  });
                  console.log(`[CAPI] InitiateCheckout triggered from WhatsApp HP outbound message (${customer.phone}).`);
                }

                // B. Purchase detection jika pesan memuat format_purchase
                const purchaseKeyword = formats.formatPurchase.toLowerCase().trim();
                if (purchaseKeyword.length > 0 && replyLower.includes(purchaseKeyword)) {
                  const { maybeFirePurchaseEvent } = await import('../services/purchase-detection.service');
                  await maybeFirePurchaseEvent({
                    customer,
                    conversation,
                    text: adminReplyText,
                    tenantId: resolvedTenantId,
                  });
                }
              } catch (capiErr: any) {
                console.warn('[CAPI OUTBOUND ERROR]', capiErr.message);
              }
              }
            }
          }
        }
        return reply.status(200).send({ status: 'IGNORED_OUTBOUND' });
      }

      // Inbound message (dari customer ke bot)
      const from = payload.from;
      const chatId = payload.chatId || from || '';

      // --- FILTER CHAT GRUP & NON-PERSONAL (Abaikan group/broadcast/status/newsletter) ---
      const isGroup = (payload.from && payload.from.endsWith('@g.us')) || 
                      (payload.chatId && payload.chatId.endsWith('@g.us')) ||
                      chatId.endsWith('@g.us');
      if (isGroup) {
        return reply.status(200).send({ status: 'IGNORED_GROUP_MESSAGE' });
      }

      const fromJid = payload.from || payload.chatId || '';
      if (fromJid.includes('@broadcast') || fromJid.includes('@newsletter') || fromJid.includes('status@')) {
        return reply.status(200).send({ status: 'IGNORED_NON_PERSONAL' });
      }

      // Resolusi Real Phone Number & Primary JID dari Payload
      const { phone: extractedPhone, resolvedJid: payloadResolvedJid } = extractRealPhoneFromWahaPayload(payload);
      let resolvedJid = payloadResolvedJid;
      let phone = extractedPhone;

      if (!phone || parseJidType(chatId) === 'lid') {
        const jidFromWaha = await tenantWaha.resolvePrimaryJid(chatId);
        if (parseJidType(jidFromWaha) === 'phone') {
          phone = normalizeWahaJid(jidFromWaha);
          resolvedJid = `${phone}@c.us`;
        }
      }

      const waMessageId = payload.id;
      if (!waMessageId) {
        return reply.status(200).send({ status: 'IGNORED_NO_ID' });
      }

      // Guard (W-005): JID yang tidak bisa diekstrak jadi nomor HP (junk/status) jangan sampai
      // membuat customer ber-phone kosong/aneh di database. Dievaluasi SEBELUM idempotency
      // agar phone unresolved tidak mengklaim messageId ke memori.
      if (!phone) {
        console.warn(`[NO PHONE] Skipping message from unparseable chat ${chatId || '(unknown)'}.`);
        return reply.status(200).send({ status: 'IGNORED_NO_PHONE' });
      }

      // --- IDEMPOTENCY CHECK (W-005: Read-Only, klaim dilakukan setelah enqueue sukses) ---
      const isDuplicate = await messageService.isDuplicateMessage(waMessageId, resolvedTenantId);
      if (isDuplicate) {
        console.log(`[IDEMPOTENCY SKIP] WAHA Message ID ${waMessageId} has already been processed. Skipping retry.`);
        return reply.status(200).send({ status: 'IGNORED_DUPLICATE' });
      }

      const msgObj = payload.message as any;
      const inboundTextPreview = payload.body || msgObj?.conversation || msgObj?.extendedTextMessage?.text || (payload.type === 'image' ? '[GAMBAR]' : '[MEDIA]');
      stageLog('INCOMING', `Customer: "${inboundTextPreview.slice(0, 50).replace(/\n/g, ' ')}${inboundTextPreview.length > 50 ? '...' : ''}"`, phone);
      let contactName = payload._data?.notifyName;
      if (!contactName) {
        try {
          const cObj = await tenantWaha.getContact(chatId);
          contactName = cObj?.pushname || cObj?.name || undefined;
        } catch (_) { logBestEffortError('webhook.wa_getContact', _); }
      }

      // --- MEDIA INBOUND (gambar customer) — DIEKSEKUSI SEBELUM STALE GUARD ---
      // Supaya image dari WA Web/Official tetap tersimpan ke storage/media/inbound
      // meski timestamp telat (reconnect/QR burst) dan tetap muncul di LiveChat.
      const pAny = payload as any;

      // Normalisasi kanonis pesan (Tipe, Content, Lokasi, Media, Kontak)
      const canonical = parseCanonicalInboundMessage(payload, { customerPhone: phone });

      // Strict Real Location check (koordinat 0,0 dari EXIF/WA Web image DIBUANG).
      const {
        rawLat,
        rawLng,
        hasRealLocation,
        isLocationMsgType,
      } = extractWahaLocation(payload);

      const isInboundImage = canonical.type === 'image';

      // Caption WAHA NOWEB sering ada di body, bukan caption — fallback ke body
      const imageCaption = (pAny.message?.imageMessage?.caption) || pAny.caption || (isInboundImage ? pAny.body : '') || pAny._data?.caption || pAny._data?.body || '';
      let inboundMedia: any = null;
      if (isInboundImage) {
        try {
          const { mediaService } = await import('../services/media.service');
          let buffer: Buffer | null = null;
          const mimeType = pAny.message?.imageMessage?.mimetype || pAny.media?.mimetype || pAny.media?.mime_type || pAny._data?.mimetype || pAny.mimetype || 'image/jpeg';
          const mediaUrlCandidate = pAny.media?.url || pAny._data?.mediaUrl || pAny._data?.deprecatedMms3Url || pAny.media?.deprecatedMms3Url || null;
          // 1. Coba download langsung dari URL WAHA jika ada
          if (mediaUrlCandidate) {
            buffer = await tenantWaha.fetchUrl(String(mediaUrlCandidate));
          } else if (pAny.media?.url) {
            buffer = await tenantWaha.fetchUrl(String(pAny.media.url));
          }
          // 2. Fallback ke tenantWaha.downloadMedia (multi-endpoint)
          if (!buffer || buffer.length === 0) {
            buffer = await tenantWaha.downloadMedia(waMessageId, chatId);
          }
          // 3. Fallback ke base64 jpegThumbnail jika download gagal
          if ((!buffer || buffer.length === 0) && (pAny.message?.imageMessage?.jpegThumbnail || pAny._data?.jpegThumbnail)) {
            const thumbB64 = pAny.message?.imageMessage?.jpegThumbnail || pAny._data?.jpegThumbnail;
            buffer = Buffer.from(thumbB64, 'base64');
          }
          if (buffer && buffer.length > 0) {
            const saved = await mediaService.saveInboundMedia({ tenantId: resolvedTenantId, buffer, mimeType });
            inboundMedia = {
              url: saved.hdUrl || saved.thumbUrl,
              hdUrl: saved.hdUrl,
              thumbUrl: saved.thumbUrl,
              mimeType,
              caption: imageCaption || null,
            };

            // Deteksi bukti bayar di background (fire-and-forget, tidak menahan webhook response; skip staf internal)
            const isStaffSender = await customerService.isStaffPhoneInTenant(phone, resolvedTenantId, { failOpenOnDbError: true });
            if (!isStaffSender) {
              import('../services/customer-payment-proof.service')
                .then(({ attachFromInbound }) => {
                  void attachFromInbound({
                    tenantId: resolvedTenantId,
                    phone,
                    contactName,
                    mediaUrl: saved.hdUrl || saved.thumbUrl || '',
                    buffer: buffer!,
                    mimeType,
                    waMessageId,
                  });
                })
                .catch((proofErr) => {
                  console.warn('[PAYMENT PROOF HOOK] Background dispatch error:', proofErr?.message || proofErr);
                });
            }
          } else if (mediaUrlCandidate) {
            const rawUrl = String(mediaUrlCandidate);
            const urlPath = rawUrl.replace(/^https?:\/\/[^/]+/, '');
            inboundMedia = {
              url: urlPath,
              hdUrl: urlPath,
              mimeType,
              caption: imageCaption || null,
            };
          } else if (pAny.media?.url) {
            const rawUrl = String(pAny.media.url);
            const urlPath = rawUrl.replace(/^https?:\/\/[^/]+/, '');
            inboundMedia = {
              url: urlPath,
              hdUrl: urlPath,
              mimeType,
              caption: imageCaption || null,
            };
          } else {
            console.warn(`[WAHA MEDIA WARNING] Gagal mengunduh gambar dari WAHA untuk pesan ${waMessageId} (chat: ${chatId}) — buffer kosong / null.`);
          }
        } catch (mediaErr: any) {
          console.warn('[WAHA MEDIA] Gagal menyimpan media inbound:', mediaErr.message);
        }
      }

      // Canonical Inbound Content — Single Source of Truth
      const inboundContent = canonical.content;

      const mergeMediaIntoPayload = (p: any) => {
        const cleanedPayload = { ...p };
        if (canonical.location) {
          cleanedPayload.location = canonical.location;
        } else if (!hasRealLocation) {
          delete cleanedPayload.location;
          if (cleanedPayload._data) delete cleanedPayload._data.location;
        }
        if (inboundMedia) {
          cleanedPayload.media = inboundMedia;
        } else if (canonical.media) {
          cleanedPayload.media = canonical.media;
        }
        if (canonical.contact) {
          cleanedPayload.contact = canonical.contact;
        }
        if (canonical.quoted) {
          cleanedPayload.quoted_message = canonical.quoted;
        }
        cleanedPayload.canonicalType = canonical.type;
        return cleanedPayload;
      };

      // --- FAST-PATH GUARD: STALE / CATCH-UP MESSAGE (Mencegah banjir sync saat QR scan / reconnect) ---
      // Pesan lama tetap dicatat ke database (audit trail & Live Chat) dengan media jika ada,
      // tetapi dilewati dari bot auto-reply & API eksternal.
      // ING-10: keputusan basi dipusatkan di `inbound-guard.service` (seam bersama WABA).
      const inboundMsgDate = parseProviderTimestamp(payload.timestamp);
      const maxAgeSeconds = resolveMaxInboundAgeSeconds();
      let staleDecision = classifyStaleInbound({
        timestamp: payload.timestamp,
        maxAgeSeconds,
        isGpsShare: hasRealLocation,
        isImage: isInboundImage,
      });
      if (staleDecision.stale) {
        // Form reservasi basi tetap di-capture (Siska #777). Cek hanya saat pesan
        // benar-benar basi agar import parser tetap lazy seperti sebelumnya.
        if (staleDecision.action === 'log_only') {
          const rawBodyForStale = payload.body || msgObj?.conversation || msgObj?.extendedTextMessage?.text || imageCaption || '';
          let isStaleForm = false;
          try {
            const { isReservationFormMessage: _isFormStale } = await import('../utils/reservation-text-parser');
            isStaleForm = _isFormStale(rawBodyForStale);
          } catch (_scErr4) { logBestEffortError('webhook.best_effort', _scErr4); }
          staleDecision = classifyStaleInbound({
            timestamp: payload.timestamp,
            maxAgeSeconds,
            isGpsShare: hasRealLocation,
            isReservationForm: isStaleForm,
            isImage: isInboundImage,
          });
        }

        if (staleDecision.action === 'proceed') {
          if (staleDecision.reason === 'gps_share') {
            console.log(`[STALE GUARD BYPASS] GPS Shareloc dari ${phone} terdeteksi meski age ${staleDecision.ageSeconds}s (> ${maxAgeSeconds}s) — lanjut ke jalur GPS sync prioritas.`);
          } else {
            console.log(`[STALE GUARD BYPASS] Reservation form dari ${phone} terdeteksi meski age ${staleDecision.ageSeconds}s (> ${maxAgeSeconds}s) — lanjut ke jalur capture (Siska #777).`);
          }
        } else {
          if (staleDecision.reason === 'image') {
            // Image stale tetap simpan dengan media, jangan hilangkan gambar
            console.log(`[STALE IMAGE] Message ${waMessageId} from ${phone} is ${staleDecision.ageSeconds}s old — tetap simpan image ke LiveChat.`);
          } else {
            console.log(`[STALE MESSAGE GUARD] Message ${waMessageId} from ${phone} is ${staleDecision.ageSeconds}s old (threshold: ${maxAgeSeconds}s). Fast-tracking to DB only and dropping auto-reply/side-effects.`);
          }
          await logInboundWithoutReply({
            tenantId: resolvedTenantId,
            phone,
            contactName,
            waMessageId,
            content: inboundContent,
            payloadRaw: mergeMediaIntoPayload(payload),
            createdAt: inboundMsgDate,
            isHistorical: true,
            preserveUnreadIfUnreplied: true,
            skipMqlEvaluation: true,
          });
          return reply.status(200).send({ status: 'IGNORED_STALE_MESSAGE' });
        }
      }

      const existingCustomer = await customerService.getCustomerByPhone(phone, resolvedTenantId);
      let labels: string[] | null = null;

      const isInternalStaff =
        Boolean((existingCustomer as any)?.is_internal_staff) ||
        (await customerService.isStaffPhoneInTenant(phone, resolvedTenantId, { failOpenOnDbError: true }));

      // 1. Cek flag customer / relasi label di database (seam bersama ING-10)
      let isBypassChat =
        isInternalStaff ||
        (await resolveInboundBypass({
          customer: existingCustomer,
          phone,
          tenantId: resolvedTenantId,
        }));

      // 2. Fallback jika customer baru atau belum tersinkronisasi labels_synced_at
      if (!isBypassChat && (!existingCustomer || existingCustomer.labels_synced_at === null)) {
        labels = await tenantWaha.getChatLabelsOrNull(chatId);
        if (labels !== null) {
          const hasBypass = labels.some((l) => isBypassLabelName(l));
          const isAdmin = labels.some((l) => l.toLowerCase() === 'admin');
          const isHold = labels.some((l) => l.toLowerCase() === 'hold');
          if (existingCustomer) {
            customerService.setLabelFlags(phone, { isAdminLabeled: isAdmin || hasBypass, isHoldLabeled: isHold }, resolvedTenantId).catch((_scErr3) => logBestEffortError('webhook.customer_setLabelFlags', _scErr3));
          }
          if (isAdmin || hasBypass) {
            isBypassChat = true;
          }
        }
      }

      // --- CHOKE POINT GPS PIN TUNGGAL (insiden #138 — Bunda Agatha, 25 Sep 2026) ---
      // Satu-satunya ingest WAJIB untuk SEMUA inbound GPS, diletakkan SEBELUM semua
      // return path: bypass admin (949), legacy scrape, blocked, AI scope gate,
      // human handling, dan jalur normal queue. Menutup G1 (jalur normal & gate
      // global_bot_disabled di machine.ts dulu membuang GPS begitu saja) dan G2
      // (kegagalan tulis kini meninggalkan audit LOCATION_INGEST_FAILED persisten,
      // bukan console.warn yang hangus bersama log container saat recreate).
      if (hasRealLocation && !isInternalStaff) {
        try {
          const ingestCustomer =
            existingCustomer ||
            (await customerService.getOrCreateCustomer(phone, contactName, resolvedTenantId, {
              skipFollowUpScheduling: isBypassChat,
            }));
          const gpsResult = await locationIngestService.ingestGpsPin({
            customer: ingestCustomer,
            incomingMessage: buildPinIncomingMessageFromCanonical(canonical),
            tenantId: resolvedTenantId,
          });
          logLocationIngestResult(gpsResult, phone, 'webhook');
        } catch (ingestErr: any) {
          logLocationIngestThrown(ingestErr, phone, 'webhook');
        }
      }

      // --- MEDIA BERAT (video/audio/document): unduh BACKGROUND fire-and-forget ---
      // Keputusan: image tetap sinkron (dipakai Live Chat), media berat TIDAK dirender
      // di Live Chat tapi tetap diarsipkan ke storage supaya tidak hilang. Webhook tidak
      // boleh diblok menunggu unduhan besar (latency ke WAHA) — jalankan tanpa await.
      // Deteksi media berat dari tipe KANONIS (SSOT), BUKAN `payload.message` mentah
      // yang tidak selalu ada di payload WAHA NOWEB/Baileys (struktur sebenarnya di
      // `_data.message`) maupun `payload.type`. Tanpa ini audio/voice note TIDAK
      // pernah diarsipkan → file WAHA (lifetime 180s) hilang → player 404.
      const isAudioOrVoice = canonical.type === 'audio' || canonical.type === 'voice_note';
      const isVideoMsg = canonical.type === 'video';
      const isDocumentMsg = canonical.type === 'document';
      const heavyMediaType: 'audio' | 'video' | 'document' | null =
        isAudioOrVoice ? 'audio' : isVideoMsg ? 'video' : isDocumentMsg ? 'document' : null;
      if (heavyMediaType && !isInboundImage) {
        const heavyMime =
          canonical.media?.mimeType ||
          payload.message?.videoMessage?.mimetype ||
          payload.message?.audioMessage?.mimetype ||
          (heavyMediaType === 'audio'
            ? 'audio/ogg'
            : heavyMediaType === 'video'
            ? 'video/mp4'
            : 'application/octet-stream');
        const heavyFileName =
          canonical.media?.fileName ||
          payload.message?.documentMessage?.fileName ||
          payload.message?.documentMessage?.title ||
          pAny._data?.message?.documentMessage?.fileName ||
          pAny.fileName ||
          undefined;
        const heavyCaption =
          canonical.media?.caption ||
          payload.message?.videoMessage?.caption ||
          pAny.caption ||
          undefined;
        void (async () => {
          try {
            const { mediaService } = await import('../services/media.service');
            // Unduh: coba URL langsung dulu (bila ada), fallback ke downloadMedia multi-endpoint.
            const heavyMediaUrl =
              canonical.media?.url ||
              pAny.media?.url ||
              pAny._data?.mediaUrl ||
              pAny._data?.deprecatedMms3Url ||
              null;
            let buffer: Buffer | null = null;
            if (heavyMediaUrl) {
              try {
                buffer = await tenantWaha.fetchUrl(String(heavyMediaUrl));
              } catch {
                buffer = null;
              }
            }
            if (!buffer || buffer.length === 0) {
              buffer = await tenantWaha.downloadMedia(waMessageId, chatId);
            }
            if (buffer && buffer.length > 0) {
              const saved = await mediaService.saveInboundMedia({ tenantId: resolvedTenantId, buffer, mimeType: heavyMime });
              // Lampirkan URL lokal ke record pesan + siarkan SSE agar bubble yang sudah
              // tampil langsung memperoleh player audio / tautan unduhan tanpa refresh.
              try {
                const bgCustomer = await customerService.getCustomerByPhone(phone, resolvedTenantId);
                if (bgCustomer) {
                  const bgConv = await conversationService.getOrCreateConversation(bgCustomer.id, resolvedTenantId);
                  await messageService.attachMediaToMessage(bgConv.id, waMessageId, resolvedTenantId, {
                    url: saved.hdUrl || saved.thumbUrl,
                    hdUrl: saved.hdUrl,
                    thumbUrl: saved.thumbUrl,
                    mimeType: heavyMime,
                    fileName: heavyFileName,
                    caption: heavyCaption ?? null,
                  });
                }
              } catch (attachErr: any) {
                console.warn(`[WAHA MEDIA] Gagal melampirkan media ${heavyMediaType} ${waMessageId} ke record:`, attachErr.message);
              }
              console.log(`[WAHA MEDIA] ${heavyMediaType} inbound ${waMessageId} arsip tersimpan + ter-link ke DB (background).`);
            } else {
              console.warn(`[WAHA MEDIA WARNING] Buffer kosong untuk ${heavyMediaType} ${waMessageId}.`);
            }
          } catch (mediaErr: any) {
            console.warn(`[WAHA MEDIA] Gagal mengarsipkan ${heavyMediaType} inbound ${waMessageId} (background):`, mediaErr.message);
          }
        })();
      }

      if (isBypassChat) {
        console.log(`[BYPASS CHAT] Chat ${chatId} has bypass/admin label (Skip / Admin CS). Logging to Live Chat and bypassing bot auto-reply.`);
        const adminCustomer = await customerService.getOrCreateCustomer(phone, contactName, resolvedTenantId, { skipFollowUpScheduling: true });
        const adminConversation = await conversationService.getOrCreateConversation(adminCustomer.id, resolvedTenantId);

        // Ingest CTWA referral jika pesan membawa metadata iklan native (memastikan
        // nomor admin/test tetap tercatat ad click-nya). Gate HANYA `ctwaClid`:
        // pencocokan promo-code `[xx]` adalah tanggung jawab tunggal
        // matchAdClickAndFireContact (anti-duplikasi regex lintas jalur).
        if (!isInternalStaff && !(adminCustomer as any)?.is_internal_staff) {
          try {
            const wahaReferral = extractWahaAdReferral(payload);
            if (wahaReferral?.ctwaClid) {
              await matchAdClickAndFireContact({
                bodyText: inboundContent,
                isNewCustomerRecord: false,
                customer: adminCustomer,
                tenantId: resolvedTenantId,
                referral: wahaReferral,
              });
            }
          } catch (ctwaErr: any) {
            console.warn('[BYPASS CTWA INGEST ERROR]', ctwaErr.message);
          }
        }

        await logInboundWithoutReply({
          tenantId: resolvedTenantId,
          phone,
          contactName,
          customer: adminCustomer,
          conversation: adminConversation,
          content: inboundContent,
          waMessageId,
          payloadRaw: mergeMediaIntoPayload(payload),
          createdAt: inboundMsgDate,
          skipMqlEvaluation: true,
        });

        if (!adminConversation.is_human_handling) {
          await conversationService.escalateToHumanHandling(
            adminConversation,
            phone,
            'Nomor berlabel Skip / Admin CS (Manual Handling)',
            resolvedTenantId,
            'admin_labeled'
          ).catch((_scErr3) => logBestEffortError('webhook.best_effort', _scErr3));
        }

        return reply.status(200).send({ status: 'IGNORED_ADMIN' });
      }

      // --- LEGACY PER-CONTACT SCRAPE TRIGGER (Task 2 / flag: ENABLE_LEGACY_LABEL_SCRAPE_TRIGGER) ---
      // Posisi: SETELAH admin bypass, SEBELUM getOrCreateCustomer utama. Jika chat
      // berlabel 'legacy' dan customer belum pernah di-scrape, kita picu scraping
      // historis per-kontak dan return 200 TANPA masuk ke state machine.
      if (process.env.ENABLE_LEGACY_LABEL_SCRAPE_TRIGGER === 'true') {
        // Ambil label dari WAHA hanya jika belum di-fetch di jalur admin bypass
        if (labels === null) {
          labels = await tenantWaha.getChatLabels(chatId);
        }
        if (labels.some(l => l.toLowerCase() === 'legacy')) {
          if (existingCustomer && !existingCustomer.legacy_scraped_at) {
            console.log(`[LEGACY SCRAPE TRIGGER] Chat ${chatId} labeled 'legacy', customer not yet scraped. Triggering.`);
            // Log inbound message ke audit trail
            await logInboundWithoutReply({
              tenantId: resolvedTenantId,
              phone,
              contactName,
              content: inboundContent,
              waMessageId,
              payloadRaw: mergeMediaIntoPayload(payload),
              createdAt: inboundMsgDate,
            });
            // Mandat Anti-Label WAHA: penandaan hold via DB internal (is_human_handling), zero WAHA label
            // Fire-and-forget scrape
            import('../services/per-contact-legacy-scrape.service').then(({ perContactLegacyScrapeService }) => {
              perContactLegacyScrapeService.scrapeContactUntilFirstLead(chatId, resolvedTenantId)
                .catch((err: any) => console.error('[LEGACY SCRAPE ERROR]', err));
            });
            return reply.status(200).send({ status: 'LEGACY_SCRAPE_TRIGGERED' });
          }
        }
      }


      // Periksa apakah customer baru (belum ada record di database)
      const isNewCustomerRecord = !existingCustomer;

      // Ambil/Buat record Customer & Conversation
      const customer = await customerService.getOrCreateCustomer(phone, contactName, resolvedTenantId);

      // Periksa apakah customer baru (belum ada record di database)
      const isNewCustomer = Date.now() - new Date(customer.created_at).getTime() < 5000;

      // --- Mandat Anti-Label WAHA: 'new customer' ditandai via DB internal (customer.labels), zero WAHA label ---
      // Flag is_new_customer sudah tercatat di kolom created_at (record baru < 5 detik)

      let conversation = await conversationService.getOrCreateConversation(customer.id, resolvedTenantId);
      conversationService.updateLastCustomerMessageAt(conversation.id, resolvedTenantId, inboundMsgDate).catch((_scErr3) => logBestEffortError('webhook.best_effort', _scErr3));

      // --- GUARD CLAUSE: BLOCKED CUSTOMER (Tergolong di awal pemrosesan, setelah Idempotency Check) ---
      if (customer.status === 'blocked') {
        console.warn(`[BLOCKED ACCESS] Blocked customer ${phone} attempted to send a message. Logging to audit and dropping response.`);
        await logInboundWithoutReply({
          tenantId: resolvedTenantId,
          phone,
          contactName,
          customer,
          conversation,
          content: inboundContent,
          waMessageId,
          payloadRaw: mergeMediaIntoPayload(payload),
          createdAt: inboundMsgDate,
        });
        return reply.status(200).send({ status: 'BLOCKED' });
      }



      // --- AUTO-RELEASE SEWA (dipindah ke SEBELUM scope gate) ---
      // Wajib dievaluasi lebih dulu agar enforceAiScopeGate menerima state riil:
      // pasien lama/legacy terkunci permanen; jadwal aktif menunggu 48 jam; sewa
      // CS biasa mengikuti timeout config. Berlaku juga utk PARITAS WABA.
      // (Anti-Label WAHA: hanya menyentuh is_human_handling + flag DB internal.)
      {
        const autoRelease = conversationService.checkAndApplyAutoRelease(conversation, resolvedTenantId);
        conversation = autoRelease.updatedConversation;
      }

      // --- AI ROLLOUT SCOPE GATE (Task: AI hanya untuk customer baru) ---
      // Evaluasi sebelum state machine / AI Router / LLM. Legacy customer yang
      // tidak eligible di-senyapkan (human handling + escalation khusus) — lihat
      // ai-scope-gate.service.ts utk detail definisi "reset boundary" & mid-flow defer.
      const scopeGate = await enforceAiScopeGate({
        customer,
        conversation,
        tenantId: resolvedTenantId,
        content: inboundContent,
        waMessageId,
        payloadRaw: mergeMediaIntoPayload(payload),
        createdAt: inboundMsgDate,
      });
      if (scopeGate.action === 'silence') {
        return reply.status(200).send({ status: scopeGate.status });
      }

      // Converted standardized incoming message format
      const incomingMessage: any = {
        id: waMessageId,
        from: phone,
        chatId,
        timestamp: String(payload.timestamp || Math.floor(Date.now() / 1000)),
        type: canonical.type === 'location' || canonical.type === 'live_location'
          ? 'location'
          : canonical.type === 'image'
            ? 'image'
            : canonical.type === 'voice_note' || canonical.type === 'audio'
              ? 'audio'
              : canonical.type === 'document'
                ? 'document'
                : canonical.type === 'video'
                  ? 'video'
                  : canonical.type === 'sticker'
                    ? 'sticker'
                    : canonical.type === 'contact'
                      ? 'contact'
                      : 'text',
        text: canonical.type === 'text' && payload.body ? { body: payload.body } : undefined,
        location: canonical.location
          ? { latitude: canonical.location.latitude, longitude: canonical.location.longitude, ...(canonical.type === 'live_location' || canonical.location.isLive ? { isLive: true } : {}), ...(canonical.location.address ? { address: canonical.location.address } : {}), ...(canonical.location.name ? { name: canonical.location.name } : {}) }
          : undefined,
        media: inboundMedia || canonical.media,
        contact: canonical.contact,
        canonicalType: canonical.type,
        quoted: canonical.quoted,
      };

      // ING-10: pre-logging inbound non-balasan — seam bersama WABA.
      const logInboundSilent = () =>
        logInboundWithoutReply({
          tenantId: resolvedTenantId,
          phone,
          contactName,
          customer,
          conversation,
          content:
            (incomingMessage as any).originalText ||
            inboundContent ||
            incomingMessage.text?.body ||
            '[PESAN]',
          waMessageId,
          payloadRaw: mergeMediaIntoPayload(payload),
          createdAt: inboundMsgDate,
        });

      // --- PURCHASE EVENT DETECTION (sebelum state machine / HUMAN HANDLING guard,
      //     agar tetap berjalan walau bot silent). Pesan berisi keyword format_purchase
      //     + nominal rupiah → fire event CAPI 'Purchase' & tandai reservasi. ---
      if (incomingMessage.type === 'text' && incomingMessage.text?.body) {
        try {
          const { maybeFirePurchaseEvent } = await import('../services/purchase-detection.service');
          await maybeFirePurchaseEvent({
            customer,
            conversation,
            text: incomingMessage.text.body,
            tenantId: resolvedTenantId,
          });
        } catch (purchaseErr) {
          console.warn('[CAPI] Purchase detection error:', (purchaseErr as Error).message);
        }
      }

      // --- ATTRIBUTION CHECK & CAPI CONTACT (SHARED SERVICE) ---
      // Ekstraksi metadata iklan CTWA langsung dari payload WAHA (Issue #119).
      // Jalur stale / blocked sudah return lebih awal. Jalur bypass admin TIDAK
      // masuk sini karena sudah di-ingest khusus di blok bypass (agar ad click
      // nomor admin tetap tercatat). Fail-open bila payload organik.
      const bodyText = incomingMessage.text?.body || '';
      const wahaReferral = extractWahaAdReferral(payload);
      const attributionResult = await matchAdClickAndFireContact({
        bodyText,
        isNewCustomerRecord,
        customer,
        tenantId: resolvedTenantId,
        referral: wahaReferral,
        lastCustomerMessageAt: conversation.last_customer_message_at ?? conversation.last_message_at ?? null,
      });

      // Simpan teks asli (lengkap dengan Promo[xx]) untuk Live Chat & DB audit trail.
      // text.body yang sudah di-strip dipakai khusus lapisan inferensi (LLM/NLU);
      // salinan eksplisitnya tersedia sebagai cleanTextForAi.
      incomingMessage.originalText = bodyText;
      if (incomingMessage.text && attributionResult.strippedText) {
        incomingMessage.text.body = attributionResult.strippedText;
        (incomingMessage as any).cleanTextForAi = attributionResult.strippedText;
      } else if (incomingMessage.text) {
        (incomingMessage as any).cleanTextForAi = incomingMessage.text.body;
      }


      // JIKA is_human_handling === true (dan belum timed out):
      if (conversation.is_human_handling) {
        // Grace period check: if escalation happened less than 30 seconds ago,
        // do not auto-release even if hold label is not returned (to handle api latency / async sync delay)
        // Exempt the unit test environment from this grace period since tests run instantly
        const isTesting = process.env.NODE_ENV === 'test';
        const timeSinceEscalation = conversation.human_handling_since && !isTesting
          ? Date.now() - new Date(conversation.human_handling_since).getTime()
          : Infinity;

        if (timeSinceEscalation <= 30000) {
          console.log(`[ESCALATION GRACE PERIOD] Conversation ${conversation.id} escalated recently (${(timeSinceEscalation / 1000).toFixed(1)}s ago). Bypassing WhatsApp label release checks.`);
          // Siska #777 FIX: tetap coba capture reservasi meski dalam grace period — jangan silent-drop form.
          try {
            const raw = incomingMessage.text?.body || '';
            const { tryCaptureReservationFormFromRaw } = await import('../services/reservation-lifecycle.service');
            await tryCaptureReservationFormFromRaw({
              tenantId: resolvedTenantId,
              customerId: customer.id,
              chatId, conversationId: conversation?.id,
              raw,
              history: conversation?.history || [],
              source: 'WEBHOOK_HUMAN_GRACE_CAPTURE',
              customer,
            });
          } catch (e: any) { console.warn('[HUMAN GRACE AUTO-CAPTURE ERROR]', e.message); }
          // PRIORITAS GPS PIN: Sinkron instan koordinat asli WA (is_native_pin=true) sebelum early-return
          try {
            if (incomingMessage.type === 'location' || (incomingMessage.location && incomingMessage.location.latitude != null)) {
              const { humanBackgroundEnrichmentService } = await import('../services/human-background-enrichment.service');
              await humanBackgroundEnrichmentService.enrichSync({ customer, conversation, incomingMessage, history: [] } as any, resolvedTenantId);
            } else {
              const rawLocText = incomingMessage.text?.body || '';
              const hasMapsLink = rawLocText && (await import('../domain/location-evidence')).hasLocationEvidence(rawLocText);
              if (hasMapsLink) {
                const { humanBackgroundEnrichmentService } = await import('../services/human-background-enrichment.service');
                await humanBackgroundEnrichmentService.enrichSync({ customer, conversation, incomingMessage, history: [] } as any, resolvedTenantId);
              }
            }
          } catch (e: any) { console.warn('[HUMAN GRACE GPS SYNC ERROR]', e.message); }
          // Log pesan ke DB Audit Trail
          await logInboundSilent();

          return reply.status(200).send({ status: 'HUMAN_HANDLING_ACTIVE_SILENT' });
        }

        // If hold label feature is disabled (default disabled di produksi), do not check WAHA labels for release
        const enableHoldLabel = process.env.ENABLE_WAHA_HOLD_LABEL === 'true' || (process.env.NODE_ENV === 'test' && process.env.ENABLE_WAHA_HOLD_LABEL !== 'false');
        if (!enableHoldLabel) {
          console.log(`[LABEL SYNC DISABLED] Skipping WAHA label checks in production (UI-managed mode). Bot stays silent in HUMAN_HANDLING.`);
          // Siska #777 FIX: tetap coba capture reservasi meski label sync disabled — fallback inline sebelum silent return.
          try {
            const raw = incomingMessage.text?.body || '';
            const { tryCaptureReservationFormFromRaw } = await import('../services/reservation-lifecycle.service');
            const result = await tryCaptureReservationFormFromRaw({
              tenantId: resolvedTenantId,
              customerId: customer.id,
              chatId, conversationId: conversation?.id,
              raw,
              history: conversation?.history || [],
              source: 'WEBHOOK_HOLD_DISABLED_CAPTURE',
              customer,
            });
            if (!result.captured && result.parseError) {
              console.warn(`[HUMAN HOLD-DISABLED PARSE FAIL] ${result.parseError} missing=${result.missingFields?.join(',')}`);
            }
          } catch (e: any) { console.warn('[HUMAN HOLD-DISABLED AUTO-CAPTURE ERROR]', e.message); }
          // PRIORITAS GPS PIN: Sinkron instan sebelum early-return (HOLD_DISABLED path)
          try {
            if (incomingMessage.type === 'location' || (incomingMessage.location && incomingMessage.location.latitude != null)) {
              const { humanBackgroundEnrichmentService } = await import('../services/human-background-enrichment.service');
              await humanBackgroundEnrichmentService.enrichSync({ customer, conversation, incomingMessage, history: [] } as any, resolvedTenantId);
            } else {
              const rawLocText2 = incomingMessage.text?.body || '';
              const hasMapsLink2 = rawLocText2 && (await import('../domain/location-evidence')).hasLocationEvidence(rawLocText2);
              if (hasMapsLink2) {
                const { humanBackgroundEnrichmentService } = await import('../services/human-background-enrichment.service');
                await humanBackgroundEnrichmentService.enrichSync({ customer, conversation, incomingMessage, history: [] } as any, resolvedTenantId);
              }
            }
          } catch (e: any) { console.warn('[HUMAN HOLD-DISABLED GPS SYNC ERROR]', e.message); }
          await logInboundSilent();

          return reply.status(200).send({ status: 'HUMAN_HANDLING_ACTIVE_SILENT' });
        }

        // Periksa apakah admin telah melepas label 'hold' di WhatsApp (hanya jika ENABLE_WAHA_HOLD_LABEL=true)
        // Fast path: baca Customer.is_hold_labeled dari DB (nol HTTP ke WAHA).
        // Fallback: kolom belum tersync (DB offline / customer baru) → tanya WAHA (cached).
        let hasHoldLabel = false;
        if (customer && customer.labels_synced_at !== null && typeof customer.is_hold_labeled === 'boolean') {
          hasHoldLabel = customer.is_hold_labeled;
        } else {
          const labelObjs = await tenantWaha.getChatLabelObjectsOrNull(chatId);
          if (labelObjs !== null) {
            let isAdmin = false;
            let holdLabelId: string | null = null;
            let adminLabelId: string | null = null;
            for (const obj of labelObjs) {
              const res = await labelIdentityService.resolveInternalLabelByWahaId(resolvedTenantId, obj.id);
              let flags: { isHold: boolean; isAdmin: boolean };
              if (res.status === 'found') {
                flags = labelIdentityService.classifyInternalLabelFlags(res.label.name);
                if (flags.isHold && !holdLabelId) holdLabelId = res.label.id;
                if (flags.isAdmin && !adminLabelId) adminLabelId = res.label.id;
              } else if (res.status === 'unavailable') {
                flags = labelIdentityService.classifyInternalLabelFlags(obj.name);
              } else {
                console.warn(`[WEBHOOK HOLD] IGNORED waha_label_id=${obj.id} (nama="${obj.name}") belum dipetakan — tanpa fallback nama.`);
                continue;
              }
              if (flags.isHold) hasHoldLabel = true;
              if (flags.isAdmin) isAdmin = true;
            }
            customerService.setLabelFlags(
              phone,
              { isAdminLabeled: isAdmin, isHoldLabeled: hasHoldLabel },
              resolvedTenantId,
              { holdLabelId, adminLabelId }
            ).catch((_scErr3) => logBestEffortError('webhook.customer_setLabelFlags', _scErr3));
          }
        }

        if (!hasHoldLabel && enableHoldLabel) {
          console.log(`[ADMIN RELEASE] Hold label removed by admin for chat ${chatId}. Auto-releasing from HUMAN_HANDLING.`);
          // Sinkronkan kolom flag (event label.chat.deleted bisa terlewat; safety-net tetap reconciliation)
          customerService.setLabelFlags(phone, { isHoldLabeled: false }, resolvedTenantId).catch((_scErr3) => logBestEffortError('webhook.customer_setLabelFlags', _scErr3));
          const restoredState = conversation.previous_state || ConversationState.INITIAL;
          const updatedConv = await conversationService.updateConversationState(
            conversation.id,
            {
              currentState: restoredState,
              isHumanHandling: false,
              humanHandlingSince: null,
            },
            resolvedTenantId
          );
          if (updatedConv) {
            conversation = updatedConv;
          } else {
            conversation.is_human_handling = false;
            conversation.human_handling_since = null;
            conversation.current_state = restoredState;
          }
        } else {
          console.log(`[EXPLICIT GUARD CLAUSE] Conversation ${conversation.id} is in HUMAN_HANDLING mode. Logging inbound message and BYPASSING all LLM & auto-replies.`);
          // Siska #777 FIX: attempt capture sebelum silent return — form jangan hilang.
          try {
            const raw = incomingMessage.text?.body || '';
            const { tryCaptureReservationFormFromRaw } = await import('../services/reservation-lifecycle.service');
            await tryCaptureReservationFormFromRaw({
              tenantId: resolvedTenantId,
              customerId: customer.id,
              chatId, conversationId: conversation?.id,
              raw,
              history: conversation?.history || [],
              source: 'WEBHOOK_HUMAN_EXPLICIT_CAPTURE',
              customer,
            });
          } catch (e: any) { console.warn('[HUMAN EXPLICIT AUTO-CAPTURE ERROR]', e.message); }

          // Passive Background Location & Distance Enrichment (GPS Pin prioritas sinkron)
          try {
            const { humanBackgroundEnrichmentService } = await import('../services/human-background-enrichment.service');
            const isGpsPin = incomingMessage.type === 'location' || (incomingMessage.location && incomingMessage.location.latitude != null);
            if (isGpsPin) {
              await humanBackgroundEnrichmentService.enrichSync({ customer, conversation, incomingMessage, history: [] } as any, resolvedTenantId);
            } else {
              humanBackgroundEnrichmentService.enrichAsync({ customer, conversation, incomingMessage, history: [] } as any, resolvedTenantId);
            }
          } catch (enrichErr: any) {
            console.warn('[HUMAN ENRICH HOOK ERROR]', enrichErr?.message || enrichErr);
          }

          // Log pesan ke DB Audit Trail
          await logInboundSilent();


          // Kembalikan 200 OK tanpa memanggil state machine atau LLM!
          return reply.status(200).send({ status: 'HUMAN_HANDLING_ACTIVE_SILENT' });
        }
      }

      // --- ABUSE DETECTION CHECK (Sebelum antrean / queue) ---
      const abuseResult = await abuseDetectionService.checkAndProcessAbuse(
        customer,
        conversation,
        incomingMessage.text?.body || '',
        resolvedTenantId
      );

      if (abuseResult.blocked) {
        // Log pesan pemicu blokir ke audit trail
        await logInboundSilent();
        return reply.status(200).send({ status: 'BLOCKED' });
      }

      // Masukkan pesan ke antrian pemrosesan sekuensial per customer.
      // Payload hanya membawa identifier; worker re-fetch fresh customer/conversation
      // dari DB saat job diproses (cegah stale state / race condition pesan beruntun).
      // BURST COALESCING: jika aktif (BURST_COALESCE_MS>0) dan pesan text di state
      // open-ended, pesan di-buffer lalu di-merge jadi 1 balasan (handled=true).
      const coalesceResult = await burstCoalesceService.maybeCoalesce({
        tenantId: resolvedTenantId,
        customerId: customer.id,
        phone: customer.phone,
        conversation,
        incomingMessage,
      });

      // Task 5.1.1: Urutan kanonis persistInbound -> enqueue -> logMessage
      if (!coalesceResult.handled) {
        // 1. Persist inbound turn (RECEIVED) sebelum enqueue
        try {
          const { turnRepository } = await import('../repositories/turn.repository');
          await turnRepository.persistInbound({
            tenantId: resolvedTenantId,
            provider: 'WAHA',
            inboundMessageId: waMessageId,
            customerId: customer.id,
            conversationId: conversation.id,
            payload: { tenantId: resolvedTenantId, customerId: customer.id, phone: customer.phone, incomingMessage },
            throwOnError: process.env.NODE_ENV === 'production',
          });
        } catch (turnErr: any) {
          console.warn('[WEBHOOK TURN PERSIST WARN]', turnErr?.message || turnErr);
          if (process.env.NODE_ENV === 'production') {
            throw new Error(`[WEBHOOK INGRESS DURABILITY] Gagal persist inbound turn: ${turnErr?.message || turnErr}`);
          }
        }

        // 2. Enqueue ke durable queue (bila gagal, throw agar webhook retry dan pesan tidak diklaim terkirim)
        await queueService.enqueueMessage({
          tenantId: resolvedTenantId,
          customerId: customer.id,
          phone: customer.phone,
          incomingMessage,
          correlationId,
          turnId: `${resolvedTenantId}:WAHA:${waMessageId}`,
          provider: 'WAHA',
          inboundMessageId: waMessageId,
        });

        // 3. Pre-logging inbound ke LiveChat HANYA SETELAH enqueue durable sukses
        if (!(incomingMessage as any)._preLogged) {
          try {
            await logInboundSilent();
            (incomingMessage as any)._preLogged = true;
          } catch (preLogErr: any) {
            console.warn('[PRE-LOG INBOUND WARN]', preLogErr?.message || preLogErr);
          }
        }
        // W-005: Klaim messageId hanya setelah persist + enqueue berhasil
        messageService.claimMessageId(waMessageId, resolvedTenantId);
      } else {
        // W-005: Pesan masuk burst buffer (handled=true), klaim messageId
        messageService.claimMessageId(waMessageId, resolvedTenantId);
      }

      return reply.status(200).send({ status: 'EVENT_PROCESSED' });
    });
  });
}
