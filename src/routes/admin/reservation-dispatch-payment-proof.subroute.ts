import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { prisma } from '../../db/client';
import { tenantOf } from './route-helpers';
import { auditService } from '../../services/audit.service';
import { customerService } from '../../services/customer.service';
import {
  capiService,
  resolveTreatmentValue,
  extractValueByFormat,
  getTenantCapiFormats,
  getTenantCapiMatchingGeo,
  buildDeterministicPurchaseEventId,
  resolveCanonicalLandingUrl,
} from '../../services/capi.service';
import { buildServerEventId } from '../../services/capi-event-id';
import {
  CAPI_QUEUE_EXCLUDED_RESERVATION_STATUSES,
  PURCHASE_REVIEW_NOT_APPLICABLE,
} from '../../services/capi-review-status';
import { extractRupiahAmount } from '../../services/purchase-detection.service';
import { parseReservationText } from '../../utils/reservation-text-parser';
import { parsePaymentSection } from '../../utils/conversation-transaction-extractor';
import { resolveZipcode } from '../../utils/gazetteer-zipcode-resolver';
import { memoryReservations, filterMemoryByTenant } from './stores';
import { shouldExcludeFromCapiQueue } from '../../utils/dummy-filter';
import { logRouteError } from '../shared/route-error-logger';
import { verifyReservationPayment, unmarkLegacyPayment } from '../../services/reservation-payment-verification.service';
import { evaluatePurchaseValueMutation } from '../../domain/purchase-value-guard';
import {
  getSeriesPurchaseValue,
  getSeriesPurchaseValues,
} from '../../services/reservation-series.service';
import { logBestEffortError } from '../../utils/safe-catch';

