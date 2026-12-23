import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { messageThreadService } from '../../src/services/message-thread.service';
import { memoryMessages } from '../../src/services/message-memory.store';
import { prisma } from '../../src/db/client';

/**
 * Fase 1 (ISU 4 / D1): resolusi `payload_raw.quoted_message.id` di seam baca
 * `message-thread.service` — kutipan WAHA yang hanya punya `wa_message_id`
 * harus terisi ID internal DB (satu query `in`, scoped tenant+conversation),
 * termasuk target di luar jendela halaman, dan focus-window harus
 * mengembalikan `focusResolvedMessageId` (DB & memori).
 *
 * DB di test offline (`tests/setup.ts`): `prisma.message.*` default reject.
 * Test jalur-DB memasang double sendiri via mockImplementation yang
 * membedakan query resolusi (`where.wa_message_id.in`) dari query halaman.
 */

const TENANT = 'tenant-quoted-jump';
const WAHA_FIXTURE = 'false_6281234567890@c.us_3EB0A1B2C3D4E5F6';
const BASE = Date.now() - 60 * 60 * 1000;
let seq = 0;
const freshConv = () => `conv-quoted-jump-${++seq}`;

const findMany = prisma.message.findMany as any;
const findFirst = prisma.message.findFirst as any;
const count = prisma.message.count as any;

const isResolutionCall = (args: any) =>
  Array.isArray(args?.where?.wa_message_id?.in);

function memMsg(
  conv: string,
  id: string,
  wa: string | null,
  createdMs: number,
  opts: { content?: string; payload_raw?: any } = {},
) {
  return {
    id,
    tenant_id: TENANT,
    conversation_id: conv,
    wa_message_id: wa,
    created_at: new Date(createdMs),
    content: opts.content || id,
    direction: 'INBOUND',
    sender_type: 'CUSTOMER',
    payload_raw: opts.payload_raw ?? {},
  } as any;
}

const seed = (row: any) => {
  memoryMessages.push(row);
  return row;
};

/** Query halaman DB reject (-> memori); query resolusi mengembalikan `found`. */
function mockMainRejectResolution(found: any[]) {
  findMany.mockReset();
  findMany.mockImplementation(async (args: any) => {
    if (isResolutionCall(args)) return found;
    throw new Error('Database offline');
  });
}

function mockAllReject() {
  findMany.mockReset();
  findMany.mockRejectedValue(new Error('Database offline'));
}

const resolutionCalls = () =>
  findMany.mock.calls.map((c: any[]) => c[0]).filter(isResolutionCall);

beforeEach(() => {
  findFirst.mockReset();
  findFirst.mockRejectedValue(new Error('Database offline'));
  count.mockReset();
  count.mockResolvedValue(0);
});

afterEach(() => {
  for (let i = memoryMessages.length - 1; i >= 0; i--) {
    if (String((memoryMessages[i] as any)?.conversation_id || '').startsWith('conv-quoted-jump-')) {
      memoryMessages.splice(i, 1);
    }
  }
  findMany.mockReset();
  findMany.mockRejectedValue(new Error('Database offline'));
  findFirst.mockReset();
  findFirst.mockRejectedValue(new Error('Database offline'));
  count.mockReset();
  count.mockRejectedValue(new Error('Database offline'));
  vi.restoreAllMocks();
});

