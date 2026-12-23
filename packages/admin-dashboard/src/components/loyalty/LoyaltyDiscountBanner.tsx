import React from 'react';
import type { CustomerLoyaltySummaryDto } from '../../hooks/useCustomerLoyalty';

interface LoyaltyDiscountBannerProps {
  summary: CustomerLoyaltySummaryDto | null;
  treatmentSubtotalRp: number;
}

/**
 * [AG] Fase 2: banner loyalty READ-ONLY (informasi hasil). Klaim diterapkan
 * OTOMATIS oleh backend saat booking disimpan dengan aturan max(manual, loyalty) —
 * voucher hanya terpakai bila nominal loyalty melebihi diskon manual.
 */
export const LoyaltyDiscountBanner: React.FC<LoyaltyDiscountBannerProps> = ({
  summary,
  treatmentSubtotalRp,
}) => {
  if (!summary || !summary.state.enabled || !summary.state.nextDiscount) return null;

  const next = summary.state.nextDiscount;
  const estimatedRp = Math.round((Math.max(0, treatmentSubtotalRp) * next.discountPct) / 100);
  const isBirthday = next.redemptionType === 'birthday';

  return (
    <div
      className={`rounded-xl border px-3 py-2.5 text-xs ${
        isBirthday
          ? 'bg-amber-50 border-amber-200 text-amber-900 dark:bg-amber-950/30 dark:border-amber-800 dark:text-amber-200'
          : 'bg-emerald-50 border-emerald-200 text-emerald-900 dark:bg-emerald-950/30 dark:border-emerald-800 dark:text-emerald-200'
      }`}
    >
      <div className="min-w-0">
        <div className="font-semibold">
          {isBirthday ? '🎂 ' : '🎁 '}
          Hak Diskon Loyalty {next.discountPct}% ({next.reason})
        </div>
        <div className="text-[11px] opacity-85">
          Treatment ke-{summary.state.nextTreatmentNumber} (Siklus {summary.state.currentCycle}) • Potongan treatment:{' '}
          <strong>Rp {estimatedRp.toLocaleString('id-ID')}</strong> (tidak memotong ongkir)
        </div>
        <div className="text-[11px] opacity-75 mt-0.5">
          Otomatis diterapkan saat simpan bila melebihi diskon manual (dipilih yang terbesar: manual vs loyalty).
        </div>
      </div>
    </div>
  );
};
