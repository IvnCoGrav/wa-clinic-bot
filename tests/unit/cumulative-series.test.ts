import { describe, it, expect } from 'vitest';
import {
  buildCumulativeBreakdownSeries,
  type CumulativeMetricType,
} from '../../packages/admin-dashboard/src/lib/cumulativeSeries';
import { mapCumulativeTrendToChart } from '../../packages/admin-dashboard/src/lib/dashboard-metrics';

describe('buildCumulativeBreakdownSeries', () => {
  it('memetakan metrik reservasi ke kolom bookings', () => {
    const series = buildCumulativeBreakdownSeries('bookings');
    expect(series.map((s) => s.key)).toEqual(['new', 'repeat']);
    expect(series.map((s) => s.dataKey)).toEqual([
      'cumulativeNewBookings',
      'cumulativeRepeatBookings',
    ]);
  });

  it('memetakan metrik rupiah ke kolom revenue', () => {
    const series = buildCumulativeBreakdownSeries('revenue');
    expect(series.map((s) => s.dataKey)).toEqual([
      'cumulativeNewRevenue',
      'cumulativeRepeatRevenue',
    ]);
  });

  it.each<CumulativeMetricType>(['bookings', 'revenue'])(
    'TIDAK menumpuk seri breakdown untuk metrik %s (stackId wajib null)',
    (metricType) => {
      const series = buildCumulativeBreakdownSeries(metricType);
      expect(series).toHaveLength(2);
      for (const s of series) {
        // Regresi 2026-12-11: stackId yang sama membuat garis repeat menempel
        // di total sehingga nilainya tidak terbaca.
        expect(s.stackId).toBeNull();
      }
    }
  );

  it('memberi dataKey berbeda untuk baru dan repeat', () => {
    for (const metricType of ['bookings', 'revenue'] as const) {
      const [first, second] = buildCumulativeBreakdownSeries(metricType);
      expect(first.dataKey).not.toBe(second.dataKey);
    }
  });
});

describe('invariant data breakdown akumulasi', () => {
  it('baru + repeat = total pada titik akumulasi reservasi', () => {
    const [point] = mapCumulativeTrendToChart([
      {
        day: 11,
        cumulativeBookings: 71,
        cumulativeNewBookings: 30,
        cumulativeRepeatBookings: 41,
      },
    ]);
    expect(point.cumulativeNewBookings! + point.cumulativeRepeatBookings!).toBe(
      point.cumulativeBookings
    );
  });

  it('baru + repeat = total pada titik akumulasi rupiah', () => {
    const [point] = mapCumulativeTrendToChart([
      {
        day: 11,
        cumulativeRevenue: 7545000,
        cumulativeNewRevenue: 3420000,
        cumulativeRepeatRevenue: 4125000,
      },
    ]);
    expect(point.cumulativeNewRevenue! + point.cumulativeRepeatRevenue!).toBe(
      point.cumulativeRevenue
    );
  });
});
