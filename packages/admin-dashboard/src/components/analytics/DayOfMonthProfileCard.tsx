import React, { useState, useMemo } from 'react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
} from 'recharts';
import { Card } from '../ui/Card';
import {
  type AnalyticsProfilesView,
  type DailyMetricType,
  bucketDayOfMonthByWeek,
  computeSma3,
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

  // State tampilan: 'line' (SMA-3 & Benchmark sesuai gambar) atau 'bar' (31 batang)
  const [viewMode, setViewMode] = useState<'line' | 'bar'>('line');

  // State periode data: 3 Bulan vs 6 Bulan
  const [period, setPeriod] = useState<3 | 6>(6);

  // Ambil dataset sesuai periode terpilih (fallback ke items utama jika sub-jendela tidak tersedia)
  const activeItems = useMemo(() => {
    if (!profiles) return [];
    if (period === 3 && Array.isArray(profiles.dayOfMonth3m) && profiles.dayOfMonth3m.length > 0) {
      return profiles.dayOfMonth3m;
    }
    if (period === 6 && Array.isArray(profiles.dayOfMonth6m) && profiles.dayOfMonth6m.length > 0) {
      return profiles.dayOfMonth6m;
    }
    return profiles.dayOfMonth ?? [];
  }, [profiles, period]);

  const activeMonths = useMemo(() => {
    if (!profiles) return 0;
    if (period === 3) return Math.min(3, profiles.monthsUsed);
    if (period === 6) return Math.min(6, profiles.monthsUsed);
    return profiles.monthsUsed;
  }, [profiles, period]);

  const isSmallSample = activeMonths > 0 && activeMonths < 3;

  // Hitung benchmark harian
  const activeBenchmark = useMemo(() => {
    if (!profiles) return 0;
    if (period === 3 && typeof profiles.overallAvgBookings3m === 'number' && profiles.overallAvgBookings3m > 0) {
      return isBookings ? profiles.overallAvgBookings3m : 0;
    }
    if (period === 6 && typeof profiles.overallAvgBookings6m === 'number' && profiles.overallAvgBookings6m > 0) {
      return isBookings ? profiles.overallAvgBookings6m : 0;
    }
    if (typeof profiles.overallAvgBookings === 'number' && profiles.overallAvgBookings > 0) {
      return isBookings ? profiles.overallAvgBookings : 0;
    }
    // Fallback: rata-rata dari activeItems
    if (activeItems.length === 0) return 0;
    const sum = activeItems.reduce((acc, it) => acc + (isBookings ? it.avgBookings : it.avgRevenue), 0);
    return Math.round((sum / activeItems.length) * 10) / 10;
  }, [profiles, period, isBookings, activeItems]);

  // Dataset untuk Line Chart (SMA-3 & Benchmark)
  const smaData = useMemo(() => {
    return computeSma3(activeItems, metricType, activeBenchmark);
  }, [activeItems, metricType, activeBenchmark]);

  // Nilai maksimum untuk penskalaan batang di mode bar
  const { maxVal, top3Days, bottom3Days } = useMemo(() => {
    const valid = activeItems.filter((it) => it.samples > 0);
    if (valid.length === 0) {
      return { maxVal: 0, top3Days: new Set<number>(), bottom3Days: new Set<number>() };
    }

    const getVal = (it: typeof activeItems[0]) => (isBookings ? it.avgBookings : it.avgRevenue);
    let m = 0;
    for (const it of valid) {
      const v = getVal(it);
      if (v > m) m = v;
    }

    const sorted = [...valid].sort((a, b) => getVal(b) - getVal(a));
    const top3 = new Set(sorted.slice(0, 3).map((it) => it.day));
    const bottom3 =
      sorted.length >= 6
        ? new Set(sorted.slice(-3).map((it) => it.day))
        : new Set<number>();

    return { maxVal: m, top3Days: top3, bottom3Days: bottom3 };
  }, [activeItems, isBookings]);

  // State interaksi mode bar
  const [selectedDay, setSelectedDay] = useState<number | null>(() => {
    if (activeItems.length > 0) {
      const valid = activeItems.filter((it) => it.samples > 0);
      return valid[0]?.day ?? null;
    }
    return null;
  });

  const selectedItem = useMemo(() => {
    if (selectedDay === null) return activeItems[0] ?? null;
    return activeItems.find((it) => it.day === selectedDay) ?? activeItems[0] ?? null;
  }, [activeItems, selectedDay]);

  const weekSummaries = useMemo(() => bucketDayOfMonthByWeek(activeItems), [activeItems]);

  return (
    <Card className={`p-4 sm:p-5 flex flex-col justify-between space-y-4 ${className}`.trim()}>
      {/* Header Card dengan Switcher View Mode & Periode */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-divider pb-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-ink">
              {viewMode === 'line'
                ? 'Tren Rata-Rata Treatment Harian vs SMA-3 & Benchmark'
                : 'Profil Rata-Rata per Tanggal'}
            </h3>
            {isSmallSample && (
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-warning-soft text-warning border border-warning-line">
                Sampel kecil ({activeMonths} bln) — indikatif
              </span>
            )}
          </div>
          <p className="text-xs text-ink-3 mt-0.5">
            Rata-rata historis {activeMonths} bulan terakhir · Tanggal 1 s/d 31 ({unit})
          </p>
        </div>

        {/* Kontrol Toolbar: Switcher View & Periode */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Switcher Periode 3 Bulan vs 6 Bulan */}
          <div className="inline-flex rounded-lg bg-surface-2 p-0.5 border border-divider text-xs font-medium">
            <button
              type="button"
              onClick={() => setPeriod(3)}
              className={`px-2.5 py-1 rounded-md transition ${
                period === 3
                  ? 'bg-surface-1 text-ink font-semibold shadow-xs'
                  : 'text-ink-3 hover:text-ink'
              }`}
            >
              3 Bulan
            </button>
            <button
              type="button"
              onClick={() => setPeriod(6)}
              className={`px-2.5 py-1 rounded-md transition ${
                period === 6
                  ? 'bg-surface-1 text-ink font-semibold shadow-xs'
                  : 'text-ink-3 hover:text-ink'
              }`}
            >
              6 Bulan
            </button>
          </div>

          {/* Switcher View: Line vs Bar */}
          <div className="inline-flex rounded-lg bg-surface-2 p-0.5 border border-divider text-xs font-medium">
            <button
              type="button"
              onClick={() => setViewMode('line')}
              className={`px-2.5 py-1 rounded-md transition flex items-center gap-1.5 ${
                viewMode === 'line'
                  ? 'bg-surface-1 text-accent font-semibold shadow-xs'
                  : 'text-ink-3 hover:text-ink'
              }`}
            >
              <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M3 17l6-6 4 4 8-8" />
              </svg>
              <span>Line (SMA-3)</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('bar')}
              className={`px-2.5 py-1 rounded-md transition flex items-center gap-1.5 ${
                viewMode === 'bar'
                  ? 'bg-surface-1 text-accent font-semibold shadow-xs'
                  : 'text-ink-3 hover:text-ink'
              }`}
            >
              <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="3" y="10" width="4" height="10" rx="1" />
                <rect x="10" y="5" width="4" height="15" rx="1" />
                <rect x="17" y="12" width="4" height="8" rx="1" />
              </svg>
              <span>Bar</span>
            </button>
          </div>
        </div>
      </div>

      {/* Konten Utama */}
      {isLoading ? (
        <div className="h-64 flex items-center justify-center text-xs text-ink-3">
          Memuat data profil tanggal...
        </div>
      ) : !profiles || activeItems.length === 0 ? (
        <div className="h-64 flex flex-col items-center justify-center text-center text-xs text-ink-3 space-y-1">
          <p className="font-semibold text-ink">Riwayat transaksi belum tersedia</p>
          <p>Profil per tanggal akan muncul setelah transaksi tercatat di database.</p>
        </div>
      ) : viewMode === 'line' ? (
        /* ================= TAMPILAN 1: LINE CHART (SMA-3 & BENCHMARK) ================= */
        <div className="space-y-3">
          <div className="w-full h-64 sm:h-72 pt-2">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={smaData} margin={{ top: 10, right: 15, left: -10, bottom: 20 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                <XAxis
                  dataKey="day"
                  tickLine={false}
                  axisLine={{ stroke: '#cbd5e1' }}
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  ticks={[1, 5, 10, 15, 20, 25, 30]}
                  label={{ value: 'Tanggal', position: 'bottom', offset: 4, fontSize: 11, fill: '#64748b' }}
                />
                <YAxis
                  width={64}
                  domain={[0, (dataMax: number) => Math.max(4, Math.ceil(dataMax + 0.5))]}
                  tickLine={false}
                  axisLine={{ stroke: '#cbd5e1' }}
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  tickFormatter={(v) => (isBookings ? `${v}` : formatRupiahRingkas(v))}
                  label={{
                    value: isBookings ? 'Nilai Treatment' : 'Nilai (Rp)',
                    angle: -90,
                    position: 'insideLeft',
                    offset: 16,
                    fontSize: 11,
                    fill: '#64748b',
                  }}
                />
                <Tooltip
                  content={({ active, payload }) => {
                    if (!active || !payload || payload.length === 0) return null;
                    const pt = payload[0].payload;
                    return (
                      <div className="p-2.5 rounded-lg bg-surface-1 border border-divider shadow-md text-xs space-y-1">
                        <div className="font-bold text-ink">Tanggal {pt.day}</div>
                        <div className="flex items-center justify-between gap-3 text-teal-700">
                          <span className="flex items-center gap-1.5">
                            <span className="w-2.5 h-0.5 bg-teal-600 rounded-full" />
                            <span>Moving Average (3 Hari):</span>
                          </span>
                          <span className="font-bold font-mono">
                            {formatProfileValue(pt.sma3, metricType)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-3 text-ink-2">
                          <span className="flex items-center gap-1.5">
                            <span className="w-1.5 h-1.5 rounded-full bg-ink-3" />
                            <span>Rata-Rata Aktual:</span>
                          </span>
                          <span className="font-semibold font-mono">
                            {formatProfileValue(pt.val, metricType)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-3 text-amber-700 pt-1 border-t border-divider">
                          <span className="flex items-center gap-1.5">
                            <span className="w-2.5 h-0.5 bg-amber-600 rounded-full" />
                            <span>Target Benchmark:</span>
                          </span>
                          <span className="font-semibold font-mono">
                            {formatProfileValue(pt.benchmark, metricType)}
                          </span>
                        </div>
                      </div>
                    );
                  }}
                />
                {/* Garis Horizontal Target Benchmark */}
                {activeBenchmark > 0 && (
                  <ReferenceLine
                    y={activeBenchmark}
                    stroke="#ea580c"
                    strokeWidth={2}
                    label={{
                      value: `Benchmark: ${activeBenchmark}`,
                      position: 'top',
                      fill: '#ea580c',
                      fontSize: 10,
                      fontWeight: 600,
                    }}
                  />
                )}
                {/* Garis Kurva Moving Average (3 Hari) */}
                <Line
                  type="monotone"
                  dataKey="sma3"
                  name="Moving Average (3 Hari)"
                  stroke="#0d9488"
                  strokeWidth={2.5}
                  dot={false}
                  activeDot={{ r: 5, fill: '#0d9488', stroke: '#ffffff', strokeWidth: 2 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>

          {/* Legend di Bawah Grafik Persis Seperti Gambar User */}
          <div className="flex items-center justify-center gap-6 pt-1 text-xs text-ink-2">
            <div className="flex items-center gap-2">
              <span className="w-5 h-1 bg-teal-600 rounded-full shrink-0" />
              <span className="font-medium text-ink">Moving Average (3 Hari)</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-5 h-1 bg-amber-600 rounded-full shrink-0" />
              <span className="font-medium text-ink">Target Benchmark ({activeBenchmark} {unit}/hari)</span>
            </div>
          </div>
        </div>
      ) : (
        /* ================= TAMPILAN 2: BAR STRIP INTERAKTIF ================= */
        <div className="space-y-4">
          <div className="flex items-center justify-end gap-3 text-[11px] text-ink-3">
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-xs bg-warning shrink-0" />
              <span>Puncak (Top 3)</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-xs bg-info/70 shrink-0" />
              <span>Lembah</span>
            </span>
          </div>

          {/* Strip 31 Batang Horizontal Scrollable */}
          <div className="overflow-x-auto pb-1 -mx-2 px-2">
            <div className="min-w-[460px] flex items-end gap-1 h-32 pt-2">
              {activeItems.map((it) => {
                const val = isBookings ? it.avgBookings : it.avgRevenue;
                const isSelected = selectedItem?.day === it.day;
                const isTop = top3Days.has(it.day);
                const isLow = bottom3Days.has(it.day);

                const heightPercent =
                  maxVal > 0 ? Math.max(8, Math.round((val / maxVal) * 100)) : 8;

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

      {/* Footnote */}
      <div className="pt-2.5 border-t border-divider text-[11px] text-ink-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1">
        <span>
          * {viewMode === 'line'
            ? `Kurva Moving Average 3 Hari (SMA-3) menghaluskan fluktuasi harian. Garis benchmark menunjukkan target rata-rata harian (${activeBenchmark} ${unit}/hari).`
            : 'Efek payday dan hari kerja saling bercampur; tanggal 29–31 memiliki sampel bulan lebih sedikit.'}
        </span>
        <span className="italic">Data baseline {activeMonths} bulan terakhir.</span>
      </div>
    </Card>
  );
};
