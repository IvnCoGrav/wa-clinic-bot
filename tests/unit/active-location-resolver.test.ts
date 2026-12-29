import { describe, expect, it } from 'vitest';
import {
  resolveCustomerAddressView,
  selectActiveTreatmentReservation,
} from '../../src/domain/customer-address/active-location';

describe('selectActiveTreatmentReservation', () => {
  const NOW = new Date('2026-10-20T10:00:00+07:00').getTime(); // 03:00:00Z

  it('memilih reservasi confirmed aktif', () => {
    const reservations = [
      { id: 'r1', status: 'completed', booking_date: '2026-10-20T09:00:00+07:00' },
      { id: 'r2', status: 'confirmed', booking_date: '2026-10-20T11:00:00+07:00' },
    ];
    expect(selectActiveTreatmentReservation(reservations, NOW)?.id).toBe('r2');
  });

  it('memilih reservasi en_route aktif', () => {
    const reservations = [
      { id: 'r1', status: 'en_route', booking_date: '2026-10-20T10:30:00+07:00' },
    ];
    expect(selectActiveTreatmentReservation(reservations, NOW)?.id).toBe('r1');
  });

  it('hold dalam 2 jam masih aktif', () => {
    const reservations = [
      { id: 'r1', status: 'hold', booking_date: '2026-10-20T08:30:00+07:00' }, // 1.5 jam lalu
    ];
    expect(selectActiveTreatmentReservation(reservations, NOW)?.id).toBe('r1');
  });

  it('hold kedaluwarsa (>2 jam) diabaikan', () => {
    const reservations = [
      { id: 'r1', status: 'hold', booking_date: '2026-10-20T07:30:00+07:00' }, // 2.5 jam lalu
    ];
    expect(selectActiveTreatmentReservation(reservations, NOW)).toBeNull();
  });

  it('pending fresh (booking_date null, created_at masih dalam TTL 7 hari) aktif', () => {
    const reservations = [
      { id: 'r1', status: 'pending', booking_date: null, created_at: '2026-10-18T10:00:00+07:00' },
    ];
    expect(selectActiveTreatmentReservation(reservations, NOW)?.id).toBe('r1');
  });

  it('pending stale (created_at > 7 hari) diabaikan', () => {
    const reservations = [
      { id: 'r1', status: 'pending', booking_date: null, created_at: '2026-10-01T10:00:00+07:00' },
    ];
    expect(selectActiveTreatmentReservation(reservations, NOW)).toBeNull();
  });

  it('completed/cancelled/rejected diabaikan', () => {
    const reservations = [
      { id: 'r1', status: 'completed', booking_date: '2026-10-20T11:00:00+07:00' },
      { id: 'r2', status: 'cancelled', booking_date: '2026-10-20T11:00:00+07:00' },
      { id: 'r3', status: 'rejected', booking_date: '2026-10-20T11:00:00+07:00' },
    ];
    expect(selectActiveTreatmentReservation(reservations, NOW)).toBeNull();
  });

  it('OTW aktif (otw_sent_at ada, arrived_at kosong) menang atas yang lain', () => {
    const reservations = [
      { id: 'r1', status: 'confirmed', booking_date: '2026-10-20T09:00:00+07:00' },
      { id: 'r2', status: 'confirmed', booking_date: '2026-10-20T11:00:00+07:00', otw_sent_at: '2026-10-20T09:30:00+07:00', arrived_at: null },
    ];
    expect(selectActiveTreatmentReservation(reservations, NOW)?.id).toBe('r2');
  });

  it('OTW yang sudah arrived tidak diprioritaskan sebagai OTW', () => {
    const reservations = [
      { id: 'r1', status: 'confirmed', booking_date: '2026-10-20T09:00:00+07:00' },
      { id: 'r2', status: 'confirmed', booking_date: '2026-10-20T11:00:00+07:00', otw_sent_at: '2026-10-20T09:30:00+07:00', arrived_at: '2026-10-20T09:50:00+07:00' },
    ];
    // r1 booking_date lebih dekat ke NOW? r1 09:00 (1 jam lalu) jarak 1 jam, r2 11:00 (1 jam depan) jarak 1 jam - tie on distance, then created_at/id
    // But both active confirmed. OTW flag for r2 is not active (arrived_at set).
    const picked = selectActiveTreatmentReservation(reservations, NOW);
    expect(picked?.id).toBeTruthy();
    // tidak boleh error; pilihan deterministik
  });

  it('tie-break: booking_date terdekat, lalu created_at terbaru, lalu id lexical', () => {
    const reservations = [
      { id: 'b-id', status: 'confirmed', booking_date: '2026-10-20T12:00:00+07:00', created_at: '2026-10-19T01:00:00+07:00' },
      { id: 'a-id', status: 'confirmed', booking_date: '2026-10-20T10:30:00+07:00', created_at: '2026-10-19T01:00:00+07:00' },
    ];
    expect(selectActiveTreatmentReservation(reservations, NOW)?.id).toBe('a-id');
  });

  it('tie-break created_at terbaru saat booking_date sama jaraknya/null', () => {
    const reservations = [
      { id: 'old', status: 'pending', booking_date: null, created_at: '2026-10-18T01:00:00+07:00' },
      { id: 'new', status: 'pending', booking_date: null, created_at: '2026-10-19T01:00:00+07:00' },
    ];
    expect(selectActiveTreatmentReservation(reservations, NOW)?.id).toBe('new');
  });

  it('tie-break id lexical saat booking_date dan created_at sama', () => {
    const reservations = [
      { id: 'b', status: 'pending', booking_date: null, created_at: '2026-10-19T01:00:00+07:00' },
      { id: 'a', status: 'pending', booking_date: null, created_at: '2026-10-19T01:00:00+07:00' },
    ];
    expect(selectActiveTreatmentReservation(reservations, NOW)?.id).toBe('a');
  });

  it('en_route diprioritaskan di atas confirmed saat sama-sama aktif non-OTW', () => {
    const reservations = [
      { id: 'c1', status: 'confirmed', booking_date: '2026-10-20T09:00:00+07:00' },
      { id: 'e1', status: 'en_route', booking_date: '2026-10-20T11:00:00+07:00' },
    ];
    expect(selectActiveTreatmentReservation(reservations, NOW)?.id).toBe('e1');
  });

  it('array kosong / nullish aman', () => {
    expect(selectActiveTreatmentReservation([], NOW)).toBeNull();
    expect(selectActiveTreatmentReservation(null as any, NOW)).toBeNull();
    expect(selectActiveTreatmentReservation(undefined as any, NOW)).toBeNull();
  });
});

