import { describe, it, expect, vi, beforeEach } from 'vitest';
import { computeIsRepeatOrder, isReservationPriorTo } from '../../src/services/reservation-core.service';

function mockDb(rows: any[], selfRow?: any) {
  return {
    reservation: {
      findMany: vi.fn().mockResolvedValue(rows),
      findUnique: vi.fn().mockResolvedValue(selfRow ?? null),
    },
  } as any;
}

describe('repeat-order determinism (#395)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('first visit tanggal 1 dobel booking: hanya yang lebih awal yang bukan repeat', async () => {
    const rows = [
      { id: 'r1', booking_date: new Date('2026-12-01T02:00:00Z'), created_at: new Date('2026-12-01T01:00:00Z') },
    ];
    const db = mockDb(rows);
    const first = await computeIsRepeatOrder({
      tenantId: 't1',
      customerId: 'c1',
      bookingDate: new Date('2026-12-01T02:00:00Z'),
      createdAt: new Date('2026-12-01T00:59:00Z'),
      db,
    });
    const second = await computeIsRepeatOrder({
      tenantId: 't1',
      customerId: 'c1',
      bookingDate: new Date('2026-12-01T03:00:00Z'),
      createdAt: new Date('2026-12-01T01:01:00Z'),
      db: mockDb([
        { id: 'r1', booking_date: new Date('2026-12-01T02:00:00Z'), created_at: new Date('2026-12-01T01:00:00Z') },
      ]),
    });
    expect(first).toBe(false);
    expect(second).toBe(true);
  });

  it('booking lebih awal dibuat belakangan tetap bukan repeat; yang belakangan repeat', async () => {
    // existing: booking tanggal 5, dibuat belakangan
    const existing = [{ id: 'r5', booking_date: new Date('2026-12-05T02:00:00Z'), created_at: new Date('2026-12-10T01:00:00Z') }];
    // current: booking tanggal 1 (lebih awal) tapi dibuat sekarang
    const isRepeat = await computeIsRepeatOrder({
      tenantId: 't1',
      customerId: 'c1',
      bookingDate: new Date('2026-12-01T02:00:00Z'),
      createdAt: new Date('2026-12-11T01:00:00Z'),
      db: mockDb(existing),
    });
    expect(isRepeat).toBe(false);

    // sebaliknya: current tanggal 10, existing tanggal 5 => repeat
    const isRepeat2 = await computeIsRepeatOrder({
      tenantId: 't1',
      customerId: 'c1',
      bookingDate: new Date('2026-12-10T02:00:00Z'),
      createdAt: new Date('2026-12-01T01:00:00Z'),
      db: mockDb(existing),
    });
    expect(isRepeat2).toBe(true);
  });

  it('cancel di tengah: row cancelled tidak dihitung (tidak masuk qualifying fetch)', async () => {
    // computeIsRepeatOrder hanya fetch status qualifying, jadi cancelled tidak muncul.
    // Simulasikan DB hanya mengembalikan qualifying rows.
    const qualifyingOnly = [
      { id: 'r1', booking_date: new Date('2026-12-01T02:00:00Z'), created_at: new Date('2026-12-01T01:00:00Z') },
      // r2 cancelled tidak ada di hasil fetch
    ];
    const db = mockDb(qualifyingOnly);
    const isRepeat = await computeIsRepeatOrder({
      tenantId: 't1',
      customerId: 'c1',
      bookingDate: new Date('2026-12-03T02:00:00Z'),
      createdAt: new Date('2026-12-03T01:00:00Z'),
      db,
    });
    expect(isRepeat).toBe(true);
    // pastikan query filter status qualifying
    expect(db.reservation.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: { in: ['confirmed', 'en_route', 'completed'] } }),
    }));
  });

  it('tanpa tanggal: deterministik via created_at, tidak dianggap repeat hanya karena ada baris tanpa tanggal yang tidak lebih awal', async () => {
    const existing = [{ id: 'r1', booking_date: null, created_at: new Date('2026-12-05T01:00:00Z') }];
    // current juga tanpa tanggal tapi created_at lebih awal dari existing
    const isRepeat = await computeIsRepeatOrder({
      tenantId: 't1',
      customerId: 'c1',
      bookingDate: null,
      createdAt: new Date('2026-12-01T01:00:00Z'),
      db: mockDb(existing),
    });
    expect(isRepeat).toBe(false);

    // current tanpa tanggal tapi created_at lebih belakangan => repeat
    const isRepeat2 = await computeIsRepeatOrder({
      tenantId: 't1',
      customerId: 'c1',
      bookingDate: null,
      createdAt: new Date('2026-12-06T01:00:00Z'),
      db: mockDb(existing),
    });
    expect(isRepeat2).toBe(true);
  });

  it('baris tanpa tanggal tidak membuat booking bertanggal menjadi repeat (anti false-repeat)', async () => {
    const existingUndated = [{ id: 'r0', booking_date: null, created_at: new Date('2020-01-01T00:00:00Z') }];
    const isRepeat = await computeIsRepeatOrder({
      tenantId: 't1',
      customerId: 'c1',
      bookingDate: new Date('2026-12-01T02:00:00Z'),
      createdAt: new Date('2026-12-01T01:00:00Z'),
      db: mockDb(existingUndated),
    });
    expect(isRepeat).toBe(false);
  });

  it('update tanggal memindah urutan (excludeId + tuple saat ini)', async () => {
    // dua row: r1 tanggal 1, r2 tanggal 5. r2 sedang diubah jadi tanggal 1 (lebih awal dari r1)
    const rows = [
      { id: 'r1', booking_date: new Date('2026-12-01T02:00:00Z'), created_at: new Date('2026-12-01T01:00:00Z') },
    ];
    const db = mockDb(rows, { id: 'r2', booking_date: new Date('2026-12-05T02:00:00Z'), created_at: new Date('2026-12-05T01:00:00Z') });
    const isRepeat = await computeIsRepeatOrder({
      tenantId: 't1',
      customerId: 'c1',
      excludeId: 'r2',
      bookingDate: new Date('2026-11-30T02:00:00Z'), // dimajukan sebelum r1
      createdAt: new Date('2026-12-05T01:00:00Z'),
      db,
    });
    expect(isRepeat).toBe(false);
  });

  it('idempoten: pemanggilan berulang dengan input sama memberi hasil sama', async () => {
    const rows = [{ id: 'r1', booking_date: new Date('2026-12-01T02:00:00Z'), created_at: new Date('2026-12-01T01:00:00Z') }];
    const params = {
      tenantId: 't1',
      customerId: 'c1',
      bookingDate: new Date('2026-12-05T02:00:00Z'),
      createdAt: new Date('2026-12-05T01:00:00Z'),
    };
    const a = await computeIsRepeatOrder({ ...params, db: mockDb(rows) });
    const b = await computeIsRepeatOrder({ ...params, db: mockDb(rows) });
    expect(a).toBe(true);
    expect(b).toBe(true);
  });

  it('DB error fail-safe false', async () => {
    const db = { reservation: { findMany: vi.fn().mockRejectedValue(new Error('db down')) } } as any;
    const isRepeat = await computeIsRepeatOrder({
      tenantId: 't1', customerId: 'c1', bookingDate: new Date(), createdAt: new Date(), db,
    });
    expect(isRepeat).toBe(false);
  });

  it('comparator murni: tie-breaker created_at lalu id', () => {
    const base = { bookingDate: '2026-12-01T02:00:00Z' };
    expect(isReservationPriorTo({ ...base, createdAt: '2026-12-01T01:00:00Z', id: 'a' }, { ...base, createdAt: '2026-12-01T02:00:00Z', id: 'b' })).toBe(true);
    expect(isReservationPriorTo({ ...base, createdAt: '2026-12-01T01:00:00Z', id: 'a' }, { ...base, createdAt: '2026-12-01T01:00:00Z', id: 'b' })).toBe(true);
    expect(isReservationPriorTo({ ...base, createdAt: '2026-12-01T01:00:00Z', id: 'b' }, { ...base, createdAt: '2026-12-01T01:00:00Z', id: 'a' })).toBe(false);
  });
});
