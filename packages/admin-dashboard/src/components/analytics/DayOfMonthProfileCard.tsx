import React, { useState, useMemo } from 'react';
import { Card } from '../ui/Card';
import {
  type AnalyticsProfilesView,
  type DailyMetricType,
  bucketDayOfMonthByWeek,
  formatProfileValue,
} from '../../lib/analyticsProfiles';
import { formatRupiahRingkas, formatRupiah } from '../../utils/money';

export interface DayOfMonthProfileCardProps {
  profiles: AnalyticsProfilesView | null;
  metricType: DailyMetricType;
  isLoading?: boolean;
  className?: string;
}

export const DayOfMonthProfileCard: React.FC<DayOfMonthProfileCardProps> = ({
  profiles,
  metricType,
  isLoading = false,
  className = '',
}) => {
  const isBookings = metricType === 'bookings';
  const unit = isBookings ? 'Treatment' : 'Rp';
  const monthsUsed = profiles?.monthsUsed ?? 0;
  const isSmallSample = monthsUsed > 0 && monthsUsed < 3;

  const items = profiles?.dayOfMonth ?? [];

  // Hitung nilai maksimum untuk penskalaan tinggi batang
  const { maxVal, top3Days, bottom3Days } = useMemo(() => {
    const valid = items.filter((it) => it.samples > 0);
    if (valid.length === 0) {
      return { maxVal: 0, top3Days: new Set<number>(), bottom3Days: new Set<number>() };
    }

    const getVal = (it: typeof items[0]) => (isBookings ? it.avgBookings : it.avgRevenue);
    let m = 0;
    for (const it of valid) {
      const v = getVal(it);
      if (v > m) m = v;
    }

    // Urutkan nilai untuk mencari top 3 dan bottom 3 (tanpa hardcode tanggal gajian)
    const sorted = [...valid].sort((a, b) => getVal(b) - getVal(a));
    const top3 = new Set(sorted.slice(0, 3).map((it) => it.day));
    const bottom3 =
      sorted.length >= 6
        ? new Set(sorted.slice(-3).map((it) => it.day))
        : new Set<number>();

    return { maxVal: m, top3Days: top3, bottom3Days: bottom3 };
  }, [items, isBookings]);

  // State interaksi: tanggal yang sedang dipilih untuk melihat detail
  const [selectedDay, setSelectedDay] = useState<number | null>(() => {
    if (items.length > 0) {
      const valid = items.filter((it) => it.samples > 0);
      return valid[0]?.day ?? null;
    }
    return null;
  });

  const selectedItem = useMemo(() => {
    if (selectedDay === null) return items[0] ?? null;
    return items.find((it) => it.day === selectedDay) ?? items[0] ?? null;
  }, [items, selectedDay]);

  // Ringkasan per minggu
  const weekSummaries = useMemo(() => bucketDayOfMonthByWeek(items), [items]);

  return (
    <Card className={`p-4 sm:p-5 flex flex-col justify-between space-y-4 ${className}`.trim()}>
      {/* Header Card */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-divider pb-3">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-bold text-ink">Profil Rata-Rata per Tanggal</h3>
            {isSmallSample && (
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-warning-soft text-warning border border-warning-line">
                Sampel kecil ({monthsUsed} bln) — indikatif
              </span>
            )}
          </div>
          <p className="text-xs text-ink-3 mt-0.5">
            Rata-rata historis {monthsUsed} bulan · Tanggal 1 s/d 31 ({unit})
          </p>
        </div>
        <div className="flex items-center gap-3 text-[11px] text-ink-3">
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-warning shrink-0" />
            <span>Puncak (Top 3)</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-info/70 shrink-0" />
            <span>Lembah</span>
          </span>
        </div>
      </div>

      {/* Konten Utama */}
      {isLoading ? (
        <div className="h-44 flex items-center justify-center text-xs text-ink-3">
          Memuat data profil tanggal...
        </div>
      ) : !profiles || items.length === 0 ? (
        <div className="h-44 flex flex-col items-center justify-center text-center text-xs text-ink-3 space-y-1">
          <p className="font-semibold text-ink">Riwayat transaksi belum tersedia</p>
          <p>Profil per tanggal akan muncul setelah transaksi tercatat di database.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Strip 31 Batang Horizontal Scrollable */}
          <div className="overflow-x-auto pb-1 -mx-2 px-2">
            <div className="min-w-[460px] flex items-end gap-1 h-32 pt-2">
              {items.map((it) => {
                const val = isBookings ? it.avgBookings : it.avgRevenue;
                const isSelected = selectedItem?.day === it.day;
                const isTop = top3Days.has(it.day);
                const isLow = bottom3Days.has(it.day);

                const heightPercent =
                  maxVal > 0 ? Math.max(8, Math.round((val / maxVal) * 100)) : 8;

                // Tampilkan label tanggal hanya pada tanggal tertentu agar tidak tabrakan
                const showTickLabel = [1, 5, 10, 15, 20, 25, 30].includes(it.day);

                return (
                  <button
                    key={it.day}
                    type="button"
                    onClick={() => setSelectedDay(it.day)}
                    className={`flex-1 flex flex-col items-center justify-end h-full group focus:outline-none focus:ring-1 focus:ring-accent rounded-sm py-0.5 cursor-pointer transition ${
                      isSelected ? 'ring-2 ring-accent bg-surface-2' : 'hover:bg-surface-2'
                    }`}
                    title={`Tgl ${it.day}: ${formatProfileValue(val, metricType)} (n=${it.samples})`}
                    aria-label={`Tanggal ${it.day}, rata-rata ${formatProfileValue(val, metricType)}, dari ${it.samples} sampel`}
                  >
                    {/* Bar Vertikal */}
                    <div className="w-full flex items-end justify-center h-20 px-0.5">
                      <div
                        className={`w-full rounded-xs transition-[height] duration-300 ${
                          isSelected
                            ? 'bg-accent shadow-xs'
                            : isTop
                            ? 'bg-warning shadow-xs'
                            : isLow
                            ? 'bg-info/70'
                            : 'bg-divider hover:bg-ink-3'
                        }`}
                        style={{ height: `${heightPercent}%` }}
                      />
                    </div>

                    {/* Label Sumbu Tanggal Selektif */}
                    <span
                      className={`text-[9px] font-mono mt-1 ${
                        isSelected
                          ? 'text-accent font-bold'
                          : showTickLabel
                          ? 'text-ink-2 font-semibold'
                          : 'text-transparent'
                      }`}
                    >
                      {it.day}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Baris Detail Interaktif Saat Batang Dipilih */}
          {selectedItem && (
            <div className="p-3 rounded-xl bg-surface-2 border border-divider flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <span className="font-bold text-ink">
                  Tgl {selectedItem.day}
                </span>
                <span className="text-divider">·</span>
                <span className="font-semibold text-accent">
                  {selectedItem.avgBookings} Treatment / hari
                </span>
                <span className="text-divider">·</span>
                <span className="font-semibold text-ink-2">
                  {formatRupiah(selectedItem.avgRevenue)} / hari
                </span>
              </div>
              <div className="text-[11px] text-ink-3 font-mono">
                {selectedItem.samples} bulan historis tercatat (n={selectedItem.samples})
              </div>
            </div>
          )}

          {/* Ringkasan Akumulasi per 5 Pekan Kalender */}
          {weekSummaries.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-1 text-[11px]">
              {weekSummaries.map((w) => (
                <div
                  key={w.key}
                  className="p-2 rounded-xl bg-fill-1 border border-divider flex flex-col justify-between"
                >
                  <span className="font-semibold text-ink-3 truncate">{w.label}</span>
                  <div className="font-bold text-ink mt-0.5">
                    {isBookings ? `${w.avgBookings} Treatment` : formatRupiahRingkas(w.avgRevenue)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Footnote Wajib */}
      <div className="pt-2.5 border-t border-divider text-[11px] text-ink-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1">
        <span>
          * Efek payday dan efek hari kerja saling bercampur; tanggal 29–31 punya sampel lebih sedikit.
        </span>
        <span className="italic">Bandingkan dengan Profil Kepadatan Hari.</span>
      </div>
    </Card>
  );
};