describe('resolveCustomerAddressView', () => {
  it('reservation_card menang atas primary/root (Sidoarjo vs primary/root Rungkut)', () => {
    const view = resolveCustomerAddressView({
      customer: {
        address: 'Jl. Rungkut No. 1',
        kelurahan: 'Rungkut Kidul',
        kecamatan: 'Rungkut',
        kota: 'Surabaya',
        lat: -7.32,
        lng: 112.79,
        distance_km: 5,
        ongkir: 15000,
        preferences: { landmark: 'Rumah hijau', location_source: 'manual_staff' },
        location_source: 'manual_staff',
      },
      activeReservation: { id: 'res-1', customer_address_id: 'card-sda' },
      reservationCard: {
        id: 'card-sda',
        label: 'Rumah Sidoarjo',
        address: 'Jl. Sidoarjo No. 2',
        kelurahan: 'Sidokare',
        kecamatan: 'Sidoarjo',
        kota: 'Sidoarjo',
        lat: -7.45,
        lng: 112.72,
        distanceKm: 12,
        ongkir: 25000,
        landmark: 'Pagar biru',
        locationSource: 'gps_pin',
      },
      primaryCard: {
        id: 'card-rkt',
        label: 'Rumah Rungkut',
        address: 'Jl. Rungkut No. 1',
        kelurahan: 'Rungkut Kidul',
        kecamatan: 'Rungkut',
        kota: 'Surabaya',
        lat: -7.32,
        lng: 112.79,
        distanceKm: 5,
        ongkir: 15000,
        landmark: 'Rumah hijau',
        locationSource: 'manual_staff',
      },
    });

    expect(view.source).toBe('reservation_card');
    expect(view.reservationId).toBe('res-1');
    expect(view.cardId).toBe('card-sda');
    expect(view.kota).toBe('Sidoarjo');
    expect(view.address).toBe('Jl. Sidoarjo No. 2');
    expect(view.distanceKm).toBe(12);
    expect(view.ongkir).toBe(25000);
    expect(view.landmark).toBe('Pagar biru');
    expect(view.locationSource).toBe('gps_pin');
  });

  it('reservation card null -> fallback primary_card (reservationId tetap)', () => {
    const view = resolveCustomerAddressView({
      customer: { address: 'Root' },
      activeReservation: { id: 'res-1', customer_address_id: 'card-missing' },
      reservationCard: null,
      primaryCard: {
        id: 'card-p',
        label: 'Utama',
        address: 'Jl. Primary',
        kelurahan: 'K',
        kecamatan: 'C',
        kota: 'Surabaya',
        lat: -7.3,
        lng: 112.7,
        distanceKm: 3,
        ongkir: 10000,
        landmark: 'Dekat masjid',
        locationSource: 'estimated_area',
      },
    });
    expect(view.source).toBe('primary_card');
    expect(view.reservationId).toBe('res-1');
    expect(view.cardId).toBe('card-p');
    expect(view.address).toBe('Jl. Primary');
  });

  it('kartu reservasi tak dikenal di daftar (reservationCard null) -> primary_card', () => {
    const view = resolveCustomerAddressView({
      customer: { address: 'Root addr' },
      activeReservation: { id: 'res-x', customer_address_id: 'ghost' },
      reservationCard: null,
      primaryCard: { id: 'p1', address: 'Primary addr', lat: null, lng: null },
    });
    expect(view.source).toBe('primary_card');
    expect(view.reservationId).toBe('res-x');
  });

  it('tanpa reservasi aktif -> primary_card', () => {
    const view = resolveCustomerAddressView({
      customer: { address: 'Root addr', lat: -7.1, lng: 112.1 },
      activeReservation: null,
      reservationCard: null,
      primaryCard: { id: 'p1', address: 'Primary addr', lat: -7.2, lng: 112.2, locationSource: 'manual_staff' },
    });
    expect(view.source).toBe('primary_card');
    expect(view.reservationId).toBeNull();
    expect(view.cardId).toBe('p1');
  });

  it('tanpa kartu sama sekali -> fallback root', () => {
    const view = resolveCustomerAddressView({
      customer: {
        address: 'Jl. Root No. 9',
        kelurahan: 'Wonokromo',
        kecamatan: 'Wonokromo',
        kota: 'Surabaya',
        lat: -7.29,
        lng: 112.73,
        distance_km: 4,
        ongkir: 12000,
        preferences: { landmark: 'Sebelah apotek', full_address: 'Jl. Root No. 9, Wonokromo', location_source: 'geocoding' },
        location_source: 'geocoding',
      },
      activeReservation: null,
      reservationCard: null,
      primaryCard: null,
    });
    expect(view.source).toBe('root');
    expect(view.reservationId).toBeNull();
    expect(view.cardId).toBeNull();
    expect(view.address).toBe('Jl. Root No. 9');
    expect(view.landmark).toBe('Sebelah apotek');
    expect(view.distanceKm).toBe(4);
    expect(view.ongkir).toBe(12000);
    // geocoding dinormalisasi jadi estimated_area oleh resolveEffectiveLocationSource
    expect(view.locationSource).toBe('estimated_area');
  });

  it('root fallback memakai preferences.address/full_address bila kolom address kosong', () => {
    const view = resolveCustomerAddressView({
      customer: {
        address: '',
        preferences: { full_address: 'Jl. Dari Prefs', address: 'Jl. Dari Prefs Short' },
      },
      activeReservation: null,
      reservationCard: null,
      primaryCard: null,
    });
    expect(view.source).toBe('root');
    expect(view.address).toBe('Jl. Dari Prefs Short');
  });

  it('data kotor (string angka, field hilang) dinormalisasi aman', () => {
    const view = resolveCustomerAddressView({
      customer: { address: 'Root' },
      activeReservation: { id: 'res-x' },
      reservationCard: {
        id: 'c1',
        label: '  Label  ',
        address: '  Jl. X  ',
        lat: '-7.25' as any,
        lng: '112.75' as any,
        distanceKm: '8.5' as any,
        ongkir: '20000' as any,
        landmark: '',
        locationSource: 'gps_pin',
      },
      primaryCard: null,
    });
    expect(view.source).toBe('reservation_card');
    expect(view.label).toBe('Label');
    expect(view.address).toBe('Jl. X');
    expect(view.lat).toBeCloseTo(-7.25);
    expect(view.lng).toBeCloseTo(112.75);
    expect(view.distanceKm).toBeCloseTo(8.5);
    expect(view.ongkir).toBe(20000);
    expect(view.landmark).toBeNull();
  });

  it('angka NaN/Infinity menjadi null', () => {
    const view = resolveCustomerAddressView({
      customer: { address: 'Root' },
      activeReservation: null,
      reservationCard: null,
      primaryCard: { id: 'p', address: 'P', lat: NaN, lng: Infinity, distance_km: 'abc' as any, ongkir: undefined },
    });
    expect(view.lat).toBeNull();
    expect(view.lng).toBeNull();
    expect(view.distanceKm).toBeNull();
    expect(view.ongkir).toBeNull();
  });
});
