import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { prisma } from '../../src/db/client';
import { conversationService, __seedMemoryConversationForTest } from '../../src/services/conversation.service';

// Fase 1 pin-reverse-sync: applyExternalPinState adalah gerbang CAS
// (compare-and-swap) tenant-scoped. Test DB offline men-mock Prisma reject,
// jadi di sini kita pasang fake store stateful yang menirukan semantik
// `updateMany WHERE ...` secara nyata (bukan sekadar mockResolvedValue
// konstanta): baris hanya berubah bila SELURUH expected cocok. Dengan begitu
// assertion membuktikan logika CAS itu sendiri, bukan lolos karena fallback.
describe('applyExternalPinState — CAS pin eksternal (Fase 1)', () => {
  const TENANT = 'default-tenant';
  const OTHER_TENANT = 'tenant-lain';
  const T0 = new Date('2026-01-01T00:00:00.000Z');
  const T1 = new Date('2026-06-01T00:00:00.000Z');
  const T2 = new Date('2026-07-01T00:00:00.000Z');

  type Row = {
    id: string;
    tenant_id: string;
    customer_id: string;
    is_pinned: boolean;
    pinned_at: Date | null;
    pin_state_changed_at: Date | null;
  };

  const eqVal = (a: any, b: any): boolean => {
    if (a === null || a === undefined) return b === null || b === undefined;
    if (b === null || b === undefined) return false;
    if (a instanceof Date || b instanceof Date) {
      return new Date(a).getTime() === new Date(b).getTime();
    }
    return a === b;
  };

  const matchesWhere = (row: Row, where: any): boolean =>
    Object.entries(where ?? {}).every(([k, v]) => eqVal((row as any)[k], v));

  function installFakePrisma(rows: Row[]) {
    let lastUpdateManyArgs: any = null;
    const updateManySpy = vi.spyOn(prisma.conversation as any, 'updateMany').mockImplementation(
      async (args: any) => {
        lastUpdateManyArgs = args;
        let count = 0;
        for (const row of rows) {
          if (matchesWhere(row, args?.where)) {
            Object.assign(row, args.data);
            count += 1;
          }
        }
        return { count };
      }
    );
    const findFirstSpy = vi.spyOn(prisma.conversation as any, 'findFirst').mockImplementation(
      async (args: any) => {
        const row = rows.find((r) => matchesWhere(r, args?.where));
        if (!row) return null;
        if (args?.select) {
          const picked: any = {};
          for (const k of Object.keys(args.select)) {
            if (args.select[k]) picked[k] = (row as any)[k];
          }
          return picked;
        }
        return { ...row };
      }
    );
    return { updateManySpy, findFirstSpy, getLastUpdateManyArgs: () => lastUpdateManyArgs };
  }

  const baseRow = (overrides: Partial<Row> = {}): Row => ({
    id: 'conv-pin-apply-1',
    tenant_id: TENANT,
    customer_id: 'cust-pin-apply-1',
    is_pinned: false,
    pinned_at: null,
    pin_state_changed_at: T0,
    ...overrides,
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('CAS cocok → updated, nilai target tersimpan, pin_state_changed_at terisi & memori tersinkron', async () => {
    const row = baseRow();
    const fake = installFakePrisma([row]);

    const res = await conversationService.applyExternalPinState(
      row.id,
      TENANT,
      { isPinned: true, pinnedAt: T1 },
      { isPinned: false, pinnedAt: null, pinStateChangedAt: T0 }
    );

    expect(res.outcome).toBe('updated');
    expect(res.conversation?.is_pinned).toBe(true);
    expect(new Date(res.conversation?.pinned_at).getTime()).toBe(T1.getTime());
    expect(res.conversation?.pin_state_changed_at).toBeInstanceOf(Date);
    expect(new Date(res.conversation?.pin_state_changed_at).getTime()).toBeGreaterThan(T0.getTime());
    // Store DB ikut berubah dan WHERE updateMany benar-benar membawa expected (CAS).
    expect(row.is_pinned).toBe(true);
    const where = fake.getLastUpdateManyArgs()?.where;
    expect(where).toMatchObject({ id: row.id, tenant_id: TENANT, is_pinned: false, pinned_at: null });
    expect(new Date(where.pin_state_changed_at).getTime()).toBe(T0.getTime());
    // Memory fallback store diselaraskan hanya setelah DB sukses.
    const mem = conversationService.getMemoryConversations().find((c: any) => c.id === row.id);
    expect(mem?.is_pinned).toBe(true);
  });

  it('ADVERSARIAL: expected basi (aksi user menyela antara baca & tulis) → conflict, data user tidak ditimpa', async () => {
    // Baris sudah berubah oleh user: pinned_at & changed_at berbeda dari expected basi.
    const row = baseRow({ is_pinned: true, pinned_at: T1, pin_state_changed_at: T2 });
    installFakePrisma([row]);

    const res = await conversationService.applyExternalPinState(
      row.id,
      TENANT,
      { isPinned: false, pinnedAt: null },
      { isPinned: false, pinnedAt: null, pinStateChangedAt: T0 }
    );

    expect(res.outcome).toBe('conflict');
    expect(res.conversation).toBeUndefined();
    expect(row.is_pinned).toBe(true);
    expect(new Date(row.pinned_at as Date).getTime()).toBe(T1.getTime());
    expect(new Date(row.pin_state_changed_at as Date).getTime()).toBe(T2.getTime());
  });

  it('ADVERSARIAL: dua apply berurutan dengan expected sama → kedua conflict, nilai pertama menang', async () => {
    const row = baseRow();
    installFakePrisma([row]);
    const expected = { isPinned: false, pinnedAt: null, pinStateChangedAt: T0 };

    const first = await conversationService.applyExternalPinState(
      row.id, TENANT, { isPinned: true, pinnedAt: T1 }, expected
    );
    expect(first.outcome).toBe('updated');

    const second = await conversationService.applyExternalPinState(
      row.id, TENANT, { isPinned: false, pinnedAt: null }, expected
    );
    expect(second.outcome).toBe('conflict');
    expect(row.is_pinned).toBe(true);
    expect(new Date(row.pinned_at as Date).getTime()).toBe(T1.getTime());
  });

  it('tenant lain → not_found dan baris tenant pemilik tidak berubah', async () => {
    const row = baseRow();
    installFakePrisma([row]);

    const res = await conversationService.applyExternalPinState(
      row.id,
      OTHER_TENANT,
      { isPinned: true, pinnedAt: T1 },
      { isPinned: false, pinnedAt: null, pinStateChangedAt: T0 }
    );

    expect(res.outcome).toBe('not_found');
    expect(row.is_pinned).toBe(false);
    expect(row.pinned_at).toBeNull();
    expect(new Date(row.pin_state_changed_at as Date).getTime()).toBe(T0.getTime());
  });

  it('baris tidak ada → not_found', async () => {
    installFakePrisma([]);

    const res = await conversationService.applyExternalPinState(
      'conv-tidak-ada', TENANT,
      { isPinned: true, pinnedAt: T1 },
      { isPinned: false, pinnedAt: null, pinStateChangedAt: null }
    );

    expect(res.outcome).toBe('not_found');
  });

  it('unpin via applyExternalPinState → pinned_at=null, pin_state_changed_at diperbarui', async () => {
    const row = baseRow({ is_pinned: true, pinned_at: T1, pin_state_changed_at: T2 });
    installFakePrisma([row]);

    const res = await conversationService.applyExternalPinState(
      row.id, TENANT,
      { isPinned: false, pinnedAt: null },
      { isPinned: true, pinnedAt: T1, pinStateChangedAt: T2 }
    );

    expect(res.outcome).toBe('updated');
    expect(res.conversation?.is_pinned).toBe(false);
    expect(res.conversation?.pinned_at).toBeNull();
    expect(res.conversation?.pin_state_changed_at).toBeInstanceOf(Date);
    expect(new Date(res.conversation?.pin_state_changed_at).getTime()).toBeGreaterThan(T2.getTime());
    expect(row.pinned_at).toBeNull();
  });

  it('DB error → outcome error, tidak melempar, data tidak berubah', async () => {
    const row = baseRow();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(prisma.conversation as any, 'updateMany').mockRejectedValue(new Error('Database offline'));

    await expect(
      conversationService.applyExternalPinState(
        row.id, TENANT,
        { isPinned: true, pinnedAt: T1 },
        { isPinned: false, pinnedAt: null, pinStateChangedAt: T0 }
      )
    ).resolves.toMatchObject({ outcome: 'error' });

    expect(row.is_pinned).toBe(false);
    expect(row.pinned_at).toBeNull();
  });

  it('togglePinConversation (jalur DB) mengisi pin_state_changed_at; unpin memadamkan pinned_at', async () => {
    const row = baseRow();
    installFakePrisma([row]);
    __seedMemoryConversationForTest(row.id, { ...row });

    const before = new Date();
    const pinned = await conversationService.togglePinConversation(row.id, TENANT, true);
    expect(pinned?.is_pinned).toBe(true);
    expect(pinned?.pinned_at).toBeInstanceOf(Date);
    expect(pinned?.pin_state_changed_at).toBeInstanceOf(Date);
    expect(new Date(pinned.pin_state_changed_at).getTime()).toBeGreaterThanOrEqual(before.getTime() - 1000);

    const unpinned = await conversationService.togglePinConversation(row.id, TENANT, false);
    expect(unpinned?.is_pinned).toBe(false);
    expect(unpinned?.pinned_at).toBeNull();
    expect(unpinned?.pin_state_changed_at).toBeInstanceOf(Date);
    expect(new Date(unpinned.pin_state_changed_at).getTime()).toBeGreaterThanOrEqual(
      new Date(pinned.pin_state_changed_at).getTime()
    );
  });

  it('togglePinConversation fallback memori (DB reject) tetap mengisi pin_state_changed_at', async () => {
    const memRow = baseRow({ pin_state_changed_at: null });
    __seedMemoryConversationForTest(memRow.id, memRow);
    // Jalur DB tolak (setup default offline): updateConversationScoped melempar.
    vi.spyOn(prisma.conversation as any, 'updateMany').mockRejectedValue(new Error('Database offline'));

    const pinned = await conversationService.togglePinConversation(memRow.id, TENANT, true);
    expect(pinned?.is_pinned).toBe(true);
    expect(pinned?.pin_state_changed_at).toBeInstanceOf(Date);

    const unpinned = await conversationService.togglePinConversation(memRow.id, TENANT, false);
    expect(unpinned?.is_pinned).toBe(false);
    expect(unpinned?.pinned_at).toBeNull();
    expect(unpinned?.pin_state_changed_at).toBeInstanceOf(Date);
  });
});
