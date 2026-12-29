/**
 * Resolusi tampilan kartu "ALAMAT & LOKASI" dari payload GET /customers/:id.
 * Prioritas: active_location (resolver backend) -> primary_address (kompat
 * mundur) -> root/preferences. Tidak pernah fallback koordinat root ketika
 * sumber kartu ada tetapi koordinatnya kosong (anti tampilan rumah lama).
 */
export interface CustomerActiveLocation {
  source: 'reservation_card' | 'primary_card' | 'root';
  heading: string; // 'Alamat Treatment Aktif' | 'Alamat Utama'
  isReservationFallback: boolean; // reservasi aktif ada tapi tanpa kartu -> memakai alamat utama
  reservationId: string | null;
  cardId: string | null;
  label: string | null;
  address: string;
  kelurahan: string | null;
  kecamatan: string | null;
  kota: string | null;
  distanceKm: number | null;
  ongkir: number | null;
  lat: number | null;
  lng: number | null;
  landmark: string | null;
  locationSource: 'gps_pin' | 'estimated_area' | 'manual_staff' | null;
}

function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function strOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function strOrEmpty(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeSource(value: unknown): 'reservation_card' | 'primary_card' | 'root' {
  if (value === 'reservation_card' || value === 'primary_card' || value === 'root') return value;
  return 'root';
}

function normalizeLocationSource(value: unknown): 'gps_pin' | 'estimated_area' | 'manual_staff' | null {
  if (value === 'gps_pin' || value === 'estimated_area' || value === 'manual_staff') return value;
  return null;
}

function fromActiveLocation(active: any): CustomerActiveLocation {
  const source = normalizeSource(active?.source);
  const reservationId = strOrNull(active?.reservationId);
  return {
    source,
    heading: source === 'reservation_card' ? 'Alamat Treatment Aktif' : 'Alamat Utama',
    // M1: fallback juga berlaku saat reservasi aktif ada tapi sumber jatuh ke root (tanpa kartu).
    isReservationFallback: Boolean(reservationId) && source !== 'reservation_card',
    reservationId,
    cardId: strOrNull(active?.cardId),
    label: strOrNull(active?.label),
    address: strOrEmpty(active?.address),
    kelurahan: strOrNull(active?.kelurahan),
    kecamatan: strOrNull(active?.kecamatan),
    kota: strOrNull(active?.kota),
    distanceKm: numOrNull(active?.distanceKm),
    ongkir: numOrNull(active?.ongkir),
    lat: numOrNull(active?.lat),
    lng: numOrNull(active?.lng),
    landmark: strOrNull(active?.landmark),
    locationSource: normalizeLocationSource(active?.locationSource),
  };
}

function fromPrimaryAddress(primary: any): CustomerActiveLocation {
  return {
    source: 'primary_card',
    heading: 'Alamat Utama',
    isReservationFallback: false,
    reservationId: null,
    cardId: strOrNull(primary?.id ?? primary?.cardId),
    label: strOrNull(primary?.label),
    address: strOrEmpty(primary?.address),
    kelurahan: strOrNull(primary?.kelurahan),
    kecamatan: strOrNull(primary?.kecamatan),
    kota: strOrNull(primary?.kota),
    distanceKm: numOrNull(primary?.distanceKm),
    ongkir: numOrNull(primary?.ongkir),
    lat: numOrNull(primary?.lat),
    lng: numOrNull(primary?.lng),
    landmark: strOrNull(primary?.landmark),
    locationSource: normalizeLocationSource(primary?.locationSource),
  };
}

function fromRoot(data: any): CustomerActiveLocation {
  const prefs = data?.preferences && typeof data.preferences === 'object' ? data.preferences : {};
  return {
    source: 'root',
    heading: 'Alamat Utama',
    isReservationFallback: false,
    reservationId: null,
    cardId: null,
    label: null,
    address: strOrEmpty(prefs?.address || prefs?.full_address || data?.address),
    kelurahan: strOrNull(data?.kelurahan ?? prefs?.kelurahan),
    kecamatan: strOrNull(data?.kecamatan ?? prefs?.kecamatan),
    kota: strOrNull(data?.kota ?? prefs?.kota),
    distanceKm: numOrNull(prefs?.distance_km ?? data?.distance_km),
    ongkir: numOrNull(prefs?.ongkir ?? data?.ongkir),
    lat: numOrNull(data?.lat ?? prefs?.lat),
    lng: numOrNull(data?.lng ?? prefs?.lng),
    landmark: strOrNull(prefs?.landmark || prefs?.address_notes),
    locationSource: normalizeLocationSource(data?.effective_location_source ?? data?.location_source ?? prefs?.location_source ?? prefs?.source),
  };
}

export function resolveCustomerActiveLocation(data: any): CustomerActiveLocation {
  if (data?.active_location && typeof data.active_location === 'object') {
    return fromActiveLocation(data.active_location);
  }
  if (data?.primary_address && typeof data.primary_address === 'object') {
    return fromPrimaryAddress(data.primary_address);
  }
  return fromRoot(data);
}

/**
 * Sumber badge lokasi untuk panel: kartu (reservation/primary) harus memakai
 * locationSource kartu sendiri, tanpa mewarisi effective_location_source root.
 * T2: override effective_location_source juga karena geoUtils memprioritaskannya.
 */
export function buildLocationBadgeSource(activeLocation: CustomerActiveLocation, customerDetailData: any): any {
  if (activeLocation.source === 'root') return customerDetailData || null;
  if (!activeLocation.locationSource) return null;
  return {
    location_source: activeLocation.locationSource,
    effective_location_source: activeLocation.locationSource,
  };
}

export interface ActiveLocationPatchInput {
  lat?: number | null;
  lng?: number | null;
  distanceKm?: number | null;
  ongkir?: number | null;
  landmark?: string | null;
  kelurahan?: string | null;
  kecamatan?: string | null;
  kota?: string | null;
  locationSource?: 'gps_pin' | 'estimated_area' | 'manual_staff' | null;
}

/**
 * Patch active_location saat root/lokasi customer diperbarui (SSE/refresh).
 * - root/primary_card: selalu ikut sinkron root.
 * - reservation_card: hanya bila reservationId payload cocok (T3; anti-bocor lintas reservasi).
 * Payload SSE staff-location membawa reservationId; bila tidak ada, kartu reservasi tidak disentuh.
 */
export function patchActiveLocationForLocationUpdate(
  activeLocation: any,
  patch: ActiveLocationPatchInput,
  reservationId?: string | null,
): any {
  if (!activeLocation || typeof activeLocation !== 'object') return activeLocation;
  const src = activeLocation.source;
  const isRootOrPrimary = src === 'root' || src === 'primary_card';
  const isMatchingReservationCard =
    src === 'reservation_card' && !!reservationId && String(activeLocation.reservationId || '') === String(reservationId);
  if (!isRootOrPrimary && !isMatchingReservationCard) return activeLocation;

  const next: any = {
    ...activeLocation,
    lat: patch.lat ?? activeLocation.lat,
    lng: patch.lng ?? activeLocation.lng,
    distanceKm: patch.distanceKm ?? activeLocation.distanceKm,
    ongkir: patch.ongkir ?? activeLocation.ongkir,
  };
  if (patch.landmark) next.landmark = patch.landmark;
  if (patch.kelurahan !== undefined) next.kelurahan = patch.kelurahan ?? activeLocation.kelurahan;
  if (patch.kecamatan !== undefined) next.kecamatan = patch.kecamatan ?? activeLocation.kecamatan;
  if (patch.kota !== undefined) next.kota = patch.kota ?? activeLocation.kota;
  if (patch.locationSource) next.locationSource = patch.locationSource;
  return next;
}
