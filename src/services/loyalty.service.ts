import { prisma } from '../db/client';
import { DEFAULT_TENANT_ID } from '../config/tenant';
import { getBrandIdentityAsync } from '../config/brand';
import { getLoyaltySettings, type LoyaltySettings } from '../config/tenant-settings.config';
import {
  calculateLoyaltyDiscountAmount,
  computeLoyaltyState,
  decideLoyaltyApplication,
  normalizeLoyaltyPhone,
  type LoyaltyState,
} from '../domain/loyalty-calculator';
import { formatWibTime } from '../utils/wib-time';
import { computeCurrentAge } from '../utils/age-calculator';
import { selectGuidanceArticles, type SelectedGuidanceArticle } from '../domain/loyalty-guidance';
import { fetchPublishedGuidanceArticles } from './loyalty-guidance.service';

export interface LoyaltyHistoryItem {
  id: string;
  dateIso: string;
  dateLabel: string;
  treatmentName: string;
  loyaltyDiscountPct: number | null;
  loyaltyRedemptionType: string | null;
}

export interface AdminLoyaltySummary {
  customerId: string;
  phone: string;
  customerName: string | null;
  state: LoyaltyState;
  history: LoyaltyHistoryItem[];
  notes: string | null;
  trackingPath: string;
  referenceDateBasis?: 'upcoming_booking' | 'explicit_booking_date' | 'current_month';
}

export interface PublicLoyaltyPayload {
  customerGreeting: string;
  clinicName: string;
  clinicLogoUrl: string | null;
  clinicWhatsappPhone: string | null;
  children: Array<{
    name: string;
    ageLabel: string;
  }>;
  guidanceArticles: SelectedGuidanceArticle[];
  state: LoyaltyState;
  upcomingReservation: {
    treatmentName: string;
    dateTimeLabel: string;
    statusLabel: string;
    staffName: string | null;
  } | null;
  history: Array<{
    dateLabel: string;
    treatmentName: string;
    staffName: string | null;
    loyaltyDiscountPct: number | null;
    loyaltyRedemptionType: string | null;
  }>;
  referenceDateBasis?: 'upcoming_booking' | 'explicit_booking_date' | 'current_month';
}

export type PublicLoyaltyResult =
  | { ok: true; data: PublicLoyaltyPayload }
  | { ok: false; code: 'INVALID_PHONE' | 'NOT_FOUND' | 'DISABLED' | 'DB_UNAVAILABLE'; message: string };

export interface OfflineSlotInput {
  discountPct: number;
  treatmentNumber?: number;
  redemptionType?: 'milestone' | 'birthday';
}

/** [AG] Fase 2: input baseline tidak valid -> HTTP 400 (validasi terhadap config tenant). */
export class LoyaltyInputError extends Error {
  public readonly statusCode = 400;
  public readonly code = 'LOYALTY_INPUT_INVALID';
  constructor(message: string) {
    super(message);
    this.name = 'LoyaltyInputError';
  }
}

export interface ApplyAutoLoyaltyParams {
  tenantId: string;
  reservationId: string;
  manualDiscountAmount?: number | null;
  existingDiscountAmountBeforeUpdate?: number | null; // nilai SEBELUM mutasi route/core (evaluasi legacy)
  recomputePending?: boolean;
  trigger?: string;
}

export interface ApplyAutoLoyaltyResult {
  applied: boolean;
  reason: string;
  discountPct?: number;
  discountAmount?: number;
  redemptionType?: 'milestone' | 'birthday' | null;
  reservation?: any;
}

/** [AG] Fase 2: basis manual max(manual,loyalty): param -> pre_loyalty -> legacy(0) -> discount_amount. */
function computeManualBaseAmount(reservation: any, manualDiscountAmount?: number | null): number {
  if (manualDiscountAmount !== undefined) { const n = Number(manualDiscountAmount); return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0; }
  if (reservation?.pre_loyalty_discount_amount != null) { const n = Number(reservation.pre_loyalty_discount_amount); return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0; }
  if (reservation?.loyalty_discount_pct != null) return 0;
  const d = Number(reservation?.discount_amount ?? 0);
  return Number.isFinite(d) ? Math.max(0, Math.round(d)) : 0;
}

function purchaseValueOf(reservation: any): number { const n = Number(reservation?.purchase_value ?? 0); return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0; }

function buildActiveClaimKey(tenantId: string, customerId: string, cycleNumber: number, treatmentNumber: number): string {
  // [AG][S-1] Kunci per slot treatment (bukan per pct) agar satu slot hanya punya 1 klaim aktif.
  return `${tenantId}:${customerId}:${cycleNumber}:${treatmentNumber}`;
}

function extractFirstNameGreeting(name: string | null | undefined): string {
  if (!name || !name.trim()) return 'Bunda';
  const cleaned = name.trim().replace(/\s+/g, ' ');
  // Ambil maksimal 2 kata pertama agar tidak mengekspos nama lengkap panjang
  const parts = cleaned.split(' ').slice(0, 2);
  return parts.join(' ');
}

function isDbOfflineError(err: any): boolean {
  const msg = String(err?.message || err || '');
  return (
    msg.includes('Database offline') ||
    msg.includes('Can\'t reach database server') ||
    msg.includes('ECONNREFUSED') ||
    msg.includes('P1001')
  );
}

class LoyaltyService {
  /**
   * [AG] Bangun path tracking publik relatif untuk customer.
   */
  public buildTrackingPath(phone: string, tenantSlug?: string | null): string {
    const normalized = normalizeLoyaltyPhone(phone) || phone.replace(/[^\d]/g, '');
    if (tenantSlug && tenantSlug !== DEFAULT_TENANT_ID) {
      return `/loyalty/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(normalized)}`;
    }
    return `/loyalty/${encodeURIComponent(normalized)}`;
  }

  /** [AG][S-5] Acuan bulan tampilan: booking mendatang terdekat, else null (= now). */
  private async resolveUpcomingBookingReferenceDate(tenantId: string, customerId: string): Promise<Date | null> {
    try {
      const row = await prisma.reservation.findFirst({
        where: { tenant_id: tenantId, customer_id: customerId, status: { in: ['pending', 'confirmed', 'en_route', 'hold'] }, booking_date: { gte: new Date() } },
        select: { booking_date: true }, orderBy: [{ booking_date: 'asc' }, { created_at: 'asc' }],
      });
      return (row as any)?.booking_date ?? null;
    } catch { return null; }
  }

