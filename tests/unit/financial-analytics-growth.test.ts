import { describe, it, expect } from 'vitest';
import { FinancialAnalyticsService } from '../../src/services/financial-analytics.service';

describe('FinancialAnalyticsService.getMonthlyGrowth', () => {
  it('berjalan aman dan mengembalikan struktur data lengkap ketika database offline (fail-safe)', async () => {
    const res = await FinancialAnalyticsService.getMonthlyGrowth('default-tenant', 6);
    expect(res).toBeDefined();
    expect(res.monthsRequested).toBe(6);
    expect(Array.isArray(res.items)).toBe(true);
    expect(res.items.length).toBe(6);

    // Verifikasi setiap item memiliki properti yang diharapkan
    for (const item of res.items) {
      expect(item).toHaveProperty('year');
      expect(item).toHaveProperty('month');
      expect(item).toHaveProperty('monthKey');
      expect(item).toHaveProperty('monthLabel');
      expect(item).toHaveProperty('monthShort');
      expect(item).toHaveProperty('bookings');
      expect(item).toHaveProperty('revenue');
      expect(item).toHaveProperty('daysInMonth');
      expect(item).toHaveProperty('avgDailyBookings');
    }

    expect(typeof res.averageMonthlyBookings).toBe('number');
    expect(typeof res.averageMonthlyRevenue).toBe('number');
    expect(typeof res.averageDailyBookings).toBe('number');
  });

  it('menangani parameter months 3 dan 12 dengan benar', async () => {
    const res3 = await FinancialAnalyticsService.getMonthlyGrowth('default-tenant', 3);
    expect(res3.monthsRequested).toBe(3);
    expect(res3.items.length).toBe(3);

    const res12 = await FinancialAnalyticsService.getMonthlyGrowth('default-tenant', 12);
    expect(res12.monthsRequested).toBe(12);
    expect(res12.items.length).toBe(12);
  });
});
