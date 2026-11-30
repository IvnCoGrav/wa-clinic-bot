import { formatRupiah } from '../utils/money';

export type DailyMetricType = 'revenue' | 'bookings';

export interface ProfileBucket {
  avgRevenue: number;
  avgBookings: number;
  samples: number;
}

export interface WeekdayProfileItem extends ProfileBucket {
  dayOfWeek: number;
  dayName: string;
}

export interface DayOfMonthProfileItem extends ProfileBucket {
  day: number;
}

export interface AnalyticsProfilesView {
  monthsUsed: number;
  weekday: WeekdayProfileItem[];
  dayOfMonth: DayOfMonthProfileItem[];
  dayOfMonth3m?: DayOfMonthProfileItem[];
  dayOfMonth6m?: DayOfMonthProfileItem[];
  overallAvgBookings?: number;
  overallAvgBookings3m?: number;
  overallAvgBookings6m?: number;
}

export interface WeekSummaryBucket {
  key: string;
  label: string;
  avgRevenue: number;
  avgBookings: number;
  samples: number;
}

/**
 * Memetakan payload baselineProfiles dari API ke view model frontend yang aman (anti-slop).
 */
export function mapAnalyticsProfiles(raw: unknown): AnalyticsProfilesView | null {
  if (!raw || typeof raw !== 'object') return null;

  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.weekday) || !Array.isArray(r.dayOfMonth)) return null;

  const monthsUsed =
    typeof r.monthsUsed === 'number' && Number.isFinite(r.monthsUsed)
      ? Math.max(0, Math.round(r.monthsUsed))
      : 0;

  const orderMap: Record<number, number> = { 1: 0, 2: 1, 3: 2, 4: 3, 5: 4, 6: 5, 0: 6 };

  const weekday: WeekdayProfileItem[] = r.weekday.map((item: any) => {
    const dow =
      typeof item?.dayOfWeek === 'number' && Number.isFinite(item.dayOfWeek)
        ? Math.round(item.dayOfWeek)
        : 0;
    const dayName =
      typeof item?.dayName === 'string' && item.dayName.trim()
        ? item.dayName.trim()
        : `H${dow === 0 ? 7 : dow}`;
    const avgRevenue =
      typeof item?.avgRevenue === 'number' && Number.isFinite(item.avgRevenue)
        ? Math.max(0, Math.round(item.avgRevenue))
        : 0;
    const avgBookings =
      typeof item?.avgBookings === 'number' && Number.isFinite(item.avgBookings)
        ? Math.max(0, Math.round(item.avgBookings * 10) / 10)
        : 0;
    const samples =
      typeof item?.samples === 'number' && Number.isFinite(item.samples)
        ? Math.max(0, Math.round(item.samples))
        : 0;

    return {
      dayOfWeek: dow,
      dayName,
      avgRevenue,
      avgBookings,
      samples,
    };
  });

  // Normalisasi urutan Senin (1) s/d Minggu (0)
  weekday.sort((a, b) => (orderMap[a.dayOfWeek] ?? 99) - (orderMap[b.dayOfWeek] ?? 99));

  const mapDayOfMonthList = (arr: unknown): DayOfMonthProfileItem[] => {
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((item: any) => {
        const d = Number(item?.day);
        return Number.isInteger(d) && d >= 1 && d <= 31;
      })
      .map((item: any) => ({
        day: Math.round(item.day),
        avgRevenue:
          typeof item?.avgRevenue === 'number' && Number.isFinite(item.avgRevenue)
            ? Math.max(0, Math.round(item.avgRevenue))
            : 0,
        avgBookings:
          typeof item?.avgBookings === 'number' && Number.isFinite(item.avgBookings)
            ? Math.max(0, Math.round(item.avgBookings * 10) / 10)
            : 0,
        samples:
          typeof item?.samples === 'number' && Number.isFinite(item.samples)
            ? Math.max(0, Math.round(item.samples))
            : 0,
      }))
      .sort((a, b) => a.day - b.day);
  };

  const dayOfMonth = mapDayOfMonthList(r.dayOfMonth);
  const dayOfMonth3m = Array.isArray(r.dayOfMonth3m) ? mapDayOfMonthList(r.dayOfMonth3m) : undefined;
  const dayOfMonth6m = Array.isArray(r.dayOfMonth6m) ? mapDayOfMonthList(r.dayOfMonth6m) : undefined;

  const pickNum = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : undefined;

  const overallAvgBookings = pickNum(r.overallAvgBookings);
  const overallAvgBookings3m = pickNum(r.overallAvgBookings3m);
  const overallAvgBookings6m = pickNum(r.overallAvgBookings6m);

  return {
    monthsUsed,
    weekday,
    dayOfMonth,
    dayOfMonth3m,
    dayOfMonth6m,
    overallAvgBookings,
    overallAvgBookings3m,
    overallAvgBookings6m,
  };
}

