import { prisma } from '../db/client';
import { auditService } from './audit.service';
import { resolveReservationBilling } from './reservation-billing.service';
import { resolveReceiptAmountForStorage } from './sheets/sheets-sync.service';
import { hasSubmittedProofEvidence, isPaymentVerified } from '../domain/reservation-payment';

/**
 * reservation-payment-verification.service.ts — Seam kanonis verifikasi bukti
 * pembayaran transfer/non-tunai oleh CS/Admin (dipindah dari route agar route
 * tetap tipis dan bebas akses Prisma langsung).
 *
 * Tanggung jawab: baca reservasi tenant-scoped, simpan bukti ke storage permanen,
 * hitung nominal tagihan kanonis, catat pembayaran, lalu audit. Status kunjungan
 * TIDAK diubah di sini: penyelesaian kunjungan tetap wewenang bidan lewat
 * `completeTask` (Gate 6.1 wajib bidan tetap terjaga).
 * Pemanggil (route) hanya memetakan hasil ke HTTP + fallback in-memory.
 */

export interface VerifyReservationPaymentInput {
  tenantId: string;
  reservationId: string;
  proofImageB64?: string;
  mimeType?: string;
  paymentMethod?: string;
  amount?: number;
  auditContext: {
    apiKey?: string;
    adminIdentity?: string;
    ipAddress?: string;
  };
}

export interface VerifiedPaymentData {
  reservationId: string;
  status: string;
  completed: boolean;
  paymentMethod: string | null;
  proofUrl: string | null;
  purchaseValue: number | null;
  purchaseOccurredAt: Date | null;
  paymentVerifiedAt: Date | null;
  alreadyPaid: boolean;
  message?: string;
}

export type VerifyReservationPaymentResult =
  | { kind: 'not_found' }
  | { kind: 'proof_required' }
  | { kind: 'price_missing' }
  | { kind: 'amount_mismatch'; expectedTotal: number; receivedAmount: number }
  | { kind: 'already_paid'; data: VerifiedPaymentData }
  | { kind: 'verified'; data: VerifiedPaymentData };

export async function verifyReservationPayment(
  input: VerifyReservationPaymentInput
): Promise<VerifyReservationPaymentResult> {
  const { tenantId, reservationId, proofImageB64, mimeType, amount, auditContext } = input;

  const reservation = await prisma.reservation.findFirst({
    where: { id: reservationId, tenant_id: tenantId },
    include: {
      customer: true,
      items: { select: { price: true } },
    },
  });

  if (!reservation) return { kind: 'not_found' };

  let proofUrl = reservation.proof_url ?? null;
  if (proofImageB64) {
    const { mediaService } = await import('./media.service');
    const rawB64 = proofImageB64.replace(/^data:image\/[^;]+;base64,/, '');
    const resized = await mediaService.resizeImageToMax(Buffer.from(rawB64, 'base64'), 800);
    const saved = await mediaService.savePaymentProof({
      tenantId,
      buffer: resized,
      mimeType: mimeType && mimeType !== 'application/octet-stream' ? mimeType : 'image/jpeg',
      fileName: `proof-${reservationId}.jpg`,
    });
    proofUrl = saved.hdUrl;
  }

  const paymentMethod = input.paymentMethod || reservation.payment_method || 'TRANSFER';

  // Validasi bukti transfer: anti-bypass, bukti wajib ada kecuali tunai.
  if (paymentMethod !== 'CASH' && !proofUrl) {
    return { kind: 'proof_required' };
  }

  // Idempotensi: bila sudah terverifikasi kasir, jangan tulis ulang.
  // Fase 2: sumber kebenaran = payment_verified_at (bukan purchase_occurred_at).
  if (isPaymentVerified(reservation)) {
    return {
      kind: 'already_paid',
      data: {
        reservationId: reservation.id,
        status: reservation.status,
        completed: reservation.status === 'completed',
        paymentMethod: reservation.payment_method,
        proofUrl: reservation.proof_url,
        purchaseValue: reservation.purchase_value,
        purchaseOccurredAt: reservation.purchase_occurred_at,
        paymentVerifiedAt: (reservation as any).payment_verified_at ?? null,
        alreadyPaid: true,
        message: 'Pembayaran reservasi ini sudah diverifikasi sebelumnya.',
      },
    };
  }

  // Tagihan resmi dari seam kanonis: `expected = purchase_value (GROSS) - diskon
  // + ongkir`. Server adalah otoritas nominal — `amount` dari klien hanya
  // dipakai sebagai pembanding, bukan sumber angka.
  const billing = await resolveReservationBilling(reservation as any, tenantId);
  if (!(billing.totalFee > 0)) {
    return { kind: 'price_missing' };
  }
  if (typeof amount === 'number' && Number.isFinite(amount)) {
    const received = Math.round(amount);
    if (received !== Math.round(billing.totalFee)) {
      return { kind: 'amount_mismatch', expectedTotal: billing.totalFee, receivedAmount: received };
    }
  }

  // Verifikasi PEMBAYARAN tidak menyelesaikan kunjungan. Status reservasi
  // dibiarkan apa adanya agar bidan tetap menutup kunjungan via `completeTask`
  // (Gate 6.1 wajib bidan tidak bisa dilewati dari dashboard).
  const now = new Date();
  const receiptAmount = resolveReceiptAmountForStorage(billing.totalFee);
  const updated = await prisma.reservation.update({
    where: { id: reservationId },
    data: {
      // Fase 2: pertahankan tanggal kejadian lama (anomali legacy) bila ada; jika tidak, pakai now.
      purchase_occurred_at: reservation.purchase_occurred_at ?? now,
      payment_verified_at: now,
      // Kontrak kanonis: purchase_value = GROSS (sebelum diskon).
      purchase_value: billing.treatmentFee,
      payment_method: paymentMethod,
      proof_url: proofUrl,
      receipt_amount: receiptAmount,
      // needs_staff_verification = verifikasi slot/jadwal (bukan bukti bayar) - jangan disentuh.
    },
  });

  await import('./sheets/sheets-sync.service').then(({ enqueueSheetsSyncBestEffort }) => enqueueSheetsSyncBestEffort(reservationId, tenantId, '[ADMIN VERIFY PAYMENT]')).catch((err: any) => {
    console.warn('[ADMIN VERIFY PAYMENT] Sheets sync enqueue gagal (best-effort):', err?.message || err);
  });

  try {
    if (reservation.customer_id) {
      const { customerService } = await import('./customer.service');
      await customerService.recalculateCustomerLtv(reservation.customer_id, tenantId);
    }
  } catch (ltvErr: any) {
    console.warn('[ADMIN VERIFY PAYMENT] Recalculate customer LTV failed:', ltvErr.message);
  }

  await auditService.logAdminAction({
    apiKey: auditContext.apiKey as string,
    adminIdentity: auditContext.adminIdentity,
    action: 'ADMIN_VERIFY_PAYMENT',
    targetId: reservationId,
    tenantId,
    payload: {
      paymentMethod,
      expectedTotal: billing.totalFee,
      grossTreatmentValue: billing.treatmentFee,
      discount: billing.discount,
      deliveryFee: billing.deliveryFee,
      proofUrl,
      status: updated.status,
      completed: updated.status === 'completed',
      statusChanged: false,
    },
    ipAddress: auditContext.ipAddress,
  });

  return {
    kind: 'verified',
    data: {
      reservationId: updated.id,
      status: updated.status,
      completed: updated.status === 'completed',
      paymentMethod,
      proofUrl,
      purchaseValue: updated.purchase_value,
      purchaseOccurredAt: updated.purchase_occurred_at,
      paymentVerifiedAt: (updated as any).payment_verified_at ?? now,
      alreadyPaid: false,
    },
  };
}


