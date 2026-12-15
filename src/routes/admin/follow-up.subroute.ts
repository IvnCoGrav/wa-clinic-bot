import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { DEFAULT_TENANT_ID } from '../../config/tenant';
import { followUpService, CANCEL_REASON } from '../../services/follow-up.service';
import { auditService } from '../../services/audit.service';
import { parsePositiveInt } from '../../utils/env-numeric';
import { findForbiddenPlaceholders } from '../../utils/followup-placeholder';
import { resolveSessionTenantId } from './route-helpers';
import { parseFollowUpHolidayInput, resolveFollowUpHolidayState, parseFollowUpPauseConfig, resolveFollowUpPauseState } from '../../config/followup-scheduling';
import { getWibDateKey } from '../../config/followup-templates';
import { followUpHolidayService } from '../../services/followup-holiday.service';
import { logRouteError } from '../shared/route-error-logger';
import { prisma } from '../../db/client';
import { getFollowUpPauseConfig, deepMergeSettings, updateTenantSettingsSafely } from '../../services/tenant-settings.store';
import { WhatsappProviderHealthService } from '../../services/whatsapp-provider-health.service';
import { whatsappProviderService } from '../../services/whatsapp-provider.service';

export async function followUpAdminRoutes(fastify: FastifyInstance) {
  /**
   * GET /api/admin/follow-ups
   * Mengambil daftar antrian follow-up dengan pagination, filter status, filter type, pencarian customer, dan sorting.
   */
  fastify.get(
    '/api/admin/follow-ups',
    async (
      request: FastifyRequest<{
        Querystring: {
          status?: string;
          type?: string;
          search?: string;
          dateFilter?: string;
          page?: string;
          pageSize?: string;
          sortBy?: string;
          sortOrder?: 'asc' | 'desc';
        };
      }>,
      reply: FastifyReply
    ) => {
      try {
        const { status, type, search, dateFilter, page, pageSize, sortBy, sortOrder } = request.query || {};
        const result = await followUpService.listFollowUps(resolveSessionTenantId(request), {
          status,
          type,
          search,
          dateFilter,
          page: page ? parseInt(page, 10) : 1,
          pageSize: pageSize ? parseInt(pageSize, 10) : 20,
          sortBy,
          sortOrder,
        });

        return reply.status(200).send({
          success: true,
          data: result.data,
          pagination: result.pagination,
        });
      } catch (err: any) {
        request.log.error(err);
        return reply.status(500).send({ error: 'Gagal memuat daftar follow-up', details: err.message });
      }
    }
  );

  /**
   * POST /api/admin/follow-ups/:id/queue
   * Menjadwalkan follow-up tunggal ke antrian (status QUEUED) agar dikirim saat jadwal tiba.
   */
  fastify.post(
    '/api/admin/follow-ups/:id/queue',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      try {
        const success = await followUpService.queueFollowUp(id, resolveSessionTenantId(request));
        if (!success) {
          return reply.status(404).send({ error: 'Item follow-up tidak ditemukan atau status bukan PENDING' });
        }

        await auditService.logAdminAction({
          tenantId: resolveSessionTenantId(request),
          apiKey: (request as any).adminKeyUsed || 'SYSTEM',
          adminIdentity: (request as any).adminIdentity || 'Admin',
          action: 'QUEUE_FOLLOWUP',
          targetId: id,
          payload: { status: 'QUEUED' },
          ipAddress: request.ip,
        });

        return reply.status(200).send({
          success: true,
          message: 'Follow-up berhasil dijadwalkan dan masuk ke antrian.',
        });
      } catch (err: any) {
        logRouteError(request, err, 'admin.follow-up.schedule');
        return reply.status(500).send({ error: err.message || 'Gagal menjadwalkan follow-up.' });
      }
    }
  );

  /**
   * POST /api/admin/follow-ups/bulk-queue
   * Menjadwalkan seluruh follow-up PENDING ke antrian (status QUEUED).
   */
  fastify.post(
    '/api/admin/follow-ups/bulk-queue',
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const queuedCount = await followUpService.bulkQueueFollowUps(resolveSessionTenantId(request));

        await auditService.logAdminAction({
          tenantId: resolveSessionTenantId(request),
          apiKey: (request as any).adminKeyUsed || 'SYSTEM',
          adminIdentity: (request as any).adminIdentity || 'Admin',
          action: 'BULK_QUEUE_FOLLOWUP',
          targetId: 'ALL',
          payload: { count: queuedCount, status: 'QUEUED' },
          ipAddress: request.ip,
        });

        return reply.status(200).send({
          success: true,
          message: `Berhasil menjadwalkan ${queuedCount} antrian follow-up ke status QUEUED.`,
          count: queuedCount,
        });
      } catch (err: any) {
        logRouteError(request, err, 'admin.follow-up.schedule-all');
        return reply.status(500).send({ error: err.message || 'Gagal menjadwalkan seluruh antrian.' });
      }
    }
  );

  /**
   * POST /api/admin/follow-ups/:id/send-now
   * Manual Send (Approve & Kirim Sekarang) oleh Admin.
   */
  fastify.post(
    '/api/admin/follow-ups/:id/send-now',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      try {
        const success = await followUpService.sendNow(id, resolveSessionTenantId(request));

        await auditService.logAdminAction({
          tenantId: resolveSessionTenantId(request),
          apiKey: (request as any).adminKeyUsed || 'SYSTEM',
          adminIdentity: (request as any).adminIdentity || 'Admin',
          action: 'MANUAL_SEND_FOLLOWUP',
          targetId: id,
          payload: { success },
          ipAddress: request.ip,
        });

        if (success) {
          return reply.status(200).send({ success: true, message: 'Follow-up berhasil dikirim ke customer.' });
        } else {
          return reply.status(500).send({ error: 'Gagal mengirim pesan follow-up. Periksa koneksi WhatsApp.' });
        }
      } catch (err: any) {
        return reply.status(400).send({ error: err.message || 'Gagal memproses pengiriman follow-up.' });
      }
    }
  );

  /**
   * POST /api/admin/follow-ups/:id/retry
   * H5: Coba ulang item FAILED → kembalikan ke QUEUED agar worker mengirim ulang.
   */
  fastify.post(
    '/api/admin/follow-ups/:id/retry',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      try {
        const ok = await followUpService.retryFollowUp(id, resolveSessionTenantId(request));
        if (!ok) {
          return reply.status(404).send({ error: 'Tidak ada item FAILED dengan id tersebut.' });
        }
        await auditService.logAdminAction({
          tenantId: resolveSessionTenantId(request),
          apiKey: (request as any).adminKeyUsed || 'SYSTEM',
          adminIdentity: (request as any).adminIdentity || 'Admin',
          action: 'RETRY_FOLLOWUP',
          targetId: id,
          payload: { status: 'QUEUED' },
          ipAddress: request.ip,
        });
        return reply.status(200).send({ success: true, message: 'Follow-up dijadwalkan ulang untuk dikirim.' });
      } catch (err: any) {
        logRouteError(request, err, 'admin.follow-up.retry');
        return reply.status(500).send({ error: err.message || 'Gagal mencoba ulang follow-up.' });
      }
    }
  );

  /**
   * PATCH /api/admin/follow-ups/:id/cancel
   * Membatalkan item follow-up tertentu. `reason` opsional disimpan sebagai cancel_reason.
   */
  fastify.patch(
    '/api/admin/follow-ups/:id/cancel',
    async (
      request: FastifyRequest<{ Params: { id: string }; Body?: { reason?: string } }>,
      reply: FastifyReply
    ) => {
      const { id } = request.params;
      const reason = (request.body?.reason || '').trim();
      try {
        const success = reason
          ? await followUpService.cancelFollowUp(id, resolveSessionTenantId(request), { reason })
          : await followUpService.cancelFollowUp(id, resolveSessionTenantId(request));
        if (!success) {
          return reply.status(404).send({ error: 'Item follow-up tidak ditemukan' });
        }

        await auditService.logAdminAction({
          tenantId: resolveSessionTenantId(request),
          apiKey: (request as any).adminKeyUsed || 'SYSTEM',
          adminIdentity: (request as any).adminIdentity || 'Admin',
          action: 'CANCEL_FOLLOWUP',
          targetId: id,
          payload: { status: 'CANCELLED', reason: reason || undefined },
          ipAddress: request.ip,
        });

        return reply.status(200).send({ success: true, message: 'Follow-up berhasil dibatalkan.' });
      } catch (err: any) {
        logRouteError(request, err, 'admin.follow-up');
        return reply.status(500).send({ error: err.message });
      }
    }
  );

  /**
   * POST /api/admin/follow-ups/bulk-cancel
   * Membatalkan seluruh antrian follow-up (default: status PENDING).
   * `reason` opsional disimpan sebagai cancel_reason.
   */
  fastify.post(
    '/api/admin/follow-ups/bulk-cancel',
    async (
      request: FastifyRequest<{ Body?: { status?: string; reason?: string } }>,
      reply: FastifyReply
    ) => {
      try {
        const targetStatus = request.body?.status || 'PENDING';
        const reason = (request.body?.reason || '').trim();
        const cancelledCount = reason
          ? await followUpService.bulkCancelFollowUps(resolveSessionTenantId(request), targetStatus, { reason })
          : await followUpService.bulkCancelFollowUps(resolveSessionTenantId(request), targetStatus);

        await auditService.logAdminAction({
          tenantId: resolveSessionTenantId(request),
          apiKey: (request as any).adminKeyUsed || 'SYSTEM',
          adminIdentity: (request as any).adminIdentity || 'Admin',
          action: 'BULK_CANCEL_FOLLOWUP',
          targetId: 'ALL',
          payload: { count: cancelledCount, targetStatus, reason: reason || undefined },
          ipAddress: request.ip,
        });

        return reply.status(200).send({
          success: true,
          message: `Berhasil membatalkan ${cancelledCount} antrian follow-up (${targetStatus}).`,
          count: cancelledCount,
        });
      } catch (err: any) {
        logRouteError(request, err, 'admin.follow-up');
        return reply.status(500).send({ error: err.message });
      }
    }
  );

  /**
   * PATCH /api/admin/follow-ups/:id
   * Mengubah detail follow-up (jadwal kirim, varian stage, atau teks pesan kustom).
   */
  fastify.patch(
    '/api/admin/follow-ups/:id',
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: {
          scheduledAt?: string;
          stage?: number;
          customText?: string | null;
        };
      }>,
      reply: FastifyReply
    ) => {
      const { id } = request.params;
      const { scheduledAt, stage, customText } = request.body || {};

      try {
        const updated = await followUpService.updateFollowUp(
          id,
          {
            scheduledAt: scheduledAt ? new Date(scheduledAt) : undefined,
            stage: stage ? Number(stage) : undefined,
            customText: customText !== undefined ? customText : undefined,
          },
          resolveSessionTenantId(request)
        );

        await auditService.logAdminAction({
          tenantId: resolveSessionTenantId(request),
          apiKey: (request as any).adminKeyUsed || 'SYSTEM',
          adminIdentity: (request as any).adminIdentity || 'Admin',
          action: 'UPDATE_FOLLOWUP',
          targetId: id,
          payload: { scheduledAt, stage, customText },
          ipAddress: request.ip,
        });

        return reply.status(200).send({ success: true, data: updated });
      } catch (err: any) {
        logRouteError(request, err, 'admin.follow-up');
        return reply.status(500).send({ error: err.message });
      }
    }
  );

  /**
   * PATCH /api/admin/follow-ups/:id/reschedule
   * Mengubah jadwal kirim follow-up item.
   */
  fastify.patch(
    '/api/admin/follow-ups/:id/reschedule',
    async (
      request: FastifyRequest<{ Params: { id: string }; Body: { scheduledAt: string } }>,
      reply: FastifyReply
    ) => {
      const { id } = request.params;
      const { scheduledAt } = request.body || {};
      if (!scheduledAt) return reply.status(400).send({ error: 'scheduledAt is required' });

      try {
        const updated = await followUpService.rescheduleFollowUp(id, new Date(scheduledAt), resolveSessionTenantId(request));

        await auditService.logAdminAction({
          tenantId: resolveSessionTenantId(request),
          apiKey: (request as any).adminKeyUsed || 'SYSTEM',
          adminIdentity: (request as any).adminIdentity || 'Admin',
          action: 'RESCHEDULE_FOLLOWUP',
          targetId: id,
          payload: { scheduledAt },
          ipAddress: request.ip,
        });

        return reply.status(200).send({ success: true, data: updated });
      } catch (err: any) {
        logRouteError(request, err, 'admin.follow-up');
        return reply.status(500).send({ error: err.message });
      }
    }
  );

  /**
   * POST /api/admin/follow-ups/reschedule-overdue
   * Memajukan seluruh follow-up PENDING yang sudah lewat ke tanggal sekarang / besok
   * dengan kuota terjadwal maksimal X pesan per hari (default: 40 / FOLLOWUP_MAX_PER_DAY).
   */
  fastify.post(
    '/api/admin/follow-ups/reschedule-overdue',
    async (
      request: FastifyRequest<{
        Body?: {
          maxPerDay?: number;
          startDate?: string;
        };
      }>,
      reply: FastifyReply
    ) => {
      try {
        const tenantId = resolveSessionTenantId(request);

        const holidayStatus = await followUpHolidayService.getStatus(tenantId);
        if (holidayStatus.state.status === 'active') {
          return reply.status(409).send({
            success: false,
            error: 'Mode Libur sedang aktif. Tidak dapat memajukan antrean overdue selama klinik libur. Nonaktifkan mode libur terlebih dahulu.',
          });
        }

        const { maxPerDay, startDate } = request.body || {};
        let parsedStartDate: Date | undefined;
        if (startDate !== undefined && startDate !== null && String(startDate).trim() !== '') {
          parsedStartDate = new Date(String(startDate));
          if (isNaN(parsedStartDate.getTime())) {
            return reply.status(400).send({
              success: false,
              error: 'startDate tidak valid. Gunakan format tanggal ISO (YYYY-MM-DD).',
            });
          }
        }
        if (maxPerDay !== undefined && maxPerDay !== null) {
          const parsedMax = Number(maxPerDay);
          if (!Number.isInteger(parsedMax) || parsedMax < 1 || parsedMax > 200) {
            return reply.status(400).send({
              success: false,
              error: 'maxPerDay harus bilangan bulat antara 1 sampai 200.',
            });
          }
        }
        const effectiveMaxPerDay = maxPerDay
          ? Number(maxPerDay)
          : parsePositiveInt(process.env.FOLLOWUP_MAX_PER_DAY, 40);
        const result = await followUpService.rescheduleOverdueFollowUps(tenantId, {
          maxPerDay: effectiveMaxPerDay,
          startDate: parsedStartDate,
        });

        await auditService.logAdminAction({
          tenantId,
          apiKey: (request as any).adminKeyUsed || 'SYSTEM',
          adminIdentity: (request as any).adminIdentity || 'Admin',
          action: 'RESCHEDULE_OVERDUE_FOLLOWUPS',
          payload: { maxPerDay, startDate, rescheduledCount: result.rescheduledCount },
          ipAddress: request.ip,
        });

        return reply.status(200).send({
          success: true,
          message: `Berhasil memajukan & menjadwalkan ${result.rescheduledCount} follow-up ke ${result.daysCount} hari ke depan (maks ${effectiveMaxPerDay} pesan/hari).`,
          data: result,
        });
      } catch (err: any) {
        request.log.error(err);
        return reply.status(500).send({ error: 'Gagal menjadwalkan ulang follow-up overdue', details: err.message });
      }
    }
  );

  /**
   * GET /api/admin/follow-ups/holiday-mode
   * Mengambil konfigurasi mode libur tenant, status aktif saat ini, dan jumlah antrean backlog yang tertahan.
   */
  fastify.get(
    '/api/admin/follow-ups/holiday-mode',
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const tenantId = resolveSessionTenantId(request);
        const status = await followUpHolidayService.getStatus(tenantId);
        return reply.status(200).send({
          success: true,
          data: status,
        });
      } catch (err: any) {
        request.log.error(err);
        return reply.status(500).send({ error: 'Gagal mengambil status mode libur follow-up', details: err.message });
      }
    }
  );

  /**
   * POST /api/admin/follow-ups/holiday-mode
   * Memperbarui konfigurasi mode libur tenant (toggle manual / rentang kalender).
   * Bila mode libur dimatikan dan autoRescheduleOnExit aktif, otomatis mencicil antrean overdue.
   */
  fastify.post(
    '/api/admin/follow-ups/holiday-mode',
    async (
      request: FastifyRequest<{
        Body?: unknown;
      }>,
      reply: FastifyReply
    ) => {
      try {
        const tenantId = resolveSessionTenantId(request);
        const parsed = parseFollowUpHolidayInput(request.body);
        if (!parsed.ok) {
          return reply.status(400).send({
            success: false,
            errors: parsed.errors,
          });
        }

        const prevConfig = await followUpHolidayService.getConfig(tenantId);
        const updatedConfig = await followUpHolidayService.updateConfig(tenantId, parsed.value);

        let updatedQuota: number | null = null;
        const rawMaxPerDay = (request.body as any)?.maxPerDay;
        if (rawMaxPerDay !== undefined && rawMaxPerDay !== null) {
          const quota = Number(rawMaxPerDay);
          if (!Number.isInteger(quota) || quota < 1 || quota > 200) {
            return reply.status(400).send({
              success: false,
              errors: ['maxPerDay harus bilangan bulat antara 1 sampai 200.'],
            });
          }
          updatedQuota = await followUpHolidayService.updateQuota(tenantId, quota);
        }

        let rescheduleSummary = null;
        if (prevConfig.enabled && parsed.value.enabled === false && updatedConfig.autoRescheduleOnExit) {
          const now = new Date();
          // Kunci keluar HARUS sama dengan endDate yang dipakai resolver,
          // agar transisi tidak dijalankan dua kali pada tick berikutnya.
          const exitEndDate = prevConfig.endDate || getWibDateKey(now) || 'manual';
          rescheduleSummary = await followUpHolidayService.runExitReschedule(
            tenantId,
            { status: 'exit_pending', exitEndDate },
            now,
            followUpService.rescheduleOverdueFollowUps.bind(followUpService)
          );
        }

        const state = resolveFollowUpHolidayState(updatedConfig, new Date());

        await auditService.logAdminAction({
          tenantId: resolveSessionTenantId(request),
          apiKey: (request as any).adminKeyUsed || 'SYSTEM',
          adminIdentity: (request as any).adminIdentity || 'Admin',
          action: 'UPDATE_FOLLOWUP_HOLIDAY_MODE',
          payload: { patch: parsed.value, state: state.status, rescheduled: rescheduleSummary?.rescheduledCount ?? 0, maxPerDay: updatedQuota },
          ipAddress: request.ip,
        });

        return reply.status(200).send({
          success: true,
          message: 'Konfigurasi mode libur follow-up berhasil diperbarui.',
          data: {
            config: updatedConfig,
            state,
            rescheduleSummary,
            maxPerDay: updatedQuota,
          },
        });
      } catch (err: any) {
        request.log.error(err);
        return reply.status(500).send({ error: 'Gagal memperbarui mode libur follow-up', details: err.message });
      }
    }
  );

  /**
   * GET /api/admin/follow-ups/delivery-control
   * Status pause manual, kesehatan provider, dan estimasi hari pengosongan backlog.
   */
  fastify.get(
    '/api/admin/follow-ups/delivery-control',
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const tenantId = resolveSessionTenantId(request);
        const pause = resolveFollowUpPauseState(await getFollowUpPauseConfig(tenantId));

        const backlogCount = await followUpService.countDueBacklog(tenantId);

        let maxPerDay = 40;
        try {
          const { getFollowUpMaxPerDay } = await import('../../config/followup-quota');
          maxPerDay = await getFollowUpMaxPerDay(tenantId);
        } catch {
          maxPerDay = parsePositiveInt(process.env.FOLLOWUP_MAX_PER_DAY, 40);
        }

        const healthService = new WhatsappProviderHealthService();
        const safeSnapshot = async (provider: 'WAHA' | 'WABA') => {
          try {
            return await healthService.snapshot(tenantId, provider);
          } catch {
            return null;
          }
        };
        const [wahaSnapshot, wabaSnapshot] = await Promise.all([safeSnapshot('WAHA'), safeSnapshot('WABA')]);

        const etaDays = backlogCount > 0 ? Math.ceil(backlogCount / maxPerDay) : 0;

        return reply.status(200).send({
          success: true,
          data: {
            pause,
            providerHealth: { WAHA: wahaSnapshot, WABA: wabaSnapshot },
            backlogCount,
            maxPerDay,
            etaDays,
          },
        });
      } catch (err: any) {
        logRouteError(request, err, 'admin.follow-up.delivery-control.get');
        return reply.status(500).send({ success: false, error: 'Gagal mengambil status delivery control follow-up', details: err.message });
      }
    }
  );

  /**
   * PATCH /api/admin/follow-ups/delivery-control
   * Pause/resume pengiriman follow-up oleh admin (alasan wajib saat pause).
   */
  fastify.patch(
    '/api/admin/follow-ups/delivery-control',
    async (
      request: FastifyRequest<{ Body?: { paused?: unknown; reason?: unknown } }>,
      reply: FastifyReply
    ) => {
      try {
        const tenantId = resolveSessionTenantId(request);
        const paused = request.body?.paused;
        const reasonRaw = request.body?.reason;

        if (typeof paused !== 'boolean') {
          return reply.status(400).send({ success: false, error: 'paused harus bernilai boolean.' });
        }
        if (typeof reasonRaw === 'string' && reasonRaw.length > 200) {
          return reply.status(400).send({ success: false, error: 'reason maksimal 200 karakter.' });
        }
        if (paused && (typeof reasonRaw !== 'string' || !reasonRaw.trim())) {
          return reply.status(400).send({ success: false, error: 'reason wajib diisi saat pause aktif.' });
        }

        const reason = paused ? String(reasonRaw).trim() : null;
        const actor = (request as any).adminIdentity || (request as any).adminKeyUsed || 'Admin';

        // Resume dari pause manual: sebarkan backlog overdue SEBELUM pause
        // dimatikan, agar tick pertama setelah resume tidak membunuhnya via
        // sweep EXPIRED_PENDING / aturan 48 jam. Best-effort di dalam service.
        let resumeReschedule: { rescheduledCount: number; daysCount: number; staleCancelledCount: number } | undefined;
        if (!paused) {
          const prevPause = await getFollowUpPauseConfig(tenantId);
          if (prevPause.enabled) {
            resumeReschedule = await followUpService.rescheduleOverdueAfterPause(tenantId);
          }
        }

        const updated = await updateTenantSettingsSafely(prisma, tenantId, (current) => deepMergeSettings(current, {
          followUpPause: {
            enabled: paused,
            reason: paused ? reason : null,
            pausedAt: paused ? new Date().toISOString() : null,
            pausedBy: paused ? actor : null,
          },
        }));

        await auditService.logAdminAction({
          tenantId,
          apiKey: (request as any).adminKeyUsed || 'SYSTEM',
          adminIdentity: actor,
          action: 'FOLLOWUP_PAUSE_TOGGLE',
          payload: { paused, reason, tenantId, resumeReschedule },
          ipAddress: request.ip,
        });

        return reply.status(200).send({
          success: true,
          data: {
            pause: parseFollowUpPauseConfig((updated as Record<string, any>)?.followUpPause),
            ...(resumeReschedule ? { resumeReschedule } : {}),
          },
        });
      } catch (err: any) {
        logRouteError(request, err, 'admin.follow-up.delivery-control.patch');
        const statusCode = typeof err?.statusCode === 'number' ? err.statusCode : 500;
        return reply.status(statusCode).send({ success: false, error: err.message || 'Gagal memperbarui pause follow-up.' });
      }
    }
  );

  /**
   * POST /api/admin/follow-ups/delivery-control/reset
   * Pemulihan paksa kesehatan provider (WAHA/WABA) oleh admin — menutup
   * suspend yang stuck tanpa menunggu probe. Body: { provider, reason }.
   */
  fastify.post(
    '/api/admin/follow-ups/delivery-control/reset',
    async (
      request: FastifyRequest<{ Body?: { provider?: unknown; reason?: unknown } }>,
      reply: FastifyReply
    ) => {
      try {
        const tenantId = resolveSessionTenantId(request);
        const providerRaw = request.body?.provider;
        const reasonRaw = request.body?.reason;

        if (providerRaw !== 'WAHA' && providerRaw !== 'WABA') {
          return reply.status(400).send({ success: false, error: 'provider harus WAHA atau WABA.' });
        }
        if (typeof reasonRaw !== 'string' || !reasonRaw.trim()) {
          return reply.status(400).send({ success: false, error: 'reason wajib diisi.' });
        }
        if (reasonRaw.trim().length > 500) {
          return reply.status(400).send({ success: false, error: 'reason maksimal 500 karakter.' });
        }
        const provider = providerRaw as 'WAHA' | 'WABA';
        const reason = reasonRaw.trim();
        const actor = (request as any).adminIdentity || (request as any).adminKeyUsed || 'Admin';

        // Provider harus sama dengan gateway aktif tenant agar tidak menulis
        // baris health nyasar. Gagal resolve → izinkan (best-effort), catat di audit.
        let gatewayProviderType: string | null = null;
        let gatewayResolveFailed = false;
        try {
          gatewayProviderType = await whatsappProviderService.getActiveProviderTypeForTenant(tenantId);
        } catch {
          gatewayResolveFailed = true;
        }
        if (!gatewayResolveFailed && gatewayProviderType && gatewayProviderType !== provider) {
          return reply.status(400).send({
            success: false,
            error: `provider ${provider} tidak sesuai dengan gateway aktif tenant (${gatewayProviderType}). Gunakan provider ${gatewayProviderType}.`,
          });
        }

        // Backlog hanya disebar bila episode outage memang sedang SUSPENDED:
        // reset saat HEALTHY tidak boleh menyentuh jadwal antrean yang sehat.
        // Bila SUSPENDED, lepas suspend hanya setelah backlog disebar: tanpa
        // tick probe, recovery reschedule tidak akan jalan dan backlog >48 jam
        // mati. Method best-effort (gagal → 0) — reset tetap berjalan.
        const healthSnapshot = await new WhatsappProviderHealthService().snapshot(tenantId, provider);
        let resumeReschedule: { rescheduledCount: number; daysCount: number; staleCancelledCount: number } | null = null;
        if (healthSnapshot?.state === 'SUSPENDED') {
          resumeReschedule = await followUpService.rescheduleOverdueAfterPause(tenantId, {
            staleCancelReason: CANCEL_REASON.PROVIDER_STALE,
          });
        }

        await new WhatsappProviderHealthService().reset(tenantId, provider, actor, reason);

        await auditService.logAdminAction({
          tenantId,
          apiKey: (request as any).adminKeyUsed || 'SYSTEM',
          adminIdentity: actor,
          action: 'FOLLOWUP_PROVIDER_HEALTH_RESET',
          targetId: provider,
          payload: { provider, reason, tenantId, resumeReschedule, gatewayProviderType, gatewayResolveFailed },
          ipAddress: request.ip,
        });

        return reply.status(200).send({ success: true, data: { provider, resumeReschedule } });
      } catch (err: any) {
        logRouteError(request, err, 'admin.follow-up.delivery-control.reset');
        return reply.status(500).send({ success: false, error: err.message || 'Gagal mereset kesehatan provider follow-up.' });
      }
    }
  );

  /**
   * GET /api/admin/follow-up-templates
   */
  fastify.get('/api/admin/follow-up-templates', async (_request: FastifyRequest, reply: FastifyReply) => {
    try {
      const templates = await followUpService.getAllTemplates(resolveSessionTenantId(_request));
      return reply.status(200).send({ success: true, data: templates });
    } catch (err: any) {
      logRouteError(_request, err, 'admin.follow-up.templates.get');
      return reply.status(500).send({ error: 'Failed to load follow-up templates' });
    }
  });

  /**
   * POST & PUT /api/admin/follow-up-templates
   */
  const handleSaveTemplate = async (
    request: FastifyRequest<{ Body: { type: string; variant: number; text: string } }>,
    reply: FastifyReply
  ) => {
    const { type, variant, text } = request.body || {};
    if (!type || !variant || !text) {
      return reply.status(400).send({ error: 'type, variant, and text are required' });
    }
    // Fase 3: tolak simpan template MOMS yang memuat variabel bayi (400, bukan 500).
    const forbidden = findForbiddenPlaceholders(type, text);
    if (forbidden.length > 0) {
      return reply.status(400).send({
        error: `Template ${type} tidak boleh memuat variabel ${forbidden.join(', ')} (kategori MOMS: narasi bayi dilarang).`,
        forbiddenPlaceholders: forbidden,
      });
    }
    try {
      await followUpService.saveTemplate(type, variant, text, resolveSessionTenantId(request));

      await auditService.logAdminAction({
        tenantId: resolveSessionTenantId(request),
        apiKey: (request as any).adminKeyUsed || 'SYSTEM',
        adminIdentity: (request as any).adminIdentity || 'Admin',
        action: 'UPDATE_FOLLOWUP_TEMPLATE',
        targetId: `${type}_${variant}`,
        payload: { text },
        ipAddress: request.ip,
      });

      return reply.status(200).send({ success: true, message: 'Template saved successfully' });
    } catch (err: any) {
      logRouteError(request, err, 'admin.follow-up.templates.save');
      return reply.status(500).send({ error: 'Failed to save template' });
    }
  };

  fastify.post('/api/admin/follow-up-templates', handleSaveTemplate);
  fastify.put('/api/admin/follow-up-templates', handleSaveTemplate);

  /**
   * DELETE /api/admin/follow-up-templates/:type/:variant
   */
  fastify.delete(
    '/api/admin/follow-up-templates/:type/:variant',
    async (
      request: FastifyRequest<{ Params: { type: string; variant: string } }>,
      reply: FastifyReply
    ) => {
      const { type, variant } = request.params;
      try {
        await followUpService.resetTemplate(type, parseInt(variant, 10), resolveSessionTenantId(request));

        await auditService.logAdminAction({
          tenantId: resolveSessionTenantId(request),
          apiKey: (request as any).adminKeyUsed || 'SYSTEM',
          adminIdentity: (request as any).adminIdentity || 'Admin',
          action: 'RESET_FOLLOWUP_TEMPLATE',
          targetId: `${type}_${variant}`,
          ipAddress: request.ip,
        });

        return reply.status(200).send({ success: true, message: 'Template reset to default' });
      } catch (err: any) {
        logRouteError(request, err, 'admin.follow-up.templates.reset');
        return reply.status(500).send({ error: 'Failed to reset template' });
      }
    }
  );
}
