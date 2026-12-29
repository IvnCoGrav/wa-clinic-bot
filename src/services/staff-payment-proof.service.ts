import { prisma } from '../db/client';
import { DEFAULT_TENANT_ID } from '../config/tenant';
import { getReservationPaymentState } from '../domain/reservation-payment';
import { logBestEffortError } from '../utils/safe-catch';

export interface AttachStaffPaymentProofParams {
  reservationId: string;
  staffId: string;
  staffName: string;
  tenantId?: string;
  proofImageB64: string;
  isSupervisor?: boolean;
}

export interface AttachStaffPaymentProofResult {
  success: boolean;
  data?: { reservationId: string; proofUrl: string; paymentStatus: string };
  error?: string;
}

/**
 * Fase 2 (2026-12-29): unggah/lampirkan bukti bayar saja (tanpa mencatat kasir).
 * Diizinkan untuk state LUNAS_TERVERIFIKASI (bukti susulan) dan PERLU_VERIFIKASI.
 * Ditolak untuk TAGIH_DI_TEMPAT (belum ada pembayaran yang dicatat).
 */
export async function attachStaffPaymentProof(
  params: AttachStaffPaymentProofParams
): Promise<AttachStaffPaymentProofResult> {
  const {
    reservationId,
    staffId,
    staffName,
    tenantId = DEFAULT_TENANT_ID,
    proofImageB64,
    isSupervisor = false,
  } = params;

  if (!reservationId || !staffId) {
    return { success: false, error: 'reservationId dan staffId wajib disertakan.' };
  }
  if (!proofImageB64 || typeof proofImageB64 !== 'string' || !proofImageB64.startsWith('data:image/')) {
    return { success: false, error: 'Bukti bayar (foto) wajib diunggah.' };
  }

  try {
    const reservation = await prisma.reservation.findUnique({ where: { id: reservationId } });

    if (!reservation || reservation.tenant_id !== tenantId) {
      return { success: false, error: 'Reservasi tidak ditemukan.' };
    }

    if (!isSupervisor && (!reservation.assigned_staff_id || reservation.assigned_staff_id !== staffId)) {
      return { success: false, error: 'Anda tidak memiliki hak akses untuk reservasi ini.' };
    }

    const paymentState = getReservationPaymentState(reservation as any);
    if (paymentState.state === 'TAGIH_DI_TEMPAT') {
      return { success: false, error: 'Belum ada catatan pembayaran untuk reservasi ini. Gunakan menu Catat Pembayaran.' };
    }

    const { mediaService } = await import('./media.service');
    const matches = proofImageB64.match(/^data:([A-Za-z-+/]+);base64,(.+)$/);
    const rawB64 = matches ? matches[2] : proofImageB64;
    const resized = await mediaService.resizeImageToMax(Buffer.from(rawB64, 'base64'), 800);
    const saved = await mediaService.savePaymentProof({
      tenantId,
      buffer: resized,
      mimeType: 'image/jpeg',
      fileName: 'proof-' + reservationId + '.jpg',
    });
    const proofUrl = saved.hdUrl;

    // Hanya update proof_url. JANGAN sentuh kolom kasir/status lain.
    await prisma.reservation.update({ where: { id: reservationId }, data: { proof_url: proofUrl } });

    const { auditService } = await import('./audit.service');
    await auditService.logAdminAction({
      tenantId: tenantId || reservation.tenant_id || DEFAULT_TENANT_ID,
      apiKey: 'STAFF_SESSION',
      adminIdentity: staffName,
      action: 'STAFF_UPLOAD_PAYMENT_PROOF',
      targetId: reservationId,
      payload: { proofUrl, paymentState: paymentState.state, paymentReason: paymentState.reason },
    });

    if ((reservation as any).status === 'completed') {
      await import('./sheets/sheets-sync.service')
        .then(({ enqueueSheetsSyncBestEffort }) => enqueueSheetsSyncBestEffort(reservationId, tenantId, '[STAFF PAYMENT PROOF]'))
        .catch((err: any) => {
          console.warn('[STAFF RESERVATION] Sheets sync enqueue gagal (best-effort):', err?.message || err);
        });
    }

    return {
      success: true,
      data: {
        reservationId,
        proofUrl,
        paymentStatus: paymentState.state === 'LUNAS_TERVERIFIKASI' ? 'LUNAS' : 'PERLU_VERIFIKASI',
      },
    };
  } catch (err: any) {
    console.error('[STAFF PAYMENT PROOF] Error uploading payment proof:', err.message);
    return { success: false, error: `Gagal mengunggah bukti bayar: ${err.message}` };
  }
}