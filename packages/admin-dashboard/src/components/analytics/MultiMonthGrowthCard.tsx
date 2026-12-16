import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  ResponsiveContainer,
  ComposedChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
} from 'recharts';
import { Card } from '../ui/Card';
import { apiRequest } from '../../services/api';
import { formatRupiahRingkas, formatRupiah } from '../../utils/money';

/** Desimal gaya Indonesia ("3,5" bukan "3.5") untuk angka non-rupiah. */
function formatNaiveDecimal(value: number): string {
  return String(value).replace('.', ',');
}

export interface MonthlyGrowthItem {
  year: number;
  month: number;
  monthKey: string;
  monthLabel: string;
  monthShort: string;
  bookings: number;
  revenue: number;
  daysInMonth: number;
  avgDailyBookings: number;
  momGrowthBookings: number | null;
  momGrowthRevenue: number | null;
}

export interface MonthlyGrowthResponse {
  monthsRequested: number;
  monthsCount: number;
  averageMonthlyBookings: number;
  averageMonthlyRevenue: number;
  averageDailyBookings: number;
  items: MonthlyGrowthItem[];
}

export interface MultiMonthGrowthCardProps {
  metricType: 'bookings' | 'revenue';
  className?: string;
  initialMonths?: 3 | 6 | 12;
}

