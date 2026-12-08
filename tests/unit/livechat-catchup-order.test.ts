import { describe, it, expect, beforeEach, vi } from 'vitest';
import { prisma } from '../../src/db/client';
import { customerService } from '../../src/services/customer.service';
import { conversationService } from '../../src/services/conversation.service';
import { messageService } from '../../src/services/message.service';
import {
  mergeThreadMessagesChronologically,
  mergeConversationPreview,
} from '../../packages/admin-dashboard/src/utils/livechatThread';
import { extractProviderTimestampFromPayloadRaw } from '../../scripts/repair-stale-message-timestamps';

describe('LiveChat Catch-Up Ordering, Monotonicity & Backfill Extraction', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('messageService.logMessage updates last_message_at via monotonic tenant-scoped updateMany & never moves backwards in memory', async () => {
    const cust = await customerService.getOrCreateCustomer('6287815918787', 'Bunda Hida', 'default-tenant');
    const conv = await conversationService.getOrCreateConversation(cust.id, 'default-tenant');
    const updateManySpy = vi.spyOn(prisma.conversation, 'updateMany');

    const t1200 = new Date('2026-12-01T05:00:00.000Z'); // 12:00 WIB
    const t1400 = new Date('2026-12-01T07:00:00.000Z'); // 14:00 WIB
    const t1100 = new Date('2026-12-01T04:00:00.000Z'); // 11:00 WIB (catch-up lebih lama)

    // Pesan pertama: 12:00 WIB (lebih lama dari waktu pembuatan conv 'now')
    await messageService.logMessage({
      tenantId: 'default-tenant',
      conversationId: conv.id,
      direction: 'INBOUND',
      content: 'Pesan awal 12:00',
      waMessageId: `m1_${Date.now()}`,
      createdAt: t1200,
    });
    expect(updateManySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: conv.id,
          tenant_id: 'default-tenant',
        }),
        data: expect.objectContaining({
          last_message_at: t1200,
        }),
      })
    );
    expect(new Date(conv.last_message_at).getTime()).toBe(t1200.getTime());

    // Pesan kedua: 14:00 WIB → maju ke 14:00
    await messageService.logMessage({
      tenantId: 'default-tenant',
      conversationId: conv.id,
      direction: 'OUTBOUND',
      senderType: 'ADMIN',
      content: 'Balasan 14:00',
      waMessageId: `m2_${Date.now()}`,
      createdAt: t1400,
    });
    expect(new Date(conv.last_message_at).getTime()).toBe(t1400.getTime());

    // Pesan ketiga (catch-up terlambat): 11:00 WIB → last_message_at TIDAK boleh mundur!
    await messageService.logMessage({
      tenantId: 'default-tenant',
      conversationId: conv.id,
      direction: 'INBOUND',
      content: 'Catch-up 11:00',
      waMessageId: `m3_${Date.now()}`,
      createdAt: t1100,
      isHistorical: true,
    });
    expect(new Date(conv.last_message_at).getTime()).toBe(t1400.getTime());
  });

  it('conversationService.updateLastCustomerMessageAt uses monotonic guard and never moves backwards', async () => {
    const cust = await customerService.getOrCreateCustomer('6281232633345', 'Divya', 'default-tenant');
    const conv = await conversationService.getOrCreateConversation(cust.id, 'default-tenant');
    const updateManySpy = vi.spyOn(prisma.conversation, 'updateMany');

    const t1000 = new Date('2026-12-01T03:00:00.000Z');
    const t0900 = new Date('2026-12-01T02:00:00.000Z');

    await conversationService.updateLastCustomerMessageAt(conv.id, 'default-tenant', t1000);
    expect(new Date(conv.last_customer_message_at).getTime()).toBe(t1000.getTime());
    expect(updateManySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: conv.id,
          tenant_id: 'default-tenant',
          OR: [
            { last_customer_message_at: null },
            { last_customer_message_at: { lt: t1000 } },
          ],
        }),
        data: { last_customer_message_at: t1000 },
      })
    );

    // Pesan lebih tua masuk kemudian → in-memory tidak mundur
    await conversationService.updateLastCustomerMessageAt(conv.id, 'default-tenant', t0900);
    expect(new Date(conv.last_customer_message_at).getTime()).toBe(t1000.getTime());
  });

  it('Frontend mergeThreadMessagesChronologically inserts out-of-order SSE catch-up bubble at true chronological position', () => {
    const existing = [
      { id: 'm1', wa_message_id: 'w1', created_at: '2026-12-01T05:00:00.000Z', content: '12:00' },
      { id: 'm3', wa_message_id: 'w3', created_at: '2026-12-01T07:08:48.000Z', content: '14:08 outbound' },
    ];
    const catchUp = {
      id: 'm2',
      wa_message_id: 'w2',
      created_at: '2026-12-01T05:03:21.000Z',
      content: '12:03 catch-up',
    };

    const merged = mergeThreadMessagesChronologically([...existing, catchUp]);
    expect(merged.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);

    // Dedupe tetap bekerja jika pesan sama masuk ulang
    const mergedDup = mergeThreadMessagesChronologically([...merged, catchUp]);
    expect(mergedDup.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
  });

  it('Frontend mergeConversationPreview keeps lastMessageAt & lastMessages monotonic when older catch-up SSE arrives', () => {
    const chat = {
      lastMessageAt: '2026-12-01T07:08:48.000Z',
      lastMessages: [
        { id: 'm1', created_at: '2026-12-01T05:00:00.000Z', content: 'Halo' },
        { id: 'm3', created_at: '2026-12-01T07:08:48.000Z', content: 'Baik bunda' },
      ],
    };
    const olderCatchUp = {
      id: 'm2',
      created_at: '2026-12-01T05:03:21.000Z',
      content: 'Baik bu bidan tidak apa apa',
    };

    const res = mergeConversationPreview(chat, olderCatchUp, olderCatchUp.created_at);
    expect(res.isIncomingNewest).toBe(false);
    expect(res.lastMessageAt).toBe('2026-12-01T07:08:48.000Z');
    expect(res.lastMessages.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
  });

  it('extractProviderTimestampFromPayloadRaw parses WAHA seconds, ms, _data.t, WABA, and rejects invalid/future dates', () => {
    const sec = 1796101401; // 2026-12-01
    expect(extractProviderTimestampFromPayloadRaw({ timestamp: sec })?.getTime()).toBe(sec * 1000);
    expect(extractProviderTimestampFromPayloadRaw({ _data: { t: sec } })?.getTime()).toBe(sec * 1000);
    expect(extractProviderTimestampFromPayloadRaw({ timestamp: sec * 1000 })?.getTime()).toBe(sec * 1000);
    expect(
      extractProviderTimestampFromPayloadRaw({
        entry: [{ changes: [{ value: { messages: [{ timestamp: String(sec) }] } }] }],
      })?.getTime()
    ).toBe(sec * 1000);
    expect(extractProviderTimestampFromPayloadRaw({ timestamp: 0 })).toBeUndefined();
    expect(extractProviderTimestampFromPayloadRaw({ timestamp: 'invalid' })).toBeUndefined();
    expect(extractProviderTimestampFromPayloadRaw({ timestamp: Math.floor(Date.now() / 1000) + 86400 })).toBeUndefined();
  });
});
