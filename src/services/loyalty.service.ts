import { prisma } from '../db/client';
import { DEFAULT_TENANT_ID } from '../config/tenant';
import { getBrandIdentityAsync } from '../config/brand';
import { getLoyaltySettings, type LoyaltySettings } from '../config/tenant-settings.config';
import {
  calculateLoyaltyDiscountAmount,
  computeLoyaltyState,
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
}

export type PublicLoyaltyResult =
  | { ok: true; data: PublicLoyaltyPayload }
  | { ok: false; code: 'INVALID_PHONE' | 'NOT_FOUND' | 'DISABLED' | 'DB_UNAVAILABLE'; message: string };

export interface OfflineSlotInput {
  discountPct: number;
  treatmentNumber?: number;
  redemptionType?: 'milestone' | 'birthday';
}

function buildActiveClaimKey(
  tenantId: string,
  customerId: string,
  cycleNumber: number,
  discountPct: number
): string {
  return `${tenantId}:${customerId}:${cycleNumber}:${discountPct}`;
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

  /**
   * [AG] Ambil ringkasan loyalty lengkap untuk Admin Dashboard & AI Tool.
   */
  public async getCustomerLoyaltySummary(
    tenantId: string,
    customerId: string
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

      const completedReservations = await prisma.reservation.findMany({
        where: {
          tenant_id: tenantId,
          customer_id: customer.id,
          status: 'completed',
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

  /**
   * [AG] Klaim slot diskon loyalty secara atomik untuk reservasi (anti-over-redemption).
   * Menggunakan `active_claim_key` unik agar 2 booking paralel tidak bisa mengklaim slot yang sama.
   */
  public async claimLoyaltyForReservation(params: {
    tenantId: string;
    customerId: string;
    reservationId: string;
    treatmentSubtotalRp: number;
    requestedPct?: number | null;
    requestedType?: 'milestone' | 'birthday' | string | null;
    status?: 'PENDING' | 'CONFIRMED';
  }): Promise<{
    ok: boolean;
    discountPct: number;
    discountAmount: number;
    redemptionType: 'milestone' | 'birthday';
    error?: string;
  }> {
    const { tenantId, customerId, reservationId, treatmentSubtotalRp } = params;
    const config = await getLoyaltySettings(tenantId);
    if (!config.enabled) {
      return {
        ok: false,
        discountPct: 0,
        discountAmount: 0,
        redemptionType: 'milestone',
        error: 'Program loyalty tidak aktif untuk tenant ini.',
      };
    }

    try {
      return await prisma.$transaction(async (tx) => {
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
            children: { select: { id: true, name: true, birth_date: true } },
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
            id: { not: reservationId },
          },
        });

        const state = computeLoyaltyState({
          completedCount,
          offset: customer.loyalty_offset ?? 0,
          redemptions: customer.loyalty_redemptions.map((r) => ({
            cycleNumber: r.cycle_number,
            treatmentNumber: r.treatment_number,
            discountPct: r.discount_pct,
            redemptionType: r.redemption_type,
            status: r.status,
          })),
          children: customer.children.map((c) => ({
            id: c.id,
            name: c.name,
            birthDate: c.birth_date ?? null,
          })),
          config,
        });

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
          discountPct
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
      });
    } catch (err: any) {
      if (err?.code === 'P2002') {
        return {
          ok: false,
          discountPct: 0,
          discountAmount: 0,
          redemptionType: 'milestone',
          error: 'Voucher loyalty untuk siklus ini sudah diklaim oleh reservasi lain.',
        };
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
        // Cek apakah reservasi punya metadata loyalty_discount_pct namun belum tercatat di ledger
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
          await this.claimLoyaltyForReservation({
            tenantId,
            customerId: reservation.customer_id,
            reservationId: reservation.id,
            treatmentSubtotalRp: reservation.purchase_value ?? 0,
            requestedPct: reservation.loyalty_discount_pct,
            requestedType: reservation.loyalty_redemption_type,
            status: 'CONFIRMED',
          }).catch((err) => {
            console.warn('[LOYALTY] confirm fallback claim skipped:', err?.message || err);
          });
        }
      }
    } catch (err: any) {
      if (!isDbOfflineError(err)) {
        console.warn('[LOYALTY] confirmLoyaltyForReservation error:', err?.message || err);
      }
    }
  }

  /**
   * [AG] Void klaim loyalty secara append-only saat reservasi dibatalkan/dihapus.
   * Melepas `active_claim_key = null` agar voucher kembali ke pool customer tanpa menghapus audit trail.
   */
  public async voidLoyaltyForReservation(
    tenantId: string,
    reservationId: string,
    reason: string = 'reservation_cancelled'
  ): Promise<void> {
    try {
      await prisma.loyaltyRedemption.updateMany({
        where: {
          tenant_id: tenantId,
          reservation_id: reservationId,
          status: { in: ['PENDING', 'CONFIRMED'] },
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

  /**
   * [AG] Sinkronisasi baseline kartu fisik offline (offset jumlah treatment + voucher yang sudah terpakai).
   */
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

    await prisma.$transaction(async (tx) => {
      await tx.customer.updateMany({
        where: { id: customerId, tenant_id: tenantId, deleted_at: null },
        data: {
          loyalty_offset: safeOffset,
          loyalty_notes: params.notes !== undefined ? params.notes : undefined,
        },
      });

      if (Array.isArray(params.usedOfflineSlots) && params.usedOfflineSlots.length > 0) {
        const completedCount = await tx.reservation.count({
          where: { tenant_id: tenantId, customer_id: customerId, status: 'completed' },
        });
        const pos = Math.max(0, completedCount + safeOffset);
        const cycleLength = Math.max(1, config.cycleLength || 12);
        const cycleNumber = Math.floor(pos / cycleLength) + 1;

        for (const slot of params.usedOfflineSlots) {
          const pct = Math.round(slot.discountPct);
          if (pct <= 0 || pct > 100) continue;
          const activeKey = buildActiveClaimKey(tenantId, customerId, cycleNumber, pct);
          const existing = await tx.loyaltyRedemption.findFirst({
            where: { active_claim_key: activeKey },
          });
          if (!existing) {
            await tx.loyaltyRedemption.create({
              data: {
                tenant_id: tenantId,
                customer_id: customerId,
                reservation_id: null,
                cycle_number: cycleNumber,
                treatment_number: slot.treatmentNumber ?? 4,
                discount_pct: pct,
                discount_amount: 0,
                redemption_type: slot.redemptionType ?? 'milestone',
                source: 'offline_card',
                status: 'CONFIRMED',
                active_claim_key: activeKey,
                policy_version: config.policyVersion,
              },
            });
          }
        }
      }
    });

    return this.getCustomerLoyaltySummary(tenantId, customerId);
  }
}

export const loyaltyService = new LoyaltyService();
