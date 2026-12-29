import { describe, it, expect } from 'vitest';
import {
  isTreatmentWithinActiveWindow,
  isUnscheduledPendingFresh,
  isHoldActive,
  isActiveReservation,
  PENDING_UNSCHEDULED_TTL_MS,
} from '../../src/domain/reservation-status';

const NOW = new Date('2026-11-18T03:00:00.000Z').getTime(); // 10:00 WIB

describe('reservation-status — TTL pending unscheduled (7 hari)', () => {
  it('pending null booking_date: created 8 hari lalu => tidak aktif, 1 hari lalu => aktif', () => {
    const eightDaysAgo = new Date(NOW - 8 * 24 * 60 * 60 * 1000).toISOString();
    const oneDayAgo = new Date(NOW - 1 * 24 * 60 * 60 * 1000).toISOString();

    expect(isTreatmentWithinActiveWindow(null, NOW, eightDaysAgo)).toBe(false);
    expect(isTreatmentWithinActiveWindow(undefined, NOW, eightDaysAgo)).toBe(false);
    expect(isTreatmentWithinActiveWindow(null, NOW, oneDayAgo)).toBe(true);
    expect(isTreatmentWithinActiveWindow(undefined, NOW, oneDayAgo)).toBe(true);
  });

  it('pending null booking_date: created_at null/invalid => tidak aktif (fail-safe)', () => {
    expect(isTreatmentWithinActiveWindow(null, NOW, null)).toBe(false);
    expect(isTreatmentWithinActiveWindow(null, NOW, undefined)).toBe(false);
    expect(isTreatmentWithinActiveWindow(null, NOW, 'bukan-tanggal')).toBe(false);
  });

  it('pending ber-jadwal lampau >2 jam => tidak aktif (regresi)', () => {
    const threeHoursAgo = new Date(NOW - 3 * 60 * 60 * 1000).toISOString();
    const oneHourAgo = new Date(NOW - 1 * 60 * 60 * 1000).toISOString();
    const future = new Date(NOW + 2 * 24 * 60 * 60 * 1000).toISOString();

    expect(isTreatmentWithinActiveWindow(threeHoursAgo, NOW, oneHourAgo)).toBe(false);
    expect(isTreatmentWithinActiveWindow(oneHourAgo, NOW, oneHourAgo)).toBe(true);
    expect(isTreatmentWithinActiveWindow(future, NOW, oneHourAgo)).toBe(true);
  });

  it('hold/confirmed tidak berubah oleh aturan pending TTL', () => {
    // hold: tetap berbasis booking_date window 2 jam
    const holdFuture = new Date(NOW + 60 * 60 * 1000).toISOString();
    const holdStale = new Date(NOW - 3 * 60 * 60 * 1000).toISOString();
    expect(isHoldActive(holdFuture, NOW)).toBe(true);
    expect(isHoldActive(holdStale, NOW)).toBe(false);
    expect(isHoldActive(null, NOW)).toBe(false);

    // confirmed aktif (tanpa created_at) tetap fail-open untuk booking_date null legacy
    expect(isTreatmentWithinActiveWindow(null, NOW)).toBe(true);
    // confirmed/pending lewat isActiveReservation
    expect(isActiveReservation({ status: 'confirmed', booking_date: oneHourAgoIso(NOW), created_at: eightDaysAgoIso(NOW) }, NOW)).toBe(true);
    expect(isActiveReservation({ status: 'hold', booking_date: holdStale, created_at: eightDaysAgoIso(NOW) }, NOW)).toBe(false);
  });

  it('isActiveReservation: pending null booking_date pakai TTL created_at (fail-safe)', () => {
    expect(isActiveReservation({ status: 'pending', booking_date: null, created_at: oneDayAgoIso(NOW) }, NOW)).toBe(true);
    expect(isActiveReservation({ status: 'pending', booking_date: null, created_at: eightDaysAgoIso(NOW) }, NOW)).toBe(false);
    expect(isActiveReservation({ status: 'pending', booking_date: null, created_at: null }, NOW)).toBe(false);
    // pending berjadwal tetap jendela 2 jam
    expect(isActiveReservation({ status: 'pending', booking_date: threeHoursAgoIso(NOW), created_at: oneDayAgoIso(NOW) }, NOW)).toBe(false);
  });

  it('helper isUnscheduledPendingFresh paritas', () => {
    expect(PENDING_UNSCHEDULED_TTL_MS).toBe(7 * 24 * 60 * 60 * 1000);
    expect(isUnscheduledPendingFresh(oneDayAgoIso(NOW), NOW)).toBe(true);
    expect(isUnscheduledPendingFresh(eightDaysAgoIso(NOW), NOW)).toBe(false);
    expect(isUnscheduledPendingFresh(null, NOW)).toBe(false);
  });
});

function oneDayAgoIso(now: number) {
  return new Date(now - 1 * 24 * 60 * 60 * 1000).toISOString();
}
function eightDaysAgoIso(now: number) {
  return new Date(now - 8 * 24 * 60 * 60 * 1000).toISOString();
}
function oneHourAgoIso(now: number) {
  return new Date(now - 1 * 60 * 60 * 1000).toISOString();
}
function threeHoursAgoIso(now: number) {
  return new Date(now - 3 * 60 * 60 * 1000).toISOString();
}
