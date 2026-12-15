import { FastifyInstance } from 'fastify';
import { safeCompare } from '../../utils/auth';
import { getAdminEmail, loginAttemptsMap, pruneLoginAttempts, LOGIN_ATTEMPTS_MAX_ENTRIES, checkAccountLockout, recordAccountFailedAttempt, resetAccountLockout } from './stores';
import { StaffAuthService } from '../../services/staff-auth.service';
import type { StaffSessionWithStaff } from '../../services/staff-auth.service';
import { verifyPassword } from '../../utils/bcrypt';
import { prisma } from '../../db/client';
import { DEFAULT_TENANT_ID } from '../../config/tenant';
import { isCopilotTenantAllowed } from '../../config/copilot-tenant';
import { getBrandIdentityAsync } from '../../config/brand';
import { resolveSessionTenantId } from './route-helpers';
import { checkStateChangingCsrf } from '../../utils/csrf-guard';
import { logBestEffortError } from '../../utils/safe-catch';

/** S-011: umur cookie admin mengikuti TTL sesi (default 7 hari). */
function adminCookieMaxAgeSec(): number {
  const raw = Number(process.env.ADMIN_SESSION_TTL_HOURS);
  const hours = Number.isFinite(raw) && raw >= 1 && raw <= 720 ? Math.round(raw) : 168;
  return hours * 60 * 60;
}

