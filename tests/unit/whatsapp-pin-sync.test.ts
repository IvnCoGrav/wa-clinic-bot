import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { prisma } from '../../src/db/client';
import { wahaClient, WahaClient } from '../../src/integrations/waha/client';
import { whatsappProviderService } from '../../src/services/whatsapp-provider.service';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';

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
  });

  afterEach(() => {
    (prisma.tenant as any).findUnique = origTenantFind;
    (prisma.conversation as any).findUnique = origConvFind;
    vi.restoreAllMocks();
  });

  const mockTenant = (on: boolean) => {
    (prisma.tenant.findUnique as any).mockResolvedValue({ sync_pin_to_whatsapp: on });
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
