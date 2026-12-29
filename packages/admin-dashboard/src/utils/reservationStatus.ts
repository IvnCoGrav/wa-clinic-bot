/**
 * reservationStatus.ts — Single Source of Truth status reservasi di dashboard.
 *
 * Mencegah drift literal (mis. `=== 'otw'` vs DB `en_route`) yang dulu
 * menyembunyikan tab OTW, badge, dan radar CS. Selaras dengan kontrak domain
 * backend `src/domain/reservation-status.ts`.
 */

/** Status "sudah berangkat" — DB kanonik `en_route`, plus alias legacy defensif. */
export const EN_ROUTE_STATUSES: readonly string[] = ['en_route', 'on_the_way', 'otw'];

/** Status yang setara `confirmed` untuk perhitungan jadwal aktif/riwayat. */
export const CONFIRMED_FAMILY_STATUSES: readonly string[] = ['confirmed', 'en_route'];

/** Normalisasi case-insensitive, aman untuk null/undefined. */
export function normalizeReservationStatus(status: string | null | undefined): string {
  return String(status ?? '').trim().toLowerCase();
}

/** True bila reservasi sedang dalam perjalanan (Bidan OTW). */
export function isEnRouteStatus(status: string | null | undefined): boolean {
  return EN_ROUTE_STATUSES.includes(normalizeReservationStatus(status));
}

/** True bila status setara `confirmed` (confirmed atau en_route). */
export function isConfirmedFamilyStatus(status: string | null | undefined): boolean {
  return CONFIRMED_FAMILY_STATUSES.includes(normalizeReservationStatus(status));
}

/** Jendela aktif treatment (ms) — paritas dengan src/domain/reservation-status.ts ACTIVE_TREATMENT_WINDOW_MS. */
export const ACTIVE_TREATMENT_WINDOW_MS = 2 * 60 * 60 * 1000;
export const ACTIVE_HOLD_WINDOW_MS = ACTIVE_TREATMENT_WINDOW_MS;
export const PENDING_UNSCHEDULED_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Paritas `isTreatmentWithinActiveWindow` backend:
 * - booking_date valid → aktif bila >= now - 2 jam;
 * - booking_date null/NaN → (pending tak berjadwal) aktif hanya bila created_at >= now - 7 hari;
 *   created_at null/NaN → tidak aktif (fail-safe).
 */
export function isTreatmentWithinActiveWindow(
  bookingDate: Date | string | number | null | undefined,
  nowMs: number = Date.now(),
  createdAt?: Date | string | number | null
): boolean {
  // Paritas backend: argumen ke-3 diberikan => pending tak berjadwal (TTL created_at, fail-safe).
  // Argumen ke-3 tidak diberikan => confirmed/en_route legacy fail-open untuk booking_date null/NaN.
  const createdAtProvided = arguments.length >= 3;
  if (bookingDate === null || bookingDate === undefined) {
    if (!createdAtProvided) return true;
    return isUnscheduledPendingFresh(createdAt, nowMs);
  }
  const t = new Date(bookingDate).getTime();
  if (Number.isNaN(t)) {
    if (!createdAtProvided) return true;
    return isUnscheduledPendingFresh(createdAt, nowMs);
  }
  return t >= nowMs - ACTIVE_TREATMENT_WINDOW_MS;
}

export function isUnscheduledPendingFresh(
  createdAt: Date | string | number | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (createdAt === null || createdAt === undefined) return false;
  const t = new Date(createdAt).getTime();
  if (Number.isNaN(t)) return false;
  return t >= nowMs - PENDING_UNSCHEDULED_TTL_MS;
}

/** Paritas `isHoldActive` backend. */
export function isHoldActive(
  bookingDate: Date | string | number | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!bookingDate) return false;
  const t = new Date(bookingDate).getTime();
  if (Number.isNaN(t)) return false;
  return t >= nowMs - ACTIVE_HOLD_WINDOW_MS;
}
