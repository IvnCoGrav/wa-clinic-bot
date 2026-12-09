import React from 'react';
import {
  ResponsiveContainer,
  ComposedChart,
  Area,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceArea,
} from 'recharts';
import { ChartSeriesToggle, type ChartSeriesToggleItem } from './ChartSeriesToggle';
import { CumulativeComparisonTooltip } from './CumulativeComparisonTooltip';
import { chartTheme } from '../../lib/chartTheme';
import { describeForecastMethod, type CumulativeChartPoint, type ForecastSummaryDto } from '../../lib/dashboard-metrics';
import { formatRupiahRingkas } from '../../utils/money';

const SERIES_COLOR = {
  total: chartTheme.accent,
  new: 'rgb(var(--c-d3))',
  repeat: 'rgb(var(--c-d7))',
  last: 'rgb(var(--c-info))',
  avg: 'rgb(var(--c-warning))',
  forecast: chartTheme.series[5],
} as const;

export interface CumulativeTrendChartProps {
  data: CumulativeChartPoint[];
  metricType: 'revenue' | 'bookings';
  visible: Record<string, boolean>;
  toggleItems: ChartSeriesToggleItem[];
  onToggle: (key: string) => void;
  labels: { current: string; previous: string; baseline: string };
  baselineAvailable: boolean;
  monthsUsed: number;
  monthsRequested: number;
  forecastSummary?: ForecastSummaryDto | null;
  /** Jumlah reservasi terjadwal sisa bulan (untuk metrik Reservasi). */
  scheduledBookings?: number;
}

function formatCompactRupiah(amount: number): string {
  return formatRupiahRingkas(amount);
}

