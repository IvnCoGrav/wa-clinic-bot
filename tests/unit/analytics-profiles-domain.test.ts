import { describe, it, expect } from 'vitest';
import {
  buildDailyBaseline,
  type BaselineReservationInput,
  type DailyBaselineResult,
} from '../../src/domain/daily-baseline';
import { type AnalyticsBaselineSettings } from '../../src/config/analytics-baseline';

describe('Analytics Profiles Domain (Fase 1)', () => {
  const baseSettings: AnalyticsBaselineSettings = {
    months: 6,
    mode: 'weekday',
    smoothingWindowDays: 0,
    minMonths: 3,
  };

  const ID_INTL = new Intl.DateTimeFormat('id-ID', { weekday: 'long', timeZone: 'UTC' });

  it('1. mengembalikan tepat 7 item profil weekday berurutan Senin (1) s/d Minggu (0) dengan dayName Intl valid', () => {
    // 2 bulan: 2026-05 dan 2026-06
    const reservations: BaselineReservationInput[] = [
      { bookingDate: '2026-05-04T02:00:00Z', revenue: 200000, bookings: 1 }, // 2026-05-04 = Senin
      { bookingDate: '2026-06-01T02:00:00Z', revenue: 400000, bookings: 2 }, // 2026-06-01 = Senin
    ];

    const result = buildDailyBaseline({
      targetYear: 2026,
      targetMonth: 7,
      settings: { ...baseSettings, months: 2, minMonths: 1 },
      reservations,
    });

    expect(result.profiles).toBeDefined();
    expect(result.profiles.monthsUsed).toBe(2);
    expect(result.profiles.weekday).toHaveLength(7);

    // Urutan Senin (1) .. Sabtu (6) .. Minggu (0)
    const expectedOrder = [1, 2, 3, 4, 5, 6, 0];
    const actualOrder = result.profiles.weekday.map((w) => w.dayOfWeek);
    expect(actualOrder).toEqual(expectedOrder);

    // Validasi nama hari via Intl runtime
    result.profiles.weekday.forEach((w) => {
      const expectedName = ID_INTL.format(new Date(Date.UTC(2024, 0, 7 + w.dayOfWeek)));
      expect(w.dayName).toBe(expectedName);
      expect(w.samples).toBeGreaterThan(0);
    });
  });

  it('2. menghitung akurasi rata-rata nilai booking & reservasi serta jumlah samples sebenarnya', () => {
    // Target Juli 2026 (M-2=Mei 2026, M-1=Juni 2026)
    // Mei 2026 (31 hari) punya 4 Senin (4, 11, 18, 25)
    // Juni 2026 (30 hari) punya 5 Senin (1, 8, 15, 22, 29)
    // Total Senin di 2 bulan = 9 Senin
    const reservations: BaselineReservationInput[] = [
      { bookingDate: '2026-05-04T02:00:00Z', revenue: 900000, bookings: 3 },
      { bookingDate: '2026-06-01T02:00:00Z', revenue: 900000, bookings: 6 },
    ];

    const result = buildDailyBaseline({
      targetYear: 2026,
      targetMonth: 7,
      settings: { ...baseSettings, months: 2, minMonths: 1 },
      reservations,
    });

    const senin = result.profiles.weekday.find((w) => w.dayOfWeek === 1)!;
    expect(senin.samples).toBe(9); // 4 di Mei + 5 di Juni
    // Total revenue = 1.800.000 / 9 = 200.000
    expect(senin.avgRevenue).toBe(200000);
    // Total bookings = 9 / 9 = 1.0
    expect(senin.avgBookings).toBe(1.0);
  });

  it('3. hari tanpa transaksi menyumbang rata-rata 0 dan samples tetap terhitung', () => {
    // Hanya ada transaksi di hari Senin
    const reservations: BaselineReservationInput[] = [
      { bookingDate: '2026-05-04T02:00:00Z', revenue: 500000, bookings: 2 },
    ];

    const result = buildDailyBaseline({
      targetYear: 2026,
      targetMonth: 6,
      settings: { ...baseSettings, months: 1, minMonths: 1 },
      reservations,
    });

    const selasa = result.profiles.weekday.find((w) => w.dayOfWeek === 2)!;
    expect(selasa.avgRevenue).toBe(0);
    expect(selasa.avgBookings).toBe(0);
    expect(selasa.samples).toBeGreaterThan(0); // Mei 2026 punya 4 Selasa
  });

  it('4. menghitung profil tanggal (1..31) dengan samples sesuai jumlah bulan yang memiliki tanggal tersebut', () => {
    // 2 bulan: Februari 2024 (kabisat = 29 hari) dan Maret 2024 (31 hari)
    const reservations: BaselineReservationInput[] = [
      { bookingDate: '2024-02-15T02:00:00Z', revenue: 100000, bookings: 1 },
      { bookingDate: '2024-03-15T02:00:00Z', revenue: 300000, bookings: 3 },
      { bookingDate: '2024-02-29T02:00:00Z', revenue: 500000, bookings: 2 }, // kabisat
      { bookingDate: '2024-03-31T02:00:00Z', revenue: 600000, bookings: 2 },
    ];

    const result = buildDailyBaseline({
      targetYear: 2024,
      targetMonth: 4,
      settings: { ...baseSettings, months: 2, minMonths: 1 },
      reservations,
    });

    const dayOfMonth = result.profiles.dayOfMonth;
    expect(dayOfMonth.length).toBe(31);

    // Tgl 15 ada di kedua bulan -> samples = 2
    const tgl15 = dayOfMonth.find((d) => d.day === 15)!;
    expect(tgl15.samples).toBe(2);
    expect(tgl15.avgRevenue).toBe(200000); // (100k + 300k)/2
    expect(tgl15.avgBookings).toBe(2.0); // (1 + 3)/2

    // Tgl 29 ada di Feb 2024 (kabisat) dan Mar 2024 -> samples = 2
    const tgl29 = dayOfMonth.find((d) => d.day === 29)!;
    expect(tgl29.samples).toBe(2);
    expect(tgl29.avgRevenue).toBe(250000); // 500k / 2 bulan

    // Tgl 30 hanya ada di Mar 2024 -> samples = 1
    const tgl30 = dayOfMonth.find((d) => d.day === 30)!;
    expect(tgl30.samples).toBe(1);
    expect(tgl30.avgRevenue).toBe(0);

    // Tgl 31 hanya ada di Mar 2024 -> samples = 1
    const tgl31 = dayOfMonth.find((d) => d.day === 31)!;
    expect(tgl31.samples).toBe(1);
    expect(tgl31.avgRevenue).toBe(600000);
    expect(tgl31.avgBookings).toBe(2.0);
  });

  it('5. mode-independent: profiles identik untuk mode weekday dan calendar (termasuk smoothing)', () => {
    const reservations: BaselineReservationInput[] = [
      { bookingDate: '2026-05-10T02:00:00Z', revenue: 150000, bookings: 1 },
      { bookingDate: '2026-05-20T02:00:00Z', revenue: 300000, bookings: 2 },
      { bookingDate: '2026-06-15T02:00:00Z', revenue: 450000, bookings: 3 },
    ];

    const resWeekday = buildDailyBaseline({
      targetYear: 2026,
      targetMonth: 7,
      settings: { ...baseSettings, months: 2, minMonths: 1, mode: 'weekday' },
      reservations,
    });

    const resCalendar = buildDailyBaseline({
      targetYear: 2026,
      targetMonth: 7,
      settings: { ...baseSettings, months: 2, minMonths: 1, mode: 'calendar', smoothingWindowDays: 7 },
      reservations,
    });

    expect(resWeekday.profiles).toEqual(resCalendar.profiles);
  });

  it('6. menangani riwayat kosong dengan aman (monthsUsed=0, array kosong, tanpa NaN/Infinity)', () => {
    const result = buildDailyBaseline({
      targetYear: 2026,
      targetMonth: 7,
      settings: { ...baseSettings, months: 3, minMonths: 1 },
      reservations: [],
    });

    expect(result.profiles).toEqual({
      monthsUsed: 0,
      weekday: [],
      dayOfMonth: [],
    });
  });

  it('7. deterministik: dua panggilan beruntun menghasilkan urutan dan nilai identik', () => {
    const reservations: BaselineReservationInput[] = [
      { bookingDate: '2026-05-01T02:00:00Z', revenue: 120000, bookings: 1 },
      { bookingDate: '2026-05-15T02:00:00Z', revenue: 240000, bookings: 2 },
    ];

    const call1 = buildDailyBaseline({
      targetYear: 2026,
      targetMonth: 6,
      settings: { ...baseSettings, months: 1, minMonths: 1 },
      reservations,
    });

    const call2 = buildDailyBaseline({
      targetYear: 2026,
      targetMonth: 6,
      settings: { ...baseSettings, months: 1, minMonths: 1 },
      reservations,
    });

    expect(call1.profiles).toEqual(call2.profiles);
  });
});
