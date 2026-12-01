import { describe, it, expect, beforeEach, vi } from 'vitest';
import axios from 'axios';
import { buildApp } from '../../src/app';
import { capiService } from '../../src/services/capi.service';
import { resolveCanonicalLandingUrl } from '../../src/services/capi.helpers';
import { trustLandingUrlForCapi } from '../../src/utils/landing-url';

describe('Fase 4 — URL hygiene, isolasi config tenant, dan delivery truth test connection', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    process.env.ADMIN_API_KEY = 'test_admin_key_fase4';
  });

  describe('resolveCanonicalLandingUrl', () => {
    it('1. membuang makro {{...}} pada path/query dan tetap menghasilkan URL valid', () => {
      const path = resolveCanonicalLandingUrl('https://contoh.test/{{site_url}}', 'contoh.test');
      expect(path).toBeDefined();
      expect(path).not.toContain('{{');
      expect(() => new URL(path!)).not.toThrow();

      const query = resolveCanonicalLandingUrl(
        'https://contoh.test/promo?utm_source={{x}}&utm_campaign=promo-a',
        'contoh.test'
      );
      expect(query).toBe('https://contoh.test/promo?utm_campaign=promo-a');

      const mixed = resolveCanonicalLandingUrl(
        'https://contoh.test/promo?utm_source={{x}}&utm_campaign=promo-a',
        'contoh.test'
      );
      expect(mixed).not.toContain('utm_source');
    });

    it('2. menolak skema URL bersarang di path', () => {
      expect(
        resolveCanonicalLandingUrl('https://contoh.test/https://evil.example/x', 'contoh.test')
      ).toBeUndefined();
    });

    it('3. URL normal tidak diubah bentuknya', () => {
      expect(resolveCanonicalLandingUrl('https://contoh.test/promo?a=1', 'contoh.test')).toBe(
        'https://contoh.test/promo?a=1'
      );
    });

    it('4. trustLandingUrlForCapi menolak skema bersarang dan membersihkan makro', () => {
      expect(trustLandingUrlForCapi('https://evil.test/https://contoh.test/x', 'contoh.test')).toBe('');
      expect(trustLandingUrlForCapi('https://contoh.test/{{x}}', 'contoh.test')).toBe(
        'https://contoh.test/'
      );
    });
  });

  describe('GET /api/admin/capi-config — isolasi tenant', () => {
    const app = buildApp();

    it('5. tenant non-default TIDAK melaporkan source env walau env server terisi', async () => {
      process.env.FB_PIXEL_ID = 'ENV_PIXEL';
      process.env.FB_CAPI_ACCESS_TOKEN = 'ENV_TOKEN';

      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/capi-config',
        headers: { 'x-api-key': 'test_admin_key_fase4', 'x-tenant-id': 'tenant-b' },
      });

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.data.capiTokenSource).toBe('none');
    });

    it('6. default-tenant tetap boleh melaporkan env fallback (backward compat)', async () => {
      process.env.FB_PIXEL_ID = 'ENV_PIXEL';
      process.env.FB_CAPI_ACCESS_TOKEN = 'ENV_TOKEN';

      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/capi-config',
        headers: { 'x-api-key': 'test_admin_key_fase4' },
      });

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.data.capiTokenSource).toBe('env');
      expect(body.data.envPixelConfigured).toBe(true);
    });
  });

  describe('testCapiConnection — delivery truth tanpa memblokir kredensial valid', () => {
    it('7. HTTP 200 dengan events_received=0 ditandai belum terkonfirmasi tetapi tidak error', async () => {
      process.env.FB_PIXEL_ID = 'ENV_PIXEL';
      process.env.FB_CAPI_ACCESS_TOKEN = 'ENV_TOKEN';
      vi.spyOn(axios, 'post').mockResolvedValue({
        status: 200,
        data: { events_received: 0, fbtrace_id: 'trace-0' },
      } as any);

      const result = await capiService.testCapiConnection({
        tenantId: 'default-tenant',
        eventName: 'Lead',
      });

      expect(result.success).toBe(true);
      expect(result.eventsReceived).toBe(0);
      expect(result.deliveryConfirmed).toBe(false);
      expect(result.message).toContain('events_received=0');
    });

    it('8. HTTP 200 dengan events_received>0 ditandai terkonfirmasi', async () => {
      process.env.FB_PIXEL_ID = 'ENV_PIXEL';
      process.env.FB_CAPI_ACCESS_TOKEN = 'ENV_TOKEN';
      vi.spyOn(axios, 'post').mockResolvedValue({
        status: 200,
        data: { events_received: 1, fbtrace_id: 'trace-1' },
      } as any);

      const result = await capiService.testCapiConnection({
        tenantId: 'default-tenant',
        eventName: 'Lead',
      });

      expect(result.success).toBe(true);
      expect(result.eventsReceived).toBe(1);
      expect(result.deliveryConfirmed).toBe(true);
    });
  });
});