export async function authAdminRoutes(fastify: FastifyInstance) {
  const { AdminSessionService, SessionStoreUnavailable } = await import(
    '../../services/admin-session.service'
  );

  // Kontrak sinyal sesi (anti-logout-paksa):
  // - 'unavailable' (SessionStoreUnavailable) → route WAJIB membalas 503
  // - 'invalid' (null)                        → 401 jujur (token mati/kedaluwarsa)
  type AdminValidateOutcome =
    | { status: 'valid'; session: NonNullable<Awaited<ReturnType<typeof AdminSessionService.validateSession>>> }
    | { status: 'invalid' }
    | { status: 'unavailable' };

  async function validateAdminSession(token: string): Promise<AdminValidateOutcome> {
    try {
      const session = await AdminSessionService.validateSession(token);
      return session ? { status: 'valid', session } : { status: 'invalid' };
    } catch (err) {
      if (err instanceof SessionStoreUnavailable) return { status: 'unavailable' };
      throw err;
    }
  }

  function sendSessionUnavailable(reply: import('fastify').FastifyReply) {
    return reply.status(503).send({
      error: 'Layanan sesi sedang tidak tersedia. Silakan coba lagi.',
      code: 'SESSION_STORE_UNAVAILABLE',
    });
  }

  /**
   * POST /api/admin/auth/login
   * Unified Login Endpoint: Mendukung Admin (API Key / Password) dan Staff/Terapis (No. HP + Password).
   * Otomatis mengarahkan ke dashboard yang sesuai berdasarkan role.
   */
  fastify.post('/api/admin/auth/login', async (request, reply) => {
    const ip = request.ip || '127.0.0.1';
    const now = Date.now();

    // Opportunistic TTL + FIFO eviction sebelum cek rate (anti memory-leak)
    if (loginAttemptsMap.size > LOGIN_ATTEMPTS_MAX_ENTRIES) {
      pruneLoginAttempts();
    } else if (Math.random() < 0.05) {
      // Sample 5% request untuk sapu TTL tanpa overhead tiap request
      pruneLoginAttempts();
    }

    // Rate limiting check (5 attempts / min)
    let rate = loginAttemptsMap.get(ip);
    if (!rate || now > rate.resetAt) {
      rate = { count: 1, resetAt: now + 60 * 1000 };
      loginAttemptsMap.set(ip, rate);
    } else {
      rate.count++;
    }

    if (rate.count > 5) {
      return reply.status(429).send({
        error:
          'Too Many Requests: Batas percobaan login terlampaui (maks 5x per menit). Silakan tunggu 1 menit.',
      });
    }

    const body = (request.body || {}) as {
      identifier?: string;
      email?: string;
      phone?: string;
      apiKey?: string;
      password?: string;
      adminIdentity?: string;
    };
    const inputKey = body.password || body.apiKey || '';
    const identifier = (body.identifier || body.email || body.phone || body.adminIdentity || '').trim();

    // Account lockout check (Task 1.4.4: 5x gagal -> lockout 15 menit)
    if (identifier) {
      const lockout = checkAccountLockout(identifier);
      if (lockout.locked) {
        return reply.status(423).send({
          error: `Akun terkunci sementara karena 5 kali percobaan login gagal. Silakan coba lagi setelah ${Math.ceil(lockout.remainingSeconds / 60)} menit.`,
          code: 'ACCOUNT_LOCKED',
          retryAfterSeconds: lockout.remainingSeconds,
        });
      }
    }

    const isSecureRequest =
      request.protocol === 'https' ||
      String(request.headers['x-forwarded-proto'] || '')
        .split(',')[0]
        .trim() === 'https';

    // --- TAHAP A: Verifikasi Super Admin (Password / API Key cocok dengan ADMIN_API_KEY) ---
    const adminKey = process.env.ADMIN_API_KEY;
    if (adminKey && inputKey && safeCompare(inputKey, adminKey)) {
      loginAttemptsMap.delete(ip);
      if (identifier) resetAccountLockout(identifier);

      const session = await AdminSessionService.createSession(
        body.adminIdentity || identifier || 'Super Admin',
        resolveSessionTenantId(request)
      );
      const cookieValue = `admin_session=${session.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${adminCookieMaxAgeSec()}${
        isSecureRequest ? '; Secure' : ''
      }`;
      // Sanitasi sesi silang: login admin memusnahkan sisa cookie staff_session.
      reply.header('Set-Cookie', [
        cookieValue,
        'staff_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
      ]);

      return reply.status(200).send({
        success: true,
        message: 'Login Super Admin berhasil.',
        role: 'super_admin',
        redirectTo: '/admin/overview',
        token: session.token,
        user: {
          id: session.id,
          email: getAdminEmail(),
          name: session.adminIdentity,
          role: 'super_admin',
          tenantId: resolveSessionTenantId(request),
        },
        data: {
          adminIdentity: session.adminIdentity,
          expiresAt: session.expiresAt,
        },
      });
    }

    // --- TAHAP B: Verifikasi Staff (Phone/Username + Bcrypt Password di tabel Staff) ---
    const targetTenantId =
      (body as any)?.tenantId ||
      (body as any)?.tenant_id ||
      (request.headers['x-tenant-id'] as string) ||
      resolveSessionTenantId(request);

    if (identifier && inputKey) {
      const cleanPhone = identifier.trim().replace(/^(\+62|62)/, '0');
      try {
        const staff = await prisma.staff.findFirst({
          where: {
            tenant_id: targetTenantId,
            active: true,
            OR: [
              { phone: cleanPhone },
              { phone: identifier.trim() },
              { name: identifier.trim() },
            ],
          },
        });

        if (staff && (await verifyPassword(inputKey, staff.password_hash))) {
          loginAttemptsMap.delete(ip);
          if (identifier) resetAccountLockout(identifier);
          if (staff.phone) resetAccountLockout(staff.phone);
          if (staff.name) resetAccountLockout(staff.name);

          const result = await StaffAuthService.login(staff.phone, inputKey, targetTenantId);
          if (result) {
            const cookieValue = `staff_session=${result.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${
              isSecureRequest ? '; Secure' : ''
            }`;
            // Sanitasi sesi silang: login via jalur staf memusnahkan sisa admin_session.
            reply.header('Set-Cookie', [
              cookieValue,
              'admin_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
            ]);

            const staffRole: string = staff.role; // 'THERAPIST' | 'SPV_CS' | 'ADMIN_CS' | 'ADVERTISER' | Custom
            const frontendRole =
              staffRole === 'THERAPIST'
                ? 'therapist'
                : staffRole.toLowerCase();

            // Resolve dynamic redirect based on assigned role permissions
            let redirectTo = staffRole === 'THERAPIST' ? '/admin/staff/today' : '/admin/overview';
            try {
              const customRole = await prisma.customRole.findFirst({
                where: {
                  tenant_id: resolveSessionTenantId(request),
                  OR: [
                    { key: frontendRole },
                    { key: staffRole },
                    { key: frontendRole.replace(/_/g, '') },
                  ],
                },
              });
              if (customRole) {
                const allowed = Array.isArray(customRole.allowed_paths) ? customRole.allowed_paths : [];
                if (customRole.default_redirect && allowed.includes(customRole.default_redirect)) {
                  redirectTo = customRole.default_redirect;
                } else if (allowed.length > 0) {
                  redirectTo = allowed[0];
                }
              }
            } catch (_) { logBestEffortError('auth.customRole_findFirst', _); }

            return reply.status(200).send({
              success: true,
              message: `Login berhasil sebagai ${staff.name}.`,
              role: frontendRole,
              redirectTo,
              token: result.token,
              user: {
                id: staff.id,
                name: staff.name,
                phone: staff.phone,
                role: frontendRole,
                tenantId: resolveSessionTenantId(request),
                copilotEnabled: isCopilotTenantAllowed(resolveSessionTenantId(request)),
              },
              data: {
                expiresAt: result.expiresAt,
              },
            });
          }
        }
      } catch (err: any) {
        console.error('[UNIFIED LOGIN] Staff lookup error:', err.message);
      }
    }

    // --- TAHAP C: Kredensial tidak valid ---
    if (identifier) {
      const fail = recordAccountFailedAttempt(identifier);
      if (fail.locked) {
        return reply.status(423).send({
          error: 'Akun terkunci sementara karena 5 kali percobaan login gagal. Silakan coba lagi setelah 15 menit.',
          code: 'ACCOUNT_LOCKED',
          retryAfterSeconds: fail.remainingSeconds,
        });
      }
    }
    return reply.status(401).send({ error: 'Email / Nomor WhatsApp atau password salah.' });
  });

  /**
   * POST /api/admin/auth/restore
   * Memulihkan cookie sesi ketika browser kehilangan cookie (mis. PWA Android
   * ditutup) tetapi sesi server masih valid.
   *
   * S-008: endpoint ini state-changing (menulis cookie) sehingga WAJIB:
   * - header AJAX `X-Requested-With: XMLHttpRequest` (blokir CSRF form lintas situs),
   * - Origin/Referer sehost dengan server (blokir session fixation lintas origin).
   * Token boleh dari body (kompatibilitas dashboard) ATAU cookie sesi yang ada.
   */
  fastify.post('/api/admin/auth/restore', async (request, reply) => {
    const csrf = checkStateChangingCsrf(request.headers as Record<string, any>);
    if (!csrf.ok) {
      return reply.status(403).send({ error: csrf.reason, code: csrf.code });
    }

    const body = (request.body || {}) as { token?: string };
    const cookieHeader = String(request.headers['cookie'] || '');
    const cookieToken =
      cookieHeader.match(/(?:^|;\s*)admin_session=([^;]+)/)?.[1] ||
      cookieHeader.match(/(?:^|;\s*)staff_session=([^;]+)/)?.[1] ||
      '';
    const token = (body.token || cookieToken || '').trim();
    if (!token) {
      return reply.status(400).send({ error: 'Token wajib diisi.' });
    }

    const isSecureRequest =
      request.protocol === 'https' ||
      String(request.headers['x-forwarded-proto'] || '')
        .split(',')[0]
        .trim() === 'https';

    // 1. Coba sebagai sesi admin
    const adminOutcome = await validateAdminSession(token);
    if (adminOutcome.status === 'unavailable') return sendSessionUnavailable(reply);
    if (adminOutcome.status === 'valid') {
      const adminSession = adminOutcome.session;
      const cookieValue = `admin_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${adminCookieMaxAgeSec()}${
        isSecureRequest ? '; Secure' : ''
      }`;
      reply.header('Set-Cookie', [
        cookieValue,
        'staff_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
      ]);
      return reply.status(200).send({
        success: true,
        message: 'Sesi admin dipulihkan.',
        user: {
          id: adminSession.id,
          email: getAdminEmail(),
          name: adminSession.adminIdentity,
          role: 'super_admin',
          tenantId: adminSession.tenantId || resolveSessionTenantId(request),
          copilotEnabled: isCopilotTenantAllowed(adminSession.tenantId || resolveSessionTenantId(request)),
        },
      });
    }

    // 2. Coba sebagai sesi staff
    let staffSession: StaffSessionWithStaff;
    try {
      staffSession = await StaffAuthService.validateSession(token);
    } catch (err) {
      if (err instanceof SessionStoreUnavailable) return sendSessionUnavailable(reply);
      throw err;
    }
    if (staffSession) {
      const cookieValue = `staff_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${
        isSecureRequest ? '; Secure' : ''
      }`;
      reply.header('Set-Cookie', [
        cookieValue,
        'admin_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
      ]);
      const staffRole = staffSession.staff.role;
      return reply.status(200).send({
        success: true,
        message: 'Sesi staff dipulihkan.',
        user: {
          id: staffSession.staff.id,
          name: staffSession.staff.name,
          phone: staffSession.staff.phone,
          role: staffRole === 'THERAPIST' ? 'therapist' : staffRole.toLowerCase(),
          tenantId: resolveSessionTenantId(request),
          copilotEnabled: isCopilotTenantAllowed(resolveSessionTenantId(request)),
        },
      });
    }

    return reply.status(401).send({ error: 'Sesi tidak valid atau telah kadaluarsa.' });
  });

  /**
   * POST /api/admin/auth/logout
   * Membersihkan sesi admin dan sesi staff serta cookies
   */
  fastify.post('/api/admin/auth/logout', async (request, reply) => {
    const cookieHeader = request.headers['cookie'] || '';
    const adminSessionCookie = cookieHeader.match(/admin_session=([^;]+)/)?.[1];
    const staffSessionCookie = cookieHeader.match(/staff_session=([^;]+)/)?.[1];
    if (adminSessionCookie) {
      await AdminSessionService.destroySession(adminSessionCookie);
    }
    if (staffSessionCookie) {
      await StaffAuthService.logout(staffSessionCookie);
    }

    reply.header('Set-Cookie', [
      'admin_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
      'staff_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
    ]);
    return reply.status(200).send({ success: true, message: 'Logout berhasil. Sesi dibersihkan.' });
  });

  /**
   * GET /api/admin/auth/me
   * Mengembalikan info profil session aktif (Super Admin atau Staff RBAC)
   * beserta identitas brand non-rahasia tenant (KNOWN #358 A-003 / K-2).
   */
  const resolveAuthBrand = async (tenantId: string): Promise<{ businessName: string; botDisplayName: string }> => {
    try {
      const b = await getBrandIdentityAsync(tenantId);
      return { businessName: b.businessName, botDisplayName: b.botDisplayName };
    } catch {
      return { businessName: 'Klinik', botDisplayName: 'Admin' };
    }
  };

  fastify.get('/api/admin/auth/me', async (request, reply) => {
    const cookieHeader = request.headers['cookie'] || '';
    const adminSessionCookie = cookieHeader.match(/admin_session=([^;]+)/)?.[1];
    const clientKey = request.headers['x-api-key'] as string;
    const adminKey = process.env.ADMIN_API_KEY;

    // 1a. Cek header X-API-KEY
    if (clientKey && adminKey && safeCompare(clientKey, adminKey)) {
      const identity = (request.headers['x-admin-identity'] || 'API Key Client') as string;
      const tenantId = resolveSessionTenantId(request);
      const brand = await resolveAuthBrand(tenantId);
      return reply.status(200).send({
        success: true,
        authenticated: true,
        adminIdentity: identity,
        brand,
        user: {
          id: 'admin-key',
          email: getAdminEmail(),
          name: identity,
          role: 'super_admin',
          tenantId,
          copilotEnabled: isCopilotTenantAllowed(tenantId),
        },
      });
    }

    // 1b. Cek adminIdentity jika sudah dipasang oleh hook
    if ((request as any).adminIdentity) {
      const tenantId = resolveSessionTenantId(request);
      const brand = await resolveAuthBrand(tenantId);
      return reply.status(200).send({
        success: true,
        authenticated: true,
        adminIdentity: (request as any).adminIdentity,
        brand,
        user: {
          id: 'admin-session',
          email: getAdminEmail(),
          name: (request as any).adminIdentity || 'Super Admin',
          role: 'super_admin',
          tenantId,
          copilotEnabled: isCopilotTenantAllowed(tenantId),
        },
      });
    }

    // 1c. Cek cookie admin_session
    if (adminSessionCookie) {
      const outcome = await validateAdminSession(adminSessionCookie);
      if (outcome.status === 'unavailable') return sendSessionUnavailable(reply);
      if (outcome.status === 'valid') {
        const session = outcome.session;
        const tenantId = resolveSessionTenantId(request);
        const brand = await resolveAuthBrand(tenantId);
        return reply.status(200).send({
          success: true,
          authenticated: true,
          adminIdentity: session.adminIdentity,
          brand,
          user: {
            id: session.id,
            email: getAdminEmail(),
            name: session.adminIdentity,
            role: 'super_admin',
            tenantId,
            copilotEnabled: isCopilotTenantAllowed(tenantId),
          },
        });
      }
    }

    // 2. Cek sesi staff dari cookie
    const staffCookie = cookieHeader.match(/staff_session=([^;]+)/)?.[1];
    if (staffCookie) {
      let session: StaffSessionWithStaff;
      try {
        session = await StaffAuthService.validateSession(staffCookie);
      } catch (err) {
        if (err instanceof SessionStoreUnavailable) return sendSessionUnavailable(reply);
        throw err;
      }
      if (session) {
        const staffRole = session.staff.role;
        const role =
          staffRole === 'THERAPIST' ? 'therapist' : staffRole.toLowerCase();
        const tenantId = session.staff.tenant_id || resolveSessionTenantId(request);
        const brand = await resolveAuthBrand(tenantId);
        return reply.status(200).send({
          success: true,
          authenticated: true,
          adminIdentity: session.staff.name,
          brand,
          user: {
            id: session.staff.id,
            name: session.staff.name,
            phone: session.staff.phone,
            role,
            tenantId,
            copilotEnabled: isCopilotTenantAllowed(tenantId),
          },
        });
      }
    }

    return reply.status(401).send({ error: 'Not authenticated' });
  });
}
