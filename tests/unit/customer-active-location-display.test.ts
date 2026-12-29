import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { buildLocationBadgeSource, patchActiveLocationForLocationUpdate, resolveCustomerActiveLocation } from '../../packages/admin-dashboard/src/utils/customerActiveLocation';
import { getLocationBadgeConfig, resolveEffectiveLocationSource } from '../../packages/admin-dashboard/src/utils/geoUtils';

describe('resolveCustomerActiveLocation', () => {
  it('skenario bug: reservasi aktif pakai kartu Sidoarjo, bukan root Rungkut', () => {
    const result = resolveCustomerActiveLocation({
      address: 'Jl. Rungkut Lama',
      kelurahan: 'Rungkut',
      kecamatan: 'Rungkut',
      kota: 'Surabaya',
      lat: -7.32,
      lng: 112.79,
      distance_km: 5,
      ongkir: 10000,
      location_source: 'estimated_area',
      primary_address: {
        id: 'card-primary',
        label: 'Rumah Rungkut',
        address: 'Jl. Rungkut Lama',
        kelurahan: 'Rungkut',
        kecamatan: 'Rungkut',
        kota: 'Surabaya',
        lat: -7.32,
        lng: 112.79,
        distanceKm: 5,
        ongkir: 10000,
        locationSource: 'estimated_area',
      },
      active_reservation_id: 'res-1',
      active_location: {
        source: 'reservation_card',
        reservationId: 'res-1',
        cardId: 'card-2',
        label: 'Rumah Waru',
        address: 'Jl. Kenanga No.5',
        kelurahan: null,
        kecamatan: 'Waru',
        kota: 'Sidoarjo',
        lat: -7.35,
        lng: 112.72,
        distanceKm: 18,
        ongkir: 25000,
        landmark: null,
        locationSource: 'manual_staff',
      },
    });

    expect(result.source).toBe('reservation_card');
    expect(result.heading).toBe('Alamat Treatment Aktif');
    expect(result.isReservationFallback).toBe(false);
    expect(result.reservationId).toBe('res-1');
    expect(result.cardId).toBe('card-2');
    expect(result.label).toBe('Rumah Waru');
    expect(result.address).toBe('Jl. Kenanga No.5');
    expect(result.kecamatan).toBe('Waru');
    expect(result.kota).toBe('Sidoarjo');
    expect(result.lat).toBe(-7.35);
    expect(result.lng).toBe(112.72);
    expect(result.distanceKm).toBe(18);
    expect(result.ongkir).toBe(25000);
    expect(result.locationSource).toBe('manual_staff');
  });

  it('tanpa reservasi aktif memakai alamat utama (primary card)', () => {
    const result = resolveCustomerActiveLocation({
      active_location: {
        source: 'primary_card',
        reservationId: null,
        cardId: 'card-p',
        label: 'Rumah Utama',
        address: 'Jl. Sidoarjo',
        kecamatan: 'Waru',
        kota: 'Sidoarjo',
        lat: -7.35,
        lng: 112.72,
        distanceKm: 18,
        ongkir: 25000,
        locationSource: 'gps_pin',
      },
    });

    expect(result.source).toBe('primary_card');
    expect(result.heading).toBe('Alamat Utama');
    expect(result.isReservationFallback).toBe(false);
    expect(result.reservationId).toBeNull();
    expect(result.cardId).toBe('card-p');
    expect(result.address).toBe('Jl. Sidoarjo');
  });

  it('reservasi aktif tanpa kartu tertaut fallback ke alamat utama dengan keterangan', () => {
    const result = resolveCustomerActiveLocation({
      active_location: {
        source: 'primary_card',
        reservationId: 'res-1',
        cardId: 'card-primary',
        label: 'Rumah Utama',
        address: 'Jl. Rungkut',
        kecamatan: 'Rungkut',
        kota: 'Surabaya',
        lat: -7.32,
        lng: 112.79,
        distanceKm: 5,
        ongkir: 10000,
        locationSource: 'estimated_area',
      },
    });

    expect(result.source).toBe('primary_card');
    expect(result.heading).toBe('Alamat Utama');
    expect(result.isReservationFallback).toBe(true);
    expect(result.reservationId).toBe('res-1');
  });

  it('active_location source root tanpa buku alamat memakai root/prefs', () => {
    const result = resolveCustomerActiveLocation({
      active_location: {
        source: 'root',
        reservationId: null,
        cardId: null,
        label: null,
        address: 'Jl. Manual',
        kelurahan: 'Tambaksari',
        kecamatan: 'Tambaksari',
        kota: 'Surabaya',
        lat: -7.25,
        lng: 112.75,
        distanceKm: 3,
        ongkir: 5000,
        landmark: 'Dekat masjid',
        locationSource: 'manual_staff',
      },
    });

    expect(result.source).toBe('root');
    expect(result.heading).toBe('Alamat Utama');
    expect(result.address).toBe('Jl. Manual');
    expect(result.landmark).toBe('Dekat masjid');
    expect(result.locationSource).toBe('manual_staff');
  });

  it('payload lama tanpa active_location tapi punya primary_address fallback ke primary', () => {
    const result = resolveCustomerActiveLocation({
      primary_address: {
        id: 'card-p',
        label: 'Rumah',
        address: 'Jl. Kenanga No.5',
        kecamatan: 'Waru',
        kota: 'Sidoarjo',
        lat: -7.35,
        lng: 112.72,
        distanceKm: 18,
        ongkir: 25000,
        locationSource: 'manual_staff',
      },
      address: 'Jl. Rungkut Lama',
      lat: -7.32,
      lng: 112.79,
    });

    expect(result.source).toBe('primary_card');
    expect(result.cardId).toBe('card-p');
    expect(result.address).toBe('Jl. Kenanga No.5');
    expect(result.lat).toBe(-7.35);
  });

  it('payload tanpa active_location dan primary_address fallback ke root/preferences', () => {
    const result = resolveCustomerActiveLocation({
      address: 'Jl. Rungkut Lama',
      kecamatan: 'Rungkut',
      kota: 'Surabaya',
      lat: -7.32,
      lng: 112.79,
      distance_km: 5,
      ongkir: 10000,
      location_source: 'estimated_area',
      preferences: { address: 'Jl. Pref', landmark: 'Pagar hitam' },
    });

    expect(result.source).toBe('root');
    expect(result.heading).toBe('Alamat Utama');
    expect(result.address).toBe('Jl. Pref');
    expect(result.landmark).toBe('Pagar hitam');
    expect(result.lat).toBe(-7.32);
    expect(result.distanceKm).toBe(5);
    expect(result.ongkir).toBe(10000);
  });

  it('active_location ada tapi lat/lng null tidak diwarisi dari root', () => {
    const result = resolveCustomerActiveLocation({
      lat: -7.32,
      lng: 112.79,
      active_location: {
        source: 'reservation_card',
        reservationId: 'res-1',
        cardId: 'card-2',
        label: 'Rumah Waru',
        address: 'Jl. Kenanga No.5',
        kecamatan: 'Waru',
        kota: 'Sidoarjo',
        lat: null,
        lng: null,
        distanceKm: null,
        ongkir: null,
        locationSource: 'estimated_area',
      },
    });

    expect(result.lat).toBeNull();
    expect(result.lng).toBeNull();
    expect(result.distanceKm).toBeNull();
    expect(result.ongkir).toBeNull();
    expect(result.address).toBe('Jl. Kenanga No.5');
  });

  it('M1: reservasi aktif tanpa kartu dan fallback root tetap ditandai fallback', () => {
    const result = resolveCustomerActiveLocation({
      active_location: {
        source: 'root',
        reservationId: 'res-1',
        cardId: null,
        label: null,
        address: 'Jl. Root',
        kecamatan: 'Rungkut',
        kota: 'Surabaya',
        lat: -7.32,
        lng: 112.79,
        distanceKm: 5,
        ongkir: 10000,
        locationSource: 'estimated_area',
      },
    });

    expect(result.source).toBe('root');
    expect(result.reservationId).toBe('res-1');
    expect(result.isReservationFallback).toBe(true);
  });

  it('data kotor (string angka, field hilang) tidak throw dan dinormalisasi', () => {
    const result = resolveCustomerActiveLocation({
      active_location: {
        source: 'reservation_card',
        reservationId: 123,
        cardId: 'card-x',
        label: '  Rumah  ',
        address: '  Jl. A  ',
        kecamatan: '',
        kota: 'Sidoarjo',
        lat: '-7.35',
        lng: '112.72',
        distanceKm: '18.5',
        ongkir: '25000',
        locationSource: 'manual_staff',
      },
    });

    expect(result.reservationId).toBeNull(); // number bukan string -> null
    expect(result.label).toBe('Rumah');
    expect(result.address).toBe('Jl. A');
    expect(result.kecamatan).toBeNull();
    expect(result.lat).toBe(-7.35);
    expect(result.lng).toBe(112.72);
    expect(result.distanceKm).toBe(18.5);
    expect(result.ongkir).toBe(25000);
  });
});