export const CumulativeTrendChart: React.FC<CumulativeTrendChartProps> = ({
  data,
  metricType,
  visible,
  toggleItems,
  onToggle,
  labels,
  baselineAvailable,
  monthsUsed,
  monthsRequested,
  forecastSummary,
  scheduledBookings = 0,
}) => {
  const gridStroke = chartTheme.grid.stroke;
  // Pace & sisa terjadwal harus mengikuti satuan metrik aktif: angka pace
  // rupiah tidak boleh dipakai untuk menjelaskan proyeksi jumlah reservasi.
  const activePacing =
    metricType === 'revenue'
      ? forecastSummary?.pacingFactor
      : forecastSummary?.pacingFactorBookings ?? null;
  const scheduledRemaining =
    metricType === 'revenue'
      ? forecastSummary?.scheduledFutureRevenue ?? 0
      : scheduledBookings;
  const scheduledLabel =
    metricType === 'revenue' ? 'Terjadwal sisa bulan' : 'Reservasi terjadwal sisa bulan';

  const keys =
    metricType === 'revenue'
      ? {
          total: 'cumulativeRevenue',
          new: 'cumulativeNewRevenue',
          repeat: 'cumulativeRepeatRevenue',
          last: 'cumulativeLastMonthRevenue',
          avg: 'cumulativeAvgRevenue',
          forecast: 'cumulativeForecastRevenue',
        }
      : {
          total: 'cumulativeBookings',
          new: 'cumulativeNewBookings',
          repeat: 'cumulativeRepeatBookings',
          last: 'cumulativeLastMonthBookings',
          avg: 'cumulativeAvgBookings',
          forecast: 'cumulativeForecastBookings',
        };

  const yTickFormatter =
    metricType === 'revenue'
      ? formatCompactRupiah
      : (v: number) => `${Math.round(v)}`;

  return (
    <div className="space-y-4">
      {/* Series Toggles */}
      <div className="flex items-center justify-end">
        <ChartSeriesToggle
          items={toggleItems}
          visible={visible}
          onToggle={onToggle}
        />
      </div>

      {/* Chart Canvas */}
      <div className="h-72 w-full pt-1">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 10, right: 10, left: 0, bottom: 20 }}>
            <defs>
              <linearGradient id="colorCumRevenue" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor={SERIES_COLOR.total} stopOpacity={0.25} />
                <stop offset="95%" stopColor={SERIES_COLOR.total} stopOpacity={0} />
              </linearGradient>
              <linearGradient id="colorCumNew" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor={SERIES_COLOR.new} stopOpacity={0.22} />
                <stop offset="95%" stopColor={SERIES_COLOR.new} stopOpacity={0} />
              </linearGradient>
              <linearGradient id="colorCumRepeat" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor={SERIES_COLOR.repeat} stopOpacity={0.22} />
                <stop offset="95%" stopColor={SERIES_COLOR.repeat} stopOpacity={0} />
              </linearGradient>
            </defs>

            <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} vertical={false} />

            {/* Zona proyeksi: latar berbeda agar tidak terbaca sebagai realisasi. */}
            {forecastSummary?.method !== 'HISTORICAL' &&
              forecastSummary?.method !== 'NOT_APPLICABLE' &&
              forecastSummary != null &&
              forecastSummary.asOfDay > 0 &&
              forecastSummary.daysRemaining > 0 && (
                <ReferenceArea
                  x1={forecastSummary.asOfDay + 1}
                  x2={forecastSummary.asOfDay + forecastSummary.daysRemaining}
                  fill="rgb(var(--c-ink-3))"
                  fillOpacity={0.07}
                />
              )}

            <XAxis
              dataKey="day"
              tickLine={false}
              stroke={chartTheme.axis.stroke}
              fontSize={11}
              tickFormatter={(d) => `Tgl ${d}`}
            />

            <YAxis
              tickLine={false}
              stroke={chartTheme.axis.stroke}
              fontSize={11}
              width={72}
              tickFormatter={yTickFormatter}
            />

            <Tooltip
              content={
                <CumulativeComparisonTooltip
                  labels={labels}
                  metricType={metricType}
                  baselineAvailable={baselineAvailable}
                  monthsUsed={monthsUsed}
                  forecastSummary={forecastSummary}
                />
              }
            />

            {/* 1. Realisasi Total (Area bila solo, Line kontur bila breakdown aktif) */}
            {visible.total && (
              !(visible.new || visible.repeat) ? (
                <Area
                  type="monotone"
                  dataKey={keys.total}
                  stroke={chartTheme.accent}
                  fill="url(#colorCumRevenue)"
                  strokeWidth={2.5}
                  dot={false}
                  connectNulls={false}
                />
              ) : (
                <Line
                  type="monotone"
                  dataKey={keys.total}
                  name={`${labels.current} (Total)`}
                  stroke={chartTheme.accent}
                  strokeWidth={3}
                  dot={false}
                  connectNulls={false}
                />
              )
            )}

            {/* 2. Realisasi Stacked Breakdown (Pasien Baru) */}
            {visible.new && (
              <Area
                type="monotone"
                dataKey={keys.new}
                stackId="cum"
                stroke={SERIES_COLOR.new}
                fill="url(#colorCumNew)"
                strokeWidth={2}
                dot={false}
                connectNulls={false}
              />
            )}

            {/* 3. Realisasi Stacked Breakdown (Reservasi Repeat) */}
            {visible.repeat && (
              <Area
                type="monotone"
                dataKey={keys.repeat}
                stackId="cum"
                stroke={SERIES_COLOR.repeat}
                fill="url(#colorCumRepeat)"
                strokeWidth={2}
                dot={false}
                connectNulls={false}
              />
            )}

            {/* 4. Bulan Lalu (Putus-Putus Halus) */}
            {visible.last && (
              <Line
                type="monotone"
                dataKey={keys.last}
                stroke={SERIES_COLOR.last}
                strokeDasharray="4 4"
                strokeWidth={2}
                dot={false}
                connectNulls={false}
              />
            )}

            {/* 5. Baseline Rata-Rata */}
            {visible.avg && baselineAvailable && (
              <Line
                type="monotone"
                dataKey={keys.avg}
                stroke={SERIES_COLOR.avg}
                strokeWidth={2.5}
                dot={false}
                connectNulls={false}
              />
            )}

            {/* 6. Proyeksi Akhir Bulan (Forecasting Dashed Line) */}
            {visible.forecast && (
              <Line
                type="monotone"
                dataKey={keys.forecast}
                stroke={SERIES_COLOR.forecast}
                strokeDasharray="3 3"
                strokeWidth={2}
                dot={false}
                connectNulls={false}
              />
            )}

            {/* 7. Pace Target Bulanan (Garis Putus-Putus Merah/Danger Halus) */}
            {metricType === 'revenue' && visible.targetPace && (
              <Line
                type="linear"
                dataKey="targetPaceRevenue"
                stroke="rgb(var(--c-danger))"
                strokeDasharray="5 5"
                strokeWidth={2}
                dot={false}
                connectNulls={false}
              />
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      {/* Catatan Kaki Baseline & Forecasting */}
      <div className="pt-2 flex flex-col sm:flex-row sm:items-start justify-between text-[11px] text-ink-3 border-t border-divider gap-1">
        <span>
          <span>
            * {baselineAvailable
              ? `Basis baseline ${monthsUsed} bulan historis (diminta ${monthsRequested})`
              : 'Baseline historis dinonaktifkan (data belum cukup)'}
          </span>
          <span>{' · '}{describeForecastMethod(forecastSummary?.method, activePacing)}</span>
          {scheduledRemaining > 0 && (
            <span>
              {' · '}{scheduledLabel}:{' '}
              {metricType === 'revenue'
                ? formatRupiahRingkas(scheduledRemaining)
                : `${Math.round(scheduledRemaining)} reservasi`}
            </span>
          )}
          {metricType === 'revenue' && forecastSummary?.cancellationRate ? (
            <span>
              {' · '}Base forecast memakai cancellation rate historis {forecastSummary.cancellationRate}%
            </span>
          ) : null}
        </span>
        <span className="italic">
          {forecastSummary?.method === 'HISTORICAL' || forecastSummary?.method === 'NOT_APPLICABLE'
            ? 'Tidak ada proyeksi untuk periode ini.'
            : 'Bidang abu-abu & garis putus-putus = proyeksi, bukan realisasi.'}
        </span>
      </div>
    </div>
  );
};