  /**
   * [AG] Ambil ringkasan loyalty lengkap untuk Admin Dashboard & AI Tool.
   */
  public async getCustomerLoyaltySummary(
    tenantId: string,
    customerId: string,
    opts?: { referenceDate?: Date | null }
  ): Promise<AdminLoyaltySummary | null> {
    const config = await getLoyaltySettings(tenantId);
    const customer = await prisma.customer.findFirst({
      where: { id: customerId, tenant_id: tenantId, deleted_at: null },
      select: {
        id: true,
        phone: true,
        name: true,
        loyalty_offset: true,
        loyalty_notes: true,
        children: {
          select: { id: true, name: true, birth_date: true },
          orderBy: { created_at: 'asc' },
        },
        loyalty_redemptions: {
          where: { tenant_id: tenantId },
          select: {
            cycle_number: true,
            treatment_number: true,
            discount_pct: true,
            redemption_type: true,
            status: true,
          },
          orderBy: { created_at: 'asc' },
        },
      },
    });
    if (!customer) return null;

    const completedReservations = await prisma.reservation.findMany({
      where: {
        tenant_id: tenantId,
        customer_id: customerId,
        status: 'completed',
        counts_for_loyalty: true,
      },
      select: {
        id: true,
        booking_date: true,
        created_at: true,
        treatment_detail: true,
        treatment_category: true,
        loyalty_discount_pct: true,
        loyalty_redemption_type: true,
      },
      orderBy: [{ booking_date: 'desc' }, { created_at: 'desc' }],
    });

    // [AG][S-5/Fase 6] Acuan bulan tampilan:
    // - referenceDate eksplisit dari form -> 'explicit_booking_date'
    // - auto upcoming booking terdekat -> 'upcoming_booking'
    // - fallback -> 'current_month'
    let upcomingRef: Date | null | undefined;
    let referenceDateBasis: 'upcoming_booking' | 'explicit_booking_date' | 'current_month';
    if (opts?.referenceDate !== undefined) {
      upcomingRef = opts.referenceDate;
      referenceDateBasis = upcomingRef ? 'explicit_booking_date' : 'current_month';
    } else {
      upcomingRef = await this.resolveUpcomingBookingReferenceDate(tenantId, customerId);
      referenceDateBasis = upcomingRef ? 'upcoming_booking' : 'current_month';
    }
    const state = computeLoyaltyState({
      completedCount: completedReservations.length,
      offset: customer.loyalty_offset ?? 0,
      redemptions: (customer.loyalty_redemptions ?? []).map((r) => ({
        cycleNumber: r.cycle_number,
        treatmentNumber: r.treatment_number,
        discountPct: r.discount_pct,
        redemptionType: r.redemption_type,
        status: r.status,
      })),
      children: (customer.children ?? []).map((c) => ({
        id: c.id,
        name: c.name,
        birthDate: c.birth_date ?? null,
      })),
      referenceDate: upcomingRef,
      config,
    });

    const history: LoyaltyHistoryItem[] = completedReservations.map((r) => {
      const dt = r.booking_date ?? r.created_at;
      return {
        id: r.id,
        dateIso: dt.toISOString(),
        dateLabel: dt.toLocaleDateString('id-ID', {
          timeZone: 'Asia/Jakarta',
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        }),
        treatmentName: r.treatment_detail?.trim() || `Treatment ${r.treatment_category}`,
        loyaltyDiscountPct: r.loyalty_discount_pct ?? null,
        loyaltyRedemptionType: r.loyalty_redemption_type ?? null,
      };
    });

    return {
      customerId: customer.id,
      phone: customer.phone,
      customerName: customer.name ?? null,
      state,
      history,
      notes: customer.loyalty_notes ?? null,
      trackingPath: this.buildTrackingPath(customer.phone),
      referenceDateBasis,
    };
  }

