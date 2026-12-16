import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DEFAULT_TENANT_ID } from '../config/tenant';
import { prisma } from '../db/client';
import { logBestEffortError } from '../utils/safe-catch';
import { loyaltyService } from '../services/loyalty.service';
import { applyLandingSecurityHeaders, injectScriptNonce } from './landing.route';

/**
 * [AG] Rate limiter ringan per-IP untuk endpoint publik /loyalty & /api/public/loyalty.
 * Mencegah enumerasi nomor HP massal sambil tetap ramah untuk akses customer normal.
 */
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 30;
const ipHits = new Map<string, { count: number; resetAt: number }>();

function checkPublicLoyaltyRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = ipHits.get(ip);
  if (!entry || entry.resetAt <= now) {
    if (ipHits.size > 5000) ipHits.clear();
    ipHits.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }
  entry.count += 1;
  return entry.count <= RATE_LIMIT_MAX_REQUESTS;
}

function maskPhoneForLog(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length <= 4) return '****';
  return `${digits.slice(0, 4)}****${digits.slice(-2)}`;
}

async function resolveTenantIdFromSlugOrHost(
  request: FastifyRequest,
  tenantSlug?: string
): Promise<string> {
  if (tenantSlug) {
    try {
      const tenant = await (prisma as any).tenant?.findFirst?.({
        where: {
          OR: [{ id: tenantSlug }, { slug: tenantSlug }],
        },
        select: { id: true },
      });
      if (tenant?.id) return tenant.id;
    } catch (err) {
      logBestEffortError('loyalty.best_effort', err);
      // Fallback ke default tenant
    }
    return tenantSlug;
  }

  const host = String(request.headers.host || '').split(':')[0].toLowerCase();
  if (host && host !== 'localhost' && host !== '127.0.0.1') {
    try {
      const tenant = await (prisma as any).tenant?.findFirst?.({
        where: { custom_domain: host },
        select: { id: true },
      });
      if (tenant?.id) return tenant.id;
    } catch (err) {
      logBestEffortError('loyalty.best_effort', err);
      // Fallback ke default tenant
    }
  }
  return DEFAULT_TENANT_ID;
}

function applyPublicLoyaltyHeaders(reply: FastifyReply, nonce?: string): void {
  applyLandingSecurityHeaders(reply, nonce);
  reply.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  reply.header('Pragma', 'no-cache');
  reply.header('X-Robots-Tag', 'noindex, nofollow');
}

function renderLoyaltyHtml(reply: FastifyReply, request: FastifyRequest): FastifyReply {
  if (!checkPublicLoyaltyRateLimit(request.ip || 'unknown')) {
    return reply.status(429).send('Terlalu banyak permintaan. Silakan coba lagi dalam 1 menit.');
  }
  const htmlPath = path.join(__dirname, '../landing/public/loyalty.html');
  if (!fs.existsSync(htmlPath)) {
    return reply.status(404).send('Halaman loyalty belum tersedia.');
  }
  const nonce = crypto.randomBytes(16).toString('base64');
  let html = fs.readFileSync(htmlPath, 'utf-8');
  html = injectScriptNonce(html, nonce);
  applyPublicLoyaltyHeaders(reply, nonce);
  return reply.type('text/html; charset=utf-8').send(html);
}

export async function loyaltyRoutes(fastify: FastifyInstance) {
  // HTML views (mobile-first tracking page)
  fastify.get('/loyalty', async (request, reply) => renderLoyaltyHtml(reply, request));
  fastify.get('/loyalty/:phone', async (request, reply) => renderLoyaltyHtml(reply, request));
  fastify.get('/loyalty/:tenantSlug/:phone', async (request, reply) => renderLoyaltyHtml(reply, request));

  // Public JSON API (single-tenant host resolution)
  fastify.get(
    '/api/public/loyalty/:phone',
    async (request: FastifyRequest<{ Params: { phone: string } }>, reply: FastifyReply) => {
      if (!checkPublicLoyaltyRateLimit(request.ip || 'unknown')) {
        return reply.status(429).send({
          success: false,
          code: 'RATE_LIMITED',
          message: 'Terlalu banyak permintaan. Silakan coba beberapa saat lagi.',
        });
      }
      applyPublicLoyaltyHeaders(reply);
      const tenantId = await resolveTenantIdFromSlugOrHost(request);
      request.log.info(
        { tenantId, phoneMasked: maskPhoneForLog(request.params.phone) },
        '[AG] Public loyalty lookup'
      );
      const result = await loyaltyService.getPublicLoyaltyByPhone(tenantId, request.params.phone);
      if (!result.ok) {
        const statusCode =
          result.code === 'DB_UNAVAILABLE'
            ? 503
            : result.code === 'INVALID_PHONE'
              ? 400
              : result.code === 'DISABLED'
                ? 403
                : 404;
        return reply.status(statusCode).send({
          success: false,
          code: result.code,
          message: result.message,
        });
      }
      return reply.status(200).send({ success: true, data: result.data });
    }
  );

  // Public JSON API (explicit multi-tenant slug)
  fastify.get(
    '/api/public/loyalty/:tenantSlug/:phone',
    async (
      request: FastifyRequest<{ Params: { tenantSlug: string; phone: string } }>,
      reply: FastifyReply
    ) => {
      if (!checkPublicLoyaltyRateLimit(request.ip || 'unknown')) {
        return reply.status(429).send({
          success: false,
          code: 'RATE_LIMITED',
          message: 'Terlalu banyak permintaan. Silakan coba beberapa saat lagi.',
        });
      }
      applyPublicLoyaltyHeaders(reply);
      const tenantId = await resolveTenantIdFromSlugOrHost(request, request.params.tenantSlug);
      request.log.info(
        { tenantId, phoneMasked: maskPhoneForLog(request.params.phone) },
        '[AG] Public loyalty lookup (tenantSlug)'
      );
      const result = await loyaltyService.getPublicLoyaltyByPhone(tenantId, request.params.phone);
      if (!result.ok) {
        const statusCode =
          result.code === 'DB_UNAVAILABLE'
            ? 503
            : result.code === 'INVALID_PHONE'
              ? 400
              : result.code === 'DISABLED'
                ? 403
                : 404;
        return reply.status(statusCode).send({
          success: false,
          code: result.code,
          message: result.message,
        });
      }
      return reply.status(200).send({ success: true, data: result.data });
    }
  );
}
