/**
 * reservationOwnership.ts — Seam tunggal kepemilikan reservasi untuk UI Live Chat.
 * Invarian: reservasi hanya boleh tampil pada chat bila owner === customerId chat.
 */
import { isConfirmedFamilyStatus, isHoldActive, isTreatmentWithinActiveWindow } from './reservationStatus';

export interface OwnedActiveReservations {
  activeHold: any | null;
  activeConfirmed: any | null;
  activePending: any | null;
  hasActiveHold: boolean;
  hasUpcomingBooking: boolean;
  hasPendingBooking: boolean;
}

export function resolveReservationOwnerId(reservation: any): string | null {
  if (!reservation || typeof reservation !== 'object') return null;
  const owner = reservation.customer_id ?? reservation.customerId ?? reservation.customer?.id ?? null;
  return owner ? String(owner) : null;
}

export function isReservationOwnedBy(reservation: any, customerId: string | null | undefined): boolean {
  if (!customerId) return false;
  return resolveReservationOwnerId(reservation) === String(customerId);
}

export function filterOwnedReservations(reservations: unknown, customerId: string | null | undefined): any[] {
  if (!Array.isArray(reservations) || !customerId) return [];
  return reservations.filter((r) => isReservationOwnedBy(r, customerId));
}

export function pickOwnedActiveReservations(
  reservations: unknown,
  customerId: string | null | undefined,
  now: Date = new Date()
): OwnedActiveReservations {
  const owned = filterOwnedReservations(reservations, customerId);
  const nowMs = now.getTime();
  const activeHold = owned.find((r) => {
    if (!r || r.status !== 'hold') return false;
    return isHoldActive(r.booking_date, nowMs);
  }) || null;
  const activeConfirmed = owned.find((r) => {
    if (!r || !isConfirmedFamilyStatus(r.status)) return false;
    return isTreatmentWithinActiveWindow(r.booking_date, nowMs);
  }) || null;
  const activePending = owned.find((r) => {
    if (!r || r.status !== 'pending') return false;
    return isTreatmentWithinActiveWindow(r.booking_date, nowMs, r.created_at);
  }) || null;
  return {
    activeHold,
    activeConfirmed,
    activePending,
    hasActiveHold: Boolean(activeHold),
    hasUpcomingBooking: Boolean(activeConfirmed),
    hasPendingBooking: Boolean(activePending),
  };
}

/**
 * S3: Pilih reservationId untuk dispatch/trip FE.
 * Prioritas 1: active_reservation_id dari detail customer (kanonis backend).
 * Fallback: heuristik OTW/chat/detail/selectedReservation lama.
 */
export function pickDispatchReservationId(params: {
  activeReservationId?: string | null;
  chatOtwCandidates?: any[];
  detailReservations?: any[];
  selectedReservation?: any;
  fallbackIds?: Array<string | null | undefined>;
}): string | null {
  const preferred = typeof params.activeReservationId === 'string' && params.activeReservationId.trim()
    ? params.activeReservationId.trim()
    : null;
  if (preferred) return preferred;

  const fromChat = (params.chatOtwCandidates || []).find((r: any) => r?.otw_sent_at && !r?.arrived_at && r?.id);
  if (fromChat?.id) return String(fromChat.id);

  const fromDetail = (params.detailReservations || []).find(
    (r: any) => r?.otw_sent_at && !r?.arrived_at && !['completed', 'cancelled', 'rejected'].includes(String(r?.status)) && r?.id,
  );
  if (fromDetail?.id) return String(fromDetail.id);

  const sel = params.selectedReservation;
  if (sel?.reservationId && sel?.otwSentAt && !sel?.arrivedAt) return String(sel.reservationId);

  for (const id of params.fallbackIds || []) {
    if (typeof id === 'string' && id.trim()) return id.trim();
  }
  return null;
}
