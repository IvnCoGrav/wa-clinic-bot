import { describe, expect, it } from 'vitest';
import {
  calculateLoyaltyDiscountAmount,
  computeLoyaltyState,
  decideLoyaltyApplication,
  normalizeLoyaltyPhone,
  type LoyaltyNextDiscount,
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

  it('ulang tahun di treatment ke-4 mengambil 30% (tukar-tempat owner): ke-8 tetap 20%, ke-12 menjadi 10% pindahan', () => {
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
    // Roadmap tukar-tempat: slot tergantikan (10% dari ke-4) pindah ke ke-12.
    expect(at3.roadmap.find((s) => s.stepNumber === 4)?.discountPct).toBe(30);
    expect(at3.roadmap.find((s) => s.stepNumber === 8)?.discountPct).toBe(20);
    expect(at3.roadmap.find((s) => s.stepNumber === 12)?.discountPct).toBe(10);

    // Setelah ke-4 ambil 30%, ke-8 tetap 20% naturalnya (bukan geser-naik ke 10%)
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
    expect(at7.nextDiscount?.discountPct).toBe(20);
    expect(at7.nextDiscount?.redemptionType).toBe('milestone');
    expect(at7.roadmap.find((s) => s.stepNumber === 12)?.discountPct).toBe(10);

    // Setelah ke-8 ambil 20%, ke-12 mendapat 10% pindahan dari slot ke-4
    const at11 = computeLoyaltyState({
      completedCount: 11,
      redemptions: [
        { cycleNumber: 1, treatmentNumber: 4, discountPct: 30, redemptionType: 'birthday', status: 'CONFIRMED' },
        { cycleNumber: 1, treatmentNumber: 8, discountPct: 20, redemptionType: 'milestone', status: 'CONFIRMED' },
      ],
      config: ENABLED_CONFIG,
    });
    expect(at11.nextTreatmentNumber).toBe(12);
    expect(at11.remainingPool).toEqual([10]);
    expect(at11.nextDiscount?.discountPct).toBe(10);
    expect(at11.nextDiscount?.redemptionType).toBe('milestone');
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

  it('[AG] referenceDate: booking Desember tetap 30% walau now Januari (bulan acuan = booking, bukan now)', () => {
    const child = { id: 'c1', name: 'Adek', birthDate: new Date('2025-12-15T00:00:00Z') };
    const bookingDes = computeLoyaltyState({
      completedCount: 4, // berikutnya ke-5 (non-milestone, isolasi bulan acuan)
      children: [child],
      now: new Date('2027-01-09T02:00:00Z'), // now Januari
      referenceDate: new Date('2026-12-09T02:00:00Z'), // booking Desember
      config: ENABLED_CONFIG,
    });
    expect(bookingDes.birthdayEligible).toBe(true);
    expect(bookingDes.nextDiscount?.discountPct).toBe(30);
    expect(bookingDes.nextDiscount?.redemptionType).toBe('birthday');

    // Kebalikannya: referenceDate Januari tidak eligible walau now Desember.
    const bookingJan = computeLoyaltyState({
      completedCount: 4,
      children: [child],
      now: new Date('2026-12-09T02:00:00Z'),
      referenceDate: new Date('2027-01-09T02:00:00Z'),
      config: ENABLED_CONFIG,
    });
    expect(bookingJan.birthdayEligible).toBe(false);
    expect(bookingJan.nextDiscount).toBeNull();
  });

  it('[AG] referenceDate null/invalid: ultah tidak eligible, milestone tetap jalan, display tetap menampilkan bulan lahir', () => {
    const child = { id: 'c1', name: 'Adek', birthDate: new Date('2025-12-15T00:00:00Z') };
    for (const referenceDate of [null, new Date(Number.NaN)]) {
      const res = computeLoyaltyState({
        completedCount: 3, // berikutnya ke-4 (milestone)
        children: [child],
        now: new Date('2026-12-09T02:00:00Z'), // now Desember pun tidak dipakai
        referenceDate,
        config: ENABLED_CONFIG,
      });
      expect(res.birthdayEligible).toBe(false);
      expect(res.birthdayChildName).toBeNull();
      expect(res.birthdayDisplay).toBe('Desember');
      expect(res.nextDiscount?.discountPct).toBe(10);
      expect(res.nextDiscount?.redemptionType).toBe('milestone');
      expect(res.roadmap.find((s) => s.stepNumber === 12)?.discountPct).toBe(30);
      expect(res.remainingPool).toEqual([10, 20, 30]);
    }
  });

  it('[AG] batas WIB bulan acuan: 2026-12-31T17:30Z dan 2026-01-31T16:59Z keduanya Januari WIB', () => {
    const janChild = { id: 'c1', name: 'JanBaby', birthDate: new Date('2025-01-10T00:00:00Z') };
    for (const referenceDate of [new Date('2026-12-31T17:30:00Z'), new Date('2026-01-31T16:59:00Z')]) {
      const res = computeLoyaltyState({
        completedCount: 4,
        children: [janChild],
        now: new Date('2026-06-15T02:00:00Z'), // now Juni, tidak relevan
        referenceDate,
        config: ENABLED_CONFIG,
      });
      expect(res.birthdayEligible).toBe(true);
      expect(res.nextDiscount?.discountPct).toBe(30);
      expect(res.nextDiscount?.redemptionType).toBe('birthday');
    }

    // Satu menit kemudian: 2026-01-31T17:00Z = 1 Feb 00:00 WIB -> bukan Januari lagi.
    const febWib = computeLoyaltyState({
      completedCount: 4,
      children: [janChild],
      referenceDate: new Date('2026-01-31T17:00:00Z'),
      now: new Date('2026-01-15T02:00:00Z'),
      config: ENABLED_CONFIG,
    });
    expect(febWib.birthdayEligible).toBe(false);
    expect(febWib.nextDiscount).toBeNull();
  });

  it('[AG] anak lahir 29 Februari: bulan Februari tetap eligible di tahun non-kabisat', () => {
    const leapChild = { id: 'c1', name: 'LeapBaby', birthDate: new Date('2024-02-29T00:00:00Z') };

    const nonLeapFeb = computeLoyaltyState({
      completedCount: 4,
      children: [leapChild],
      referenceDate: new Date('2026-02-10T02:00:00Z'), // 2026 bukan kabisat
      now: new Date('2026-08-10T02:00:00Z'),
      config: ENABLED_CONFIG,
    });
    expect(nonLeapFeb.birthdayEligible).toBe(true);
    expect(nonLeapFeb.nextDiscount?.discountPct).toBe(30);

    const leapFeb = computeLoyaltyState({
      completedCount: 4,
      children: [leapChild],
      referenceDate: new Date('2024-02-29T02:00:00Z'),
      config: ENABLED_CONFIG,
    });
    expect(leapFeb.birthdayEligible).toBe(true);

    const march = computeLoyaltyState({
      completedCount: 4,
      children: [leapChild],
      referenceDate: new Date('2026-03-01T02:00:00Z'),
      config: ENABLED_CONFIG,
    });
    expect(march.birthdayEligible).toBe(false);
    expect(march.nextDiscount).toBeNull();
  });

  it('[AG] birthdayMinTreatmentCount: mode 4 eligible di completed=3, mode 5 tidak eligible dan 30% tetap di ke-12', () => {
    const child = { id: 'c1', name: 'Adek', birthDate: new Date('2025-12-15T00:00:00Z') };
    const ref = new Date('2026-12-09T02:00:00Z');

    const min4 = computeLoyaltyState({
      completedCount: 3,
      children: [child],
      referenceDate: ref,
      config: { ...ENABLED_CONFIG, birthdayMinTreatmentCount: 4 },
    });
    expect(min4.birthdayEligible).toBe(true);
    expect(min4.nextDiscount?.discountPct).toBe(30);
    expect(min4.nextDiscount?.redemptionType).toBe('birthday');

    const min5At3 = computeLoyaltyState({
      completedCount: 3,
      children: [child],
      referenceDate: ref,
      config: { ...ENABLED_CONFIG, birthdayMinTreatmentCount: 5 },
    });
    expect(min5At3.birthdayEligible).toBe(false);
    expect(min5At3.nextDiscount?.discountPct).toBe(10);
    expect(min5At3.nextDiscount?.redemptionType).toBe('milestone');
    expect(min5At3.roadmap.find((s) => s.stepNumber === 12)?.discountPct).toBe(30);

    const min5At4 = computeLoyaltyState({
      completedCount: 4, // berikutnya ke-5: ambang mode 5 tercapai
      children: [child],
      referenceDate: ref,
      config: { ...ENABLED_CONFIG, birthdayMinTreatmentCount: 5 },
    });
    expect(min5At4.birthdayEligible).toBe(true);
    expect(min5At4.nextDiscount?.discountPct).toBe(30);
    expect(min5At4.nextDiscount?.redemptionType).toBe('birthday');
  });

  it('[AG] tukar-tempat terparameterisasi config: milestone kustom, pct slot tergantikan pindah ke milestone terakhir', () => {
    const custom = {
      ...ENABLED_CONFIG,
      cycleLength: 9,
      milestones: [
        { treatmentNumber: 2, discountPct: 5 },
        { treatmentNumber: 5, discountPct: 15 },
        { treatmentNumber: 9, discountPct: 25 },
      ],
      birthdayDiscountPct: 25,
      birthdayMinTreatmentCount: 2,
    };
    const child = { id: 'c1', name: 'Adek', birthDate: new Date('2025-12-15T00:00:00Z') };
    const ref = new Date('2026-12-09T02:00:00Z');

    const at1 = computeLoyaltyState({ completedCount: 1, children: [child], referenceDate: ref, config: custom });
    expect(at1.nextTreatmentNumber).toBe(2);
    expect(at1.nextDiscount?.discountPct).toBe(25);
    expect(at1.nextDiscount?.redemptionType).toBe('birthday');
    expect(at1.roadmap.find((s) => s.stepNumber === 5)?.discountPct).toBe(15);
    expect(at1.roadmap.find((s) => s.stepNumber === 9)?.discountPct).toBe(5);
    expect(at1.milestones).toEqual(custom.milestones);

    const at4 = computeLoyaltyState({
      completedCount: 4,
      redemptions: [
        { cycleNumber: 1, treatmentNumber: 2, discountPct: 25, redemptionType: 'birthday', status: 'CONFIRMED' },
      ],
      children: [child],
      now: new Date('2027-01-09T02:00:00Z'),
      config: custom,
    });
    expect(at4.nextTreatmentNumber).toBe(5);
    expect(at4.nextDiscount?.discountPct).toBe(15);
    expect(at4.roadmap.find((s) => s.stepNumber === 9)?.discountPct).toBe(5);

    const at8 = computeLoyaltyState({
      completedCount: 8,
      redemptions: [
        { cycleNumber: 1, treatmentNumber: 2, discountPct: 25, redemptionType: 'birthday', status: 'CONFIRMED' },
        { cycleNumber: 1, treatmentNumber: 5, discountPct: 15, redemptionType: 'milestone', status: 'CONFIRMED' },
      ],
      config: custom,
    });
    expect(at8.nextTreatmentNumber).toBe(9);
    expect(at8.nextDiscount?.discountPct).toBe(5);
  });

  it('[AG] dua anak bulan sama sebelum redemption: hanya satu klaim birthday (anak pertama yang cocok)', () => {
    const res = computeLoyaltyState({
      completedCount: 5,
      children: [
        { id: 'c1', name: 'Anak 1', birthDate: new Date('2024-12-05T00:00:00Z') },
        { id: 'c2', name: 'Anak 2', birthDate: new Date('2025-12-20T00:00:00Z') },
      ],
      referenceDate: new Date('2026-12-09T02:00:00Z'),
      config: ENABLED_CONFIG,
    });
    expect(res.birthdayEligible).toBe(true);
    expect(res.nextDiscount?.discountPct).toBe(30);
    expect(res.nextDiscount?.childId).toBe('c1');
    expect(res.birthdayChildName).toBe('Anak 1');
  });

  it('[AG] birthDate invalid aman: hanya-invalid -> "-", dicampur valid -> valid yang dipakai', () => {
    const onlyInvalid = computeLoyaltyState({
      completedCount: 4,
      children: [{ id: 'c1', name: 'X', birthDate: new Date(Number.NaN) }],
      referenceDate: new Date('2026-12-09T02:00:00Z'),
      config: ENABLED_CONFIG,
    });
    expect(onlyInvalid.birthdayDisplay).toBe('-');
    expect(onlyInvalid.birthdayEligible).toBe(false);
    expect(onlyInvalid.nextDiscount).toBeNull();

    const mixed = computeLoyaltyState({
      completedCount: 4,
      children: [
        { id: 'c1', name: 'Invalid', birthDate: new Date(Number.NaN) },
        { id: 'c2', name: 'Valid', birthDate: new Date('2025-12-15T00:00:00Z') },
      ],
      referenceDate: new Date('2026-12-09T02:00:00Z'),
      config: ENABLED_CONFIG,
    });
    expect(mixed.birthdayEligible).toBe(true);
    expect(mixed.nextDiscount?.childId).toBe('c2');
    expect(mixed.birthdayDisplay).toBe('Bulan Ulang Tahun (Desember)');
  });

  it('[AG] status VOIDED/LAPSED tidak mengonsumsi pool (case-insensitive); PENDING/CONFIRMED mengonsumsi', () => {
    for (const status of ['VOIDED', 'voided', 'LAPSED', 'lapsed', 'Voided']) {
      const res = computeLoyaltyState({
        completedCount: 3,
        redemptions: [
          { cycleNumber: 1, treatmentNumber: 4, discountPct: 10, redemptionType: 'milestone', status },
        ],
        config: ENABLED_CONFIG,
      });
      expect(res.remainingPool).toEqual([10, 20, 30]);
      expect(res.usedInCycle).toEqual([]);
      expect(res.nextDiscount?.discountPct).toBe(10);
    }

    const confirmedLower = computeLoyaltyState({
      completedCount: 3,
      redemptions: [
        { cycleNumber: 1, treatmentNumber: 4, discountPct: 10, redemptionType: 'milestone', status: 'confirmed' },
      ],
      config: ENABLED_CONFIG,
    });
    expect(confirmedLower.remainingPool).toEqual([20, 30]);
    expect(confirmedLower.usedInCycle).toHaveLength(1);

    const pendingCapitalized = computeLoyaltyState({
      completedCount: 7,
      redemptions: [
        { cycleNumber: 1, treatmentNumber: 4, discountPct: 10, redemptionType: 'milestone', status: 'Pending' },
      ],
      config: ENABLED_CONFIG,
    });
    expect(pendingCapitalized.remainingPool).toEqual([20, 30]);
    expect(pendingCapitalized.nextDiscount?.discountPct).toBe(20);
  });

  it('[AG] lapsedMilestones & milestones: tercatat saat milestone terlewati tanpa redemption eksplisit', () => {
    const at3 = computeLoyaltyState({ completedCount: 3, config: ENABLED_CONFIG });
    expect(at3.milestones).toEqual([
      { treatmentNumber: 4, discountPct: 10 },
      { treatmentNumber: 8, discountPct: 20 },
      { treatmentNumber: 12, discountPct: 30 },
    ]);
    expect(at3.lapsedMilestones).toEqual([]);

    const at6NoRedemption = computeLoyaltyState({ completedCount: 6, config: ENABLED_CONFIG });
    expect(at6NoRedemption.lapsedMilestones).toEqual([{ treatmentNumber: 4, discountPct: 10 }]);

    const at6Explicit = computeLoyaltyState({
      completedCount: 6,
      redemptions: [
        { cycleNumber: 1, treatmentNumber: 4, discountPct: 10, redemptionType: 'milestone', status: 'CONFIRMED' },
      ],
      config: ENABLED_CONFIG,
    });
    expect(at6Explicit.lapsedMilestones).toEqual([]);

    const at9NoRedemption = computeLoyaltyState({ completedCount: 9, config: ENABLED_CONFIG });
    expect(at9NoRedemption.lapsedMilestones).toEqual([
      { treatmentNumber: 4, discountPct: 10 },
      { treatmentNumber: 8, discountPct: 20 },
    ]);

    // Redemption LAPSED tidak dihitung eksplisit: milestone tetap tercatat lapsed.
    const at6LapsedStatus = computeLoyaltyState({
      completedCount: 6,
      redemptions: [
        { cycleNumber: 1, treatmentNumber: 4, discountPct: 10, redemptionType: 'milestone', status: 'LAPSED' },
      ],
      config: ENABLED_CONFIG,
    });
    expect(at6LapsedStatus.lapsedMilestones).toEqual([{ treatmentNumber: 4, discountPct: 10 }]);

    // Siklus berikutnya mulai bersih.
    const at12 = computeLoyaltyState({ completedCount: 12, config: ENABLED_CONFIG });
    expect(at12.currentCycle).toBe(2);
    expect(at12.lapsedMilestones).toEqual([]);

    // milestones selalu terurut walau config tidak urut.
    const unsorted = computeLoyaltyState({
      completedCount: 0,
      config: {
        ...ENABLED_CONFIG,
        milestones: [
          { treatmentNumber: 12, discountPct: 30 },
          { treatmentNumber: 4, discountPct: 10 },
          { treatmentNumber: 8, discountPct: 20 },
        ],
      },
    });
    expect(unsorted.milestones.map((m) => m.treatmentNumber)).toEqual([4, 8, 12]);
  });

  it('[AG] decideLoyaltyApplication: loyalty menang atas manual yang lebih kecil / tanpa manual', () => {
    const nd = (discountPct: number, redemptionType: 'milestone' | 'birthday'): LoyaltyNextDiscount => ({
      discountPct,
      redemptionType,
      childId: null,
      childName: null,
      reason: 'uji',
    });

    const applied = decideLoyaltyApplication({
      nextDiscount: nd(30, 'birthday'),
      treatmentSubtotalRp: 185000,
      config: ENABLED_CONFIG,
    });
    expect(applied).toEqual({
      apply: true,
      discountPct: 30,
      discountAmount: 55500,
      redemptionType: 'birthday',
      reason: 'applied',
    });

    const appliedVsSmallManual = decideLoyaltyApplication({
      nextDiscount: nd(30, 'birthday'),
      treatmentSubtotalRp: 200000,
      manualDiscountAmount: 10000,
    });
    expect(appliedVsSmallManual.apply).toBe(true);
    expect(appliedVsSmallManual.discountAmount).toBe(60000);

    const negativeManual = decideLoyaltyApplication({
      nextDiscount: nd(10, 'milestone'),
      treatmentSubtotalRp: 100000,
      manualDiscountAmount: -5000,
    });
    expect(negativeManual.apply).toBe(true);
    expect(negativeManual.discountAmount).toBe(10000);
  });

  it('[AG] decideLoyaltyApplication: manual menang, termasuk seri (tie) -> voucher tidak dikonsumsi', () => {
    const nd: LoyaltyNextDiscount = {
      discountPct: 10,
      redemptionType: 'milestone',
      childId: null,
      childName: null,
      reason: 'uji',
    };

    const manualWins = decideLoyaltyApplication({
      nextDiscount: nd,
      treatmentSubtotalRp: 200000, // loyalty 20000
      manualDiscountAmount: 25000,
    });
    expect(manualWins.apply).toBe(false);
    expect(manualWins.reason).toBe('manual_discount_wins');
    expect(manualWins.discountAmount).toBe(0);
    expect(manualWins.discountPct).toBe(10);
    expect(manualWins.redemptionType).toBe('milestone');

    const tie = decideLoyaltyApplication({
      nextDiscount: nd,
      treatmentSubtotalRp: 200000, // loyalty 20000 == manual 20000
      manualDiscountAmount: 20000,
    });
    expect(tie.apply).toBe(false);
    expect(tie.reason).toBe('manual_discount_wins');
    expect(tie.discountAmount).toBe(0);
  });

  it('[AG] decideLoyaltyApplication: subtotal 0 -> zero_amount; tanpa nextDiscount -> no_eligible_discount', () => {
    const nd: LoyaltyNextDiscount = {
      discountPct: 30,
      redemptionType: 'birthday',
      childId: 'c1',
      childName: 'Adek',
      reason: 'uji',
    };

    const zero = decideLoyaltyApplication({ nextDiscount: nd, treatmentSubtotalRp: 0 });
    expect(zero.apply).toBe(false);
    expect(zero.reason).toBe('zero_amount');
    expect(zero.discountAmount).toBe(0);

    const zeroVsManual = decideLoyaltyApplication({
      nextDiscount: nd,
      treatmentSubtotalRp: 0,
      manualDiscountAmount: 50000,
    });
    expect(zeroVsManual.reason).toBe('zero_amount');

    const negativeSubtotal = decideLoyaltyApplication({ nextDiscount: nd, treatmentSubtotalRp: -1000 });
    expect(negativeSubtotal.reason).toBe('zero_amount');

    const none = decideLoyaltyApplication({ nextDiscount: null, treatmentSubtotalRp: 200000 });
    expect(none).toEqual({
      apply: false,
      discountPct: 0,
      discountAmount: 0,
      redemptionType: null,
      reason: 'no_eligible_discount',
    });

    const noneZeroSubtotal = decideLoyaltyApplication({ nextDiscount: null, treatmentSubtotalRp: 0 });
    expect(noneZeroSubtotal.reason).toBe('no_eligible_discount');
  });
});
