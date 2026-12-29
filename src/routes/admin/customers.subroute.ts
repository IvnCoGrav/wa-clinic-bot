import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { prisma } from '../../db/client';
import { customerService } from '../../services/customer.service';
import { auditService } from '../../services/audit.service';
import { conversationService } from '../../services/conversation.service';
import { ConversationState, LocationSource } from '@prisma/client';
import { AI_ELIGIBILITY_ESCALATION_REASON } from '../../services/ai-eligibility.service';
import { responseCacheService } from '../../services/response-cache.service';
import { tenantOf } from './route-helpers';
import { resolveLocationSource } from '../../domain/location-source';
import { resolveCustomerAddressView, selectActiveTreatmentReservation } from '../../domain/customer-address';
import { resolveReservationPaymentEvaluation } from '../../services/reservation-core.service';
import { normalizePhoneID } from '../../utils/phone-normalizer';
import { staffOwnershipService } from '../../services/staff-ownership.service';
import { customersExportRoutes } from './customers-export.subroute';
import { customersAddressRoutes } from './customers-address.subroute';
import { logRouteError } from '../shared/route-error-logger';
import { customersLocationRoutes } from './customers-location.subroute';
import { logBestEffortError } from '../../utils/safe-catch';
import { labelSyncService } from '../../services/label-sync.service';

