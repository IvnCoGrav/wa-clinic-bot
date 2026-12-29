export const PAUSED_STATUS = 'paused';
/**
 * reservation-status.ts — Single Source of Truth domain status reservasi.
 *
 * Modul daun (zero import) agar dapat dipakai lintas service (conversation,
 * copilot, follow-up) tanpa memicu circular dependency. Nilai status di sini
 * adalah KONTRAK DOMAIN, bukan katalog bisnis — katalog/tarif tetap di DB.
 */

/** Status reservasi yang dihitung sebagai "jadwal aktif" (menjadwalkan pasien). */
export const ACTIVE_RESERVATION_STATUSES: string[] = ['confirmed', 'en_route', 'pending', 'hold'];

/**
 * Status terminal: reservasi yang sudah dibatalkan/ditolak TIDAK boleh menerima
 * bukti pembayaran otomatis (uang tidak boleh menempel ke jadwal yang batal).
 */
export const TERMINAL_RESERVATION_STATUSES: string[] = ['cancelled', 'rejected'];

export type ActiveReservationStatus = 'confirmed' | 'en_route' | 'pending' | 'hold';

/**
 * `en_route` — Bidan sudah berangkat menuju lokasi pasien (dipicu dari tombol
 * Navigasi/OTW). Secara semantik = `confirmed` yang sedang berlangsung: tetap
 * menempati slot, tetap dihitung sebagai kunjungan aktif, dan tetap dianggap
 * kunjungan sah saat dihitung sebagai riwayat.
 */
export const EN_ROUTE_STATUS = 'en_route';

/** True bila status termasuk "jadwal aktif" (occupied slot). Case-insensitive. */
export function isActiveReservationStatus(status: string | null | undefined): boolean {
  if (!status) return false;
  return ACTIVE_RESERVATION_STATUSES.includes(String(status).trim().toLowerCase());
}

/** Status yang setara `confirmed` untuk perhitungan riwayat (termasuk en_route). */
export const CONFIRMED_FAMILY_STATUSES: string[] = ['confirmed', 'en_route'];

/** Jendela validitas hold: hold kedaluwarsa bila booking_date lewat > 2 jam. */
export const ACTIVE_HOLD_WINDOW_MS = 2 * 60 * 60 * 1000;

/**
 * Jendela toleransi keterlambatan treatment (jam janji temu) untuk semua status
 * aktif. Sama dengan jendela hold: reservasi yang jam treatment-nya sudah lewat
 * >2 jam TIDAK lagi dianggap aktif (tidak muncul di tab Reservasi Aktif).
 */
export const ACTIVE_TREATMENT_WINDOW_MS = ACTIVE_HOLD_WINDOW_MS;

/**
 * TTL pending tak berjadwal (booking_date null/NaN): hanya dianggap aktif bila
 * dibuat <= 7 hari lalu. Keputusan user 2026-12-29 (FASE 2 plan
 * fix-livechat-ui-favorites-pending-plan). Bukan data bisnis tenant; ubah hanya
 * lewat keputusan produk baru.
 */
export const PENDING_UNSCHEDULED_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Batas bawah booking_date agar sebuah `hold` masih dianggap aktif.
 * Dipakai untuk membangun kondisi Prisma (`booking_date: { gte: cutoff }`).
 */
export function activeHoldCutoff(nowMs: number = Date.now()): Date {
  return new Date(nowMs - ACTIVE_HOLD_WINDOW_MS);
}

/** Batas bawah booking_date agar treatment masih dalam jendela aktif (alias hold). */
export function activeTreatmentCutoff(nowMs: number = Date.now()): Date {
  return new Date(nowMs - ACTIVE_TREATMENT_WINDOW_MS);
}

/**
 * Apakah pending tak berjadwal (booking_date null/NaN) masih "segar".
 * Fail-safe: created_at null/NaN/invalid => false (data tanpa waktu tidak boleh
 * tampil sebagai pending aktif selamanya).
 */
export function isUnscheduledPendingFresh(
  createdAt: Date | string | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (createdAt === null || createdAt === undefined) return false;
  const t = new Date(createdAt).getTime();
  if (Number.isNaN(t)) return false;
  return t >= nowMs - PENDING_UNSCHEDULED_TTL_MS;
}

/**
 * Apakah booking_date sebuah treatment masih dalam jendela aktif
 * (`booking_date >= now - 2 jam`).
 *
 * - booking_date valid => jendela 2 jam (seperti sebelumnya).
 * - booking_date null/NaN:
 *   - bila argumen `createdAt` DIBERIKAN (argumen ke-3 ada, termasuk null/undefined) =>
 *     terapkan TTL pending tak berjadwal (7 hari) / fail-safe. Dipakai untuk
 *     status pending agar tidak aktif selamanya.
 *   - bila argumen ke-3 TIDAK diberikan (panggilan legacy/confirmed/en_route) =>
 *     fail-open seperti perilaku lama (true) agar reservasi confirmed tanpa
 *     booking_date tidak disembunyikan.
 * Tanggal korup (string bukan tanggal) mengikuti aturan yang sama dengan null.
 */