export const MultiMonthGrowthCard: React.FC<MultiMonthGrowthCardProps> = ({
  metricType,
  className = '',
  initialMonths = 6,
}) => {
  const isBookings = metricType === 'bookings';
  const unit = isBookings ? 'Treatment' : 'Rp';

  const [months, setMonths] = useState<3 | 6 | 12>(initialMonths);
  const [data, setData] = useState<MonthlyGrowthResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const fetchGrowth = useCallback(async (m: number) => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ success: boolean; data: MonthlyGrowthResponse }>(
        `/api/admin/financial-analytics/growth?months=${m}`
      );
      if (res.success && res.data) {
        setData(res.data);
      }
    } catch (err: any) {
      setError(err?.message || 'Gagal memuat tren pertumbuhan bulanan.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchGrowth(months);
  }, [months, fetchGrowth]);

  const items = data?.items ?? [];

  const benchmarkVal = useMemo(() => {
    if (!data) return 0;
    return isBookings ? data.averageMonthlyBookings : data.averageMonthlyRevenue;
  }, [data, isBookings]);

  const benchmarkFormatted = useMemo(() => {
    if (isBookings) return `${benchmarkVal} Treatment`;
    return formatRupiahRingkas(benchmarkVal);
  }, [benchmarkVal, isBookings]);

  const totals = useMemo(() => {
    if (items.length === 0) return { sum: 0, latestGrowth: null };
    const sum = items.reduce((acc, it) => acc + (isBookings ? it.bookings : it.revenue), 0);
    const lastItem = items[items.length - 1];
    const latestGrowth = isBookings ? lastItem.momGrowthBookings : lastItem.momGrowthRevenue;
    return { sum, latestGrowth };
  }, [items, isBookings]);

  return (
    <Card className={`p-4 sm:p-5 flex flex-col justify-between space-y-4 ${className}`.trim()}>
      {/* Header dengan Switcher Periode */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-divider pb-3">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-bold text-ink">Tren Pertumbuhan Bulanan (Growth)</h3>
            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-accent-soft text-accent border border-accent/20">
              {months} Bulan Terakhir
            </span>
          </div>
          <p className="text-xs text-ink-3 mt-0.5">
            Performa volume & nilai per bulan vs rata-rata benchmark ({unit})
          </p>
        </div>

        {/* Switcher 3 Bulan | 6 Bulan | 12 Bulan */}
        <div className="inline-flex rounded-lg bg-surface-2 p-0.5 border border-divider text-xs font-medium self-start sm:self-auto">
          {([3, 6, 12] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMonths(m)}
              className={`px-3 py-1 rounded-md transition cursor-pointer ${
                months === m
                  ? 'bg-surface-1 text-ink font-bold shadow-xs'
                  : 'text-ink-3 hover:text-ink'
              }`}
            >
              {m} Bulan
            </button>
          ))}
        </div>
      </div>

      {/* Konten Grafik */}
      {loading ? (
        <div className="h-64 flex items-center justify-center text-xs text-ink-3">
          Memuat tren pertumbuhan multi-bulan...
        </div>
      ) : error ? (
        <div className="h-64 flex flex-col items-center justify-center text-xs text-danger text-center space-y-2">
          <p>{error}</p>
          <button
            type="button"
            onClick={() => fetchGrowth(months)}
            className="px-3 py-1 bg-surface-2 rounded-lg text-ink hover:bg-surface-1 font-semibold"
          >
            Coba Lagi
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="h-64 flex flex-col items-center justify-center text-xs text-ink-3 text-center space-y-1">
          <p className="font-semibold text-ink">Belum ada riwayat transaksi</p>
          <p>Grafik pertumbuhan akan muncul setelah reservasi tercatat.</p>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="w-full h-64 sm:h-72 pt-1">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={items} margin={{ top: 12, right: 16, left: -10, bottom: 10 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                <XAxis
                  dataKey="monthShort"
                  tickLine={false}
                  axisLine={{ stroke: '#cbd5e1' }}
                  tick={{ fontSize: 11, fill: '#64748b' }}
                />
                <YAxis
                  width={76}
                  tickLine={false}
                  axisLine={{ stroke: '#cbd5e1' }}
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  tickFormatter={(v) => (isBookings ? `${v}` : formatRupiahRingkas(v))}
                />
                <Tooltip
                  content={({ active, payload }) => {
                    if (!active || !payload || payload.length === 0) return null;
                    const it = payload[0].payload as MonthlyGrowthItem;
                    const mom = isBookings ? it.momGrowthBookings : it.momGrowthRevenue;
                    return (
                      <div className="p-3 rounded-xl bg-surface-1 border border-divider shadow-lg text-xs space-y-1.5 min-w-56">
                        <div className="font-bold text-ink border-b border-divider pb-1 flex items-center justify-between">
                          <span>{it.monthLabel}</span>
                          {mom !== null && (
                            <span
                              className={`text-[10px] font-bold px-1.5 py-0.5 rounded-md ${
                                mom >= 0 ? 'bg-success/15 text-success' : 'bg-danger/15 text-danger'
                              }`}
                            >
                              {mom >= 0 ? `+${mom}%` : `${mom}%`} MoM
                            </span>
                          )}
                        </div>
                        <div className="flex items-center justify-between gap-3 text-ink">
                          <span className="text-ink-3">Total Treatment:</span>
                          <span className="font-bold font-mono text-accent">
                            {it.bookings} Treatment
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-3 text-ink">
                          <span className="text-ink-3">Total Nilai Booking:</span>
                          <span className="font-semibold font-mono">
                            {formatRupiah(it.revenue)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-3 text-ink">
                          <span className="text-ink-3">Rata-Rata Harian:</span>
                          <span className="font-semibold font-mono">
                            {it.avgDailyBookings} Treatment / hari
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-3 text-amber-700 pt-1 border-t border-divider">
                          <span className="text-amber-800">Rata-Rata Bulanan:</span>
                          <span className="font-bold font-mono">
                            {benchmarkFormatted}
                          </span>
                        </div>
                      </div>
                    );
                  }}
                />
                {/* Batang Pertumbuhan Bulanan */}
                <Bar
                  dataKey={isBookings ? 'bookings' : 'revenue'}
                  fill="rgb(var(--c-accent))"
                  radius={[4, 4, 0, 0]}
                />
                {/* Garis Horizontal Target Benchmark / Rata-rata Bulanan.
                    Diletakkan setelah <Bar> agar label tidak tertutup batang. */}
                {benchmarkVal > 0 && (
                  <ReferenceLine
                    y={benchmarkVal}
                    stroke="#ea580c"
                    strokeWidth={2}
                    ifOverflow="extendDomain"
                    label={{
                      value: `Rata-rata: ${benchmarkFormatted}`,
                      position: 'insideTopLeft',
                      dy: -2,
                      fill: '#ea580c',
                      fontSize: 10,
                      fontWeight: 600,
                    }}
                  />
                )}
              </ComposedChart>
            </ResponsiveContainer>
          </div>

          {/* 4 Mini KPI Ringkasan Periode */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 text-xs">
            <div className="p-2.5 rounded-xl bg-surface-2 border border-divider">
              <span className="text-[11px] text-ink-3 block">Total {months} Bulan</span>
              <span className="font-bold text-ink text-sm mt-0.5 block">
                {isBookings ? `${totals.sum} Treatment` : formatRupiahRingkas(totals.sum)}
              </span>
            </div>
            <div className="p-2.5 rounded-xl bg-surface-2 border border-divider">
              <span className="text-[11px] text-ink-3 block">Rata-Rata per Bulan</span>
              <span className="font-bold text-amber-600 text-sm mt-0.5 block">
                {benchmarkFormatted}
              </span>
            </div>
            <div className="p-2.5 rounded-xl bg-surface-2 border border-divider">
              <span className="text-[11px] text-ink-3 block">Rata-Rata per Hari</span>
              <span className="font-bold text-ink text-sm mt-0.5 block">
                {data ? `${formatNaiveDecimal(data.averageDailyBookings)} Treatment` : '-'}
              </span>
            </div>
            <div className="p-2.5 rounded-xl bg-surface-2 border border-divider">
              <span className="text-[11px] text-ink-3 block">Pertumbuhan Terakhir</span>
              <span
                className={`font-bold text-sm mt-0.5 block ${
                  totals.latestGrowth !== null && totals.latestGrowth >= 0
                    ? 'text-success'
                    : 'text-danger'
                }`}
              >
                {totals.latestGrowth !== null
                  ? `${totals.latestGrowth >= 0 ? '+' : ''}${formatNaiveDecimal(totals.latestGrowth)}% MoM`
                  : '-'}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Footnote */}
      <div className="pt-2.5 border-t border-divider text-[11px] text-ink-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1">
        <span>
          * Garis horizontal oranye: Rata-rata performa bulanan ({benchmarkFormatted} / bulan).
        </span>
        <span className="italic">Data agregasi riil dari {items.length} bulan historis tercatat.</span>
      </div>
    </Card>
  );
};
