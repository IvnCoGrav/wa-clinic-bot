/**
 * DOM-02: Proyeksi kartu alamat primary -> kolom root Customer + preferences alamat.
 *
 * Kontrak:
 * - Root = proyeksi deterministik dari kartu primary (SSOT customer_addresses).
 * - Tidak boleh ada data hibrida (koordinat rumah lama + teks rumah baru):
 *   nilai kartu dipakai apa adanya, termasuk null.
 * - Bila titik kartu identik dengan titik root sekarang (toleransi 1e-6),
 *   distance_km/ongkir/location_source yang null di kartu dipertahankan dari root.
 * - Tanpa perubahan berarti changed:false (idempoten).
 */
import type { SavedCustomerAddress } from './types';

export interface RootProjectionColumns {
  kelurahan: string | null;
  kecamatan: string | null;
  kota: string | null;
  lat: number | null;
  lng: number | null;
  distance_km: number | null;
  ongkir: number | null;
  location_source: 'gps_pin' | 'estimated_area' | 'manual_staff' | null;
}

export interface RootProjectionPreferences {
  address: string;
  full_address: string;
  landmark: string | null;
  address_notes: string | null;
}

export interface RootProjectionResult {
  columns: RootProjectionColumns;
  preferences: RootProjectionPreferences;
  changed: boolean;
}

type RootProjectionCustomer = {
  kelurahan: string | null;
  kecamatan: string | null;
  kota: string | null;
  lat: number | null;
  lng: number | null;
  distance_km: number | null;
  ongkir: number | null;
  location_source: 'gps_pin' | 'estimated_area' | 'manual_staff' | null;
  preferences?: unknown;
};

const EPS = 1e-6;

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function samePoint(
  aLat: number | null,
  aLng: number | null,
  bLat: number | null,
  bLng: number | null,
): boolean {
  if (aLat == null || aLng == null || bLat == null || bLng == null) return false;
  return Math.abs(aLat - bLat) <= EPS && Math.abs(aLng - bLng) <= EPS;
}

function numEqual(a: number | null, b: number | null): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return Math.abs(a - b) <= EPS;
}

function strOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return value;
}

function readPrefs(preferences: unknown): RootProjectionPreferences {
  const p = (preferences && typeof preferences === 'object' ? preferences : {}) as Record<string, unknown>;
  const address = typeof p.address === 'string' ? p.address : '';
  const fullAddress = typeof p.full_address === 'string' ? p.full_address : '';
  const landmark = strOrNull(p.landmark ?? null);
  const addressNotes = strOrNull(p.address_notes ?? null);
  return {
    address,
    full_address: fullAddress,
    landmark,
    address_notes: addressNotes,
  };
}

export function buildRootProjectionFromPrimary(
  customer: RootProjectionCustomer | null | undefined,
  primary: SavedCustomerAddress | null | undefined,
): RootProjectionResult | null {
  if (!customer || !primary) return null;

  const primaryLat = num(primary.lat);
  const primaryLng = num(primary.lng);
  const rootLat = num(customer.lat);
  const rootLng = num(customer.lng);
  const same = samePoint(primaryLat, primaryLng, rootLat, rootLng);

  const primaryDistanceKm = num(primary.distanceKm);
  const primaryOngkir = num(primary.ongkir);
  const rootDistanceKm = num(customer.distance_km);
  const rootOngkir = num(customer.ongkir);

  const distance_km = primaryDistanceKm ?? (same ? rootDistanceKm : null);
  const ongkir = primaryOngkir != null ? Math.round(primaryOngkir) : (same ? (rootOngkir != null ? Math.round(rootOngkir) : null) : null);
  const location_source = primary.locationSource ?? (same ? (customer.location_source ?? null) : null);

  const columns: RootProjectionColumns = {
    kelurahan: primary.kelurahan ?? null,
    kecamatan: primary.kecamatan ?? null,
    kota: primary.kota ?? null,
    lat: primaryLat,
    lng: primaryLng,
    distance_km,
    ongkir,
    location_source,
  };

  const trimmedAddress = String(primary.address ?? '').trim();
  const landmark = primary.landmark ?? null;
  const preferences: RootProjectionPreferences = {
    address: trimmedAddress,
    full_address: trimmedAddress,
    landmark,
    address_notes: landmark,
  };

  const currentPrefs = readPrefs(customer.preferences);

  const changed =
    (customer.kelurahan ?? null) !== columns.kelurahan ||
    (customer.kecamatan ?? null) !== columns.kecamatan ||
    (customer.kota ?? null) !== columns.kota ||
    !numEqual(rootLat, columns.lat) ||
    !numEqual(rootLng, columns.lng) ||
    !numEqual(rootDistanceKm, columns.distance_km) ||
    (rootOngkir != null ? Math.round(rootOngkir) : null) !== columns.ongkir ||
    (customer.location_source ?? null) !== columns.location_source ||
    currentPrefs.address !== preferences.address ||
    currentPrefs.full_address !== preferences.full_address ||
    (currentPrefs.landmark ?? null) !== preferences.landmark ||
    (currentPrefs.address_notes ?? null) !== preferences.address_notes;

  return { columns, preferences, changed };
}
