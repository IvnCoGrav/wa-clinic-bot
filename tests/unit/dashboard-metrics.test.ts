import { describe, it, expect } from 'vitest';
import {
  pickNumber,
  hasChartData,
  formatRupiah,
  mapDailyTrendToChart,
  mapCumulativeTrendToChart,
  describeCumulativeTitle,
  describeForecastMethod,
  capitalizeMonthName,
} from '../../packages/admin-dashboard/src/lib/dashboard-metrics';

describe('dashboard-metrics helper (audit anti-slop)', () => {
  describe('pickNumber', () => {
    it('returns number when input is a valid finite number', () => {
      expect(pickNumber(42)).toBe(42);
      expect(pickNumber(0)).toBe(0);
      expect(pickNumber(-10)).toBe(-10);
    });

    it('returns fallback when input is null, undefined, NaN, or non-number', () => {
      expect(pickNumber(null)).toBeNull();
      expect(pickNumber(undefined)).toBeNull();
      expect(pickNumber(NaN)).toBeNull();
      expect(pickNumber(Infinity)).toBeNull();
      expect(pickNumber('142' as any, 0)).toBe(0);
    });
  });

  describe('hasChartData', () => {
    it('returns false for empty or all-zero arrays', () => {
      expect(hasChartData([])).toBe(false);
      expect(hasChartData([{ revenue: 0, bookings: 0 }])).toBe(false);
      expect(hasChartData([{ revenue: 0 }, { bookings: 0 }])).toBe(false);
    });

    it('returns true if any item has positive revenue or bookings', () => {
      expect(hasChartData([{ revenue: 100000, bookings: 0 }])).toBe(true);
      expect(hasChartData([{ revenue: 0, bookings: 2 }])).toBe(true);
    });
  });

  describe('formatRupiah', () => {
    it('formats valid numbers with IDR currency style', () => {
      const res = formatRupiah(3600000);
      expect(res).toContain('3.600.000');
    });

    it('memakai tanda hubung untuk null, undefined, atau NaN', () => {
      expect(formatRupiah(null)).toBe('-');
      expect(formatRupiah(undefined)).toBe('-');
      expect(formatRupiah(NaN)).toBe('-');
    });
  });

  describe('mapCumulativeTrendToChart (Fase 3)', () => {
    it('returns empty array for non-array inputs', () => {
      expect(mapCumulativeTrendToChart(null as any)).toEqual([]);
      expect(mapCumulativeTrendToChart(undefined as any)).toEqual([]);
      expect(mapCumulativeTrendToChart('not-array' as any)).toEqual([]);
    });

    it('maps valid points, handling nulls and NaNs gracefully', () => {
      const input = [
        {
          day: 1,
          dateStr: '2026-11-01',
          dayName: 'Min',
          isPastOrToday: true,
          isForecast: false,
          scheduledRevenue: 0,
          cumulativeRevenue: 150000,
          cumulativeRepeatRevenue: 50000,
          cumulativeNewRevenue: 100000,
          cumulativeBookings: 1,
          cumulativeRepeatBookings: 0.3,
          cumulativeNewBookings: 0.7,
          cumulativeLastMonthRevenue: 120000,
          cumulativeLastMonthBookings: 1,
          cumulativeAvgRevenue: 130000,
          cumulativeAvgBookings: 1.1,
          cumulativeForecastRevenue: null,
          cumulativeForecastBookings: null,
        },
        {
          day: 2,
          dateStr: '2026-11-02',
          dayName: 'Sen',
          isPastOrToday: false,
          isForecast: true,
          scheduledRevenue: 200000,
          cumulativeRevenue: null,
          cumulativeRepeatRevenue: null,
          cumulativeNewRevenue: null,
          cumulativeBookings: null,
          cumulativeRepeatBookings: null,
          cumulativeNewBookings: null,
          cumulativeLastMonthRevenue: null,
          cumulativeLastMonthBookings: null,
          cumulativeAvgRevenue: 260000,
          cumulativeAvgBookings: 2.2,
          cumulativeForecastRevenue: 300000,
          cumulativeForecastBookings: 2.5,
        },
      ];

      const res = mapCumulativeTrendToChart(input);
      expect(res.length).toBe(2);

      expect(res[0].name).toBe('1');
      expect(res[0].hasHappened).toBe(true);
      expect(res[0].isForecast).toBe(false);
      expect(res[0].cumulativeRevenue).toBe(150000);
      expect(res[0].cumulativeForecastRevenue).toBeNull();

      expect(res[1].name).toBe('2');
      expect(res[1].hasHappened).toBe(false);
      expect(res[1].isForecast).toBe(true);
      expect(res[1].cumulativeRevenue).toBeNull();
      expect(res[1].cumulativeForecastRevenue).toBe(300000);
      expect(res[1].scheduledRevenue).toBe(200000);
    });
  });

  describe('mapDailyTrendToChart (Treatment Density & Baseline Bookings)', () => {
    it('maps bookingsCount and baseline bookings for treatment density display', () => {
      const input = [
        {
          day: 15,
          dateStr: '2026-11-15',
          dayName: 'Min',
          isPastOrToday: true,
          revenue: 1500000,
          lunasRevenue: 1200000,
          pendingRevenue: 300000,
          bookingsCount: 6,
          lastMonthRevenue: 1000000,
          lastMonthBookings: 4,
          avg6mRevenue: 1100000,
          avg6mBookings: 4.5,
          baselineSamples: 6,
        },
      ];

      const res = mapDailyTrendToChart(input);
      expect(res.length).toBe(1);
      expect(res[0].bookings).toBe(6);
      expect(res[0].lastMonthBookings).toBe(4);
      expect(res[0].avg6mBookings).toBe(4.5);
      expect(res[0].revenue).toBe(1500000);
      expect(res[0].lastMonthRevenue).toBe(1000000);
      expect(res[0].avg6mRevenue).toBe(1100000);
    });
  });

  describe('mapDailyTrendToChart — konsistensi metrik', () => {
    it('men-null-kan revenue DAN bookings untuk hari yang belum terjadi', () => {
      const res = mapDailyTrendToChart([
        { day: 1, isPastOrToday: true, revenue: 100000, bookingsCount: 2 },
        { day: 20, isPastOrToday: false, revenue: 500000, bookingsCount: 7 },
      ]);

      expect(res[0].revenue).toBe(100000);
      expect(res[0].bookings).toBe(2);
      // Metrik Reservasi tidak boleh menampilkan jadwal masa depan sebagai realisasi.
      expect(res[1].revenue).toBeNull();
      expect(res[1].bookings).toBeNull();
    });
  });

  describe('helper judul & proyeksi', () => {
    it('mengapitalisasi nama bulan dari backend', () => {
      expect(capitalizeMonthName('desember')).toBe('Desember');
      expect(capitalizeMonthName('')).toBe('');
      expect(capitalizeMonthName(null)).toBe('');
    });

    it('judul mengikuti posisi bulan', () => {
      expect(describeCumulativeTitle('current', 'desember', 2026)).toBe(
        'Akumulasi MTD & Proyeksi (Desember 2026)'
      );
      expect(describeCumulativeTitle('past', 'november', 2026)).toBe(
        'Akumulasi Penuh (November 2026)'
      );
      expect(describeCumulativeTitle('future', 'januari', 2027)).toBe(
        'Belum Berjalan (Januari 2027)'
      );
    });

    it('menjelaskan metode proyeksi termasuk pacing factor', () => {
      expect(describeForecastMethod('BASELINE_PACED', 1.124)).toContain('1.12×');
      expect(describeForecastMethod('BASELINE_ONLY')).toContain('baseline historis');
      expect(describeForecastMethod('RUN_RATE_FLAT')).toContain('run-rate');
      expect(describeForecastMethod('HISTORICAL')).toContain('realisasi penuh');
      expect(describeForecastMethod('NOT_APPLICABLE')).toContain('belum berjalan');
    });
  });
});
