import { describe, it, expect, vi, beforeEach } from 'vitest';
import { FinancialAnalyticsService } from '../../src/services/financial-analytics.service';
import { prisma } from '../../src/db/client';
import { responseCacheService } from '../../src/services/response-cache.service';
import { clearAnalyticsBaselineSettingsCache } from '../../src/config/analytics-baseline';
import { clearFinancialTargetsCache } from '../../src/config/financial-targets';

function clearCacheByPrefix(prefix: string) {
  const cache = (responseCacheService as any).cache;
  if (!cache?.keys) return;
  for (const key of Array.from(cache.keys())) {
    if (typeof key === 'string' && key.startsWith(prefix)) cache.delete(key);
  }
}

describe('Analytics Daily Baseline Service Wiring (Fase 3)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    clearAnalyticsBaselineSettingsCache();
    // Bersihkan cache in-memory
    (responseCacheService as any).cache?.clear?.();
  });

  it('1 & 2. findMany dipanggil tepat 2x per request (bulan berjalan + baseline) dengan tenant isolation dan batas WIB', async () => {
    const findManySpy = vi.spyOn(prisma.reservation, 'findMany').mockResolvedValue([]);

    const res = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-a', 2026, 11);

    expect(findManySpy).toHaveBeenCalledTimes(2);

    // Call Baseline historical query (memiliki filter status notIn)
    const baselineCall = findManySpy.mock.calls.find((c) => c[0]?.where?.status?.notIn);
    const baselineCallWhere = baselineCall?.[0]?.where;
    expect(baselineCallWhere?.tenant_id).toBe('tenant-a');
    expect(baselineCallWhere?.status).toEqual({ notIn: ['cancelled', 'CANCELLED'] });

    // Target Nov 2026 -> 6 bulan sebelumnya: Mei 2026 (1 Mei 00:00 WIB = 30 Apr 17:00 UTC) s/d Okt 2026 (31 Okt 23:59:59.999 WIB)
    const gteDate = new Date(baselineCallWhere?.booking_date?.gte);
    expect(gteDate.toISOString()).toBe('2026-04-30T17:00:00.000Z');

    // Call Current month query
    const currentMonthCall = findManySpy.mock.calls.find((c) => !c[0]?.where?.status);
    const currentMonthWhere = currentMonthCall?.[0]?.where;
    expect(currentMonthWhere?.tenant_id).toBe('tenant-a');

    expect(res.baseline).toBeDefined();
    expect(res.baseline.monthsRequested).toBe(6);
    expect(res.baseline.windowStart).toEqual({ year: 2026, month: 5 });
    expect(res.baseline.windowEnd).toEqual({ year: 2026, month: 10 });
  });

  it('3. Error DB pada baseline -> baseline.available === false, reason === QUERY_FAILED, dan hasil gagal tidak di-cache', async () => {
    const findManySpy = vi.spyOn(prisma.reservation, 'findMany').mockImplementation(async (args?: any) => {
      // Baseline historical query ditandai oleh filter status notIn
      if (args?.where?.status?.notIn) {
        throw new Error('Database connection timeout on baseline');
      }
      return [];
    });

    const res1 = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-b', 2026, 11);
    expect(res1.baseline.available).toBe(false);
    expect(res1.baseline.reason).toBe('QUERY_FAILED');
    expect(res1.dailyTrend[0].avg6mRevenue).toBeNull();

    // Hapus cache bulanan agar memicu pemanggilan getMonthlyAnalytics lagi
    clearCacheByPrefix('analytics:monthly:tenant-b:');

    // Panggil kedua kalinya: karena hasil gagal tidak di-cache di baseline, findMany baseline harus tetap dipanggil ulang
    const res2 = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-b', 2026, 11);
    expect(res2.baseline.available).toBe(false);
    // Total call: 2 call di request pertama + 2 call di request kedua = 4 call
    expect(findManySpy).toHaveBeenCalledTimes(4);
  });

  it('4. Sukses -> panggil 2x dengan instance baru -> query baseline hanya 1x (cache hit 600s)', async () => {
    const findManySpy = vi.spyOn(prisma.reservation, 'findMany').mockResolvedValue([]);

    // Request 1
    await FinancialAnalyticsService.getMonthlyAnalytics('tenant-c', 2026, 10);
    expect(findManySpy).toHaveBeenCalledTimes(2); // 1 baseline + 1 current month

    // Hapus cache bulanan agar memicu getMonthlyAnalytics lagi, namun cache baseline tetap hidup
    clearCacheByPrefix('analytics:monthly:tenant-c:');

    // Request 2
    await FinancialAnalyticsService.getMonthlyAnalytics('tenant-c', 2026, 10);
    // Baseline di-cache (TTL 600s), sehingga hanya current month yang di-query lagi
    expect(findManySpy).toHaveBeenCalledTimes(3); // 2 dari req 1 + 1 dari req 2
  });

  it('5. responseCacheService key berbeda antar tenant', async () => {
    const findManySpy = vi.spyOn(prisma.reservation, 'findMany').mockResolvedValue([]);

    await FinancialAnalyticsService.getMonthlyAnalytics('tenant-x', 2026, 11);
    await FinancialAnalyticsService.getMonthlyAnalytics('tenant-y', 2026, 11);

    // Masing-masing tenant memicu 2 query (total 4 query) karena cache key terisolasi per tenant
    expect(findManySpy).toHaveBeenCalledTimes(4);
  });

  it('6. R-02: Ketika available === false, semua titik avg6mRevenue & avg6mBookings wajib bernilai null', async () => {
    // Simulasi data historis hanya 1 bulan (kurang dari minMonths=3)
    vi.spyOn(prisma.reservation, 'findMany').mockImplementation(async (args?: any) => {
      if (args?.where?.status?.notIn) {
        // Baseline query: kembalikan 1 reservasi di bulan Oktober 2026
        return [
          {
            booking_date: new Date('2026-10-10T05:00:00Z'),
            status: 'completed',
            purchase_value: 300000,
            discount_amount: 0,
            delivery_fee: 0,
            treatment_detail: 'Baby Spa',
            customer: { ongkir: 0 },
            items: [{ price: 300000 }],
          },
        ] as any[];
      }
      return [];
    });

    const res = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-r02', 2026, 11);
    expect(res.baseline.available).toBe(false);
    expect(res.baseline.reason).toBe('INSUFFICIENT_HISTORY');

    // Seluruh hari dalam bulan target tidak boleh menampilkan kurva baseline semu
    expect(res.dailyTrend.length).toBeGreaterThan(0);
    for (const point of res.dailyTrend) {
      expect(point.avg6mRevenue).toBeNull();
      expect(point.avg6mBookings).toBeNull();
      expect(point.baselineSamples).toBe(0);
    }
  });

  describe('Fase 0 - Fondasi Tests', () => {
    it('0.1: isPastOrToday akurat di jam-jam perbatasan WIB', async () => {
      vi.spyOn(prisma.reservation, 'findMany').mockResolvedValue([]);

      // 2026-11-26T00:01+07:00 -> 2026-11-25T17:01:00Z
      vi.setSystemTime(new Date('2026-11-25T17:01:00.000Z'));
      const res1 = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-f01', 2026, 11);
      expect(res1.dailyTrend[25].isPastOrToday).toBe(true); // hari ke-26
      expect(res1.dailyTrend[26].isPastOrToday).toBe(false); // hari ke-27

      // 2026-11-26T12:00+07:00 -> 2026-11-26T05:00:00Z
      clearCacheByPrefix('analytics:monthly:tenant-f01:');
      vi.setSystemTime(new Date('2026-11-26T05:00:00.000Z'));
      const res2 = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-f01', 2026, 11);
      expect(res2.dailyTrend[25].isPastOrToday).toBe(true);

      // 2026-11-26T23:59+07:00 -> 2026-11-26T16:59:00Z
      clearCacheByPrefix('analytics:monthly:tenant-f01:');
      vi.setSystemTime(new Date('2026-11-26T16:59:00.000Z'));
      const res3 = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-f01', 2026, 11);
      expect(res3.dailyTrend[25].isPastOrToday).toBe(true);
      expect(res3.dailyTrend[26].isPastOrToday).toBe(false);

      // 2026-11-27T00:01+07:00 -> 2026-11-26T17:01:00Z
      clearCacheByPrefix('analytics:monthly:tenant-f01:');
      vi.setSystemTime(new Date('2026-11-26T17:01:00.000Z'));
      const res4 = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-f01', 2026, 11);
      expect(res4.dailyTrend[25].isPastOrToday).toBe(true);
      expect(res4.dailyTrend[26].isPastOrToday).toBe(true);

      vi.useRealTimers();
    });

    it('0.2: DailyRevenuePoint memiliki repeatRevenue, newRevenue, scheduledRevenue dan konsisten', async () => {
      vi.spyOn(prisma.reservation, 'findMany').mockImplementation(async (args?: any) => {
        if (!args?.where?.status) {
          // Current month rows
          return [
            {
              id: 'res-repeat',
              booking_date: new Date('2026-11-10T03:00:00Z'), // Tgl 10 WIB
              status: 'completed',
              purchase_value: 200000,
              discount_amount: 0,
              delivery_fee: 20000,
              treatment_detail: 'Kids Spa',
              is_repeat_order: true,
              customer: { ongkir: 20000 },
              items: [{ price: 200000 }],
            },
            {
              id: 'res-new',
              booking_date: new Date('2026-11-10T05:00:00Z'), // Tgl 10 WIB
              status: 'completed',
              purchase_value: 150000,
              discount_amount: 0,
              delivery_fee: 10000,
              treatment_detail: 'Baby Massage',
              is_repeat_order: false,
              customer: { ongkir: 10000 },
              items: [{ price: 150000 }],
            },
          ] as any[];
        }
        return [];
      });

      const res = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-f02', 2026, 11);
      const day10 = res.dailyTrend[9]; // Tgl 10

      expect(day10.repeatRevenue).toBe(220000);
      expect(day10.repeatBookings).toBe(1);
      expect(day10.newRevenue).toBe(160000);
      expect(day10.newBookings).toBe(1);
      expect(day10.repeatRevenue + day10.newRevenue).toBe(day10.revenue);
      expect(day10.repeatBookings + day10.newBookings).toBe(day10.bookingsCount);
    });

    it('0.3: CSV export tidak throw saat includeBaseline:false', async () => {
      vi.spyOn(prisma.reservation, 'findMany').mockResolvedValue([]);
      const csv = await FinancialAnalyticsService.generateMonthlyTransactionsCsv('tenant-f03', 2026, 11);
      expect(csv).toContain('No. Transaksi');
    });

    it('0.4: Cache isolation antara baselineMonths=3, 6, dan 12', async () => {
      const findManySpy = vi.spyOn(prisma.reservation, 'findMany').mockResolvedValue([]);

      const res3 = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-f04', 2026, 11, { baselineMonths: 3 });
      expect(res3.baseline.monthsRequested).toBe(3);

      const res6 = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-f04', 2026, 11, { baselineMonths: 6 });
      expect(res6.baseline.monthsRequested).toBe(6);

      const res12 = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-f04', 2026, 11, { baselineMonths: 12 });
      expect(res12.baseline.monthsRequested).toBe(12);

      // Pastikan ketiganya tidak saling menimpa
      expect(res3.baseline.monthsRequested).toBe(3);
      expect(res6.baseline.monthsRequested).toBe(6);
      expect(res12.baseline.monthsRequested).toBe(12);
    });

    it('Fase 2: activeBookings, AOV, repeatRate, cancellationRate, dan revenueBasis kanonis', async () => {
      vi.spyOn(prisma.reservation, 'findMany').mockImplementation(async (args?: any) => {
        if (!args?.where?.status) {
          // Current month: 4 total (2 completed, 1 confirmed, 1 cancelled)
          // 1 repeat, 2 new active
          return [
            {
              id: 'res-1',
              status: 'completed',
              booking_date: new Date('2026-11-05T03:00:00.000Z'),
              purchase_value: 200000,
              discount_amount: 20000,
              delivery_fee: 10000,
              is_repeat_order: true,
              items: [],
            },
            {
              id: 'res-2',
              status: 'completed',
              booking_date: new Date('2026-11-06T03:00:00.000Z'),
              purchase_value: 150000,
              discount_amount: 0,
              delivery_fee: 10000,
              is_repeat_order: false,
              items: [],
            },
            {
              id: 'res-3',
              status: 'confirmed',
              booking_date: new Date('2026-11-07T03:00:00.000Z'),
              purchase_value: 100000,
              discount_amount: 10000,
              delivery_fee: 10000,
              is_repeat_order: false,
              items: [],
            },
            {
              id: 'res-4',
              status: 'cancelled',
              booking_date: new Date('2026-11-08T03:00:00.000Z'),
              purchase_value: 500000,
              discount_amount: 0,
              delivery_fee: 20000,
              is_repeat_order: false,
              items: [],
            },
          ] as any[];
        }
        return [];
      });

      const res = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-kpi', 2026, 11);

      // Total bookings = 4 (termasuk yang batal)
      expect(res.kpi.totalBookings).toBe(4);
      // Active bookings = 3 (non-cancelled)
      expect(res.kpi.activeBookings).toBe(3);
      expect(res.kpi.cancelledBookings).toBe(1);
      // cancellationRate = (1 / 4) * 100 = 25%
      expect(res.kpi.cancellationRate).toBe(25);

      // Res-1: net 180k + ongkir 10k = 190k
      // Res-2: net 150k + ongkir 10k = 160k
      // Res-3: net 90k + ongkir 10k = 100k
      // Total active booking value = 450k
      expect(res.kpi.totalRevenue).toBe(450000);
      expect(res.kpi.grossRevenue).toBe(450000);
      expect(res.kpi.totalDiscount).toBe(30000);

      // AOV kanonis (2026-12-08): nilai layanan bersih realisasi ÷ reservasi
      // realisasi non-batal, tanpa ongkir. (200-20) + 150 + (100-10) = 420k /
      // 3 reservasi = 140k. BUKAN totalRevenue/activeBookings 450k/3 = 150k.
      expect(res.kpi.realizedServiceRevenue).toBe(420000);
      expect(res.kpi.realizedBookings).toBe(3);
      expect(res.kpi.aov).toBe(140000);
      expect(res.kpi.nonCancelledBookings).toBe(3);

      // Repeat count = 1, active bookings = 3
      expect(res.kpi.repeatCustomersCount).toBe(1);
      expect(res.kpi.newCustomersCount).toBe(2); // 3 - 1
      expect(res.kpi.repeatRatePercentage).toBe(33.3); // (1 / 3) * 100 = 33.3%

      // revenueBasis metadata
      expect(res.revenueBasis).toBeDefined();
      expect(res.revenueBasis.basis).toBe('booking_date');
      expect(res.revenueBasis.statusFilter).toBe('all_non_cancelled');
      expect(res.revenueBasis.label).toContain('Basis tanggal treatment');
    });

    it('Fase 6: historical cancellation rate + target memakai realisasi s/d hari ini', async () => {
      vi.setSystemTime(new Date('2026-11-15T05:00:00.000Z')); // 12:00 WIB
      clearCacheByPrefix('analytics:monthly:tenant-target:');
      clearFinancialTargetsCache('tenant-target');

      vi.spyOn((prisma as any).tenant, 'findUnique').mockResolvedValue({
        settings: {
          financialTargets: { monthlyRevenueTarget: 3000000, monthlyBookingTarget: 10 },
        },
      });

      vi.spyOn(prisma.reservation, 'findMany').mockImplementation(async (args?: any) => {
        if (args?.where?.status?.notIn) return [];
        return [
          {
            id: 'past',
            booking_date: new Date('2026-11-10T03:00:00.000Z'),
            status: 'completed',
            purchase_value: 100000,
            discount_amount: 0,
            delivery_fee: 0,
            is_repeat_order: false,
            customer: { ongkir: 0 },
            items: [],
          },
          {
            id: 'future',
            booking_date: new Date('2026-11-30T03:00:00.000Z'),
            status: 'confirmed',
            purchase_value: 200000,
            discount_amount: 0,
            delivery_fee: 0,
            is_repeat_order: false,
            customer: { ongkir: 0 },
            items: [],
          },
        ] as any[];
      });

      vi.spyOn(prisma.reservation, 'count').mockImplementation(async (args?: any) => {
        const isCancelled =
          Array.isArray(args?.where?.status?.in) &&
          args.where.status.in.includes('cancelled');
        return isCancelled ? 2 : 10;
      });

      const res = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-target', 2026, 11);

      // 6 cancelled / 30 total dari 3 bulan historis = 20%
      expect(res.forecastSummary.cancellationRate).toBe(20);
      // Realisasi s/d 15 Nov hanya baris 'past'
      expect(res.forecastSummary.revenueToDate).toBe(100000);
      expect(res.forecastSummary.bookingsToDate).toBe(1);
      // Required pace memakai realisasi, bukan total bulan (300k)
      expect(res.forecastSummary.requiredDailyRevenue).toBe(Math.round((3000000 - 100000) / 15));
      expect(res.forecastSummary.requiredDailyBookings).toBe(0.6);
      expect(res.forecastSummary.gapToTargetRevenue).toBe(
        3000000 - (res.forecastSummary.baseRevenue ?? 0)
      );
      // Current-month cancellation rate tetap operasional (0), bukan historis
      expect(res.kpi.cancellationRate).toBe(0);

      vi.useRealTimers();
    });
  });

  describe('Fase 2 - baselineProfiles Wiring', () => {
    it('1. Sukses -> baselineProfiles memiliki 7 weekday, dayOfMonth lengkap, dan monthsUsed konsisten', async () => {
      vi.spyOn(prisma.reservation, 'findMany').mockImplementation(async (args?: any) => {
        if (args?.where?.status?.notIn) {
          // Buat data 3 bulan historis (Mei, Juni, Juli 2026)
          return [
            {
              booking_date: new Date('2026-05-04T05:00:00Z'),
              status: 'completed',
              purchase_value: 300000,
              discount_amount: 0,
              delivery_fee: 0,
              treatment_detail: 'Baby Spa',
              customer: { ongkir: 0 },
              items: [{ price: 300000 }],
            },
            {
              booking_date: new Date('2026-06-05T05:00:00Z'),
              status: 'completed',
              purchase_value: 400000,
              discount_amount: 0,
              delivery_fee: 0,
              treatment_detail: 'Kids Spa',
              customer: { ongkir: 0 },
              items: [{ price: 400000 }],
            },
            {
              booking_date: new Date('2026-07-06T05:00:00Z'),
              status: 'completed',
              purchase_value: 500000,
              discount_amount: 0,
              delivery_fee: 0,
              treatment_detail: 'Baby Spa',
              customer: { ongkir: 0 },
              items: [{ price: 500000 }],
            },
          ] as any[];
        }
        return [];
      });

      const res = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-prof-1', 2026, 11);
      expect(res.baselineProfiles).not.toBeNull();
      expect(res.baselineProfiles!.monthsUsed).toBe(res.baseline.monthsUsed);
      expect(res.baselineProfiles!.monthsUsed).toBe(3);
      expect(res.baselineProfiles!.weekday).toHaveLength(7);
      expect(res.baselineProfiles!.dayOfMonth.length).toBeGreaterThan(0);
      // Urutan Senin (1) .. Minggu (0)
      expect(res.baselineProfiles!.weekday[0].dayOfWeek).toBe(1);
      expect(res.baselineProfiles!.weekday[6].dayOfWeek).toBe(0);
    });

    it('2. mode=calendar di tenant settings -> baselineProfiles tetap terisi 7 weekday dengan nilai identik (mode-independent)', async () => {
      // Mock tenant settings dengan mode: 'calendar'
      vi.spyOn((prisma as any).tenant, 'findUnique').mockResolvedValue({
        settings: {
          analyticsBaseline: {
            months: 6,
            mode: 'calendar',
            smoothingWindowDays: 5,
            minMonths: 1,
          },
        },
      } as any);

      vi.spyOn(prisma.reservation, 'findMany').mockImplementation(async (args?: any) => {
        if (args?.where?.status?.notIn) {
          return [
            {
              booking_date: new Date('2026-10-05T05:00:00Z'), // Senin, 5 Okt 2026
              status: 'completed',
              purchase_value: 250000,
              discount_amount: 0,
              delivery_fee: 0,
              treatment_detail: 'Baby Spa',
              customer: { ongkir: 0 },
              items: [{ price: 250000 }],
            },
          ] as any[];
        }
        return [];
      });

      const res = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-cal-mode', 2026, 11);
      expect(res.baseline.mode).toBe('calendar');
      expect(res.baselineProfiles).not.toBeNull();
      // Weekday profile tetap 7 item walau mode chart adalah calendar!
      expect(res.baselineProfiles!.weekday).toHaveLength(7);
      const senin = res.baselineProfiles!.weekday.find((w) => w.dayOfWeek === 1)!;
      expect(senin.samples).toBeGreaterThan(0);
    });

    it('3. baseline query gagal (QUERY_FAILED) -> baselineProfiles bernilai null', async () => {
      vi.spyOn(prisma.reservation, 'findMany').mockImplementation(async (args?: any) => {
        if (args?.where?.status?.notIn) {
          throw new Error('DB connection fail');
        }
        return [];
      });

      const res = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-fail', 2026, 11);
      expect(res.baseline.available).toBe(false);
      expect(res.baseline.reason).toBe('QUERY_FAILED');
      expect(res.baselineProfiles).toBeNull();
    });

    it('4. riwayat kurang dari minMonths (available=false) -> baselineProfiles TETAP terisi selama monthsUsed > 0', async () => {
      // Hanya 1 bulan transaksi (Okt 2026), sedangkan minMonths default adalah 3
      vi.spyOn(prisma.reservation, 'findMany').mockImplementation(async (args?: any) => {
        if (args?.where?.status?.notIn) {
          return [
            {
              booking_date: new Date('2026-10-15T05:00:00Z'),
              status: 'completed',
              purchase_value: 350000,
              discount_amount: 0,
              delivery_fee: 0,
              treatment_detail: 'Baby Spa',
              customer: { ongkir: 0 },
              items: [{ price: 350000 }],
            },
          ] as any[];
        }
        return [];
      });

      const res = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-insuf', 2026, 11);
      expect(res.baseline.available).toBe(false);
      expect(res.baseline.reason).toBe('INSUFFICIENT_HISTORY');
      expect(res.baseline.monthsUsed).toBe(1);
      // Profil tetap tersedia untuk insight statistik pengguna
      expect(res.baselineProfiles).not.toBeNull();
      expect(res.baselineProfiles!.monthsUsed).toBe(1);
    });

    it('5. includeBaseline: false (jalur CSV) -> baselineProfiles bernilai null', async () => {
      vi.spyOn(prisma.reservation, 'findMany').mockResolvedValue([]);

      const res = await FinancialAnalyticsService.getMonthlyAnalytics('tenant-csv', 2026, 11, {
        includeBaseline: false,
      });

      expect(res.baseline.available).toBe(false);
      expect(res.baseline.reason).toBe('DISABLED');
      expect(res.baselineProfiles).toBeNull();
    });
  });
});