export interface Sma3Point {
  day: number;
  val: number;
  sma3: number;
  benchmark: number;
}

/**
 * Menghitung Moving Average 3 Hari (SMA-3) dengan circular/trailing wrap-around
 * dan garis horizontal target benchmark harian.
 */
export function computeSma3(
  items: DayOfMonthProfileItem[],
  metricType: DailyMetricType = 'bookings',
  customBenchmark?: number
): Sma3Point[] {
  if (!Array.isArray(items) || items.length === 0) return [];

  const sorted = [...items].sort((a, b) => a.day - b.day);
  const n = sorted.length;
  if (n === 0) return [];

  const getVal = (it: DayOfMonthProfileItem) =>
    metricType === 'revenue' ? it.avgRevenue : it.avgBookings;

  const values = sorted.map(getVal);

  const benchmark =
    typeof customBenchmark === 'number' && Number.isFinite(customBenchmark) && customBenchmark > 0
      ? customBenchmark
      : Math.round((values.reduce((acc, v) => acc + v, 0) / n) * 10) / 10;

  return sorted.map((it, idx) => {
    const vCurrent = values[idx];
    const vPrev1 = values[(idx - 1 + n) % n];
    const vPrev2 = values[(idx - 2 + n) % n];
    const avg3 = (vPrev2 + vPrev1 + vCurrent) / 3;
    const sma3 = Math.round(avg3 * 100) / 100;

    return {
      day: it.day,
      val: vCurrent,
      sma3,
      benchmark,
    };
  });
}

/**
 * Menemukan titik ekstrem (peak & low) pada daftar profil.
 * Mengabaikan bucket dengan samples === 0.
 */
export function pickProfileExtremes<T extends ProfileBucket>(
  items: T[],
  metricType: DailyMetricType
): { peak: T | null; low: T | null; max: number } {
  if (!Array.isArray(items) || items.length === 0) {
    return { peak: null, low: null, max: 0 };
  }

  const valid = items.filter((it) => it.samples > 0);
  if (valid.length === 0) {
    return { peak: null, low: null, max: 0 };
  }

  const getVal = (it: T) => (metricType === 'revenue' ? it.avgRevenue : it.avgBookings);

  let maxVal = -Infinity;
  for (const it of valid) {
    const v = getVal(it);
    if (v > maxVal) maxVal = v;
  }

  if (maxVal <= 0) {
    return { peak: null, low: null, max: 0 };
  }

  const peak = valid.find((it) => getVal(it) === maxVal) ?? null;

  let low: T | null = null;
  if (valid.length >= 2) {
    let minVal = Infinity;
    for (const it of valid) {
      const v = getVal(it);
      if (v < minVal) minVal = v;
    }
    low = valid.find((it) => getVal(it) === minVal) ?? null;
  }

  return { peak, low, max: maxVal };
}

/**
 * Mengelompokkan profil tanggal (1..31) ke dalam 5 minggu kalender:
 * 1-7, 8-14, 15-21, 22-28, 29-31 dengan rata-rata tertimbang samples.
 */
export function bucketDayOfMonthByWeek(
  items: DayOfMonthProfileItem[]
): WeekSummaryBucket[] {
  if (!Array.isArray(items) || items.length === 0) return [];

  const definitions = [
    { key: 'w1', label: 'Minggu ke-1 (Tgl 1–7)', min: 1, max: 7 },
    { key: 'w2', label: 'Minggu ke-2 (Tgl 8–14)', min: 8, max: 14 },
    { key: 'w3', label: 'Minggu ke-3 (Tgl 15–21)', min: 15, max: 21 },
    { key: 'w4', label: 'Minggu ke-4 (Tgl 22–28)', min: 22, max: 28 },
    { key: 'w5', label: 'Minggu ke-5 (Tgl 29–31)', min: 29, max: 31 },
  ];

  const results: WeekSummaryBucket[] = [];

  for (const def of definitions) {
    const matched = items.filter(
      (it) => it.day >= def.min && it.day <= def.max && it.samples > 0
    );

    if (matched.length === 0) continue;

    let totalSamples = 0;
    let weightedRevSum = 0;
    let weightedBookingsSum = 0;

    for (const it of matched) {
      totalSamples += it.samples;
      weightedRevSum += it.avgRevenue * it.samples;
      weightedBookingsSum += it.avgBookings * it.samples;
    }

    if (totalSamples === 0) continue;

    results.push({
      key: def.key,
      label: def.label,
      avgRevenue: Math.round(weightedRevSum / totalSamples),
      avgBookings: Math.round((weightedBookingsSum / totalSamples) * 10) / 10,
      samples: totalSamples,
    });
  }

  return results;
}

/**
 * Format nilai profil sesuai jenis metrik.
 */
export function formatProfileValue(
  value: number,
  metricType: DailyMetricType
): string {
  if (metricType === 'revenue') {
    return formatRupiah(value);
  }
  return `${Math.round(value * 10) / 10} Treatment`;
}
