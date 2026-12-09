import { type DailyMetricType } from './analyticsProfiles';
import { formatRupiahRingkas } from '../utils/money';

export interface DailyComparisonKeys {
  lastMonth: string;
  baseline: string;
  unitLabel: string;
  axisTick: (value: number) => string;
}

/**
 * Menyelesaikan key seri dan formatter sumbu bersama antara Overview dan FinancialAnalytics.
 * Menghilangkan ternary duplikat pada chart.
 */
export function resolveDailyComparisonKeys(
  metricType: DailyMetricType
): DailyComparisonKeys {
  if (metricType === 'bookings') {
    return {
      lastMonth: 'lastMonthBookings',
      baseline: 'avg6mBookings',
      unitLabel: 'Treatment',
      axisTick: (val: number) => `${Math.round(val)}`,
    };
  }

  return {
    lastMonth: 'lastMonthRevenue',
    baseline: 'avg6mRevenue',
    unitLabel: 'Rp',
    axisTick: (val: number) => formatRupiahRingkas(val),
  };
}
