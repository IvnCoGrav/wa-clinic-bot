export type StaffPaymentAction = 'view-proof' | 'upload-proof' | 'show-qris' | 'record-payment';

export interface StaffPaymentPresentation {
  badgeLabel: string;
  tone: 'success' | 'warning' | 'danger';
  actions: StaffPaymentAction[];
  helperText: string;
}

export interface StaffPaymentInput {
  paymentStatus: string;
  paymentStateReason?: string | null;
  proofUrl?: string | null;
}

/**
 * Presentasi kanonis status pembayaran untuk layar terapis.
 * Murni (tanpa I/O): memetakan state server ke label/aksi yang aman.
 */
export function resolveStaffPaymentPresentation(pricing: StaffPaymentInput): StaffPaymentPresentation {
  const proofAda = typeof pricing.proofUrl === 'string' && pricing.proofUrl.trim().length > 0;

  if (pricing.paymentStatus === 'LUNAS') {
    return {
      badgeLabel: 'LUNAS TERVERIFIKASI',
      tone: 'success',
      actions: proofAda ? ['view-proof', 'upload-proof'] : ['upload-proof'],
      helperText: 'Pembayaran sudah terverifikasi. Jangan tagih lagi.',
    };
  }

  if (pricing.paymentStatus === 'PERLU_VERIFIKASI') {
    const legacy = pricing.paymentStateReason === 'LEGACY_ANOMALY';
    return {
      badgeLabel: legacy ? 'PERLU VERIFIKASI ADMIN' : 'MENUNGGU VERIFIKASI BUKTI',
      tone: 'warning',
      actions: proofAda ? ['view-proof', 'upload-proof'] : ['upload-proof'],
      helperText: legacy
        ? 'Data pembayaran lama perlu dipastikan admin. Jangan tagih dulu.'
        : 'Bukti sudah masuk dan sedang diperiksa admin. Jangan tagih lagi.',
    };
  }

  return {
    badgeLabel: 'BELUM BAYAR',
    tone: 'danger',
    actions: ['show-qris', 'record-payment'],
    helperText: 'Tagih di tempat (tunai/transfer/QRIS).',
  };
}
