import { loyaltyService } from '../../services/loyalty.service';
import { getLoyaltySettings } from '../../config/tenant-settings.config';

/**
 * [AG] Skema tool read-only untuk mengecek status loyalty customer saat ini.
 */
export const GET_LOYALTY_STATUS_TOOL_SCHEMA = {
  type: 'function' as const,
  function: {
    name: 'get_loyalty_status',
    description:
      'Mengecek status kartu loyalty digital Bunda: jumlah treatment selesai, progress siklus ke-12, sisa voucher diskon (10%/20%/30%), kelayakan diskon ulang tahun anak 30%, dan link URL tracking loyalty.',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
};

export interface GetLoyaltyStatusInput {
  tenantId: string;
  customerId: string;
  phone: string;
}

export async function executeGetLoyaltyStatus(input: GetLoyaltyStatusInput) {
  const config = await getLoyaltySettings(input.tenantId);
  if (!config.enabled) {
    return {
      success: false,
      enabled: false,
      message: 'Program loyalty saat ini belum diaktifkan untuk klinik ini.',
    };
  }

  const summary = await loyaltyService.getCustomerLoyaltySummary(input.tenantId, input.customerId);
  if (!summary) {
    return {
      success: false,
      enabled: true,
      message: 'Data kartu loyalty belum ditemukan untuk akun Bunda.',
    };
  }

  const s = summary.state;
  const referenceDateBasis = summary.referenceDateBasis ?? 'current_month';
  const basisNote = referenceDateBasis === 'current_month'
    ? ' Catatan: status ulang tahun dihitung berdasarkan bulan saat ini (belum ada booking mendatang).'
    : '';
  return {
    success: true,
    enabled: true,
    completedInCycle: s.completedInCycle,
    cycleLength: s.cycleLength,
    currentCycle: s.currentCycle,
    nextTreatmentNumber: s.nextTreatmentNumber,
    remainingPoolPct: s.remainingPool,
    birthdayEligible: s.birthdayEligible,
    birthdayDisplay: s.birthdayDisplay,
    nextDiscount: s.nextDiscount,
    trackingPath: summary.trackingPath,
    referenceDateBasis,
    instruction:
      'Informasikan progress treatment Bunda dengan ramah berdasarkan data di atas (jangan mengarang diskon di luar nextDiscount). Sertakan link trackingPath agar Bunda bisa memantau kartu loyalty-nya.' +
      basisNote,
  };
}