describe('source guard: CustomerDetailPanel memakai resolver aktif', () => {
  const file = fs.readFileSync(
    path.join(process.cwd(), 'packages/admin-dashboard/src/components/livechat/CustomerDetailPanel.tsx'),
    'utf8',
  );

  it('CustomerDetailPanel.tsx memanggil resolveCustomerActiveLocation', () => {
    expect(file).toContain('resolveCustomerActiveLocation');
    expect(file).toContain('activeLocation');
  });

  it('S2: fallback selectedChat hanya untuk source root (kecamatan/kota)', () => {
    expect(file).toContain("activeLocation.source === 'root' ? selectedChat?.kecamatan");
    expect(file).toContain("activeLocation.source === 'root' ? selectedChat?.kota");
  });

  it('T2: badge memakai buildLocationBadgeSource (tidak mewarisi effective_location_source root)', () => {
    expect(file).toContain('buildLocationBadgeSource(activeLocation, customerDetailData)');
    expect(file).not.toContain("...(customerDetailData || {}), location_source: activeLocation.locationSource");
  });
});

describe('T2: buildLocationBadgeSource tidak bocor sumber root', () => {
  it('kartu gps_pin menang atas root estimated_area (badge mengikuti kartu)', () => {
    const active = resolveCustomerActiveLocation({
      effective_location_source: 'estimated_area',
      location_source: 'estimated_area',
      active_location: {
        source: 'reservation_card',
        reservationId: 'res-1',
        cardId: 'card-2',
        address: 'Jl. Kenanga',
        locationSource: 'gps_pin',
      },
    });
    const badgeSource = buildLocationBadgeSource(active, {
      effective_location_source: 'estimated_area',
      location_source: 'estimated_area',
    });
    expect(badgeSource).toEqual({ location_source: 'gps_pin', effective_location_source: 'gps_pin' });
    expect(resolveEffectiveLocationSource(badgeSource)).toBe('gps_pin');
    const cfg = getLocationBadgeConfig(badgeSource);
    expect(cfg.source).toBe('gps_pin');
    expect(cfg.label).toContain('Titik Presisi');
  });

  it('kartu tanpa locationSource => badge netral (root tidak dipakai)', () => {
    const active = resolveCustomerActiveLocation({
      effective_location_source: 'gps_pin',
      active_location: {
        source: 'reservation_card',
        reservationId: 'res-1',
        cardId: 'card-2',
        address: 'Jl. Kenanga',
        locationSource: null,
      },
    });
    const badgeSource = buildLocationBadgeSource(active, {
      effective_location_source: 'gps_pin',
      location_source: 'gps_pin',
    });
    expect(badgeSource).toBeNull();
    // Sumber null tidak boleh jatuh ke gps_pin root; hasil badge netral/default.
    const cfg = getLocationBadgeConfig(badgeSource);
    expect(cfg.source).toBeNull();
    expect(cfg.label).not.toContain('Titik Presisi');
  });

  it('source root tetap memakai data root (termasuk effective_location_source)', () => {
    const active = resolveCustomerActiveLocation({
      effective_location_source: 'estimated_area',
      location_source: 'estimated_area',
      address: 'Jl. Root',
    });
    const rootData = { effective_location_source: 'estimated_area', location_source: 'estimated_area' };
    const badgeSource = buildLocationBadgeSource(active, rootData);
    expect(badgeSource).toBe(rootData);
    expect(resolveEffectiveLocationSource(badgeSource)).toBe('estimated_area');
  });
});

