import React from 'react';
import type { CustomerLoyaltySummaryDto } from '../../hooks/useCustomerLoyalty';

interface LoyaltyDiscountBannerProps {
  summary: CustomerLoyaltySummaryDto | null;
  treatmentSubtotalRp: number;
  appliedPct?: number | null;
  onApplyDiscount: (params: {
    discountAmount: number;
    loyaltyDiscountPct: number;
    loyaltyRedemptionType: 'milestone' | 'birthday';
  }) => void;
  onClearDiscount?: () => void;
}

/**
 * [AG] Banner/chip satu-klik untuk menerapkan diskon loyalty/ulang tahun di modal reservasi.
 */
export const LoyaltyDiscountBanner: React.FC<LoyaltyDiscountBannerProps> = ({
  summary,
  treatmentSubtotalRp,
  appliedPct,
  onApplyDiscount,
  onClearDiscount,
}) => {
  if (!summary || !summary.state.enabled || !summary.state.nextDiscount) return null;

  const next = summary.state.nextDiscount;
  const estimatedRp = Math.round((Math.max(0, treatmentSubtotalRp) * next.discountPct) / 100);
  const isApplied = appliedPct === next.discountPct;
  const isBirthday = next.redemptionType === 'birthday';

  return (
    <div
      className={`rounded-xl border px-3 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 ${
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
      </div>

      {isApplied ? (
        <button
          type="button"
          onClick={onClearDiscount}
          className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-white/80 dark:bg-black/30 border border-current/20 hover:opacity-90"
        >
          ✓ Diterapkan (Lepas)
        </button>
      ) : (
        <button
          type="button"
          onClick={() =>
            onApplyDiscount({
              discountAmount: estimatedRp,
              loyaltyDiscountPct: next.discountPct,
              loyaltyRedemptionType: next.redemptionType,
            })
          }
          className="px-3 py-1.5 rounded-lg text-[11px] font-semibold bg-[#008069] text-white hover:bg-[#00a884] transition-colors"
        >
          Terapkan {next.discountPct}%
        </button>
      )}
    </div>
  );
};