export async function reservationDispatchPaymentProofRoutes(fastify: FastifyInstance) {
  /**
   * PUT /api/admin/reservation/:id/proof
   */
  fastify.put(
    '/api/admin/reservation/:id/proof',
    { bodyLimit: 12 * 1024 * 1024 },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: { imageB64?: string; mimeType?: string; fileName?: string; remove?: boolean };
      }>,
      reply: FastifyReply
    ) => {
      const tenantId = tenantOf(request);
      const { id } = request.params;
      const { imageB64, mimeType, fileName, remove } = request.body || {};

      try {
        const existing = await prisma.reservation.findFirst({
          where: { id, tenant_id: tenantId },
        });
        if (!existing) {
          throw new Error('Reservation not found');
        }

        let proofUrl: string | null = null;
        if (!remove && imageB64) {
          const { mediaService } = await import('../../services/media.service');
          const rawB64 = imageB64.replace(/^data:image\/[^;]+;base64,/, '');
          const resized = await mediaService.resizeImageToMax(Buffer.from(rawB64, 'base64'), 800);
          const saved = await mediaService.savePaymentProof({
            tenantId: tenantId,
            buffer: resized,
            mimeType: mimeType && mimeType !== 'application/octet-stream' ? mimeType : 'image/jpeg',
            fileName: fileName || `proof-${id}.jpg`,
          });
          proofUrl = saved.hdUrl;
        }

        const updated = await prisma.reservation.update({
          where: { id },
          data: { proof_url: proofUrl },
        });

        await auditService.logAdminAction({
          apiKey: (request as any).adminKeyUsed,
          adminIdentity: (request as any).adminIdentity,
          action: remove ? 'ADMIN_REMOVE_PROOF' : 'ADMIN_UPLOAD_PROOF',
          targetId: id,
          tenantId,
          payload: remove ? { removed: true } : { proofUrl },
          ipAddress: request.ip,
        });

        if ((updated as any).status === 'completed') {
          import('../../services/sheets/sheets-sync.service')
            .then(({ enqueueSheetsSyncBestEffort }) => enqueueSheetsSyncBestEffort(id, tenantId, '[Admin API]'))
            .catch((err: any) => {
              console.warn(`[Admin API] Gagal enqueue Sheets sync setelah upload/hapus bukti bayar (${id}):`, err?.message || err);
            });
        }

        return reply.status(200).send({ success: true, data: updated });
      } catch (error) {
        const mock = memoryReservations.get(id);
        if (mock && mock.tenant_id === tenantId) {
          mock.proof_url = remove ? null : mock.proof_url;
          mock.updated_at = new Date();
          memoryReservations.set(id, mock);
          return reply.status(200).send({ success: true, data: mock, note: 'Fallback in-memory mode' });
        }
        return reply.status(404).send({ success: false, error: 'Reservation not found' });
      }
    }
  );

  /**
   * POST /api/admin/reservation/:id/verify-payment
   * Seam kanonis: Verifikasi bukti pembayaran transfer/non-tunai oleh CS/Admin.
   * Logika bisnis ada di reservation-payment-verification.service (route bebas Prisma).
   */
  fastify.post(
    '/api/admin/reservation/:id/verify-payment',
    { bodyLimit: 12 * 1024 * 1024 },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: { proofImageB64?: string; mimeType?: string; paymentMethod?: string; amount?: number };
      }>,
      reply: FastifyReply
    ) => {
      const tenantId = tenantOf(request);
      const { id } = request.params;
      const { proofImageB64, mimeType, paymentMethod: inputMethod, amount: inputAmount } = request.body || {};

      const memoryFallback = () => {
        const mock = memoryReservations.get(id);
        if (mock && mock.tenant_id === tenantId) {
          return handleMemoryVerifyPayment(mock, {
            inputMethod,
            inputAmount,
            proofImageB64,
            adminIdentity: (request as any).adminIdentity,
            reply,
          });
        }
        return null;
      };

      try {
        const result = await verifyReservationPayment({
          tenantId,
          reservationId: id,
          proofImageB64,
          mimeType,
          paymentMethod: inputMethod,
          amount: inputAmount,
          auditContext: {
            apiKey: (request as any).adminKeyUsed,
            adminIdentity: (request as any).adminIdentity,
            ipAddress: request.ip,
          },
        });

        if (result.kind === 'not_found') {
          const fallback = memoryFallback();
          if (fallback) return fallback;
          return reply.status(404).send({ success: false, error: 'Reservasi tidak ditemukan.' });
        }
        if (result.kind === 'proof_required') {
          return reply.status(400).send({
            success: false,
            error: 'Bukti transfer wajib ada untuk verifikasi pembayaran transfer.',
          });
        }
        if (result.kind === 'price_missing') {
          return reply.status(400).send({
            success: false,
            error: 'Harga layanan belum ada di sistem. Lengkapi harga reservasi sebelum menandai lunas.',
          });
        }
        if (result.kind === 'amount_mismatch') {
          return reply.status(400).send({
            success: false,
            error: `Nominal tidak sesuai tagihan resmi (diterima: ${result.receivedAmount}, seharusnya: ${result.expectedTotal}).`,
            expectedTotal: result.expectedTotal,
            receivedAmount: result.receivedAmount,
          });
        }
        return reply.status(200).send({ success: true, data: result.data });
      } catch (error: any) {
        const fallback = memoryFallback();
        if (fallback) return fallback;
        logRouteError(request, error, 'admin.dispatch.payment-proof');
        return reply.status(500).send({ success: false, error: error.message || 'Gagal memverifikasi pembayaran' });
      }
    }
  );

  /**
   * POST /api/admin/reservation/:id/unmark-legacy-payment
   * Fase 2 (2026-12-29, CG-1/CG-3): tandai anomali legacy (purchase_occurred_at ada
   * tapi payment_verified_at null & tanpa bukti) sebagai BELUM BAYAR.
   * Bukan reset massal: keputusan per-baris, reason wajib, audit wajib.
   */
  fastify.post(
    '/api/admin/reservation/:id/unmark-legacy-payment',
    async (
      request: FastifyRequest<{ Params: { id: string }; Body: { reason?: string } }>,
      reply: FastifyReply
    ) => {
      const tenantId = tenantOf(request);
      const { id } = request.params;
      const reason = typeof (request.body as any)?.reason === 'string' ? (request.body as any).reason.trim() : '';

      if (reason.length < 5) {
        return reply.status(400).send({
          success: false,
          error: 'Alasan wajib diisi minimal 5 karakter.',
        });
      }

      const memoryFallback = () => {
        const mock = memoryReservations.get(id);
        if (!mock || mock.tenant_id !== tenantId) return null;
        if (mock.payment_verified_at) {
          return reply.status(409).send({ success: false, error: 'Reservasi ini sudah lunas terverifikasi. Tidak bisa ditandai belum bayar.' });
        }
        if (!mock.purchase_occurred_at) {
          return reply.status(409).send({ success: false, error: 'Reservasi ini tidak memiliki catatan pembayaran legacy yang bisa dibatalkan.' });
        }
        if (mock.proof_url && String(mock.proof_url).trim()) {
          return reply.status(409).send({ success: false, error: 'Reservasi memiliki bukti bayar. Verifikasi atau hapus bukti dulu sebelum menandai belum bayar.' });
        }
        const previousPurchaseOccurredAt = mock.purchase_occurred_at;
        mock.purchase_occurred_at = null;
        mock.updated_at = new Date();
        memoryReservations.set(id, mock);
        return reply.status(200).send({
          success: true,
          data: {
            reservationId: id,
            previousPurchaseOccurredAt,
            reason,
          },
          note: 'Fallback in-memory mode',
        });
      };

      try {
        const result = await unmarkLegacyPayment({
          tenantId,
          reservationId: id,
          reason,
          auditContext: {
            apiKey: (request as any).adminKeyUsed,
            adminIdentity: (request as any).adminIdentity,
            ipAddress: request.ip,
          },
        });

        if (result.kind === 'not_found') {
          const fallback = memoryFallback();
          if (fallback) return fallback;
          return reply.status(404).send({ success: false, error: 'Reservasi tidak ditemukan.' });
        }
        if (result.kind === 'already_verified') {
          return reply.status(409).send({ success: false, error: 'Reservasi ini sudah lunas terverifikasi. Tidak bisa ditandai belum bayar.' });
        }
        if (result.kind === 'no_legacy_payment') {
          return reply.status(409).send({ success: false, error: 'Reservasi ini tidak memiliki catatan pembayaran legacy yang bisa dibatalkan.' });
        }
        if (result.kind === 'has_proof') {
          return reply.status(409).send({ success: false, error: 'Reservasi memiliki bukti bayar. Verifikasi atau hapus bukti dulu sebelum menandai belum bayar.' });
        }
        return reply.status(200).send({ success: true, data: result.data });
      } catch (error: any) {
        const fallback = memoryFallback();
        if (fallback) return fallback;
        logRouteError(request, error, 'admin.dispatch.unmark-legacy-payment');
        return reply.status(500).send({ success: false, error: error.message || 'Gagal menandai belum bayar' });
      }
    }
  );

  /**
   * POST /api/admin/reservation/:id/approve-purchase
   */
  fastify.post(
    '/api/admin/reservation/:id/approve-purchase',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const tenantId = tenantOf(request);
      const { id } = request.params;
      let capiSkipped = false;
      try {
        if (id.startsWith('lead_')) {
          const customerId = id.replace('lead_', '');
          const leadBody = (request.body || {}) as { customPayload?: any };
          const leadCustomPayload = leadBody.customPayload;
          const customer = await prisma.customer.findFirst({
            where: { id: customerId, tenant_id: tenantId },
            include: { adClick: true },
          });
          if (!customer) {
            return reply.status(404).send({ success: false, error: 'Customer not found' });
          }
          const occurredDate = customer.mql_triggered_at || customer.created_at || new Date();
          const occurredAt = new Date(occurredDate);

          const leadCapiResult = await capiService.sendCapiEvent({
            eventName: 'Lead',
            customer,
            adClick: customer.adClick || undefined,
            tenantId: tenantId,
            eventTime: typeof leadCustomPayload?.event_time === 'number'
              ? leadCustomPayload.event_time
              : Math.floor(occurredAt.getTime() / 1000),
            customUserData: leadCustomPayload?.user_data,
            customData: {
              ...(leadCustomPayload?.custom_data || {}),
              source: 'ADMIN_MODERATION_APPROVE_LEAD',
              mql_bubble_count: customer.mql_bubble_count || 5,
            },
          });

          const { isCapiStrictDelivery } = await import('../../config/feature-flags');
          const strictDelivery = isCapiStrictDelivery();
          // Dedup-aware (D6): audit `MQL_LEAD_EVENT_SENT` hanya ditulis SETELAH
          // pengiriman terkonfirmasi. Bila sudah ada, events_received=0 pada
          // percobaan ulang berarti Meta men-dedup event yang sama — bukan gagal.
          let leadAlreadyConfirmed = false;
          // Hanya HTTP 200 + events_received=0 yang boleh dianggap dedup.
          // Status 4xx/5xx atau circuit breaker tetap kegagalan nyata.
          if (leadCapiResult.deliveryConfirmed === false && leadCapiResult.status === 200) {
            try {
              const priorLead = await (prisma.auditLog as any)?.findFirst?.({
                where: { tenant_id: tenantId, action: 'MQL_LEAD_EVENT_SENT', target_id: customerId },
                select: { id: true },
              });
              leadAlreadyConfirmed = priorLead != null;
            } catch {
              leadAlreadyConfirmed = false;
            }
          }
          const leadUnconfirmed =
            strictDelivery && !leadAlreadyConfirmed && leadCapiResult.deliveryConfirmed === false;

          if (leadUnconfirmed || (!leadCapiResult.success && !leadAlreadyConfirmed)) {
            console.error(`[CAPI ERROR] Approved Lead send failed/unconfirmed for ${id}: ${leadCapiResult.message || 'events_received=0'}`);
            return reply.status(502).send({
              success: false,
              error: `Meta CAPI menolak atau tidak mengonfirmasi Lead event: ${leadCapiResult.message || 'events_received=0'}`,
              metaResponse: leadCapiResult.metaResponse,
            });
          }

          await auditService.logAdminAction({
            apiKey: (request as any).adminKeyUsed,
            adminIdentity: (request as any).adminIdentity,
            action: 'MQL_LEAD_EVENT_SENT',
            targetId: customerId,
            tenantId,
            payload: {
              mql_triggered_at: occurredAt.toISOString(),
              event_id: leadCapiResult.sentEventId || null,
              events_received: leadCapiResult.eventsReceived ?? leadCapiResult.events_received ?? 0,
              delivery_confirmed: leadCapiResult.deliveryConfirmed ?? false,
              fbtrace_id: leadCapiResult.fbtrace_id || null,
              dedup_already_confirmed: leadAlreadyConfirmed || undefined,
            },
            ipAddress: request.ip,
          });

          return reply.status(200).send({
            success: true,
            alreadyDelivered: leadAlreadyConfirmed || undefined,
            message: leadAlreadyConfirmed
              ? 'Lead event sudah pernah terkonfirmasi terkirim ke Meta; pengiriman ulang terdeduplikasi.'
              : 'Lead event disetujui & dikirim ke Meta CAPI',
          });
        }

        const existing = await prisma.reservation.findFirst({
          where: { id, tenant_id: tenantId },
          include: {
            customer: {
              include: { adClick: true },
            },
          },
        });
        if (!existing) {
          throw new Error('Reservation not found');
        }

        const forceResend = (request.body as any)?.force === true;
        const forceReason = typeof (request.body as any)?.reason === 'string' ? (request.body as any).reason.trim() : '';
        const allowAged = (request.body as any)?.allowAged === true;

        if (existing.purchase_event_sent_at != null && !forceResend) {
          return reply.status(400).send({
            success: false,
            error: `Event Purchase untuk reservasi ini sudah pernah terkirim ke Meta CAPI pada ${existing.purchase_event_sent_at.toISOString()}. Gunakan force: true beserta alasan (reason) untuk mengirim ulang.`,
          });
        }

        if (existing.purchase_review_status !== 'pending' && !forceResend) {
          return reply.status(400).send({
            success: false,
            error: `Purchase event sudah diproses (status: ${existing.purchase_review_status}). Gunakan force: true beserta alasan (reason) untuk mengirim ulang.`,
          });
        }

        if (forceResend && forceReason.length < 5) {
          return reply.status(400).send({
            success: false,
            error: `Pengiriman ulang (force: true) wajib menyertakan alasan minimal 5 karakter pada field reason.`,
          });
        }

        const occurredDate = existing.purchase_occurred_at || existing.created_at || new Date();
        const occurredAt = new Date(occurredDate);
        const daysOld = Math.floor((Date.now() - occurredAt.getTime()) / (24 * 60 * 60 * 1000));
        let warning: string | undefined;
        if (daysOld > 7 && !allowAged) {
          return reply.status(400).send({
            success: false,
            error: `Event terjadi ${daysOld} hari lalu (>7 hari). Meta CAPI menolak event berumur lebih dari 7 hari karena akan merusak akurasi atribusi. Gunakan allowAged: true jika Anda yakin ingin tetap mengirimkannya.`,
          });
        }
        if (daysOld > 7) {
          warning = `Event terjadi ${daysOld} hari lalu (>7 hari) dan dikirim dengan allowAged: true. Meta CAPI kemungkinan akan mengabaikan event ini.`;
        }

        const body = (request.body || {}) as { customPayload?: any; reason?: string; force?: boolean; allowAged?: boolean };
        const customPayload = body.customPayload;

        const formats = await getTenantCapiFormats(tenantId);
        let autoResolvedVal = existing.purchase_value && existing.purchase_value > 0 ? existing.purchase_value : undefined;
        if (!autoResolvedVal) {
          const raw = existing.raw_text || '';
          if (raw && /payment|pembayaran|total\s*[:=]|treatment\s*[:=]/i.test(raw)) {
            try {
              const fin = parsePaymentSection(raw);
              if (fin.treatmentPrice > 0) autoResolvedVal = fin.treatmentPrice;
              else if (fin.totalPrice > 0) autoResolvedVal = Math.max(0, fin.totalPrice - fin.ongkir + fin.promo);
            } catch { /* safe-catch-ok: pure input parse/token/gazetteer fallback without external I/O */ }
          }
          if (!autoResolvedVal) {
            autoResolvedVal =
              extractValueByFormat(raw, formats.formatValue) ??
              extractRupiahAmount(raw, formats.formatValue) ??
              (await resolveTreatmentValue(existing.treatment_detail || raw, tenantId));
          }
        }

        // V5-C: Sesi 1 paket berseri melaporkan GROSS paket penuh ke Meta.
        if (
          (existing as any).series_id &&
          (((existing as any).session_number ?? 1) === 1)
        ) {
          const seriesValue = await getSeriesPurchaseValue(tenantId, String((existing as any).series_id));
          if (seriesValue) autoResolvedVal = seriesValue;
        }

        const customValueProvided = typeof customPayload?.custom_data?.value === 'number';
        const resolvedVal = customValueProvided
          ? customPayload.custom_data.value
          : autoResolvedVal;

        if (resolvedVal == null || resolvedVal <= 0) {
          return reply.status(400).send({
            success: false,
            error: `Nilai transaksi tidak terdeteksi dari data reservasi (nilai: ${resolvedVal ?? 'null'}). Harap tentukan nilai transaksi secara manual melalui form edit atau customPayload.custom_data.value.`,
          });
        }

        // D3: perubahan nilai pada pengiriman ulang TETAP diizinkan (keputusan
        // bisnis 2026-11-19); cukup dicatat agar jejak selisih tidak hilang.
        const approvalValueVerdict = evaluatePurchaseValueMutation({
          previousValue: existing.purchase_value,
          nextValue: resolvedVal,
          purchaseEventSentAt: existing.purchase_event_sent_at,
          mode: 'warn',
        });
        if (approvalValueVerdict.warning) {
          request.log.warn(approvalValueVerdict.warning);
        }

        const eventName = (customPayload && typeof customPayload.event_name === 'string')
          ? customPayload.event_name
          : 'Purchase';

        const eventTime = (customPayload && typeof customPayload.event_time === 'number')
          ? customPayload.event_time
          : Math.floor(occurredAt.getTime() / 1000);

        const customData = customPayload?.custom_data
          ? {
              ...customPayload.custom_data,
              source: 'ADMIN_MODERATION_APPROVE_CUSTOM',
              reservationId: existing.id,
              purchaseOccurredAt: occurredAt.toISOString(),
            }
          : {
              source: 'ADMIN_MODERATION_APPROVE',
              reservationId: existing.id,
              purchaseOccurredAt: occurredAt.toISOString(),
            };

        const { isGenericCustomerName } = await import('../../utils/name-sanitizer');
        const isCurrentGeneric = !existing.customer?.name || isGenericCustomerName(existing.customer.name);
        if (isCurrentGeneric && existing.raw_text && existing.customer) {
          try {
            const pr = parseReservationText(existing.raw_text);
            if (pr.success && pr.reservation?.name && !isGenericCustomerName(pr.reservation.name)) {
              const isMale = /^(?:ayah|pak|bapak|mas)\s+/i.test(pr.reservation.name);
              const cleanName = pr.reservation.name.replace(/^(?:ayah|pak|bapak|bunda|ibu|mama|mom|mbak|mas|kak|kakak|ny|ny\.)\s+/i, '').trim();
              if (cleanName && !['bunda', 'ibu', 'mama', 'mom', 'mbak', 'mas', 'kak', 'kakak', 'pasien', 'customer', '-'].includes(cleanName.toLowerCase())) {
                const formattedName = isMale ? `Ayah ${cleanName}`.trim() : `Bunda ${cleanName}`.trim();
                const { customerService } = await import('../../services/customer.service');
                await customerService.updateCustomerName(existing.customer.id, formattedName, tenantId, { source: 'reservation' }).catch((_scErr4) => logBestEffortError('reservation_dispatch_payment_proof.customer_updateCustomerName', _scErr4));
                existing.customer.name = formattedName;
              }
            }
          } catch (_scErr4) { logBestEffortError('reservation_dispatch_payment_proof.customer_updateCustomerName', _scErr4); }
        }

        const { buildLegacyPurchaseEventId, buildDeterministicPurchaseEventId } = await import('../../services/capi.service');

        // Task 2.4 (A-014a): Hirarki kebenaran event_id:
        // 1. Stored snapshot di DB (purchase_event_id) jika sudah pernah terkirim / tersimpan.
        // 2. Legacy event ID jika purchase_event_sent_at sudah ada tapi purchase_event_id belum tersimpan.
        // 3. Deterministic purchase event ID pur_{tenantId}_{reservationId}.
        const storedEventId = (existing as any).purchase_event_id || undefined;
        const legacyEventId = !storedEventId && existing.purchase_event_sent_at != null
          ? buildLegacyPurchaseEventId({
              trackingCode: (existing.customer as any)?.adClick?.trackingCode,
              reservationId: existing.id,
              customerId: existing.customer_id,
              eventTimeSec: Math.floor(occurredAt.getTime() / 1000),
            })
          : undefined;
        const effectiveEventId = storedEventId || legacyEventId || buildDeterministicPurchaseEventId(tenantId, existing.id);

        if (customPayload?.event_id && customPayload.event_id !== effectiveEventId) {
          request.log.warn(
            { providedEventId: customPayload.event_id, canonicalEventId: effectiveEventId },
            '[CAPI APPROVE] customPayload.event_id diabaikan demi integritas deduplikasi Meta CAPI; menggunakan canonical event_id.'
          );
        }

        const capiResult = await capiService.sendCapiEvent({
          eventName,
          customer: existing.customer,
          adClick: existing.customer?.adClick || undefined,
          value: resolvedVal,
          currency: customPayload?.custom_data?.currency || 'IDR',
          tenantId: tenantId,
          eventTime,
          customData,
          customUserData: customPayload?.user_data,
          customEventId: effectiveEventId,
          reservationId: existing.id,
        });
        capiSkipped = capiResult.skipped === true;

        // CAPI delivery evaluation (A-002 / P0-6 + D6 dedup-aware):
        // Jika CAPI_STRICT_DELIVERY aktif (default true), deliveryConfirmed === false
        // (mis. HTTP 200 dengan events_received=0) dianggap gagal kirim (502) agar
        // purchase_event_sent_at & audit tidak pernah distempel palsu.
        // KECUALI event_id kanonis yang sama sudah pernah terkirim & terkonfirmasi:
        // Meta mengembalikan 0 karena deduplikasi, bukan karena gagal.
        const { isCapiStrictDelivery } = await import('../../config/feature-flags');
        const strictDelivery = isCapiStrictDelivery();
        const alreadyDeliveredWithSameId =
          // Dedup Meta hanya berlaku untuk HTTP 200 dengan events_received=0.
          capiResult.status === 200 &&
          existing.purchase_event_sent_at != null &&
          ((existing as any).purchase_event_id || null) !== null &&
          (existing as any).purchase_event_id === effectiveEventId &&
          capiResult.sentEventId === effectiveEventId;
        const purchaseUnconfirmed =
          strictDelivery &&
          !capiSkipped &&
          capiResult.deliveryConfirmed === false &&
          !alreadyDeliveredWithSameId;

        if (purchaseUnconfirmed || (!capiResult.success && !capiSkipped && !alreadyDeliveredWithSameId)) {
          console.error(`[CAPI ERROR] Approved Purchase send failed/unconfirmed for ${id}: ${capiResult.message || 'events_received=0'}`);
          return reply.status(502).send({
            success: false,
            error: `Meta CAPI menolak atau tidak mengonfirmasi event: ${capiResult.message || 'events_received=0'}`,
            metaResponse: capiResult.metaResponse,
          });
        }

        const shouldStampSentAt = !capiSkipped && !alreadyDeliveredWithSameId && (
          strictDelivery
            ? capiResult.deliveryConfirmed === true
            : capiResult.success
        );

        const reservation = await prisma.reservation.update({
          where: { id },
          data: {
            // Fase 2 (2026-12-29, CG-1): approve-purchase adalah moderasi CAPI saja.
            // DILARANG menulis purchase_occurred_at / payment_verified_at (state kasir).
            purchase_value: resolvedVal ?? undefined,
            // Snapshot nilai yang BENAR-BENAR diterima Meta tidak boleh ditimpa
            // saat resend terdedup (Meta tidak menerima update nilai retroaktif).
            purchase_event_value: alreadyDeliveredWithSameId
              ? (existing as any).purchase_event_value ?? resolvedVal
              : resolvedVal ?? (existing as any).purchase_event_value ?? undefined,
            purchase_event_id: capiResult.sentEventId || effectiveEventId,
            purchase_review_status: 'approved',
            ...(shouldStampSentAt ? { purchase_event_sent_at: new Date() } : {}),
          },
        });

        try {
          await prisma.followUp.updateMany({
            where: {
              customer_id: existing.customer_id,
              tenant_id: existing.tenant_id || tenantId,
              status: { in: ['PENDING', 'QUEUED'] },
              type: 'NO_PURCHASE',
            },
            data: {
              status: 'CANCELLED',
              cancel_reason: 'Transaksi pembelian disetujui (Purchase Approved)',
            },
          });
        } catch (fuErr: any) {
          console.warn('[CAPI APPROVE] Failed to cancel pending follow-ups:', fuErr.message);
        }

        await auditService.logAdminAction({
          apiKey: (request as any).adminKeyUsed,
          adminIdentity: (request as any).adminIdentity,
          action: 'APPROVE_PURCHASE_EVENT',
          targetId: id,
          tenantId: tenantId,
          payload: {
            // Fase 2: purchase_occurred_at BUKAN field kasir yang ditulis approve-purchase.
            // Simpan waktu event CAPI secara eksplisit agar audit tetap bermakna.
            event_occurred_at: occurredAt.toISOString(),
            event_time_source: existing.purchase_occurred_at ? 'purchase_occurred_at' : 'created_at',
            value: resolvedVal,
            event_id: capiResult.sentEventId || effectiveEventId,
            events_received: capiResult.eventsReceived ?? capiResult.events_received ?? 0,
            delivery_confirmed: capiResult.deliveryConfirmed ?? false,
            fbtrace_id: capiResult.fbtrace_id || null,
            force: forceResend || undefined,
            forceReason: forceResend ? forceReason : undefined,
            allowAged: allowAged || undefined,
            capi_suppressed: capiResult.skipped === true,
            capi_policy: capiResult.policy || undefined,
            dedup_already_delivered: alreadyDeliveredWithSameId || undefined,
            value_changed_after_delivery: approvalValueVerdict.changed && approvalValueVerdict.afterDelivery || undefined,
          },
          ipAddress: request.ip,
        });

        const isSkipped = capiResult.skipped === true;
        return reply.status(200).send({
          success: true,
          data: reservation,
          warning,
          skipped: isSkipped,
          alreadyDelivered: alreadyDeliveredWithSameId || undefined,
          note: isSkipped
            ? 'Pembelian disetujui internal; event CAPI repeat purchase tidak dikirim ke Meta untuk menjaga akurasi CAC iklan.'
            : alreadyDeliveredWithSameId
            ? 'Event dengan event_id yang sama sudah pernah diterima Meta; pengiriman ulang terdeduplikasi (bukan kegagalan).'
            : undefined,
        });
      } catch (error) {
        console.error('[CAPI APPROVE ERROR]', (error as Error).message);
        if (process.env.NODE_ENV !== 'production') {
          const mock = memoryReservations.get(id);
          if (mock && mock.tenant_id === tenantId) {
            mock.purchase_review_status = 'approved';
            mock.purchase_event_sent_at = capiSkipped ? null : new Date();
            mock.updated_at = new Date();
            memoryReservations.set(id, mock);
            return reply.status(200).send({ success: true, data: mock, note: 'Fallback in-memory mode' });
          }
        }
        const msg = (error as Error).message || 'Reservation not found';
        const status = msg.includes('not found') || msg.includes('Not found') ? 404 : 500;
        return reply.status(status).send({ success: false, error: msg });
      }
    }
  );

  /**
   * POST /api/admin/reservation/:id/reject-purchase
   */
  fastify.post(
    '/api/admin/reservation/:id/reject-purchase',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const tenantId = tenantOf(request);
      const { id } = request.params;
      try {
        if (id.startsWith('lead_')) {
          const customerId = id.replace('lead_', '');
          const { isLeadOwnedByTenant } = await import('../../services/lead-moderation.service');
          if (!(await isLeadOwnedByTenant(customerId, tenantId))) {
            return reply.status(404).send({ error: 'Lead tidak ditemukan untuk tenant ini.' });
          }
          await auditService.logAdminAction({
            apiKey: (request as any).adminKeyUsed,
            adminIdentity: (request as any).adminIdentity,
            action: 'MQL_LEAD_EVENT_REJECTED',
            targetId: customerId,
            tenantId,
            payload: { reason: 'ADMIN_MANUAL_OUTLIER_REJECT' },
            ipAddress: request.ip,
          });
          return reply.status(200).send({ success: true, message: 'Lead event diabaikan' });
        }

        const existing = await prisma.reservation.findFirst({
          where: { id, tenant_id: tenantId },
          include: {
            customer: {
              include: { adClick: true },
            },
          },
        });
        if (!existing) {
          throw new Error('Reservation not found');
        }
        if (existing.purchase_review_status !== 'pending') {
          return reply.status(400).send({
            success: false,
            error: `Purchase event sudah diproses (status: ${existing.purchase_review_status}).`,
          });
        }

        const reservation = await prisma.reservation.update({
          where: { id },
          data: { purchase_review_status: 'ignored_outlier' },
        });

        await auditService.logAdminAction({
          apiKey: (request as any).adminKeyUsed,
          adminIdentity: (request as any).adminIdentity,
          action: 'REJECT_PURCHASE_OUTLIER',
          targetId: id,
          tenantId,
          payload: { reason: 'ADMIN_MANUAL_OUTLIER_REJECT' },
          ipAddress: request.ip,
        });

        return reply.status(200).send({ success: true, data: reservation });
      } catch (error) {
        console.error('[CAPI REJECT ERROR]', (error as Error).message);
        if (process.env.NODE_ENV !== 'production') {
          const mock = memoryReservations.get(id);
          if (mock && mock.tenant_id === tenantId) {
            mock.purchase_review_status = 'ignored_outlier';
            mock.updated_at = new Date();
            memoryReservations.set(id, mock);
            return reply.status(200).send({ success: true, data: mock, note: 'Fallback in-memory mode' });
          }
        }
        const msg = (error as Error).message || 'Reservation not found';
        const status = msg.includes('not found') || msg.includes('Not found') ? 404 : 500;
        return reply.status(status).send({ success: false, error: msg });
      }
    }
  );

  /**
   * POST /api/admin/reservation/:id/unreject-purchase
   */
  fastify.post(
    '/api/admin/reservation/:id/unreject-purchase',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const tenantId = tenantOf(request);
      const { id } = request.params;
      try {
        if (id.startsWith('lead_')) {
          const customerId = id.replace('lead_', '');
          const { isLeadOwnedByTenant } = await import('../../services/lead-moderation.service');
          if (!(await isLeadOwnedByTenant(customerId, tenantId))) {
            return reply.status(404).send({ error: 'Lead tidak ditemukan untuk tenant ini.' });
          }
          await auditService.logAdminAction({
            apiKey: (request as any).adminKeyUsed,
            adminIdentity: (request as any).adminIdentity,
            action: 'UNREJECT_MQL_LEAD_OUTLIER',
            targetId: customerId,
            tenantId,
            payload: { previous_status: 'ignored_outlier', new_status: 'pending' },
            ipAddress: request.ip,
          });
          return reply.status(200).send({
            success: true,
            message: 'Status moderasi lead berhasil dikembalikan ke pending',
          });
        }

        const existing = await prisma.reservation.findFirst({
          where: { id, tenant_id: tenantId },
        });
        if (!existing) {
          throw new Error('Reservation not found');
        }
        if (existing.purchase_review_status !== 'ignored_outlier') {
          return reply.status(400).send({
            success: false,
            error: `Reservasi bukan berstatus outlier (status saat ini: ${existing.purchase_review_status}).`,
          });
        }

        const reservation = await prisma.reservation.update({
          where: { id },
          data: { purchase_review_status: 'pending' },
        });

        await auditService.logAdminAction({
          apiKey: (request as any).adminKeyUsed,
          adminIdentity: (request as any).adminIdentity,
          action: 'UNREJECT_PURCHASE_OUTLIER',
          targetId: id,
          tenantId,
          payload: { previous_status: 'ignored_outlier', new_status: 'pending' },
          ipAddress: request.ip,
        });

        return reply.status(200).send({
          success: true,
          data: reservation,
          message: 'Status moderasi berhasil dikembalikan ke pending',
        });
      } catch (error) {
        console.error('[CAPI UNREJECT ERROR]', (error as Error).message);
        if (process.env.NODE_ENV !== 'production') {
          const mock = memoryReservations.get(id);
          if (mock && mock.tenant_id === tenantId) {
            mock.purchase_review_status = 'pending';
            mock.updated_at = new Date();
            memoryReservations.set(id, mock);
            return reply.status(200).send({
              success: true,
              data: mock,
              message: 'Status moderasi berhasil dikembalikan ke pending (fallback memory)',
            });
          }
        }
        const msg = (error as Error).message || 'Reservation not found';
        const status = msg.includes('not found') || msg.includes('Not found') ? 404 : 500;
        return reply.status(status).send({ success: false, error: msg });
      }
    }
  );

  /**
   * GET /api/admin/capi-queue
   */
  fastify.get('/api/admin/capi-queue', async (request: FastifyRequest, reply: FastifyReply) => {
    const tenantId = tenantOf(request);
    reply.header('Cache-Control', 'no-store, no-cache, must-revalidate');
    reply.header('Pragma', 'no-cache');
    try {
      const query = (request.query || {}) as { status?: string; limit?: string };
      const statusFilter = query.status?.trim();
      const limitParam = parseInt(query.limit || '200', 10);
      const limit = Math.min(500, Math.max(10, Number.isFinite(limitParam) ? limitParam : 200));

      const whereClause: any = {
        tenant_id: tenantId,
        status: { notIn: [...CAPI_QUEUE_EXCLUDED_RESERVATION_STATUSES] },
        // Sesi 2..N paket berseri tidak pernah menjadi event komersial CAPI.
        purchase_review_status: { not: PURCHASE_REVIEW_NOT_APPLICABLE },
        customer: { is_sandbox_test: false },
        OR: [
          { purchase_review_status: 'approved' },
          // Pending tetap masuk antrean meski booking_date belum ada (anomali legacy / data
          // tidak lengkap) agar admin tetap bisa meninjau, bukan hilang diam-diam.
          { purchase_review_status: 'pending' },
          { purchase_occurred_at: { not: null } },
          { status: 'completed' },
        ],
      };

      if (statusFilter && statusFilter !== 'all') {
        if (statusFilter === 'pending') {
          whereClause.purchase_review_status = { in: ['pending'] };
        } else {
          whereClause.purchase_review_status = statusFilter;
        }
      }

      const rows = await prisma.reservation.findMany({
        where: whereClause,
        orderBy: { created_at: 'desc' },
        take: limit,
        include: {
          customer: {
            include: { adClick: true, children: true },
          },
        },
      });

      const visibleRows = rows.filter(
        (r: (typeof rows)[number]) => !shouldExcludeFromCapiQueue(r.customer?.phone, r.customer?.name, (r.customer as any)?.is_sandbox_test)
      );

      const formats = await getTenantCapiFormats(tenantId);
      const { getTenantMetaPurchasePolicy } = await import('../../services/capi.service');
      const tenantMetaPolicy = await getTenantMetaPurchasePolicy(tenantId);
      const matchingGeo = await getTenantCapiMatchingGeo(tenantId);
      const now = Date.now();

      let tenantLandingDomain = '';
      let wabaConfigured = false;
      try {
        const tenant = await prisma.tenant.findUnique({
          where: { id: tenantId },
          select: { id: true, landing_domain: true, waba_business_account_id: true },
        });
        if ((tenant as any)?.landing_domain) {
          tenantLandingDomain = (tenant as any).landing_domain.trim();
        }
        wabaConfigured = Boolean((tenant as any)?.waba_business_account_id);
      } catch (_scErr4) { logBestEffortError('reservation_dispatch_payment_proof.tenant_findUnique', _scErr4); }

      const treatmentPriceCache = new Map<string, number | undefined>();
      const getCachedTreatmentValue = async (detail: string): Promise<number | undefined> => {
        if (treatmentPriceCache.has(detail)) return treatmentPriceCache.get(detail);
        const v = await resolveTreatmentValue(detail, tenantId);
        treatmentPriceCache.set(detail, v);
        return v;
      };

      // V5-C: paket berseri = satu transaksi komersial. Nilai yang dilaporkan ke Meta
      // untuk Sesi 1 adalah GROSS paket penuh, sementara reservations.purchase_value
      // tetap per sesi agar ltv_cache internal tidak terhitung N kali.
      const seriesValueById = await getSeriesPurchaseValues(
        tenantId,
        visibleRows
          .filter((r: any) => r.series_id && ((r as any).session_number ?? 1) === 1)
          .map((r: any) => String(r.series_id))
      );

      const customerIds = Array.from(new Set(visibleRows.map((r) => r.customer_id).filter(Boolean)));
      const orderNumberByReservation = new Map<string, number>();
      const totalConfirmedByCustomer = new Map<string, number>();
      if (customerIds.length > 0) {
        try {
          const confirmedRows = await prisma.reservation.findMany({
            where: {
              tenant_id: tenantId,
              customer_id: { in: customerIds },
              status: { in: ['confirmed', 'en_route', 'completed'] },
              // Hitung 1 order komersial per paket berseri (anchor Sesi 1).
              OR: [{ series_id: null }, { session_number: 1 }],
            },
            select: { id: true, customer_id: true, created_at: true },
            orderBy: [{ customer_id: 'asc' }, { created_at: 'asc' }],
          });
          for (const row of confirmedRows as any[]) {
            const next = (totalConfirmedByCustomer.get(row.customer_id) ?? 0) + 1;
            totalConfirmedByCustomer.set(row.customer_id, next);
            orderNumberByReservation.set(row.id, next);
          }
        } catch (_scErr4) { logBestEffortError('reservation_dispatch_payment_proof.reservation_findMany', _scErr4); }
      }

      const reservationData = await Promise.all(
        visibleRows.map(async (r) => {
          const occurredDate = r.purchase_occurred_at || r.created_at || new Date();
          const occurredAt = new Date(occurredDate).getTime();
          const ageMs = Math.max(0, now - occurredAt);
          const ageHours = Math.floor(ageMs / (60 * 60 * 1000));
          const daysOld = Math.floor(ageMs / (24 * 60 * 60 * 1000));
          const orderNumber = orderNumberByReservation.get(r.id) ?? 1;
          const isRepeatOrder = orderNumber > 1;

          let sanitizedTreatmentDetail = r.treatment_detail || '';
          if (
            sanitizedTreatmentDetail.includes('Mohon bisa diisi') ||
            sanitizedTreatmentDetail.includes('bisa diisi Bunda') ||
            sanitizedTreatmentDetail.toLowerCase().includes('jika hamil') ||
            sanitizedTreatmentDetail.toLowerCase().includes('jika ada')
          ) {
            const parts = sanitizedTreatmentDetail.split('|').map(p => p.trim());
            const filtered = parts.filter(p => {
              const low = p.toLowerCase();
              return (
                !low.includes('mohon bisa diisi') &&
                !low.includes('bisa diisi bunda') &&
                !low.includes('jika hamil') &&
                !low.includes('jika ada')
              );
            });
            sanitizedTreatmentDetail = filtered.length > 0 ? filtered.join(' | ') : 'Treatment Homecare';
          }

          let calculatedValue = r.purchase_value && r.purchase_value > 0 ? r.purchase_value : undefined;
          if (
            (r as any).series_id &&
            (((r as any).session_number ?? 1) === 1)
          ) {
            const seriesValue = seriesValueById.get(String((r as any).series_id));
            if (seriesValue && seriesValue > 0) calculatedValue = seriesValue;
          }
          if (!calculatedValue) {
            const raw = r.raw_text || '';
            if (raw && /payment|pembayaran|total\s*[:=]|treatment\s*[:=]/i.test(raw)) {
              try {
                const fin = parsePaymentSection(raw);
                if (fin.treatmentPrice > 0) calculatedValue = fin.treatmentPrice;
                else if (fin.totalPrice > 0) calculatedValue = Math.max(0, fin.totalPrice - fin.ongkir + fin.promo);
              } catch { /* safe-catch-ok: pure input parse/token/gazetteer fallback without external I/O */ }
            }
            if (!calculatedValue) {
              calculatedValue =
                extractValueByFormat(raw, formats.formatValue) ??
                extractRupiahAmount(raw, formats.formatValue) ??
                (await getCachedTreatmentValue(sanitizedTreatmentDetail || raw));
            }
          }

          const value = calculatedValue ?? 0;

          let distanceKm = r.customer?.distance_km ? `${r.customer.distance_km} km` : null;
          if (!distanceKm && r.raw_text) {
            const m = r.raw_text.match(/ongkir\s*([\d.,]+)\s*km/i);
            if (m && m[1]) distanceKm = `${m[1]} km`;
          }

          const rawLandingUrl = r.customer?.adClick?.landingUrl || null;
          const canonicalLandingUrl = resolveCanonicalLandingUrl(rawLandingUrl, tenantLandingDomain) || rawLandingUrl;
          const childName = (r.customer as any)?.children?.[0]?.name || null;

          const customerKota =
            r.customer?.kota || (r.customer as any)?.pending_kota || null;
          const customerKecamatan =
            r.customer?.kecamatan || (r.customer as any)?.pending_kecamatan || null;
          let customerZipcode =
            r.customer?.zipcode || (r.customer as any)?.pending_zipcode || null;
          if (!customerZipcode) {
            let previewKecamatan = customerKecamatan;
            let previewKota = customerKota;
            const previewKelurahan =
              r.customer?.kelurahan || (r.customer as any)?.pending_kelurahan || null;
            if ((!previewKecamatan || !previewKota) && r.raw_text) {
              try {
                const parsedPreview = parseReservationText(r.raw_text);
                if (parsedPreview.success && parsedPreview.reservation) {
                  previewKecamatan = previewKecamatan || parsedPreview.reservation.kec || null;
                  previewKota = previewKota || parsedPreview.reservation.kota || null;
                }
              } catch { /* safe-catch-ok: pure input parse/token/gazetteer fallback without external I/O */ }
            }
            try {
              customerZipcode = resolveZipcode({
                kelurahan: previewKelurahan || undefined,
                kecamatan: previewKecamatan || undefined,
                kota: previewKota || undefined,
                text: [r.customer?.name, r.raw_text].filter(Boolean).join(' '),
              }) || null;
            } catch {
              customerZipcode = null;
            }
          }

          return {
            id: r.id,
            status: r.status,
            eventType: 'Purchase',
            treatment_detail: sanitizedTreatmentDetail,
            raw_text: r.raw_text,
            child_name: childName,
            // Waktu event CAPI (bukan status lunas). Raw purchase_occurred_at tetap dikirim terpisah.
            event_occurred_at: r.purchase_occurred_at || r.created_at,
            event_time_source: r.purchase_occurred_at ? 'purchase_occurred_at' : 'created_at',
            purchase_occurred_at: r.purchase_occurred_at ?? null,
            purchase_event_sent_at: r.purchase_event_sent_at,
            purchase_review_status: r.purchase_review_status || 'pending',
            purchase_event_id: (r as any).purchase_event_id || null,
            effective_event_id:
              (r as any).purchase_event_id || buildDeterministicPurchaseEventId(tenantId, r.id),
            matching_geo: matchingGeo,
            value: value ?? 0,
            is_repeat_order: isRepeatOrder,
            order_number: orderNumber,
            customer_type: isRepeatOrder ? 'repeat' : 'new',
            capi_policy: tenantMetaPolicy,
            will_suppress_capi:
              isRepeatOrder &&
              tenantMetaPolicy === 'SUPPRESS_REPEAT' &&
              (r.purchase_review_status === 'pending' || !r.purchase_event_sent_at),
            distanceKm,
            customer: {
              id: r.customer?.id,
              name: r.customer?.name || 'Bunda',
              phone: r.customer?.phone || '',
              kota: customerKota,
              kecamatan: customerKecamatan,
              zipcode: customerZipcode,
            },
            attribution: {
              isPaid: !!r.customer?.adClick,
              ctwa_clid: r.customer?.adClick?.ctwa_clid || null,
              trackingCode: r.customer?.adClick?.trackingCode || null,
              landingUrl: canonicalLandingUrl,
              fbp: r.customer?.adClick?.fbp || null,
              fbc: r.customer?.adClick?.fbc || null,
              fbclid: r.customer?.adClick?.fbclid || null,
              ipAddress: r.customer?.adClick?.ipAddress || null,
              userAgent: r.customer?.adClick?.userAgent || null,
            },
            utm: {
              campaign: r.customer?.adClick?.utmCampaign || null,
              source: r.customer?.adClick?.utmSource || null,
              medium: r.customer?.adClick?.utmMedium || null,
            },
            ageHours,
            daysOld,
            expiresInDays: Math.max(0, 7 - daysOld),
            metaDropRisk: daysOld > 7,
          };
        })
      );

      let mqlLeadItems: any[] = [];
      try {
        const leadAuditLogs = await prisma.auditLog.findMany({
          where: {
            tenant_id: tenantId,
            action: { in: ['MQL_LEAD_EVENT_SENT', 'MQL_LEAD_EVENT_REJECTED', 'UNREJECT_MQL_LEAD_OUTLIER'] },
          },
          select: { target_id: true, action: true, created_at: true },
          orderBy: { created_at: 'desc' },
          take: 2000,
        });
        // Status = AKSI TERBARU per customer. UNREJECT sengaja tidak masuk
        // processedIds agar lead kembali muncul sebagai pending.
        const latestActionByCustomer = new Map<string, string>();
        for (const a of leadAuditLogs) {
          if (a.target_id && !latestActionByCustomer.has(a.target_id)) {
            latestActionByCustomer.set(a.target_id, a.action);
          }
        }
        const sentIds = new Set<string>();
        const rejectedIds = new Set<string>();
        for (const [custId, action] of latestActionByCustomer) {
          if (action === 'MQL_LEAD_EVENT_SENT') sentIds.add(custId);
          else if (action === 'MQL_LEAD_EVENT_REJECTED') rejectedIds.add(custId);
        }
        const processedCustomerIds: string[] = Array.from(new Set([...sentIds, ...rejectedIds]));
        const includePendingLeads = !statusFilter || statusFilter === 'all' || statusFilter === 'pending';

        const unsentMqlCustomers = includePendingLeads ? await prisma.customer.findMany({
          where: {
            tenant_id: tenantId,
            is_sandbox_test: false,
            phone: { not: { startsWith: '6289999' } },
            OR: [
              { is_mql: true },
              { mql_bubble_count: { gte: 5 } },
            ],
            id: { notIn: processedCustomerIds },
            reservations: {
              none: {
                tenant_id: tenantId,
                status: { in: ['confirmed', 'en_route', 'completed'] },
              },
            },
          },
          include: {
            adClick: true,
          },
          orderBy: { created_at: 'desc' },
          take: 20,
        }) : [];

        mqlLeadItems = unsentMqlCustomers.map((c: any) => {
          const occurredDate = c.mql_triggered_at || c.created_at || new Date();
          const occurredAt = new Date(occurredDate).getTime();
          const ageMs = Math.max(0, now - occurredAt);
          const ageHours = Math.floor(ageMs / (60 * 60 * 1000));
          const daysOld = Math.floor(ageMs / (24 * 60 * 60 * 1000));

          const rawLandingUrl = c.adClick?.landingUrl || null;
          const canonicalLandingUrl = resolveCanonicalLandingUrl(rawLandingUrl, tenantLandingDomain) || rawLandingUrl;

          return {
            id: `lead_${c.id}`,
            status: 'mql_lead',
            eventType: 'Lead',
            treatment_detail: 'Lead Prospek MQL (Percakapan Aktif)',
            raw_text: `Customer teridentifikasi MQL (${c.mql_bubble_count || 5}+ pesan)`,
            event_occurred_at: occurredDate,
            event_time_source: c.mql_triggered_at ? 'mql_triggered_at' : 'created_at',
            purchase_occurred_at: null,
            purchase_event_sent_at: null,
            purchase_review_status: 'pending',
            effective_event_id: buildServerEventId({
              eventName: 'Lead',
              tenantId,
              customerId: c.id,
              trackingCode: c.adClick?.trackingCode || null,
              ctwaClid: c.adClick?.ctwa_clid || null,
              leadAnchorSec: Math.floor(occurredAt / 1000),
            }),
            matching_geo: matchingGeo,
            value: 0,
            distanceKm: c.distance_km ? `${c.distance_km} km` : null,
            customer: {
              name: c.name || 'Bunda',
              phone: c.phone || '',
            },
            attribution: {
              isPaid: !!c.adClick,
              ctwa_clid: c.adClick?.ctwa_clid || null,
              trackingCode: c.adClick?.trackingCode || null,
              landingUrl: canonicalLandingUrl,
            },
            utm: {
              campaign: c.adClick?.utmCampaign || null,
              source: c.adClick?.utmSource || null,
              medium: c.adClick?.utmMedium || null,
            },
            ageHours,
            daysOld,
            expiresInDays: Math.max(0, 7 - daysOld),
            metaDropRisk: daysOld > 7,
          };
        });

        if (processedCustomerIds.length > 0) {
          try {
            const processedCustomers = await prisma.customer.findMany({
              where: {
                tenant_id: tenantId,
                id: { in: processedCustomerIds.slice(0, 50) },
                reservations: {
                  none: {
                    tenant_id: tenantId,
                    status: { in: ['confirmed', 'en_route', 'completed'] },
                  },
                },
              },
              include: { adClick: true },
            });
            for (const c of processedCustomers as any[]) {
              if (shouldExcludeFromCapiQueue((c as any).phone, (c as any).name, (c as any).is_sandbox_test)) continue;
              const isSent = sentIds.has(c.id);
              if (statusFilter === 'pending') continue;
              if (statusFilter === 'approved' && !isSent) continue;
              if (statusFilter === 'ignored_outlier' && isSent) continue;
              const occurredDate = c.mql_triggered_at || c.created_at || new Date();
              const occurredAt = new Date(occurredDate).getTime();
              const ageMs = Math.max(0, now - occurredAt);
              const rawLandingUrl = (c as any).adClick?.landingUrl || null;
              const canonicalLandingUrl = resolveCanonicalLandingUrl(rawLandingUrl, tenantLandingDomain) || rawLandingUrl;
              mqlLeadItems.push({
                id: `lead_${c.id}`,
                status: 'mql_lead',
                eventType: 'Lead',
                treatment_detail: 'Lead Prospek MQL (Percakapan Aktif)',
                raw_text: `Customer teridentifikasi MQL (${(c as any).mql_bubble_count || 5}+ pesan)`,
                event_occurred_at: occurredDate,
                event_time_source: (c as any).mql_triggered_at ? 'mql_triggered_at' : 'created_at',
                purchase_occurred_at: null,
                purchase_event_sent_at: isSent ? occurredDate : null,
                purchase_review_status: isSent ? 'approved' : 'ignored_outlier',
                effective_event_id: buildServerEventId({
                  eventName: 'Lead',
                  tenantId,
                  customerId: c.id,
                  trackingCode: (c as any).adClick?.trackingCode || null,
                  ctwaClid: (c as any).adClick?.ctwa_clid || null,
                  leadAnchorSec: Math.floor(occurredAt / 1000),
                }),
                matching_geo: matchingGeo,
                value: 0,
                distanceKm: (c as any).distance_km ? `${(c as any).distance_km} km` : null,
                customer: { name: (c as any).name || 'Bunda', phone: (c as any).phone || '' },
                attribution: {
                  isPaid: !!(c as any).adClick,
                  ctwa_clid: (c as any).adClick?.ctwa_clid || null,
                  trackingCode: (c as any).adClick?.trackingCode || null,
                  landingUrl: canonicalLandingUrl,
                },
                utm: {
                  campaign: (c as any).adClick?.utmCampaign || null,
                  source: (c as any).adClick?.utmSource || null,
                  medium: (c as any).adClick?.utmMedium || null,
                },
                ageHours: Math.floor(ageMs / (60 * 60 * 1000)),
                daysOld: Math.floor(ageMs / (24 * 60 * 60 * 1000)),
                expiresInDays: Math.max(0, 7 - Math.floor(ageMs / (24 * 60 * 60 * 1000))),
                metaDropRisk: Math.floor(ageMs / (24 * 60 * 60 * 1000)) > 7,
              });
            }
          } catch (_scErr5) { logBestEffortError('reservation_dispatch_payment_proof.customer_findMany', _scErr5); }
        }
      } catch (leadErr) {
        console.warn('[CAPI QUEUE] Could not fetch unsent MQL leads:', leadErr);
      }

      const data = [...reservationData, ...mqlLeadItems];
      const pending = data.filter((d) => d.purchase_review_status === 'pending').length;

      return reply.status(200).send({ success: true, data, total: data.length, pending, wabaConfigured });
    } catch (err: any) {
      const rows = filterMemoryByTenant(memoryReservations.values(), tenantId).filter((r: any) => {
        if ((CAPI_QUEUE_EXCLUDED_RESERVATION_STATUSES as readonly string[]).includes(String(r.status))) {
          return false;
        }
        const review = r.purchase_review_status || 'pending';
        if (review === PURCHASE_REVIEW_NOT_APPLICABLE) return false;
        const queueEligible =
          review === 'approved'
          // Pending tetap masuk antrean meski booking_date belum ada.
          || review === 'pending'
          || Boolean(r.purchase_occurred_at)
          || r.status === 'completed';
        if (!queueEligible) return false;
        return !shouldExcludeFromCapiQueue(
          r.customer?.phone ?? r.phone,
          r.customer?.name ?? r.name,
          r.customer?.is_sandbox_test ?? r.is_sandbox_test
        );
      });
      const memoryData = rows.map((r: any) => ({
        ...r,
        eventType: r.eventType || 'Purchase',
        effective_event_id:
          r.effective_event_id
          || r.purchase_event_id
          || buildDeterministicPurchaseEventId(tenantId, r.id),
      }));
      return reply.status(200).send({
        success: true,
        data: memoryData,
        total: memoryData.length,
        pending: memoryData.filter((r) => (r.purchase_review_status || 'pending') === 'pending').length,
        note: 'Fallback in-memory mode (DB offline)',
      });
    }
  });
}

