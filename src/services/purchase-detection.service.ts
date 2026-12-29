import { prisma } from '../db/client';
import { hasBypassLabel } from '../utils/customer-bypass';
import {
  resolveTreatmentValue,
  getTenantCapiFormats,
  extractValueByFormat,
} from './capi.service';
import { isPurchaseAlreadyApproved } from './capi-review-status';
import { logBestEffortError } from '../utils/safe-catch';

/**
 * Deteksi event Purchase dari pesan masuk customer.
 *
 * UX funnel: setelah form reservasi terkonfirmasi, customer mengirim pesan bayar
 * yang berisi label payment (format_purchase tenant, default "Payment") beserta
 * nominal rupiah, misal "Payment 250000". Saat terdeteksi → fire event CAPI
 * 'Purchase' (value di-parse dari pesan via format_value tenant, fallback ke katalog treatment)
 * dan tandai purchase_event_sent_at pada reservasi terakhir customer agar tombol "Tandai
 * Lunas" di dashboard nonaktif selama 7 hari (cegah double-count & cover repeat order).
 *
 * Moderasi outlier (default ON): event TIDAK langsung dikirim. purchase_occurred_at
 * dicatat & purchase_review_status='pending' → masuk queue moderasi admin
 * (approve-purchase / reject-purchase). Hanya bila tenant.auto_send_purchase_capi
 * = true, event ditembakkan langsung. Rule anti false-positive: WAJIB ada nominal
 * rupiah (angka) di pesan selain keyword. Tanpa angka → skip.
 */

const PURCHASE_DEDUP_WINDOW_MS = 1000 * 60 * 60 * 24 * 7; // 7 hari

/** Ekstrak nominal rupiah dari teks (prioritaskan formatValue jika ada, lalu pola umum terbesar). */
export function extractRupiahAmount(text: string, formatValueTemplate?: string): number | undefined {
  if (!text) return undefined;
  if (formatValueTemplate) {
    const formattedVal = extractValueByFormat(text, formatValueTemplate);
    if (formattedVal !== undefined) return formattedVal;
  }
  // Pola: "Rp 250.000", "Rp250000", "250.000", "250000", "250 rb"/"ribu"
  const patterns = [
    /Rp[\s.]?([\d.,]+)\s*(rb|ribu)?/gi,
    /([\d][\d.,]*)\s*(rb|ribu)/gi,
    /([\d.,]{3,})/g,
  ];
  let best: number | undefined;
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    re.lastIndex = 0;
    while ((m = re.exec(text)) !== null) {
      const raw = m[1] ?? m[0];
      let numStr = raw.replace(/[^\d]/g, '');
      if (!numStr) continue;
      let val = parseInt(numStr, 10);
      const suffix = (m[2] || '').toLowerCase();
      if (suffix && (suffix.startsWith('rb') || suffix.startsWith('ribu'))) {
        val = val * 1000;
      }
      // Tolak nominal tidak masuk akal untuk layanan klinik homecare
      if (val >= 5000 && val <= 100_000_000 && (best === undefined || val > best)) {
        best = val;
      }
    }
  }
  return best;
}

