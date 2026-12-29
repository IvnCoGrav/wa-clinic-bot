/**
 * Seam domain "Alamat Aktif" untuk treatment.
 *
 * Modul murni (tanpa I/O): memilih reservasi treatment aktif yang paling relevan
 * lalu meresolusikan tampilan alamat yang dipakai treatment (kartu reservasi
 * aktif -> kartu primary -> root customer). Dipakai panel detail customer
 * (GET /customers/:id) dan dispatch trip.
 */
import { isActiveReservation } from '../reservation-status';
import { resolveEffectiveLocationSource, resolveLocationSource } from '../location-source';

export type CustomerAddressSource = 'reservation_card' | 'primary_card' | 'root';

export interface CustomerAddressView {
  source: CustomerAddressSource;
  reservationId: string | null;
  cardId: string | null;
  label: string | null;
  address: string | null;
  kelurahan: string | null;
  kecamatan: string | null;
  kota: string | null;
  lat: number | null;
  lng: number | null;
  distanceKm: number | null;
  ongkir: number | null;
  landmark: string | null;
  locationSource: 'gps_pin' | 'estimated_area' | 'manual_staff' | null;
}

type ReservationLike = {
  id?: string | null;
  status?: string | null;
  booking_date?: Date | string | null;
  created_at?: Date | string | null;
  customer_address_id?: string | null;
  otw_sent_at?: Date | string | null;
  arrived_at?: Date | string | null;
};

type CardLike = {
  id?: string | null;
  label?: string | null;
  address?: string | null;
  kelurahan?: string | null;
  kecamatan?: string | null;
  kota?: string | null;
  lat?: unknown;
  lng?: unknown;
  distanceKm?: unknown;
  distance_km?: unknown;
  ongkir?: unknown;
  landmark?: string | null;
  locationSource?: string | null;
  location_source?: string | null;
};

type CustomerLike = {
  address?: string | null;
  kelurahan?: string | null;
  kecamatan?: string | null;
  kota?: string | null;
  lat?: unknown;
  lng?: unknown;
  distance_km?: unknown;
  ongkir?: unknown;
  location_source?: string | null;
  preferences?: Record<string, unknown> | null;
};

function num(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function str(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function bookingTs(value: Date | string | null | undefined): number {
  if (value === null || value === undefined) return Number.POSITIVE_INFINITY;
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
}

function createdTs(value: Date | string | null | undefined): number {
  if (value === null || value === undefined) return Number.NEGATIVE_INFINITY;
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
}

function statusRank(status: string | null | undefined): number {
  const s = String(status ?? '').trim().toLowerCase();
  if (s === 'en_route') return 0;
  if (s === 'confirmed') return 1;
  if (s === 'hold') return 2;
  if (s === 'pending') return 3;
  return 4;
}

function isOtwActive(r: ReservationLike): boolean {
  return Boolean(r.otw_sent_at) && !r.arrived_at;
}

export function selectActiveTreatmentReservation<T extends ReservationLike>(
  reservations: T[] | null | undefined,
  nowMs: number = Date.now()
): T | null {
  if (!Array.isArray(reservations) || reservations.length === 0) return null;

  const active = reservations.filter((r) => isActiveReservation(r, nowMs));
  if (active.length === 0) return null;

  active.sort((a, b) => {
    const otwA = isOtwActive(a) ? 1 : 0;
    const otwB = isOtwActive(b) ? 1 : 0;
    if (otwA !== otwB) return otwB - otwA;

    const srA = statusRank(a.status);
    const srB = statusRank(b.status);
    if (srA !== srB) return srA - srB;

    // booking_date terdekat ke now (jarak absolut terkecil). Null = Infinity.
    const bdA = bookingTs(a.booking_date);
    const bdB = bookingTs(b.booking_date);
    const distA = bdA === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.abs(bdA - nowMs);
    const distB = bdB === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.abs(bdB - nowMs);
    if (distA !== distB) return distA - distB;

    // created_at terbaru
    const ca = createdTs(a.created_at);
    const cb = createdTs(b.created_at);
    if (ca !== cb) return cb - ca;

    // id lexical
    return String(a.id ?? '').localeCompare(String(b.id ?? ''));
  });

  return active[0] ?? null;
}

function normalizeCardLocationSource(card: CardLike): 'gps_pin' | 'estimated_area' | 'manual_staff' | null {
  const raw = card.locationSource ?? card.location_source ?? null;
  return resolveEffectiveLocationSource(typeof raw === 'string' ? raw : null);
}

function viewFromCard(
  card: CardLike,
  meta: { source: 'reservation_card' | 'primary_card'; reservationId: string | null }
): CustomerAddressView {
  return {
    source: meta.source,
    reservationId: meta.reservationId,
    cardId: str(card.id),
    label: str(card.label),
    address: str(card.address),
    kelurahan: str(card.kelurahan),
    kecamatan: str(card.kecamatan),
    kota: str(card.kota),
    lat: num(card.lat),
    lng: num(card.lng),
    distanceKm: num(card.distanceKm ?? card.distance_km),
    ongkir: num(card.ongkir),
    landmark: str(card.landmark),
    locationSource: normalizeCardLocationSource(card),
  };
}

function viewFromRoot(customer: CustomerLike, reservationId: string | null): CustomerAddressView {
  const prefs = (customer.preferences && typeof customer.preferences === 'object')
    ? (customer.preferences as Record<string, unknown>)
    : {};
  const address = str(customer.address) || str(prefs.address) || str(prefs.full_address);
  const landmark = str(prefs.landmark) || str(prefs.address_notes);

  // Root: gunakan resolveLocationSource(customer) untuk derivasi lengkap (kolom,
  // preferences, share_location_sent) — setara dengan effective_location_source.
  const locationSource = resolveLocationSource(customer);

  return {
    source: 'root',
    reservationId,
    cardId: null,
    label: null,
    address,
    kelurahan: str(customer.kelurahan),
    kecamatan: str(customer.kecamatan),
    kota: str(customer.kota),
    lat: num(customer.lat),
    lng: num(customer.lng),
    distanceKm: num(customer.distance_km),
    ongkir: num(customer.ongkir),
    landmark,
    locationSource,
  };
}

export function resolveCustomerAddressView(args: {
  customer: CustomerLike | null | undefined;
  activeReservation: ReservationLike | null | undefined;
  reservationCard: CardLike | null | undefined;
  primaryCard: CardLike | null | undefined;
}): CustomerAddressView {
  const { customer, activeReservation, reservationCard, primaryCard } = args;
  const reservationId = str(activeReservation?.id) ?? null;

  if (activeReservation && reservationCard) {
    return viewFromCard(reservationCard, { source: 'reservation_card', reservationId });
  }

  if (primaryCard) {
    return viewFromCard(primaryCard, { source: 'primary_card', reservationId });
  }

  return viewFromRoot((customer ?? {}) as CustomerLike, reservationId);
}
