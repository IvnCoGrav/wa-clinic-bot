import { WIB_OFFSET_MS } from '../utils/wib-time';

export interface BookingTimingInput {
  bookingDate: Date | string | null | undefined;
  status?: string | null;
  now: Date;
}

export interface BookingTimingResult {
  /** Hari booking (WIB) <= hari ini WIB. Granularitas hari (untuk bucket/trend harian). */
  isPastOrToday: boolean;
  isCompleted: boolean;
  /** Realisasi berbasis waktu slot aktual: completed, atau slot <= now. */
  isRealized: boolean;
  /** Slot sudah lewat (< now) tapi belum completed dan bukan cancelled. */
  isOverdue: boolean;
  /** Belum completed, belum overdue, belum realized, bukan cancelled (slot masa depan / tanpa tanggal). */
  isUpcoming: boolean;
}

export function toSlotMs(bookingDate: Date | string | null | undefined): number | null {
  if (bookingDate == null) return null;
  const ms = bookingDate instanceof Date ? bookingDate.getTime() : new Date(bookingDate).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function isCancelledStatus(status?: string | null): boolean {
  return (status || '').toLowerCase() === 'cancelled';
}

/**
 * Klasifikasi waktu booking kanonis (#394).
 *
 * - isPastOrToday: granularitas HARI WIB (untuk daily bucket/trend) — tidak berubah.
 * - isRealized/isOverdue: granularitas JAM (slot aktual vs `now`) — memperbaiki bug
 *   "booking hari ini jam depan sudah dihitung realized/overdue".
 * - Tanpa booking_date: bukan realized/overdue; upcoming kecuali completed/cancelled.
 *
 * Partisi status (mutually exclusive, mencakup semua baris):
 *   cancelled | completed | overdue | upcoming = total
 * Axis realisasi (untuk baris non-cancelled, dipakai service):
 *   realized = completed ATAU slot <= now; scheduled = !realized.
 */
export function classifyBookingTiming(input: BookingTimingInput): BookingTimingResult {
  const status = input.status ?? null;
  const isCompleted = (status || '').toLowerCase() === 'completed';
  const cancelled = isCancelledStatus(status);
  const slotMs = toSlotMs(input.bookingDate);
  const nowMs = input.now.getTime();

  // Granularitas hari WIB (bucket harian) — tetap berbasis awal hari.
  let isPastOrToday = false;
  if (slotMs != null) {
    const bookingWib = new Date(slotMs + WIB_OFFSET_MS);
    const bookingDayStartWibMs = Date.UTC(
      bookingWib.getUTCFullYear(),
      bookingWib.getUTCMonth(),
      bookingWib.getUTCDate(),
    );
    const nowWib = new Date(nowMs + WIB_OFFSET_MS);
    const todayStartWibMs = Date.UTC(
      nowWib.getUTCFullYear(),
      nowWib.getUTCMonth(),
      nowWib.getUTCDate(),
    );
    isPastOrToday = bookingDayStartWibMs <= todayStartWibMs;
  }

  // Granularitas jam (slot aktual). Tanpa tanggal => tidak realized/overdue.
  const isRealized = isCompleted || (slotMs != null && slotMs <= nowMs);
  const isOverdue = !cancelled && !isCompleted && slotMs != null && slotMs < nowMs;
  // upcoming: bukan cancelled, bukan completed, bukan overdue, bukan realized.
  const isUpcoming = !cancelled && !isCompleted && !isOverdue && !isRealized;

  return { isPastOrToday, isCompleted, isRealized, isOverdue, isUpcoming };
}
