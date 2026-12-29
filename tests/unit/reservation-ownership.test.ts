import { describe, it, expect } from 'vitest';
import {
  resolveReservationOwnerId,
  isReservationOwnedBy,
  filterOwnedReservations,
  pickOwnedActiveReservations,
  pickDispatchReservationId,
} from '../../packages/admin-dashboard/src/utils/reservationOwnership';

const NOW = new Date('2026-11-18T03:00:00.000Z'); // 10:00 WIB
const today0900 = '2026-11-18T02:00:00.000Z';
const yesterday = '2026-11-17T09:00:00.000Z';
const tomorrow = '2026-11-19T09:00:00.000Z';

describe('reservationOwnership — invarian kepemilikan', () => {
  it('menolak reservasi milik customer lain (kasus 18 Nov: chat amels vs reservasi Bunda Gita)', () => {
    const r = { id: 'r1', customer_id: 'cust-gita', status: 'confirmed', booking_date: today0900 };
    expect(isReservationOwnedBy(r, 'cust-amels')).toBe(false);
    expect(pickOwnedActiveReservations([r], 'cust-amels', NOW).activeConfirmed).toBeNull();
    expect(pickOwnedActiveReservations([r], 'cust-amels', NOW).hasUpcomingBooking).toBe(false);
  });

  it('fail-closed bila owner tidak diketahui', () => {
    expect(isReservationOwnedBy({ id: 'x', status: 'confirmed', booking_date: today0900 }, 'cust-a')).toBe(false);
    expect(filterOwnedReservations([{ id: 'x' }], 'cust-a')).toEqual([]);
    expect(resolveReservationOwnerId(null)).toBeNull();
    expect(resolveReservationOwnerId(undefined)).toBeNull();
    expect(resolveReservationOwnerId({})).toBeNull();
    expect(resolveReservationOwnerId('string-bukan-objek')).toBeNull();
  });

  it('menerima owner dari customer_id / customerId / customer.id', () => {
    expect(isReservationOwnedBy({ customer_id: 'a' }, 'a')).toBe(true);
    expect(isReservationOwnedBy({ customerId: 'a' }, 'a')).toBe(true);
    expect(isReservationOwnedBy({ customer: { id: 'a' } }, 'a')).toBe(true);
    expect(resolveReservationOwnerId({ customer_id: 'cust-1' })).toBe('cust-1');
    expect(resolveReservationOwnerId({ customerId: 'cust-2' })).toBe('cust-2');
    expect(resolveReservationOwnerId({ customer: { id: 'cust-3' } })).toBe('cust-3');
  });

  it('hold basi >2 jam dibuang; hold masih berlaku dipakai', () => {
    // NOW = 10:00 WIB (03:00 UTC).
    // Toleransi 2 jam: booking_date >= NOW - 2 jam (01:00 UTC) masih valid.
    const staleHold = {
      id: 'h-stale',
      customer_id: 'cust-a',
      status: 'hold',
      booking_date: '2026-11-18T00:30:00.000Z', // 2.5 jam lalu -> basi
    };
    const validHold = {
      id: 'h-valid',
      customer_id: 'cust-a',
      status: 'hold',
      booking_date: '2026-11-18T02:00:00.000Z', // 1 jam lalu -> masih berlaku
    };

    const resStale = pickOwnedActiveReservations([staleHold], 'cust-a', NOW);
    expect(resStale.activeHold).toBeNull();
    expect(resStale.hasActiveHold).toBe(false);

    const resValid = pickOwnedActiveReservations([validHold], 'cust-a', NOW);
    expect(resValid.activeHold).toEqual(validHold);
    expect(resValid.hasActiveHold).toBe(true);
  });

  it('confirmed kemarin dibuang, hari ini/depan dipakai; en_route dihitung confirmed', () => {
    const yesterdayBooking = {
      id: 'b-yesterday',
      customer_id: 'cust-a',
      status: 'confirmed',
      booking_date: yesterday,
    };
    const todayBooking = {
      id: 'b-today',
      customer_id: 'cust-a',
      status: 'confirmed',
      booking_date: today0900,
    };
    const tomorrowBooking = {
      id: 'b-tomorrow',
      customer_id: 'cust-a',
      status: 'confirmed',
      booking_date: tomorrow,
    };
    const enRouteBooking = {
      id: 'b-otw',
      customer_id: 'cust-a',
      status: 'en_route',
      booking_date: today0900,
    };

    expect(pickOwnedActiveReservations([yesterdayBooking], 'cust-a', NOW).activeConfirmed).toBeNull();
    expect(pickOwnedActiveReservations([todayBooking], 'cust-a', NOW).activeConfirmed).toEqual(todayBooking);
    expect(pickOwnedActiveReservations([tomorrowBooking], 'cust-a', NOW).activeConfirmed).toEqual(tomorrowBooking);
    expect(pickOwnedActiveReservations([enRouteBooking], 'cust-a', NOW).activeConfirmed).toEqual(enRouteBooking);
    expect(pickOwnedActiveReservations([enRouteBooking], 'cust-a', NOW).hasUpcomingBooking).toBe(true);
  });

  it('reservasi milik customer lain tidak pernah mengisi pending/hold/confirmed', () => {
    const otherReservations = [
      { id: 'r-other-1', customer_id: 'cust-other', status: 'pending', booking_date: today0900 },
      { id: 'r-other-2', customer_id: 'cust-other', status: 'hold', booking_date: today0900 },
      { id: 'r-other-3', customer_id: 'cust-other', status: 'confirmed', booking_date: today0900 },
      { id: 'r-other-4', customer_id: 'cust-other', status: 'en_route', booking_date: today0900 },
    ];

    const result = pickOwnedActiveReservations(otherReservations, 'cust-target', NOW);
    expect(result.activeHold).toBeNull();
    expect(result.activeConfirmed).toBeNull();
    expect(result.activePending).toBeNull();
    expect(result.hasActiveHold).toBe(false);
    expect(result.hasUpcomingBooking).toBe(false);
    expect(result.hasPendingBooking).toBe(false);
  });

  it('input kosong/undefined/non-array tidak melempar error', () => {
    expect(pickOwnedActiveReservations(undefined, 'cust-a', NOW).hasUpcomingBooking).toBe(false);
    expect(pickOwnedActiveReservations(null, 'cust-a', NOW).hasUpcomingBooking).toBe(false);
    expect(pickOwnedActiveReservations('bukan array' as any, 'cust-a', NOW).hasUpcomingBooking).toBe(false);
    expect(filterOwnedReservations('bukan array' as any, 'cust-a')).toEqual([]);
    expect(filterOwnedReservations(null, 'cust-a')).toEqual([]);
    expect(filterOwnedReservations(undefined, 'cust-a')).toEqual([]);
    expect(filterOwnedReservations([], 'cust-a')).toEqual([]);
    expect(filterOwnedReservations([{ id: '1', customer_id: 'cust-a' }], null)).toEqual([]);
    expect(filterOwnedReservations([{ id: '1', customer_id: 'cust-a' }], undefined)).toEqual([]);
  });
});