describe('T3: patchActiveLocationForLocationUpdate', () => {
  const baseReservationCard = {
    source: 'reservation_card',
    reservationId: 'res-1',
    cardId: 'card-2',
    label: 'Rumah Waru',
    address: 'Jl. Kenanga',
    kecamatan: 'Waru',
    kota: 'Sidoarjo',
    lat: -7.35,
    lng: 112.72,
    distanceKm: 18,
    ongkir: 25000,
    landmark: null,
    locationSource: 'estimated_area',
  };

  it('mem-patch reservation_card saat reservationId cocok (SSE staff-location)', () => {
    const next = patchActiveLocationForLocationUpdate(
      baseReservationCard,
      { lat: -7.36, lng: 112.73, distanceKm: 19, ongkir: 26000, landmark: 'Pagar hitam', locationSource: 'manual_staff' },
      'res-1',
    );
    expect(next.lat).toBe(-7.36);
    expect(next.lng).toBe(112.73);
    expect(next.distanceKm).toBe(19);
    expect(next.ongkir).toBe(26000);
    expect(next.landmark).toBe('Pagar hitam');
    expect(next.locationSource).toBe('manual_staff');
    // field identitas kartu tetap
    expect(next.source).toBe('reservation_card');
    expect(next.cardId).toBe('card-2');
    expect(next.reservationId).toBe('res-1');
    expect(next.address).toBe('Jl. Kenanga');
  });

  it('TIDAK mem-patch reservation_card saat reservationId beda (anti-bocor lintas reservasi)', () => {
    const next = patchActiveLocationForLocationUpdate(
      baseReservationCard,
      { lat: -7.99, lng: 111.11, distanceKm: 99, ongkir: 99999, locationSource: 'manual_staff' },
      'res-lain',
    );
    expect(next).toBe(baseReservationCard);
  });

  it('TIDAK mem-patch reservation_card saat reservationId payload tidak ada', () => {
    const next = patchActiveLocationForLocationUpdate(
      baseReservationCard,
      { lat: -7.99, lng: 111.11, distanceKm: 99, ongkir: 99999, locationSource: 'manual_staff' },
      undefined,
    );
    expect(next).toBe(baseReservationCard);
  });

  it('tetap mem-patch root/primary_card (tanpa reservationId)', () => {
    const root = { source: 'primary_card', reservationId: null, cardId: 'c1', lat: -7.1, lng: 112.1, distanceKm: 1, ongkir: 1000, locationSource: 'estimated_area' };
    const next = patchActiveLocationForLocationUpdate(root, { lat: -7.2, lng: 112.2, distanceKm: 2, ongkir: 2000, locationSource: 'gps_pin' }, undefined);
    expect(next.lat).toBe(-7.2);
    expect(next.locationSource).toBe('gps_pin');
  });

  it('coordsUpdated false: locationSource null tidak menimpa sumber kartu', () => {
    const next = patchActiveLocationForLocationUpdate(
      baseReservationCard,
      { lat: -7.36, lng: 112.73, distanceKm: 19, ongkir: 26000, locationSource: null },
      'res-1',
    );
    expect(next.locationSource).toBe('estimated_area');
  });
});

