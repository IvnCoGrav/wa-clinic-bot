/**
 * reservation-payment.ts - Seam kanonis status finansial.
 * Lunas = `payment_verified_at` ada (kasir/admin sudah memverifikasi uang diterima).
 * `purchase_occurred_at` adalah waktu event/pencatatan, BUKAN bukti lunas.
 * Status operasional (confirmed/completed) BUKAN bukti bayar. Zero-import agar reusable.
 *
 * FASE 3 (2026-12-29): `isReservationPaid` adalah alias `isPaymentVerified`.
 */
export function isReservationPaid(
  r: Pick<ReservationPaymentLike, 'payment_verified_at'> | null | undefined
): boolean {
  return isPaymentVerified(r);
}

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
  if (hasSubmittedProofEvidence(r)) {
    return { state: 'PERLU_VERIFIKASI', reason: 'PROOF_PENDING' };
  }
  if (isLegacyUnverifiedPayment(r)) {
    return { state: 'PERLU_VERIFIKASI', reason: 'LEGACY_ANOMALY' };
  }
  return { state: 'TAGIH_DI_TEMPAT', reason: null };
}

/**
 * Evaluasi gerbang pembayaran untuk completeTask (Fase 2).
 * Pure: tidak I/O. Kebijakan: bukti pending boleh selesai; legacy anomaly
 * butuh forceUnpaid; unpaid ditolak.
 */
export function evaluateCompleteTaskPaymentGate(
  r: ReservationPaymentLike | null | undefined,
  opts?: { forceUnpaid?: boolean }
): {
  allowed: boolean;
  isPaid: boolean;
  proofPending: boolean;
  legacyNeedsAdmin: boolean;
  paymentStatus: 'LUNAS' | 'PERLU_VERIFIKASI' | 'TAGIH_DI_TEMPAT';
  requiresPayment: boolean;
  error?: string;
} {
  const paymentState = getReservationPaymentState(r);
  const isPaid = paymentState.state === 'LUNAS_TERVERIFIKASI';
  const proofPending = paymentState.state === 'PERLU_VERIFIKASI' && hasSubmittedProofEvidence(r);
  const legacyNeedsAdmin = paymentState.state === 'PERLU_VERIFIKASI' && !proofPending;
  const forceUnpaid = Boolean(opts?.forceUnpaid);
  if (!isPaid && !forceUnpaid && !proofPending) {
    return {
      allowed: false,
      isPaid,
      proofPending,
      legacyNeedsAdmin,
      paymentStatus: legacyNeedsAdmin ? 'PERLU_VERIFIKASI' : 'TAGIH_DI_TEMPAT',
      requiresPayment: !legacyNeedsAdmin,
      error: legacyNeedsAdmin
        ? 'Status pembayaran masih anomali data lama dan perlu keputusan admin (verifikasi atau tandai belum bayar) sebelum diselesaikan.'
        : 'Pembayaran pasien belum dicatat. Catat pembayaran terlebih dahulu sebelum menyelesaikan kunjungan.',
    };
  }
  return {
    allowed: true,
    isPaid,
    proofPending,
    legacyNeedsAdmin,
    paymentStatus: isPaid ? 'LUNAS' : 'PERLU_VERIFIKASI',
    requiresPayment: false,
  };
}

/**
 * Status finansial tampilan (tri-state) � memisahkan "selesai dikerjakan"
 * dari "uang sudah diterima". Dipakai reader (ledger admin, notifikasi) agar
 * reservasi `completed` yang belum diverifikasi bayar TIDAK salah dilabeli
 * "Tagih di Tempat" (yang mengesankan kunjungan belum terjadi).
 *
 * - LUNAS                    : pembayaran sudah diverifikasi kasir (payment_verified_at).
 * - SELESAI_BELUM_VERIFIKASI : kunjungan selesai, pembayaran belum tercatat.
 * - TAGIH_DI_TEMPAT          : belum selesai / belum bayar (menunggu kunjungan).
 */
export type PaymentDisplayStatus = 'LUNAS' | 'SELESAI_BELUM_VERIFIKASI' | 'TAGIH_DI_TEMPAT';

export function getPaymentDisplayStatus(
  r: {
    status?: string | null;
    payment_status?: string | null;
    purchase_occurred_at?: Date | string | null;
    payment_verified_at?: Date | string | null;
  } | null | undefined
): PaymentDisplayStatus {
  if (isPaymentVerified(r)) return 'LUNAS';
  const payStatus = r?.payment_status ? String(r.payment_status).trim().toLowerCase() : '';
  if (payStatus === 'completed' || payStatus === 'paid' || payStatus === 'lunas') return 'LUNAS';
  const status = r?.status ? String(r.status).trim().toLowerCase() : '';
  if (status === 'completed') return 'SELESAI_BELUM_VERIFIKASI';
  return 'TAGIH_DI_TEMPAT';
}

export function getPaymentDisplayLabel(status: PaymentDisplayStatus): string {
  switch (status) {
    case 'LUNAS':
      return 'Lunas';
    case 'SELESAI_BELUM_VERIFIKASI':
      return 'Selesai — verifikasi bayar';
    default:
      return 'Tagih di Tempat';
  }
}