export function isTreatmentWithinActiveWindow(
  bookingDate: Date | string | null | undefined,
  nowMs: number = Date.now(),
  createdAt?: Date | string | null | undefined
): boolean {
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

/**
 * Membangun klausa Prisma `reservations.some` untuk reservasi aktif:
 *   confirmed | en_route | pending → booking_date null ATAU dalam jendela 2 jam;
 *   hold                          → booking_date dalam jendela 2 jam.
 * Paritas dengan `isActiveReservation` + `isTreatmentWithinActiveWindow`.
 */
export function activeReservationWhere(nowMs: number = Date.now()): { OR: any[] } {
  const cutoff = activeTreatmentCutoff(nowMs);
  const scheduledStatuses = ACTIVE_RESERVATION_STATUSES.filter((s) => s !== 'hold');
  return {
    OR: [
      { status: { in: scheduledStatuses }, booking_date: null },
      { status: { in: scheduledStatuses }, booking_date: { gte: cutoff } },
      { status: 'hold', booking_date: { gte: cutoff } },
    ],
  };
}

/**
 * Apakah sebuah reservasi (row apa pun) termasuk reservasi aktif.
 * Paritas dengan LiveChatMonitor.hasActiveHold/hasPendingBooking/
 * hasUpcomingBooking: confirmed/en_route/pending hanya bila booking_date masih
 * dalam jendela 2 jam (atau null). Pending tanpa booking_date hanya aktif bila
 * created_at masih dalam TTL 7 hari (fail-safe bila created_at tidak ada).
 * Hold hanya bila dalam jendela 2 jam.
 */
export function isActiveReservation(
  reservation: { status?: string | null; booking_date?: Date | string | null; created_at?: Date | string | null } | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!reservation || !reservation.status) return false;
  const s = String(reservation.status).trim().toLowerCase();
  if (s === 'pending') {
    // Pending tanpa booking_date: terapkan TTL created_at (fail-safe jika tidak ada).
    return isTreatmentWithinActiveWindow(reservation.booking_date, nowMs, reservation.created_at ?? null);
  }
  if (s === 'confirmed' || s === 'en_route') {
    // Confirmed/en_route: pertahankan perilaku legacy (fail-open untuk booking_date null).
    return isTreatmentWithinActiveWindow(reservation.booking_date, nowMs);
  }
  if (s === 'hold') return isHoldActive(reservation.booking_date, nowMs);
  return false;
}

/** Apakah hold masih aktif (booking_date belum lewat > 2 jam). */
export function isHoldActive(
  bookingDate: Date | string | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!bookingDate) return false;
  const t = new Date(bookingDate).getTime();
  if (Number.isNaN(t)) return false;
  return t >= nowMs - ACTIVE_HOLD_WINDOW_MS;
}

/** Hold aktif berbasis created_at (untuk slot masa depan: hold H+7 tetap expired 2 jam setelah dibuat). */
export function isHoldActiveByCreated(
  createdAt: Date | string | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!createdAt) return false;
  const t = new Date(createdAt).getTime();
  if (Number.isNaN(t)) return false;
  return nowMs - t <= ACTIVE_HOLD_WINDOW_MS;
}

/** Buffer slot tunggal (menit) — ganti semua +15/+20 tersebar. */
export const SLOT_BUFFER_MIN = 20;

/** Matriks transisi status legal (deterministik, tanpa tebak). */
export function canTransition(from: string | null | undefined, to: string | null | undefined): boolean {
  if (!from || !to || from === to) return false;
  const f = String(from);
  const t = String(to);
  if (t === 'hold') return f === 'pending';
  if (f === 'hold') return t === 'confirmed' || t === 'pending' || t === 'cancelled';
  if (f === 'pending') return t === 'confirmed' || t === 'cancelled' || t === 'hold' || t === 'en_route' || t === 'paused';
  if (f === 'confirmed') return t === 'completed' || t === 'cancelled' || t === 'paused' || t === 'en_route';
  if (f === 'en_route') return t === 'completed' || t === 'cancelled';
  if (f === 'paused') return t === 'confirmed' || t === 'cancelled';
  return false;
}

/**
 * Guard "premature completion": reservasi TIDAK BOLEH ditandai `completed`
 * sebelum tanggal kunjungan tiba. Booking hari-H (same-day) tetap sah
 * diselesaikan kapan saja pada hari itu, sehingga hanya booking lebih dari
 * 24 jam ke depan yang ditolak. Deterministik berbasis `booking_date`
 * (bukan teks), tanpa dependency tambahan.
 */
export const PREMATURE_COMPLETION_TOLERANCE_MS = 24 * 60 * 60 * 1000;

export function isPrematureCompletion(
  bookingDate: Date | string | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!bookingDate) return false;
  const t = new Date(bookingDate).getTime();
  if (Number.isNaN(t)) return false;
  return t > nowMs + PREMATURE_COMPLETION_TOLERANCE_MS;
}
