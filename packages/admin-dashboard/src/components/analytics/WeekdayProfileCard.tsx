import React from 'react';
import { Card } from '../ui/Card';
import {
  type AnalyticsProfilesView,
  type DailyMetricType,
  pickProfileExtremes,
  formatProfileValue,
} from '../../lib/analyticsProfiles';
import { formatRupiahRingkas } from '../../utils/money';

export interface WeekdayProfileCardProps {
  profiles: AnalyticsProfilesView | null;
  metricType: DailyMetricType;
  isLoading?: boolean;
  className?: string;
}

export const WeekdayProfileCard: React.FC<WeekdayProfileCardProps> = ({
  profiles,
  metricType,
  isLoading = false,
  className = '',
}) => {
  const isBookings = metricType === 'bookings';
  const unit = isBookings ? 'Treatment' : 'Rp';
  const monthsUsed = profiles?.monthsUsed ?? 0;
  const isSmallSample = monthsUsed > 0 && monthsUsed < 3;

  const items = profiles?.weekday ?? [];
  const { peak, low, max } = pickProfileExtremes(items, metricType);

  return (
    <Card className={`p-4 sm:p-5 flex flex-col justify-between space-y-4 ${className}`.trim()}>
      {/* Header Card */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-divider pb-3">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-bold text-ink">Profil Kepadatan Hari</h3>
            {isSmallSample && (
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-warning-soft text-warning border border-warning-line">
                Sampel kecil ({monthsUsed} bln) — indikatif
              </span>
            )}
          </div>
          <p className="text-xs text-ink-3 mt-0.5">
            Rata-rata historis {monthsUsed} bulan · Berdasarkan hari sepekan ({unit})
          </p>
        </div>
        <span className="text-[11px] font-mono text-ink-3">
          Senin – Minggu
        </span>
      </div>

      {/* Konten Utama */}
      {isLoading ? (
        <div className="h-44 flex items-center justify-center text-xs text-ink-3">
          Memuat data profil hari...
        </div>
      ) : !profiles || items.length === 0 ? (
        <div className="h-44 flex flex-col items-center justify-center text-center text-xs text-ink-3 space-y-1">
          <p className="font-semibold text-ink">Riwayat transaksi belum tersedia</p>
          <p>Profil hari sepekan akan muncul setelah transaksi tercatat di database.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {/* 7 Kolom Grid Hari (Reflow 4 kolom di layar sangat sempit / 7 kolom di sm) */}
          <div className="grid grid-cols-4 sm:grid-cols-7 gap-2 pt-2">
            {items.map((item) => {
              const val = isBookings ? item.avgBookings : item.avgRevenue;
              const isPeak = peak !== null && item.dayOfWeek === peak.dayOfWeek;
              const isLow = low !== null && item.dayOfWeek === low.dayOfWeek;

              const heightPercent =
                max > 0 ? Math.max(12, Math.round((val / max) * 100)) : 12;

              const formattedVal = isBookings
                ? `${item.avgBookings}`
                : formatRupiahRingkas(item.avgRevenue);

              const ariaLabel = `${item.dayName}, rata-rata ${formatProfileValue(
                val,
                metricType
              )}, dari ${item.samples} sampel`;

              return (
                <div
                  key={item.dayOfWeek}
                  className="flex flex-col items-center justify-end space-y-1.5 group rounded-xl p-1"
                  role="img"
                  aria-label={ariaLabel}
                >
                  {/* Badge Indikator Status */}
                  <div className="h-4 flex items-center justify-center">
                    {isPeak ? (
                      <span className="text-[9px] font-black uppercase tracking-wider px-1 py-0.5 rounded bg-warning text-on-solid leading-tight shadow-2xs">
                        Ramai
                      </span>
                    ) : isLow ? (
                      <span className="text-[9px] font-semibold uppercase tracking-wider px-1 py-0.2 rounded bg-info-soft text-info border border-info-line leading-tight">
                        Sepi
                      </span>
                    ) : null}
                  </div>

                  {/* Nilai Display */}
                  <span className="text-xs font-bold text-ink text-center">
                    {formattedVal}
                  </span>

                  {/* Bar Visual Vertikal */}
                  <div className="w-full max-w-10 bg-fill-1 rounded-lg h-24 p-1 flex items-end justify-center border border-divider">
                    <div
                      className={`w-full rounded-md transition-[height] duration-300 ${
                        isPeak
                          ? 'bg-warning shadow-xs'
                          : isLow
                          ? 'bg-info/70'
                          : 'bg-accent'
                      }`}
                      style={{ height: `${heightPercent}%` }}
                    />
                  </div>

                  {/* Nama Hari */}
                  <span className="text-xs font-semibold text-ink-2 truncate max-w-full text-center">
                    {item.dayName}
                  </span>

                  {/* Keterangan Sampel */}
                  <span className="text-[10px] text-ink-3">
                    n={item.samples}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Footnote */}
      <div className="pt-2.5 border-t border-divider text-[11px] text-ink-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1">
        <span>* n = jumlah kemunculan hari tersebut pada jendela {monthsUsed} bulan historis.</span>
        <span className="italic">Pola hari kerja vs akhir pekan klinik.</span>
      </div>
    </Card>
  );
};
