import { describe, it, expect } from 'vitest';
import {
  mapAnalyticsProfiles,
  pickProfileExtremes,
  bucketDayOfMonthByWeek,
  formatProfileValue,
  computeSma3,
  type WeekdayProfileItem,
  type DayOfMonthProfileItem,
} from '../../packages/admin-dashboard/src/lib/analyticsProfiles';
import { resolveDailyComparisonKeys } from '../../packages/admin-dashboard/src/lib/dailyChartSeries';

describe('Dashboard Analytics Profiles & Chart Series Helpers (Fase 3)', () => {
  describe('mapAnalyticsProfiles', () => {
    it('mengembalikan null untuk input invalid atau bukan objek', () => {
      expect(mapAnalyticsProfiles(null)).toBeNull();
      expect(mapAnalyticsProfiles(undefined)).toBeNull();
      expect(mapAnalyticsProfiles('string')).toBeNull();
      expect(mapAnalyticsProfiles({})).toBeNull();
      expect(mapAnalyticsProfiles({ weekday: [] })).toBeNull();
    });

    it('menormalisasi nilai non-finite, samples negatif, dan mengurutkan weekday ke Senin..Minggu', () => {
      const raw = {
        monthsUsed: 4.8,
        weekday: [
          { dayOfWeek: 0, dayName: 'Minggu', avgRevenue: 100000, avgBookings: 1.2, samples: 4 },
          { dayOfWeek: 2, dayName: 'Selasa', avgRevenue: NaN, avgBookings: null, samples: -5 },
          { dayOfWeek: 1, dayName: 'Senin', avgRevenue: 250000, avgBookings: 2.5, samples: 4 },
        ],
        dayOfMonth: [
          { day: 15, avgRevenue: 300000, avgBookings: 3.1, samples: 4 },
          { day: 2, avgRevenue: 150000, avgBookings: 1.5, samples: 4 },
          { day: 99, avgRevenue: 500000, avgBookings: 5, samples: 1 }, // Invalid day
        ],
      };

      const mapped = mapAnalyticsProfiles(raw);
      expect(mapped).not.toBeNull();
      expect(mapped!.monthsUsed).toBe(5);

      // Urutan weekday: Senin (1) lalu Selasa (2) lalu Minggu (0)
      expect(mapped!.weekday[0].dayOfWeek).toBe(1);
      expect(mapped!.weekday[1].dayOfWeek).toBe(2);
      expect(mapped!.weekday[2].dayOfWeek).toBe(0);

      // Nilai Selasa dinormalisasi ke 0
      expect(mapped!.weekday[1].avgRevenue).toBe(0);
      expect(mapped!.weekday[1].avgBookings).toBe(0);
      expect(mapped!.weekday[1].samples).toBe(0);

      // Day of month terurut dan mengabaikan tgl 99
      expect(mapped!.dayOfMonth).toHaveLength(2);
      expect(mapped!.dayOfMonth[0].day).toBe(2);
      expect(mapped!.dayOfMonth[1].day).toBe(15);
    });
  });

  describe('pickProfileExtremes', () => {
    it('mengabaikan bucket dengan samples 0 dan return peak=null bila semua 0', () => {
      const items: WeekdayProfileItem[] = [
        { dayOfWeek: 1, dayName: 'Senin', avgRevenue: 0, avgBookings: 0, samples: 4 },
        { dayOfWeek: 2, dayName: 'Selasa', avgRevenue: 500000, avgBookings: 5, samples: 0 }, // samples 0 diabaikan
      ];

      const res = pickProfileExtremes(items, 'revenue');
      expect(res.peak).toBeNull();
      expect(res.low).toBeNull();
      expect(res.max).toBe(0);
    });

    it('menemukan peak dan low secara akurat ketika ada >= 2 bucket valid', () => {
      const items: WeekdayProfileItem[] = [
        { dayOfWeek: 1, dayName: 'Senin', avgRevenue: 200000, avgBookings: 2.0, samples: 4 },
        { dayOfWeek: 2, dayName: 'Selasa', avgRevenue: 150000, avgBookings: 1.5, samples: 4 },
        { dayOfWeek: 3, dayName: 'Rabu', avgRevenue: 400000, avgBookings: 4.0, samples: 4 },
      ];

      const resRev = pickProfileExtremes(items, 'revenue');
      expect(resRev.peak?.dayOfWeek).toBe(3);
      expect(resRev.low?.dayOfWeek).toBe(2);
      expect(resRev.max).toBe(400000);

      const resBook = pickProfileExtremes(items, 'bookings');
      expect(resBook.peak?.dayOfWeek).toBe(3);
      expect(resBook.low?.dayOfWeek).toBe(2);
      expect(resBook.max).toBe(4.0);
    });

    it('low bernilai null bila hanya ada 1 bucket valid', () => {
      const items: WeekdayProfileItem[] = [
        { dayOfWeek: 1, dayName: 'Senin', avgRevenue: 200000, avgBookings: 2.0, samples: 4 },
      ];

      const res = pickProfileExtremes(items, 'revenue');
      expect(res.peak?.dayOfWeek).toBe(1);
      expect(res.low).toBeNull();
      expect(res.max).toBe(200000);
    });
  });

  describe('bucketDayOfMonthByWeek', () => {
    it('mengelompokkan tanggal ke 5 minggu dengan rata-rata tertimbang samples dan melewati minggu kosong', () => {
      const items: DayOfMonthProfileItem[] = [
        // Minggu ke-1 (tgl 1-7)
        { day: 1, avgRevenue: 100000, avgBookings: 1.0, samples: 2 },
        { day: 5, avgRevenue: 200000, avgBookings: 2.0, samples: 2 },
        // Minggu ke-4 (tgl 22-28)
        { day: 25, avgRevenue: 300000, avgBookings: 3.0, samples: 4 },
      ];

      const weeks = bucketDayOfMonthByWeek(items);
      expect(weeks).toHaveLength(2); // w1 dan w4 saja, w2, w3, w5 dilewati

      expect(weeks[0].key).toBe('w1');
      expect(weeks[0].samples).toBe(4); // 2 + 2
      // Weighted rev: (100k*2 + 200k*2) / 4 = 150k
      expect(weeks[0].avgRevenue).toBe(150000);
      expect(weeks[0].avgBookings).toBe(1.5);

      expect(weeks[1].key).toBe('w4');
      expect(weeks[1].samples).toBe(4);
      expect(weeks[1].avgRevenue).toBe(300000);
      expect(weeks[1].avgBookings).toBe(3.0);
    });
  });

  describe('formatProfileValue', () => {
    it('memakai format Rupiah untuk revenue dan Treatment untuk bookings', () => {
      expect(formatProfileValue(2500000, 'revenue')).toContain('2.500.000');
      expect(formatProfileValue(3.45, 'bookings')).toBe('3.5 Treatment');
      expect(formatProfileValue(4, 'bookings')).toBe('4 Treatment');
    });
  });

  describe('resolveDailyComparisonKeys', () => {
    it('mengembalikan key dan formatter yang tepat untuk mode revenue', () => {
      const keys = resolveDailyComparisonKeys('revenue');
      expect(keys.lastMonth).toBe('lastMonthRevenue');
      expect(keys.baseline).toBe('avg6mRevenue');
      expect(keys.unitLabel).toBe('Rp');
      expect(keys.axisTick(1500000)).toBe('Rp 1,5 jt');
      expect(keys.axisTick(200000)).toBe('Rp 200 rb');
    });

    it('mengembalikan key dan formatter yang tepat untuk mode bookings', () => {
      const keys = resolveDailyComparisonKeys('bookings');
      expect(keys.lastMonth).toBe('lastMonthBookings');
      expect(keys.baseline).toBe('avg6mBookings');
      expect(keys.unitLabel).toBe('Treatment');
      expect(keys.axisTick(3.6)).toBe('4');
      expect(keys.axisTick(0)).toBe('0');
    });
  });

  describe('computeSma3', () => {
    it('mengembalikan array kosong bila items kosong', () => {
      expect(computeSma3([])).toEqual([]);
    });

    it('menghitung Moving Average 3 Hari (SMA-3) dan target benchmark dengan tepat', () => {
      const items: DayOfMonthProfileItem[] = [
        { day: 1, avgRevenue: 300000, avgBookings: 3.0, samples: 6 },
        { day: 2, avgRevenue: 250000, avgBookings: 2.5, samples: 6 },
        { day: 3, avgRevenue: 250000, avgBookings: 2.5, samples: 6 },
        { day: 4, avgRevenue: 350000, avgBookings: 3.5, samples: 6 },
        { day: 5, avgRevenue: 250000, avgBookings: 2.5, samples: 6 },
        { day: 6, avgRevenue: 370000, avgBookings: 3.7, samples: 6 },
      ];

      const res = computeSma3(items, 'bookings', 2.7);
      expect(res).toHaveLength(6);

      // Day 1 (idx 0): circular wrap-around dari day 5 (2.5), day 6 (3.7), day 1 (3.0) -> (2.5 + 3.7 + 3.0)/3 = 3.07
      expect(res[0].day).toBe(1);
      expect(res[0].val).toBe(3.0);
      expect(res[0].sma3).toBe(3.07);
      expect(res[0].benchmark).toBe(2.7);

      // Day 4 (idx 3): day 2 (2.5), day 3 (2.5), day 4 (3.5) -> (2.5 + 2.5 + 3.5)/3 = 2.83
      expect(res[3].day).toBe(4);
      expect(res[3].val).toBe(3.5);
      expect(res[3].sma3).toBe(2.83);

      // Day 6 (idx 5): day 4 (3.5), day 5 (2.5), day 6 (3.7) -> (3.5 + 2.5 + 3.7)/3 = 3.23
      expect(res[5].day).toBe(6);
      expect(res[5].val).toBe(3.7);
      expect(res[5].sma3).toBe(3.23);
    });
  });
});
