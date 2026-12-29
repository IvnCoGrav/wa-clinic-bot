import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FinancialAnalyticsService, buildMonthlyAnalyticsCacheKey } from '../../src/services/financial-analytics.service';
import { prisma } from '../../src/db/client';
import { responseCacheService } from '../../src/services/response-cache.service';
import { clearAnalyticsBaselineSettingsCache } from '../../src/config/analytics-baseline';

/**
 * Kontrak P0: "Total Omset" tidak boleh lagi mencampur realisasi dengan
 * jadwal masa depan tanpa label, AOV tidak boleh memakai penyebut yang memuat
 * reservasi batal, dan Metode Pembayaran tidak boleh mencampur instrumen
 * dengan status kolektibilitas.
 */
describe('Financial Analytics — kontrak KPI realisasi vs pipeline', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    clearAnalyticsBaselineSettingsCache();
    (responseCacheService as any).cache?.clear?.();
    // 8 Des 2026 12:00 WIB
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-08T05:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function mockDecemberRows() {
    return vi.spyOn(prisma.reservation, 'findMany').mockImplementation(async (args?: any) => {
      if (args?.where?.status?.notIn) return [] as any[]; // baseline historis
      if (args?.where?.tenant_id !== 'tenant-kpi') return [] as any[];

      return [
        {
          id: 'res-paid-past',
          booking_date: new Date('2026-12-05T03:00:00Z'), // Tgl 5 WIB, sudah lewat
          status: 'completed',
          purchase_occurred_at: new Date('2026-12-05T04:00:00Z'),
          payment_verified_at: new Date('2026-12-05T04:05:00Z'),
          payment_method: 'TRANSFER',
          purchase_value: 200000,
          discount_amount: 20000,
          delivery_fee: 10000,
          treatment_detail: 'Baby Spa',
          treatment_category: 'BABY',
          is_repeat_order: true,
          customer: { name: 'A', phone: '08123456789', ongkir: 10000, kelurahan: 'X' },
          assigned_staff: { id: 'stf-1', name: 'Bidan A', role: 'Terapis' },
          items: [{ custom_name: 'Baby Spa', price: 200000 }],
        },
        {
          id: 'res-future',
          booking_date: new Date('2026-12-20T03:00:00Z'), // Tgl 20, belum terjadi
          status: 'pending',
          purchase_occurred_at: null,
          payment_method: null,
          purchase_value: 300000,
          discount_amount: 0,
          delivery_fee: 0,
          treatment_detail: 'Kids Spa',
          treatment_category: 'KIDS',
          is_repeat_order: false,
          customer: { name: 'B', phone: '08123456780', ongkir: 0, kelurahan: 'X' },
          assigned_staff: { id: 'stf-2', name: 'Bidan B', role: 'Terapis' },
          items: [{ custom_name: 'Kids Spa', price: 300000 }],
        },
        {
          id: 'res-overdue',
          booking_date: new Date('2026-12-05T06:00:00Z'), // lampau, belum selesai
          status: 'pending',
          purchase_occurred_at: null,
          // Instrumen diisi walau belum lunas — tidak boleh dihitung "Transfer".
          payment_method: 'TRANSFER',
          purchase_value: 100000,
          discount_amount: 0,
          delivery_fee: 0,
          treatment_detail: 'Baby Massage',
          treatment_category: 'BABY',
          is_repeat_order: false,
          customer: { name: 'C', phone: '08123456781', ongkir: 0, kelurahan: 'X' },
          assigned_staff: null,
          items: [{ custom_name: 'Baby Massage', price: 100000 }],
        },
        {
          id: 'res-cancelled',
          booking_date: new Date('2026-12-06T03:00:00Z'),
          status: 'cancelled',
          purchase_occurred_at: null,
          payment_method: null,
          purchase_value: 999999,
          discount_amount: 0,
          delivery_fee: 0,
          treatment_detail: 'Cancelled',
          treatment_category: 'OTHER',
          is_repeat_order: false,
          customer: { name: 'D', phone: '08123456782', ongkir: 0, kelurahan: 'X' },
          assigned_staff: null,
          items: [{ custom_name: 'Cancelled', price: 999999 }],
        },
      ] as any[];
    });
  }

  it('memisahkan realisasi, terjadwal, dan total bulan (non-cancelled)', async () => {
    mockDecemberRows();
    const res = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-kpi', 2026, 12);

    expect(res.monthPosition).toBe('current');
    expect(res.asOfDay).toBe(8);
    expect(res.daysInMonth).toBe(31);
    expect(res.isForecastAvailable).toBe(true);

    const kpi = res.kpi;
    expect(kpi.realizedRevenue).toBe(190000 + 100000);
    expect(kpi.scheduledRevenue).toBe(300000);
    expect(kpi.totalRevenue).toBe(190000 + 300000 + 100000);
    expect(kpi.realizedRevenue + kpi.scheduledRevenue).toBe(kpi.totalRevenue);

    expect(kpi.totalBookings).toBe(4); // termasuk batal (definisi legacy)
    expect(kpi.nonCancelledBookings).toBe(3);
    expect(kpi.realizedBookings).toBe(2);
    expect(kpi.scheduledBookings).toBe(1);
    expect(kpi.cancelledBookings).toBe(1);

    // Partisi status harus lengkap: selesai + terjadwal + lewat + batal = total baris.
    expect(
      kpi.completedBookings + kpi.upcomingBookings + kpi.overdueBookings + kpi.cancelledBookings
    ).toBe(kpi.totalBookings);
    expect(kpi.completedBookings).toBe(1);
    expect(kpi.upcomingBookings).toBe(1);
    expect(kpi.overdueBookings).toBe(1);
  });

  it('AOV memakai nilai layanan bersih dan penyebut tanpa batal/jadwal', async () => {
    mockDecemberRows();
    const res = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-kpi', 2026, 12);

    // (200.000 − 20.000) + 100.000 = 280.000 dibagi 2 reservasi terjadi.
    expect(res.kpi.realizedServiceRevenue).toBe(280000);
    expect(res.kpi.aov).toBe(140000);
    expect(res.kpi.discountTotal).toBe(20000);
    expect(res.kpi.serviceRevenue).toBe(280000 + 300000);
  });

  it('repeat rate memakai basis reservasi non-batal', async () => {
    mockDecemberRows();
    const res = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-kpi', 2026, 12);

    expect(res.kpi.repeatCustomersCount).toBe(1);
    expect(res.kpi.newCustomersCount).toBe(2);
    expect(res.kpi.repeatRatePercentage).toBe(33.3);
  });

  it('purchase_occurred_at ada tapi payment_verified_at kosong tidak dihitung lunas', async () => {
    vi.spyOn(prisma.reservation, 'findMany').mockImplementation(async (args?: any) => {
      if (args?.where?.status?.notIn) return [] as any[];
      return [{
        id: 'res-anomaly',
        booking_date: new Date('2026-12-05T03:00:00Z'),
        status: 'completed',
        purchase_occurred_at: new Date('2026-12-05T04:00:00Z'),
        payment_verified_at: null,
        payment_method: 'TRANSFER',
        purchase_value: 100000,
        discount_amount: 0,
        delivery_fee: 0,
        treatment_detail: 'Baby Spa',
        treatment_category: 'BABY',
        is_repeat_order: false,
        customer: { name: 'A', phone: '08123456789', ongkir: 0, kelurahan: 'X' },
        assigned_staff: { id: 'stf-1', name: 'Bidan A', role: 'Terapis' },
        items: [{ custom_name: 'Baby Spa', price: 100000 }],
      }] as any[];
    });
    const res = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-kpi', 2026, 12);
    expect(res.kpi.lunasRevenue).toBe(0);
    expect(res.kpi.pendingRevenue).toBe(100000);
    expect(res.kpi.realizedLunasRevenue).toBe(0);
    expect(res.kpi.realizedPendingRevenue).toBe(100000);
    const transfer = res.paymentBreakdown.find((p) => p.method === 'TRANSFER');
    expect(transfer).toBeUndefined();
  });

  it('metode pembayaran memisahkan INSTRUMENT dan STATUS kolektibilitas', async () => {
    mockDecemberRows();
    const res = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-kpi', 2026, 12);

    const transfer = res.paymentBreakdown.find((p) => p.method === 'TRANSFER');
    expect(transfer?.kind).toBe('INSTRUMENT');
    // Hanya reservasi LUNAS yang boleh masuk instrumen Transfer (190.000).
    expect(transfer?.revenue).toBe(190000);
    expect(transfer?.count).toBe(1);

    // Reservasi pending (masa depan + lampau) masuk status, bukan instrumen.
    const tagih = res.paymentBreakdown.find((p) => p.method === 'TAGIH_DI_TEMPAT');
    expect(tagih?.kind).toBe('STATUS');
    expect(tagih?.revenue).toBe(100000 + 300000);
    expect(tagih?.count).toBe(2);

    // Yang belum lunas tidak boleh muncul sebagai instrumen.
    for (const item of res.paymentBreakdown.filter((p) => p.kind === 'INSTRUMENT')) {
      expect(['TRANSFER', 'QRIS', 'CASH', 'LUNAS_TANPA_METODE']).toContain(item.method);
    }
  });

  it('top services diurut kontribusi omset dan membawa satuan basis', async () => {
    mockDecemberRows();
    const res = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-kpi', 2026, 12);

    expect(res.topServices[0].serviceName).toBe('Kids Spa');
    expect(res.topServices[0].estimatedRevenue).toBe(300000);
    expect(res.topServices[0].basis).toBe('ITEM');
    expect(res.topServices.every((s) => s.basis === 'ITEM' || s.basis === 'BOOKING')).toBe(true);
  });

  it('rincian transaksi membawa diskon & nilai layanan bersih', async () => {
    mockDecemberRows();
    const res = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-kpi', 2026, 12);

    const paid = res.transactions.find((t) => t.id === 'res-paid-past');
    expect(paid?.treatmentFee).toBe(200000);
    expect(paid?.discountAmount).toBe(20000);
    expect(paid?.netFee).toBe(180000);
    expect(paid?.totalFee).toBe(190000);
  });

  it('bulan lampau: realisasi = total, proyeksi tidak tersedia', async () => {
    vi.spyOn(prisma.reservation, 'findMany').mockResolvedValue([]);
    const res = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-past', 2026, 11);

    expect(res.monthPosition).toBe('past');
    expect(res.isForecastAvailable).toBe(false);
    expect(res.kpi.realizedRevenue).toBe(res.kpi.totalRevenue);
    expect(res.forecastSummary.method).toBe('HISTORICAL');
  });

  it('bulan depan: realisasi nol, seluruh omset adalah pipeline', async () => {
    vi.spyOn(prisma.reservation, 'findMany').mockResolvedValue([]);
    const res = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-future', 2027, 1);

    expect(res.monthPosition).toBe('future');
    expect(res.isForecastAvailable).toBe(false);
    expect(res.kpi.realizedRevenue).toBe(0);
    expect(res.kpi.scheduledRevenue).toBe(res.kpi.totalRevenue);
    expect(res.forecastSummary.method).toBe('NOT_APPLICABLE');
  });

  it('#394: booking hari ini yang jamnya belum tiba tidak dihitung realized/overdue', async () => {
    // now = 2026-12-08T05:00:00Z (12:00 WIB) dari beforeEach
    vi.spyOn(prisma.reservation, 'findMany').mockImplementation(async (args?: any) => {
      if (args?.where?.status?.notIn) return [] as any[];
      if (args?.where?.tenant_id !== 'tenant-today-slot') return [] as any[];
      return [
        {
          id: 'res-today-future-hour',
          booking_date: new Date('2026-12-08T07:00:00Z'), // 14:00 WIB, sekarang 12:00 WIB (belum tiba)
          status: 'pending',
          purchase_occurred_at: null,
          payment_method: null,
          purchase_value: 150000,
          discount_amount: 0,
          delivery_fee: 0,
          treatment_detail: 'Baby Spa',
          treatment_category: 'BABY',
          is_repeat_order: false,
          customer: { name: 'E', phone: '08123456783', ongkir: 0, kelurahan: 'X' },
          assigned_staff: null,
          items: [{ custom_name: 'Baby Spa', price: 150000 }],
        },
        {
          id: 'res-today-past-hour',
          booking_date: new Date('2026-12-07T23:00:00Z'), // 06:00 WIB hari ini, sudah lewat
          status: 'pending',
          purchase_occurred_at: null,
          payment_method: null,
          purchase_value: 100000,
          discount_amount: 0,
          delivery_fee: 0,
          treatment_detail: 'Baby Massage',
          treatment_category: 'BABY',
          is_repeat_order: false,
          customer: { name: 'F', phone: '08123456784', ongkir: 0, kelurahan: 'X' },
          assigned_staff: null,
          items: [{ custom_name: 'Baby Massage', price: 100000 }],
        },
      ] as any[];
    });

    const res = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-today-slot', 2026, 12);
    const kpi = res.kpi;

    // Jam depan hari ini: pipeline (upcoming), bukan realized/overdue.
    expect(kpi.realizedRevenue).toBe(100000);
    expect(kpi.scheduledRevenue).toBe(150000);
    expect(kpi.realizedBookings).toBe(1);
    expect(kpi.scheduledBookings).toBe(1);
    expect(kpi.upcomingBookings).toBe(1);
    expect(kpi.overdueBookings).toBe(1);
    expect(kpi.completedBookings).toBe(0);
    expect(kpi.cancelledBookings).toBe(0);
    expect(
      kpi.completedBookings + kpi.upcomingBookings + kpi.overdueBookings + kpi.cancelledBookings,
    ).toBe(kpi.totalBookings);
  });

  it('cache bulanan terpisah antar mode baseline', () => {
    const base = {
      months: 6,
      mode: 'weekday' as const,
      smoothingWindowDays: 0,
      minMonths: 3,
    };
    const keyDefault = buildMonthlyAnalyticsCacheKey('t', 2026, 12, base, true);
    const keyCalendar = buildMonthlyAnalyticsCacheKey(
      't',
      2026,
      12,
      { ...base, mode: 'calendar' as const },
      true
    );
    const keySmoothing = buildMonthlyAnalyticsCacheKey(
      't',
      2026,
      12,
      { ...base, smoothingWindowDays: 7 },
      true
    );

    expect(keyDefault).not.toBe(keyCalendar);
    expect(keyDefault).not.toBe(keySmoothing);
    expect(keyDefault).toContain('weekday');
    expect(keyCalendar).toContain('calendar');
  });
});
