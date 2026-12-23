import { describe, it, expect, beforeEach, vi } from 'vitest';
import { wahaHistorySyncService } from '../../src/services/waha-history-sync.service';
import { wahaClient } from '../../src/integrations/waha/client';
import { customerService } from '../../src/services/customer.service';
import { conversationService } from '../../src/services/conversation.service';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';

// Override singleton WAHA client (mutasi langsung — metode di prototype, tidak di-spread).
const mockChats = vi.fn();
const mockMessages = vi.fn();
const mockPhoneFromLid = vi.fn();
const mockGetContact = vi.fn();
Object.assign(wahaClient, {
  getChats: mockChats,
  getMessages: mockMessages,
  getPhoneNumberFromLid: mockPhoneFromLid,
  getContact: mockGetContact,
});

function chat(id: string, name?: string) {
  return { id, name };
}
function msg(id: string, body: string, fromMe: boolean, timestamp: number) {
  return { id, body, fromMe, timestamp };
}

/**
 * WAHA asli menghormati limit/offset; mock test WAJIB meniru itu — bukan
 * mockResolvedValue statis yang mengembalikan daftar penuh tiap panggilan.
 * Page length lebih kecil dari limit memberi sinyal "halaman terakhir".
 */
function mockChatsPaging(allChats: Array<{ id: string; name?: string }>) {
  mockChats.mockImplementation(async (opts?: { limit?: number; offset?: number }) => {
    const limit = opts?.limit ?? 20;
    const offset = opts?.offset ?? 0;
    return allChats.slice(offset, offset + limit);
  });
}

