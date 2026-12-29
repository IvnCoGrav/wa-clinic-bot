import { describe, it, expect } from 'vitest';
import {
  buildRootProjectionFromPrimary,
  type RootProjectionColumns,
  type RootProjectionPreferences,
} from '../../src/domain/customer-address/root-projection';
import type { SavedCustomerAddress } from '../../src/domain/customer-address/types';

function mkPrimary(over: Partial<SavedCustomerAddress> = {}): SavedCustomerAddress {
  const now = new Date().toISOString();
  return {
    id: over.id ?? 'addr-1',
    label: over.label ?? 'Rumah',
    address: over.address ?? 'Jl. Mawar No. 1',
    kelurahan: 'kelurahan' in over ? (over.kelurahan ?? null) : 'Rungkut Kidul',
    kecamatan: 'kecamatan' in over ? (over.kecamatan ?? null) : 'Rungkut',
    kota: 'kota' in over ? (over.kota ?? null) : 'Surabaya',
    lat: 'lat' in over ? (over.lat ?? null) : -7.3201,
    lng: 'lng' in over ? (over.lng ?? null) : 112.7701,
    distanceKm: 'distanceKm' in over ? (over.distanceKm ?? null) : 5.2,
    ongkir: 'ongkir' in over ? (over.ongkir ?? null) : 15000,
    landmark: 'landmark' in over ? (over.landmark ?? null) : 'Pagar hitam',
    locationSource: 'locationSource' in over ? (over.locationSource ?? null) : 'gps_pin',
    isPrimary: over.isPrimary ?? true,
    createdAt: over.createdAt ?? now,
    lastUsedAt: over.lastUsedAt ?? now,
  };
}

function mkCustomer(over: any = {}) {
  return {
    kelurahan: 'kelurahan' in over ? (over.kelurahan ?? null) : 'Rungkut Kidul',
    kecamatan: 'kecamatan' in over ? (over.kecamatan ?? null) : 'Rungkut',
    kota: 'kota' in over ? (over.kota ?? null) : 'Surabaya',
    lat: 'lat' in over ? (over.lat ?? null) : -7.3201,
    lng: 'lng' in over ? (over.lng ?? null) : 112.7701,
    distance_km: 'distance_km' in over ? (over.distance_km ?? null) : 5.2,
    ongkir: 'ongkir' in over ? (over.ongkir ?? null) : 15000,
    location_source: 'location_source' in over ? (over.location_source ?? null) : 'gps_pin',
    preferences: over.preferences ?? {
      address: 'Jl. Mawar No. 1',
      full_address: 'Jl. Mawar No. 1',
      landmark: 'Pagar hitam',
      address_notes: 'Pagar hitam',
    },
  };
}

