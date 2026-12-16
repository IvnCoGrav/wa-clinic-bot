import { describe, expect, it } from 'vitest';
import {
  calculateLoyaltyDiscountAmount,
  computeLoyaltyState,
  normalizeLoyaltyPhone,
} from '../../src/domain/loyalty-calculator';
import { DEFAULT_LOYALTY_SETTINGS } from '../../src/config/tenant-settings.config';

const ENABLED_CONFIG = {
  ...DEFAULT_LOYALTY_SETTINGS,
  enabled: true,
};

describe('[AG] loyalty-calculator (domain murni + adversarial)', () => {
  it('siklus normal: milestone ke-4=10%, ke-8=20%, ke-12=30%, ke-13 reset siklus 2', () => {
    const at3 = computeLoyaltyState({ completedCount: 3, config: ENABLED_CONFIG });
    expect(at3.currentCycle).toBe(1);
    expect(at3.nextTreatmentNumber).toBe(4);
    expect(at3.nextDiscount?.discountPct).toBe(10);
    expect(at3.nextDiscount?.redemptionType).toBe('milestone');

    const at7 = computeLoyaltyState({
      completedCount: 7,
      redemptions: [
        { cycleNumber: 1, treatmentNumber: 4, discountPct: 10, redemptionType: 'milestone', status: 'CONFIRMED' },
      ],
      config: ENABLED_CONFIG,
    });
    expect(at7.nextTreatmentNumber).toBe(8);
    expect(at7.nextDiscount?.discountPct).toBe(20);

    const at11 = computeLoyaltyState({
      completedCount: 11,
      redemptions: [
        { cycleNumber: 1, treatmentNumber: 4, discountPct: 10, redemptionType: 'milestone', status: 'CONFIRMED' },
        { cycleNumber: 1, treatmentNumber: 8, discountPct: 20, redemptionType: 'milestone', status: 'CONFIRMED' },
      ],
      config: ENABLED_CONFIG,
    });
    expect(at11.currentCycle).toBe(1);
    expect(at11.nextTreatmentNumber).toBe(12);
    expect(at11.nextDiscount?.discountPct).toBe(30);

    // Setelah ke-12 selesai -> posisi 12 -> siklus 2, treatment ke-1
    const at12 = computeLoyaltyState({
      completedCount: 12,
      redemptions: [
        { cycleNumber: 1, treatmentNumber: 4, discountPct: 10, redemptionType: 'milestone', status: 'CONFIRMED' },
        { cycleNumber: 1, treatmentNumber: 8, discountPct: 20, redemptionType: 'milestone', status: 'CONFIRMED' },
        { cycleNumber: 1, treatmentNumber: 12, discountPct: 30, redemptionType: 'milestone', status: 'CONFIRMED' },
      ],
      config: ENABLED_CONFIG,
    });
    expect(at12.currentCycle).toBe(2);
    expect(at12.nextTreatmentNumber).toBe(1);
    expect(at12.remainingPool).toEqual([10, 20, 30]);
    expect(at12.nextDiscount).toBeNull();
  });

  it('ulang tahun sebelum treatment ke-4 ditolak (mencegah langsung klaim 30% di kunjungan awal)', () => {
    const res = computeLoyaltyState({
      completedCount: 2, // berikutnya ke-3
      children: [{ id: 'c1', name: 'Adek', birthDate: new Date('2025-12-15T00:00:00Z') }],
      now: new Date('2026-12-09T02:00:00Z'),
      config: ENABLED_CONFIG,
    });
    expect(res.nextTreatmentNumber).toBe(3);
    expect(res.birthdayEligible).toBe(false);
    expect(res.nextDiscount).toBeNull();
  });

  it('ulang tahun di treatment ke-4 mengambil 30%, lalu ke-8 geser ke 10% dan ke-12 geser ke 20%', () => {
    const at3 = computeLoyaltyState({
      completedCount: 3, // berikutnya ke-4
      children: [{ id: 'c1', name: 'Adek', birthDate: new Date('2025-12-15T00:00:00Z') }],
      now: new Date('2026-12-09T02:00:00Z'),
      config: ENABLED_CONFIG,
    });
    expect(at3.nextTreatmentNumber).toBe(4);
    expect(at3.birthdayEligible).toBe(true);
    expect(at3.nextDiscount?.discountPct).toBe(30);
    expect(at3.nextDiscount?.redemptionType).toBe('birthday');

    // Setelah ke-4 ambil 30%, ke-8 mendapat 10% (urut naik)
    const at7 = computeLoyaltyState({
      completedCount: 7,
      redemptions: [
        { cycleNumber: 1, treatmentNumber: 4, discountPct: 30, redemptionType: 'birthday', status: 'CONFIRMED' },
      ],
      children: [{ id: 'c1', name: 'Adek', birthDate: new Date('2025-12-15T00:00:00Z') }],
      now: new Date('2027-02-09T02:00:00Z'), // bukan bulan ultah lagi
      config: ENABLED_CONFIG,
    });
    expect(at7.nextTreatmentNumber).toBe(8);
    expect(at7.remainingPool).toEqual([10, 20]);
    expect(at7.nextDiscount?.discountPct).toBe(10);

    // Setelah ke-8 ambil 10%, ke-12 mendapat 20%
    const at11 = computeLoyaltyState({
      completedCount: 11,
      redemptions: [
        { cycleNumber: 1, treatmentNumber: 4, discountPct: 30, redemptionType: 'birthday', status: 'CONFIRMED' },
        { cycleNumber: 1, treatmentNumber: 8, discountPct: 10, redemptionType: 'milestone', status: 'CONFIRMED' },
      ],
      config: ENABLED_CONFIG,
    });
    expect(at11.nextTreatmentNumber).toBe(12);
    expect(at11.remainingPool).toEqual([20]);
    expect(at11.nextDiscount?.discountPct).toBe(20);
  });

  it('ulang tahun di ke-5 (atau ke-7 seperti Bunda Yanti): diskon terakhir (20%) pindah ke ke-12, ke-8 tidak diskon', () => {
    // Kasus ke-4=10%, lalu ultah di ke-5 (30%) -> sisa [20%] pindah ke ke-12, ke-8 kosong
    const at7 = computeLoyaltyState({
      completedCount: 7, // next ke-8
      redemptions: [
        { cycleNumber: 1, treatmentNumber: 4, discountPct: 10, redemptionType: 'milestone', status: 'CONFIRMED' },
        { cycleNumber: 1, treatmentNumber: 7, discountPct: 30, redemptionType: 'birthday', status: 'CONFIRMED' },
      ],
      config: ENABLED_CONFIG,
    });
    expect(at7.nextTreatmentNumber).toBe(8);
    expect(at7.remainingPool).toEqual([20]);
    expect(at7.nextDiscount).toBeNull();
    expect(at7.roadmap.find((s) => s.stepNumber === 8)?.discountPct).toBeNull();
    expect(at7.roadmap.find((s) => s.stepNumber === 12)?.discountPct).toBe(20);

    const at11 = computeLoyaltyState({
      completedCount: 11, // next ke-12
      redemptions: [
        { cycleNumber: 1, treatmentNumber: 4, discountPct: 10, redemptionType: 'milestone', status: 'CONFIRMED' },
        { cycleNumber: 1, treatmentNumber: 7, discountPct: 30, redemptionType: 'birthday', status: 'CONFIRMED' },
      ],
      config: ENABLED_CONFIG,
    });
    expect(at11.nextTreatmentNumber).toBe(12);
    expect(at11.nextDiscount?.discountPct).toBe(20);
  });

  it('adversarial: off-by-one dengan offset kartu offline (offset 5 + 2 completed = posisi 7 -> next ke-8)', () => {
    // Jika kartu offline sudah memakai diskon ke-4 (10%), next ke-8 mendapat 20%
    const withOfflineRedemption = computeLoyaltyState({
      completedCount: 2,
      offset: 5,
      redemptions: [
        { cycleNumber: 1, treatmentNumber: 4, discountPct: 10, redemptionType: 'milestone', status: 'CONFIRMED' },
      ],
      config: ENABLED_CONFIG,
    });
    expect(withOfflineRedemption.currentPosition).toBe(7);
    expect(withOfflineRedemption.nextTreatmentNumber).toBe(8);
    expect(withOfflineRedemption.nextDiscount?.discountPct).toBe(20);

    // Jika kartu offline belum pernah input redemption, milestone ke-4 yang sudah lewat tetap dianggap terpakai -> ke-8 mendapat 20%
    const withoutOfflineRedemption = computeLoyaltyState({
      completedCount: 2,
      offset: 5,
      config: ENABLED_CONFIG,
    });
    expect(withoutOfflineRedemption.nextDiscount?.discountPct).toBe(20);
  });

  it('histori lama tanpa LoyaltyRedemption: jika sudah 6 treatment selesai + ultah di ke-7, ke-4 dianggap lewat, ke-8 tidak diskon, ke-12 jadi 20%', () => {
    const yanti = computeLoyaltyState({
      completedCount: 6, // next ke-7
      children: [{ id: 'c1', name: 'Lorenzo', birthDate: new Date('2025-12-04T00:00:00Z') }],
      now: new Date('2026-12-09T03:00:00Z'),
      config: ENABLED_CONFIG,
    });
    expect(yanti.nextTreatmentNumber).toBe(7);
    expect(yanti.nextDiscount?.discountPct).toBe(30);
    expect(yanti.roadmap.find((s) => s.stepNumber === 8)?.discountPct).toBeNull();
    expect(yanti.roadmap.find((s) => s.stepNumber === 12)?.discountPct).toBe(20);
  });

  it('adversarial: VOIDED redemption dikembalikan ke remainingPool', () => {
    const res = computeLoyaltyState({
      completedCount: 3,
      redemptions: [
        { cycleNumber: 1, treatmentNumber: 4, discountPct: 10, redemptionType: 'milestone', status: 'VOIDED' },
      ],
      config: ENABLED_CONFIG,
    });
    expect(res.remainingPool).toEqual([10, 20, 30]);
    expect(res.nextDiscount?.discountPct).toBe(10);
  });

  it('adversarial: Child.birth_date null atau kosong menampilkan "-" dan tidak error', () => {
    const res = computeLoyaltyState({
      completedCount: 5,
      children: [{ id: 'c1', name: 'Bayi', birthDate: null }],
      config: ENABLED_CONFIG,
    });
    expect(res.birthdayDisplay).toBe('-');
    expect(res.birthdayEligible).toBe(false);
  });

  it('adversarial: batas timezone WIB 1 Jan 00:30 WIB (masih 31 Des 17:30 UTC)', () => {
    // 2026-12-31T17:30:00Z = 2027-01-01 00:30 WIB (Januari)
    const nowWibJan = new Date('2026-12-31T17:30:00Z');
    const janChild = { id: 'c1', name: 'JanBaby', birthDate: new Date('2025-01-10T00:00:00Z') };
    const res = computeLoyaltyState({
      completedCount: 4,
      children: [janChild],
      now: nowWibJan,
      config: ENABLED_CONFIG,
    });
    expect(res.birthdayEligible).toBe(true);
    expect(res.nextDiscount?.discountPct).toBe(30);
  });

  it('adversarial: dua anak dengan bulan lahir sama tidak menggandakan klaim 30%', () => {
    const res = computeLoyaltyState({
      completedCount: 5,
      redemptions: [
        { cycleNumber: 1, treatmentNumber: 5, discountPct: 30, redemptionType: 'birthday', status: 'CONFIRMED' },
      ],
      children: [
        { id: 'c1', name: 'Anak 1', birthDate: new Date('2024-12-05T00:00:00Z') },
        { id: 'c2', name: 'Anak 2', birthDate: new Date('2025-12-20T00:00:00Z') },
      ],
      now: new Date('2026-12-09T02:00:00Z'),
      config: ENABLED_CONFIG,
    });
    expect(res.birthdayEligible).toBe(false);
    expect(res.nextDiscount).toBeNull();
  });

  it('calculateLoyaltyDiscountAmount: memotong subtotal treatment saja, aman untuk 0/negatif', () => {
    expect(calculateLoyaltyDiscountAmount(185000, 30)).toBe(55500);
    expect(calculateLoyaltyDiscountAmount(0, 30)).toBe(0);
    expect(calculateLoyaltyDiscountAmount(-1000, 10)).toBe(0);
  });

  it('normalizeLoyaltyPhone: menangani 08, +62, 62-, dan menolak input tidak valid', () => {
    expect(normalizeLoyaltyPhone('081234567890')).toBe('6281234567890');
    expect(normalizeLoyaltyPhone('+62 812-3456-7890')).toBe('6281234567890');
    expect(normalizeLoyaltyPhone('abc')).toBeNull();
    expect(normalizeLoyaltyPhone('123')).toBeNull();
  });
});