export async function maybeFirePurchaseEvent(params: {
  customer: any;
  conversation: any;
  text: string;
  tenantId: string;
}): Promise<boolean> {
  const { customer, conversation, text, tenantId } = params;

  if (customer && (customer.is_internal_staff || customer.is_sandbox_test || customer.is_admin_labeled || hasBypassLabel(customer))) {
    return false;
  }

  const formats = await getTenantCapiFormats(tenantId);
  const purchaseKeyword = formats.formatPurchase.toLowerCase().trim();
  const textLower = (text || '').toLowerCase();
  if (!purchaseKeyword || !textLower.includes(purchaseKeyword)) {
    return false;
  }

  // Anti false-positive: wajib ada nominal rupiah (utamakan formatValue tenant).
  const amount = extractRupiahAmount(text, formats.formatValue);
  if (amount === undefined) {
    return false;
  }

  // Cari reservasi customer — utamakan kecocokan booking_date dari teks pesan,
  // fallback ke created_at desc bila tanggal tidak tertera (anti-penimpaan buta).
  try {
    let reservation: any = null;
    let extractedBookingDate: Date | null = null;
    try {
      const { parseReservationText } = await import('../utils/reservation-text-parser');
      const pr = parseReservationText(text);
      if (pr.success && pr.reservation?.bookingDate) extractedBookingDate = pr.reservation.bookingDate;
    } catch (_scErr3) { logBestEffortError('purchase_detection.best_effort', _scErr3); }
    if (extractedBookingDate && !isNaN(extractedBookingDate.getTime())) {
      try {
        const candidates = await prisma.reservation.findMany({
          where: { customer_id: customer.id, tenant_id: tenantId, status: { not: 'cancelled' } },
          orderBy: { booking_date: 'desc' },
          take: 10,
          include: { customer: { include: { adClick: true } } },
        });
        const targetDay = extractedBookingDate.toISOString().slice(0, 10);
        const dayMatch = (candidates || []).find((r: any) => {
          if (!r.booking_date) return false;
          try {
            return new Date(r.booking_date).toISOString().slice(0, 10) === targetDay;
          } catch { return false; }
        });
        if (dayMatch) {
          reservation = dayMatch;
          console.log(`[PURCHASE MATCH] Matched reservation ${reservation.id} by booking_date ${targetDay}.`);
        }
      } catch (matchErr: any) {
        console.warn('[PURCHASE MATCH] Booking-date lookup failed, fallback to latest:', matchErr.message);
      }
    }
    if (!reservation) {
      reservation = await prisma.reservation.findFirst({
        where: {
          customer_id: customer.id,
          tenant_id: tenantId,
          status: { not: 'cancelled' },
        },
        orderBy: { created_at: 'desc' },
        include: { customer: { include: { adClick: true } } },
      });
    }
    if (!reservation) return false;

    // Downside Protection Guard: jangan pernah menimpa purchase_value resmi
    // (mis. Rp 160.000 input admin) dengan nilai parser yang lebih kecil
    // (mis. Rp 46.000 korup) tanpa verifikasi invarian matematika.
    const shouldProtectExisting = (newVal: number | undefined): boolean => {
      const existing = Number((reservation as any).purchase_value) || 0;
      if (!newVal || newVal <= 0 || existing <= 0) return false;
      if (newVal >= existing) return false;
      console.warn(
        `[PURCHASE DOWNSIDE GUARD] Menolak penimpaan purchase_value ${existing} -> ${newVal} pada reservasi ${reservation.id} (nilai baru lebih kecil tanpa verifikasi invarian).`
      );
      return true;
    };

    // Sudah ditahan menunggu review admin: perbarui nilainya jika ada revisi nominal baru, tapi jangan re-queue.
    // Fase 2 (2026-12-29): status pending saja sudah cukup; DILARANG bergantung pada purchase_occurred_at
    // karena kolom kasir itu tidak boleh ditulis oleh heuristik chat.
    if (reservation.purchase_review_status === 'pending') {
      let value: number | undefined;
      if (/payment|pembayaran|total\s*[:=]|treatment\s*[:=]/i.test(text)) {
        try {
          const { parsePaymentSection } = await import('../utils/conversation-transaction-extractor');
          const fin = parsePaymentSection(text);
          if (fin.treatmentPrice > 0) value = fin.treatmentPrice;
          else if (fin.totalPrice > 0) value = Math.max(0, fin.totalPrice - fin.ongkir + fin.promo);
        } catch (_scErr3) { logBestEffortError('purchase_detection.best_effort', _scErr3); }
      }
      if (!value) {
        const pureTreatmentVal = extractValueByFormat(text, formats.formatValue);
        value = pureTreatmentVal ?? amount;
      }
      if (value && value !== reservation.purchase_value && !shouldProtectExisting(value)) {
        await prisma.reservation.update({
          where: { id: reservation.id },
          data: { purchase_value: value },
        });
        console.log(`[CAPI HELD] Updated purchase value for pending review ${reservation.id} to ${value}`);
        try {
          const { customerService } = await import('./customer.service');
          await customerService.recalculateCustomerLtv(customer.id, customer.tenant_id);
        } catch (_scErr3) { logBestEffortError('purchase_detection.customer_recalculateCustomerLtv', _scErr3); }
      }
      return false;
    }

    // Jangan pernah menurunkan reservasi yang sudah approved / sudah terkirim ke CAPI,
    // walau sudah melewati jendela dedup 7 hari (anti-overwrite approved -> pending).
    if (isPurchaseAlreadyApproved(reservation as any)) return false;

    const alreadySentRecently =
      reservation.purchase_event_sent_at &&
      Date.now() - new Date(reservation.purchase_event_sent_at).getTime() < PURCHASE_DEDUP_WINDOW_MS;
    if (alreadySentRecently) return false;

    // Nilai definitif: nominal murni dari financial section, formatValue tenant, lalu amount, fallback katalog.
    let value: number | undefined;
    if (/payment|pembayaran|total\s*[:=]|treatment\s*[:=]/i.test(text)) {
      try {
        const { parsePaymentSection } = await import('../utils/conversation-transaction-extractor');
        const fin = parsePaymentSection(text);
        if (fin.treatmentPrice > 0) value = fin.treatmentPrice;
        else if (fin.totalPrice > 0) value = Math.max(0, fin.totalPrice - fin.ongkir + fin.promo);
      } catch (_scErr3) { logBestEffortError('purchase_detection.best_effort', _scErr3); }
    }
    if (!value) {
      const pureTreatmentVal = extractValueByFormat(text, formats.formatValue);
      value = pureTreatmentVal ?? amount ?? (await resolveTreatmentValue(reservation.treatment_detail || reservation.raw_text, reservation.tenant_id));
    }

    // Terapkan downside guard pada jalur utama juga: pertahankan nilai resmi
    // bila parser menghasilkan angka lebih kecil yang tidak terverifikasi.
    let finalValue = value;
    if (shouldProtectExisting(value)) {
      finalValue = Number((reservation as any).purchase_value) || value;
    }

    // FASE F: Sesi 2..N dari paket berseri tidak masuk CAPI Queue
    if ((reservation as any).series_id && ((reservation as any).session_number ?? 1) > 1) {
      console.log(`[CAPI HELD] Reservation ${reservation.id} adalah sesi ${(reservation as any).session_number} dari paket berseri. Tidak dimasukkan ke CAPI Purchase Queue.`);
      return false;
    }

    // Queue-First: SELALU tahan ke moderasi. Flag tenant auto_send_purchase_capi diabaikan (deprecated).
    // Fase 2 (2026-12-29): heuristik chat HANYA menahan antrean moderasi CAPI.
    // DILARANG menulis purchase_occurred_at / payment_verified_at (state kasir).
    const updateData: any = {
      purchase_value: finalValue,
      purchase_review_status: 'pending',
    };
    console.log(
      `[CAPI HELD] Purchase event queued for admin review (reservation ${reservation.id}, customer ${customer.id}, value ${finalValue})`
    );

    // Catat pengiriman/penahanan → dasar status moderasi di dashboard.
    try {
      await prisma.reservation.update({
        where: { id: reservation.id },
        data: updateData,
      });
      try {
        const { customerService } = await import('./customer.service');
        await customerService.recalculateCustomerLtv(customer.id, customer.tenant_id);
      } catch (_scErr4) { logBestEffortError('purchase_detection.customer_recalculateCustomerLtv', _scErr4); }
    } catch (dbErr) {
      console.warn('[CAPI] Failed to persist purchase review state:', (dbErr as Error).message);
    }

    return true;
  } catch (err) {
    // DB offline/error → jangan ambruk opsional path.
    console.warn('[CAPI] Purchase detection skipped (DB):', (err as Error).message);
    return false;
  }
}