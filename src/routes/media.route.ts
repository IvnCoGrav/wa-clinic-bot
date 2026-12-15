import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import fs from 'fs';
import path from 'path';
import { safeCompare } from '../utils/auth';
import { assertValidTenantId } from '../utils/tenant-id';
import { logBestEffortError } from '../utils/safe-catch';

/** Avatar inisial lokal — pengganti ui-avatars tanpa egress nama pelanggan. */
function renderInitialsAvatar(name?: string | null): Buffer {
  const safeName = String(name || 'Pelanggan').trim();
  const initials =
    safeName
      .split(/\s+/)
      .slice(0, 2)
      .map((word) => word.charAt(0).toUpperCase())
      .join('') || '?';
  const text = initials.replace(/[<>&"']/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256" role="img" aria-label="Avatar"><rect width="256" height="256" fill="#008069"/><text x="50%" y="50%" dominant-baseline="central" text-anchor="middle" font-family="Arial, sans-serif" font-size="96" font-weight="700" fill="#ffffff">${text}</text></svg>`;
  return Buffer.from(svg, 'utf8');
}

const MIME_MAP: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  // Audio (voice note WhatsApp = Ogg Opus .oga) + format audio/dokumen lain.
  oga: 'audio/ogg',
  ogg: 'audio/ogg',
  opus: 'audio/opus',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  mp4: 'video/mp4',
  pdf: 'application/pdf',
};

/**
 * MIME yang boleh diteruskan dari upstream ke browser. Selain ini, jatuh ke
 * MIME_MAP berbasis ekstensi (atau octet-stream) — mencegah media kiriman
 * WhatsApp dirender sebagai HTML di origin aplikasi.
 */
const ALLOWED_FILE_MIME = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'audio/ogg',
  'audio/opus',
  'audio/mpeg',
  'audio/mp4',
  'audio/wav',
  'video/mp4',
  'application/pdf',
  'application/octet-stream',
]);

// Folder outbound → publik (dibutuhkan Meta/WABA & WAHA utk mengambil file).
// Folder inbound → privat, hanya dapat diakses dashboard ber-login (via cookie admin_session / staff_session).
const SCOPE_IS_PRIVATE: Record<string, boolean> = {
  outbound: false,
  inbound: true,
  // Bukti pembayaran = dokumen finansial privat (nomor rekening/nominal).
  'payment-proofs': true,
};

/**
 * Validasi otentikasi media privat (inbound / WAHA proxy)
 */
interface MediaAuthorization {
  /** '*' = super admin / API key (lintas tenant). Selain itu = tenant milik sesi. */
  tenantId: string;
}

/**
 * AUDIT FASE 3 (K-03): otorisasi media mengembalikan TENANT pemilik sesi.
 * Sebelumnya hanya boolean → staf tenant A bisa membaca media tenant B.
 */
async function getMediaAuthorizedTenant(request: FastifyRequest): Promise<MediaAuthorization | null> {
  const cookieHeader = request.headers['cookie'] || '';
  const sessionCookie = cookieHeader.match(/admin_session=([^;]+)/)?.[1];
  const staffCookie = cookieHeader.match(/staff_session=([^;]+)/)?.[1];
  // D.3 (audit #199): DILARANG menerima kredensial via query string (?apiKey/
  // ?key/?token) — berisiko bocor ke access log/proxy/riwayat browser. Hanya
  // cookie sesi, header X-API-KEY, atau Authorization: Bearer yang diizinkan.
  const apiKey = (request.headers['x-api-key'] || request.headers['x-admin-api-key']) as string | undefined;
  const authHeader = request.headers['authorization'];

  const { AdminSessionService, SessionStoreUnavailable } = await import('../services/admin-session.service');
  // DB sesi tak tersedia → dianggap belum terotentikasi di lapis media (deny aman,
  // bukan 500). Media bukan jalur logout; fallback lain (staff/API key) tetap dicoba.
  const adminSession = async (t: string) => {
    try {
      return await AdminSessionService.validateSession(t);
    } catch (err) {
      if (err instanceof SessionStoreUnavailable) return null;
      throw err;
    }
  };
  const staffSession = async (t: string) => {
    try {
      const { StaffAuthService } = await import('../services/staff-auth.service');
      return await StaffAuthService.validateSession(t);
    } catch (err) {
      if (err instanceof SessionStoreUnavailable) return null;
      throw err;
    }
  };

  if (sessionCookie) {
    const admin = await adminSession(sessionCookie);
    if (admin) {
      // AdminSession historis tidak menyimpan tenant_id → super admin lintas tenant.
      return { tenantId: (admin as any).tenant_id || '*' };
    }
  }
  if (staffCookie) {
    const staff = await staffSession(staffCookie);
    if (staff) {
      const tenantId = (staff as any)?.staff?.tenant_id;
      // Fail-closed: sesi staff tanpa tenant tidak boleh membaca media tenant mana pun.
      return tenantId ? { tenantId } : null;
    }
  }
  const adminKey = process.env.ADMIN_API_KEY;
  if (apiKey && adminKey && safeCompare(apiKey, adminKey)) return { tenantId: '*' };
  if (authHeader && authHeader.startsWith('Bearer ') && adminKey && safeCompare(authHeader.slice(7), adminKey)) {
    return { tenantId: '*' };
  }
  return null;
}

/**
 * Memeriksa apakah sebuah IP address merupakan IP aman (bukan private, loopback, cloud metadata, link-local).
 */
export function isSafeIpAddress(ip: string): boolean {
  const clean = ip.toLowerCase().replace(/^\[|\]$/g, '').trim();
  if (
    clean === 'localhost' ||
    clean === '127.0.0.1' ||
    clean === '0.0.0.0' ||
    clean === '::1' ||
    clean === '::' ||
    clean === '169.254.169.254' ||
    /^10\./.test(clean) ||
    /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(clean) ||
    /^192\.168\./.test(clean) ||
    /^169\.254\./.test(clean) ||
    /^127\./.test(clean) ||
    /^0\./.test(clean) ||
    /^(fe[89ab]|fc00|fd00):/i.test(clean)
  ) {
    return false;
  }

  // Deteksi IPv4-mapped IPv6 (::ffff:127.0.0.1, ::ffff:10.0.0.1, dsb.)
  if (clean.includes('::ffff:')) {
    const parts = clean.split('::ffff:');
    const suffix = parts[parts.length - 1];
    if (suffix) {
      if (suffix.includes('.')) {
        return isSafeIpAddress(suffix);
      }
      return false; // Fail-closed untuk hex-mapped IPv6
    }
    return false;
  }

  return true;
}

/**
 * SSRF Guard untuk URL eksternal (memblokir internal IPs, private networks, cloud metadata, IPv4-mapped IPv6)
 */
export function isValidExternalUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const hostname = parsed.hostname.toLowerCase();
    const cleanHost = hostname.replace(/^\[|\]$/g, '');
    if (
      cleanHost.endsWith('.internal') ||
      cleanHost.endsWith('.local') ||
      cleanHost.endsWith('.onion') ||
      /^\d+$/.test(cleanHost) ||
      /^0x[0-9a-f]+$/i.test(cleanHost) ||
      !isSafeIpAddress(cleanHost)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Memvalidasi keamanan URL termasuk pemeriksaan DNS rebinding (resolusi IP sebelum fetch).
 */
export async function isSafeUrlForFetch(urlStr: string): Promise<boolean> {
  if (!isValidExternalUrl(urlStr)) return false;
  try {
    const parsed = new URL(urlStr);
    const cleanHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const net = await import('net');
    if (!net.isIP(cleanHost)) {
      const dns = await import('dns');
      const resolved = await dns.promises.lookup(cleanHost, { all: true });
      for (const entry of resolved) {
        if (!isSafeIpAddress(entry.address)) {
          return false;
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Helper untuk parsing Range header format `bytes=start-end`.
 * Mendukung `bytes=start-end`, `bytes=start-`, dan `bytes=-suffix`.
 * Mengembalikan:
 * - { start, end } jika rentang valid
 * - null jika tidak ada Range header
 * - 'INVALID' jika format salah atau di luar batas totalSize (respons 416)
 */
function parseRangeHeader(
  rangeHeader: string | undefined,
  totalSize: number
): { start: number; end: number } | null | 'INVALID' {
  if (!rangeHeader || !rangeHeader.startsWith('bytes=')) return null;
  const rawRange = rangeHeader.slice(6).trim();
  const match = rawRange.match(/^(\d*)-(\d*)$/);
  if (!match) return 'INVALID';
  const startStr = match[1];
  const endStr = match[2];

  if (!startStr && !endStr) return 'INVALID';

  let start: number;
  let end: number;

  if (startStr && endStr) {
    start = parseInt(startStr, 10);
    end = parseInt(endStr, 10);
  } else if (startStr && !endStr) {
    start = parseInt(startStr, 10);
    end = totalSize - 1;
  } else {
    // Suffix range: bytes=-500 (ambil 500 byte terakhir)
    const suffix = parseInt(endStr, 10);
    if (suffix <= 0) return 'INVALID';
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  }

  if (isNaN(start) || isNaN(end) || start < 0 || end < start || start >= totalSize) {
    return 'INVALID';
  }

  // Batasi end tidak boleh melebihi totalSize - 1
  end = Math.min(end, totalSize - 1);
  return { start, end };
}

export async function mediaRoutes(fastify: FastifyInstance) {
  const { mediaService } = await import('../services/media.service');

  fastify.get('/media/:scope/:tenant/:file', async (request: FastifyRequest<{
    Params: { scope: string; tenant: string; file: string };
  }>, reply: FastifyReply) => {
    const { scope, tenant, file } = request.params;

    if (!(scope in SCOPE_IS_PRIVATE)) {
      return reply.status(404).send({ error: 'Not Found' });
    }

    // Bukti pembayaran hanya boleh file UUID yang dibuat server (anti traversal/tebak nama).
    if (scope === 'payment-proofs' && !/^[a-f0-9]{32}\.(jpe?g|png|webp|gif|avif)$/i.test(file)) {
      return reply.status(404).send({ error: 'Not Found' });
    }

    // Folder inbound privat → verifikasi session admin/staff atau API key
    // + pastikan tenant pemanggil SAMA dengan tenant pada path (K-03).
    if (SCOPE_IS_PRIVATE[scope]) {
      const auth = await getMediaAuthorizedTenant(request);
      if (!auth) {
        return reply.status(401).send({ error: 'Unauthorized' });
      }
      if (auth.tenantId !== '*' && auth.tenantId !== tenant) {
        // 404 (bukan 403) agar keberadaan media tenant lain tidak terungkap.
        return reply.status(404).send({ error: 'Not Found' });
      }
    }

    const abs = mediaService.filePathFromRelativeUrl(`/media/${scope}/${tenant}/${file}`);
    let finalAbs: string = abs || '';
    let isFallback = false;
    if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      const fallbackAbs = mediaService.resolveThumbFallback(`/media/${scope}/${tenant}/${file}`);
      if (fallbackAbs) {
        finalAbs = fallbackAbs;
        isFallback = true;
      } else {
        return reply.status(404).send({ error: 'Not Found' });
      }
    }

    // K-03: cegah path traversal (termasuk `..\` di Windows) — hasil resolve
    // WAJIB berada di bawah MEDIA_ROOT.
    const mediaRoot = path.resolve(process.cwd(), 'storage', 'media');
    const resolvedFinal = path.resolve(finalAbs);
    if (resolvedFinal !== mediaRoot && !resolvedFinal.startsWith(mediaRoot + path.sep)) {
      return reply.status(404).send({ error: 'Not Found' });
    }
    finalAbs = resolvedFinal;

    const stat = fs.statSync(finalAbs);
    const totalSize = stat.size;
    const ext = (path.extname(finalAbs) || '').replace(/^\./, '').toLowerCase();
    const contentType = MIME_MAP[ext] || 'application/octet-stream';

    if (!SCOPE_IS_PRIVATE[scope]) {
      // Outbound dipakai WABA/Meta untuk mengambil gambar → boleh publik.
      reply.header('Access-Control-Allow-Origin', '*');
    }
    // Media inbound privat: jangan di-cache publik (proxy/browser bersama).
    reply.header('Cache-Control', SCOPE_IS_PRIVATE[scope] ? 'private, max-age=86400' : 'public, max-age=86400');
    if (isFallback) {
      reply.header('X-Media-Fallback', 'thumbnail');
      console.log(`[MEDIA FALLBACK] HD→thumb served: /media/${scope}/${tenant}/${file}`);
    }
    reply.header('Accept-Ranges', 'bytes');
    reply.type(contentType);

    const range = parseRangeHeader(request.headers.range, totalSize);
    if (range === 'INVALID') {
      reply.status(416);
      reply.type('application/json');
      reply.header('Content-Range', `bytes */${totalSize}`);
      return reply.send({ error: 'Range Not Satisfiable' });
    }

    if (range) {
      const { start, end } = range;
      const chunkSize = end - start + 1;
      reply.status(206);
      reply.header('Content-Range', `bytes ${start}-${end}/${totalSize}`);
      reply.header('Content-Length', chunkSize);
      if (request.method === 'HEAD') {
        return reply.send();
      }
      const stream = fs.createReadStream(finalAbs, { start, end });
      return reply.send(stream);
    }

    reply.header('Content-Length', totalSize);
    if (request.method === 'HEAD') {
      return reply.send();
    }
    const stream = fs.createReadStream(finalAbs);
    return reply.send(stream);
  });

  /**
   * GET /api/files/:session/:file
   * Proxy terautentikasi ke file store WAHA (SEC-02 Fix)
   * Hanya dapat diakses oleh user terautentikasi (admin/staff/API key).
   */
  fastify.get('/api/files/:session/:file', async (request: FastifyRequest<{
    Params: { session: string; file: string };
  }>, reply: FastifyReply) => {
    const auth = await getMediaAuthorizedTenant(request);
    if (!auth) {
      return reply.status(401).send({ error: 'Unauthorized: Authentication required to access WhatsApp files.' });
    }

    const { session, file } = request.params;
    // K-03: staf hanya boleh mengakses file dari session WAHA tenant-nya sendiri.
    if (auth.tenantId !== '*') {
      try {
        const { whatsappProviderService } = await import('../services/whatsapp-provider.service');
        const expectedSession = await whatsappProviderService.getSessionIdForTenant(auth.tenantId);
        if (expectedSession !== session) {
          return reply.status(404).send({ error: 'File tidak ditemukan di server WAHA' });
        }
      } catch {
        return reply.status(404).send({ error: 'File tidak ditemukan di server WAHA' });
      }
    }
    const { wahaClient } = await import('../integrations/waha/client');

    const result = await wahaClient.fetchFile(session, file);
    if (!result) {
      return reply.status(404).send({ error: 'File tidak ditemukan di server WAHA' });
    }

    const totalSize = result.data.length;
    const ext = (path.extname(file) || '').replace(/^\./, '').toLowerCase();
    const upstreamMime = String(result.contentType || '').split(';')[0].trim().toLowerCase();
    const fallbackMime = MIME_MAP[ext] || 'application/octet-stream';
    const contentType = ALLOWED_FILE_MIME.has(upstreamMime) ? upstreamMime : fallbackMime;
    const downloadName = path.basename(file).replace(/[\r\n"\\]/g, '_') || 'file';

    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}`);
    reply.header('Cache-Control', 'private, max-age=86400');
    reply.header('Accept-Ranges', 'bytes');
    reply.type(contentType);

    const range = parseRangeHeader(request.headers.range, totalSize);
    if (range === 'INVALID') {
      reply.status(416);
      reply.type('application/json');
      reply.header('Content-Range', `bytes */${totalSize}`);
      return reply.send({ error: 'Range Not Satisfiable' });
    }

    if (range) {
      const { start, end } = range;
      const chunkSize = end - start + 1;
      reply.status(206);
      reply.header('Content-Range', `bytes ${start}-${end}/${totalSize}`);
      reply.header('Content-Length', chunkSize);
      if (request.method === 'HEAD') {
        return reply.send();
      }
      const chunk = result.data.subarray(start, end + 1);
      return reply.send(chunk);
    }

    reply.header('Content-Length', totalSize);
    if (request.method === 'HEAD') {
      return reply.send();
    }
    return reply.send(result.data);
  });

  /**
   * GET /media/asset/:filename
   * Endpoint publik asset statis (misal gambar pricelist default) agar dapat dimuat di dashboard Live Chat.
   */
  fastify.get('/media/asset/:filename', async (request: FastifyRequest<{
    Params: { filename: string };
  }>, reply: FastifyReply) => {
    const { filename } = request.params;
    const sanitized = path.basename(filename);
    const ext = (path.extname(sanitized) || '').replace(/^\./, '').toLowerCase();
    if (!['jpg', 'jpeg', 'png', 'webp', 'gif', 'svg'].includes(ext)) {
      return reply.status(404).send({ error: 'Asset Not Found' });
    }
    const assetPath = path.join(process.cwd(), 'assets', sanitized);
    if (!fs.existsSync(assetPath) || !fs.statSync(assetPath).isFile()) {
      return reply.status(404).send({ error: 'Asset Not Found' });
    }
    reply.header('Access-Control-Allow-Origin', '*');
    reply.header('Cache-Control', 'public, max-age=86400');
    reply.type(MIME_MAP[ext] || 'image/jpeg');
    return reply.send(fs.createReadStream(assetPath));
  });

  /**
   * GET /media/avatar/:customerId
   * Foto profil customer — WAJIB sesi admin/staf dan terikat tenant.
   * Fallback avatar dibuat lokal (inisial) tanpa mengirim nama ke pihak ketiga.
   */
  fastify.get('/media/avatar/:customerId', async (request: FastifyRequest<{
    Params: { customerId: string };
  }>, reply: FastifyReply) => {
    const auth = await getMediaAuthorizedTenant(request);
    if (!auth) {
      return reply.status(401).send({ error: 'Unauthorized: Authentication required.' });
    }

    const rawParam = request.params.customerId.replace(/\.(jpg|jpeg|png|webp|svg)$/i, '');
    const rawId = path.basename(rawParam);
    const { customerService } = await import('../services/customer.service');
    const axios = (await import('axios')).default;

    let customer: any = null;
    try {
      customer =
        auth.tenantId === '*'
          ? await customerService.getCustomerByIdAnyTenant(rawId)
          : await customerService.getCustomerById(rawId, auth.tenantId);
    } catch {
      customer = null;
    }
    if (!customer) {
      return reply.status(404).send({ error: 'Not Found' });
    }

    let tenantFolder: string;
    try {
      tenantFolder = assertValidTenantId(customer.tenant_id || auth.tenantId);
    } catch {
      return reply.status(404).send({ error: 'Not Found' });
    }

    const avatarDir = path.join(process.cwd(), 'storage', 'media', 'avatars', tenantFolder);
    const resolvedDir = path.resolve(avatarDir);
    const localAvatarPath = path.resolve(avatarDir, `${rawId}.jpg`);
    if (!localAvatarPath.startsWith(resolvedDir + path.sep)) {
      return reply.status(404).send({ error: 'Not Found' });
    }

    // 1. Cache lokal (per tenant).
    if (fs.existsSync(localAvatarPath) && fs.statSync(localAvatarPath).isFile()) {
      reply.header('Cache-Control', 'private, max-age=86400');
      reply.type('image/jpeg');
      return reply.send(fs.createReadStream(localAvatarPath));
    }

    // 2. Unduh dari customer.profile_picture_url (SSRF protected).
    if (customer?.profile_picture_url && (await isSafeUrlForFetch(customer.profile_picture_url))) {
      try {
        const picRes = await axios.get(customer.profile_picture_url, {
          responseType: 'arraybuffer',
          timeout: 4000,
          maxContentLength: 2 * 1024 * 1024, // Max 2MB
          maxRedirects: 0,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          },
        });
        if (picRes.status === 200 && picRes.data && picRes.data.length > 0) {
          try {
            fs.mkdirSync(avatarDir, { recursive: true });
            fs.writeFileSync(localAvatarPath, Buffer.from(picRes.data));
          } catch (_scErr4) { logBestEffortError('media.best_effort', _scErr4); }
          reply.header('Cache-Control', 'private, max-age=86400');
          reply.type('image/jpeg');
          return reply.send(Buffer.from(picRes.data));
        }
      } catch (err: any) {
        console.warn(`[AVATAR PROXY] Failed to fetch profile picture for customer ${rawId}:`, err.message);
      }
    }

    // 3. Fallback lokal: inisial nama. TIDAK mengirim nama ke layanan pihak ketiga.
    reply.header('Cache-Control', 'private, max-age=300');
    reply.type('image/svg+xml');
    return reply.send(renderInitialsAvatar(customer?.name));
  });

  /**
   * GET /proof/:reservationId
   * Endpoint publik aman untuk menyajikan foto bukti pembayaran reservasi (misal tautan dari Google Sheets).
   * Hanya menyajikan file yang terdaftar sebagai Reservation.proof_url resmi di DB.
   */
  fastify.get('/proof/:reservationId', async (request: FastifyRequest<{
    Params: { reservationId: string };
  }>, reply: FastifyReply) => {
    const { reservationId } = request.params;
    if (!reservationId || reservationId.trim().length < 10) {
      return reply.status(400).send({ error: 'ID Reservasi tidak valid' });
    }

    const { prisma } = await import('../db/client');
    const reservation = await prisma.reservation.findUnique({
      where: { id: reservationId },
      select: { proof_url: true, tenant_id: true },
    }).catch(() => null);

    if (!reservation || !reservation.proof_url) {
      return reply.status(404).type('text/html').send('<h3>Bukti pembayaran belum tersedia untuk reservasi ini.</h3>');
    }

    let abs = mediaService.filePathFromRelativeUrl(reservation.proof_url);
    if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      const fallbackAbs = mediaService.resolveThumbFallback(reservation.proof_url);
      if (fallbackAbs) {
        abs = fallbackAbs;
      } else {
        return reply.status(404).send({ error: 'File bukti pembayaran tidak ditemukan di server' });
      }
    }

    const mediaRoot = path.resolve(process.cwd(), 'storage', 'media');
    const resolvedFinal = path.resolve(abs);
    if (resolvedFinal !== mediaRoot && !resolvedFinal.startsWith(mediaRoot + path.sep)) {
      return reply.status(404).send({ error: 'File bukti pembayaran tidak valid' });
    }
    abs = resolvedFinal;

    const stat = fs.statSync(abs);
    const ext = (path.extname(abs) || '').replace(/^\./, '').toLowerCase();
    const contentType = MIME_MAP[ext] || 'image/jpeg';

    reply.header('Access-Control-Allow-Origin', '*');
    reply.header('Cache-Control', 'public, max-age=86400');
    reply.header('Content-Length', stat.size);
    reply.type(contentType);

    if (request.method === 'HEAD') {
      return reply.send();
    }

    const stream = fs.createReadStream(abs);
    return reply.send(stream);
  });
}
