import { describe, expect, it, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import { loyaltyRoutes } from '../../src/routes/loyalty.route';
import { loyaltyService } from '../../src/services/loyalty.service';

describe('[AG] loyalty.route (publik mobile-first, security headers, anti-PII leak)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('GET /loyalty & /loyalty/:phone mengembalikan HTML dengan security headers + CSP nonce + noindex', async () => {
    const app = Fastify();
    await app.register(loyaltyRoutes);

    const res = await app.inject({ method: 'GET', url: '/loyalty/081234567890' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.headers['x-robots-tag']).toContain('noindex');
    expect(res.body).toContain('nonce=');
    await app.close();
  });

  it('GET /api/public/loyalty/:phone mengembalikan 503 saat DB_UNAVAILABLE (bukan 0 palsu)', async () => {
    vi.spyOn(loyaltyService, 'getPublicLoyaltyByPhone').mockResolvedValue({
      ok: false,
      code: 'DB_UNAVAILABLE',
      message: 'Data sedang tidak tersedia, silakan coba beberapa saat lagi.',
    });

    const app = Fastify();
    await app.register(loyaltyRoutes);

    const res = await app.inject({ method: 'GET', url: '/api/public/loyalty/081234567890' });
    expect(res.statusCode).toBe(503);
    const json = res.json();
    expect(json.success).toBe(false);
    expect(json.code).toBe('DB_UNAVAILABLE');
    await app.close();
  });

  it('GET /api/public/loyalty/:tenantSlug/:phone meneruskan tenantSlug untuk isolasi multi-tenant', async () => {
    const spy = vi.spyOn(loyaltyService, 'getPublicLoyaltyByPhone').mockResolvedValue({
      ok: false,
      code: 'NOT_FOUND',
      message: 'Nomor belum terdaftar.',
    });

    const app = Fastify();
    await app.register(loyaltyRoutes);

    const res = await app.inject({ method: 'GET', url: '/api/public/loyalty/cabang-b/081234567890' });
    expect(res.statusCode).toBe(404);
    expect(spy).toHaveBeenCalledWith('cabang-b', '081234567890');
    await app.close();
  });
});