describe('WahaHistorySyncService — backfill history WAHA', () => {
  beforeEach(() => {
    mockChats.mockReset();
    mockMessages.mockReset();
    mockPhoneFromLid.mockReset();
    mockGetContact.mockReset();
  });

  it('sync batch 50: upsert customer + conversation + messages, dedupe by wa_message_id', async () => {
    mockChatsPaging([
      chat('62812345678@c.us', 'Bunda Asli'),
      chat('628999999999@c.us', 'Bunda Dummy'), // sandbox → skip
      chat('62887654321@lid', 'Bunda Lid'),
      chat('62800000001@g.us', 'Grup Klinik'), // grup → skip
    ]);
    mockPhoneFromLid.mockResolvedValue('62887654321');
    mockMessages
      .mockResolvedValueOnce([
        msg('wa1', 'Halo dok', false, 1700000000),
        msg('wa2', 'Baik Bunda', true, 1700000060),
        msg('wa1', 'Halo dok (duplikat)', false, 1700000000), // id sama → dedupe
      ])
      .mockResolvedValueOnce([msg('wa3', 'Test', false, 1700000100)]);
    // Chat @lid ketiga (mockMessages ketiga) — tanpa pesan
    mockMessages.mockResolvedValue([]);

    const result = await wahaHistorySyncService.syncChats(50, 0, 100, DEFAULT_TENANT_ID);

    expect(result.success).toBe(true);
    expect(result.totalChats).toBe(4);
    // Chat asli + chat lid = 2 diproses; grup + sandbox = 2 skip
    expect(result.syncedChats).toBe(2);
    expect(result.skippedChats).toBe(2);
    // wa1 di-dedupe → pesan unik: wa1, wa2 (chat 1) + wa3 (chat 2)
    expect(result.syncedMessages).toBe(3);
    expect(result.nextOffset).toBe(4);
    expect(result.hasMore).toBe(false);

    // Verifikasi data tersimpan: customer asli ada, sandbox/grup tidak
    const cust = await customerService.getCustomerByPhone('62812345678', DEFAULT_TENANT_ID);
    expect(cust).toBeTruthy();
    expect(cust.is_sandbox_test).not.toBe(true);
    const convResult = await conversationService.listConversations(DEFAULT_TENANT_ID, 50, 0);
    const conversations = Array.isArray(convResult) ? convResult : convResult.items;
    expect(conversations.length).toBeGreaterThanOrEqual(2);
  });

  it('batch offset: hanya memproses slice offset..offset+limit dan hasMore benar', async () => {
    const allChats = Array.from({ length: 120 }, (_, i) => chat(`6281000000${String(i).padStart(3, '0')}@c.us`, `C ${i}`));
    mockChatsPaging(allChats);
    mockMessages.mockResolvedValue([msg('m1', 'halo', false, 1700000000)]);

    const page1 = await wahaHistorySyncService.syncChats(50, 0, 100, DEFAULT_TENANT_ID);
    expect(page1.syncedChats).toBe(50);
    expect(page1.nextOffset).toBe(50);
    expect(page1.hasMore).toBe(true);

    const page3 = await wahaHistorySyncService.syncChats(50, 100, 100, DEFAULT_TENANT_ID);
    expect(page3.syncedChats).toBe(20);
    expect(page3.nextOffset).toBe(120);
    expect(page3.hasMore).toBe(false);
  });

  it('WAHA error → return success=false tanpa crash', async () => {
    mockChats.mockRejectedValue(new Error('WAHA down'));
    const result = await wahaHistorySyncService.syncChats(50, 0, 100, DEFAULT_TENANT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toContain('WAHA down');
  });

  it('backfill nama customer dari pushname saat chat.name kosong (best-effort)', async () => {
    mockChatsPaging([chat('62855500001@c.us')]); // tanpa name
    mockMessages.mockResolvedValue([msg('wa9', 'Halo', false, 1700000000)]);
    mockGetContact.mockResolvedValue({ id: '62855500001@c.us', pushname: 'Bunda Rina' });

    const result = await wahaHistorySyncService.syncChats(50, 0, 100, DEFAULT_TENANT_ID);
    expect(result.syncedChats).toBe(1);
    expect(mockGetContact).toHaveBeenCalledWith('62855500001');

    const cust = await customerService.getCustomerByPhone('62855500001', DEFAULT_TENANT_ID);
    expect(cust?.name).toBe('Bunda Rina');
  });

  it('background sync membaca SELURUH halaman (>20) dan totalChats benar — insiden 2026-12-14', async () => {
    const tenant = 'test-bg-sync-pagination';
    // 201 chat → 2 halaman (200 + 1) bila paginasi benar; 20 bila cacat limit.
    const allChats = Array.from({ length: 201 }, (_, i) =>
      chat(`6281${String(80000000 + i)}@c.us`, `C ${i}`)
    );
    mockChatsPaging(allChats);
    mockMessages.mockResolvedValue([]); // tanpa pesan valid → semua skip, loop tetap cepat

    await wahaHistorySyncService.startBackgroundFullSync(50, tenant);

    let status = wahaHistorySyncService.getBackgroundSyncStatus(tenant);
    const deadline = Date.now() + 10000;
    while (status.isSyncing && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
      status = wahaHistorySyncService.getBackgroundSyncStatus(tenant);
    }

    expect(status.status).toBe('completed');
    expect(status.totalChats).toBe(201);
    expect(status.skippedChats).toBe(201);
    expect(status.syncedChats).toBe(0);
    expect(status.syncedMessages).toBe(0);
  });

  it('background sync gagal di tengah daftar chat → status failed, bukan completed palsu', async () => {
    const tenant = 'test-bg-sync-fail';
    const allChats = Array.from({ length: 450 }, (_, i) =>
      chat(`6281${String(81000000 + i)}@c.us`, `C ${i}`)
    );
    mockChats.mockImplementation(async (opts?: { limit?: number; offset?: number }) => {
      const limit = opts?.limit ?? 20;
      const offset = opts?.offset ?? 0;
      if (offset >= 200) throw new Error('WAHA down mid-page');
      return allChats.slice(offset, offset + limit);
    });
    mockMessages.mockResolvedValue([]);

    await wahaHistorySyncService.startBackgroundFullSync(50, tenant);

    let status = wahaHistorySyncService.getBackgroundSyncStatus(tenant);
    const deadline = Date.now() + 10000;
    while (status.isSyncing && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
      status = wahaHistorySyncService.getBackgroundSyncStatus(tenant);
    }

    expect(status.status).toBe('failed');
    expect(status.error).toContain('WAHA down mid-page');
    expect(status.isSyncing).toBe(false);
  });

  it('background sync menandai truncated=true bila paginasi mencapai cap (S5)', async () => {
    const tenant = 'test-bg-sync-truncated';
    const original = (wahaClient as any).getAllChatsWithMeta;
    (wahaClient as any).getAllChatsWithMeta = vi.fn().mockResolvedValue({
      chats: [
        { id: '62819990001@c.us', name: 'A' },
        { id: '62819990002@c.us', name: 'B' },
      ],
      truncated: true,
      maxChats: 2,
    });
    mockMessages.mockResolvedValue([]);

    await wahaHistorySyncService.startBackgroundFullSync(50, tenant);

    let status = wahaHistorySyncService.getBackgroundSyncStatus(tenant);
    const deadline = Date.now() + 10000;
    while (status.isSyncing && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
      status = wahaHistorySyncService.getBackgroundSyncStatus(tenant);
    }

    expect(status.status).toBe('completed');
    expect(status.truncated).toBe(true);
    expect(status.totalChats).toBe(2);

    // restore agar tidak bocor ke test lain
    if (original === undefined) delete (wahaClient as any).getAllChatsWithMeta;
    else (wahaClient as any).getAllChatsWithMeta = original;
  });

  it('foreground syncChats meneruskan truncated dari getAllChatsWithMeta (M-3)', async () => {
    const original = (wahaClient as any).getAllChatsWithMeta;
    (wahaClient as any).getAllChatsWithMeta = vi.fn().mockResolvedValue({
      chats: [
        { id: '62819990011@c.us', name: 'A' },
        { id: '62819990012@c.us', name: 'B' },
      ],
      truncated: true,
      maxChats: 2,
    });
    mockMessages.mockResolvedValue([]);

    const result = await wahaHistorySyncService.syncChats(50, 0, 100, DEFAULT_TENANT_ID);

    expect(result.success).toBe(true);
    expect(result.truncated).toBe(true);
    expect(result.totalChats).toBe(2);

    if (original === undefined) delete (wahaClient as any).getAllChatsWithMeta;
    else (wahaClient as any).getAllChatsWithMeta = original;
  });
});
