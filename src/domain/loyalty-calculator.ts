import { DEFAULT_LOYALTY_SETTINGS, type LoyaltySettings } from '../config/tenant-settings.config';
import { normalizePhoneID } from '../utils/phone-normalizer';
import { getWibNow } from '../utils/wib-time';

export interface LoyaltyChildInput {
  id: string;
  name: string;
  birthDate: Date | null;
}

export interface LoyaltyRedemptionInput {
  cycleNumber: number;
  treatmentNumber: number;
  discountPct: number;
  redemptionType: 'milestone' | 'birthday' | string;
  status: 'PENDING' | 'CONFIRMED' | 'VOIDED' | string;
}

export interface ComputeLoyaltyInput {
  completedCount: number;
  offset?: number;
  redemptions?: LoyaltyRedemptionInput[];
  children?: LoyaltyChildInput[];
  now?: Date;
  /**
   * Bulan acuan kelayakan ulang tahun (mis. bulan booking_date).
   * Bila !== undefined, nilai ini yang dipakai (termasuk null = tidak ada
   * bulan acuan -> ulang tahun tidak eligible, milestone tetap jalan).
   * Bila undefined, fallback ke `now ?? new Date()`.
   */
  referenceDate?: Date | null;
  config?: LoyaltySettings;
}

export interface LoyaltyNextDiscount {
  discountPct: number;
  redemptionType: 'milestone' | 'birthday';
  childId: string | null;
  childName: string | null;
  reason: string;
}

export interface LoyaltyRoadmapStep {
  stepNumber: number;
  status: 'completed' | 'next' | 'upcoming';
  isMilestone: boolean;
  discountPct: number | null;
  redeemedPct: number | null;
  redeemedType: 'milestone' | 'birthday' | null;
}

export interface LoyaltyState {
  enabled: boolean;
  totalCompletedCount: number;
  offset: number;
  currentPosition: number;
  cycleLength: number;
  currentCycle: number;
  completedInCycle: number;
  nextTreatmentNumber: number;
  remainingPool: number[];
  milestones: Array<{ treatmentNumber: number; discountPct: number }>;
  lapsedMilestones: Array<{ treatmentNumber: number; discountPct: number }>;
  usedInCycle: Array<{ treatmentNumber: number; discountPct: number; redemptionType: string }>;
  birthdayEligible: boolean;
  birthdayChildName: string | null;
  birthdayDisplay: string;
  nextDiscount: LoyaltyNextDiscount | null;
  roadmap: LoyaltyRoadmapStep[];
}

const MONTH_NAMES_ID = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
];

/**
 * [AG] Normalisasi nomor HP untuk URL & lookup loyalty publik.
 * Mengembalikan null jika input tidak menghasilkan nomor HP Indonesia yang valid.
 */
export function normalizeLoyaltyPhone(rawPhone: string | null | undefined): string | null {
  if (!rawPhone || typeof rawPhone !== 'string') return null;
  const cleaned = rawPhone.replace(/[^\d+]/g, '');
  if (!cleaned) return null;
  const normalized = normalizePhoneID(cleaned);
  if (!/^62\d{8,14}$/.test(normalized)) return null;
  return normalized;
}

/**
 * [AG] Menghitung nominal potongan Rp (dibulatkan) khusus dari subtotal treatment.
 * Ongkir tidak pernah dipotong oleh diskon loyalty.
 */
export function calculateLoyaltyDiscountAmount(
  treatmentSubtotalRp: number,
  discountPct: number
): number {
  if (!Number.isFinite(treatmentSubtotalRp) || treatmentSubtotalRp <= 0) return 0;
  if (!Number.isFinite(discountPct) || discountPct <= 0) return 0;
  const clampedPct = Math.min(100, Math.max(0, discountPct));
  return Math.round((Math.round(treatmentSubtotalRp) * clampedPct) / 100);
}

export interface DecideLoyaltyApplicationInput {
  nextDiscount: LoyaltyNextDiscount | null;
  treatmentSubtotalRp: number;
  manualDiscountAmount?: number;
  config?: LoyaltySettings;
}

export interface LoyaltyApplicationDecision {
  apply: boolean;
  discountPct: number;
  discountAmount: number;
  redemptionType: 'milestone' | 'birthday' | null;
  reason: 'applied' | 'no_eligible_discount' | 'manual_discount_wins' | 'zero_amount';
}

/**
 * [AG] Keputusan murni max(manual, loyalty) tanpa dobel hitung.
 * Loyalty hanya diterapkan bila nominalnya positif DAN melebihi diskon
 * manual; seri (tie) dimenangkan manual sehingga voucher tidak dikonsumsi.
 * Bila tidak diterapkan, discountAmount = 0 (voucher tidak terpakai).
 */
