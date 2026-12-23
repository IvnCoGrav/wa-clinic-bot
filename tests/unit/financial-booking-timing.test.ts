import { describe, it, expect } from 'vitest';
import { classifyBookingTiming } from '../../src/domain/financial-booking-timing';

describe('classifyBookingTiming (#394 granularitas jam vs hari)', () => {
  it('booking hari ini jam depan: bukan realized/overdue, tapi pastOrToday true (bucket hari)', () => {
    const now = new Date('2026-12-08T00:28:00.000Z'); // 07:28 WIB
    const r = classifyBookingTiming({
      bookingDate: new Date('2026-12-08T02:00:00.000Z'), // 09:00 WIB hari ini
      status: 'confirmed',
      now,
    });
    expect(r.isPastOrToday).toBe(true);
    expect(r.isRealized).toBe(false);
    expect(r.isOverdue).toBe(false);
    expect(r.isUpcoming).toBe(true);
    expect(r.isCompleted).toBe(false);
  });

  it('booking hari ini jam sudah lewat, belum completed: overdue true dan realized true', () => {
    const now = new Date('2026-12-08T00:28:00.000Z'); // 07:28 WIB
    const r = classifyBookingTiming({
      bookingDate: new Date('2026-12-07T23:00:00.000Z'), // 06:00 WIB hari ini
      status: 'confirmed',
      now,
    });
    expect(r.isPastOrToday).toBe(true);
    expect(r.isRealized).toBe(true);
    expect(r.isOverdue).toBe(true);
    expect(r.isUpcoming).toBe(false);
  });

  it('kemarin completed -> realized, bukan overdue/upcoming', () => {
    const now = new Date('2026-12-08T00:28:00.000Z');
    const r = classifyBookingTiming({
      bookingDate: new Date('2026-12-07T02:00:00.000Z'), // kemarin 09:00 WIB
      status: 'completed',
      now,
    });
    expect(r.isCompleted).toBe(true);
    expect(r.isRealized).toBe(true);
    expect(r.isOverdue).toBe(false);
    expect(r.isUpcoming).toBe(false);
    expect(r.isPastOrToday).toBe(true);
  });

  it('kemarin belum completed -> overdue dan realized', () => {
    const now = new Date('2026-12-08T00:28:00.000Z');
    const r = classifyBookingTiming({
      bookingDate: new Date('2026-12-07T02:00:00.000Z'),
      status: 'pending',
      now,
    });
    expect(r.isRealized).toBe(true);
    expect(r.isOverdue).toBe(true);
    expect(r.isUpcoming).toBe(false);
  });

  it('besok -> upcoming, bukan realized/overdue', () => {
    const now = new Date('2026-12-08T00:28:00.000Z');
    const r = classifyBookingTiming({
      bookingDate: new Date('2026-12-09T02:00:00.000Z'), // besok 09:00 WIB
      status: 'confirmed',
      now,
    });
    expect(r.isPastOrToday).toBe(false);
    expect(r.isRealized).toBe(false);
    expect(r.isOverdue).toBe(false);
    expect(r.isUpcoming).toBe(true);
  });

  it('bookingDate null -> bukan realized/overdue, upcoming (kecuali completed/cancelled)', () => {
    const now = new Date('2026-12-08T00:28:00.000Z');
    const r = classifyBookingTiming({ bookingDate: null, status: 'pending', now });
    expect(r.isPastOrToday).toBe(false);
    expect(r.isRealized).toBe(false);
    expect(r.isOverdue).toBe(false);
    expect(r.isUpcoming).toBe(true);
  });

  it('bookingDate null tapi completed -> realized, bukan upcoming/overdue', () => {
    const now = new Date('2026-12-08T00:28:00.000Z');
    const r = classifyBookingTiming({ bookingDate: null, status: 'completed', now });
    expect(r.isRealized).toBe(true);
    expect(r.isCompleted).toBe(true);
    expect(r.isOverdue).toBe(false);
    expect(r.isUpcoming).toBe(false);
  });

  it('cancelled tidak masuk upcoming/overdue', () => {
    const now = new Date('2026-12-08T00:28:00.000Z');
    const r = classifyBookingTiming({
      bookingDate: new Date('2026-12-07T02:00:00.000Z'),
      status: 'cancelled',
      now,
    });
    expect(r.isCompleted).toBe(false);
    expect(r.isOverdue).toBe(false);
    expect(r.isUpcoming).toBe(false);
  });

  it('batas slotMs == now -> realized true, overdue false', () => {
    const now = new Date('2026-12-08T02:00:00.000Z');
    const r = classifyBookingTiming({
      bookingDate: new Date('2026-12-08T02:00:00.000Z'),
      status: 'confirmed',
      now,
    });
    expect(r.isRealized).toBe(true);
    expect(r.isOverdue).toBe(false);
    expect(r.isUpcoming).toBe(false);
  });

  it('WIB lintas tengah malam: 23:30 WIB masih hari yang sama, bukan besok', () => {
    // 23:30 WIB 2026-12-08 = 16:30 UTC 2026-12-08
    const now = new Date('2026-12-08T16:30:00.000Z');
    // booking 23:00 WIB hari yang sama = 16:00 UTC
    const r = classifyBookingTiming({
      bookingDate: new Date('2026-12-08T16:00:00.000Z'),
      status: 'confirmed',
      now,
    });
    expect(r.isPastOrToday).toBe(true);
    expect(r.isRealized).toBe(true); // 23:00 <= 23:30
    expect(r.isOverdue).toBe(true);
  });

  it('WIB lintas tengah malam: 00:30 WIB adalah hari baru (bukan hari kemarin)', () => {
    // 00:30 WIB 2026-12-09 = 17:30 UTC 2026-12-08
    const now = new Date('2026-12-08T17:30:00.000Z');
    // booking 23:30 WIB 2026-12-08 = 16:30 UTC 2026-12-08 (kemarin WIB)
    const r = classifyBookingTiming({
      bookingDate: new Date('2026-12-08T16:30:00.000Z'),
      status: 'pending',
      now,
    });
    expect(r.isPastOrToday).toBe(true); // kemarin WIB, jadi past
    expect(r.isRealized).toBe(true);
    expect(r.isOverdue).toBe(true);
  });
});