export type UnmarkLegacyPaymentResult =
  | { kind: 'not_found' }
  | { kind: 'already_verified' }
  | { kind: 'no_legacy_payment' }
  | { kind: 'has_proof' }
  | { kind: 'unmarked'; data: { reservationId: string; previousPurchaseOccurredAt: string; reason: string } };

/**
 * Fase 2 (CG-1/CG-3): tandai anomali legacy sebagai BELUM BAYAR (per-baris, audit wajib).
 * Tidak mengubah purchase_review_status / purchase_event_*.
 */
export async function unmarkLegacyPayment(params: {
  tenantId: string;
  reservationId: string;
  reason: string;
  auditContext: { apiKey?: string; adminIdentity?: string; ipAddress?: string };
}): Promise<UnmarkLegacyPaymentResult> {
  const { tenantId, reservationId, reason, auditContext } = params;
  const existing = await prisma.reservation.findFirst({
    where: { id: reservationId, tenant_id: tenantId },
    select: {
      id: true,
      purchase_occurred_at: true,
      payment_verified_at: true,
      proof_url: true,
      receipt_reference: true,
      receipt_amount: true,
    },
  });
  if (!existing) return { kind: 'not_found' };
  if (existing.payment_verified_at) return { kind: 'already_verified' };
  if (!existing.purchase_occurred_at) return { kind: 'no_legacy_payment' };
  if (hasSubmittedProofEvidence(existing)) return { kind: 'has_proof' };

  const previousPurchaseOccurredAt = existing.purchase_occurred_at;
  const updated = await prisma.reservation.updateMany({
    where: { id: reservationId, tenant_id: tenantId, payment_verified_at: null },
    data: { purchase_occurred_at: null },
  });
  if (updated.count === 0) {
    // Baris berubah balapan (sudah diverifikasi/dihapus) setelah read.
    const current = await prisma.reservation.findFirst({
      where: { id: reservationId, tenant_id: tenantId },
      select: { id: true, payment_verified_at: true, purchase_occurred_at: true },
    });
    if (!current) return { kind: 'not_found' };
    if (current.payment_verified_at) return { kind: 'already_verified' };
    if (!current.purchase_occurred_at) return { kind: 'no_legacy_payment' };
    return { kind: 'not_found' };
  }

  await auditService.logAdminAction({
    apiKey: auditContext.apiKey as string,
    adminIdentity: auditContext.adminIdentity,
    action: 'ADMIN_UNMARK_LEGACY_PAYMENT',
    targetId: reservationId,
    tenantId,
    payload: { previousPurchaseOccurredAt: previousPurchaseOccurredAt.toISOString(), reason },
    ipAddress: auditContext.ipAddress,
  });
  return {
    kind: 'unmarked',
    data: { reservationId, previousPurchaseOccurredAt: previousPurchaseOccurredAt.toISOString(), reason },
  };
}