describe('quoted-jump resolution (message-thread seam)', () => {
  it('(a) quote wa_message_id cocok -> id internal DB terisi, wa dipertahankan', async () => {
    const conv = freshConv();
    seed(memMsg(conv, 'msg-quoting-a', null, BASE + 2000, {
      payload_raw: { quoted_message: { wa_message_id: WAHA_FIXTURE, content: 'teks asli' } },
    }));
    mockMainRejectResolution([{ id: 'db-target-a', wa_message_id: WAHA_FIXTURE }]);

    const page = await messageThreadService.getRecentMessagesWithHasMore(conv, 50, TENANT);
    const quoting = page.messages.find((m) => m.id === 'msg-quoting-a');
    expect(quoting?.payload_raw?.quoted_message?.id).toBe('db-target-a');
    expect(quoting?.payload_raw?.quoted_message?.wa_message_id).toBe(WAHA_FIXTURE);

    const calls = resolutionCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0].where.tenant_id).toBe(TENANT);
    expect(calls[0].where.conversation_id).toBe(conv);
    expect(calls[0].where.wa_message_id.in).toEqual([WAHA_FIXTURE]);
  });

  it('(b) quote tidak cocok -> tetap tanpa id', async () => {
    const conv = freshConv();
    seed(memMsg(conv, 'msg-quoting-b', null, BASE + 2000, {
      payload_raw: { quoted_message: { wa_message_id: 'false_628999@c.us_3EB0TIDAKADA', content: 'x' } },
    }));
    mockMainRejectResolution([]);

    const page = await messageThreadService.getRecentMessagesWithHasMore(conv, 50, TENANT);
    const quoting = page.messages.find((m) => m.id === 'msg-quoting-b');
    expect(quoting).toBeDefined();
    expect(quoting?.payload_raw?.quoted_message?.id).toBeUndefined();
    expect(quoting?.payload_raw?.quoted_message?.wa_message_id).toBe('false_628999@c.us_3EB0TIDAKADA');
  });

  it('(c) quote sudah ada id -> tanpa query resolusi tambahan, id tidak ditimpa', async () => {
    const conv = freshConv();
    seed(memMsg(conv, 'msg-quoting-c', null, BASE + 2000, {
      payload_raw: { quoted_message: { id: 'existing-db-id', wa_message_id: WAHA_FIXTURE, content: 'x' } },
    }));
    mockMainRejectResolution([{ id: 'should-not-be-used', wa_message_id: WAHA_FIXTURE }]);

    const page = await messageThreadService.getRecentMessagesWithHasMore(conv, 50, TENANT);
    const quoting = page.messages.find((m) => m.id === 'msg-quoting-c');
    expect(quoting?.payload_raw?.quoted_message?.id).toBe('existing-db-id');
    expect(resolutionCalls()).toHaveLength(0);
  });

  it('(d) banyak kutipan -> tepat 1 query `in` ter-dedupe', async () => {
    const conv = freshConv();
    const wa1 = 'false_628111@c.us_3EB0SATU';
    const wa2 = 'true_628222@c.us_3EB0DUA';
    seed(memMsg(conv, 'msg-q1', null, BASE + 1000, { payload_raw: { quoted_message: { wa_message_id: wa1 } } }));
    seed(memMsg(conv, 'msg-q2', null, BASE + 2000, { payload_raw: { quoted_message: { wa_message_id: wa2 } } }));
    seed(memMsg(conv, 'msg-q3', null, BASE + 3000, { payload_raw: { quoted_message: { wa_message_id: wa1 } } }));
    mockMainRejectResolution([
      { id: 'db-wa1', wa_message_id: wa1 },
      { id: 'db-wa2', wa_message_id: wa2 },
    ]);

    const page = await messageThreadService.getRecentMessagesWithHasMore(conv, 50, TENANT);
    const byId = new Map(page.messages.map((m) => [m.id, m.payload_raw?.quoted_message?.id]));
    expect(byId.get('msg-q1')).toBe('db-wa1');
    expect(byId.get('msg-q2')).toBe('db-wa2');
    expect(byId.get('msg-q3')).toBe('db-wa1');

    const calls = resolutionCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0].where.wa_message_id.in).toEqual([wa1, wa2]);
  });

  it('(e) target lintas conversation -> tidak ter-resolve (query & memori scoped)', async () => {
    const conv = freshConv();
    const otherConv = 'conv-quoted-jump-lain';
    seed(memMsg(otherConv, 'msg-target-conv-lain', WAHA_FIXTURE, BASE + 1000));
    seed(memMsg(conv, 'msg-quoting-e', null, BASE + 2000, {
      payload_raw: { quoted_message: { wa_message_id: WAHA_FIXTURE, content: 'x' } },
    }));
    mockAllReject();

    const page = await messageThreadService.getRecentMessagesWithHasMore(conv, 50, TENANT);
    const quoting = page.messages.find((m) => m.id === 'msg-quoting-e');
    expect(quoting?.payload_raw?.quoted_message?.id).toBeUndefined();

    const calls = resolutionCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0].where.conversation_id).toBe(conv);
    // Bersihkan seed conversation lain (tidak ikut pola prefix cleanup sebagian).
    const idx = memoryMessages.findIndex((m: any) => m.id === 'msg-target-conv-lain');
    if (idx >= 0) memoryMessages.splice(idx, 1);
  });

  it('(f) prisma reject + tak ada di memori -> rows asli dikembalikan', async () => {
    const conv = freshConv();
    seed(memMsg(conv, 'msg-quoting-f', null, BASE + 2000, {
      payload_raw: { quoted_message: { wa_message_id: WAHA_FIXTURE, content: 'tetap tampil' } },
    }));
    mockAllReject();

    const page = await messageThreadService.getRecentMessagesWithHasMore(conv, 50, TENANT);
    const quoting = page.messages.find((m) => m.id === 'msg-quoting-f');
    expect(quoting).toBeDefined();
    expect(quoting?.payload_raw?.quoted_message?.id).toBeUndefined();
    expect(quoting?.payload_raw?.quoted_message?.wa_message_id).toBe(WAHA_FIXTURE);
    expect(quoting?.payload_raw?.quoted_message?.content).toBe('tetap tampil');
  });

  it('(g) fixture WAHA false_...@c.us_3EB0... dipertahankan persis + ter-resolve via memori saat DB reject', async () => {
    const conv = freshConv();
    seed(memMsg(conv, 'db-target-g', WAHA_FIXTURE, BASE + 1000));
    seed(memMsg(conv, 'msg-quoting-g', null, BASE + 2000, {
      payload_raw: { quoted_message: { wa_message_id: WAHA_FIXTURE, content: 'asli' } },
    }));
    mockAllReject();

    const page = await messageThreadService.getRecentMessagesWithHasMore(conv, 50, TENANT);
    const quoting = page.messages.find((m) => m.id === 'msg-quoting-g');
    expect(quoting?.payload_raw?.quoted_message?.wa_message_id).toBe('false_6281234567890@c.us_3EB0A1B2C3D4E5F6');
    expect(quoting?.payload_raw?.quoted_message?.id).toBe('db-target-g');
  });

  it('target di luar jendela 50 terbaru tetap ter-resolve (halaman normal, jalur memori)', async () => {
    const conv = freshConv();
    const waTarget = 'false_628777@c.us_3EB0JAUH';
    seed(memMsg(conv, 'msg-target-jauh', waTarget, BASE));
    for (let i = 1; i <= 56; i++) {
      seed(memMsg(conv, `msg-isi-${i}`, null, BASE + i * 1000, {
        payload_raw: i === 56 ? { quoted_message: { wa_message_id: waTarget, content: 'target jauh' } } : {},
      }));
    }
    mockAllReject();

    const page = await messageThreadService.getRecentMessagesWithHasMore(conv, 50, TENANT);
    expect(page.messages).toHaveLength(50);
    expect(page.messages.some((m) => m.id === 'msg-target-jauh')).toBe(false);
    const quoting = page.messages.find((m) => m.id === 'msg-isi-56');
    expect(quoting?.payload_raw?.quoted_message?.id).toBe('msg-target-jauh');
  });

  it('(h-DB) focus-window DB: focus wa_message_id -> focusResolvedMessageId = ID DB target', async () => {
    const conv = freshConv();
    const waTarget = 'false_628888@c.us_3EB0FOCUSDB';
    const target = memMsg(conv, 'db-target-h', waTarget, BASE + 3000);
    const prev1 = memMsg(conv, 'db-prev-1', null, BASE + 1000);
    const prev2 = memMsg(conv, 'db-prev-2', null, BASE + 2000);
    const next1 = memMsg(conv, 'db-next-1', null, BASE + 4000);
    const next2 = memMsg(conv, 'db-next-2', null, BASE + 5000);

    findFirst.mockReset();
    findFirst.mockResolvedValue(target);
    findMany.mockReset();
    findMany.mockImplementation(async (args: any) => {
      if (isResolutionCall(args)) return [];
      const or = args?.where?.OR || [];
      const hasLt = or.some((c: any) => c?.created_at?.lt || c?.created_at?.lte);
      if (hasLt) return [target, prev2, prev1]; // desc: target -> lama
      return [next1, next2]; // asc
    });
    count.mockReset();
    count.mockResolvedValue(0);

    const page = await messageThreadService.getRecentMessagesWithHasMore(conv, 20, TENANT, undefined, waTarget);
    expect(page.focusResolvedMessageId).toBe('db-target-h');
    expect(page.messages.some((m) => m.id === 'db-target-h')).toBe(true);
  });

  it('(h-memori) focus-window memori: target awal dari 60 pesan -> focusResolvedMessageId dikembalikan', async () => {
    const conv = freshConv();
    const waTarget = 'false_628999@c.us_3EB0FOCUSMEM';
    let targetId = '';
    for (let i = 0; i < 60; i++) {
      const id = `mem-h-${i}`;
      if (i === 5) targetId = id;
      seed(memMsg(conv, id, i === 5 ? waTarget : null, BASE + i * 1000));
    }
    mockAllReject();
    findFirst.mockReset();
    findFirst.mockRejectedValue(new Error('Database offline'));

    const page = await messageThreadService.getRecentMessagesWithHasMore(conv, 20, TENANT, undefined, waTarget);
    expect(page.focusResolvedMessageId).toBe(targetId);
    expect(page.messages.some((m) => m.id === targetId)).toBe(true);
    expect(page.messages.length).toBeLessThanOrEqual(21);
  });
});