function handleMemoryVerifyPayment(
  mock: any,
  params: {
    inputMethod?: string;
    inputAmount?: number;
    proofImageB64?: string;
    adminIdentity?: string;
    reply: FastifyReply;
  }
) {
  const { inputMethod, inputAmount, proofImageB64, reply } = params;
  const paymentMethod = inputMethod || mock.payment_method || 'TRANSFER';
  const proofUrl = proofImageB64 ? `/media/payment-proofs/mock-proof-${mock.id}.jpg` : (mock.proof_url ?? null);

  if (paymentMethod !== 'CASH' && !proofUrl) {
    return reply.status(400).send({
      success: false,
      error: 'Bukti transfer wajib ada untuk verifikasi pembayaran transfer.',
    });
  }

  // Fase 2: idempoten pada payment_verified_at (bukan purchase_occurred_at).
  if (mock.payment_verified_at) {
    return reply.status(200).send({
      success: true,
      data: {
        reservationId: mock.id,
        status: mock.status,
        completed: mock.status === 'completed',
        paymentMethod: mock.payment_method,
        proofUrl: mock.proof_url,
        purchaseValue: mock.purchase_value,
        purchaseOccurredAt: mock.purchase_occurred_at,
        paymentVerifiedAt: mock.payment_verified_at,
        alreadyPaid: true,
        message: 'Pembayaran reservasi ini sudah diverifikasi sebelumnya.',
      },
    });
  }

  // Paritas dengan jalur DB: status kunjungan TIDAK diubah di sini dan
  // purchase_value (GROSS) tidak ditimpa dengan nominal NET/tebakan.
  // purchase_occurred_at = tanggal kejadian (pertahankan yang lama bila ada).
  const now = new Date();
  mock.purchase_occurred_at = mock.purchase_occurred_at ?? now;
  mock.payment_verified_at = now;
  if (typeof inputAmount === 'number' && Number.isFinite(inputAmount)) {
    mock.receipt_amount = Math.round(inputAmount);
  }
  mock.payment_method = paymentMethod;
  mock.proof_url = proofUrl;
  // needs_staff_verification = makna slot/jadwal (bukan bukti bayar) - jangan disentuh.
  mock.updated_at = new Date();
  memoryReservations.set(mock.id, mock);

  return reply.status(200).send({
    success: true,
    data: {
      reservationId: mock.id,
      status: mock.status,
      completed: mock.status === 'completed',
      paymentMethod,
      proofUrl,
      purchaseValue: mock.purchase_value,
      purchaseOccurredAt: mock.purchase_occurred_at,
      paymentVerifiedAt: mock.payment_verified_at,
      alreadyPaid: false,
    },
    note: 'Fallback in-memory mode',
  });
}
