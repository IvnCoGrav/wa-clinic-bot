import { describe, it, expect, beforeEach, vi } from 'vitest';
import { buildApp } from '../../src/app';
import { prisma } from '../../src/db/client';

describe('CAPI Queue — Lead moderation & effective_event_id (Fase 3)', () => {
  const app = buildApp();
  const tenantId = 'default-tenant';

  const tenantRow = {
    id: tenantId,
    landing_domain: 'contoh.test',
    waba_business_account_id: null,
    settings: { capiMatchingGeo: { state: 'jawa timur', country: 'id' } },
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    process.env.ADMIN_API_KEY = 'test_admin_key_queue_f3';
    vi.mocked(prisma.tenant.findUnique).mockResolvedValue(tenantRow as any);
    vi.mocked(prisma.auditLog.findMany).mockResolvedValue([] as any);
    vi.mocked(prisma.customer.findMany).mockResolvedValue([] as any);
  });

  it('1. Lead yang terakhir UNREJECT kembali muncul sebagai pending', async () => {
    const now = Date.now();
    vi.mocked(prisma.auditLog.findMany).mockResolvedValue([
      { target_id: 'cust-lead-1', action: 'UNREJECT_MQL_LEAD_OUTLIER', created_at: new Date(now) },
      { target_id: 'cust-lead-1', action: 'MQL_LEAD_EVENT_REJECTED', created_at: new Date(now - 60_000) },
    ] as any);
    vi.mocked(prisma.customer.findMany).mockResolvedValue([
      {
        id: 'cust-lead-1',
        name: 'Bunda Lead',
        phone: '628123450099',
        mql_bubble_count: 6,
        mql_triggered_at: new Date(now - 3600_000),
        created_at: new Date(now - 7200_000),
        is_sandbox_test: false,
        adClick: null,
        distance_km: null,
      },
    ] as any);
    vi.mocked(prisma.reservation.findMany).mockResolvedValue([] as any);

    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/capi-queue?status=pending',
      headers: { 'x-api-key': 'test_admin_key_queue_f3', 'x-tenant-id': tenantId },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    const lead = body.data.find((d: any) => d.id === 'lead_cust-lead-1');
    expect(lead).toBeDefined();
    expect(lead.purchase_review_status).toBe('pending');
    expect(lead.effective_event_id).toBeTruthy();
  });

  it('2. Filter approved/ignored_outlier tidak menampilkan lead pending', async () => {
    vi.mocked(prisma.auditLog.findMany).mockResolvedValue([
      { target_id: 'cust-lead-2', action: 'UNREJECT_MQL_LEAD_OUTLIER', created_at: new Date() },
      { target_id: 'cust-lead-2', action: 'MQL_LEAD_EVENT_REJECTED', created_at: new Date(Date.now() - 60_000) },
    ] as any);
    vi.mocked(prisma.reservation.findMany).mockResolvedValue([] as any);

    for (const status of ['approved', 'ignored_outlier']) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/admin/capi-queue?status=${status}`,
        headers: { 'x-api-key': 'test_admin_key_queue_f3', 'x-tenant-id': tenantId },
      });
      const body = JSON.parse(res.body);
      expect(body.data.some((d: any) => d.id === 'lead_cust-lead-2')).toBe(false);
    }
  });

  it('3. DTO reservasi memuat effective_event_id deterministik dan matching_geo tenant', async () => {
    const reservation = {
      id: 'res-abc',
      tenant_id: tenantId,
      status: 'completed',
      treatment_detail: 'Pijat Bayi',
      raw_text: 'Treatment = 150000',
      booking_date: new Date(),
      created_at: new Date(),
      purchase_occurred_at: new Date(),
      purchase_event_sent_at: null,
      purchase_event_id: null,
      purchase_review_status: 'pending',
      purchase_value: 150000,
      series_id: null,
      session_number: null,
      customer: {
        id: 'cust-3',
        name: 'Bunda Tiga',
        phone: '628123450003',
        kota: 'Surabaya',
        kecamatan: 'Waru',
        kelurahan: null,
        zipcode: '61256',
        adClick: null,
        children: [],
        is_sandbox_test: false,
      },
    };

    vi.mocked(prisma.reservation.findMany)
      .mockResolvedValueOnce([reservation] as any) // visibleRows
      .mockResolvedValueOnce([] as any); // confirmedRows

    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/capi-queue',
      headers: { 'x-api-key': 'test_admin_key_queue_f3', 'x-tenant-id': tenantId },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    const item = body.data.find((d: any) => d.id === 'res-abc');
    expect(item).toBeDefined();
    expect(item.effective_event_id).toBe(`pur_${tenantId}_res-abc`);
    expect(item.matching_geo).toEqual({ state: 'jawa timur', country: 'id' });

    // Query wajib memfilter sesi non-anchor & status not_applicable.
    const firstWhere = vi.mocked(prisma.reservation.findMany).mock.calls[0][0]?.where as any;
    expect(firstWhere.purchase_review_status).toEqual({ not: 'not_applicable' });
  });

  it('4. Nilai Sesi 1 paket berseri memakai GROSS ReservationSeries', async () => {
    const reservation = {
      id: 'res-series-1',
      tenant_id: tenantId,
      status: 'confirmed',
      treatment_detail: 'Paket 3 Sesi',
      raw_text: '[Admin Series] Paket 3 Sesi - Sesi 1/3',
      booking_date: new Date(),
      created_at: new Date(),
      purchase_occurred_at: new Date(),
      purchase_event_sent_at: null,
      purchase_event_id: null,
      purchase_review_status: 'pending',
      purchase_value: 300000,
      series_id: 'series-1',
      session_number: 1,
      customer: {
        id: 'cust-4',
        name: 'Bunda Empat',
        phone: '628123450004',
        kota: 'Surabaya',
        kecamatan: 'Waru',
        kelurahan: null,
        zipcode: '61256',
        adClick: null,
        children: [],
        is_sandbox_test: false,
      },
    };

    vi.mocked(prisma.reservation.findMany)
      .mockResolvedValueOnce([reservation] as any)
      .mockResolvedValueOnce([] as any);
    (prisma as any).reservationSeries = {
      findMany: vi.fn().mockResolvedValue([{ id: 'series-1', purchase_value: 900000 }]),
      findUnique: vi.fn().mockResolvedValue({ purchase_value: 900000 }),
    };

    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/capi-queue',
      headers: { 'x-api-key': 'test_admin_key_queue_f3', 'x-tenant-id': tenantId },
    });

    const body = JSON.parse(res.body);
    const item = body.data.find((d: any) => d.id === 'res-series-1');
    expect(item).toBeDefined();
    expect(item.value).toBe(900000);
  });
});