describe('reservationOwnership — jendela aktif (paritas backend, TTL pending unscheduled 7 hari)', () => {
  it('pending lampau 2026-08-30 (kasus ivan) gugur walau status pending', () => {
    const ivanOldPending = {
      id: 'fff49bbc-56b0-40db-9ebc-e96edb0cc18b',
      customer_id: 'cust-ivan',
      status: 'pending',
      booking_date: '2026-08-30T07:30:00.000Z', // 14:30 WIB, lama
      created_at: '2026-08-30T07:00:00.000Z',
      proof_url: 'https://example.com/bukti.jpg',
    };
    const res = pickOwnedActiveReservations([ivanOldPending], 'cust-ivan', NOW);
    expect(res.activePending).toBeNull();
    expect(res.hasPendingBooking).toBe(false);
  });

  it('pending booking_date null: created_at <=7 hari aktif, >7 hari gugur, null gugur (fail-safe)', () => {
    const fresh = {
      id: 'p-null-fresh',
      customer_id: 'cust-a',
      status: 'pending',
      booking_date: null,
      created_at: '2026-11-15T03:00:00.000Z', // 3 hari lalu
    };
    const stale = {
      id: 'p-null-stale',
      customer_id: 'cust-a',
      status: 'pending',
      booking_date: null,
      created_at: '2026-08-22T03:00:00.000Z', // jauh > 7 hari
    };
    const noCreated = {
      id: 'p-null-nocreated',
      customer_id: 'cust-a',
      status: 'pending',
      booking_date: null,
      created_at: null,
    };

    const resFresh = pickOwnedActiveReservations([fresh], 'cust-a', NOW);
    expect(resFresh.activePending?.id).toBe('p-null-fresh');
    expect(resFresh.hasPendingBooking).toBe(true);

    const resStale = pickOwnedActiveReservations([stale], 'cust-a', NOW);
    expect(resStale.activePending).toBeNull();
    expect(resStale.hasPendingBooking).toBe(false);

    const resNoCreated = pickOwnedActiveReservations([noCreated], 'cust-a', NOW);
    expect(resNoCreated.activePending).toBeNull();
    expect(resNoCreated.hasPendingBooking).toBe(false);
  });

  it('pending booking_date null + created_at ABSEN (undefined) fail-safe: tidak dianggap aktif', () => {
    const missingCreatedAt = {
      id: 'p-null-missing-created',
      customer_id: 'cust-a',
      status: 'pending',
      booking_date: null,
      // created_at sengaja absen (undefined) — kasus adversarial payload tidak lengkap
    };

    const res = pickOwnedActiveReservations([missingCreatedAt as any], 'cust-a', NOW);
    expect(res.activePending).toBeNull();
    expect(res.hasPendingBooking).toBe(false);
  });

  it('pending 1 jam lalu aktif; pending 3 jam lalu gugur', () => {
    const oneHourAgo = {
      id: 'p-1h',
      customer_id: 'cust-a',
      status: 'pending',
      booking_date: '2026-11-18T02:00:00.000Z', // 1 jam lalu dari NOW
      created_at: '2026-11-18T01:00:00.000Z',
    };
    const threeHoursAgo = {
      id: 'p-3h',
      customer_id: 'cust-a',
      status: 'pending',
      booking_date: '2026-11-18T00:00:00.000Z', // 3 jam lalu
      created_at: '2026-11-18T00:00:00.000Z',
    };
    expect(pickOwnedActiveReservations([oneHourAgo], 'cust-a', NOW).activePending?.id).toBe('p-1h');
    expect(pickOwnedActiveReservations([threeHoursAgo], 'cust-a', NOW).activePending).toBeNull();
  });

  it('pending masa depan aktif', () => {
    const future = {
      id: 'p-future',
      customer_id: 'cust-a',
      status: 'pending',
      booking_date: '2026-11-20T03:00:00.000Z',
      created_at: '2026-11-18T01:00:00.000Z',
    };
    const res = pickOwnedActiveReservations([future], 'cust-a', NOW);
    expect(res.activePending?.id).toBe('p-future');
    expect(res.hasPendingBooking).toBe(true);
  });

  it('confirmed 3 jam lalu gugur (paritas backend 2 jam); 1 jam lalu aktif', () => {
    const confirmed3hAgo = {
      id: 'c-3h',
      customer_id: 'cust-a',
      status: 'confirmed',
      booking_date: '2026-11-18T00:00:00.000Z', // 3 jam lalu
    };
    const confirmed1hAgo = {
      id: 'c-1h',
      customer_id: 'cust-a',
      status: 'confirmed',
      booking_date: '2026-11-18T02:00:00.000Z', // 1 jam lalu
    };
    expect(pickOwnedActiveReservations([confirmed3hAgo], 'cust-a', NOW).activeConfirmed).toBeNull();
    expect(pickOwnedActiveReservations([confirmed3hAgo], 'cust-a', NOW).hasUpcomingBooking).toBe(false);
    expect(pickOwnedActiveReservations([confirmed1hAgo], 'cust-a', NOW).activeConfirmed?.id).toBe('c-1h');
  });

  it('hold booking_date null tidak aktif', () => {
    const holdNull = {
      id: 'h-null',
      customer_id: 'cust-a',
      status: 'hold',
      booking_date: null,
      created_at: '2026-11-18T02:00:00.000Z',
    };
    const res = pickOwnedActiveReservations([holdNull], 'cust-a', NOW);
    expect(res.activeHold).toBeNull();
    expect(res.hasActiveHold).toBe(false);
  });

  it('confirmed/en_route booking_date null fail-open (paritas backend legacy), pending null tetap fail-safe', () => {
    const confirmedNull = {
      id: 'c-null',
      customer_id: 'cust-a',
      status: 'confirmed',
      booking_date: null,
      created_at: '2020-01-01T00:00:00.000Z',
    };
    const enRouteNull = {
      id: 'e-null',
      customer_id: 'cust-a',
      status: 'en_route',
      booking_date: null,
      created_at: null,
    };
    const pendingNullNoCreated = {
      id: 'p-null',
      customer_id: 'cust-a',
      status: 'pending',
      booking_date: null,
      created_at: null,
    };

    const resConfirmed = pickOwnedActiveReservations([confirmedNull], 'cust-a', NOW);
    expect(resConfirmed.activeConfirmed?.id).toBe('c-null');
    expect(resConfirmed.hasUpcomingBooking).toBe(true);

    const resEnRoute = pickOwnedActiveReservations([enRouteNull], 'cust-a', NOW);
    expect(resEnRoute.activeConfirmed?.id).toBe('e-null');
    expect(resEnRoute.hasUpcomingBooking).toBe(true);

    // pending tetap fail-safe (tidak berubah)
    const resPending = pickOwnedActiveReservations([pendingNullNoCreated], 'cust-a', NOW);
    expect(resPending.activePending).toBeNull();
    expect(resPending.hasPendingBooking).toBe(false);
  });

  it('paritas offset +07:00 vs Z menghasilkan keputusan sama', () => {
    // 2026-11-18 09:00 WIB = 02:00:00Z
    const withZ = {
      id: 'p-z',
      customer_id: 'cust-a',
      status: 'pending',
      booking_date: '2026-11-18T02:00:00.000Z',
      created_at: '2026-11-18T01:00:00.000Z',
    };
    const withOffset = {
      id: 'p-offset',
      customer_id: 'cust-a',
      status: 'pending',
      booking_date: '2026-11-18T09:00:00+07:00',
      created_at: '2026-11-18T08:00:00+07:00',
    };
    const resZ = pickOwnedActiveReservations([withZ], 'cust-a', NOW);
    const resOffset = pickOwnedActiveReservations([withOffset], 'cust-a', NOW);
    expect(Boolean(resZ.activePending)).toBe(true);
    expect(Boolean(resOffset.activePending)).toBe(true);
    expect(resZ.hasPendingBooking).toBe(resOffset.hasPendingBooking);

    // Kasus gugur juga sama: 3 jam lalu
    const oldZ = { ...withZ, id: 'p-z-old', booking_date: '2026-11-18T00:00:00.000Z' };
    const oldOffset = { ...withOffset, id: 'p-off-old', booking_date: '2026-11-18T07:00:00+07:00' };
    expect(pickOwnedActiveReservations([oldZ], 'cust-a', NOW).activePending).toBeNull();
    expect(pickOwnedActiveReservations([oldOffset], 'cust-a', NOW).activePending).toBeNull();
  });
});

