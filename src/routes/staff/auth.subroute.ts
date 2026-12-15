import { FastifyInstance } from 'fastify';
import { logRouteError } from '../shared/route-error-logger';
import { StaffAuthService } from '../../services/staff-auth.service';
import { SessionStoreUnavailable } from '../../services/admin-session.service';
import { DEFAULT_TENANT_ID } from '../../config/tenant';
import { isMultiTenantEnabled } from '../admin/route-helpers';
import { verifyPassword } from '../../utils/bcrypt';
import { checkAccountLockout, recordAccountFailedAttempt, resetAccountLockout } from '../../services/account-lockout.service';
import { prisma } from '../../db/client';
import { logBestEffortError } from '../../utils/safe-catch';

// Rate limiting khusus endpoint staff login (terpisah dari admin)
const staffLoginAttemptsMap = new Map<string, { count: number; resetAt: number }>();
// Pembersihan berkala setiap 10 menit untuk cegah memory leak (hapus entri yang resetAt sudah lewat)
setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of staffLoginAttemptsMap.entries()) {
    if (now > entry.resetAt) staffLoginAttemptsMap.delete(ip);
  }
}, 10 * 60 * 1000).unref?.();

export async function staffAuthRoutes(fastify: FastifyInstance) {
  /**
   * POST /api/staff/auth/login
   * Endpoint Login Staff / Terapis dengan Rate Limiting (5 req/min/IP) & Cookie HttpOnly staff_session
   */
  fastify.post('/api/staff/auth/login', async (request, reply) => {
    const ip = request.ip || '127.0.0.1';
    const now = Date.now();

    let rate = staffLoginAttemptsMap.get(ip);
    if (!rate || now > rate.resetAt) {
      rate = { count: 1, resetAt: now + 60 * 1000 };
      staffLoginAttemptsMap.set(ip, rate);
    } else {
      rate.count++;
    }

    if (rate.count > 5) {
      return reply.status(429).send({
        error: 'Terlalu banyak percobaan login. Coba lagi dalam 1 menit.',
      });
    }

    const { phone, password, tenantId: bodyTenantId } = (request.body || {}) as {
      phone?: string;
      password?: string;
      tenantId?: string;
    };

    if (!phone || !password) {
      return reply.status(400).send({ error: 'Nomor HP dan password wajib diisi.' });
    }

    // Cfg-012: multi-tenant wajib menyebut tenant; single-tenant tetap default.
    if (!bodyTenantId && isMultiTenantEnabled()) {
      return reply.status(400).send({
        error: 'tenantId wajib diisi pada mode multi-tenant.',
        code: 'TENANT_REQUIRED',
      });
    }
    const tenantId = bodyTenantId || DEFAULT_TENANT_ID;

    const lockout = checkAccountLockout(phone);
    if (lockout.locked) {
      return reply.status(423).send({
        error: `Akun terkunci sementara karena 5 kali percobaan login gagal. Silakan coba lagi setelah ${Math.ceil(lockout.remainingSeconds / 60)} menit.`,
        code: 'ACCOUNT_LOCKED',
        retryAfterSeconds: lockout.remainingSeconds,
      });
    }

    const result = await StaffAuthService.login(phone, password, tenantId);
    if (!result) {
      const fail = recordAccountFailedAttempt(phone);
      if (fail.locked) {
        return reply.status(423).send({
          error: 'Akun terkunci sementara karena 5 kali percobaan login gagal. Silakan coba lagi setelah 15 menit.',
          code: 'ACCOUNT_LOCKED',
          retryAfterSeconds: fail.remainingSeconds,
        });
      }
      try {
        const normalizedPhone = phone.replace(/\D/g, '');
        const staff = await prisma.staff.findFirst({
          where: {
            phone: normalizedPhone.length > 0 ? normalizedPhone : phone,
            tenant_id: tenantId,
          },
        });
        if (
          staff &&
          staff.active &&
          (await verifyPassword(password, staff.password_hash)) &&
          staff.role !== 'THERAPIST'
        ) {
          return reply.status(403).send({
            error: `Akun "${staff.name}" adalah Staf Admin (${staff.role}) dan tidak boleh login memakai nomor HP. Gunakan email super admin, atau minta pengelola mengubah peran akun menjadi Terapis.`,
          });
        }
      } catch (_scErr3) {
        logBestEffortError('auth.staff_findFirst', _scErr3);
      }
      return reply.status(401).send({ error: 'Nomor HP atau password salah, atau akun nonaktif.' });
    }

    staffLoginAttemptsMap.delete(ip);
    resetAccountLockout(phone);
    if (result.staff?.phone) resetAccountLockout(result.staff.phone);
    if (result.staff?.name) resetAccountLockout(result.staff.name);

    const isSecureRequest =
      request.protocol === 'https' ||
      String(request.headers['x-forwarded-proto'] || '')
        .split(',')[0]
        .trim() === 'https';

    const cookieValue = `staff_session=${result.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${
      isSecureRequest ? '; Secure' : ''
    }`;
    // Sanitasi sesi silang: login staf WAJIB memusnahkan sisa cookie admin_session
    // agar dua portal tidak pernah aktif bersamaan (akar ghost push subscription).
    reply.header('Set-Cookie', [
      cookieValue,
      'admin_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
    ]);

    return reply.status(200).send({
      success: true,
      message: 'Login staff berhasil.',
      staff: {
        id: result.staff.id,
        name: result.staff.name,
        role: (result.staff.role || 'THERAPIST').toLowerCase(),
      },
      data: {
        expiresAt: result.expiresAt,
      },
    });
  });

  /**
   * POST /api/staff/auth/restore
   * S-01/S-008: satu sumber sesi = cookie HttpOnly. Token dari body/localStorage
   * TIDAK diterima (rawan XSS/session fixation). Endpoint hanya memperpanjang
   * sesi yang cookie-nya masih valid, dengan proteksi CSRF header.
   */
  fastify.post('/api/staff/auth/restore', async (request, reply) => {
    const cookieHeader = String(request.headers['cookie'] || '');
    const cookieToken = cookieHeader.match(/staff_session=([^;]+)/)?.[1];
    if (!cookieToken) {
      return reply.status(401).send({ error: 'Sesi tidak ditemukan. Silakan login kembali.', code: 'NO_SESSION_COOKIE' });
    }
    // S-008: restore adalah POST state-changing → wajib header AJAX (anti CSRF form).
    if (String(request.headers['x-requested-with'] || '') !== 'XMLHttpRequest') {
      return reply.status(403).send({ error: 'Permintaan restore wajib melalui AJAX.', code: 'CSRF_HEADER_REQUIRED' });
    }

    let session;
    try {
      session = await StaffAuthService.validateSession(cookieToken);
    } catch (err) {
      if (err instanceof SessionStoreUnavailable) {
        return reply.status(503).send({
          error: 'Layanan sesi sedang tidak tersedia. Silakan coba lagi.',
          code: 'SESSION_STORE_UNAVAILABLE',
        });
      }
      throw err;
    }
    if (!session) {
      return reply.status(401).send({ error: 'Sesi tidak valid atau telah kadaluarsa.' });
    }

    const isSecureRequest =
      request.protocol === 'https' ||
      String(request.headers['x-forwarded-proto'] || '')
        .split(',')[0]
        .trim() === 'https';

    const cookieValue = `staff_session=${cookieToken}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000${
      isSecureRequest ? '; Secure' : ''
    }`;
    // Sanitasi sesi silang saat restore sesi staf (cegah sesi ganda).
    reply.header('Set-Cookie', [
      cookieValue,
      'admin_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
    ]);

    return reply.status(200).send({
      success: true,
      message: 'Sesi staff dipulihkan.',
      staff: {
        id: session.staff.id,
        name: session.staff.name,
        role: (session.staff.role || 'THERAPIST').toLowerCase(),
        tenant_id: session.staff.tenant_id,
      },
    });
  });

  /**
   * POST /api/staff/auth/logout
   * Menghancurkan sesi staff dan menghapus cookie staff_session
   */
  fastify.post('/api/staff/auth/logout', async (request, reply) => {
    const cookieHeader = request.headers['cookie'] || '';
    const cookie = cookieHeader.match(/staff_session=([^;]+)/)?.[1];

    if (cookie) {
      await StaffAuthService.logout(cookie);
    }

    reply.header('Set-Cookie', 'staff_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
    return reply.status(200).send({ success: true, message: 'Logout staff berhasil.' });
  });

  /**
   * GET /api/staff/auth/me
   * Memeriksa info sesi staff aktif saat ini
   */
  fastify.get('/api/staff/auth/me', async (request, reply) => {
    const session = (request as any).staffSession;
    if (!session || !session.staff) {
      return reply.status(401).send({ authenticated: false, error: 'Unauthorized' });
    }

    return reply.status(200).send({
      authenticated: true,
      success: true,
      staff: {
        id: session.staff.id,
        name: session.staff.name,
        role: (session.staff.role || 'THERAPIST').toLowerCase(),
        tenant_id: session.staff.tenant_id,
      },
    });
  });

  /**
   * GET /api/staff/me/telegram-pairing
   * Mengambil tautan deep link & token pairing Telegram milik profil staff yang sedang login
   */
  fastify.get('/api/staff/me/telegram-pairing', async (request, reply) => {
    const staffId = (request as any).staffId;
    if (!staffId) {
      return reply.status(401).send({ success: false, error: 'Unauthorized' });
    }

    try {
      const { staffNotificationService } = await import('../../services/staff-notification.service');
      const info = await staffNotificationService.getStaffPairingInfo(staffId);
      if (!info) {
        return reply.status(404).send({ success: false, error: 'Staff tidak ditemukan' });
      }
      return reply.status(200).send({ success: true, data: info });
    } catch (err: any) {
      logRouteError(request, err, 'staff.auth');
      return reply.status(500).send({ success: false, error: err.message });
    }
  });

  /**
   * POST /api/staff/me/telegram-pairing/regenerate
   * Membuat ulang token pairing Telegram staf
   */
  fastify.post('/api/staff/me/telegram-pairing/regenerate', async (request, reply) => {
    const staffId = (request as any).staffId;
    if (!staffId) {
      return reply.status(401).send({ success: false, error: 'Unauthorized' });
    }

    try {
      const { staffNotificationService } = await import('../../services/staff-notification.service');
      const info = await staffNotificationService.regenerateStaffPairingToken(staffId);
      return reply.status(200).send({ success: true, data: info, message: 'Token Telegram staf berhasil diperbarui.' });
    } catch (err: any) {
      logRouteError(request, err, 'staff.auth');
      return reply.status(500).send({ success: false, error: err.message });
    }
  });
}