export async function customerAdminRoutes(fastify: FastifyInstance) {
  // Register submodules (API-01: Modular route split)
  await customersExportRoutes(fastify);
  await customersAddressRoutes(fastify);
  await customersLocationRoutes(fastify);

  // Invalidate cache saat ada create/update/delete customer
  fastify.addHook('onResponse', async (request) => {
    const method = request.method;
    if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(method) && request.url.includes('/customers')) {
      // Phase 3: only invalidate list cache, preserve stats cache (60s)
      if (!request.url.includes('/stats')) {
        responseCacheService.invalidatePrefix('customers:list:');
      }
    }
  });

  /**
   * GET /api/admin/customers
   * Mengambil daftar customer database lengkap dengan Tracking Code, LTV, MQL Status, dan pagination
   */
  fastify.get(
    '/api/admin/customers',
    async (
      request: FastifyRequest<{
        Querystring: {
          search?: string;
          page?: string;
          pageSize?: string;
          mqlOnly?: string;
          segment?: 'all' | 'purchased' | 'mql' | 'prospect';
          sortBy?: string;
          sortOrder?: 'asc' | 'desc';
          includeArchived?: string;
        };
      }>,
      reply: FastifyReply
    ) => {
      try {
        const tenantId = tenantOf(request);
        const { search, page, pageSize, mqlOnly, segment, sortBy, sortOrder, includeArchived } = request.query || {};
        const result = await customerService.listCustomersWithLtvAndAdClick(tenantId, {
          search,
          page: parseInt(page || '1', 10) || 1,
          pageSize: parseInt(pageSize || '20', 10) || 20,
          mqlOnly: mqlOnly === 'true',
          segment,
          sortBy,
          sortOrder,
          includeArchived: includeArchived === 'true',
        });
        return reply
          .header('Cache-Control', 'private, max-age=5, stale-while-revalidate=30')
          .status(200)
          .send({ success: true, ...result });
      } catch (err: any) {
        logRouteError(request, err, 'admin.customers');
        return reply.status(500).send({ success: false, error: err.message });
      }
    }
  );

  /**
   * GET /api/admin/customers/:id
   * Mengambil detail lengkap customer termasuk reservasi, anak, label, dan ad click
   */
  fastify.get(
    '/api/admin/customers/:id',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const tenantId = tenantOf(request);
      const { id } = request.params;
      try {
        let customer: any = null;
        try {
          customer = await prisma.customer.findFirst({
            where: { id, tenant_id: tenantId },
            include: {
              children: true,
              reservations: { orderBy: { created_at: 'desc' }, include: { assigned_staff: { select: { id: true, name: true } } } },
              labels: { include: { label: true } },
              adClick: true,
              follow_ups: {
                orderBy: { scheduled_at: 'asc' },
                include: {
                  reservation: {
                    select: {
                      id: true,
                      booking_date: true,
                      treatment_category: true,
                      treatment_detail: true,
                    },
                  },
                },
              },
            },
          });
        } catch (dbErr) {
          logBestEffortError('customers.customer_findFirst', dbErr);
        }

        if (!customer) {
          customer = await customerService.getCustomerById(id, tenantId);
        }

        if (!customer) {
          for (const c of customerService.getMemoryCustomers().values()) {
            if (c?.id === id || c?.phone === id) {
              customer = c;
              break;
            }
          }
        }

        if (!customer) {
          return reply.status(404).send({ success: false, error: 'Customer tidak ditemukan' });
        }

        // Hydrate follow_ups bila belum ter-include (fallback memory / customerService)
        if (!Array.isArray((customer as any).follow_ups)) {
          try {
            const fus = await prisma.followUp.findMany({
              where: { customer_id: customer.id, tenant_id: tenantId },
              orderBy: { scheduled_at: 'asc' },
              include: {
                reservation: {
                  select: {
                    id: true,
                    booking_date: true,
                    treatment_category: true,
                    treatment_detail: true,
                  },
                },
              },
            });
            (customer as any).follow_ups = fus;
          } catch {
            (customer as any).follow_ups = [];
          }
        } else if ((customer as any).follow_ups == null) {
          (customer as any).follow_ups = [];
        }

        let customerLabels = customer.labels || [];
        if (customerLabels.length === 0) {
          try {
            const { memoryCustomerLabels, memoryLabels } = await import('./labels.subroute');
            const matched: any[] = [];
            for (const key of memoryCustomerLabels) {
              if (key.startsWith(`${customer.id}:`) || key.startsWith(`${customer.phone}:`)) {
                const lid = key.split(':')[1];
                const l = memoryLabels.get(lid);
                if (l) matched.push({ label: l });
              }
            }
            if (matched.length > 0) {
              customerLabels = matched;
            }
          } catch (_scErr4) {
            logBestEffortError('customers.best_effort', _scErr4);
          }
        }

        // Fondasi DTO kanonikal: pastikan r.customer tidak pernah undefined
        if (Array.isArray((customer as any).reservations)) {
          (customer as any).reservations = (customer as any).reservations.map((r: any) => ({
            ...r,
            customer: r.customer || {
              id: customer.id,
              name: customer.name,
              phone: customer.phone,
              kelurahan: customer.kelurahan,
              kecamatan: customer.kecamatan,
              kota: customer.kota,
              children: customer.children || [],
              ongkir: (customer as any).ongkir || 0,
            },
          }));
        }

        // Hydrate children dengan current_age dinamis
        let enrichedChildren = customer.children || [];
        try {
          const { childService } = await import('../../services/child.service');
          enrichedChildren = await childService.getChildrenWithCurrentAge(customer.id);
        } catch (e) {
          enrichedChildren = customer.children || [];
        }

        let ltv = 0;
        let purchaseCount = 0;
        try {
          const { resolveTreatmentValue } = await import('../../services/capi.service');
          for (const r of customer.reservations || []) {
            if (['cancelled', 'rejected'].includes(String(r.status || '').toLowerCase())) continue;
            let val: number | null | undefined = null;
            if (r.purchase_value != null && Number.isFinite(Number(r.purchase_value))) {
              val = Number(r.purchase_value);
            } else {
              val = (await resolveTreatmentValue(r.treatment_detail || r.raw_text, tenantId)) ?? null;
            }
            if (val) {
              ltv += val;
              purchaseCount++;
            } else if (r.purchase_value != null) {
              purchaseCount++;
            }
          }
        } catch (e) {
          ltv = 0;
          purchaseCount = 0;
        }

        const customerAddress = (customer as any).address || (customer as any).preferences?.address || (customer as any).preferences?.full_address || null;
        const savedAddresses = await customerService.getSavedAddresses(customer.id, tenantId).catch(() => []);
        const primaryAddress = savedAddresses.find((a: any) => a?.isPrimary) || savedAddresses[0] || null;
        const reservationsForAddress = Array.isArray((customer as any).reservations) ? (customer as any).reservations : [];
        const activeReservation = selectActiveTreatmentReservation(reservationsForAddress);
        const cardsById = new Map(savedAddresses.map((a: any) => [String(a?.id ?? ''), a]));
        const reservationCard = activeReservation?.customer_address_id
          ? cardsById.get(String(activeReservation.customer_address_id)) || null
          : null;
        const activeLocation = resolveCustomerAddressView({
          customer,
          activeReservation,
          reservationCard,
          primaryCard: primaryAddress,
        });
        const ownershipMap = await staffOwnershipService.getByCustomerIds(tenantId, [customer.id]);

        return reply.status(200).send({
          success: true,
          data: {
            ...customer,
            effective_location_source: resolveLocationSource(customer),
            address: customerAddress,
            saved_addresses: savedAddresses,
            primary_address: primaryAddress,
            active_reservation_id: activeReservation?.id ?? null,
            active_location: activeLocation,
            children: enrichedChildren,
            reservations: customer.reservations || [],
            labels: customerLabels,
            follow_ups: (customer as any).follow_ups || [],
            ltv: ((customer as any).ltv_cache ?? ltv) as any,
            purchaseCount: purchaseCount as any,
            staffOwnership: ownershipMap.get(customer.id) ?? null,
          },
        });
      } catch (err: any) {
        logRouteError(request, err, 'admin.customers');
        return reply.status(500).send({ success: false, error: err.message });
      }
    }
  );

  /**
   * GET /api/admin/customers/:id/messages
   * Riwayat percakapan kronologis (Chat History) untuk modal pada customer tertentu
   */
  fastify.get(
    '/api/admin/customers/:id/messages',
    async (
      request: FastifyRequest<{ Params: { id: string }; Querystring: { limit?: string } }>,
      reply: FastifyReply
    ) => {
      const { id } = request.params;
      const tenantId = tenantOf(request);
      const limit = Math.min(1000, Math.max(1, parseInt(request.query?.limit || '200', 10) || 200));
      try {
        const conversations = await prisma.conversation.findMany({
          where: { customer_id: id, tenant_id: tenantId },
          orderBy: { updated_at: 'desc' },
        });

        if (conversations.length === 0) {
          return reply.status(200).send({ success: true, count: 0, data: [] });
        }

        const conversationIds = conversations.map((c) => c.id);
        // Ambil N pesan TERBARU (desc) lalu kembalikan kronologis (asc) agar
        // customer berriwayat panjang tidak kehilangan pesan terbarunya di modal.
        const rawMessages = await prisma.message.findMany({
          where: { conversation_id: { in: conversationIds }, tenant_id: tenantId },
          orderBy: { created_at: 'desc' },
          take: limit,
        });
        const messages = rawMessages.reverse();

        return reply.status(200).send({ success: true, count: messages.length, data: messages });
      } catch (err: any) {
        logRouteError(request, err, 'admin.customers');
        return reply.status(500).send({ success: false, error: err.message });
      }
    }
  );

  /**
   * GET /api/admin/customers/:id/active-reservations
   *
   * Daftar jadwal AKTIF customer (status `confirmed` atau `hold`) yang belum
   * selesai: booking_date hari ini atau ke depan. Dipakai modal Create Reservation
   * & Live Chat untuk peringatan dini "customer sudah punya jadwal aktif" sehingga
   * admin tidak membuat duplikat / split-brain booking.
   *
   * Definisi kanonis (selaras reservation-core ACTIVE_STATUSES): confirmed|en_route|hold,
   * tanggal >= awal hari ini (WIB). Reservasi tanpa tanggal (null) diabaikan.
   */
  fastify.get(
    '/api/admin/customers/:id/active-reservations',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const tenantId = tenantOf(request);
      try {
        const WIB_OFFSET_MS = 7 * 3600000;
        const nowUtc = Date.now();
        const wibNow = new Date(nowUtc + WIB_OFFSET_MS);
        const startOfTodayWib = new Date(
          Date.UTC(wibNow.getUTCFullYear(), wibNow.getUTCMonth(), wibNow.getUTCDate(), 0, 0, 0, 0) - WIB_OFFSET_MS
        );

        const reservations = await prisma.reservation.findMany({
          where: {
            customer_id: id,
            tenant_id: tenantId,
            status: { in: ['confirmed', 'en_route', 'hold'] },
            booking_date: { gte: startOfTodayWib },
          },
          orderBy: { booking_date: 'asc' },
          select: {
            id: true,
            status: true,
            treatment_detail: true,
            treatment_category: true,
            booking_date: true,
            duration_minutes: true,
            assigned_staff_id: true,
            is_repeat_order: true,
            purchase_value: true,
            discount_amount: true,
            payment_method: true,
            proof_url: true,
            receipt_amount: true,
            delivery_fee: true,
            needs_staff_verification: true,
            raw_text: true,
            otw_sent_at: true,
            arrived_at: true,
            assigned_staff: { select: { id: true, name: true } },
          },
        });

        const data = reservations.map((r) => ({
          ...r,
          paymentEvaluation: resolveReservationPaymentEvaluation(r),
        }));

        return reply
          .header('Cache-Control', 'no-store, no-cache, must-revalidate')
          .status(200)
          .send({ success: true, count: data.length, data });
      } catch (err: any) {
        logRouteError(request, err, 'admin.customers');
        return reply.status(500).send({ success: false, error: err.message });
      }
    }
  );

  /**
   * POST /api/admin/customers/:id/send-event
   * Manual trigger event Meta Pixel / CAPI untuk customer tertentu
   */
  fastify.post(
    '/api/admin/customers/:id/send-event',
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: { eventName: string; value?: number; currency?: string; eventTime?: number };
      }>,
      reply: FastifyReply
    ) => {
      const { id } = request.params;
      const tenantId = tenantOf(request);
      const { eventName, value, currency = 'IDR', eventTime } = request.body || {};

      if (!eventName) {
        return reply.status(400).send({ success: false, error: 'eventName wajib diisi (mis. Lead, Purchase, ViewContent)' });
      }

      try {
        const customer = await prisma.customer.findFirst({
          where: { id, tenant_id: tenantId },
          include: { adClick: true },
        });

        if (!customer) {
          return reply.status(404).send({ success: false, error: 'Customer tidak ditemukan.' });
        }

        const { capiService } = await import('../../services/capi.service');
        const capiResult = await capiService.sendCapiEvent({
          eventName,
          customer,
          adClick: customer.adClick || undefined,
          value,
          currency,
          // Anti-Stempel-Janji: anchor waktu konversi EKSPLISIT — id event tidak lagi
          // mengikat ke Date.now() pengiriman (idempoten saat retry manual).
          ...(typeof eventTime === 'number' ? { eventTime } : {}),
          tenantId,
          customData: {
            manual_trigger: true,
            triggered_by_admin: (request as any).adminIdentity || 'Admin',
          },
        });

        await auditService.logAdminAction({
          apiKey: (request as any).adminKeyUsed,
          adminIdentity: (request as any).adminIdentity,
          action: 'MANUAL_SEND_META_EVENT',
          targetId: id,
          payload: {
            eventName,
            value,
            currency,
            status: capiResult.success ? 'SUCCESS' : 'FAILED',
            metaPixelId: capiResult.pixelId || null,
            conversionData: { value, currency },
            metaGraphApiResponse: {
              events_received: capiResult.eventsReceived ?? 0,
              fbtrace_id: capiResult.fbtrace_id || null,
            },
            event_id: capiResult.sentEventId || null,
          },
          ipAddress: request.ip,
          tenantId,
        });

        const isDeliveredOrSkipped = capiResult.success === true || capiResult.skipped === true;
        return reply.status(isDeliveredOrSkipped ? 200 : 502).send({
          success: capiResult.success === true,
          message: capiResult.skipped
            ? `Event '${eventName}' tidak dikirim ke Meta CAPI: ${capiResult.message || 'Dikecualikan oleh kebijakan CAC repeat customer'}.`
            : capiResult.success
            ? `Event '${eventName}' berhasil dikirim ke Meta CAPI untuk customer ${customer.phone}.`
            : `Meta CAPI gagal/tidak mengonfirmasi pengiriman '${eventName}': ${capiResult.message || 'delivery unconfirmed'}.`,
          skipped: capiResult.skipped === true,
          data: capiResult,
        });
      } catch (err: any) {
        logRouteError(request, err, 'admin.customers');
        return reply.status(500).send({ success: false, error: err.message });
      }
    }
  );

  /**
   * POST /api/admin/customer/:id/block
   * REST Endpoint untuk memblokir customer secara manual
   */
  fastify.post(
    '/api/admin/customer/:id/block',
    async (request: FastifyRequest<{ Params: { id: string }; Body: { reason: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const tenantId = tenantOf(request);
      const { reason } = request.body || {};
      if (!reason) {
        return reply.status(400).send({ error: 'reason is required' });
      }

      try {
        const customer = await customerService.blockCustomer(id, reason, tenantId);
        await auditService.logAdminAction({
          apiKey: (request as any).adminKeyUsed,
          adminIdentity: (request as any).adminIdentity,
          action: 'BLOCK_CUSTOMER',
          targetId: id,
          payload: { reason },
          ipAddress: request.ip,
          tenantId,
        });
        return reply.status(200).send({ success: true, data: customer });
      } catch (error: any) {
        return reply.status(404).send({ success: false, error: error.message });
      }
    }
  );

  /**
   * POST /api/admin/customer/:id/unblock
   * REST Endpoint untuk membuka blokir customer
   */
  fastify.post(
    '/api/admin/customer/:id/unblock',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const tenantId = tenantOf(request);

      try {
        const customer = await customerService.unblockCustomer(id, tenantId);
        await auditService.logAdminAction({
          apiKey: (request as any).adminKeyUsed,
          adminIdentity: (request as any).adminIdentity,
          action: 'UNBLOCK_CUSTOMER',
          targetId: id,
          ipAddress: request.ip,
          tenantId,
        });
        return reply.status(200).send({ success: true, data: customer });
      } catch (error: any) {
        return reply.status(404).send({ success: false, error: error.message });
      }
    }
  );

  /**
   * PATCH /api/admin/customers/:id/label
   * Set/toggle label 'admin' atau 'hold' untuk customer.
   * Sumber kebenaran = kolom DB (is_admin_labeled / is_hold_labeled) + tabel
   * CustomerLabel internal. Mandat Mutlak Anti-Label WAHA: zero mutasi label
   * WAHA (tanpa addLabel/removeLabel/batching ke WA) — DB adalah single source of truth.
   */
  fastify.patch(
    '/api/admin/customers/:id/label',
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: { label: 'admin' | 'hold'; enabled: boolean };
      }>,
      reply: FastifyReply
    ) => {
      const { id } = request.params;
      const { label, enabled } = request.body || {};
      const normalizedLabel = String(label || '').toLowerCase();
      if (normalizedLabel !== 'admin' && normalizedLabel !== 'hold') {
        return reply.status(400).send({ success: false, error: 'label harus "admin" atau "hold".' });
      }
      if (typeof enabled !== 'boolean') {
        return reply.status(400).send({ success: false, error: 'enabled wajib boolean.' });
      }

      const tenantId = tenantOf(request);
      try {
        const customer = await customerService.getCustomerById(id, tenantId);
        if (!customer) {
          return reply.status(404).send({ success: false, error: 'Customer tidak ditemukan.' });
        }

        // 1. Kolom DB adalah sumber kebenaran
        await customerService.setLabelFlags(
          customer.phone,
          {
            isAdminLabeled: normalizedLabel === 'admin' ? enabled : undefined,
            isHoldLabeled: normalizedLabel === 'hold' ? enabled : undefined,
          },
          tenantId
        );

        // 2. Label internal DB adalah sumber kebenaran. Sinkronisasi WAHA hanya lewat seam opt-in
        // (default OFF, flag tenant). Tidak ada panggilan WAHA langsung dari route ini.
        // Resolve nama label -> ID dilakukan di dalam seam; konsep toggle 'admin' dipetakan ke kandidat nama internal kanonis.
        const adminCandidates = ['Admin (CS)', 'Admin CS', 'Admin'];
        const syncNames = normalizedLabel === 'admin' ? adminCandidates : ['Hold'];
        const wahaSync = await labelSyncService.syncCustomerLabelsToWhatsApp({
          tenantId,
          customerId: customer.id,
          phone: customer.phone,
          addLabelNames: enabled ? syncNames : [],
          removeLabelNames: enabled ? [] : syncNames,
          origin: 'admin_customer_label_toggle',
        });

        await auditService.logAdminAction({
          apiKey: (request as any).adminKeyUsed,
          adminIdentity: (request as any).adminIdentity,
          action: enabled ? 'ADD_LABEL' : 'REMOVE_LABEL',
          targetId: id,
          payload: { label, enabled, wahaSync: wahaSync.status },
          ipAddress: request.ip,
          tenantId,
        });

        return reply.status(200).send({
          success: true,
          message: `Label "${label}" ${enabled ? 'dipasang' : 'dilepas'} untuk ${customer.name || customer.phone}.`,
          data: { id, phone: customer.phone, label, enabled, wahaSync: wahaSync.status },
        });
      } catch (err: any) {
        logRouteError(request, err, 'admin.customers');
        return reply.status(500).send({ success: false, error: err.message });
      }
    }
  );

  /**
   * GET /api/admin/customers/flagged
   * REST Endpoint untuk melihat percakapan yang di-flag untuk review
   */
  fastify.get('/api/admin/customers/flagged', async (request, reply) => {
    try {
      const tenantId = tenantOf(request);
      const flaggedConversations = await prisma.conversation.findMany({
        where: { review_flagged: true, tenant_id: tenantId },
        include: { customer: true },
      });
      return reply.status(200).send({ success: true, count: flaggedConversations.length, data: flaggedConversations });
    } catch (error) {
      // Ar-005: jangan 200 + daftar kosong saat DB gagal di produksi
      // (admin bisa menyimpulkan "tidak ada percakapan di-flag" padahal DB mati).
      if (process.env.NODE_ENV === 'production') {
        return reply.status(503).send({
          success: false,
          code: 'DATABASE_UNAVAILABLE',
          error: 'Daftar percakapan yang di-flag tidak dapat dimuat.',
        });
      }
      return reply
        .status(200)
        .send({ success: true, degraded: true, count: 0, data: [], note: 'Fallback in-memory mode' });
    }
  });

  /**
   * PATCH /api/admin/customers/:id/ai-override
   * Set override AI per customer (FORCE_ON / FORCE_OFF / null).
   */
  fastify.patch(
    '/api/admin/customers/:id/ai-override',
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: { aiOverride?: 'FORCE_ON' | 'FORCE_OFF' | null };
      }>,
      reply: FastifyReply
    ) => {
      const { id } = request.params;
      const tenantId = tenantOf(request);
      const { aiOverride } = request.body || {};
      if (aiOverride !== 'FORCE_ON' && aiOverride !== 'FORCE_OFF' && aiOverride !== null) {
        return reply.status(400).send({ error: 'aiOverride harus FORCE_ON, FORCE_OFF, atau null.' });
      }

      try {
        const updated = await customerService.setAiOverride(id, tenantId, aiOverride);

        if (aiOverride === 'FORCE_ON') {
          const silenced = await prisma.conversation.findFirst({
            where: {
              customer_id: id,
              tenant_id: tenantId,
              is_human_handling: true,
              escalation_reason: AI_ELIGIBILITY_ESCALATION_REASON,
            },
          });
          if (silenced) {
            const restoredState = silenced.previous_state || ConversationState.INITIAL;
            await conversationService.updateConversationState(
              silenced.id,
              {
                currentState: restoredState as any,
                isHumanHandling: false,
                humanHandlingSince: null,
                escalationReason: null,
              },
              tenantId
            );
            // Mandat Anti-Label WAHA: hold release via DB internal (is_human_handling), zero WAHA label
            console.log(
              `[AI OVERRIDE] FORCE_ON utk customer ${updated.phone} — conversation ${silenced.id} di-release dari LEGACY_AI_SCOPE_DISABLED.`
            );
          }
        }

        await auditService.logAdminAction({
          apiKey: (request as any).adminKeyUsed,
          adminIdentity: (request as any).adminIdentity,
          action: 'UPDATE_AI_OVERRIDE',
          targetId: id,
          payload: { aiOverride },
          ipAddress: request.ip,
          tenantId,
        });

        return reply.status(200).send({
          success: true,
          message: `Override AI customer diperbarui: ${aiOverride || 'ikut aturan tenant'}.`,
          data: { id, aiOverride: updated.ai_override ?? null },
        });
      } catch (err: any) {
        logRouteError(request, err, 'admin.customers');
        return reply.status(500).send({ error: err.message });
      }
    }
  );

  /**
   * PATCH /api/admin/customers/:id/notes
   * Simpan "Sticky Memory Note" (catatan karakter pasien) untuk koordinasi antar-shift.
   * Bebas-teks, bukan data medis terstruktur. Menyimpan jejak editor terakhir.
   */
  fastify.patch(
    '/api/admin/customers/:id/notes',
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: { notes?: string | null };
      }>,
      reply: FastifyReply
    ) => {
      const { id } = request.params;
      const { notes } = request.body || {};
      const tenantId = tenantOf(request);

      if (notes !== undefined && notes !== null && typeof notes !== 'string') {
        return reply.status(400).send({ success: false, error: 'notes harus berupa string atau null.' });
      }
      const cleanNotes = typeof notes === 'string' ? notes.trim() : '';
      if (cleanNotes.length > 2000) {
        return reply.status(400).send({ success: false, error: 'Catatan maksimal 2000 karakter.' });
      }

      const performedBy = (request as any).adminIdentity || (request as any).adminSession?.adminIdentity || 'Admin';

      try {
        const customer = await customerService.getCustomerById(id, tenantId);
        if (!customer) {
          return reply.status(404).send({ success: false, error: 'Customer tidak ditemukan.' });
        }

        const updated = await prisma.customer.update({
          where: { id: customer.id },
          data: {
            admin_notes: cleanNotes || null,
            notes_updated_at: new Date(),
            notes_updated_by: performedBy,
          },
          select: { id: true, admin_notes: true, notes_updated_at: true, notes_updated_by: true },
        });

        await auditService.logAdminAction({
          apiKey: (request as any).adminKeyUsed,
          adminIdentity: performedBy,
          action: 'UPDATE_CUSTOMER_NOTES',
          targetId: id,
          payload: { length: cleanNotes.length },
          ipAddress: request.ip,
          tenantId,
        });

        return reply.status(200).send({
          success: true,
          message: 'Catatan pasien berhasil disimpan.',
          data: {
            adminNotes: updated.admin_notes,
            notesUpdatedAt: updated.notes_updated_at,
            notesUpdatedBy: updated.notes_updated_by,
          },
        });
      } catch (err: any) {
        logRouteError(request, err, 'admin.customers');
        return reply.status(500).send({ success: false, error: err.message });
      }
    }
  );

  /**
   * PUT /api/admin/customers/:id & PATCH /api/admin/customers/:id
   * Update field dasar customer (nama, phone, alamat, koordinat, landmark, dan data anak).
   * Body: { name?, phone?, address?, kelurahan?, kecamatan?, kota?, zipcode?, landmark?, lat?, lng?, children?, removed_child_ids? }
   */
  const handleUpdateCustomer = async (
    request: FastifyRequest<{
      Params: { id: string };
      Body: {
        name?: string;
        phone?: string;
        address?: string;
        kelurahan?: string | null;
        kecamatan?: string | null;
        kota?: string | null;
        zipcode?: string | null;
        landmark?: string | null;
        lat?: number | null;
        lng?: number | null;
        children?: Array<{
          id?: string;
          name: string;
          ageText?: string;
          raw_age_text?: string;
          birthDate?: string | null;
        }>;
        removed_child_ids?: string[];
      };
    }>,
    reply: FastifyReply
  ) => {
    const { id } = request.params;
    const { name, phone, address, kelurahan, kecamatan, kota, zipcode, landmark, lat, lng, children, removed_child_ids } =
      request.body || {};

    // [ISU-1/D2] Penghapusan anak HANYA lewat daftar eksplisit ini, bukan omission dari `children`.
    // Bukan array / berisi non-string -> dianggap tidak ada permintaan hapus (fail-safe: tidak menghapus).
    const removedChildIds: string[] | undefined = Array.isArray(removed_child_ids)
      ? Array.from(new Set(removed_child_ids.map((v) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean))).slice(0, 100)
      : undefined;

    // Validasi minimal ada satu field yang diupdate
    if (
      name === undefined &&
      phone === undefined &&
      address === undefined &&
      kelurahan === undefined &&
      kecamatan === undefined &&
      kota === undefined &&
      zipcode === undefined &&
      landmark === undefined &&
      lat === undefined &&
      lng === undefined &&
      children === undefined &&
      (!removedChildIds || removedChildIds.length === 0)
    ) {
      return reply.status(400).send({ success: false, error: 'Minimal satu field harus diisi untuk update.' });
    }

    const tenantId = tenantOf(request);
    try {
      const customer = await customerService.getCustomerById(id, tenantId);

      if (!customer) {
        return reply.status(404).send({ success: false, error: 'Customer tidak ditemukan.' });
      }

      const updatedCustomer = await customerService.updateCustomer(
        id,
        { name, phone, address, kelurahan, kecamatan, kota, zipcode, landmark, lat, lng, children, removed_child_ids: removedChildIds },
        tenantId
      );

      await auditService.logAdminAction({
        apiKey: (request as any).adminKeyUsed,
        adminIdentity: (request as any).adminIdentity,
        action: 'UPDATE_CUSTOMER_PROFILE',
        targetId: id,
        payload: { name, phone, address, kelurahan, kecamatan, kota, zipcode, landmark, lat, lng, childrenCount: children?.length, removedChildIdsCount: removedChildIds?.length ?? 0 },
        ipAddress: request.ip,
        tenantId,
      });

      return reply.status(200).send({
        success: true,
        message: 'Profil customer berhasil diperbarui.',
        data: updatedCustomer,
      });
    } catch (err: any) {
      console.error('[ADMIN CUSTOMER] Error updating customer profile:', err.message);
      return reply.status(500).send({ success: false, error: err.message });
    }
  };

  fastify.put('/api/admin/customers/:id', handleUpdateCustomer);
  fastify.patch('/api/admin/customers/:id', handleUpdateCustomer);

  /**
   * [AG] GET /api/admin/customers/:id/loyalty
   * Mengambil ringkasan loyalty program (siklus, sisa voucher, kelayakan ultah, riwayat).
   */
  fastify.get('/api/admin/customers/:id/loyalty', async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = request.params as { id: string };
    const tenantId = tenantOf(request);
    // [AG] Fase 2: bulan acuan ulang tahun = bulan booking_date dari form.
    const bookingDateParam = (request.query as any)?.bookingDate;
    let referenceDate: Date | undefined = undefined;
    if (bookingDateParam !== undefined) {
      if (typeof bookingDateParam !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(bookingDateParam)) {
        return reply.status(400).send({ success: false, error: 'bookingDate harus format YYYY-MM-DD.' });
      }
      const parsedRef = new Date(`${bookingDateParam}T12:00:00+07:00`);
      if (Number.isNaN(parsedRef.getTime())) {
        return reply.status(400).send({ success: false, error: 'bookingDate tidak valid.' });
      }
      referenceDate = parsedRef;
    }
    try {
      const { loyaltyService } = await import('../../services/loyalty.service');
      const summary = await loyaltyService.getCustomerLoyaltySummary(tenantId, id, { referenceDate });
      if (!summary) {
        return reply.status(404).send({ success: false, error: 'Customer tidak ditemukan.' });
      }
      return reply.status(200).send({ success: true, data: summary });
    } catch (err: any) {
      logRouteError(request, err, 'admin.customers');
      return reply.status(500).send({ success: false, error: err?.message || 'Gagal memuat loyalty.' });
    }
  });

  /**
   * [AG] PATCH /api/admin/customers/:id/loyalty-baseline
   * Penyesuaian poin awal & voucher yang sudah terpakai dari kartu fisik offline.
   */
  fastify.patch('/api/admin/customers/:id/loyalty-baseline', async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = request.params as { id: string };
    const tenantId = tenantOf(request);
    const body = (request.body as any) || {};
    const offset = Number(body.offset);
    if (!Number.isFinite(offset) || !Number.isInteger(offset) || offset < -1000 || offset > 1000) {
      return reply.status(400).send({
        success: false,
        error: 'offset harus bilangan bulat antara -1000 dan 1000.',
      });
    }
    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : body.notes === null ? null : undefined;
    const usedOfflineSlots = Array.isArray(body.usedOfflineSlots) ? body.usedOfflineSlots : undefined;

    try {
      const { loyaltyService } = await import('../../services/loyalty.service');
      const summary = await loyaltyService.adjustCustomerLoyaltyBaseline(tenantId, id, {
        offset,
        notes,
        usedOfflineSlots,
      });
      if (!summary) {
        return reply.status(404).send({ success: false, error: 'Customer tidak ditemukan.' });
      }

      await auditService.logAdminAction({
        apiKey: (request as any).adminKeyUsed,
        adminIdentity: (request as any).adminIdentity,
        action: 'ADJUST_LOYALTY_BASELINE',
        targetId: id,
        payload: { offset, notes, usedOfflineSlotsCount: usedOfflineSlots?.length ?? 0 },
        ipAddress: request.ip,
        tenantId,
      });

      return reply.status(200).send({ success: true, data: summary });
    } catch (err: any) {
      // [AG] Fase 2: LoyaltyInputError (validasi slot terhadap config) -> 400, bukan 500.
      if (err?.statusCode === 400 || err?.code === 'LOYALTY_INPUT_INVALID') {
        return reply.status(400).send({ success: false, error: err?.message || 'Input baseline loyalty tidak valid.' });
      }
      logRouteError(request, err, 'admin.customers');
      return reply.status(500).send({ success: false, error: err?.message || 'Gagal menyimpan baseline loyalty.' });
    }
  });
}