describe('pickDispatchReservationId (S3)', () => {
  it('prioritaskan active_reservation_id kanonis dari backend', () => {
    const id = pickDispatchReservationId({
      activeReservationId: 'res-active',
      chatOtwCandidates: [{ id: 'otw-chat', otw_sent_at: '2026-11-18T01:00:00Z', arrived_at: null }],
      detailReservations: [{ id: 'otw-detail', otw_sent_at: '2026-11-18T01:00:00Z', arrived_at: null, status: 'en_route' }],
      selectedReservation: { reservationId: 'sel-otw', otwSentAt: 'x', arrivedAt: null },
      fallbackIds: ['fallback-1'],
    });
    expect(id).toBe('res-active');
  });

  it('fallback ke heuristik lama bila active_reservation_id kosong', () => {
    const id = pickDispatchReservationId({
      activeReservationId: null,
      chatOtwCandidates: [{ id: 'otw-chat', otw_sent_at: '2026-11-18T01:00:00Z', arrived_at: null }],
      detailReservations: [],
      selectedReservation: null,
      fallbackIds: ['fallback-1'],
    });
    expect(id).toBe('otw-chat');
  });

  it('fallback ke detail OTW lalu selectedReservation lalu fallbackIds', () => {
    const fromDetail = pickDispatchReservationId({
      activeReservationId: '',
      chatOtwCandidates: [],
      detailReservations: [{ id: 'otw-detail', otw_sent_at: '2026-11-18T01:00:00Z', arrived_at: null, status: 'confirmed' }],
      selectedReservation: { reservationId: 'sel-otw', otwSentAt: 'x', arrivedAt: null },
      fallbackIds: ['fallback-1'],
    });
    expect(fromDetail).toBe('otw-detail');

    const fromSelected = pickDispatchReservationId({
      activeReservationId: null,
      chatOtwCandidates: [],
      detailReservations: [],
      selectedReservation: { reservationId: 'sel-otw', otwSentAt: 'x', arrivedAt: null },
      fallbackIds: ['fallback-1'],
    });
    expect(fromSelected).toBe('sel-otw');

    const fromFallback = pickDispatchReservationId({
      activeReservationId: null,
      chatOtwCandidates: [],
      detailReservations: [],
      selectedReservation: null,
      fallbackIds: [null, 'fallback-2'],
    });
    expect(fromFallback).toBe('fallback-2');
  });
});
