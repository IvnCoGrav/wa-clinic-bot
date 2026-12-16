import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { prisma } from '../../src/db/client';
import { wahaClient, WahaClient } from '../../src/integrations/waha/client';
import { whatsappProviderService } from '../../src/services/whatsapp-provider.service';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';
import { getWahaClientForTenant } from '../../src/integrations/whatsapp/factory';

// Fase 2: sync pin wajib memakai client WAHA per-tenant dari factory.
// Mock default mengembalikan singleton wahaClient agar test lama (spy pada
// wahaClient.pinChat) tetap berlaku; test tenant-scoped menimpa implementasi.
vi.mock('../../src/integrations/whatsapp/factory', async (importOriginal) => {
  const actual = await importOriginal<any>();
  const { wahaClient } = await import('../../src/integrations/waha/client');
  return {
    ...actual,
    getWahaClientForTenant: vi.fn(async () => wahaClient),
  };
});

/**
 * Sinkronisasi pin ke WhatsApp (#387, Fase 5).
 *
 * Kontrak yang dikunci:
 * 1. Flag tenant OFF → TIDAK memanggil WAHA sama sekali (pin tetap internal).
 * 2. Flag ON + nomor ditemukan + WAHA menerima → `ok`, chatId berformat JID.
 * 3. WAHA menolak / nomor tidak ditemukan / DB error → `failed` dengan alasan
 *    jujur — TIDAK PERNAH mengklaim sukses, TIDAK PERNAH melempar.
 * 4. Client mock stateful: pin tercatat di `mockPinnedChats`, unpin menghapus.
 */