describe('M-1: normalisasi source refresh mentah ke enum active_location', () => {
  it('memetakan source mentah refresh ke gps_pin/estimated_area/manual_staff', () => {
    expect(resolveEffectiveLocationSource('bidan_shareloc')).toBe('gps_pin');
    expect(resolveEffectiveLocationSource('customer_shareloc')).toBe('gps_pin');
    expect(resolveEffectiveLocationSource('url_coords')).toBe('gps_pin');
    expect(resolveEffectiveLocationSource('geocoding')).toBe('estimated_area');
    expect(resolveEffectiveLocationSource('db_coords')).toBe('estimated_area');
    expect(resolveEffectiveLocationSource('url_text_geocoded')).toBe('estimated_area');
    expect(resolveEffectiveLocationSource('manual_staff')).toBe('manual_staff');
  });

  it('patch refresh memakai source ternormalisasi (bukan string mentah)', () => {
    const al = { source: 'primary_card', reservationId: null, cardId: 'c1', lat: 0, lng: 0, distanceKm: 0, ongkir: 0, locationSource: 'estimated_area' };
    const next = patchActiveLocationForLocationUpdate(al, { locationSource: resolveEffectiveLocationSource('bidan_shareloc') }, undefined);
    expect(next.locationSource).toBe('gps_pin');
  });
});