describe('buildRootProjectionFromPrimary', () => {
  it('promosi kartu kedua (Rungkut → Sidoarjo: beda wilayah + koordinat) memproyeksikan kolom & preferences dari kartu', () => {
    const customer = mkCustomer();
    const primary = mkPrimary({
      id: 'addr-2',
      address: 'Jl. Kenanga No.5',
      kelurahan: 'Waru',
      kecamatan: 'Waru',
      kota: 'Sidoarjo',
      lat: -7.355,
      lng: 112.728,
      distanceKm: 12.4,
      ongkir: 25000,
      landmark: 'Dekat masjid',
      locationSource: 'estimated_area',
    });

    const result = buildRootProjectionFromPrimary(customer, primary);

    expect(result).not.toBeNull();
    expect(result!.changed).toBe(true);
    expect(result!.columns).toEqual<RootProjectionColumns>({
      kelurahan: 'Waru',
      kecamatan: 'Waru',
      kota: 'Sidoarjo',
      lat: -7.355,
      lng: 112.728,
      distance_km: 12.4,
      ongkir: 25000,
      location_source: 'estimated_area',
    });
    expect(result!.preferences).toEqual<RootProjectionPreferences>({
      address: 'Jl. Kenanga No.5',
      full_address: 'Jl. Kenanga No.5',
      landmark: 'Dekat masjid',
      address_notes: 'Dekat masjid',
    });
  });

  it('kartu tanpa koordinat sementara root ber-GPS -> null semua geo (anti hibrida)', () => {
    const customer = mkCustomer({
      lat: -7.3201,
      lng: 112.7701,
      distance_km: 5.2,
      ongkir: 15000,
      location_source: 'gps_pin',
    });
    const primary = mkPrimary({
      address: 'Jl. Kenanga No.5',
      kelurahan: 'Waru',
      kecamatan: 'Waru',
      kota: 'Sidoarjo',
      lat: null,
      lng: null,
      distanceKm: null,
      ongkir: null,
      locationSource: null,
      landmark: null,
    });

    const result = buildRootProjectionFromPrimary(customer, primary)!;

    expect(result.columns.lat).toBeNull();
    expect(result.columns.lng).toBeNull();
    expect(result.columns.distance_km).toBeNull();
    expect(result.columns.ongkir).toBeNull();
    expect(result.columns.location_source).toBeNull();
    // wilayah tetap ikut kartu (bukan root lama)
    expect(result.columns.kelurahan).toBe('Waru');
    expect(result.columns.kecamatan).toBe('Waru');
    expect(result.columns.kota).toBe('Sidoarjo');
    expect(result.changed).toBe(true);
  });

  it('titik kartu sama dengan root, kartu distanceKm/ongkir/locationSource null -> pertahankan nilai root', () => {
    const customer = mkCustomer({
      lat: -7.3201,
      lng: 112.7701,
      distance_km: 5.2,
      ongkir: 15000,
      location_source: 'gps_pin',
    });
    const primary = mkPrimary({
      // titik sama
      lat: -7.3201,
      lng: 112.7701,
      distanceKm: null,
      ongkir: null,
      locationSource: null,
      // field lain sama dengan root
      address: 'Jl. Mawar No. 1',
      kelurahan: 'Rungkut Kidul',
      kecamatan: 'Rungkut',
      kota: 'Surabaya',
      landmark: 'Pagar hitam',
    });

    const result = buildRootProjectionFromPrimary(customer, primary)!;

    expect(result.columns.distance_km).toBe(5.2);
    expect(result.columns.ongkir).toBe(15000);
    expect(result.columns.location_source).toBe('gps_pin');
    expect(result.changed).toBe(false);
  });

  it('titik kartu sama tapi ongkir kartu baru -> nilai kartu menang; changed:true', () => {
    const customer = mkCustomer({ distance_km: 5.2, ongkir: 15000, location_source: 'gps_pin' });
    const primary = mkPrimary({
      lat: -7.3201,
      lng: 112.7701,
      distanceKm: null,
      ongkir: 20000, // baru
      locationSource: null,
      address: 'Jl. Mawar No. 1',
      kelurahan: 'Rungkut Kidul',
      kecamatan: 'Rungkut',
      kota: 'Surabaya',
      landmark: 'Pagar hitam',
    });

    const result = buildRootProjectionFromPrimary(customer, primary)!;

    expect(result.columns.ongkir).toBe(20000);
    expect(result.columns.distance_km).toBe(5.2); // tetap dari root (titik sama, kartu null)
    expect(result.columns.location_source).toBe('gps_pin');
    expect(result.changed).toBe(true);
  });

  it('primary null/undefined -> return null; customer null -> return null', () => {
    const customer = mkCustomer();
    const primary = mkPrimary();

    expect(buildRootProjectionFromPrimary(customer, null)).toBeNull();
    expect(buildRootProjectionFromPrimary(customer, undefined)).toBeNull();
    expect(buildRootProjectionFromPrimary(null, primary)).toBeNull();
    expect(buildRootProjectionFromPrimary(undefined, primary)).toBeNull();
  });

  it('kartu identik dengan root -> changed:false (idempoten, panggil 2x)', () => {
    const customer = mkCustomer();
    const primary = mkPrimary({
      address: 'Jl. Mawar No. 1',
      kelurahan: 'Rungkut Kidul',
      kecamatan: 'Rungkut',
      kota: 'Surabaya',
      lat: -7.3201,
      lng: 112.7701,
      distanceKm: 5.2,
      ongkir: 15000,
      landmark: 'Pagar hitam',
      locationSource: 'gps_pin',
    });

    const r1 = buildRootProjectionFromPrimary(customer, primary)!;
    const r2 = buildRootProjectionFromPrimary(customer, primary)!;

    expect(r1.changed).toBe(false);
    expect(r2.changed).toBe(false);
    expect(r1.columns).toEqual(r2.columns);
    expect(r1.preferences).toEqual(r2.preferences);
  });

  it('ongkir kartu float (12000.4) -> dibulatkan (12000)', () => {
    const customer = mkCustomer({ ongkir: 99999 });
    const primary = mkPrimary({ ongkir: 12000.4 as any, lat: -7.4, lng: 112.8 });

    const result = buildRootProjectionFromPrimary(customer, primary)!;
    expect(result.columns.ongkir).toBe(12000);
  });

  it('kelurahan/kecamatan null di kartu -> tidak mewarisi root', () => {
    const customer = mkCustomer({ kelurahan: 'Rungkut Kidul', kecamatan: 'Rungkut', kota: 'Surabaya' });
    const primary = mkPrimary({
      kelurahan: null,
      kecamatan: null,
      kota: 'Sidoarjo',
      lat: -7.35,
      lng: 112.72,
    });

    const result = buildRootProjectionFromPrimary(customer, primary)!;
    expect(result.columns.kelurahan).toBeNull();
    expect(result.columns.kecamatan).toBeNull();
    expect(result.columns.kota).toBe('Sidoarjo');
  });

  it('landmark kartu null -> preferences.landmark/address_notes null (tidak menyisakan landmark lama)', () => {
    const customer = mkCustomer({
      preferences: { address: 'Jl. Lama', full_address: 'Jl. Lama', landmark: 'Pagar lama', address_notes: 'Pagar lama' },
    });
    const primary = mkPrimary({ landmark: null, lat: -7.35, lng: 112.72 });

    const result = buildRootProjectionFromPrimary(customer, primary)!;
    expect(result.preferences.landmark).toBeNull();
    expect(result.preferences.address_notes).toBeNull();
  });
});
