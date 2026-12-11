/**
 * cumulativeSeries.ts — kontrak seri breakdown grafik akumulasi MTD.
 *
 * Kenapa modul ini ada (regresi 2026-12-11):
 * Seri "Pasien/Reservasi Baru" dan "Reservasi Repeat" pernah dirender dengan
 * `stackId` yang sama. Karena repeat = total - baru, area repeat ditumpuk di
 * atas area baru sehingga GARIS repeat selalu menempel di garis total dan
 * nilainya tidak pernah terbaca. Nilai satu seri juga berubah-ubah tergantung
 * toggle seri lain (non-deterministik).
 *
 * Kontrak: setiap seri breakdown WAJIB independen (`stackId: null`). Dikunci
 * oleh `tests/unit/cumulative-series.test.ts` agar tidak bisa kembali tanpa
 * membuat test gagal.
 */

export type CumulativeMetricType = 'revenue' | 'bookings';

export interface CumulativeBreakdownSeries {
  key: 'new' | 'repeat';
  dataKey:
    | 'cumulativeNewRevenue'
    | 'cumulativeRepeatRevenue'
    | 'cumulativeNewBookings'
    | 'cumulativeRepeatBookings';
  /** Selalu null: seri breakdown tidak boleh ditumpuk. */
  stackId: null;
}

export function buildCumulativeBreakdownSeries(
  metricType: CumulativeMetricType
): CumulativeBreakdownSeries[] {
  return metricType === 'revenue'
    ? [
        { key: 'new', dataKey: 'cumulativeNewRevenue', stackId: null },
        { key: 'repeat', dataKey: 'cumulativeRepeatRevenue', stackId: null },
      ]
    : [
        { key: 'new', dataKey: 'cumulativeNewBookings', stackId: null },
        { key: 'repeat', dataKey: 'cumulativeRepeatBookings', stackId: null },
      ];
}
