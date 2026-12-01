import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { buildApp } from '../../src/app';
import { prisma } from '../../src/db/client';
import { auditService } from '../../src/services/audit.service';
import { capiBreaker, capiService } from '../../src/services/capi.service';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';

describe('Fase 1 Security Hardening — send-event, internalFieldsToStrip, meta-manual-send', () => {
  const adminKey = 'test_admin_key_fase1_sec';
  const app = buildApp();

  beforeEach(() => {
    vi.restoreAllMocks();
    capiService.__clearCooldowns();
    process.env.ADMIN_API_KEY = adminKey;
    process.env.FB_PIXEL_ID = 'PIXEL_FASE1';
    process.env.FB_CAPI_ACCESS_TOKEN = 'EAA_TOKEN_FASE1';
  });

  afterEach(() => {
    delete process.env.FB_PIXEL_ID;
    delete process.env.FB_CAPI_ACCESS_TOKEN;
  });

  it('1. POST /api/admin/customers/:id/send-event pada customer organik TIDAK memalsukan traffic paid atau IP/UA admin', async () => {
    vi.mocked(prisma.customer.findFirst).mockResolvedValue({
      id: 'cust-org-1',
      phone: '628123450001',
      name: 'Bunda Organik',
      tenant_id: DEFAULT_TENANT_ID,
      adClick: null,
    } as any);
    vi.mocked(prisma.adClick.findFirst).mockResolvedValue(null);

    const execSpy = vi.spyOn(capiBreaker, 'execute').mockResolvedValue({
      status: 200,
      data: { events_received: 1, fbtrace_id: 'fbtrace_org_1' },
    } as any);
    const auditSpy = vi.spyOn(auditService, 'logAdminAction').mockResolvedValue(undefined as any);

    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/customers/cust-org-1/send-event',
      headers: {
        'x-api-key': adminKey,
        'x-tenant-id': DEFAULT_TENANT_ID,
        'user-agent': 'AdminBrowser/99.0',
      },
      remoteAddress: '114.124.205.12',
      payload: {
        eventName: 'Lead',
        eventTime: 1796000000,
      },
    });

    expect(res.statusCode).toBe(200);
    expect(execSpy).toHaveBeenCalledTimes(1);
    const sentEvent = execSpy.mock.calls[0][1].data[0];
    expect(sentEvent.custom_data.traffic_source).toBe('organic');
    expect(sentEvent.user_data.client_ip_address).toBeUndefined();
    expect(sentEvent.user_data.client_user_agent).toBeUndefined();
    expect(sentEvent.custom_data.triggered_by_admin).toBeUndefined();
    expect(sentEvent.custom_data.manual_trigger).toBeUndefined();

    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'MANUAL_SEND_META_EVENT',
        payload: expect.objectContaining({
          status: 'SUCCESS',
          metaPixelId: 'PIXEL_FASE1',
          event_id: expect.any(String),
          metaGraphApiResponse: expect.objectContaining({
            events_received: 1,
            fbtrace_id: 'fbtrace_org_1',
          }),
        }),
      })
    );
  });

  it('2. POST /api/admin/customers/:id/send-event pada customer dengan adClick tetap paid', async () => {
    vi.mocked(prisma.customer.findFirst).mockResolvedValue({
      id: 'cust-paid-1',
      phone: '628123450002',
      name: 'Bunda Paid',
      tenant_id: DEFAULT_TENANT_ID,
      adClick: {
        id: 'ac-1',
        trackingCode: 'ab',
        fbclid: 'FBCLID_XYZ',
        ipAddress: '180.244.10.5',
        userAgent: 'CustomerMobileSafari/17.0',
        landingUrl: 'https://kalababyspa.online/promo',
      },
    } as any);

    const execSpy = vi.spyOn(capiBreaker, 'execute').mockResolvedValue({
      status: 200,
      data: { events_received: 1, fbtrace_id: 'fbtrace_paid_1' },
    } as any);
    vi.spyOn(auditService, 'logAdminAction').mockResolvedValue(undefined as any);

    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/customers/cust-paid-1/send-event',
      headers: {
        'x-api-key': adminKey,
        'x-tenant-id': DEFAULT_TENANT_ID,
      },
      payload: { eventName: 'Lead' },
    });

    expect(res.statusCode).toBe(200);
    const sentEvent = execSpy.mock.calls[0][1].data[0];
    expect(sentEvent.custom_data.traffic_source).toBe('paid');
    // ParamBuilder menambahkan appendix signature pada IP (perilaku library Meta),
    // sehingga yang diuji adalah IP asli tetap terkirim utuh sebagai prefix.
    expect(sentEvent.user_data.client_ip_address).toContain('180.244.10.5');
    expect(sentEvent.user_data.client_user_agent).toBe('CustomerMobileSafari/17.0');
  });

  it('3. internalFieldsToStrip membuang seluruh field telemetri internal dari custom_data ke Meta', async () => {
    vi.mocked(prisma.customer.findFirst).mockRejectedValue(new Error('Database offline'));
    vi.mocked(prisma.adClick.findFirst).mockRejectedValue(new Error('Database offline'));
    const execSpy = vi.spyOn(capiBreaker, 'execute').mockResolvedValue({
      status: 200,
      data: { events_received: 1, fbtrace_id: 'trace-strip' },
    } as any);

    await capiService.sendCapiEvent({
      eventName: 'Contact',
      customer: { id: 'cust-strip', phone: '628123450003', name: 'Bunda Strip' },
      tenantId: DEFAULT_TENANT_ID,
      customData: {
        source: 'WHATSAPP_INBOUND_CTA',
        triggered_by_admin: 'admin@klinik.id',
        manual_trigger: true,
        fuzzyCampaign: 'camp_internal',
        ctwaClid: 'CLID_INTERNAL',
        trackingCode: 'ab',
        isPaidTouch: true,
        mql_threshold: 5,
        triggered_reason: 'MQL_BUBBLE_THRESHOLD_REACHED',
        reservationId: 'res-internal-1',
        purchaseOccurredAt: '2026-12-01T00:00:00.000Z',
      },
    });

    const cd = execSpy.mock.calls[0][1].data[0].custom_data;
    expect(cd.source).toBe('WHATSAPP_INBOUND_CTA');
    for (const forbidden of [
      'triggered_by_admin',
      'manual_trigger',
      'fuzzyCampaign',
      'ctwaClid',
      'trackingCode',
      'isPaidTouch',
      'mql_threshold',
      'triggered_reason',
      'reservationId',
      'purchaseOccurredAt',
    ]) {
      expect(cd[forbidden]).toBeUndefined();
    }
  });

  it('4. POST /api/admin/debug/meta-manual-send tidak mengembalikan sender.apiKey dan menyaring IP pada AuditLog', async () => {
    vi.mocked(prisma.customer.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.tenant.findUnique).mockResolvedValue(null);
    vi.spyOn(capiBreaker, 'execute').mockResolvedValue({
      status: 200,
      data: { events_received: 1, fbtrace_id: 'trace-manual' },
    } as any);
    const auditSpy = vi.spyOn(auditService, 'logAdminAction').mockResolvedValue(undefined as any);

    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/debug/meta-manual-send',
      headers: {
        'x-api-key': adminKey,
        'x-tenant-id': DEFAULT_TENANT_ID,
      },
      remoteAddress: '114.124.205.55',
      payload: {
        phone: '081234567890',
        name: 'Bunda Test Manual',
        eventName: 'Contact',
      },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.data.sender.apiKey).toBeUndefined();
    expect(JSON.stringify(body.data)).not.toContain(adminKey);

    const loggedPayload = auditSpy.mock.calls[0][0].payload;
    expect(loggedPayload.sender.ipAddress).toBe('[REDACTED_IP]');
    expect(loggedPayload.sender.apiKey).toBe('[REDACTED]');
    expect(loggedPayload.customer.phone).not.toBe('081234567890');
  });
});