export function decideLoyaltyApplication(
  input: DecideLoyaltyApplicationInput
): LoyaltyApplicationDecision {
  const rawManual = input.manualDiscountAmount ?? 0;
  const manualDiscountAmount = Number.isFinite(rawManual) ? Math.max(0, rawManual) : 0;

  if (!input.nextDiscount) {
    return {
      apply: false,
      discountPct: 0,
      discountAmount: 0,
      redemptionType: null,
      reason: 'no_eligible_discount',
    };
  }

  const discountPct = Number.isFinite(input.nextDiscount.discountPct)
    ? input.nextDiscount.discountPct
    : 0;
  const redemptionType = input.nextDiscount.redemptionType;
  const loyaltyAmount = calculateLoyaltyDiscountAmount(input.treatmentSubtotalRp, discountPct);

  if (loyaltyAmount <= 0) {
    return { apply: false, discountPct, discountAmount: 0, redemptionType, reason: 'zero_amount' };
  }
  if (loyaltyAmount <= manualDiscountAmount) {
    return {
      apply: false,
      discountPct,
      discountAmount: 0,
      redemptionType,
      reason: 'manual_discount_wins',
    };
  }
  return {
    apply: true,
    discountPct,
    discountAmount: loyaltyAmount,
    redemptionType,
    reason: 'applied',
  };
}

/**
 * [AG] Kalkulator domain murni Loyalty Program.
 * - 1 reservasi `completed` = 1 poin treatment.
 * - Siklus berulang per `cycleLength` (default 12).
 * - Pool voucher siklus dari config.milestones: bila diskon ulang tahun
 *   mengambil slot milestone, pct natural slot itu pindah ke milestone
 *   terakhir siklus (milestone di antaranya tetap natural); bila diambil di
 *   treatment non-milestone, sisa pool dialokasikan rata-kanan.
 */
