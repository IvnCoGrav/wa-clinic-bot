/**
 * reservationPayment.ts � Mirror murni frontend dari src/domain/reservation-payment.ts.
 * JANGAN import React/DOM. Jaga parity dengan backend; uji di
 * tests/unit/reservation-payment-parity.test.ts.
 */
export type ReservationPaymentState = 'LUNAS_TERVERIFIKASI' | 'PERLU_VERIFIKASI' | 'TAGIH_DI_TEMPAT';
export type ReservationPaymentStateReason = 'PROOF_PENDING' | 'LEGACY_ANOMALY' | null;

export interface ReservationPaymentLike {
  purchase_occurred_at?: Date | string | null;
  payment_verified_at?: Date | string | null;
  proof_url?: string | null;
  payment_method?: string | null;
  receipt_reference?: string | null;
  receipt_amount?: number | null;
  status?: string | null;
  payment_status?: string | null;
}

export function isPaymentVerified(
  r: Pick<ReservationPaymentLike, 'payment_verified_at'> | null | undefined
): boolean {
  return Boolean(r?.payment_verified_at);
}

export function isReservationPaid(
  r: Pick<ReservationPaymentLike, 'payment_verified_at'> | null | undefined
): boolean {
  return isPaymentVerified(r);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPositiveFiniteAmount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

export function hasSubmittedProofEvidence(
  r: Pick<ReservationPaymentLike, 'proof_url' | 'receipt_reference' | 'receipt_amount'> | null | undefined
): boolean {
  if (!r) return false;
  if (isNonEmptyString(r.proof_url)) return true;
  if (isNonEmptyString(r.receipt_reference)) return true;
  if (isPositiveFiniteAmount(r.receipt_amount)) return true;
  return false;
}

export function isLegacyUnverifiedPayment(
  r: Pick<ReservationPaymentLike, 'purchase_occurred_at' | 'payment_verified_at'> | null | undefined
): boolean {
  return Boolean(r?.purchase_occurred_at) && !isPaymentVerified(r);
}

export function getReservationPaymentState(
  r: ReservationPaymentLike | null | undefined
): { state: ReservationPaymentState; reason: ReservationPaymentStateReason } {
  if (isPaymentVerified(r)) {
    return { state: 'LUNAS_TERVERIFIKASI', reason: null };
  }
  // Catatan: payment_method sengaja TIDAK dihitung sebagai bukti.
  if (hasSubmittedProofEvidence(r)) {
    return { state: 'PERLU_VERIFIKASI', reason: 'PROOF_PENDING' };
  }
  if (isLegacyUnverifiedPayment(r)) {
    return { state: 'PERLU_VERIFIKASI', reason: 'LEGACY_ANOMALY' };
  }
  return { state: 'TAGIH_DI_TEMPAT', reason: null };
}