  /**
   * [AG] Query publik untuk halaman /loyalty/:phone (minimisasi PII & fail-closed saat DB offline).
   */
  public async getPublicLoyaltyByPhone(
    tenantId: string,
    rawPhone: string
  ): Promise<PublicLoyaltyResult> {
    const normalizedPhone = normalizeLoyaltyPhone(rawPhone);
    if (!normalizedPhone) {
      return { ok: false, code: 'INVALID_PHONE', message: 'Format nomor WhatsApp tidak valid.' };
    }

    let config: LoyaltySettings;
    try {
      config = await getLoyaltySettings(tenantId);
    } catch {
      return {
        ok: false,
        code: 'DB_UNAVAILABLE',
        message: 'Data sedang tidak tersedia, silakan coba beberapa saat lagi.',
      };
    }

    if (!config.enabled) {
      return {
        ok: false,
        code: 'DISABLED',
        message: 'Program loyalty sedang tidak aktif untuk klinik ini.',
      };
    }

    try {
      const customer = await prisma.customer.findFirst({
        where: {
          tenant_id: tenantId,
          phone: normalizedPhone,
          deleted_at: null,
          is_internal_staff: false,
        },
        select: {
          id: true,
          name: true,
          loyalty_offset: true,
          children: {
            select: {
              id: true,
              name: true,
              birth_date: true,
              raw_age_text: true,
              age_months_at_registration: true,
              created_at: true,
            },
            orderBy: { created_at: 'asc' },
          },
          loyalty_redemptions: {
            where: { tenant_id: tenantId },
            select: {
              cycle_number: true,
              treatment_number: true,
              discount_pct: true,
              redemption_type: true,
              status: true,
            },
          },
        },
      });

      if (!customer) {
        return {
          ok: false,
          code: 'NOT_FOUND',
          message: 'Nomor WhatsApp belum terdaftar di riwayat treatment kami.',
        };
      }

      const completedCount = await prisma.reservation.count({
        where: {
          tenant_id: tenantId,
          customer_id: customer.id,
          status: 'completed',
          counts_for_loyalty: true,
        },
      });

      const completedReservations = await prisma.reservation.findMany({
        where: {
          tenant_id: tenantId,
          customer_id: customer.id,
          status: 'completed',
          counts_for_loyalty: true,
        },
        select: {
          booking_date: true,
          created_at: true,
          treatment_detail: true,
          treatment_category: true,
          mom_stage: true,
          loyalty_discount_pct: true,
          loyalty_redemption_type: true,
          assigned_staff: { select: { name: true } },
        },
        orderBy: [{ booking_date: 'desc' }, { created_at: 'desc' }],
        take: 50,
      });

      const upcomingRow = await prisma.reservation.findFirst({
        where: {
          tenant_id: tenantId,
          customer_id: customer.id,
          status: { in: ['confirmed', 'en_route', 'pending', 'hold'] },
          booking_date: { gte: new Date() },
        },
        select: {
          booking_date: true,
          status: true,
          treatment_detail: true,
          treatment_category: true,
          mom_stage: true,
          assigned_staff: { select: { name: true } },
        },
        orderBy: [{ booking_date: 'asc' }, { created_at: 'asc' }],
      }).catch(() => null);

      // [AG][S-5] Acuan bulan tampilan publik: booking mendatang terdekat bila ada, else bulan saat ini.
      const referenceDate = upcomingRow?.booking_date ?? null;
      const referenceDateBasis: 'upcoming_booking' | 'current_month' = referenceDate ? 'upcoming_booking' : 'current_month';

      const state = computeLoyaltyState({
        completedCount,
        offset: customer.loyalty_offset ?? 0,
        redemptions: (customer.loyalty_redemptions ?? []).map((r) => ({
          cycleNumber: r.cycle_number,
          treatmentNumber: r.treatment_number,
          discountPct: r.discount_pct,
          redemptionType: r.redemption_type,
          status: r.status,
        })),
        children: (customer.children ?? []).map((c) => ({
          id: c.id,
          name: c.name,
          birthDate: c.birth_date ?? null,
        })),
        referenceDate,
        config,
      });

      const brand = await getBrandIdentityAsync(tenantId).catch(() => ({ businessName: 'Klinik' } as any));
      const tenantRow = await (prisma as any).tenant
        ?.findUnique?.({
          where: { id: tenantId },
          select: { phone_number: true, name: true },
        })
        .catch(() => null);

      const cleanTreatmentName = (detail?: string | null, category?: string | null) => {
        const rawName = detail?.trim() || `Treatment ${category || 'Homecare'}`;
        const withoutDuration = rawName
          .replace(/\s*\[Total\s*\d+m.*?\]/gi, '')
          .replace(/\s*\[\s*\d+\s*m(?:\s*Addon)?\s*\]/gi, '')
          .replace(/\s*\(\s*\d+\s*(?:menit|mins?|m)\s*\)/gi, '')
          .trim();
        const cleanedSegments = withoutDuration
          .split(/\s+\+\s+/)
          .map((seg) => {
            // Buang potongan nama anak tak tertutup seperti " (Kaysan" / " (keysha"
            let s = seg.replace(/\s*\([A-Za-z]{2,20}$/, '').trim();
            // Tutup kurung yang terpotong pada label multi-kata seperti "(Terapi Bapil / Kembung" atau "(Add-on"
            const openCount = (s.match(/\(/g) || []).length;
            const closeCount = (s.match(/\)/g) || []).length;
            if (openCount > closeCount) {
              s = s + ')'.repeat(openCount - closeCount);
            }
            return s;
          })
          .filter((seg) => seg.length > 0 && seg !== '-');
        return cleanedSegments.join(' + ') || rawName;
      };

      const upcomingReservation = upcomingRow
        ? {
            treatmentName: cleanTreatmentName(upcomingRow.treatment_detail, upcomingRow.treatment_category),
            dateTimeLabel: upcomingRow.booking_date
              ? `${upcomingRow.booking_date.toLocaleDateString('id-ID', {
                  timeZone: 'Asia/Jakarta',
                  weekday: 'short',
                  day: 'numeric',
                  month: 'short',
                  year: 'numeric',
                })} • ${formatWibTime(upcomingRow.booking_date)} WIB`
              : 'Menunggu konfirmasi jadwal',
            statusLabel:
              upcomingRow.status === 'en_route'
                ? 'Bidan Sedang OTW'
                : upcomingRow.status === 'confirmed'
                  ? 'Terkonfirmasi'
                  : 'Menunggu Konfirmasi',
            staffName: upcomingRow.assigned_staff?.name?.trim() || null,
          }
        : null;

      const mappedChildren = (customer.children ?? []).map((c: any) => {
        const age = computeCurrentAge({
          birthDate: c.birth_date ?? null,
          rawAgeText: c.raw_age_text ?? null,
          ageMonthsAtRegistration: c.age_months_at_registration ?? null,
          registeredAt: c.created_at ?? undefined,
        });
        return {
          name: c.name || '-',
          ageLabel: age || '-',
          birthDate: c.birth_date ?? null,
          ageMonthsAtRegistration: c.age_months_at_registration ?? null,
          rawAgeText: c.raw_age_text ?? null,
          registeredAt: c.created_at ?? null,
        };
      });

      const latestMomStage =
        (upcomingRow as any)?.mom_stage ??
        completedReservations.find((r: any) => r.mom_stage)?.mom_stage ??
        null;

      let guidanceArticles: SelectedGuidanceArticle[] = [];
      if (config.guidanceEnabled !== false) {
        const rawArticles = await fetchPublishedGuidanceArticles({
          cmsBaseUrl: config.guidanceCmsUrl,
          publicBaseUrl: config.guidancePublicBaseUrl,
        });
        guidanceArticles = selectGuidanceArticles({
          articles: rawArticles,
          children: mappedChildren,
          momStage: latestMomStage,
          maxArticles: config.guidanceMaxArticles ?? 2,
          publicBaseUrl: config.guidancePublicBaseUrl || undefined,
        });
      }

      return {
        ok: true,
        data: {
          customerGreeting: extractFirstNameGreeting(customer.name),
          clinicName: brand?.businessName || tenantRow?.name || 'Klinik',
          clinicLogoUrl: brand?.logoUrl || '/assets/kala-logo.svg',
          clinicWhatsappPhone: tenantRow?.phone_number ? normalizeLoyaltyPhone(tenantRow.phone_number) : null,
          children: mappedChildren.map((c) => ({ name: c.name, ageLabel: c.ageLabel })),
          guidanceArticles,
          state,
          upcomingReservation,
          history: completedReservations.map((r) => {
            const dt = r.booking_date ?? r.created_at;
            return {
              dateLabel: dt.toLocaleDateString('id-ID', {
                timeZone: 'Asia/Jakarta',
                day: 'numeric',
                month: 'short',
                year: 'numeric',
              }),
              treatmentName: cleanTreatmentName(r.treatment_detail, r.treatment_category),
              staffName: r.assigned_staff?.name?.trim() || null,
              loyaltyDiscountPct: r.loyalty_discount_pct ?? null,
              loyaltyRedemptionType: r.loyalty_redemption_type ?? null,
            };
          }),
          referenceDateBasis,
        },
      };
    } catch (err: any) {
      if (isDbOfflineError(err)) {
        return {
          ok: false,
          code: 'DB_UNAVAILABLE',
          message: 'Data sedang tidak tersedia, silakan coba beberapa saat lagi.',
        };
      }
      throw err;
    }
  }

  /** [AG] Fase 2: catat milestone terlewat sebagai LAPSED idempoten (kunci lapse:{tenant}:{customer}:{cycle}:{treatment}). */
  public async recordLapsedMilestones(tx: any, tenantId: string, customerId: string, state: LoyaltyState, config?: LoyaltySettings): Promise<void> {
    const cfg = config ?? (await getLoyaltySettings(tenantId));
    for (const m of state.lapsedMilestones ?? []) {
      const activeKey = `lapse:${tenantId}:${customerId}:${state.currentCycle}:${m.treatmentNumber}`;
      if (await tx.loyaltyRedemption.findFirst({ where: { active_claim_key: activeKey } })) continue;
      await tx.loyaltyRedemption.create({ data: { tenant_id: tenantId, customer_id: customerId, reservation_id: null, cycle_number: state.currentCycle, treatment_number: m.treatmentNumber, discount_pct: m.discountPct, discount_amount: 0, redemption_type: 'milestone', source: 'milestone_lapse', status: 'LAPSED', active_claim_key: activeKey, policy_version: cfg.policyVersion ?? 1, child_id: null } });
    }
  }

  /** [AG] Fase 2: inti klaim dalam tx pemanggil (jalur legacy); referenceDate wajib dari booking_date pemanggil. */
  public async claimInTx(
    tx: any,
    params: {
      tenantId: string;
      customerId: string;
      reservationId: string;
      treatmentSubtotalRp: number;
      requestedPct?: number | null;
      requestedType?: 'milestone' | 'birthday' | string | null;
      status?: 'PENDING' | 'CONFIRMED';
      referenceDate?: Date | null;
      config?: LoyaltySettings;
    }
  ): Promise<{
    ok: boolean;
    discountPct: number;
    discountAmount: number;
    redemptionType: 'milestone' | 'birthday';
    error?: string;
  }> {
    const { tenantId, customerId, reservationId, treatmentSubtotalRp } = params;
    const config = params.config ?? (await getLoyaltySettings(tenantId));
    if (!config.enabled) {
      return {
        ok: false,
        discountPct: 0,
        discountAmount: 0,
        redemptionType: 'milestone',
        error: 'Program loyalty tidak aktif untuk tenant ini.',
      };
    }
    {
        // Idempotensi: jika reservasi ini sudah punya klaim aktif, kembalikan saja
        const existingClaim = await tx.loyaltyRedemption.findFirst({
          where: {
            tenant_id: tenantId,
            reservation_id: reservationId,
            status: { in: ['PENDING', 'CONFIRMED'] },
          },
        });
        if (existingClaim) {
          return {
            ok: true,
            discountPct: existingClaim.discount_pct,
            discountAmount: existingClaim.discount_amount,
            redemptionType: existingClaim.redemption_type === 'birthday' ? 'birthday' : 'milestone',
          };
        }

        const customer = await tx.customer.findFirst({
          where: { id: customerId, tenant_id: tenantId, deleted_at: null },
          select: {
            loyalty_offset: true,
            children: { select: { id: true, name: true, birth_date: true, birth_date_source: true } },
            loyalty_redemptions: {
              where: { tenant_id: tenantId, status: { in: ['PENDING', 'CONFIRMED'] } },
              select: {
                cycle_number: true,
                treatment_number: true,
                discount_pct: true,
                redemption_type: true,
                status: true,
              },
            },
          },
        });
        if (!customer) {
          return {
            ok: false,
            discountPct: 0,
            discountAmount: 0,
            redemptionType: 'milestone',
            error: 'Customer tidak ditemukan.',
          };
        }

        const completedCount = await tx.reservation.count({
          where: {
            tenant_id: tenantId,
            customer_id: customerId,
            status: 'completed',
            counts_for_loyalty: true,
            id: { not: reservationId },
          },
        });

        const state = computeLoyaltyState({
          completedCount,
          offset: customer.loyalty_offset ?? 0,
          redemptions: customer.loyalty_redemptions.map((r: any) => ({
            cycleNumber: r.cycle_number,
            treatmentNumber: r.treatment_number,
            discountPct: r.discount_pct,
            redemptionType: r.redemption_type,
            status: r.status,
          })),
          children: customer.children.map((c: any) => ({
            id: c.id,
            name: c.name,
            birthDate: c.birth_date ?? null,
          })),
          referenceDate: params.referenceDate,
          config,
        });

        // [AG] Fase 2: milestone terlewat dicatat LAPSED (idempoten) tanpa kredit retroaktif.
        await this.recordLapsedMilestones(tx, tenantId, customerId, state, config);

        if (!state.nextDiscount) {
          return {
            ok: false,
            discountPct: 0,
            discountAmount: 0,
            redemptionType: 'milestone',
            error: `Treatment ke-${state.nextTreatmentNumber} belum memenuhi syarat diskon loyalty atau voucher siklus ini sudah habis.`,
          };
        }

        if (
          params.requestedPct !== undefined &&
          params.requestedPct !== null &&
          params.requestedPct !== state.nextDiscount.discountPct
        ) {
          return {
            ok: false,
            discountPct: 0,
            discountAmount: 0,
            redemptionType: state.nextDiscount.redemptionType,
            error: `Persentase diskon tidak sesuai hak saat ini (hak aktif: ${state.nextDiscount.discountPct}%).`,
          };
        }

        const discountPct = state.nextDiscount.discountPct;
        const redemptionType = state.nextDiscount.redemptionType;
        const discountAmount = calculateLoyaltyDiscountAmount(treatmentSubtotalRp, discountPct);
        const activeClaimKey = buildActiveClaimKey(
          tenantId,
          customerId,
          state.currentCycle,
          state.nextTreatmentNumber
        );

        await tx.loyaltyRedemption.create({
          data: {
            tenant_id: tenantId,
            customer_id: customerId,
            reservation_id: reservationId,
            cycle_number: state.currentCycle,
            treatment_number: state.nextTreatmentNumber,
            discount_pct: discountPct,
            discount_amount: discountAmount,
            redemption_type: redemptionType,
            source: 'reservation',
            status: params.status ?? 'PENDING',
            active_claim_key: activeClaimKey,
            policy_version: config.policyVersion,
            child_id: state.nextDiscount.childId,
          },
        });

        return {
          ok: true,
          discountPct,
          discountAmount,
          redemptionType,
        };
    }
  }

  /** [AG] Klaim atomik legacy via active_claim_key unik; jalur booking otomatis memakai applyAutoLoyaltyForReservation. */
  public async claimLoyaltyForReservation(params: { tenantId: string; customerId: string; reservationId: string; treatmentSubtotalRp: number; requestedPct?: number | null; requestedType?: 'milestone' | 'birthday' | string | null; status?: 'PENDING' | 'CONFIRMED'; referenceDate?: Date | null; }): Promise<{ ok: boolean; discountPct: number; discountAmount: number; redemptionType: 'milestone' | 'birthday'; error?: string; }> {
    const config = await getLoyaltySettings(params.tenantId);
    if (!config.enabled) return { ok: false, discountPct: 0, discountAmount: 0, redemptionType: 'milestone', error: 'Program loyalty tidak aktif untuk tenant ini.' };
    try {
      return await prisma.$transaction(async (tx) => this.claimInTx(tx, { ...params, config }));
    } catch (err: any) {
      if (err?.code === 'P2002') return { ok: false, discountPct: 0, discountAmount: 0, redemptionType: 'milestone', error: 'Voucher loyalty untuk siklus ini sudah diklaim oleh reservasi lain.' };
      throw err;
    }
  }

  /** [AG] Fase 2: loyalty OTOMATIS per reservasi, max(manual,loyalty) tanpa dobel; P2002 di luar tx tidak menggagalkan booking. */
  public async applyAutoLoyaltyForReservation(
    params: ApplyAutoLoyaltyParams
  ): Promise<ApplyAutoLoyaltyResult> {
    const { tenantId, reservationId } = params;
    const recomputePending = params.recomputePending === true;
    const config = await getLoyaltySettings(tenantId);
    if (!config.enabled) {
      return { applied: false, reason: 'disabled' };
    }

    const reservationSelect = {
      id: true,
      tenant_id: true,
      customer_id: true,
      status: true,
      booking_date: true,
      purchase_value: true,
      discount_amount: true,
      loyalty_discount_pct: true,
      loyalty_redemption_type: true,
      pre_loyalty_discount_amount: true,
      counts_for_loyalty: true,
    } as const;

    const reservation = await prisma.reservation.findFirst({
      where: { id: reservationId, tenant_id: tenantId },
      select: reservationSelect,
    });
    if (!reservation) {
      return { applied: false, reason: 'reservation_missing' };
    }
    if (reservation.status === 'cancelled' || reservation.status === 'rejected') {
      return { applied: false, reason: 'terminal' };
    }

    const customerId = reservation.customer_id;
    const manualBase = computeManualBaseAmount(reservation, params.manualDiscountAmount);
    const purchaseValue = purchaseValueOf(reservation);
    const manualCapped = manualBase > 0 ? Math.min(manualBase, purchaseValue) : null;

    let voidedClaimId: string | null = null;

    // Klaim aktif untuk reservasi ini: idempotensi / recompute deterministik.
    const activeClaim = await (prisma as any).loyaltyRedemption.findFirst({
      where: {
        tenant_id: tenantId,
        reservation_id: reservationId,
        status: { in: ['PENDING', 'CONFIRMED'] },
      },
    });

    if (activeClaim) {
      const claimType: 'milestone' | 'birthday' =
        activeClaim.redemption_type === 'birthday' ? 'birthday' : 'milestone';
      if (activeClaim.status === 'CONFIRMED') {
        // [AG][S-4b] Nominal CONFIRMED dikunci (uang sudah dikonfirmasi). Recompute hanya untuk PENDING.
        return {
          applied: true,
          reason: 'idempotent',
          discountPct: activeClaim.discount_pct,
          discountAmount: activeClaim.discount_amount,
          redemptionType: claimType,
        };
      }
      // PENDING
      const isCompleted = reservation.status === 'completed';
      if (!recomputePending) {
        if (isCompleted) {
          await (prisma as any).loyaltyRedemption.updateMany({
            where: { tenant_id: tenantId, reservation_id: reservationId, status: 'PENDING' },
            data: { status: 'CONFIRMED' },
          });
        }
        return {
          applied: true,
          reason: 'idempotent',
          discountPct: activeClaim.discount_pct,
          discountAmount: activeClaim.discount_amount,
          redemptionType: claimType,
        };
      }

      // [AG][S-4a] PENDING + recomputePending (termasuk completed pada request yang sama
      // dengan perubahan purchase_value): hitung ulang nominal/pct dulu, baru confirm.
      const prelimCustomer = await prisma.customer.findFirst({
        where: { id: customerId, tenant_id: tenantId, deleted_at: null },
        select: {
          loyalty_offset: true,
          children: { select: { id: true, name: true, birth_date: true, birth_date_source: true } },
          loyalty_redemptions: {
            where: { tenant_id: tenantId, status: { in: ['PENDING', 'CONFIRMED'] } },
            select: {
              id: true,
              reservation_id: true,
              cycle_number: true,
              treatment_number: true,
              discount_pct: true,
              redemption_type: true,
              status: true,
            },
          },
        },
      });
      if (prelimCustomer) {
        const prelimCount = await prisma.reservation.count({
          where: {
            tenant_id: tenantId,
            customer_id: customerId,
            status: 'completed',
            counts_for_loyalty: true,
            id: { not: reservationId },
          },
        });
        const prelimState = computeLoyaltyState({
          completedCount: prelimCount,
          offset: prelimCustomer.loyalty_offset ?? 0,
          redemptions: (prelimCustomer.loyalty_redemptions ?? [])
            .filter((r: any) => String(r.id ?? '') !== String(activeClaim.id ?? '') && r.reservation_id !== reservationId)
            .map((r: any) => ({
              cycleNumber: r.cycle_number,
              treatmentNumber: r.treatment_number,
              discountPct: r.discount_pct,
              redemptionType: r.redemption_type,
              status: r.status,
            })),
          children: (prelimCustomer.children ?? []).map((c: any) => ({
            id: c.id,
            name: c.name,
            birthDate: c.birth_date ?? null,
          })),
          referenceDate: reservation.booking_date ?? null,
          config,
        });
        const prelimDecision = decideLoyaltyApplication({
          nextDiscount: prelimState.nextDiscount,
          treatmentSubtotalRp: purchaseValue,
          manualDiscountAmount: manualBase,
          config,
        });
        if (
          prelimDecision.apply &&
          prelimDecision.discountPct === activeClaim.discount_pct &&
          prelimDecision.redemptionType === claimType
        ) {
          // Sama persis: update nominal saja (voucher tidak di-void / dibuat ulang).
          // Bila reservasi sudah completed pada request ini, konfirmasi nominal baru.
          try {
            const updatedReservation = await prisma.$transaction(async (tx: any) => {
              await this.recordLapsedMilestones(tx, tenantId, customerId, prelimState, config);
              await tx.loyaltyRedemption.update({
                where: { id: activeClaim.id },
                data: {
                  discount_amount: prelimDecision.discountAmount,
                  ...(isCompleted ? { status: 'CONFIRMED' } : {}),
                },
              });
              return tx.reservation.update({
                where: { id: reservationId },
                data: {
                  discount_amount: prelimDecision.discountAmount,
                  loyalty_discount_pct: prelimDecision.discountPct,
                  loyalty_redemption_type: prelimDecision.redemptionType,
                  pre_loyalty_discount_amount: manualCapped,
                },
              });
            });
            return {
              applied: true,
              reason: 'applied',
              discountPct: prelimDecision.discountPct,
              discountAmount: prelimDecision.discountAmount,
              redemptionType: prelimDecision.redemptionType,
              reservation: updatedReservation,
            };
          } catch (err: any) {
            if (err?.code === 'P2002') return { applied: false, reason: 'conflict' };
            throw err;
          }
        }

        // Berbeda / tidak diterapkan: VOID klaim lama (append-only, ter-commit)
        // lalu reservasi dikembalikan ke basis manual sebelum hitung ulang utama.
        voidedClaimId = String(activeClaim.id);
        await prisma.$transaction(async (tx: any) => {
          await tx.loyaltyRedemption.update({
            where: { id: activeClaim.id },
            data: {
              status: 'VOIDED',
              active_claim_key: null,
              voided_at: new Date(),
              void_reason: 'auto_reconcile',
            },
          });
          await tx.reservation.update({
            where: { id: reservationId },
            data: {
              discount_amount: manualCapped,
              loyalty_discount_pct: null,
              loyalty_redemption_type: null,
              pre_loyalty_discount_amount: null,
            },
          });
        });
      }
    } else {
      // [AG][Fase 6][K-1/K-2] Legacy = pct ada DAN tidak ada ledger sama sekali (VOIDED/LAPSED pun dihitung).
      if (reservation?.loyalty_discount_pct != null) {
        const anyLedger = await (prisma as any).loyaltyRedemption.findFirst({ where: { tenant_id: tenantId, reservation_id: reservationId }, select: { id: true } });
        if (!anyLedger) {
          if (params.manualDiscountAmount !== undefined) {
            const incomingManual = Math.max(0, Math.round(Number(params.manualDiscountAmount) || 0));
            if (incomingManual !== Math.max(0, Math.round(Number((params.existingDiscountAmountBeforeUpdate !== undefined ? params.existingDiscountAmountBeforeUpdate : reservation?.discount_amount) ?? 0) || 0))) {
              const cappedManual = manualBase > 0 ? Math.min(manualBase, purchaseValue) : null;
              const updatedReservation = await prisma.reservation.update({ where: { id: reservationId }, data: { discount_amount: cappedManual, loyalty_discount_pct: null, loyalty_redemption_type: null, pre_loyalty_discount_amount: null } });
              return { applied: false, reason: 'legacy_manual_override', discountAmount: cappedManual ?? 0, redemptionType: null, reservation: updatedReservation } as ApplyAutoLoyaltyResult;
            }
          }
          return { applied: false, reason: 'legacy_preserved', discountPct: Number(reservation.loyalty_discount_pct), discountAmount: Number(reservation.discount_amount ?? 0), redemptionType: (reservation.loyalty_redemption_type as any) ?? null } as ApplyAutoLoyaltyResult;
        }
      }
    }

    // Transaksi utama: hitung ulang dari DB terkini, catat LAPSED, putuskan, terapkan.
    try {
      return await prisma.$transaction(async (tx: any) => {
        const resTx = await tx.reservation.findFirst({
          where: { id: reservationId, tenant_id: tenantId },
          select: reservationSelect,
        });
        if (!resTx) return { applied: false, reason: 'reservation_missing' } as ApplyAutoLoyaltyResult;
        if (resTx.status === 'cancelled' || resTx.status === 'rejected') {
          return { applied: false, reason: 'terminal' } as ApplyAutoLoyaltyResult;
        }
        const txCustomerId = resTx.customer_id || customerId;
        const txPurchase = purchaseValueOf(resTx);
        const txManualCapped = manualBase > 0 ? Math.min(manualBase, txPurchase) : null;

        const completedCount = await tx.reservation.count({
          where: {
            tenant_id: tenantId,
            customer_id: txCustomerId,
            status: 'completed',
            counts_for_loyalty: true,
            id: { not: reservationId },
          },
        });

        const customer = await tx.customer.findFirst({
          where: { id: txCustomerId, tenant_id: tenantId, deleted_at: null },
          select: {
            loyalty_offset: true,
            children: { select: { id: true, name: true, birth_date: true, birth_date_source: true } },
            loyalty_redemptions: {
              where: { tenant_id: tenantId, status: { in: ['PENDING', 'CONFIRMED'] } },
              select: {
                id: true,
                reservation_id: true,
                cycle_number: true,
                treatment_number: true,
                discount_pct: true,
                redemption_type: true,
                status: true,
              },
            },
          },
        });
        if (!customer) {
          return { applied: false, reason: 'customer_missing' } as ApplyAutoLoyaltyResult;
        }

        const state = computeLoyaltyState({
          completedCount,
          offset: customer.loyalty_offset ?? 0,
          redemptions: (customer.loyalty_redemptions ?? []).map((r: any) => ({
            cycleNumber: r.cycle_number,
            treatmentNumber: r.treatment_number,
            discountPct: r.discount_pct,
            redemptionType: r.redemption_type,
            status: r.status,
          })),
          children: (customer.children ?? []).map((c: any) => ({
            id: c.id,
            name: c.name,
            birthDate: c.birth_date ?? null,
          })),
          referenceDate: resTx.booking_date ?? null,
          config,
        });

        await this.recordLapsedMilestones(tx, tenantId, txCustomerId, state, config);

        const decision = decideLoyaltyApplication({
          nextDiscount: state.nextDiscount,
          treatmentSubtotalRp: txPurchase,
          manualDiscountAmount: manualBase,
          config,
        });

        if (!decision.apply) {
          const updatedReservation = await tx.reservation.update({
            where: { id: reservationId },
            data: {
              discount_amount: txManualCapped,
              loyalty_discount_pct: null,
              loyalty_redemption_type: null,
              pre_loyalty_discount_amount: null,
            },
          });
          return {
            applied: false,
            reason: decision.reason,
            discountPct: decision.discountPct,
            discountAmount: 0,
            redemptionType: decision.redemptionType,
            reservation: updatedReservation,
          } as ApplyAutoLoyaltyResult;
        }

        await tx.loyaltyRedemption.create({
          data: {
            tenant_id: tenantId,
            customer_id: txCustomerId,
            reservation_id: reservationId,
            cycle_number: state.currentCycle,
            treatment_number: state.nextTreatmentNumber,
            discount_pct: decision.discountPct,
            discount_amount: decision.discountAmount,
            redemption_type: decision.redemptionType,
            source: 'reservation',
            status: resTx.status === 'completed' ? 'CONFIRMED' : 'PENDING',
            active_claim_key: buildActiveClaimKey(tenantId, txCustomerId, state.currentCycle, state.nextTreatmentNumber),
            policy_version: config.policyVersion,
            child_id: decision.redemptionType === 'birthday' ? (state.nextDiscount?.childId ?? null) : null,
          },
        });

        const updatedReservation = await tx.reservation.update({
          where: { id: reservationId },
          data: {
            discount_amount: decision.discountAmount,
            loyalty_discount_pct: decision.discountPct,
            loyalty_redemption_type: decision.redemptionType,
            pre_loyalty_discount_amount: txManualCapped,
          },
        });

        return {
          applied: true,
          reason: 'applied',
          discountPct: decision.discountPct,
          discountAmount: decision.discountAmount,
          redemptionType: decision.redemptionType,
          reservation: updatedReservation,
        } as ApplyAutoLoyaltyResult;
      });
    } catch (err: any) {
      if (err?.code === 'P2002') {
        // Booking tidak boleh gagal: bila klaim lama sudah di-void karena
        // recompute, pastikan reservasi kembali ke basis manual + metadata null.
        if (voidedClaimId) {
          await prisma.reservation
            .update({
              where: { id: reservationId },
              data: {
                discount_amount: manualCapped,
                loyalty_discount_pct: null,
                loyalty_redemption_type: null,
                pre_loyalty_discount_amount: null,
              },
            })
            .catch(() => undefined);
        }
        return { applied: false, reason: 'conflict' };
      }
      throw err;
    }
  }

  /** [AG] Fase 2: pulihkan klaim dari VOIDED `reservation_archived:{id}` customer sama; tanpa kandidat tidak mengarang klaim. */
  public async restoreLoyaltyAfterArchive(params: {
    tenantId: string;
    reservationId: string;
  }): Promise<{ ok: boolean; reason: string }> {
    const { tenantId, reservationId } = params;
    const reservation = await prisma.reservation.findFirst({
      where: { id: reservationId, tenant_id: tenantId },
      select: {
        id: true,
        customer_id: true,
        status: true,
        purchase_value: true,
        discount_amount: true,
        loyalty_discount_pct: true,
        loyalty_redemption_type: true,
        pre_loyalty_discount_amount: true,
      },
    });
    if (!reservation) return { ok: false, reason: 'reservation_missing' };
    const pct = Number(reservation.loyalty_discount_pct ?? 0);
    if (!Number.isFinite(pct) || pct <= 0) return { ok: false, reason: 'no_metadata' };

    const active = await (prisma as any).loyaltyRedemption.findFirst({
      where: {
        tenant_id: tenantId,
        reservation_id: reservationId,
        status: { in: ['PENDING', 'CONFIRMED'] },
      },
    });
    if (active) return { ok: true, reason: 'already_active' };

    const candidate = await (prisma as any).loyaltyRedemption.findFirst({
      where: {
        tenant_id: tenantId,
        customer_id: reservation.customer_id,
        status: 'VOIDED',
        void_reason: `reservation_archived:${reservationId}`,
      },
      orderBy: { created_at: 'desc' },
    });
    if (!candidate) {
      console.warn('[LOYALTY] restoreLoyaltyAfterArchive: tanpa kandidat voided, klaim tidak dibuat', {
        tenantId,
        reservationId,
        customerId: reservation.customer_id,
      });
      return { ok: false, reason: 'no_candidate' };
    }

    try {
      await (prisma as any).loyaltyRedemption.create({
        data: {
          tenant_id: tenantId,
          customer_id: candidate.customer_id,
          reservation_id: reservationId,
          cycle_number: candidate.cycle_number,
          treatment_number: candidate.treatment_number,
          discount_pct: candidate.discount_pct,
          discount_amount: candidate.discount_amount,
          redemption_type: candidate.redemption_type,
          source: candidate.source ?? 'reservation',
          status: reservation.status === 'completed' ? 'CONFIRMED' : 'PENDING',
          active_claim_key: buildActiveClaimKey(
            tenantId,
            candidate.customer_id,
            candidate.cycle_number,
            candidate.treatment_number
          ),
          policy_version: candidate.policy_version ?? 1,
          child_id: candidate.child_id ?? null,
        },
      });
      return { ok: true, reason: 'restored' };
    } catch (err: any) {
      if (err?.code === 'P2002') {
        const manualBase = computeManualBaseAmount(reservation, undefined);
        const capped = manualBase > 0 ? Math.min(manualBase, purchaseValueOf(reservation)) : null;
        await prisma.reservation
          .update({
            where: { id: reservationId },
            data: {
              discount_amount: capped,
              loyalty_discount_pct: null,
              loyalty_redemption_type: null,
              pre_loyalty_discount_amount: null,
            },
          })
          .catch(() => undefined);
        console.warn('[LOYALTY] restoreLoyaltyAfterArchive: konflik klaim, metadata dibersihkan ke manual', {
          tenantId,
          reservationId,
        });
        return { ok: false, reason: 'conflict' };
      }
      throw err;
    }
  }

  /**
   * [AG] Konfirmasi klaim PENDING menjadi CONFIRMED saat reservasi selesai (completed).
   * Idempoten: aman dipanggil berulang kali.
   */
  public async confirmLoyaltyForReservation(
    tenantId: string,
    reservationId: string
  ): Promise<void> {
    try {
      const updated = await prisma.loyaltyRedemption.updateMany({
        where: {
          tenant_id: tenantId,
          reservation_id: reservationId,
          status: 'PENDING',
        },
        data: { status: 'CONFIRMED' },
      });

      if (updated.count === 0) {
        // [AG] Fase 2 (keputusan owner): metadata lama tanpa ledger aktif dianggap
        // sudah diklaim di masa lalu â€” JANGAN buat klaim baru senyap. Warn saja.
        const reservation = await prisma.reservation.findFirst({
          where: { id: reservationId, tenant_id: tenantId },
          select: {
            id: true,
            customer_id: true,
            purchase_value: true,
            loyalty_discount_pct: true,
            loyalty_redemption_type: true,
          },
        });
        if (reservation?.loyalty_discount_pct && reservation.loyalty_discount_pct > 0) {
          const activeLedger = await (prisma as any).loyaltyRedemption.findFirst({
            where: {
              tenant_id: tenantId,
              reservation_id: reservationId,
              status: { in: ['PENDING', 'CONFIRMED'] },
            },
          });
          if (!activeLedger) {
            console.warn('[LOYALTY] confirm: metadata pct tanpa ledger aktif (diabaikan, tanpa klaim baru)', {
              tenantId,
              reservationId,
              customerId: reservation.customer_id,
              loyaltyDiscountPct: reservation.loyalty_discount_pct,
              loyaltyRedemptionType: reservation.loyalty_redemption_type,
            });
          }
        }
      }
    } catch (err: any) {
      if (!isDbOfflineError(err)) {
        console.warn('[LOYALTY] confirmLoyaltyForReservation error:', err?.message || err);
      }
    }
  }

  /** [AG][Fase 6] Ada ledger loyalty apa pun (VOIDED/LAPSED termasuk)? Fail-safe: anggap ada. */
  public async hasAnyLoyaltyLedger(tenantId: string, reservationId: string): Promise<boolean> {
    try { return Boolean(await (prisma as any).loyaltyRedemption.findFirst({ where: { tenant_id: tenantId, reservation_id: reservationId }, select: { id: true } })); }
    catch (err: any) { if (!isDbOfflineError(err)) console.warn('[LOYALTY] hasAnyLoyaltyLedger fail-safe:', err?.message || err); return true; }
  }

  /** [AG] Void klaim loyalty append-only (active_claim_key=null) agar voucher kembali ke pool. */
  public async voidLoyaltyForReservation(
    tenantId: string,
    reservationId: string,
    reason: string = 'reservation_cancelled',
    statuses: Array<'PENDING' | 'CONFIRMED'> = ['PENDING', 'CONFIRMED']
  ): Promise<void> {
    try {
      await prisma.loyaltyRedemption.updateMany({
        where: {
          tenant_id: tenantId,
          reservation_id: reservationId,
          status: { in: statuses },
        },
        data: {
          status: 'VOIDED',
          active_claim_key: null,
          voided_at: new Date(),
          void_reason: reason,
        },
      });
    } catch (err: any) {
      if (!isDbOfflineError(err)) {
        console.warn('[LOYALTY] voidLoyaltyForReservation error:', err?.message || err);
      }
    }
  }

  /** [AG] Sinkronisasi baseline kartu fisik offline (offset + voucher terpakai). */
  public async adjustCustomerLoyaltyBaseline(
    tenantId: string,
    customerId: string,
    params: {
      offset: number;
      notes?: string | null;
      usedOfflineSlots?: OfflineSlotInput[];
    }
  ): Promise<AdminLoyaltySummary | null> {
    const config = await getLoyaltySettings(tenantId);
    const safeOffset = Math.max(-1000, Math.min(1000, Math.round(params.offset)));
    const cycleLength = Math.max(1, Math.round(config.cycleLength || 12));

    // [AG] Fase 2: validasi slot terhadap CONFIG tenant. Milestone: treatmentNumber
    // diturunkan dari config bila tak dikirim (dilarang default 4), wajib cocok bila dikirim.
    // Birthday: treatmentNumber valid 1..cycleLength + pct == birthdayDiscountPct.
    type NormalizedSlot = { discountPct: number; treatmentNumber: number; redemptionType: 'milestone' | 'birthday' };
    const normalizedSlots: NormalizedSlot[] = [];
    if (params.usedOfflineSlots !== undefined) {
      if (!Array.isArray(params.usedOfflineSlots)) {
        throw new LoyaltyInputError('usedOfflineSlots harus berupa array.');
      }
      for (const slot of params.usedOfflineSlots) {
        const rawPct = Number(slot?.discountPct);
        if (!Number.isFinite(rawPct)) {
          throw new LoyaltyInputError('discountPct slot loyalty tidak valid.');
        }
        const pct = Math.round(rawPct);
        const type: string = slot?.redemptionType ?? 'milestone';
        if (type === 'birthday') {
          if (pct !== Math.round(config.birthdayDiscountPct)) {
            throw new LoyaltyInputError(
              `Diskon ulang tahun harus ${config.birthdayDiscountPct}%.`
            );
          }
          const tn = slot.treatmentNumber;
          if (tn === undefined || tn === null || !Number.isInteger(Number(tn)) || Number(tn) < 1 || Number(tn) > cycleLength) {
            throw new LoyaltyInputError(
              `Slot ulang tahun wajib memiliki treatmentNumber valid (1..${cycleLength}).`
            );
          }
          normalizedSlots.push({ discountPct: pct, treatmentNumber: Math.round(Number(tn)), redemptionType: 'birthday' });
        } else if (type === 'milestone') {
          const milestone = (config.milestones ?? []).find((m) => Math.round(m.discountPct) === pct);
          if (!milestone) {
            throw new LoyaltyInputError(`Persentase diskon ${pct}% tidak dikenal dalam konfigurasi milestone tenant.`);
          }
          if (
            slot.treatmentNumber !== undefined &&
            slot.treatmentNumber !== null &&
            Math.round(Number(slot.treatmentNumber)) !== milestone.treatmentNumber
          ) {
            throw new LoyaltyInputError(
              `treatmentNumber ${slot.treatmentNumber} tidak cocok dengan milestone ${pct}% (treatment ke-${milestone.treatmentNumber}).`
            );
          }
          normalizedSlots.push({ discountPct: pct, treatmentNumber: milestone.treatmentNumber, redemptionType: 'milestone' });
        } else {
          throw new LoyaltyInputError(`redemptionType slot loyalty tidak dikenal: ${type}.`);
        }
      }
    }

    await prisma.$transaction(async (tx) => {
      await tx.customer.updateMany({
        where: { id: customerId, tenant_id: tenantId, deleted_at: null },
        data: {
          loyalty_offset: safeOffset,
          loyalty_notes: params.notes !== undefined ? params.notes : undefined,
        },
      });

      // Sinkronisasi diff append-only hanya bila daftar slot dikirim eksplisit
      // (undefined = pemanggil tidak menyampaikan informasi slot -> jangan void).
      if (params.usedOfflineSlots !== undefined) {
        const completedCount = await tx.reservation.count({
          where: { tenant_id: tenantId, customer_id: customerId, status: 'completed', counts_for_loyalty: true },
        });
        const pos = Math.max(0, completedCount + safeOffset);
        const cycleNumber = Math.floor(pos / cycleLength) + 1;

        const desiredByKey = new Map<string, NormalizedSlot>();
        for (const slot of normalizedSlots) {
          desiredByKey.set(buildActiveClaimKey(tenantId, customerId, cycleNumber, slot.treatmentNumber), slot);
        }

        const existingActiveOffline = await tx.loyaltyRedemption.findMany({
          where: {
            tenant_id: tenantId,
            customer_id: customerId,
            cycle_number: cycleNumber,
            source: 'offline_card',
            status: { in: ['PENDING', 'CONFIRMED'] },
          },
          select: { id: true, active_claim_key: true, discount_pct: true, treatment_number: true },
        });

        const existingKeys = new Set<string>();
        for (const row of existingActiveOffline ?? []) {
          // [AG][S-1] Cocokkan per slot treatment; fallback ke active_claim_key lama (format pct) agar migrasi key mulus.
          const treatmentNo = Number(row.treatment_number);
          const slotKey = Number.isFinite(treatmentNo) && treatmentNo > 0
            ? buildActiveClaimKey(tenantId, customerId, cycleNumber, treatmentNo)
            : (row.active_claim_key || buildActiveClaimKey(tenantId, customerId, cycleNumber, treatmentNo || 0));
          existingKeys.add(slotKey);
          // Juga tandai key lama (format pct) sebagai "dikenal" agar tidak double-create saat format key berubah.
          if (row.active_claim_key) existingKeys.add(row.active_claim_key);
          const keep = desiredByKey.has(slotKey) || (row.active_claim_key ? desiredByKey.has(row.active_claim_key) : false);
          if (!keep) {
            await tx.loyaltyRedemption.update({
              where: { id: row.id },
              data: {
                status: 'VOIDED',
                active_claim_key: null,
                voided_at: new Date(),
                void_reason: 'baseline_sync_removed',
              },
            });
          } else if (row.active_claim_key && row.active_claim_key !== slotKey && desiredByKey.has(slotKey)) {
            // [Fase 6][S-1] Migrasi eksplisit key lama (format pct) -> key slot baru.
            // Konflik unique = bentrok nyata; lempar agar admin tahu (jangan massal/senyap).
            try {
              await tx.loyaltyRedemption.update({ where: { id: row.id }, data: { active_claim_key: slotKey } });
              existingKeys.add(slotKey);
            } catch (e: any) {
              if (e?.code === 'P2002') {
                throw new LoyaltyInputError(`Bentrok migrasi key loyalty (slot ${slotKey}) pada baris ${row.id}. Periksa duplikat manual.`);
              }
              throw e;
            }
          }
        }

        for (const [activeKey, slot] of desiredByKey.entries()) {
          if (existingKeys.has(activeKey)) continue;
          // Cek by key baru maupun by slot treatment_number (migrasi key lama pct->slot).
          const existing = await tx.loyaltyRedemption.findFirst({
            where: {
              OR: [
                { active_claim_key: activeKey },
                {
                  tenant_id: tenantId,
                  customer_id: customerId,
                  cycle_number: cycleNumber,
                  treatment_number: slot.treatmentNumber,
                  source: 'offline_card',
                  status: { in: ['PENDING', 'CONFIRMED'] },
                },
              ],
            },
          });
          if (!existing) {
            await tx.loyaltyRedemption.create({
              data: {
                tenant_id: tenantId,
                customer_id: customerId,
                reservation_id: null,
                cycle_number: cycleNumber,
                treatment_number: slot.treatmentNumber,
                discount_pct: slot.discountPct,
                discount_amount: 0,
                redemption_type: slot.redemptionType,
                source: 'offline_card',
                status: 'CONFIRMED',
                active_claim_key: activeKey,
                policy_version: config.policyVersion,
              },
            });
          } else if (existing.active_claim_key !== activeKey && !existing.reservation_id) {
            // Migrasi format key lama -> key per-slot (tanpa membuat duplikat).
            await tx.loyaltyRedemption.update({
              where: { id: existing.id },
              data: { active_claim_key: activeKey },
            }).catch(() => undefined);
          }
        }
      }
    });

    return this.getCustomerLoyaltySummary(tenantId, customerId);
  }
}

export const loyaltyService = new LoyaltyService();

