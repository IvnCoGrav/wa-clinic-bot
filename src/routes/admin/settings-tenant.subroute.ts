import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { prisma } from '../../db/client';
import { auditService } from '../../services/audit.service';
import { requireTenantId, resolveTenantId, updateTenantSettingsSafely } from './settings-helpers';
import {
  applyTenantSettingsPatch,
  getTenantSettingsView,
  parseTenantSettingsPatch,
} from '../../config/tenant-settings.config';
import { clearClinicLocationCache } from '../../config/clinic-location';
import { clearOperationalHoursCache } from '../../config/operational-hours';
import { clearStaffNotificationConfigCache } from '../../config/staff-notification-config';
import { clearBrandCache } from '../../config/brand';
import {
  clearDelayWatchdogCache,
} from '../../config/delay-watchdog-config';
import { clearFinancialTargetsCache } from '../../config/financial-targets';
import { staffDepartureWatchdogService } from '../../services/staff-departure-watchdog.service';
import { logRouteError } from '../shared/route-error-logger';

/**
 * Cfg-011 — endpoint baca/tulis setelan tenant yang sebelumnya hanya punya
 * jalur baca (clinicLocation, operationalHours, staffNotification,
 * deliverySettings.estimateTtlDays, copilot.styleTone, brand lengkap).
 *
 * Keamanan:
 * - GET: dibaca staf operasional (ADMIN_CS/SPV_CS) untuk kebutuhan form
 *   reservasi (titik klinik) — dijaga scope data-driven `role_api_scopes`.
 *   Respons TIDAK memuat rahasia (staffNotification hanya `telegramEnabled`).
 * - PATCH: tetap Super Admin only (guard tulis `/api/admin/tenant-settings`).
 *
 * UI (sub-tab) sengaja belum dibuat di fase ini; kontrak backend disiapkan
 * lebih dulu agar dashboard dapat memakainya tanpa perubahan API lagi.
 */
export async function settingsTenantRoutes(fastify: FastifyInstance) {
  /**
   * GET /api/admin/tenant-settings
   * Nilai EFEKTIF (default + override tenant) untuk ditampilkan di form admin.
   */
  fastify.get('/api/admin/tenant-settings', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const tenantId = resolveTenantId(request);
      const data = await getTenantSettingsView(tenantId);
      return reply.status(200).send({ success: true, tenantId, data });
    } catch (err: any) {
      return reply.status(err?.statusCode || 500).send({
        success: false,
        error: err?.message || 'Gagal memuat setelan tenant.',
      });
    }
  });

  /**
   * PATCH /api/admin/tenant-settings
   * Body boleh memuat sebagian section; kunci lain di `Tenant.settings`
   * (aiConfig, integrationGuards, dll.) TIDAK tersentuh.
   */
  fastify.patch(
    '/api/admin/tenant-settings',
    async (
      request: FastifyRequest<{ Body: Record<string, unknown> }>,
      reply: FastifyReply
    ) => {
      const parsed = parseTenantSettingsPatch(request.body);
      if (!parsed.ok) {
        return reply.status(400).send({
          success: false,
          error: 'VALIDATION_ERROR',
          errors: parsed.errors,
        });
      }

      try {
        const tenantId = requireTenantId(request);
        const saved = await updateTenantSettingsSafely(prisma, tenantId, (current) =>
          applyTenantSettingsPatch(current, parsed.patch)
        );

        // Setelan dibaca lewat cache 5 menit — bersihkan agar perubahan langsung
        // terlihat tanpa menunggu TTL (dan tanpa restart).
        clearClinicLocationCache(tenantId);
        clearOperationalHoursCache(tenantId);
        clearStaffNotificationConfigCache(tenantId);
        clearBrandCache(tenantId);
        clearDelayWatchdogCache(tenantId);
        clearFinancialTargetsCache(tenantId);

        await auditService.logAdminAction({
          apiKey: (request as any).adminKeyUsed,
          adminIdentity: (request as any).adminIdentity,
          action: 'UPDATE_TENANT_SETTINGS',
          payload: parsed.patch,
          tenantId,
          ipAddress: request.ip,
        });

        const data = await getTenantSettingsView(tenantId);
        return reply.status(200).send({
          success: true,
          tenantId,
          data,
          message: 'Setelan tenant berhasil diperbarui.',
          version: (saved as any)?._version,
        });
      } catch (err: any) {
        return reply.status(err?.statusCode || 500).send({
          success: false,
          error: err?.message || 'Gagal menyimpan setelan tenant.',
          code: err?.code,
        });
      }
    }
  );

  /**
   * POST /api/admin/tenant-settings/test-delay-notify
   * Mengirimkan pesan uji coba ke seluruh nomor WhatsApp admin yang terdaftar di delay watchdog.
   */
  fastify.post(
    '/api/admin/tenant-settings/test-delay-notify',
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const tenantId = requireTenantId(request);
        const result = await staffDepartureWatchdogService.sendTestNotification(tenantId);

        if (!result.success) {
          const status = result.error?.startsWith('Belum ada nomor admin') ? 400 : 502;
          return reply.status(status).send({
            success: false,
            error: result.error,
          });
        }

        return reply.status(200).send({ success: true, recipientCount: result.recipientCount });
      } catch (err: any) {
        logRouteError(request, err, 'admin.settings-tenant.test');
        return reply.status(500).send({
          success: false,
          error: `Gagal menjalankan tes: ${err?.message || err}`,
        });
      }
    }
  );
}