export function computeLoyaltyState(input: ComputeLoyaltyInput): LoyaltyState {
  const config = input.config ?? DEFAULT_LOYALTY_SETTINGS;
  const cycleLength = Math.max(1, Math.round(config.cycleLength || 12));
  const completedCount = Math.max(0, Math.round(input.completedCount || 0));
  const offset = Math.round(input.offset || 0);
  const currentPosition = Math.max(0, completedCount + offset);

  const currentCycle = Math.floor(currentPosition / cycleLength) + 1;
  const completedInCycle = currentPosition % cycleLength;
  const nextTreatmentNumber = completedInCycle + 1;

  const sortedMilestones = [...config.milestones].sort(
    (a, b) => a.treatmentNumber - b.treatmentNumber
  );
  const milestoneMap = new Map<number, number>(
    sortedMilestones.map((m) => [m.treatmentNumber, m.discountPct])
  );

  // Pool dasar diurutkan naik [10, 20, 30] agar aturan geser selalu mengambil yang terkecil tersisa
  const remainingPool = sortedMilestones
    .map((m) => m.discountPct)
    .sort((a, b) => a - b);

  const activeInCycle = (input.redemptions ?? []).filter((r) => {
    const status = String(r.status ?? '').trim().toUpperCase();
    return r.cycleNumber === currentCycle && (status === 'PENDING' || status === 'CONFIRMED');
  });

  const usedInCycle: Array<{ treatmentNumber: number; discountPct: number; redemptionType: string }> = [];
  const redeemedStepNumbers = new Set<number>();
  for (const r of activeInCycle) {
    redeemedStepNumbers.add(r.treatmentNumber);
    usedInCycle.push({
      treatmentNumber: r.treatmentNumber,
      discountPct: r.discountPct,
      redemptionType: r.redemptionType,
    });
    const idx = remainingPool.indexOf(r.discountPct);
    if (idx !== -1) {
      remainingPool.splice(idx, 1);
    }
  }

  // Milestone yang sudah terlewati (step <= completedInCycle) dianggap jatahnya
  // sudah terpakai/lewat bila jumlah milestone terlewati melebihi jumlah
  // redemption eksplisit (misal histori lama sebelum fitur rilis / offset kartu).
  const passedMilestones = sortedMilestones.filter((m) => m.treatmentNumber <= completedInCycle);
  const explicitCount = activeInCycle.filter((r) => r.treatmentNumber <= completedInCycle).length;
  let implicitToConsume = Math.max(0, passedMilestones.length - explicitCount);
  const lapsedMilestones: Array<{ treatmentNumber: number; discountPct: number }> = [];
  for (const m of passedMilestones) {
    if (implicitToConsume <= 0) break;
    if (!redeemedStepNumbers.has(m.treatmentNumber)) {
      lapsedMilestones.push({ treatmentNumber: m.treatmentNumber, discountPct: m.discountPct });
      const idx = remainingPool.indexOf(m.discountPct);
      if (idx !== -1) {
        remainingPool.splice(idx, 1);
      }
      implicitToConsume--;
    }
  }

  // Evaluasi ulang tahun anak berdasarkan bulan WIB dari bulan acuan
  // (referenceDate bila diberikan — null/invalid berarti tidak ada bulan
  // acuan sehingga tidak cocok dengan bulan lahir mana pun).
  let currentWibMonth: number;
  if (input.referenceDate !== undefined) {
    currentWibMonth =
      input.referenceDate instanceof Date && !Number.isNaN(input.referenceDate.getTime())
        ? getWibNow(input.referenceDate).getUTCMonth()
        : -1;
  } else {
    const now = input.now ?? new Date();
    currentWibMonth =
      now instanceof Date && !Number.isNaN(now.getTime()) ? getWibNow(now).getUTCMonth() : -1;
  }

  const children = input.children ?? [];
  const childrenWithBirthDate = children.filter(
    (c): c is LoyaltyChildInput & { birthDate: Date } => c.birthDate instanceof Date && !Number.isNaN(c.birthDate.getTime())
  );

  let birthdayDisplay = '-';
  let matchedBirthdayChild: (LoyaltyChildInput & { birthDate: Date }) | null = null;

  if (childrenWithBirthDate.length > 0) {
    matchedBirthdayChild =
      childrenWithBirthDate.find((c) => getWibNow(c.birthDate).getUTCMonth() === currentWibMonth) ?? null;

    if (matchedBirthdayChild) {
      const mName = MONTH_NAMES_ID[getWibNow(matchedBirthdayChild.birthDate).getUTCMonth()];
      birthdayDisplay = `Bulan Ulang Tahun (${mName})`;
    } else {
      const months = Array.from(
        new Set(childrenWithBirthDate.map((c) => MONTH_NAMES_ID[getWibNow(c.birthDate).getUTCMonth()]))
      );
      birthdayDisplay = months.join(', ');
    }
  }

  const birthdayPoolHasPct = remainingPool.includes(config.birthdayDiscountPct);
  const birthdayEligible =
    matchedBirthdayChild !== null &&
    nextTreatmentNumber >= config.birthdayMinTreatmentCount &&
    birthdayPoolHasPct;

  // Hitung milestone mendatang yang belum lewat (step >= nextTreatmentNumber)
  const upcomingMilestoneSteps = sortedMilestones
    .filter((m) => m.treatmentNumber >= nextTreatmentNumber)
    .map((m) => m.treatmentNumber);

  // Alokasi pool ke milestone mendatang.
  // Default: rata-kanan (align-to-end) ke upcomingMilestoneSteps.
  // Contoh existing: ultah diambil di treatment non-milestone -> sisa pool
  // terakhir ditempatkan di milestone terakhir, milestone sebelumnya kosong.
  // Kasus tukar-tempat (keputusan owner): bila diskon ulang tahun mengambil
  // slot milestone (saat ini eligible di step milestone, atau sudah tercatat
  // sebagai redemption birthday pada step milestone di siklus ini), pct
  // natural slot yang tergantikan dipindahkan ke milestone TERAKHIR siklus;
  // milestone di antaranya mempertahankan pct naturalnya. Sepenuhnya
  // terparameterisasi dari config.milestones.
  const poolForMilestones = birthdayEligible
    ? remainingPool.filter((pct, idx) => idx !== remainingPool.indexOf(config.birthdayDiscountPct))
    : [...remainingPool];
  const assignedMilestonePct = new Map<number, number>();

  const historicalBirthdayMilestone =
    [...activeInCycle]
      .filter(
        (r) =>
          String(r.redemptionType ?? '').trim().toLowerCase() === 'birthday' &&
          milestoneMap.has(r.treatmentNumber)
      )
      .sort((a, b) => a.treatmentNumber - b.treatmentNumber)[0] ?? null;
  const currentBirthdayMilestoneStep =
    birthdayEligible && milestoneMap.has(nextTreatmentNumber) ? nextTreatmentNumber : null;
  const swapDisplacedStep =
    currentBirthdayMilestoneStep ?? historicalBirthdayMilestone?.treatmentNumber ?? null;

  if (swapDisplacedStep !== null && sortedMilestones.length > 0) {
    const displacedPct = milestoneMap.get(swapDisplacedStep)!;
    const lastMilestoneStep = sortedMilestones[sortedMilestones.length - 1].treatmentNumber;
    const unassignedPool = [...poolForMilestones];
    const takeFromPool = (pct: number): boolean => {
      const idx = unassignedPool.indexOf(pct);
      if (idx === -1) return false;
      unassignedPool.splice(idx, 1);
      return true;
    };

    // Milestone di antara slot tergantikan dan milestone terakhir: natural.
    for (const step of upcomingMilestoneSteps) {
      if (step === swapDisplacedStep || step === lastMilestoneStep) continue;
      const naturalPct = milestoneMap.get(step);
      if (naturalPct !== undefined && takeFromPool(naturalPct)) {
        assignedMilestonePct.set(step, naturalPct);
      }
    }
    // Pct slot tergantikan menempati milestone terakhir siklus.
    if (
      lastMilestoneStep !== swapDisplacedStep &&
      upcomingMilestoneSteps.includes(lastMilestoneStep) &&
      takeFromPool(displacedPct)
    ) {
      assignedMilestonePct.set(lastMilestoneStep, displacedPct);
    }
    // Sisa pool (mis. ledger lama yang tidak mengikuti pola tukar-tempat)
    // tetap dialokasikan rata-kanan ke step yang belum terisi dan belum
    // ter-redemption, agar voucher tersisa tidak hilang dari roadmap.
    if (unassignedPool.length > 0) {
      const eligibleSteps = upcomingMilestoneSteps.filter(
        (step) =>
          step !== currentBirthdayMilestoneStep &&
          !redeemedStepNumbers.has(step) &&
          !assignedMilestonePct.has(step)
      );
      const startIdx = Math.max(0, eligibleSteps.length - unassignedPool.length);
      for (let i = 0; i < unassignedPool.length && startIdx + i < eligibleSteps.length; i++) {
        assignedMilestonePct.set(eligibleSteps[startIdx + i], unassignedPool[i]);
      }
    }
  } else {
    const startMilestoneIdx = Math.max(0, upcomingMilestoneSteps.length - poolForMilestones.length);
    for (let i = 0; i < poolForMilestones.length && startMilestoneIdx + i < upcomingMilestoneSteps.length; i++) {
      assignedMilestonePct.set(upcomingMilestoneSteps[startMilestoneIdx + i], poolForMilestones[i]);
    }
  }

  let nextDiscount: LoyaltyNextDiscount | null = null;
  if (birthdayEligible && matchedBirthdayChild) {
    nextDiscount = {
      discountPct: config.birthdayDiscountPct,
      redemptionType: 'birthday',
      childId: matchedBirthdayChild.id,
      childName: matchedBirthdayChild.name,
      reason: `Diskon Ulang Tahun Anak (${matchedBirthdayChild.name})`,
    };
  } else if (milestoneMap.has(nextTreatmentNumber) && assignedMilestonePct.has(nextTreatmentNumber)) {
    const pct = assignedMilestonePct.get(nextTreatmentNumber)!;
    nextDiscount = {
      discountPct: pct,
      redemptionType: 'milestone',
      childId: null,
      childName: null,
      reason: `Milestone Treatment ke-${nextTreatmentNumber}`,
    };
  }

  const redeemedByStep = new Map<number, LoyaltyRedemptionInput>();
  for (const r of activeInCycle) {
    if (!redeemedByStep.has(r.treatmentNumber)) {
      redeemedByStep.set(r.treatmentNumber, r);
    }
  }

  const roadmap: LoyaltyRoadmapStep[] = [];
  for (let step = 1; step <= cycleLength; step++) {
    const isMilestone = milestoneMap.has(step);
    const status: LoyaltyRoadmapStep['status'] =
      step <= completedInCycle ? 'completed' : step === nextTreatmentNumber ? 'next' : 'upcoming';
    const redeemed = redeemedByStep.get(step);

    let projectedPct: number | null = null;
    if (isMilestone) {
      if (redeemed) {
        projectedPct = redeemed.discountPct;
      } else if (status === 'completed') {
        projectedPct = milestoneMap.get(step) ?? null;
      } else if (status === 'next' && birthdayEligible) {
        projectedPct = config.birthdayDiscountPct;
      } else if (assignedMilestonePct.has(step)) {
        projectedPct = assignedMilestonePct.get(step) ?? null;
      }
    }

    roadmap.push({
      stepNumber: step,
      status,
      isMilestone,
      discountPct: projectedPct,
      redeemedPct: redeemed ? redeemed.discountPct : null,
      redeemedType: redeemed
        ? redeemed.redemptionType === 'birthday'
          ? 'birthday'
          : 'milestone'
        : null,
    });
  }

  return {
    enabled: config.enabled,
    totalCompletedCount: completedCount,
    offset,
    currentPosition,
    cycleLength,
    currentCycle,
    completedInCycle,
    nextTreatmentNumber,
    remainingPool,
    milestones: sortedMilestones.map((m) => ({
      treatmentNumber: m.treatmentNumber,
      discountPct: m.discountPct,
    })),
    lapsedMilestones,
    usedInCycle,
    birthdayEligible,
    birthdayChildName: matchedBirthdayChild?.name ?? null,
    birthdayDisplay,
    nextDiscount,
    roadmap,
  };
}