describe('whatsappProviderService.syncPinToWhatsAppForConversation — kontrak jujur', () => {
  const tenantFind = prisma.tenant.findUnique as any;
  const convFind = prisma.conversation.findUnique as any;
  const origTenantFind = tenantFind;
  const origConvFind = convFind;

  beforeEach(() => {
    (prisma.tenant as any).findUnique = vi.fn();
    (prisma.conversation as any).findUnique = vi.fn();
    const factoryMock = getWahaClientForTenant as any;
    factoryMock.mockClear();
    factoryMock.mockImplementation(async () => wahaClient);
  });

  afterEach(() => {
    (prisma.tenant as any).findUnique = origTenantFind;
    (prisma.conversation as any).findUnique = origConvFind;
    vi.restoreAllMocks();
  });

  const mockTenant = (on: boolean) => {
    (prisma.tenant.findUnique as any).mockResolvedValue({ sync_pin_to_whatsapp: on });
  };
  const mockTenantProvider = (on: boolean, provider: string) => {
    (prisma.tenant.findUnique as any).mockResolvedValue({
      sync_pin_to_whatsapp: on,
      whatsapp_provider: provider,
    });
  };
  const mockConversation = (phone: string | null) => {
    (prisma.conversation.findUnique as any).mockResolvedValue(
      phone === null ? null : { customer: { phone } }
    );
  };

  it('flag ON + WAHA menerima → ok, chatId dibangun sebagai JID s.whatsapp.net', async () => {
    mockTenant(true);
    mockConversation('628123456789');
    const pinSpy = vi.spyOn(wahaClient, 'pinChat').mockResolvedValue(true);

    const result = await whatsappProviderService.syncPinToWhatsAppForConversation(DEFAULT_TENANT_ID, 'conv-1', true);

    expect(result).toEqual({ status: 'ok' });
    expect(pinSpy).toHaveBeenCalledWith('628123456789@s.whatsapp.net', true);
  });

  it('flag ON + unpin → memanggil pinChat dengan pin=false', async () => {
    mockTenant(true);
    mockConversation('628123456789');
    const pinSpy = vi.spyOn(wahaClient, 'pinChat').mockResolvedValue(true);

    const result = await whatsappProviderService.syncPinToWhatsAppForConversation(DEFAULT_TENANT_ID, 'conv-1', false);

    expect(result.status).toBe('ok');
    expect(pinSpy).toHaveBeenCalledWith('628123456789@s.whatsapp.net', false);
  });

  it('nomor yang sudah berformat JID dipakai apa adanya (tidak dobel suffix)', async () => {
    mockTenant(true);
    mockConversation('628123456789@s.whatsapp.net');
    const pinSpy = vi.spyOn(wahaClient, 'pinChat').mockResolvedValue(true);

    await whatsappProviderService.syncPinToWhatsAppForConversation(DEFAULT_TENANT_ID, 'conv-1', true);

    expect(pinSpy).toHaveBeenCalledWith('628123456789@s.whatsapp.net', true);
  });

  it('ADVERSARIAL LID: customer.phone @lid diteruskan apa adanya ke pinChat (tanpa suffix ganda)', async () => {
    mockTenant(true);
    mockConversation('65154721022180@lid');
    const pinSpy = vi.spyOn(wahaClient, 'pinChat').mockResolvedValue(true);

    const result = await whatsappProviderService.syncPinToWhatsAppForConversation(DEFAULT_TENANT_ID, 'conv-1', true);

    expect(result).toEqual({ status: 'ok' });
    expect(pinSpy).toHaveBeenCalledWith('65154721022180@lid', true);
    const calledWith = String(pinSpy.mock.calls[0][0]);
    expect(calledWith).not.toContain('@s.whatsapp.net');
    expect(calledWith).not.toContain('@lid@s.whatsapp.net');
    expect(calledWith).not.toContain('@lid@lid');
    // Kontrak service berhenti di sini: resolusi LID→index pin_v1 adalah
    // tanggung jawab overlay WAHA, BUKAN service aplikasi (tidak di-assert di sini).
  });

  it('ADVERSARIAL LID: unpin untuk customer.phone @lid juga diteruskan apa adanya (pin=false)', async () => {
    mockTenant(true);
    mockConversation('65154721022180@lid');
    const pinSpy = vi.spyOn(wahaClient, 'pinChat').mockResolvedValue(true);

    const result = await whatsappProviderService.syncPinToWhatsAppForConversation(DEFAULT_TENANT_ID, 'conv-1', false);

    expect(result.status).toBe('ok');
    expect(pinSpy).toHaveBeenCalledWith('65154721022180@lid', false);
  });

  it('ADVERSARIAL: customer.phone @c.us diteruskan apa adanya ke pinChat (dinormalisasi overlay WAHA)', async () => {
    mockTenant(true);
    mockConversation('6288235780925@c.us');
    const pinSpy = vi.spyOn(wahaClient, 'pinChat').mockResolvedValue(true);

    const result = await whatsappProviderService.syncPinToWhatsAppForConversation(DEFAULT_TENANT_ID, 'conv-1', false);

    expect(result.status).toBe('ok');
    expect(pinSpy).toHaveBeenCalledWith('6288235780925@c.us', false);
    const calledWith = String(pinSpy.mock.calls[0][0]);
    expect(calledWith).not.toContain('@c.us@s.whatsapp.net');
    expect(calledWith).not.toContain('@lid');
  });

  it('ADVERSARIAL: flag OFF → disabled dan WAHA TIDAK dipanggil sama sekali', async () => {
    mockTenant(false);
    const pinSpy = vi.spyOn(wahaClient, 'pinChat').mockResolvedValue(true);

    const result = await whatsappProviderService.syncPinToWhatsAppForConversation(DEFAULT_TENANT_ID, 'conv-1', true);

    expect(result).toEqual({ status: 'disabled' });
    expect(pinSpy).not.toHaveBeenCalled();
  });

  it('ADVERSARIAL: tenant tidak ditemukan → disabled (fail-safe ke internal saja)', async () => {
    (prisma.tenant.findUnique as any).mockResolvedValue(null);
    const pinSpy = vi.spyOn(wahaClient, 'pinChat').mockResolvedValue(true);

    const result = await whatsappProviderService.syncPinToWhatsAppForConversation(DEFAULT_TENANT_ID, 'conv-1', true);

    expect(result.status).toBe('disabled');
    expect(pinSpy).not.toHaveBeenCalled();
  });

  it('ADVERSARIAL: WAHA menolak (pinChat=false) → failed dengan alasan, bukan klaim sukses', async () => {
    mockTenant(true);
    mockConversation('628123456789');
    vi.spyOn(wahaClient, 'pinChat').mockResolvedValue(false);

    const result = await whatsappProviderService.syncPinToWhatsAppForConversation(DEFAULT_TENANT_ID, 'conv-1', true);

    expect(result.status).toBe('failed');
    expect(result.error).toContain('menolak');
  });

  it('ADVERSARIAL: WAHA melempar exception → failed jujur, bukan crash', async () => {
    mockTenant(true);
    mockConversation('628123456789');
    vi.spyOn(wahaClient, 'pinChat').mockRejectedValue(new Error('ECONNREFUSED 3001'));

    const result = await whatsappProviderService.syncPinToWhatsAppForConversation(DEFAULT_TENANT_ID, 'conv-1', true);

    expect(result.status).toBe('failed');
    expect(result.error).toContain('gagal');
    expect(result.error).toContain('ECONNREFUSED');
  });

  it('ADVERSARIAL: percakapan hilang → failed tanpa memanggil WAHA', async () => {
    mockTenant(true);
    mockConversation(null);
    const pinSpy = vi.spyOn(wahaClient, 'pinChat').mockResolvedValue(true);

    const result = await whatsappProviderService.syncPinToWhatsAppForConversation(DEFAULT_TENANT_ID, 'conv-hilang', true);

    expect(result.status).toBe('failed');
    expect(result.error).toContain('tidak ditemukan');
    expect(pinSpy).not.toHaveBeenCalled();
  });

  it('ADVERSARIAL: DB tenant error → failed jujur (bukan disabled yang menutupi masalah)', async () => {
    (prisma.tenant.findUnique as any).mockRejectedValue(new Error('Database offline'));
    const pinSpy = vi.spyOn(wahaClient, 'pinChat').mockResolvedValue(true);

    const result = await whatsappProviderService.syncPinToWhatsAppForConversation(DEFAULT_TENANT_ID, 'conv-1', true);

    expect(result.status).toBe('failed');
    expect(pinSpy).not.toHaveBeenCalled();
  });

  it('ADVERSARIAL Fase 2: provider WABA → disabled, factory & WAHA TIDAK dipanggil', async () => {
    mockTenantProvider(true, 'WABA');
    const pinSpy = vi.spyOn(wahaClient, 'pinChat').mockResolvedValue(true);

    const result = await whatsappProviderService.syncPinToWhatsAppForConversation(DEFAULT_TENANT_ID, 'conv-1', true);

    expect(result).toEqual({ status: 'disabled' });
    expect(pinSpy).not.toHaveBeenCalled();
    expect(getWahaClientForTenant).not.toHaveBeenCalled();
  });

  it('Fase 2: provider WAHA eksplisit tetap ok lewat client tenant', async () => {
    mockTenantProvider(true, 'WAHA');
    mockConversation('628123456789');
    const pinSpy = vi.spyOn(wahaClient, 'pinChat').mockResolvedValue(true);

    const result = await whatsappProviderService.syncPinToWhatsAppForConversation(DEFAULT_TENANT_ID, 'conv-1', true);

    expect(result.status).toBe('ok');
    expect(getWahaClientForTenant).toHaveBeenCalledWith(DEFAULT_TENANT_ID);
    expect(pinSpy).toHaveBeenCalledWith('628123456789@s.whatsapp.net', true);
  });

  it('Fase 2: client per-tenant dari factory dipakai (bukan singleton)', async () => {
    mockTenant(true);
    mockConversation('628123456789');
    const singletonPinSpy = vi.spyOn(wahaClient, 'pinChat').mockResolvedValue(true);
    const tenantClient = { pinChat: vi.fn().mockResolvedValue(true) };
    (getWahaClientForTenant as any).mockImplementation(async () => tenantClient);

    const result = await whatsappProviderService.syncPinToWhatsAppForConversation('tenant-khusus-123', 'conv-1', true);

    expect(result.status).toBe('ok');
    expect(getWahaClientForTenant).toHaveBeenCalledWith('tenant-khusus-123');
    expect(tenantClient.pinChat).toHaveBeenCalledWith('628123456789@s.whatsapp.net', true);
    expect(singletonPinSpy).not.toHaveBeenCalled();
  });

  it('ADVERSARIAL Fase 2: client tenant tanpa pinChat → failed jujur, bukan crash', async () => {
    mockTenant(true);
    mockConversation('628123456789');
    (getWahaClientForTenant as any).mockImplementation(async () => ({}));

    const result = await whatsappProviderService.syncPinToWhatsAppForConversation(DEFAULT_TENANT_ID, 'conv-1', true);

    expect(result.status).toBe('failed');
    expect(result.error).toContain('menolak');
  });
});

describe('WahaClient.pinChat (mode mock) — stateful', () => {
  beforeEach(() => {
    process.env.WAHA_MOCK = 'true';
  });

  it('pin mencatat chat, unpin menghapusnya', async () => {
    const client = new WahaClient({ session: 'pin-mock' });

    expect(await client.pinChat('628123456789@s.whatsapp.net', true)).toBe(true);
    expect(client.mockPinnedChats.size).toBe(1);
    expect([...client.mockPinnedChats][0]).toContain('628123456789');

    expect(await client.pinChat('628123456789@s.whatsapp.net', false)).toBe(true);
    expect(client.mockPinnedChats.size).toBe(0);
  });

  it('ADVERSARIAL: unpin chat yang tidak pernah di-pin tetap aman (false, tidak throw)', async () => {
    const client = new WahaClient({ session: 'pin-mock-2' });

    expect(await client.pinChat('628999000111@s.whatsapp.net', false)).toBe(true);
    expect(client.mockPinnedChats.size).toBe(0);
  });
});
