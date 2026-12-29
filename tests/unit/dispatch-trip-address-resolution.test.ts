import { describe, it, expect } from 'vitest';
import { buildEffectiveTaskAddress } from '../../src/services/staff-reservation.service';
import { resolveTaskNavCoords } from '../../src/domain/task-navigation';

/**
 * Kombinasi resolusi alamat dispatch-trip (Fase 4):
 * buildEffectiveTaskAddress + resolveTaskNavCoords dipakai bersama di route trip.
 * Kasus yang sudah tercakup penuh di task-nav-pin-precedence.test.ts tidak
 * diduplikasi; fokus ke kombinasi yang dipakai route trip.
 */
describe('dispatch-trip address resolution (kombinasi buildEffectiveTaskAddress + resolveTaskNavCoords)', () => {
  it('kartu beda rumah, profil gps_pin lebih baru, reservasi aktif -> koordinat navigasi ikut pin profil (profile_newer_pin), teks tetap kartu', () => {
    const card = {
      id: 'card-1',
      address: 'Jl. Kartu No. 1',
      kelurahan: 'Wonokromo',
      kecamatan: 'Wonokromo',
      kota: 'Surabaya',
      lat: -7.3,
      lng: 112.7,
      location_source: 'estimated_area',
      distance_km: 10,
      ongkir: 15000,
      last_used_at: '2026-10-01T08:00:00.000Z',
      created_at: '2026-09-01T08:00:00.000Z',
    };
    const customer = {
      lat: -7.25,
      lng: 112.75,
      kelurahan: 'Gubeng',
      kecamatan: 'Gubeng',
      kota: 'Surabaya',
      location_source: 'gps_pin',
      preferences: {
        address: 'Jl. Profil No. 9',
        location_source: 'gps_pin',
        location_updated_at: '2026-12-20T08:00:00.000Z',
      },
    };

    const effectiveAddr = buildEffectiveTaskAddress(card, customer);
    // Teks alamat tetap kartu (rumah beda, A-015)
    expect(effectiveAddr.address).toBe('Jl. Kartu No. 1');

    const nav = resolveTaskNavCoords({ effectiveAddr, rawCard: card, customer, isActive: true });
    expect(nav.addressSource).toBe('profile_newer_pin');
    expect(nav.lat).toBe(-7.25);
    expect(nav.lng).toBe(112.75);
  });

  it('kartu tanpa lat/lng -> koordinat navigasi jatuh ke customer (root) tanpa crash', () => {
    const card = {
      id: 'card-nocoord',
      address: 'Jl. Tanpa Koordinat',
      kelurahan: 'Waru',
      kecamatan: 'Waru',
      kota: 'Sidoarjo',
      lat: null,
      lng: null,
      location_source: 'manual_staff',
      distance_km: null,
      ongkir: 20000,
      last_used_at: '2026-10-01T08:00:00.000Z',
      created_at: '2026-09-01T08:00:00.000Z',
    };
    const customer = {
      lat: -7.32,
      lng: 112.77,
      kelurahan: 'Rungkut',
      kecamatan: 'Rungkut',
      kota: 'Surabaya',
      location_source: 'estimated_area',
      preferences: {},
    };

    const effectiveAddr = buildEffectiveTaskAddress(card, customer);
    const nav = resolveTaskNavCoords({ effectiveAddr, rawCard: card, customer, isActive: true });

    // Koordinat jatuh ke root customer.
    expect(nav.lat).toBe(-7.32);
    expect(nav.lng).toBe(112.77);
    // Tidak crash & tetap mengembalikan sumber alamat kartu.
    expect(nav.addressSource).toBe('card');
  });

  it('tanpa kartu (effectiveAddr null) -> nav pakai koordinat customer, tidak crash', () => {
    const customer = {
      lat: -7.32,
      lng: 112.77,
      kelurahan: 'Rungkut',
      kecamatan: 'Rungkut',
      kota: 'Surabaya',
      location_source: 'estimated_area',
      preferences: {},
    };

    const nav = resolveTaskNavCoords({ effectiveAddr: null, rawCard: null, customer, isActive: true });
    expect(nav.lat).toBe(-7.32);
    expect(nav.lng).toBe(112.77);
  });

  it('reservasi non-aktif -> tetap pakai kartu walau profil gps_pin lebih baru', () => {
    const card = {
      id: 'card-1',
      address: 'Jl. Kartu No. 1',
      kelurahan: 'Wonokromo',
      kecamatan: 'Wonokromo',
      kota: 'Surabaya',
      lat: -7.3,
      lng: 112.7,
      location_source: 'estimated_area',
      last_used_at: '2026-10-01T08:00:00.000Z',
      created_at: '2026-09-01T08:00:00.000Z',
    };
    const customer = {
      lat: -7.25,
      lng: 112.75,
      location_source: 'gps_pin',
      preferences: {
        address: 'Jl. Profil No. 9',
        location_source: 'gps_pin',
        location_updated_at: '2026-12-20T08:00:00.000Z',
      },
    };

    const effectiveAddr = buildEffectiveTaskAddress(card, customer);
    const nav = resolveTaskNavCoords({ effectiveAddr, rawCard: card, customer, isActive: false });
    expect(nav.addressSource).toBe('card');
    expect(nav.lat).toBe(-7.3);
  });
});
