import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { prisma } from '../../db/client';
import { DEFAULT_TENANT_ID } from '../../config/tenant';
import { hashPassword } from '../../utils/bcrypt';
import { StaffAuthService } from '../../services/staff-auth.service';
import { auditService } from '../../services/audit.service';
import { resolveSessionTenantId } from './route-helpers';
import { BUILTIN_STAFF_ROLES, normalizeStaffRole, validateStaffPassword } from '../../utils/staff-policy';

export async function staffManagementAdminRoutes(fastify: FastifyInstance) {
  /**
   * GET /api/admin/staff
   * Mengambil daftar staff (terapis) untuk keperluan manajemen dan dropdown penugasan.
   */
  fastify.get('/api/admin/staff', async (request: FastifyRequest, reply: FastifyReply) => {
    const tenantId = resolveSessionTenantId(request);
    try {
      const staffList = await prisma.staff.findMany({
        where: { tenant_id: tenantId },
        select: {
          id: true,
          tenant_id: true,
          name: true,
          phone: true,
          role: true,
          active: true,
          telegram_chat_id: true,
          base_lat: true,
          base_lng: true,
          base_address: true,
          created_at: true,
          updated_at: true,
          _count: {
            select: { reservations: true },
          },
        },
        orderBy: { created_at: 'desc' },
      });

      return reply.status(200).send({
        success: true,
        count: staffList.length,
        data: staffList,
      });
    } catch (err: any) {
      console.error('[ADMIN STAFF API] Error fetching staff:', err.message);
      return reply.status(500).send({
        success: false,
        error: 'Gagal mengambil daftar staff.',
      });
    }
  });

  /**
   * POST /api/admin/staff
   * Membuat akun staff baru (Terapis, Admin CS, Advertiser, SPVCS, atau custom role lainnya).
   */
  fastify.post(
    '/api/admin/staff',
    async (
      request: FastifyRequest<{
        Body: {
          name?: string;
          phone?: string;
          password?: string;
          role?: string;
          base_lat?: number | null;
          base_lng?: number | null;
          base_address?: string | null;
        };
      }>,
      reply: FastifyReply
    ) => {
      const { name, phone, password, role = 'THERAPIST', base_lat, base_lng, base_address } = request.body || {};
      const tenantId = resolveSessionTenantId(request);

      if (!name || !phone || !password) {
        return reply.status(400).send({
          success: false,
          error: 'Nama, nomor HP, dan password wajib diisi.',
        });
      }

      const cleanPhone = phone.trim().replace(/^(\+62|62)/, '0');
      const finalRole = normalizeStaffRole(role || 'THERAPIST');

      // S-012: kebijakan password + role tidak boleh diisi bebas.
      const passwordCheck = validateStaffPassword(password);
      if (!passwordCheck.ok) {
        return reply.status(400).send({ success: false, error: passwordCheck.error });
      }
      if (!BUILTIN_STAFF_ROLES.has(finalRole)) {
        const customRole = await prisma.customRole
          .findFirst({ where: { tenant_id: tenantId, key: finalRole.toLowerCase() } })
          .catch(() => null);
        if (!customRole) {
          return reply.status(400).send({
            success: false,
            error: `Role '${finalRole}' tidak dikenal. Gunakan role bawaan atau buat custom role terlebih dahulu.`,
          });
        }
      }

      try {
        const existing = await prisma.staff.findFirst({
          where: {
            OR: [
              { phone: cleanPhone, tenant_id: tenantId },
              { phone: phone.trim(), tenant_id: tenantId },
            ],
          },
        });

        if (existing) {
          return reply.status(409).send({
            success: false,
            error: 'Nomor HP staff sudah terdaftar.',
          });
        }

        const password_hash = await hashPassword(password);

        const newStaff = await prisma.staff.create({
          data: {
            tenant_id: tenantId,
            name: name.trim(),
            phone: cleanPhone,
            password_hash,
            role: finalRole,
            active: true,
            base_lat: base_lat !== undefined ? (base_lat === null || isNaN(Number(base_lat)) ? null : Number(base_lat)) : null,
            base_lng: base_lng !== undefined ? (base_lng === null || isNaN(Number(base_lng)) ? null : Number(base_lng)) : null,
            base_address: base_address !== undefined ? (base_address?.trim() || null) : null,
          },
          select: {
            id: true,
            tenant_id: true,
            name: true,
            phone: true,
            role: true,
            active: true,
            base_lat: true,
            base_lng: true,
            base_address: true,
            created_at: true,
            updated_at: true,
          },
        });

        await auditService.logAdminAction({
          apiKey: (request as any).adminKeyUsed,
          adminIdentity: (request as any).adminIdentity,
          action: 'CREATE_STAFF',
          targetId: newStaff.id,
          payload: { name: newStaff.name, phone: newStaff.phone, role: newStaff.role },
          ipAddress: request.ip,
          tenantId,
        });

        // Mandat In-System PWA Only (Fase 4): tandai customer yang nomornya cocok
        // sebagai staf internal (koordinasi CS/Bidan bukan tiket CRM pelanggan).
        // Best-effort: kegagalan tidak menggagalkan pembuatan akun staf.
        try {
          const { customerService } = await import('../../services/customer.service');
          customerService.invalidateStaffPhoneCache(tenantId);
          await customerService.markInternalStaffCustomer(newStaff.phone, tenantId);
        } catch (markErr: any) {
          console.warn('[ADMIN STAFF API] Gagal menandai staf internal:', markErr?.message);
        }

        return reply.status(201).send({ success: true, data: newStaff });
      } catch (err: any) {
        console.error('[ADMIN STAFF API] Error creating staff:', err.message);
        return reply.status(500).send({
          success: false,
          error: err.message || 'Gagal membuat akun staff.',
        });
      }
    }
  );

  /**
   * PATCH /api/admin/staff/:id
   * Mengupdate profil staff, password, role, atau status keaktifan (aktif/nonaktif).
   * Jika dinonaktifkan (active = false) atau role diubah, otomatis membatalkan seluruh sesi aktif staff.
   */
  fastify.patch(
    '/api/admin/staff/:id',
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: {
          name?: string;
          phone?: string;
          password?: string;
          role?: string;
          active?: boolean;
          base_lat?: number | null;
          base_lng?: number | null;
          base_address?: string | null;
        };
      }>,
      reply: FastifyReply
    ) => {
      const { id } = request.params;
      const { name, phone, password, role, active, base_lat, base_lng, base_address } = request.body || {};
      const tenantId = resolveSessionTenantId(request);

      try {
        const existing = await prisma.staff.findFirst({
          where: { id, tenant_id: tenantId },
        });

        if (!existing) {
          return reply.status(404).send({ success: false, error: 'Staff tidak ditemukan.' });
        }

        const updateData: any = {};
        if (name !== undefined) updateData.name = name.trim();
        if (phone !== undefined) updateData.phone = phone.trim().replace(/^(\+62|62)/, '0');
        if (role !== undefined) {
          updateData.role = normalizeStaffRole(role);
          if (!BUILTIN_STAFF_ROLES.has(updateData.role)) {
            const customRole = await prisma.customRole
              .findFirst({ where: { tenant_id: tenantId, key: updateData.role.toLowerCase() } })
              .catch(() => null);
            if (!customRole) {
              return reply.status(400).send({
                success: false,
                error: `Role '${updateData.role}' tidak dikenal. Gunakan role bawaan atau buat custom role terlebih dahulu.`,
              });
            }
          }
        }
        if (active !== undefined) updateData.active = active;
        if (base_lat !== undefined) {
          updateData.base_lat = base_lat === null || (typeof base_lat === 'string' && !(base_lat as string).trim()) || isNaN(Number(base_lat)) ? null : Number(base_lat);
        }
        if (base_lng !== undefined) {
          updateData.base_lng = base_lng === null || (typeof base_lng === 'string' && !(base_lng as string).trim()) || isNaN(Number(base_lng)) ? null : Number(base_lng);
        }
        if (base_address !== undefined) {
          updateData.base_address = base_address === null || !base_address.trim() ? null : base_address.trim();
        }
        if (password && password.trim()) {
          // S-012: reset password juga wajib memenuhi kebijakan.
          const passwordCheck = validateStaffPassword(password);
          if (!passwordCheck.ok) {
            return reply.status(400).send({ success: false, error: passwordCheck.error });
          }
          updateData.password_hash = await hashPassword(password);
        }

        const updatedStaff = await prisma.staff.update({
          where: { id },
          data: updateData,
          select: {
            id: true,
            tenant_id: true,
            name: true,
            phone: true,
            role: true,
            active: true,
            base_lat: true,
            base_lng: true,
            base_address: true,
            created_at: true,
            updated_at: true,
          },
        });

        // Jika role diubah, akun dinonaktifkan, atau password direset,
        // putuskan seluruh sesi aktif staff seketika
        if (role !== undefined || active === false || updateData.password_hash) {
          await StaffAuthService.revokeAllSessions(id);
        }

        await auditService.logAdminAction({
          apiKey: (request as any).adminKeyUsed,
          adminIdentity: (request as any).adminIdentity,
          action: 'UPDATE_STAFF',
          targetId: id,
          payload: { changes: Object.keys(updateData) },
          ipAddress: request.ip,
          tenantId,
        });

        try {
          const { customerService } = await import('../../services/customer.service');
          customerService.invalidateStaffPhoneCache(tenantId);
          if (phone !== undefined || active !== undefined) {
            // [AG][S-3] Fail-closed: sinkronisasi flag staf adalah aksi mutasi; DB error harus terlihat, bukan diasumsikan aman.
            const stillActiveOldPhone = await customerService.isStaffPhoneInTenant(existing.phone, tenantId);
            if (!stillActiveOldPhone) {
              await customerService.syncInternalStaffCustomerFlag(existing.phone, false, tenantId);
            }
            if (updatedStaff.active) {
              await customerService.markInternalStaffCustomer(updatedStaff.phone, tenantId);
            }
          }
        } catch (syncErr: any) {
          console.warn('[ADMIN STAFF API] Gagal sinkronisasi staf internal saat update:', syncErr?.message);
        }

        return reply.status(200).send({ success: true, data: updatedStaff });
      } catch (err: any) {
        console.error('[ADMIN STAFF API] Error updating staff:', err.message);
        return reply.status(500).send({
          success: false,
          error: err.message || 'Gagal memperbarui data staff.',
        });
      }
    }
  );

  /**
   * DELETE /api/admin/staff/:id
   * Menghapus akun staff secara permanen dari sistem.
   * Otomatis mencabut seluruh sesi aktif dan melepas penugasan reservasi.
   */
  fastify.delete(
    '/api/admin/staff/:id',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const tenantId = resolveSessionTenantId(request);
      try {
        const existing = await prisma.staff.findFirst({
          where: { id, tenant_id: tenantId },
        });

        if (!existing) {
          return reply.status(404).send({ success: false, error: 'Staff tidak ditemukan.' });
        }

        // Putuskan semua sesi aktif staff
        await StaffAuthService.revokeAllSessions(id);

        // Hapus akun staff
        await prisma.staff.delete({
          where: { id },
        });

        await auditService.logAdminAction({
          apiKey: (request as any).adminKeyUsed,
          adminIdentity: (request as any).adminIdentity,
          action: 'DELETE_STAFF',
          targetId: id,
          payload: { name: existing.name, phone: existing.phone, role: existing.role },
          ipAddress: request.ip,
          tenantId,
        });

        try {
          const { customerService } = await import('../../services/customer.service');
          customerService.invalidateStaffPhoneCache(tenantId);
          // [AG][S-3] Fail-closed: sinkronisasi flag staf adalah aksi mutasi; DB error harus terlihat, bukan diasumsikan aman.
          const stillActive = await customerService.isStaffPhoneInTenant(existing.phone, tenantId);
          if (!stillActive) {
            await customerService.syncInternalStaffCustomerFlag(existing.phone, false, tenantId);
          }
        } catch (syncErr: any) {
          console.warn('[ADMIN STAFF API] Gagal mencabut flag staf internal saat delete:', syncErr?.message);
        }

        return reply.status(200).send({
          success: true,
          message: `Akun staff "${existing.name}" berhasil dihapus.`,
        });
      } catch (err: any) {
        console.error('[ADMIN STAFF API] Error deleting staff:', err.message);
        return reply.status(500).send({ success: false, error: 'Gagal menghapus akun staff.' });
      }
    }
  );

  /**
   * POST /api/admin/staff/:id/send-briefing
   * Mengirimkan briefing jadwal harian ke Telegram pribadi staf/bidan tertentu (bisa menentukan tanggal).
   */
  fastify.post(
    '/api/admin/staff/:id/send-briefing',
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body?: { date?: string };
      }>,
      reply: FastifyReply
    ) => {
      const { id } = request.params;
      const targetDate = request.body?.date ? new Date(request.body.date) : new Date();

      try {
        const { staffNotificationService } = await import('../../services/staff-notification.service');
        const result = await staffNotificationService.sendStaffDailyBriefing(id, targetDate);

        if (!result.sent) {
          return reply.status(400).send({
            success: false,
            error: result.reason || 'Gagal mengirimkan briefing jadwal ke Telegram staf.',
            data: result,
          });
        }

        return reply.status(200).send({
          success: true,
          message: `Briefing jadwal berhasil dikirim ke Telegram staf (${result.count || 0} jadwal).`,
          data: result,
        });
      } catch (err: any) {
        console.error('[ADMIN STAFF API] Error sending briefing to staff:', err.message);
        return reply.status(500).send({ success: false, error: err.message });
      }
    }
  );

  /**
   * POST /api/admin/staff/trigger-morning-briefing
   * Memicu pengiriman Morning Briefing ke seluruh staf aktif yang bertugas hari ini.
   */
  fastify.post(
    '/api/admin/staff/trigger-morning-briefing',
    async (
      request: FastifyRequest<{
        Body?: { date?: string; tenant_id?: string };
      }>,
      reply: FastifyReply
    ) => {
      const tenantId = request.body?.tenant_id || resolveSessionTenantId(request);
      const targetDate = request.body?.date ? new Date(request.body.date) : new Date();

      try {
        const { staffNotificationService } = await import('../../services/staff-notification.service');
        const stats = await staffNotificationService.sendAllStaffMorningBriefings(tenantId, targetDate);

        return reply.status(200).send({
          success: true,
          message: `Morning Briefing selesai dikirim ke ${stats.briefedStaff}/${stats.totalStaff} staf (${stats.totalReservations} total jadwal).`,
          data: stats,
        });
      } catch (err: any) {
        console.error('[ADMIN STAFF API] Error triggering morning briefings:', err.message);
        return reply.status(500).send({ success: false, error: err.message });
      }
    }
  );

  /**
   * GET /api/admin/staff/:id/telegram-pairing
   * Mengambil token dan tautan pairing Telegram unik staf untuk dibagikan admin ke staf
   */
  fastify.get(
    '/api/admin/staff/:id/telegram-pairing',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      // SEC-AUDIT-03: object-level check deterministik — token pairing adalah kredensial.
      // Staf non-SUPER_ADMIN hanya boleh membaca miliknya sendiri; guard method-GET di
      // admin.route.ts tidak cukup (ia meloloskan semua GET /api/admin/staff*).
      const requesterRole = (request as any).staffRole as string | undefined;
      const requesterId = (request as any).staffId as string | undefined;
      if (requesterRole && requesterRole !== 'SUPER_ADMIN' && requesterId !== id) {
        console.warn(`[RBAC GUARD] Blocked cross-staff telegram-pairing read by role '${requesterRole}' (${requesterId}) for staff ${id}`);
        return reply.status(403).send({
          success: false,
          error: 'Forbidden: hanya pemilik akun atau Super Admin yang boleh melihat token pairing ini.',
          code: 'FORBIDDEN_STAFF_PAIRING',
        });
      }
      try {
        const { staffNotificationService } = await import('../../services/staff-notification.service');
        const info = await staffNotificationService.getStaffPairingInfo(id);

        if (!info) {
          return reply.status(404).send({ success: false, error: 'Staff tidak ditemukan.' });
        }

        return reply.status(200).send({ success: true, data: info });
      } catch (err: any) {
        console.error('[ADMIN STAFF API] Error fetching staff telegram pairing:', err.message);
        return reply.status(500).send({ success: false, error: err.message });
      }
    }
  );

  /**
   * POST /api/admin/staff/:id/telegram-pairing/regenerate
   * Membuat ulang token pairing Telegram staf
   */
  fastify.post(
    '/api/admin/staff/:id/telegram-pairing/regenerate',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      try {
        const { staffNotificationService } = await import('../../services/staff-notification.service');
        const info = await staffNotificationService.regenerateStaffPairingToken(id);

        if (!info) {
          return reply.status(404).send({ success: false, error: 'Staff tidak ditemukan.' });
        }

        return reply.status(200).send({ success: true, data: info });
      } catch (err: any) {
        console.error('[ADMIN STAFF API] Error regenerating staff telegram pairing token:', err.message);
        return reply.status(500).send({ success: false, error: err.message });
      }
    }
  );
}
