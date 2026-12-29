import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { buildApp } from '../../src/app';
import { customerService } from '../../src/services/customer.service';
import { prisma } from '../../src/db/client';
import { queueService } from '../../src/services/queue.service';
import { FastifyInstance } from 'fastify';
import { seedAiScopeAll } from '../helpers/seed-ai-scope';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';

const ADMIN_KEY = 'test_admin_key_123';
const ADMIN_HEADERS = { 'x-api-key': ADMIN_KEY };

/**
 * Task: admin-dashboard membaca & men-toggle label WhatsApp (admin/hold)
 * via kolom DB Customer.is_admin_labeled / is_hold_labeled.
 * Cover: GET list memuat flag label, PATCH /api/admin/customers/:id/label
 * meng-update kolom DB (sumber kebenaran) + mirror ke WAHA (best-effort).
 */
describe('Admin Customer Label (DB-column) API', () => {
  let app: FastifyInstance;
  // 12 digit (4 prefix + 8 digit timestamp) → tidak terklasifikasi dummy/sandbox
  // oleh isDummyOrTestContact (panjang digit 8–16, tanpa keyword test).
  const phone = '6285' + String(Date.now()).slice(-8);
  let customerId: string;

  beforeAll(async () => {
    process.env.HUMANIZER_ENABLED = 'false';
    process.env.LLM_API_KEY = 'mock_llm_key';
    process.env.WAHA_API_KEY = 'my_waha_api_key_secret';
    process.env.ADMIN_API_KEY = ADMIN_KEY;
    process.env.ENABLE_LEGACY_LABEL_SCRAPE_TRIGGER = 'false';
    await seedAiScopeAll();
    app = buildApp();
    await app.ready();
    const customer = await customerService.getOrCreateCustomer(phone, 'Bunda Label API', DEFAULT_TENANT_ID);
    customerId = customer.id;
  });

  afterAll(async () => {
    await app.close();
    await queueService.close();
  });

  it('GET /api/admin/customers → memuat kolom isAdminLabeled/isHoldLabeled (default false)', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/admin/customers?search=${phone}`,
      headers: ADMIN_HEADERS,
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    const found = body.customers.find((c: any) => c.phone === phone);
    expect(found).toBeDefined();
    expect(found.isAdminLabeled).toBe(false);
    expect(found.isHoldLabeled).toBe(false);
  });

  it('PATCH :id/label { label: hold, enabled: true } → kolom DB true + zero WAHA label', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/admin/customers/${customerId}/label`,
      headers: ADMIN_HEADERS,
      payload: { label: 'hold', enabled: true },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.data.wahaSync).toBe('disabled');

    const refreshed = await customerService.getCustomerById(customerId, DEFAULT_TENANT_ID);
    expect(refreshed.is_hold_labeled).toBe(true);
  });

  it('PATCH :id/label { label: hold, enabled: false } → kolom DB false + zero WAHA label', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/admin/customers/${customerId}/label`,
      headers: ADMIN_HEADERS,
      payload: { label: 'hold', enabled: false },
    });
    expect(res.statusCode).toBe(200);

    const refreshed = await customerService.getCustomerById(customerId, DEFAULT_TENANT_ID);
    expect(refreshed.is_hold_labeled).toBe(false);
  });

  it('PATCH :id/label { label: admin, enabled: true } → kolom is_admin_labeled=true', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/admin/customers/${customerId}/label`,
      headers: ADMIN_HEADERS,
      payload: { label: 'admin', enabled: true },
    });
    expect(res.statusCode).toBe(200);

    const refreshed = await customerService.getCustomerById(customerId, DEFAULT_TENANT_ID);
    expect(refreshed.is_admin_labeled).toBe(true);
  });

  it('validasi: label tidak dikenal / enabled bukan boolean → 400', async () => {
    const badLabel = await app.inject({
      method: 'PATCH',
      url: `/api/admin/customers/${customerId}/label`,
      headers: ADMIN_HEADERS,
      payload: { label: 'spam', enabled: true },
    });
    expect(badLabel.statusCode).toBe(400);

    const badEnabled = await app.inject({
      method: 'PATCH',
      url: `/api/admin/customers/${customerId}/label`,
      headers: ADMIN_HEADERS,
      payload: { label: 'hold', enabled: 'yes' },
    });
    expect(badEnabled.statusCode).toBe(400);
  });

  it('customer tidak ditemukan → 404', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/admin/customers/00000000-0000-0000-0000-000000000000/label',
      headers: ADMIN_HEADERS,
      payload: { label: 'hold', enabled: true },
    });
    expect(res.statusCode).toBe(404);
  });

  it('[TC 07] Tenant Isolation → customer dari tenant lain tidak dapat di-patch label oleh admin tenant lain', async () => {
    const otherCustomer = await customerService.getOrCreateCustomer(`628999${Date.now()}`, 'Other Tenant Customer', 'other-tenant-id');
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/admin/customers/${otherCustomer.id}/label`,
      headers: ADMIN_HEADERS, // Admin default tenant
      payload: { label: 'hold', enabled: true },
    });
    // Customer milik tenant lain tidak ditemukan pada konteks default-tenant atau return 404
    expect([404, 403]).toContain(res.statusCode);
  });

  it('[TC 08] DB-only label update → DB tetap di-update tanpa依赖 WAHA (zero WAHA label)', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/admin/customers/${customerId}/label`,
      headers: ADMIN_HEADERS,
      payload: { label: 'hold', enabled: true },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.data.wahaSync).toBe('disabled');
    const refreshed = await customerService.getCustomerById(customerId, DEFAULT_TENANT_ID);
    expect(refreshed.is_hold_labeled).toBe(true);
  });

  it('[TC 09] Eksekusi paralel → memanggil API tambah & hapus label bersamaan tetap konsisten', async () => {
    const p1 = app.inject({
      method: 'PATCH',
      url: `/api/admin/customers/${customerId}/label`,
      headers: ADMIN_HEADERS,
      payload: { label: 'hold', enabled: true },
    });
    const p2 = app.inject({
      method: 'PATCH',
      url: `/api/admin/customers/${customerId}/label`,
      headers: ADMIN_HEADERS,
      payload: { label: 'hold', enabled: false },
    });
    const [res1, res2] = await Promise.all([p1, p2]);
    expect(res1.statusCode).toBe(200);
    expect(res2.statusCode).toBe(200);
    const refreshed = await customerService.getCustomerById(customerId, DEFAULT_TENANT_ID);
    expect(typeof refreshed.is_hold_labeled).toBe('boolean');
  });

  it('[TC 10] Case-insensitive label parameter → "HOLD" atau "Hold" diproses dengan benar', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/admin/customers/${customerId}/label`,
      headers: ADMIN_HEADERS,
      payload: { label: 'HOLD', enabled: true },
    });
    expect(res.statusCode).toBe(200);
    const refreshed = await customerService.getCustomerById(customerId, DEFAULT_TENANT_ID);
    expect(refreshed.is_hold_labeled).toBe(true);
  });

  it('PUT /api/admin/customers/:id/location → Admin dapat mengupdate patokan dan koordinat customer', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: `/api/admin/customers/${customerId}/location`,
      headers: ADMIN_HEADERS,
      payload: {
        landmark: 'Pagar abu-abu, seberang minimarket',
        lat: -7.3488,
        lng: 112.7516,
      },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.data.landmark).toBe('Pagar abu-abu, seberang minimarket');
    expect(body.data.lat).toBe(-7.3488);
    expect(body.data.lng).toBe(112.7516);
  });

  it('PUT location → dual-write tabel customer_addresses (anti split-brain REVISI-1 2.1a)', async () => {
    const upsertSpy = vi.spyOn((prisma as any).customerAddress, 'upsert').mockResolvedValue({ id: 'addr-dual' } as any);
    try {
      const res = await app.inject({
        method: 'PUT',
        url: `/api/admin/customers/${customerId}/location`,
        headers: ADMIN_HEADERS,
        payload: { landmark: 'Tes dual write', lat: -7.3499, lng: 112.7527 },
      });
      expect(res.statusCode).toBe(200);
      expect(upsertSpy).toHaveBeenCalled();
      // persistSavedAddresses meng-upsert SELURUH daftar (termasuk entri uji
      // sebelumnya utk customer yang sama) — cari panggilan milik PUT ini.
      const mine = upsertSpy.mock.calls
        .map((c) => (c?.[0] as any)?.create)
        .find((w) => w?.lat === -7.3499 && w?.lng === 112.7527);
      expect(mine).toBeDefined();
      expect(mine?.location_source).toBe('manual_staff');
    } finally {
      upsertSpy.mockRestore();
    }
  });
});

