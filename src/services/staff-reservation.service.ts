import {
  reservationStatusService,
  InvalidTransitionError,
  PrematureCompletionError,
} from './reservation-status.service';
import { canTransition, isPrematureCompletion, isActiveReservation } from '../domain/reservation-status';
import { prisma } from '../db/client';
import { DEFAULT_TENANT_ID } from '../config/tenant';
import { calculateHaversineDistance, Coordinates } from '../utils/haversine';
import { getClinicLocationAsync } from '../config/clinic-location';
import { resolveHumanAreaName } from './staff-trip-tracking.service';
import { resolveDeliveryFeeSnapshot } from './reservation-core.service';
import { resolveNextPurchaseReviewStatus } from './capi-review-status';
import { resolveReservationBilling } from './reservation-billing.service';
import { evaluatePurchaseValueMutation } from '../domain/purchase-value-guard';
import { resolveReceiptAmountForStorage } from './sheets/sheets-sync.service';
import {
  getStaffChatWindowConfig,
  StaffChatWindowConfig,
} from '../config/staff-chat-window-config';
import { getRollingFollowUpMessage, getRollingVariant } from '../config/followup-templates';
import { sanitizeCustomerNameForGreeting } from '../utils/name-sanitizer';
import { ensureStaffSignature } from '../utils/staff-signature';
import { selectTaskChildren, type StaffTaskChild } from '../domain/child-display';

// [ISU-1B] Seam anak kanonis dipindah ke domain/child-display agar Sheets/trip
// bisa memakai tanpa siklus import; ekspor lama dipertahankan dari sini.
export { selectTaskChildren };
export type { StaffTaskChild, SelectableChild } from '../domain/child-display';
import { getBrandIdentityAsync } from '../config/brand';
import { addressesMatch, isRegionCompatible } from '../domain/customer-address';
import { resolveTaskLocationPrecedence } from '../domain/location-adequacy';
import { resolveTaskNavCoords } from '../domain/task-navigation';
import {
  STAFF_VERIFIED_LOCATION_LABEL,
  resolveLocationSource,
  resolveEffectiveLocationSource,
} from '../domain/location-source';
import { estimateTravelDurationMinutes } from '../utils/travel-duration';
import { computeItineraryDelays } from '../domain/delay-watchdog';
import { isStaffTherapistRole } from '../domain/staff-role';
import { getDelayWatchdogSettings } from '../config/delay-watchdog-config';
import { logBestEffortError } from '../utils/safe-catch';
import {
  isPaymentVerified,
  isLegacyUnverifiedPayment,
  hasSubmittedProofEvidence,
  getReservationPaymentState,
  evaluateCompleteTaskPaymentGate,
} from '../domain/reservation-payment';

export interface StaffTaskAddress {
  kelurahan: string | null;
  kecamatan: string | null;
  kota: string | null;
  lat?: number | null;
  lng?: number | null;
  distanceKm: number | null;
  estimatedMinutes?: number | null;
  fullText: string;
  distanceSource?: 'CLINIC' | 'PREVIOUS_PATIENT' | null;
  originName?: string | null;
  housePhotoUrl?: string | null;
  landmark?: string | null;
  /** Alamat jalan/perumahan lengkap (preferences.address/full_address) — untuk bold UI. */
  addressDetail?: string | null;
  /** Akurasi koordinat: gps_pin (presisi) | estimated_area (estimasi) | manual_staff. */
  locationSource?: 'gps_pin' | 'estimated_area' | 'manual_staff' | null;
  /** Status terverifikasi lapangan penuh (foto rumah + GPS presisi <= 50m). */
  isFieldVerified?: boolean;
}

export interface StaffTaskPricing {
  treatmentFee: number;
  /** Diskon layanan yang ikut menentukan totalFee. */
  discountAmount?: number;
  deliveryFee: number;
  totalFee: number;
  paymentStatus: 'LUNAS' | 'TAGIH_DI_TEMPAT' | 'PERLU_VERIFIKASI';
  paymentStatusLabel: string;
  /** Alasan state PERLU_VERIFIKASI (untuk label/aksi UI terapis). */
  paymentStateReason?: 'PROOF_PENDING' | 'LEGACY_ANOMALY' | null;
  /** Metode pembayaran tercatat (CASH/TRANSFER/QRIS) bila sudah lunas. */
  paymentMethod?: string | null;
  /** URL bukti transfer/QRIS yang diunggah terapis (null bila belum ada). */
  proofUrl?: string | null;
}

export interface StaffTaskItem {
  reservationId: string;
  customerName: string | null;
  treatmentDetail: string | null;
  treatmentCategory: string | null;
  bookingDate: Date | null;
  status: string;
  otwSentAt?: Date | string | null;
  arrivedAt?: Date | string | null;
  conversationId: string | null;
  mapsUrl: string | null;
  navigationUrl: string | null;
  address: StaffTaskAddress;
  children: StaffTaskChild[];
  pricing: StaffTaskPricing;
  shareLocationText: string | null;
  customerProfilePictureUrl?: string | null;
  assignedStaff?: { id: string; name: string; role?: string } | null;
  customerStats?: {
    totalTreatments: number;
    /** S-05: LTV TIDAK dikirim ke data tugas staf (data bisnis sensitif). */
  };
  /**
   * Peringatan keterlambatan (server-computed, murni).
   * Menampilkan potensi keterlambatan dan status keberangkatan tanpa nomor HP.
   */
  delay?: {
    delayMinutes: number;
    level: 'none' | 'warning' | 'critical';
    estimatedArrivalWib: string;
    missedDeparture: boolean;
    originSource: 'staff_base' | 'clinic' | 'prev_patient' | 'unknown';
    originName: string;
    /** Jam berangkat paling lambat (WIB) agar tiba tepat waktu; '' bila tak bisa dihitung. */
    departureDeadlineWib: string;
  };
  /**
   * Status jendela akses chat (server-driven, sumber kebenaran tunggal).
   * Frontend hanya merender; keputusan waktu tidak dihitung ulang di klien.
   */
  chatWindow?: {
    open: boolean;
    reason: ChatWindowReason;
    opensAt?: string | null;
    closesAt?: string | null;
  };
}

/**
 * Pricing kanonis untuk kartu tugas staf.
 * Satu-satunya tempat menghitung tagihan task: memakai `resolveReservationBilling`
 * (diskon ikut dikurangkan, ongkir dari snapshot reservasi) agar angka di layar
 * bidan = angka validasi pembayaran = angka laporan.
 */
async function buildStaffTaskPricing(
  row: any,
  tenantId: string,
  context: 'today' | 'upcoming' | 'completed' = 'today'
): Promise<StaffTaskPricing> {
  const billing = await resolveReservationBilling(row, tenantId);
  const ps = getReservationPaymentState(row);
  const paymentStatus: StaffTaskPricing['paymentStatus'] =
    ps.state === 'LUNAS_TERVERIFIKASI' ? 'LUNAS' : ps.state === 'PERLU_VERIFIKASI' ? 'PERLU_VERIFIKASI' : 'TAGIH_DI_TEMPAT';
  const paymentStatusLabel =
    ps.state === 'LUNAS_TERVERIFIKASI'
      ? 'Lunas Terverifikasi'
      : ps.state === 'PERLU_VERIFIKASI'
        ? (ps.reason === 'LEGACY_ANOMALY' ? 'Perlu Verifikasi Admin' : 'Menunggu Verifikasi Bukti')
        : (context === 'completed' ? 'Belum Bayar' : 'Belum Bayar — Tagih di Tempat');

  return {
    treatmentFee: billing.treatmentFee,
    discountAmount: billing.discount,
    deliveryFee: billing.deliveryFee,
    totalFee: billing.totalFee,
    paymentStatus,
    paymentStatusLabel,
    paymentStateReason: ps.reason,
    paymentMethod: row?.payment_method ?? null,
    proofUrl: row?.proof_url ?? null,
  };
}

/**
 * Merangkai alamat yang ditampilkan ke terapis. Sumber alamat jalan/perumahan
 * (`preferences.address` / `preferences.full_address`) DIMASUKKAN lebih dulu,
 * baru hierarki wilayah resmi (Kel./Kec./Kota). Tanpa ini, nama perumahan &
 * nomor blok hilang dari kartu tugas → terapis tersasar (insiden 28 Sep 2026).
 * Dedupe teknis non-semantik: kelurahan tidak diulang bila sudah terkandung
 * di teks alamat lengkap (data lama sempat mencemari kolom kelurahan).
 */
/**
 * Apakah nilai kolom `kelurahan` sebenarnya bukan nama kelurahan, melainkan
 * detail alamat jalan/perumahan (data lama sempat tercemar). Bila demikian,
 * JANGAN diberi prefix "Kel." (menyesatkan terapis: "Kel. Jalan ...").
 */
function looksLikeStreetAddress(value: string): boolean {
  const v = value.trim().toLowerCase();
  if (!v) return false;
  if (/^(?:jalan|jl\.?|gang|gg\.?|komplek|perum|dusun|desa|blok|rt\.?|rw\.?)\b/.test(v)) return true;
  // Nomor rumah/blok ("... No 12", "... 12B") → kemungkinan alamat, bukan kelurahan.
  return /\bno\.?\s*\d+|\b\d+\s*[a-z]?\b/.test(v);
}

/**
 * Fase 165d: sumber TUNGGAL URL peta kartu tugas (dulu diduplikasi di
 * getTodayTasks / getUpcomingSchedule / getCompletedTasks dengan format
 * "maps.google.com/?q=" vs "maps/search/?api=1&query=" yang divergen).
 *
 * Insiden Bidan tersasar (2026-09-30): untuk titik NON-presisi
 * (`manual_staff`/`estimated_area`), koordinat hanya menunjuk area umum
 * perumahan → Google Maps memandu ke gang/blok salah. Bila ada teks alamat
 * lengkap, `navigationUrl` memakai TEKS alamat sebagai `destination` (Google
 * Maps memandu ke klaster/blok). Titik `gps_pin` dan pemanggil lama tanpa
 * `locationSource` tetap byte-identik dengan perilaku semula.
 */
export function isSpecificStreetAddress(text?: string | null): boolean {
  if (!text || typeof text !== 'string') return false;
  const trimmed = text.trim();
  if (trimmed.length < 5) return false;
  // Satu kata tanpa angka (misal "Bohar", "Taman") -> nama wilayah umum, bukan alamat jalan
  if (!trimmed.includes(' ') && !/\d/.test(trimmed)) return false;
  // Memuat penanda jalan / perumahan / kluster / blok
  if (/\b(?:jl|jalan|gang|gg|blok|no|nomor|rt|rw|perum|perumahan|komplek|cluster|tower|dusun|kavling|kav)\b/i.test(trimmed)) {
    return true;
  }
  // Memuat angka (nomor rumah, RT/RW, blok)
  if (/\d/.test(trimmed)) return true;
  // Teks majemuk dengan detail (minimal 4 kata)
  const parts = trimmed.split(/[,;\s]+/).filter(Boolean);
  return parts.length >= 4;
}

export function buildMapsUrls(
  lat?: number | null,
  lng?: number | null,
  locationSource?: string | null,
  fullAddress?: string | null
): { mapsUrl: string | null; navigationUrl: string | null } {
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    return { mapsUrl: null, navigationUrl: null };
  }
  const mapsUrl = `https://maps.google.com/?q=${lat},${lng}`;
  const useAddressText =
    (locationSource === 'manual_staff' || locationSource === 'estimated_area') &&
    typeof fullAddress === 'string' &&
    isSpecificStreetAddress(fullAddress);
  if (useAddressText) {
    // Bangun via URLSearchParams (anti-template rapuh + encoding aman).
    const query = new URLSearchParams({ api: '1', destination: fullAddress!.trim(), travelmode: 'two-wheeler' });
    return { mapsUrl, navigationUrl: `https://www.google.com/maps/dir/?${query.toString()}` };
  }
  return {
    mapsUrl,
    navigationUrl: `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=two-wheeler`,
  };
}

export function buildAddressText(c: {
  address?: string | null;
  kelurahan?: string | null;
  kecamatan?: string | null;
  kota?: string | null;
  preferences?: any;
}): string {
  const pref = (c.preferences as any) || {};
  const addressDetail = String((c as any).address || pref.address || pref.full_address || '').trim();
  const parts: string[] = [];
  if (addressDetail) parts.push(addressDetail);
  const kel = (c.kelurahan || '').trim();
  if (kel && !addressDetail.toLowerCase().includes(kel.toLowerCase())) {
    // Guard data-cemar: nilai kelurahan berbentuk nama jalan/nomor rumah tidak
    // diberi prefix "Kel." agar tidak menyesatkan (mis. "Kel. Jalan Melati No 5").
    parts.push(looksLikeStreetAddress(kel) ? kel : `Kel. ${kel}`);
  }
  if (c.kecamatan) parts.push(`Kec. ${c.kecamatan}`);
  if (c.kota) parts.push(c.kota);
  return parts.join(', ') || 'Alamat belum tercatat lengkap';
}

/**
 * REVISI-1 Tahap 2.2: konstruktor TUNGGAL alamat efektif kartu tugas.
 * Dipakai getTodayTasks / getUpcomingSchedule / getCompletedTasks (dulu tiga
 * salinan inline yang divergen).
 *
 * Bug yang diperbaiki ("penghapusan diam-diam"): `preferences.address` ditimpa
 * `addr.address` mentah — bila entri alamat reservasi kosong, teks jalan yang
 * tersimpan di profil customer terhapus. Kini jatuh-bertingkat (baris reservasi
 * → preferences → kolom customers) + trim, berlaku untuk `address` maupun
 * turunan preferences-nya. Geometri (lat/lng/distance) tetap milik baris
 * reservasi; label sumber ditangani FIX 2026-10-11 di bawah.
 */
export function buildEffectiveTaskAddress(addr: any, cust: any): any {
  if (!addr) return cust;
  const prefs = (cust?.preferences as any) || {};
  const fallbackAddress = String(
    (addr as any)?.address || prefs.address || (cust as any)?.address || ''
  ).trim();

  // RC-3 (Fase 4): bila `addr` (kartu reservasi) & PROFIL customer merujuk rumah
  // yang SAMA (`addressesMatch`) DAN koreksi profil lebih baru
  // (preferences.location_updated_at > addr.last_used_at/created_at) → pakai
  // teks+koordinat profil (koreksi terbaru). Rumah BEDA → tetap `addr` (alamat
  // yang disepakati booking). Tanpa timestamp → perilaku lama byte-identik.
  let useProfile = false;
  try {
    // Profil hanya boleh menimpa kartu bila rumahnya SAMA *dan* wilayahnya
    // kompatibel. Koordinat identik saja TIDAK cukup: root bisa tercemar teks
    // wilayah lain (insiden "koordinat Karangpilang + teks Buduran").
    const regionsCompatible = isRegionCompatible(
      { kelurahan: addr?.kelurahan, kecamatan: addr?.kecamatan },
      { kelurahan: cust?.kelurahan, kecamatan: cust?.kecamatan }
    );
    const sameHouse = regionsCompatible && addressesMatch(
      { address: addr?.address, kelurahan: addr?.kelurahan, kecamatan: addr?.kecamatan, kota: addr?.kota, lat: addr?.lat, lng: addr?.lng },
      { address: prefs.address, kelurahan: cust?.kelurahan, kecamatan: cust?.kecamatan, kota: cust?.kota, lat: cust?.lat, lng: cust?.lng }
    );
    const profTs = prefs.location_updated_at ? Date.parse(prefs.location_updated_at) : NaN;
    const addrTs = Date.parse((addr as any)?.last_used_at || (addr as any)?.created_at || '');
    if (sameHouse && Number.isFinite(profTs) && Number.isFinite(addrTs) && profTs > addrTs) {
      useProfile = true;
    }
  } catch { /* safe-catch-ok: pure in-memory parse/matching fallback */ }

  const chosenAddress = useProfile && prefs.address ? String(prefs.address).trim() : fallbackAddress;
  // Provenance transparansi (R2): dari mana email alamat tugas berasal — `card`
  // (kartu buku alamat saat booking) atau `profile` (koreksi profil lebih baru).
  // Timestamp = waktu terakhir sumber terpilih diperbarui.
  const addressSource = useProfile ? 'profile' : 'card';
  const addressUpdatedAt = (useProfile ? prefs.location_updated_at : (addr as any)?.last_used_at || (addr as any)?.created_at) ?? null;
  return {
    address: chosenAddress,
    kelurahan: useProfile ? (cust?.kelurahan ?? addr.kelurahan) : addr.kelurahan,
    kecamatan: useProfile ? (cust?.kecamatan ?? addr.kecamatan) : addr.kecamatan,
    kota: useProfile ? (cust?.kota ?? addr.kota) : addr.kota,
    lat: useProfile ? (cust?.lat ?? addr.lat) : addr.lat,
    lng: useProfile ? (cust?.lng ?? addr.lng) : addr.lng,
    distance_km: useProfile ? (cust?.distance_km ?? addr.distance_km) : addr.distance_km,
    ongkir: useProfile ? (cust?.ongkir ?? addr.ongkir) : addr.ongkir,
    landmark: addr.landmark,
    location_source: useProfile ? (cust?.location_source ?? addr.location_source) : addr.location_source,
    address_source: addressSource,
    address_updated_at: addressUpdatedAt,
    preferences: {
      ...prefs,
      address: chosenAddress,
      landmark: addr.landmark || prefs.landmark,
    },
  };
}



function buildShareText(
  name: string | null,
  address: string,
  treatment: string | null,
  mapsUrl: string | null,
  pricing: StaffTaskPricing
): string {
  const lines: string[] = [
    `📍 *TUGAS HOMECARE TERAPIS*`,
    `👤 Pasien: ${name || 'Bunda'}`,
    `🏠 Alamat: ${address}`,
  ];
  if (treatment) lines.push(`💆 Treatment: ${treatment}`);
  lines.push(`💰 Total Bayar: Rp ${pricing.totalFee.toLocaleString('id-ID')} (${pricing.paymentStatusLabel})`);
  if (mapsUrl) lines.push(`🗺️ Google Maps: ${mapsUrl}`);
  return lines.join('\n');
}

const HOUR_MS = 60 * 60 * 1000;

/**
 * Titik awal hari (00:00 WIB) untuk sebuah instant, dikembalikan sebagai Date UTC.
 * Dipakai sebagai batas absolut "ganti hari" (pergantian hari WIB).
 */
export function getWibStartOfDay(instant: Date = new Date()): Date {
  const wib = new Date(instant.getTime() + 7 * HOUR_MS);
  const y = wib.getUTCFullYear();
  const m = wib.getUTCMonth();
  const d = wib.getUTCDate();
  return new Date(Date.UTC(y, m, d, -7, 0, 0, 0));
}

export type ChatWindowReason =
  | 'SUPERVISOR'
  | 'OPEN'
  | 'NOT_YET_OPEN'
  | 'CLOSED_AFTER_COMPLETE'
  | 'PREVIOUS_DAY'
  | 'NO_ACTIVE_BOOKING';

export interface ChatWindowStatus {
  open: boolean;
  reason: ChatWindowReason;
  opensAt?: Date | null;
  closesAt?: Date | null;
}

/**
 * Evaluasi deterministik jendela akses chat untuk SATU jadwal (pure function).
 *
 * - Non-supervisor: terbuka mulai `openHoursBefore` jam sebelum jam treatment,
 *   tertutup `closeHoursAfter` jam setelah treatment diselesaikan, dan tertutup
 *   total saat pergantian hari WIB (00:00) — batas ganti hari menang atas +N jam.
 * - Supervisor: selalu terbuka (override).
 *
 * Sengaja bebas regex / pencocokan string; keputusan murni dari state waktu & jadwal.
 */
export function evaluateChatWindowForBooking(
  bookingDate: Date | string | null | undefined,
  options: {
    now?: Date;
    isSupervisor?: boolean;
    completedAt?: Date | string | null;
    config?: StaffChatWindowConfig;
  } = {}
): ChatWindowStatus {
  const now = options.now ? new Date(options.now) : new Date();
  if (options.isSupervisor) return { open: true, reason: 'SUPERVISOR' };

  const config = options.config || { openHoursBefore: 3, closeHoursAfter: 1 };

  if (!bookingDate) return { open: false, reason: 'NO_ACTIVE_BOOKING' };
  const booking = new Date(bookingDate);
  if (isNaN(booking.getTime())) return { open: false, reason: 'NO_ACTIVE_BOOKING' };

  // Batas ganti hari: jadwal dari hari sebelum hari ini WIB ditutup total.
  if (getWibStartOfDay(booking).getTime() < getWibStartOfDay(now).getTime()) {
    return { open: false, reason: 'PREVIOUS_DAY' };
  }

  const opensAt = new Date(booking.getTime() - config.openHoursBefore * HOUR_MS);
  if (now.getTime() < opensAt.getTime()) {
    return { open: false, reason: 'NOT_YET_OPEN', opensAt };
  }

  const completedAt = options.completedAt ? new Date(options.completedAt) : null;
  if (completedAt && !isNaN(completedAt.getTime())) {
    const closesAt = new Date(completedAt.getTime() + config.closeHoursAfter * HOUR_MS);
    if (now.getTime() > closesAt.getTime()) {
      return { open: false, reason: 'CLOSED_AFTER_COMPLETE', closesAt };
    }
    return { open: true, reason: 'OPEN', opensAt, closesAt };
  }

  return { open: true, reason: 'OPEN', opensAt };
}

export class StaffReservationService {
  /**
   * Radius (km) titik berangkat dianggap "klinik". Di luar radius ini, URL
   * koordinat presisi Bidan disembunyikan dari pasien.
   *
   * TODO(tenant-aware): pindahkan ke `ClinicPolicy` bila tiap tenant butuh ambang
   * berbeda (Confirmation Gate). Dicatat di docs/KNOWN_ISSUES.md.
   */
  static readonly PRIVACY_NEAR_CLINIC_KM = 1.5;

  /**
   * Menghitung rentang waktu 00:00:00 s/d 23:59:59 dalam zona waktu WIB untuk tanggal tertentu (hari ini, besok, atau spesifik YYYY-MM-DD).
   */
  static getWibDateRange(targetDateParam?: string): {
    startOfDay: Date;
    endOfDay: Date;
    dateStr: string;
    formattedDate: string;
    isToday: boolean;
    isTomorrow: boolean;
  } {
    const now = new Date();
    const wibMs = now.getTime() + 7 * 60 * 60 * 1000;
    const targetDate = new Date(wibMs);
    let isToday = true;
    let isTomorrow = false;
    if (targetDateParam === 'tomorrow') {
      targetDate.setUTCDate(targetDate.getUTCDate() + 1);
      isToday = false;
      isTomorrow = true;
    } else if (targetDateParam && targetDateParam !== 'today') {
      const match = targetDateParam.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
      if (match) {
        const y = parseInt(match[1], 10);
        const m = parseInt(match[2], 10) - 1;
        const d = parseInt(match[3], 10);
        targetDate.setUTCFullYear(y, m, d);
        const todayWib = new Date(wibMs);
        const tomorrowWib = new Date(wibMs + 24 * 60 * 60 * 1000);
        const targetStr = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const todayStr = `${todayWib.getUTCFullYear()}-${String(todayWib.getUTCMonth() + 1).padStart(2, '0')}-${String(todayWib.getUTCDate()).padStart(2, '0')}`;
        const tomorrowStr = `${tomorrowWib.getUTCFullYear()}-${String(tomorrowWib.getUTCMonth() + 1).padStart(2, '0')}-${String(tomorrowWib.getUTCDate()).padStart(2, '0')}`;
        isToday = targetStr === todayStr;
        isTomorrow = targetStr === tomorrowStr;
      }
    }
    const targetYear = targetDate.getUTCFullYear();
    const targetMonth = targetDate.getUTCMonth();
    const targetDay = targetDate.getUTCDate();
    const startOfDay = new Date(Date.UTC(targetYear, targetMonth, targetDay, -7, 0, 0, 0));
    const endOfDay = new Date(Date.UTC(targetYear, targetMonth, targetDay, 16, 59, 59, 999));
    const monthStr = String(targetMonth + 1).padStart(2, '0');
    const dayStr = String(targetDay).padStart(2, '0');
    const dateStr = `${targetYear}-${monthStr}-${dayStr}`;
    const displayDate = new Date(Date.UTC(targetYear, targetMonth, targetDay, 0, 0, 0));
    const formattedDate = displayDate.toLocaleDateString('id-ID', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
    return { startOfDay, endOfDay, dateStr, formattedDate, isToday, isTomorrow };
  }

  /**
   * Mengambil daftar tugas reservasi khusus milik staff ini untuk hari ini/besok/tanggal tertentu,
   * diperkaya dengan alamat, data anak/bayi, navigasi turn-by-turn Maps, rincian harga,
   * dan perhitungan jarak berantai sekuensial (Klinik -> Pasien 1 -> Pasien 2) via Haversine.
   * Catatan keamanan: Nomor HP customer SENGAJA TIDAK di-select dari database (masking layer).
   */
  static async getTodayTasks(
    staffId: string,
    tenantId = DEFAULT_TENANT_ID,
    scope: 'mine' | 'all' = 'mine',
    isSupervisor = false,
    targetDateParam?: string
  ): Promise<StaffTaskItem[]> {
    if (!staffId) return [];

    const { startOfDay, endOfDay } = this.getWibDateRange(targetDateParam);
    const now = new Date();
    const chatWindowConfig = await getStaffChatWindowConfig(tenantId);
    const watchdogSettings = await getDelayWatchdogSettings(tenantId);

    try {
      const whereCondition: any = {
        tenant_id: tenantId,
        booking_date: { gte: startOfDay, lte: endOfDay },
        status: { notIn: ['cancelled', 'rejected'] },
        customer: { is_sandbox_test: false },
      };

      if (scope !== 'all' || !isSupervisor) {
        whereCondition.assigned_staff_id = staffId;
      }

      const rows = await prisma.reservation.findMany({
        where: whereCondition,
        select: {
          id: true,
          treatment_detail: true,
          treatment_category: true,
          booking_date: true,
          duration_minutes: true,
          status: true,
          purchase_value: true,
          discount_amount: true,
          delivery_fee: true,
          purchase_occurred_at: true,
          payment_verified_at: true,
          updated_at: true,
          otw_sent_at: true,
          arrived_at: true,
          payment_method: true,
          proof_url: true,
          receipt_reference: true,
          receipt_amount: true,
          items: { select: { price: true } },
          assigned_staff: {
            select: {
              id: true,
              name: true,
              role: true,
              base_lat: true,
              base_lng: true,
              base_address: true,
            },
          },
          customer: {
            select: {
              name: true,
              lat: true,
              lng: true,
              kelurahan: true,
              kecamatan: true,
              kota: true,
              location_source: true,
              distance_km: true,
              ongkir: true,
              preferences: true,
              profile_picture_url: true,
              children: {
                select: {
                  name: true,
                  raw_age_text: true,
                  birth_date: true,
                  age_months_at_registration: true,
                  created_at: true,
},
              },
              // phone: TIDAK di-select dari DB untuk privasi data customer
              conversations: {
                select: { id: true },
                orderBy: { updated_at: 'desc' },
                take: 1,
              },
            },
          },
          children: {
            select: {
              name: true,
              raw_age_text: true,
              birth_date: true,
              age_months_at_registration: true,
              created_at: true,
            },
          },
          customer_address: true,
        },
        orderBy: { booking_date: 'asc' },
      });

      const circuityFactor = parseFloat(process.env.HAVERSINE_CIRCUITY_FACTOR || '1.60');

      // Fase 1.1/1.2: itinerary berantai dihitung SEKALI, SEKUENSIAL, dan per-terapis.
      // - Per-terapis: rute pasien terapis B TIDAK dihitung dari pasien terakhir terapis A
      //   (bug pada view supervisor scope=all).
      // - Sekuensial: Promise.all + mutasi prevCoords bersifat race (urutan tak deterministik).
      // Fallback jarak Klinik→Pasien #1 tetap memakai sumber resmi tenant-aware
      // (deliveryService.calculateDelivery: ORS + tier DB); Haversine last-resort bila gagal.
      type ItineraryEntry = {
        distanceKm: number | null;
        distanceSource: 'CLINIC' | 'PREVIOUS_PATIENT' | null;
        originName: string | null;
      };
      const itineraryById = new Map<string, ItineraryEntry>();
      const clinicLoc = await getClinicLocationAsync(tenantId);
      const clinicCoords = { lat: clinicLoc.lat, lng: clinicLoc.lng };
      const clinicName = clinicLoc.name || 'Klinik';
      {
        const { deliveryService } = await import('./delivery.service');
        const trackerByStaff = new Map<
          string,
          { coords: Coordinates; originName: string; isFirst: boolean }
        >();
        for (const r of rows) {
          const c = r.customer;
          const addr = (r as any).customer_address;
          const staffKey = (r as any).assigned_staff?.id || 'unassigned';
          const tracker = trackerByStaff.get(staffKey) || {
            coords: clinicCoords,
            originName: clinicName,
            isFirst: true,
          };
          // D5(a): waypoint itinerary memakai resolver koordinat yang sama dengan kartu.
          const nav = resolveTaskNavCoords({
            effectiveAddr: buildEffectiveTaskAddress(addr, c),
            rawCard: addr,
            customer: c,
            isActive: isActiveReservation(r),
          });
          const lat = nav.lat;
          const lng = nav.lng;

          if (typeof lat !== 'number' || typeof lng !== 'number') {
            // Tanpa koordinat: fallback distance_km, route tak berlanjut (waypoint diabaikan).
            itineraryById.set(r.id, {
              distanceKm: addr?.distance_km ?? c?.distance_km ?? null,
              distanceSource: 'CLINIC',
              originName: clinicName,
            });
            continue;
          }

          const currentCoords: Coordinates = { lat, lng };
          if (tracker.isFirst) {
            let dist: number | null = addr?.distance_km ?? c?.distance_km ?? null;
            if (dist == null) {
              try {
                const calc = await deliveryService.calculateDelivery({ lat, lng }, undefined, tenantId);
                if (typeof calc?.distanceKm === 'number') dist = calc.distanceKm;
              } catch (e: any) {
                console.warn(`[STAFF ITINERARY] calculateDelivery gagal untuk reservasi ${r.id}, pakai fallback Haversine: ${e?.message || e}`);
              }
            }
            if (dist == null) {
              dist = parseFloat((calculateHaversineDistance(tracker.coords, currentCoords) * circuityFactor).toFixed(1));
            }
            itineraryById.set(r.id, {
              distanceKm: dist,
              distanceSource: 'CLINIC',
              originName: clinicName,
            });
          } else {
            const straightKm = calculateHaversineDistance(tracker.coords, currentCoords);
            itineraryById.set(r.id, {
              distanceKm: parseFloat((straightKm * circuityFactor).toFixed(1)),
              distanceSource: 'PREVIOUS_PATIENT',
              originName: tracker.originName,
            });
          }
          tracker.coords = currentCoords;
          tracker.originName = c?.name
            ? c.name.toLowerCase().startsWith('bunda')
              ? c.name
              : `Bunda ${c.name}`
            : 'Pasien Sebelumnya';
          tracker.isFirst = false;
          trackerByStaff.set(staffKey, tracker);
        }
      }

      // Perhitungan keterlambatan departure watchdog — satu seam domain yang
      // sama dengan service watchdog (anti-divergensi angka HP bidan vs admin).
      // Dikhususkan untuk Staff Terapis; tugas non-terapis/unassigned tidak dihitung telat.
      const therapistTasks = rows
        .filter((r) => isStaffTherapistRole((r as any).assigned_staff?.role))
        .map((r) => {
          const cardAddr = (r as any).customer_address;
          // D5(a): angka telat di HP bidan & banner admin memakai titik yang sama.
          const nav = resolveTaskNavCoords({
            effectiveAddr: buildEffectiveTaskAddress(cardAddr, r.customer),
            rawCard: cardAddr,
            customer: r.customer,
            isActive: isActiveReservation(r),
          });
          return {
            id: r.id,
            staffId: (r as any).assigned_staff?.id || null,
            staffBase: (r as any).assigned_staff
              ? {
                  lat: (r as any).assigned_staff.base_lat,
                  lng: (r as any).assigned_staff.base_lng,
                  address: (r as any).assigned_staff.base_address,
                }
              : null,
            customerLat: nav.lat,
            customerLng: nav.lng,
            address: cardAddr?.address || null,
            patientName: r.customer?.name || null,
            bookingDate: r.booking_date,
            durationMinutes: (r as any).duration_minutes,
            status: r.status,
            arrivedAt: (r as any).arrived_at,
            hasDeparted: Boolean((r as any).otw_sent_at),
            hasArrived: Boolean((r as any).arrived_at),
          };
        });

      const delayByReservationId = computeItineraryDelays({
        tasks: therapistTasks,
        clinicLocation: clinicLoc,
        now,
        toleranceMinutes: watchdogSettings.toleranceMinutes,
        criticalExtraMinutes: watchdogSettings.criticalExtraMinutes,
        maxPrevOriginGapHours: watchdogSettings.maxPrevOriginGapHours,
      });

      return Promise.all(
        rows.map(async (r) => {
        const cust = r.customer;
        const addr = (r as any).customer_address;
        const effectiveAddr = buildEffectiveTaskAddress(addr, cust);
        // FIX nyasar 2026-10-11: label sumber harus mengikuti entitas yang
        // benar-benar menyuplai koordinat. Alamat reservasi bisa kosong
        // koordinat (manual_staff tanpa pin) — bila begitu, label wajib turun
        // dari data customer (gps_pin shareloc), bukan dari alamat kosong.
        const locPrec = resolveTaskLocationPrecedence({ effectiveAddr, customer: cust });
        const housePhotoUrl = locPrec.housePhotoUrl;
        const isFieldVerified = locPrec.isFieldVerified;
        const needsMoveConfirmation = Boolean((cust?.preferences as any)?.needs_move_confirmation);
        // D5(a): satu resolver navigasi (kartu/itinerary/watchdog) — pin profil
        // lebih baru hanya menggeser KOORDINAT, teks alamat tetap A-015.
        const nav = resolveTaskNavCoords({
          effectiveAddr,
          rawCard: addr,
          customer: cust,
          isActive: isActiveReservation(r),
        });
        const locationSource = nav.locationSource;
        const lat = nav.lat;
        const lng = nav.lng;
        const addressText = buildAddressText(effectiveAddr || {});
        const { mapsUrl, navigationUrl } = buildMapsUrls(lat, lng, locationSource, addressText);

        const itinerary = itineraryById.get(r.id) || {
          distanceKm: cust?.distance_km ?? null,
          distanceSource: 'CLINIC' as const,
          originName: clinicName,
        };
        const distanceKm = itinerary.distanceKm;
        const distanceSource = itinerary.distanceSource;
        const originName = itinerary.originName;

        // Fase 1.1: anak spesifik reservasi (fallback profil customer) — lihat selectTaskChildren.
        const childrenList = selectTaskChildren(r.children, cust?.children);

        // Pricing kanonis: diskon + ongkir snapshot dihitung di satu seam.
        const pricing = await buildStaffTaskPricing(
          { ...(r as any), customer: cust ?? (r as any).customer },
          tenantId,
          'today'
        );

        return {
          reservationId: r.id,
          customerName: cust?.name || null,
          treatmentDetail: r.treatment_detail,
          treatmentCategory: r.treatment_category || null,
          bookingDate: r.booking_date,
          status: r.status,
          otwSentAt: (r as any).otw_sent_at || null,
          arrivedAt: (r as any).arrived_at || null,
          conversationId: cust?.conversations?.[0]?.id || null,
          mapsUrl,
          navigationUrl,
          address: {
            kelurahan: effectiveAddr?.kelurahan || cust?.kelurahan || null,
            kecamatan: effectiveAddr?.kecamatan || cust?.kecamatan || null,
            kota: effectiveAddr?.kota || cust?.kota || null,
            lat: lat ?? null,
            lng: lng ?? null,
            distanceKm,
            estimatedMinutes: estimateTravelDurationMinutes(distanceKm),
            distanceSource,
            originName,
            fullText: addressText,
            housePhotoUrl,
            isFieldVerified,
            needsMoveConfirmation,
            landmark: (effectiveAddr as any)?.landmark || (cust?.preferences as any)?.landmark || null,
            addressDetail: (effectiveAddr as any)?.address || (cust?.preferences as any)?.address || (cust?.preferences as any)?.full_address || null,
            locationSource,
            addressSource: nav.addressSource,
            addressUpdatedAt: nav.addressUpdatedAt,
          },
          children: childrenList,
          pricing,
          shareLocationText: buildShareText(
            cust?.name || null,
            addressText,
            r.treatment_detail,
            mapsUrl,
            pricing
          ),
          customerProfilePictureUrl: cust?.profile_picture_url || null,
          assignedStaff: (r as any).assigned_staff
            ? {
                id: (r as any).assigned_staff.id,
                name: (r as any).assigned_staff.name,
                role: (r as any).assigned_staff.role,
              }
            : null,
          customerStats: {
            totalTreatments: 1,
          },
          delay: delayByReservationId.get(r.id),
          chatWindow: this.buildChatWindowForTask(
            r.booking_date,
            r.status,
            r.purchase_occurred_at,
            (r as any).updated_at,
            isSupervisor,
            chatWindowConfig,
            now
          ),
        };
      })
      );
    } catch (err: any) {
      console.error('[STAFF RESERVATION] Error fetching today tasks:', err.message);
      return [];
    }
  }

  /**
   * Serialisasi status jendela chat untuk payload task (server-driven).
   * Supervisor selalu 'open' agar UI tidak menonaktifkan tombol bagi pengawas.
   */
  private static buildChatWindowForTask(
    bookingDate: Date | null,
    status: string | null,
    purchaseOccurredAt: Date | null,
    updatedAt: Date | null,
    isSupervisor: boolean,
    config: StaffChatWindowConfig,
    now: Date
  ): StaffTaskItem['chatWindow'] {
    const isCompleted = ['completed', 'selesai'].includes((status || '').toLowerCase());
    const completedAt = isCompleted ? purchaseOccurredAt || updatedAt || null : null;
    const s = evaluateChatWindowForBooking(bookingDate, {
      now,
      isSupervisor,
      completedAt,
      config,
    });
    return {
      open: s.open,
      reason: s.reason,
      opensAt: s.opensAt ? s.opensAt.toISOString() : null,
      closesAt: s.closesAt ? s.closesAt.toISOString() : null,
    };
  }

  /**
   * Mengambil daftar jadwal reservasi masa depan (hari esok dan seterusnya) milik staff.
   * Bersifat jadwal saja (read-only), TIDAK memiliki akses atau menyertakan conversationId/chat.
   */
  static async getUpcomingSchedule(
    staffId: string,
    tenantId = DEFAULT_TENANT_ID,
    daysAhead = 30
  ): Promise<StaffTaskItem[]> {
    if (!staffId) return [];

    const { startOfDay: tomorrow } = this.getWibDateRange('tomorrow');
    const maxEnd = this.getWibDateRange(
      (() => {
        const d = new Date(tomorrow.getTime() + daysAhead * 24 * 60 * 60 * 1000);
        return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
      })()
    ).endOfDay;

    try {
      const rows = await prisma.reservation.findMany({
        where: {
          tenant_id: tenantId,
          assigned_staff_id: staffId,
          booking_date: { gte: tomorrow, lte: maxEnd },
          status: { notIn: ['cancelled', 'rejected'] },
          customer: { is_sandbox_test: false },
        },
        select: {
          id: true,
          treatment_detail: true,
          treatment_category: true,
          booking_date: true,
          status: true,
          purchase_value: true,
          discount_amount: true,
          delivery_fee: true,
          purchase_occurred_at: true,
          payment_verified_at: true,
          payment_method: true,
          proof_url: true,
          receipt_reference: true,
          receipt_amount: true,
          items: { select: { price: true } },
          customer: {
            select: {
              name: true,
              lat: true,
              lng: true,
              kelurahan: true,
              kecamatan: true,
              kota: true,
              location_source: true,
              distance_km: true,
              ongkir: true,
              preferences: true,
              profile_picture_url: true,
              children: {
                select: {
                  name: true,
                  raw_age_text: true,
                  birth_date: true,
                  age_months_at_registration: true,
                  created_at: true,
},
              },
            },
          },
          children: {
            select: {
              name: true,
              raw_age_text: true,
              birth_date: true,
              age_months_at_registration: true,
              created_at: true,
            },
          },
          customer_address: true,
        },
        orderBy: { booking_date: 'asc' },
      });

      const circuityFactor = parseFloat(process.env.HAVERSINE_CIRCUITY_FACTOR || '1.60');

      // Fase 1.2: itinerary dihitung SEKALI & SEKUENSIAL (bukan di dalam Promise.all yang
      // memutasi waypoint bersama secara race). Rantai di-reset per (terapis, hari) sehingga
      // pasien pertama tiap hari SELALU dihitung dari Klinik. Fallback Klinik→Pasien #1
      // tetap memakai deliveryService.calculateDelivery (tenant-aware/ORS); Haversine last-resort.
      type ItineraryEntry = {
        distanceKm: number | null;
        distanceSource: 'CLINIC' | 'PREVIOUS_PATIENT' | null;
        originName: string | null;
      };
      const itineraryById = new Map<string, ItineraryEntry>();
      const clinicLoc = await getClinicLocationAsync(tenantId);
      const clinicCoords = { lat: clinicLoc.lat, lng: clinicLoc.lng };
      const clinicName = clinicLoc.name || 'Klinik';
      {
        const { deliveryService } = await import('./delivery.service');
        const trackerByKey = new Map<
          string,
          { coords: Coordinates; originName: string; isFirst: boolean }
        >();
        for (const r of rows) {
          const c = r.customer;
          const addr = (r as any).customer_address;
          const staffKey = (r as any).assigned_staff?.id || 'unassigned';
          const dateKey = r.booking_date ? new Date(r.booking_date).toISOString().split('T')[0] : '';
          const chainKey = `${staffKey}::${dateKey}`;
          const tracker = trackerByKey.get(chainKey) || {
            coords: clinicCoords,
            originName: clinicName,
            isFirst: true,
          };
          // D5(a): waypoint itinerary memakai resolver koordinat yang sama dengan kartu.
          const nav = resolveTaskNavCoords({
            effectiveAddr: buildEffectiveTaskAddress(addr, c),
            rawCard: addr,
            customer: c,
            isActive: isActiveReservation(r),
          });
          const lat = nav.lat;
          const lng = nav.lng;

          if (typeof lat !== 'number' || typeof lng !== 'number') {
            itineraryById.set(r.id, {
              distanceKm: addr?.distance_km ?? c?.distance_km ?? null,
              distanceSource: 'CLINIC',
              originName: clinicName,
            });
            continue;
          }

          const currentCoords: Coordinates = { lat, lng };
          if (tracker.isFirst) {
            let dist: number | null = addr?.distance_km ?? c?.distance_km ?? null;
            if (dist == null) {
              try {
                const calc = await deliveryService.calculateDelivery({ lat, lng }, undefined, tenantId);
                if (typeof calc?.distanceKm === 'number') dist = calc.distanceKm;
              } catch (e: any) {
                console.warn(`[STAFF ITINERARY] calculateDelivery gagal untuk reservasi ${r.id}, pakai fallback Haversine: ${e?.message || e}`);
              }
            }
            if (dist == null) {
              dist = parseFloat((calculateHaversineDistance(tracker.coords, currentCoords) * circuityFactor).toFixed(1));
            }
            itineraryById.set(r.id, {
              distanceKm: dist,
              distanceSource: 'CLINIC',
              originName: clinicName,
            });
          } else {
            const straightKm = calculateHaversineDistance(tracker.coords, currentCoords);
            itineraryById.set(r.id, {
              distanceKm: parseFloat((straightKm * circuityFactor).toFixed(1)),
              distanceSource: 'PREVIOUS_PATIENT',
              originName: tracker.originName,
            });
          }
          tracker.coords = currentCoords;
          tracker.originName = c?.name
            ? c.name.toLowerCase().startsWith('bunda')
              ? c.name
              : `Bunda ${c.name}`
            : 'Pasien Sebelumnya';
          tracker.isFirst = false;
          trackerByKey.set(chainKey, tracker);
        }
      }

      return Promise.all(
        rows.map(async (r) => {
        const cust = r.customer;
        const addr = (r as any).customer_address;
        const effectiveAddr = buildEffectiveTaskAddress(addr, cust);
        // FIX nyasar 2026-10-11: label sumber harus mengikuti entitas yang
        // benar-benar menyuplai koordinat. Alamat reservasi bisa kosong
        // koordinat (manual_staff tanpa pin) — bila begitu, label wajib turun
        // dari data customer (gps_pin shareloc), bukan dari alamat kosong.
        const locPrec = resolveTaskLocationPrecedence({ effectiveAddr, customer: cust });
        const housePhotoUrl = locPrec.housePhotoUrl;
        const isFieldVerified = locPrec.isFieldVerified;
        const needsMoveConfirmation = Boolean((cust?.preferences as any)?.needs_move_confirmation);
        // D5(a): satu resolver navigasi (kartu/itinerary/watchdog) — pin profil
        // lebih baru hanya menggeser KOORDINAT, teks alamat tetap A-015.
        const nav = resolveTaskNavCoords({
          effectiveAddr,
          rawCard: addr,
          customer: cust,
          isActive: isActiveReservation(r),
        });
        const locationSource = nav.locationSource;
        const lat = nav.lat;
        const lng = nav.lng;
        const addressText = buildAddressText(effectiveAddr || {});
        const { mapsUrl, navigationUrl } = buildMapsUrls(lat, lng, locationSource, addressText);

        const itinerary = itineraryById.get(r.id) || {
          distanceKm: cust?.distance_km ?? null,
          distanceSource: 'CLINIC' as const,
          originName: clinicName,
        };
        const distanceKm = itinerary.distanceKm;
        const distanceSource = itinerary.distanceSource;
        const originName = itinerary.originName;

        // Fase 1.1: anak spesifik reservasi (fallback profil customer) — lihat selectTaskChildren.
        const childrenList = selectTaskChildren(r.children, cust?.children);

        const pricing = await buildStaffTaskPricing(
          { ...(r as any), customer: cust ?? (r as any).customer },
          tenantId,
          'upcoming'
        );

        return {
          reservationId: r.id,
          customerName: cust?.name || null,
          treatmentDetail: r.treatment_detail,
          treatmentCategory: r.treatment_category || null,
          bookingDate: r.booking_date,
          status: r.status,
          conversationId: null, // DILARANG: Tidak ada akses chat untuk jadwal masa depan
          mapsUrl,
          navigationUrl,
          address: {
            kelurahan: effectiveAddr?.kelurahan || cust?.kelurahan || null,
            kecamatan: effectiveAddr?.kecamatan || cust?.kecamatan || null,
            kota: effectiveAddr?.kota || cust?.kota || null,
            lat: lat ?? null,
            lng: lng ?? null,
            distanceKm,
            estimatedMinutes: estimateTravelDurationMinutes(distanceKm),
            distanceSource,
            originName,
            fullText: addressText,
            housePhotoUrl,
            isFieldVerified,
            needsMoveConfirmation,
            landmark: (effectiveAddr as any)?.landmark || (cust?.preferences as any)?.landmark || null,
            addressDetail: (effectiveAddr as any)?.address || (cust?.preferences as any)?.address || (cust?.preferences as any)?.full_address || null,
            locationSource,
            addressSource: nav.addressSource,
            addressUpdatedAt: nav.addressUpdatedAt,
          },
          children: childrenList,
          pricing,
          shareLocationText: null,
          customerProfilePictureUrl: cust?.profile_picture_url || null,
        };
      })
      );
    } catch (err: any) {
      console.error('[STAFF RESERVATION] Error fetching upcoming schedule:', err.message);
      return [];
    }
  }

  /**
   * Mengambil riwayat jadwal & treatment yang sudah selesai dilakukan oleh staff.
   * (Status COMPLETED atau pembayaran lunas atau tanggal sebelum hari ini).
   */
  static async getCompletedTasks(
    staffId: string,
    tenantId = DEFAULT_TENANT_ID,
    daysPast = 60
  ): Promise<StaffTaskItem[]> {
    if (!staffId) return [];

    const { startOfDay } = this.getWibDateRange('today');
    const minDate = new Date(startOfDay.getTime() - daysPast * 24 * 60 * 60 * 1000);
    const now = new Date();
    const chatWindowConfig = await getStaffChatWindowConfig(tenantId);
    const watchdogSettings = await getDelayWatchdogSettings(tenantId);

    try {
      const rows = await prisma.reservation.findMany({
        where: {
          tenant_id: tenantId,
          assigned_staff_id: staffId,
          status: { notIn: ['cancelled', 'rejected'] },
          customer: { is_sandbox_test: false },
          OR: [
            { status: { in: ['completed', 'COMPLETED', 'selesai', 'SELESAI'] } },
            { purchase_occurred_at: { not: null } },
            {
              booking_date: {
                lt: startOfDay,
                gte: minDate,
              },
            },
          ],
        },
        select: {
          id: true,
          treatment_detail: true,
          treatment_category: true,
          booking_date: true,
          status: true,
          purchase_value: true,
          discount_amount: true,
          delivery_fee: true,
          purchase_occurred_at: true,
          payment_verified_at: true,
          updated_at: true,
          otw_sent_at: true,
          arrived_at: true,
          payment_method: true,
          proof_url: true,
          receipt_reference: true,
          receipt_amount: true,
          items: { select: { price: true } },
          customer: {
            select: {
              name: true,
              lat: true,
              lng: true,
              kelurahan: true,
              kecamatan: true,
              kota: true,
              location_source: true,
              distance_km: true,
              ongkir: true,
              preferences: true,
              profile_picture_url: true,
              children: {
                select: {
                  name: true,
                  raw_age_text: true,
                  birth_date: true,
                  age_months_at_registration: true,
                  created_at: true,
},
              },
              conversations: {
                select: { id: true },
                orderBy: { updated_at: 'desc' },
                take: 1,
              },
            },
          },
          children: {
            select: {
              name: true,
              raw_age_text: true,
              birth_date: true,
              age_months_at_registration: true,
              created_at: true,
            },
          },
          customer_address: true,
        },
        orderBy: { booking_date: 'desc' },
      });

      return Promise.all(
        rows.map(async (r) => {
        const cust = r.customer;
        const addr = (r as any).customer_address;
        const effectiveAddr = buildEffectiveTaskAddress(addr, cust);
        // FIX nyasar 2026-10-11: label sumber harus mengikuti entitas yang
        // benar-benar menyuplai koordinat. Alamat reservasi bisa kosong
        // koordinat (manual_staff tanpa pin) — bila begitu, label wajib turun
        // dari data customer (gps_pin shareloc), bukan dari alamat kosong.
        const locPrec = resolveTaskLocationPrecedence({ effectiveAddr, customer: cust });
        const housePhotoUrl = locPrec.housePhotoUrl;
        const isFieldVerified = locPrec.isFieldVerified;
        const needsMoveConfirmation = Boolean((cust?.preferences as any)?.needs_move_confirmation);
        // D5(a): satu resolver navigasi (kartu/itinerary/watchdog) — pin profil
        // lebih baru hanya menggeser KOORDINAT, teks alamat tetap A-015.
        const nav = resolveTaskNavCoords({
          effectiveAddr,
          rawCard: addr,
          customer: cust,
          // Riwayat selesai: pin baru tidak boleh menggeser titik kunjungan yang sudah terjadi.
          isActive: false,
        });
        const locationSource = nav.locationSource;
        const lat = nav.lat;
        const lng = nav.lng;
        const addressText = buildAddressText(effectiveAddr || {});
        const { mapsUrl, navigationUrl } = buildMapsUrls(lat, lng, locationSource, addressText);

        const distanceKm = effectiveAddr?.distance_km ?? cust?.distance_km ?? null;

        // Fase 1.1: anak spesifik reservasi (fallback profil customer) — lihat selectTaskChildren.
        const childrenList = selectTaskChildren(r.children, cust?.children);

        // Invariant: LUNAS = verifikasi kasir (payment_verified_at). purchase_occurred_at = waktu event, BUKAN bukti lunas.
        // Status 'completed' TIDAK menyiratkan lunas. Pricing kanonis menangani label.
        const pricing = await buildStaffTaskPricing(
          { ...(r as any), customer: cust ?? (r as any).customer },
          tenantId,
          'completed'
        );

        return {
          reservationId: r.id,
          customerName: cust?.name || null,
          treatmentDetail: r.treatment_detail,
          treatmentCategory: r.treatment_category || null,
          bookingDate: r.booking_date,
          status: r.status,
          otwSentAt: (r as any).otw_sent_at || null,
          arrivedAt: (r as any).arrived_at || null,
          conversationId: cust?.conversations?.[0]?.id || null,
          mapsUrl,
          navigationUrl,
          address: {
            kelurahan: effectiveAddr?.kelurahan || cust?.kelurahan || null,
            kecamatan: effectiveAddr?.kecamatan || cust?.kecamatan || null,
            kota: effectiveAddr?.kota || cust?.kota || null,
            lat: lat ?? null,
            lng: lng ?? null,
            distanceKm,
            estimatedMinutes: estimateTravelDurationMinutes(distanceKm),
            distanceSource: 'CLINIC',
            originName: 'Klinik',
            fullText: addressText,
            housePhotoUrl,
            isFieldVerified,
            needsMoveConfirmation,
            landmark: (effectiveAddr as any)?.landmark || (cust?.preferences as any)?.landmark || null,
            addressDetail: (effectiveAddr as any)?.address || (cust?.preferences as any)?.address || (cust?.preferences as any)?.full_address || null,
            locationSource,
            addressSource: nav.addressSource,
            addressUpdatedAt: nav.addressUpdatedAt,
          },
          children: childrenList,
          pricing,
          shareLocationText: null,
          customerProfilePictureUrl: cust?.profile_picture_url || null,
          chatWindow: this.buildChatWindowForTask(
            r.booking_date,
            r.status,
            r.purchase_occurred_at,
            (r as any).updated_at,
            false,
            chatWindowConfig,
            now
          ),
        };
      })
      );
    } catch (err: any) {
      console.error('[STAFF RESERVATION] Error fetching completed tasks:', err.message);
      return [];
    }
  }

  /**
   * Render terpadu pesan perjalanan terapis (OTW / tiba di lokasi):
   * 1. Sanitasi nama pasien (anti-sapaan ganda "Bunda Bunda") + fallback "Bunda".
   * 2. Substitusi placeholder template tenant (data-driven, bisa diedit Super Admin).
   * 3. Jaring pengaman deterministik `Bunda Bunda` -> `Bunda`.
   * 4. Sematkan tanda tangan `~ [Nama Terapis]` di baris paling bawah (idempoten).
   *
   * Placeholder OPSIONAL (plan 2026-09-30, kontrol keberangkatan): `{etaMinutes}`,
   * `{arrivalWib}`, `{departMapsUrl}`. Bila tak diberikan → diganti string kosong
   * (template lama tetap valid; tak ada placeholder menggantung).
   */
  /**
   * Helper internal untuk mendapatkan nama klinik yang sah dan manusiawi:
   * 1. Prioritas per-tenant via Tenant.settings.brand.businessName
   * 2. Fallback tenant.name dari database
   * 3. Jaring pengaman deterministik: bila bernilai "Default Clinic" / kosong -> fallback "Kala Moms and Baby Spa"
   */
  private static async resolveClinicName(tenantId: string = DEFAULT_TENANT_ID): Promise<string> {
    const FALLBACK_NAME = 'Kala Moms and Baby Spa';
    try {
      const brand = await getBrandIdentityAsync(tenantId);
      if (brand?.businessName && !/default[\s_-]*clinic/i.test(brand.businessName)) {
        return brand.businessName.trim();
      }
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { name: true },
      });
      if (tenant?.name && !/default[\s_-]*clinic/i.test(tenant.name)) {
        return tenant.name.trim();
      }
    } catch (_scErr2) {
      logBestEffortError('staff_reservation.tenant_findUnique', _scErr2);
    }
    return FALLBACK_NAME;
  }

  /**
   * Render terpadu pesan perjalanan terapis (OTW / tiba di lokasi):
   * 1. Sanitasi nama pasien (anti-sapaan ganda "Bunda Bunda") + fallback "Bunda".
   * 2. Substitusi placeholder template tenant (data-driven, bisa diedit Super Admin).
   * 3. Jaring pengaman deterministik `Bunda Bunda` -> `Bunda`.
   * 4. Jaring pengaman deterministik: singkirkan nama dummy "Default Clinic".
   * 5. Sematkan tanda tangan `~ [Nama Terapis]` di baris paling bawah (idempoten).
   *
   * Placeholder OPSIONAL: `{etaMinutes}`, `{arrivalWib}`, `{departMapsUrl}`.
   * Bila tak diberikan → diganti string kosong (template lama tetap valid; tak ada placeholder menggantung).
   */
  private static renderStaffTripMessage(
    templateText: string,
    params: {
      patientName: string;
      therapistName: string;
      clinicName: string;
      etaMinutes?: number | null;
      arrivalWib?: string | null;
      departMapsUrl?: string | null;
    }
  ): string {
    const cleanName = sanitizeCustomerNameForGreeting(params.patientName || '') || 'Bunda';
    const therapistName = (params.therapistName || '').trim() || 'Bidan Terapis';
    const clinicName = (!params.clinicName || /default[\s_-]*clinic/i.test(params.clinicName))
      ? 'Kala Moms and Baby Spa'
      : params.clinicName.trim();

    const rendered = templateText
      .replace(/\{\{?patientName\}\}?/gi, cleanName)
      .replace(/\{\{?name\}\}?/gi, cleanName)
      .replace(/\{\{?therapistName\}\}?/gi, therapistName)
      .replace(/\{\{?clinicName\}\}?/gi, clinicName)
      .replace(/\{\{?etaMinutes\}\}?/gi, params.etaMinutes != null ? String(params.etaMinutes) : '')
      .replace(/\{\{?arrivalWib\}\}?/gi, params.arrivalWib || '')
      .replace(/\{\{?departMapsUrl\}\}?/gi, params.departMapsUrl || '')
      .replace(/Bunda\s+Bunda/gi, 'Bunda')
      // Sanitasi deterministik nama dummy "Default Clinic"
      .replace(/\bDefault\s+Clinic\b/gi, clinicName)
      .trim();
    return ensureStaffSignature(rendered, therapistName);
  }

  /**
   * Mengambil dan merender template pesan OTW (Menuju Lokasi) khusus tenant.
   * Mendukung kustomisasi dari Super Admin (`FollowUpTemplate` tipe `STAFF_OTW`).
   *
   * Sesuai mandat bisnis: pesan customer TIDAK boleh menambahkan estimasi tiba (ETA)
   * atau nama landmark otomatis karena dapat memberikan harapan palsu / kebingungan
   * pada pasien. Pesan dikirim secara personal & hangat dari Bidan ("Saya sudah...").
   */
  static async getOtwMessageText(
    tenantId: string = DEFAULT_TENANT_ID,
    params: {
      patientName: string;
      therapistName: string;
      etaMinutes?: number | null;
      arrivalWib?: string | null;
      departMapsUrl?: string | null;
      departLat?: number | null;
      departLng?: number | null;
    }
  ): Promise<string> {
    const therapistName = (params.therapistName || '').trim() || 'Bidan Terapis';

    const departure = await StaffReservationService.resolveDepartureShare(tenantId, {
      departMapsUrl: params.departMapsUrl,
      departLat: params.departLat,
      departLng: params.departLng,
    });
    const effectiveParams = {
      ...params,
      departMapsUrl: departure.shareUrl,
      departAreaText: departure.areaText,
    };

    try {
      // 1. Ambil template kustom tenant dari DB
      const customTpl = await prisma.followUpTemplate.findUnique({
        where: {
          tenant_id_type_variant: {
            tenant_id: tenantId,
            type: 'STAFF_OTW',
            variant: 1,
          },
        },
      });

      // 2. Ambil nama klinik tenant yang sah (anti "Default Clinic")
      const clinicName = await StaffReservationService.resolveClinicName(tenantId);

      // Default template OTW: pesan personal Bidan terapis, ramah & tanpa estimasi menit/landmark
      const templateText =
        customTpl?.text ||
        `Halo Bunda {patientName} 😊\n\nSaya sudah dalam perjalanan menuju rumah Bunda untuk treatmentnya yaa 🚗💨\nMohon ditunggu, Bun. Sampai bertemu sebentar lagi 🤍`;

      return StaffReservationService.renderStaffTripMessage(templateText, {
        patientName: params.patientName,
        therapistName,
        clinicName,
        etaMinutes: params.etaMinutes,
        arrivalWib: params.arrivalWib,
        departMapsUrl: effectiveParams.departMapsUrl,
      });
    } catch (err: any) {
      console.error('[STAFF RESERVATION] Error rendering OTW template:', err.message);
      return StaffReservationService.renderStaffTripMessage(
        `Halo Bunda {patientName} 😊\n\nSaya sudah dalam perjalanan menuju rumah Bunda untuk treatmentnya yaa 🚗💨\nMohon ditunggu, Bun. Sampai bertemu sebentar lagi 🤍`,
        { patientName: params.patientName, therapistName, clinicName: 'Kala Moms and Baby Spa' }
      );
    }
  }

  /**
   * Sisipkan blok estimasi/lokasi ke pesan OTW (plan 2026-09-30). Deterministik:
   * hanya ditambahkan bila data tersedia; tanda tangan tetap di baris paling bawah.
   * Bila template admin SUDAH memakai placeholder `{etaMinutes}`/`{arrivalWib}`/
   * `{departMapsUrl}`, blok TIDAK ditambahkan (anti-duplikasi).
   */
  private static appendEtaBlock(
    message: string,
    params: {
      etaMinutes?: number | null;
      arrivalWib?: string | null;
      departMapsUrl?: string | null;
      departAreaText?: string | null;
    }
  ): string {
    const hasEta = params.etaMinutes != null || !!params.arrivalWib;
    const hasLoc = !!params.departMapsUrl;
    const hasArea = !hasLoc && !!params.departAreaText;
    if (!hasEta && !hasLoc && !hasArea) return message;

    const lines: string[] = [];
    if (hasEta) {
      const parts: string[] = [];
      if (params.arrivalWib) parts.push(`Estimasi tiba ±${params.arrivalWib} WIB`);
      if (params.etaMinutes != null) parts.push(`~${params.etaMinutes} menit perjalanan`);
      lines.push(`⏱️ ${parts.join(' ')}`);
    }
    if (hasLoc) lines.push(`📍 Titik berangkat Bidan: ${params.departMapsUrl}`);
    else if (hasArea) lines.push(`📍 Berangkat menuju lokasi Bunda (${params.departAreaText})`);
    const block = lines.join('\n');

    // Sematkan sebelum tanda tangan (baris terakhir `~ Nama`), bila ada.
    const sigMatch = message.match(/\n~ .+$/);
    if (sigMatch && sigMatch.index != null) {
      const head = message.slice(0, sigMatch.index);
      const sig = message.slice(sigMatch.index);
      return `${head}\n${block}${sig}`;
    }
    return `${message}\n${block}`;
  }

  /**
   * Gerbang privasi domisili Bidan (plan 2026-10-02).
   *
   * Bila terapis berangkat dari luar radius klinik (rumah/kost pribadi), URL
   * koordinat presisi disembunyikan dan diganti nama area manusiawi. URL hanya
   * dikirim bila titik berangkat berada di sekitar klinik.
   *
   * Tenant-aware: koordinat pembanding dari `getClinicLocationAsync` (overlay
   * `Tenant.settings.clinicLocation`), bukan env global langsung.
   * Fail-open: koordinat clinic/berangkat tak valid → biarkan URL apa adanya.
   */
  private static async resolveDepartureShare(
    tenantId: string,
    params: { departMapsUrl?: string | null; departLat?: number | null; departLng?: number | null }
  ): Promise<{ shareUrl: string | null; areaText: string | null }> {
    const url = params.departMapsUrl || null;
    if (!url) return { shareUrl: null, areaText: null };

    const lat = Number(params.departLat);
    const lng = Number(params.departLng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      // Tanpa koordinat presisi, titik tidak dapat dinilai → kompatibel mundur:
      // pertahankan URL (pemanggil lama tidak mengirim lat/lng).
      return { shareUrl: url, areaText: null };
    }

    try {
      const clinic = await getClinicLocationAsync(tenantId);
      const distanceKm = calculateHaversineDistance(
        { lat, lng },
        { lat: clinic.lat, lng: clinic.lng }
      );
      if (distanceKm <= StaffReservationService.PRIVACY_NEAR_CLINIC_KM) {
        return { shareUrl: url, areaText: null };
      }
      return { shareUrl: null, areaText: resolveHumanAreaName(lat, lng) };
    } catch {
      // Fail-open: jangan pernah memblok pesan OTW karena kegagalan privasi.
      return { shareUrl: url, areaText: null };
    }
  }

  /**
   * Mengambil dan merender template pesan "Sudah Sampai" (kedatangan terapis).
   * Data-driven: template bisa dikustom Super Admin (`FollowUpTemplate` tipe
   * `STAFF_ARRIVAL`) — sama seperti `STAFF_OTW`, tanpa hardcode di kode.
   */
  static async getArrivalMessageText(
    tenantId: string = DEFAULT_TENANT_ID,
    params: { patientName: string; therapistName: string }
  ): Promise<string> {
    const therapistName = (params.therapistName || '').trim() || 'Bidan Terapis';
    try {
      const customTpl = await prisma.followUpTemplate.findUnique({
        where: {
          tenant_id_type_variant: {
            tenant_id: tenantId,
            type: 'STAFF_ARRIVAL',
            variant: 1,
          },
        },
      });

      const clinicName = await StaffReservationService.resolveClinicName(tenantId);

      const templateText =
        customTpl?.text ||
        `Halo Bunda {patientName}, saya {therapistName} dari {clinicName} sudah sampai di depan rumah/lokasi Bunda ya 🙏`;

      return StaffReservationService.renderStaffTripMessage(templateText, {
        patientName: params.patientName,
        therapistName,
        clinicName,
      });
    } catch (err: any) {
      console.error('[STAFF RESERVATION] Error rendering arrival template:', err.message);
      return StaffReservationService.renderStaffTripMessage(
        `Halo Bunda {patientName}, saya {therapistName} sudah sampai di depan rumah/lokasi Bunda ya 🙏`,
        { patientName: params.patientName, therapistName, clinicName: 'Kala Moms and Baby Spa' }
      );
    }
  }

  /**
   * Merender pesan status perjalanan terapis untuk CS (jawaban siap kirim saat
   * pasien bertanya "sudah sampai mana?"). Data-driven: nama area & ETA di-inject
   * dari state trip; template bisa dikustom Super Admin (`STAFF_TRIP_STATUS`).
   */
  static async getTripStatusMessageText(
    tenantId: string = DEFAULT_TENANT_ID,
    params: { patientName: string; areaName?: string | null; etaMinutes?: number | null; variantKey?: string }
  ): Promise<string> {
    const cleanName = sanitizeCustomerNameForGreeting(params.patientName || '');
    const areaName = (params.areaName || '').trim() || 'perjalanan menuju lokasi';
    const etaMinutes = params.etaMinutes != null && Number.isFinite(Number(params.etaMinutes))
      ? String(Math.max(1, Math.round(Number(params.etaMinutes))))
      : 'beberapa';
    try {
      const variant = (getRollingVariant(params.variantKey || params.patientName || '', new Date()) || 1);
      const customTpl = await prisma.followUpTemplate.findUnique({
        where: {
          tenant_id_type_variant: { tenant_id: tenantId, type: 'STAFF_TRIP_STATUS', variant },
        },
      });
      if (customTpl?.text) {
        return customTpl.text
          .replace(/\{\{?name\}\}?/gi, cleanName || 'Bunda')
          .replace(/\{\{?patientName\}\}?/gi, cleanName || 'Bunda')
          .replace(/\{\{?areaName\}\}?/gi, areaName)
          .replace(/\{\{?etaMinutes\}\}?/gi, etaMinutes);
      }
      return getRollingFollowUpMessage('STAFF_TRIP_STATUS', {
        name: cleanName,
        areaName,
        etaMinutes,
        index: variant - 1,
      }).text;
    } catch (err: any) {
      console.error('[STAFF RESERVATION] Error rendering trip status template:', err.message);
      return getRollingFollowUpMessage('STAFF_TRIP_STATUS', {
        name: cleanName,
        areaName,
        etaMinutes,
        index: 0,
      }).text;
    }
  }

  /**
   * Merender draf pesan pemberitahuan keterlambatan Bidan ke pasien (siap kirim CS).
   * Data-driven: estimasi menit & jam tiba di-inject; template bisa dikustom Super
   * Admin (`STAFF_TRIP_DELAY`). Nama template TIDAK hardcode di frontend.
   */
  static async getTripDelayMessageText(
    tenantId: string = DEFAULT_TENANT_ID,
    params: { patientName: string; delayMinutes?: number | null; arrivalTime?: string | null; variantKey?: string }
  ): Promise<string> {
    const cleanName = sanitizeCustomerNameForGreeting(params.patientName || '');
    const delayMinutes =
      params.delayMinutes != null && Number.isFinite(Number(params.delayMinutes))
        ? String(Math.max(1, Math.round(Number(params.delayMinutes))))
        : 'beberapa';
    const arrivalTime = (params.arrivalTime || '').trim() || 'sebentar lagi';
    try {
      const variant = getRollingVariant(params.variantKey || params.patientName || '', new Date()) || 1;
      const customTpl = await prisma.followUpTemplate.findUnique({
        where: {
          tenant_id_type_variant: { tenant_id: tenantId, type: 'STAFF_TRIP_DELAY', variant },
        },
      });
      if (customTpl?.text) {
        return customTpl.text
          .replace(/\{\{?name\}\}?/gi, cleanName || 'Bunda')
          .replace(/\{\{?patientName\}\}?/gi, cleanName || 'Bunda')
          .replace(/\{\{?delayMinutes\}\}?/gi, delayMinutes)
          .replace(/\{\{?arrivalTime\}\}?/gi, arrivalTime);
      }
      return getRollingFollowUpMessage('STAFF_TRIP_DELAY', {
        name: cleanName,
        delayMinutes,
        arrivalTime,
        index: variant - 1,
      }).text;
    } catch (err: any) {
      console.error('[STAFF RESERVATION] Error rendering trip delay template:', err.message);
      return getRollingFollowUpMessage('STAFF_TRIP_DELAY', {
        name: cleanName,
        delayMinutes,
        arrivalTime,
        index: 0,
      }).text;
    }
  }

  /**
   * Mencatat penyelesaian pembayaran transaksi homecare oleh terapis di lapangan.
   * Mendukung pembayaran Tunai (Cash) dan Non-Tunai (Transfer / QRIS) beserta upload bukti foto ringan (bukan HD).
   */
  static async recordPayment(params: {
    reservationId: string;
    staffId: string;
    staffName: string;
    tenantId?: string;
    paymentMethod: 'CASH' | 'TRANSFER' | 'QRIS';
    amount?: number;
    proofImageB64?: string;
    notes?: string;
    isSupervisor?: boolean;
  }): Promise<{ success: boolean; data?: any; error?: string }> {
    const {
      reservationId,
      staffId,
      staffName,
      tenantId = DEFAULT_TENANT_ID,
      paymentMethod,
      amount,
      proofImageB64,
      notes,
      isSupervisor = false,
    } = params;

    if (!reservationId || !staffId) {
      return { success: false, error: 'reservationId dan staffId wajib disertakan.' };
    }

    try {
      const reservation = await prisma.reservation.findUnique({
        where: { id: reservationId },
        include: {
          customer: {
            include: {
              conversations: {
                orderBy: { updated_at: 'desc' },
                take: 1,
              },
            },
          },
        },
      });

      if (!reservation) {
        return { success: false, error: 'Reservasi tidak ditemukan.' };
      }

      if (reservation.tenant_id !== tenantId) {
        return { success: false, error: 'Reservasi tidak ditemukan untuk klinik ini.' };
      }

      // Gate keras 6.1 (Data Hygiene): Pembayaran dan penyelesaian kunjungan wajib memiliki bidan (kecuali supervisor override)
      if (!isSupervisor && (!reservation.assigned_staff_id || reservation.assigned_staff_id !== staffId)) {
        return { success: false, error: 'Anda tidak memiliki hak akses untuk reservasi ini atau belum ada bidan yang ditugaskan.' };
      }

      // F4/Fase2: idempoten bila sudah verified; tolak legacy anomaly/bukti pending.
      if (isPaymentVerified(reservation)) {
        return { success: true, data: { reservationId: reservation.id, status: 'PAID', reservationStatus: reservation.status, purchaseValue: reservation.purchase_value, purchaseOccurredAt: reservation.purchase_occurred_at, paymentVerifiedAt: (reservation as any).payment_verified_at ?? null, paymentMethod: reservation.payment_method || paymentMethod, proofUrl: reservation.proof_url || null, completed: reservation.status === 'completed', alreadyPaid: true } };
      }
      if (isLegacyUnverifiedPayment(reservation) || hasSubmittedProofEvidence(reservation)) {
        return { success: false, error: 'Pembayaran berstatus menunggu verifikasi admin. Minta admin memverifikasi atau menandai belum bayar sebelum mencatat ulang.' };
      }

      // Kontrak: amount = total tunai di tangan terapis (treatment + ongkir).
      // KB-6: utamakan snapshot delivery_fee reservasi, fallback Customer.ongkir.
      const deliveryFee = resolveDeliveryFeeSnapshot(reservation as any);
      const discount = Math.max(0, Number((reservation as any).discount_amount) || 0);
      const purchaseValue =
        typeof (reservation as any).purchase_value === 'number'
          ? (reservation as any).purchase_value
          : 0;
      // Otoritas tagihan = purchase_value (GROSS) - diskon + ongkir.
      // `reservation_items` TIDAK dipakai sebagai otoritas: item tidak disinkronkan
      // pada jalur edit dan sering tidak lengkap.
      const netTreatment = Math.max(0, purchaseValue - discount);
      const expectedTotal = netTreatment + deliveryFee;
      const receivedAmount =
        amount != null && Number.isFinite(Number(amount))
          ? Math.round(Number(amount))
          : null;
      const now = new Date();

      // 1) SIMPAN BUKTI LEBIH DULU. Bukti finansial tidak boleh hilang hanya karena
      // nominal tidak cocok. Folder payment-proofs permanen (tidak ikut prune/retensi).
      let proofUrl: string | null = (reservation as any).proof_url ?? null;
      if (proofImageB64 && proofImageB64.startsWith('data:image/')) {
        const { mediaService } = await import('./media.service');
        const matches = proofImageB64.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
        const rawB64 = matches ? matches[2] : proofImageB64;
        const resized = await mediaService.resizeImageToMax(Buffer.from(rawB64, 'base64'), 800);
        const saved = await mediaService.savePaymentProof({
          tenantId,
          buffer: resized,
          mimeType: 'image/jpeg',
          fileName: `proof-${reservationId}.jpg`,
        });
        proofUrl = saved.hdUrl;
      }

      // 2) Evaluasi nominal. Mismatch TIDAK memblokir bukti dan TIDAK menandai Lunas:
      // simpan sebagai "Perlu Verifikasi" agar admin memutuskan.
      if (receivedAmount != null && receivedAmount !== Math.round(expectedTotal)) {
        const delta = receivedAmount - Math.round(expectedTotal);
        await prisma.reservation.update({ where: { id: reservationId }, data: { proof_url: proofUrl, payment_method: paymentMethod, receipt_amount: resolveReceiptAmountForStorage(receivedAmount) } });

        const { auditService } = await import('./audit.service');
        await auditService.logAdminAction({
          tenantId: tenantId || reservation.tenant_id || DEFAULT_TENANT_ID,
          apiKey: 'STAFF_SESSION',
          adminIdentity: staffName,
          action: 'STAFF_PAYMENT_MISMATCH',
          targetId: reservationId,
          payload: {
            expectedTotal,
            receivedAmount,
            delta,
            purchaseValue,
            discount,
            deliveryFee,
            proofUrl,
            paymentMethod,
            notes,
          },
        });

        if ((reservation as any).status === 'completed') await import('./sheets/sheets-sync.service').then(({ enqueueSheetsSyncBestEffort }) => enqueueSheetsSyncBestEffort(reservationId, tenantId, '[STAFF RESERVATION]')).catch((err: any) => {
          console.warn('[STAFF RESERVATION] Sheets sync enqueue gagal (best-effort):', err?.message || err);
        });

        return {
          success: true,
          data: {
            reservationId,
            status: 'AWAITING_VERIFICATION',
            expectedTotal,
            receivedAmount,
            delta,
            proofUrl,
            paymentMethod,
            message: 'Bukti tersimpan. Nominal belum cocok dan menunggu verifikasi admin.',
          },
        };
      }

      // 3) Cocok (atau nominal tidak dikirim oleh klien lama) → catat lunas.
      const totalCollected = receivedAmount != null ? receivedAmount : expectedTotal;
      // purchase_value disimpan sebagai GROSS agar rumus kanonis
      // (gross - discount + ongkir) tidak mengurangi diskon dua kali.
      // Untuk pembayaran yang cocok, nilai ini sama dengan purchase_value lama.
      const grossTreatmentValue =
        receivedAmount != null
          ? Math.max(0, totalCollected - deliveryFee + discount)
          : purchaseValue;
      const totalPaid = totalCollected;

      // D3: pencatatan pembayaran staf tetap boleh mengubah nilai; cukup dicatat
      // bila event Purchase sudah pernah terkirim (Meta tidak bisa di-update).
      const staffValueVerdict = evaluatePurchaseValueMutation({
        previousValue: (reservation as any).purchase_value,
        nextValue: grossTreatmentValue,
        purchaseEventSentAt: (reservation as any).purchase_event_sent_at,
        mode: 'warn',
      });
      if (staffValueVerdict.warning) {
        console.warn(staffValueVerdict.warning);
      }

      // Update data Reservasi menjadi Lunas di kasir lapangan.
      // Kebijakan Queue-First: DILARANG kirim CAPI dari lapangan (semua via antrean approve-purchase).
      // Pertahankan status approved bila sudah disetujui via antrean (kontrak kanonik).
      const purchaseReviewStatus = resolveNextPurchaseReviewStatus(reservation as any);
      const purchaseEventSentAt = (reservation as any).purchase_event_sent_at ?? null;

      let updated: any;
      const canComplete = canTransition(reservation.status, 'completed') && !isPrematureCompletion(reservation.booking_date);
      if (canComplete) {
        const applied = await reservationStatusService.applyTransition(reservation, {
          to: 'completed',
          allowUnassignedStaff: isSupervisor,
          extraData: {
            purchase_occurred_at: now,
            payment_verified_at: now,
            purchase_value: grossTreatmentValue,
            purchase_review_status: purchaseReviewStatus,
            purchase_event_sent_at: purchaseEventSentAt,
            payment_method: paymentMethod,
            proof_url: proofUrl, receipt_amount: resolveReceiptAmountForStorage(totalPaid),
          },
        });
        if (applied.ok) {
          updated = applied.reservation;
        } else {
          updated = await prisma.reservation.update({
            where: { id: reservationId },
            data: {
              purchase_occurred_at: now,
              purchase_value: grossTreatmentValue,
              purchase_review_status: purchaseReviewStatus,
              purchase_event_sent_at: purchaseEventSentAt,
              payment_method: paymentMethod,
              proof_url: proofUrl, receipt_amount: resolveReceiptAmountForStorage(totalPaid),
            },
          });
        }
      } else {
        // Reservasi masa depan (premature) atau status yang belum sah completed (misal: hold)
        // -> Catat data pembayaran tanpa mengubah status ke completed secara prematur
        updated = await prisma.reservation.update({
          where: { id: reservationId },
          data: {
            purchase_occurred_at: now,
            payment_verified_at: now,
            purchase_value: grossTreatmentValue,
            purchase_review_status: purchaseReviewStatus,
            purchase_event_sent_at: purchaseEventSentAt,
            payment_method: paymentMethod,
            proof_url: proofUrl, receipt_amount: resolveReceiptAmountForStorage(totalPaid),
          },
        });
      }

      // [FITUR NONAKTIF]: Pengiriman pesan konfirmasi pembayaran otomatis ke WhatsApp customer
      // dinonaktifkan atas arahan bisnis untuk mencegah pesan kaku/salah konteks (seperti template
      // bayi terkirim ke customer nifas/suami). Pencatatan pembayaran tetap tersimpan di database
      // dan audit log tanpa interupsi bot ke chat WhatsApp customer.

      // Sinkronkan nilai Lifetime Value (LTV) customer — idempoten, best-effort
      try {
        const { customerService } = await import('./customer.service');
        await customerService.recalculateCustomerLtv(reservation.customer_id, tenantId);
      } catch (ltvErr: any) {
        console.warn('[STAFF RESERVATION] Failed to recalculate customer LTV on payment:', ltvErr.message);
      }
      // MT-1.4: seam terpusat completed — dekopling REVIEW/NEXT (guard backdate + per-stage WIB) + reset V3.
      // G2: guard dipersempit — lewati onReservationCompleted HANYA bila NEXT sudah ada
      // (aktif/terkirim) DAN review siklus-ini sudah SENT. Satu baris SENT lain (mis. REVIEW
      // tanpa NEXT akibat create parsial gagal) WAJIB tetap memicu retry idempoten.
      try {
        const { reservationLifecycleService } = await import('./reservation-lifecycle.service');
        // [AG] Fase 2: lifecycle dipanggil walau booking_date null agar confirm loyalty jalan.
        if (updated.status === 'completed') {
          const existingNext = await (prisma as any).followUp?.findFirst?.({
            where: {
              reservation_id: reservationId,
              type: 'NEXT_TREATMENT',
              status: { in: ['PENDING', 'QUEUED', 'SENT'] },
            },
          });
          const existingSentReview = await (prisma as any).followUp?.findFirst?.({
            where: {
              reservation_id: reservationId,
              type: { in: ['REVIEW_H1_BABY', 'REVIEW_H1_MOMS', 'REMINDER_H1'] },
              status: 'SENT',
            },
          });
          if (existingNext && existingSentReview) {
            // Kedua deret sudah ada/tuntas — hanya sinkronkan rekapan Sheets
            const { sheetsSyncService } = await import('./sheets/sheets-sync.service');
            await sheetsSyncService.enqueue(reservation.id, tenantId).catch((err: any) =>
              console.warn('[STAFF RESERVATION] sheetsSync enqueue on payment failed:', err?.message)
            );
          } else {
            await reservationLifecycleService.onReservationCompleted({
              customerId: reservation.customer_id,
              reservationId: reservation.id,
              bookingDate: reservation.booking_date ?? null,
              treatmentCategory: reservation.treatment_category,
              tenantId,
            });
          }
        } else {
          console.warn(`[STAFF RESERVATION] recordPayment: reservasi ${reservation.id} belum completed, lifecycle dilewati`);
        }
      } catch (fuErr: any) {
        console.warn('[STAFF RESERVATION] Failed to trigger follow-up on payment:', fuErr.message);
      }

      // Audit log — amount = total riil di tangan, grossTreatmentValue tersimpan di purchase_value
      const { auditService } = await import('./audit.service');
      await auditService.logAdminAction({
        tenantId: tenantId || reservation.tenant_id || DEFAULT_TENANT_ID,
        apiKey: 'STAFF_SESSION',
        adminIdentity: staffName,
        action: 'STAFF_RECORD_PAYMENT',
        targetId: reservationId,
        payload: {
          paymentMethod,
          amount: totalPaid,
          expectedTotal,
          receivedAmount: totalPaid,
          grossTreatmentValue,
          discount,
          deliveryFee,
          proofUrl,
          notes,
          // Gate 6.1: supervisor mencatat pembayaran reservasi TANPA bidan.
          // Wajib terrekam agar bisa ditelusuri saat banding payroll / Gate 6.5.
          ...(isSupervisor && !reservation.assigned_staff_id
            ? { supervisorOverrideUnassigned: true, overrideBy: staffId }
            : {}),
        },
      });

      return {
        success: true,
        data: {
          reservationId: updated.id,
          status: 'PAID',
          reservationStatus: updated.status,
          expectedTotal,
          receivedAmount: totalPaid,
          purchaseValue: updated.purchase_value,
          purchaseOccurredAt: updated.purchase_occurred_at,
          paymentVerifiedAt: (updated as any).payment_verified_at ?? now,
          paymentMethod,
          proofUrl,
          // F1: kontrak eksplisit status penyelesaian kunjungan.
          // recordPayment boleh sekaligus menyelesaikan kunjungan; klien DILARANG menebak status sendiri.
          completed: updated.status === 'completed',
          alreadyPaid: false,
        },
      };
    } catch (err: any) {
      console.error('[STAFF RESERVATION] Error recording payment:', err.message);
      return { success: false, error: `Gagal mencatat pembayaran: ${err.message}` };
    }
  }

  /**
   * Guard kepemilikan: Memastikan bahwa percakapan yang diakses staff memang terhubung
   * ke customer yang memiliki reservasi tugas aktif hari ini yang ditugaskan ke staff tsb.
   * Khusus peran supervisor (SPV CS / Admin), diperbolehkan memantau semua percakapan aktif hari ini.
   */
  static async assertConversationOwnedByStaffToday(
    conversationId: string,
    staffId: string,
    tenantId = DEFAULT_TENANT_ID,
    isSupervisor = false
  ): Promise<boolean> {
    if (!conversationId || !staffId) return false;

    const now = new Date();

    try {
      const conv = await prisma.conversation.findUnique({
        where: { id: conversationId },
        select: { customer_id: true, tenant_id: true },
      });

      if (!conv || conv.tenant_id !== tenantId) return false;

      // Supervisor: akses penuh (override) selama percakapan milik tenant yang sama.
      if (isSupervisor) return true;

      // Ambil seluruh reservasi kandidat customer ini pada rentang relevan
      // (hari ini + N jam ke depan + hari lampau dekat), lalu evaluasi jendela
      // chat per-jadwal secara deterministik. Keputusan berbasis state waktu,
      // bukan pencocokan string.
      const config = await getStaffChatWindowConfig(tenantId);
      const lookaheadEnd = new Date(
        now.getTime() + Math.max(config.openHoursBefore, 1) * HOUR_MS + 24 * HOUR_MS
      );
      const lookbackStart = new Date(now.getTime() - (config.closeHoursAfter + 24) * HOUR_MS);

      const candidates = await prisma.reservation.findMany({
        where: {
          tenant_id: tenantId,
          customer_id: conv.customer_id,
          assigned_staff_id: staffId,
          status: { notIn: ['cancelled', 'rejected'] },
          booking_date: { gte: lookbackStart, lte: lookaheadEnd },
        },
        select: {
          id: true,
          booking_date: true,
          status: true,
          purchase_occurred_at: true,
          updated_at: true,
        },
        orderBy: { booking_date: 'asc' },
      });

      if (!Array.isArray(candidates) || candidates.length === 0) return false;

      const isCompleted = (status: string | null | undefined) =>
        ['completed', 'selesai'].includes((status || '').toLowerCase());

      return candidates.some((r: any) => {
        // Waktu selesai: purchase_occurred_at (di-set atomik oleh recordPayment
        // bersama status='completed'); fallback updated_at bila null.
        const completedAt = isCompleted(r.status)
          ? r.purchase_occurred_at || r.updated_at || null
          : null;
        return evaluateChatWindowForBooking(r.booking_date, {
          now,
          isSupervisor: false,
          completedAt,
          config,
        }).open;
      });
    } catch (err: any) {
      console.error('[STAFF RESERVATION] Error asserting conversation ownership:', err.message);
      return false;
    }
  }

  /**
   * Mendelegasikan / mengganti staf terapis penanggung jawab tugas reservasi.
   * Hanya dapat dipanggil oleh role supervisor (SPV CS / Admin).
   */
  static async reassignTask(params: {
    reservationId: string;
    targetStaffId: string;
    supervisorStaffId: string;
    tenantId?: string;
  }): Promise<{ success: boolean; data?: any; error?: string }> {
    const {
      reservationId,
      targetStaffId,
      supervisorStaffId,
      tenantId = DEFAULT_TENANT_ID,
    } = params;

    if (!reservationId || !targetStaffId) {
      return { success: false, error: 'reservationId dan targetStaffId wajib diisi.' };
    }

    try {
      // Validasi staf target aktif
      const targetStaff = await prisma.staff.findFirst({
        where: { id: targetStaffId, tenant_id: tenantId, active: true },
        select: { id: true, name: true, role: true },
      });

      if (!targetStaff) {
        return { success: false, error: 'Staff terapis yang dituju tidak ditemukan atau tidak aktif.' };
      }

      // Validasi status & tenant — jadwal completed/cancelled/rejected tidak boleh didelegasi ulang
      const currentRes = await prisma.reservation.findUnique({
        where: { id: reservationId },
        select: { assigned_staff_id: true, status: true, tenant_id: true },
      });
      if (!currentRes) {
        return { success: false, error: 'Reservasi tidak ditemukan.' };
      }
      if ((currentRes as any).tenant_id !== tenantId) {
        return { success: false, error: 'Reservasi tidak ditemukan untuk klinik ini.' };
      }
      const currentStatus = ((currentRes as any).status || '').toLowerCase();
      if (['completed', 'cancelled', 'rejected'].includes(currentStatus)) {
        return {
          success: false,
          error: `Jadwal berstatus "${(currentRes as any).status}" tidak dapat didelegasikan ulang.`,
        };
      }
      const oldAssignedStaffId: string | null = (currentRes as any).assigned_staff_id || null;

      const updated = await prisma.reservation.update({
        where: { id: reservationId },
        data: {
          assigned_staff_id: targetStaffId,
        },
        select: {
          id: true,
          assigned_staff_id: true,
          customer: {
            select: { name: true },
          },
        },
      });

      try {
        const { staffNotificationService } = await import('./staff-notification.service');
        await staffNotificationService.sendReservationAssignmentNotification(reservationId, targetStaffId);
        // Fase 5r: booking dadakan (mulai <=35 mnt) → kirim brief segera (idempoten).
        staffNotificationService.triggerPreVisitBriefIfImminent(reservationId, currentRes.tenant_id || DEFAULT_TENANT_ID);
        if (oldAssignedStaffId && oldAssignedStaffId !== targetStaffId) {
          try { await staffNotificationService.sendTaskUnassignedNotification(reservationId, oldAssignedStaffId, targetStaff.name as string); } catch (_) { logBestEffortError('staff_reservation.best_effort', _); }
        }
      } catch (notifErr: any) {
        console.warn('[STAFF RESERVATION] Warning: could not send reassign notification:', notifErr.message);
      }

      // Audit trail mutasi staf — best-effort
      try {
        const { auditService } = await import('./audit.service');
        await auditService.logAdminAction({
          apiKey: 'STAFF_SESSION',
          adminIdentity: supervisorStaffId,
          action: 'STAFF_REASSIGN_TASK',
          targetId: reservationId,
          payload: { previousStaffId: oldAssignedStaffId, newStaffId: targetStaffId },
          tenantId,
        });
      } catch (_) { logBestEffortError('staff_reservation.audit_log', _); }

      return {
        success: true,
        data: {
          reservationId: updated.id,
          assignedStaff: targetStaff,
          customerName: updated.customer?.name || null,
        },
      };
    } catch (err: any) {
      console.error('[STAFF RESERVATION] Error reassigning task:', err.message);
      return { success: false, error: err.message || 'Gagal mendelegasikan tugas.' };
    }
  }

  /**
   * Memperbarui titik koordinat lokasi GPS, foto tampak depan rumah, dan catatan patokan
   * milik customer dari lapangan oleh terapis.
   * Didelegasikan ke StaffLocationService (kontrak kanonis tunggal).
   */
  static async updateCustomerLocation(params: {
    reservationId: string;
    staffId: string;
    staffName: string;
    tenantId?: string;
    lat?: number | null;
    lng?: number | null;
    accuracyM?: number | null;
    housePhotoB64?: string | null;
    landmark?: string | null;
    isSupervisor?: boolean;
  }): Promise<{ success: boolean; data?: any; error?: string }> {
    const { StaffLocationService } = await import('./staff-location.service');
    return StaffLocationService.updateCustomerLocation(params);
  }

  /**
   * Mengambil informasi pembayaran klinik secara data-driven (QRIS & Rekening Bank).
   * Hirarki Otoritas:
   * 1. Database: `Tenant.settings.paymentInfo`
   * 2. Database: `ClinicPolicy` topic 'payment_methods'
   * 3. Fallback: Default safe clinic payment info
   */
  static async getPaymentInfo(tenantId = DEFAULT_TENANT_ID): Promise<{
    qrisImageUrl: string | null;
    bankAccounts: Array<{ bank: string; accountNumber: string; accountName: string }>;
    instructions?: string;
    customTemplate?: string | null;
  }> {
    try {
      // 1. Cek Tenant.settings.paymentInfo
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { settings: true, name: true },
      });

      const settings = (tenant?.settings as any) || {};
      if (settings.paymentInfo && typeof settings.paymentInfo === 'object') {
        const pInfo = settings.paymentInfo;
        return {
          qrisImageUrl: pInfo.qrisImageUrl || null,
          bankAccounts: Array.isArray(pInfo.bankAccounts) ? pInfo.bankAccounts : [],
          instructions: pInfo.instructions || undefined,
          customTemplate: typeof pInfo.customTemplate === 'string' ? pInfo.customTemplate : null,
        };
      }

      // 2. Cek ClinicPolicy topic 'payment_methods'
      const policy = await (prisma as any).clinicPolicy.findUnique({
        where: { tenant_id_topic: { tenant_id: tenantId, topic: 'payment_methods' } },
        select: { factual_summary: true, suggested_reply: true, is_active: true },
      });

      if (policy && policy.is_active && policy.factual_summary) {
        try {
          const parsed = JSON.parse(policy.factual_summary);
          if (parsed && (parsed.bankAccounts || parsed.qrisImageUrl)) {
            return {
              qrisImageUrl: parsed.qrisImageUrl || null,
              bankAccounts: Array.isArray(parsed.bankAccounts) ? parsed.bankAccounts : [],
              instructions: parsed.instructions || undefined,
              customTemplate: typeof parsed.customTemplate === 'string' ? parsed.customTemplate : null,
            };
          }
        } catch (_) {
          // safe-catch-ok: pure input parse/token/gazetteer fallback without external I/O
        }
      }

      // 3. Bila belum dikonfigurasi di DB/tenant settings, kembalikan kosong (pembayaran belum diatur)
      return {
        qrisImageUrl: null,
        bankAccounts: [],
      };
    } catch (err: any) {
      console.error('[STAFF RESERVATION] Error fetching payment info:', err.message);
      return {
        qrisImageUrl: null,
        bankAccounts: [],
      };
    }
  }

  /**
   * Mencatat waktu kedatangan bidan di depan rumah/lokasi pasien (ARRIVED).
   * Mengirim pesan cepat WhatsApp ke pasien secara otomatis dan mengupdate arrived_at di database.
   */
  static async recordArrival(params: {
    reservationId: string;
    staffId: string;
    tenantId: string;
    staffName?: string;
    isSupervisor?: boolean;
    skipWhatsApp?: boolean;
  }): Promise<{ success: boolean; data?: any; error?: string }> {
    const { reservationId, staffId, tenantId, staffName = 'Bidan Terapis', isSupervisor = false, skipWhatsApp = false } = params;

    try {
      const reservation = await prisma.reservation.findUnique({
        where: { id: reservationId },
        include: {
          customer: {
            include: {
              conversations: {
                where: { tenant_id: tenantId },
                orderBy: { updated_at: 'desc' },
                take: 1,
              },
            },
          },
          assigned_staff: true,
        },
      });

      if (!reservation) {
        return { success: false, error: 'Reservasi tidak ditemukan.' };
      }

      if ((reservation as any).tenant_id !== tenantId) {
        return { success: false, error: 'Reservasi tidak ditemukan.' };
      }

      // Anti-IDOR: Hanya staf yang ditugaskan atau supervisor yang dapat mencatat kedatangan
      if (!isSupervisor) {
        const assigned = (reservation as any).assigned_staff_id;
        if (!assigned || assigned !== staffId) {
          return {
            success: false,
            error: 'Anda tidak memiliki hak akses untuk jadwal terapis lain.',
          };
        }
      }

      const statusLower = String((reservation as any).status || '').toLowerCase();
      if (['completed', 'cancelled', 'rejected'].includes(statusLower)) {
        return {
          success: false,
          error: `Kedatangan tidak dapat dicatat untuk jadwal berstatus "${(reservation as any).status}".`,
        };
      }

      const now = new Date();

      // Anti-Spam (Rapid Arrival Guard):
      // Jika pesan OTW baru saja dikirim (< 3 menit), tahan pengiriman WA "Sudah Sampai"
      // agar pasien tidak menerima dua pesan beruntun dalam hitungan detik.
      const otwMs = (reservation as any).otw_sent_at
        ? new Date((reservation as any).otw_sent_at).getTime()
        : 0;
      const isRapid = otwMs > 0 && now.getTime() - otwMs < 3 * 60 * 1000;

      // 1. Update arrived_at di DB
      await prisma.reservation.update({
        where: { id: reservationId },
        data: {
          arrived_at: now,
        },
      });

      // 2. Kirim pesan WhatsApp otomatis bahwa bidan sudah sampai
      const conversation = (reservation as any).customer?.conversations?.[0];
      const rawPatientName = (reservation as any).customer?.name || 'Bunda';
      const therapistName = (reservation as any).assigned_staff?.name || staffName;

      let waResult: any = null;
      if (conversation && !isRapid && !skipWhatsApp) {
        const { liveChatService } = await import('./live-chat.service');
        // Template data-driven (`STAFF_ARRIVAL`) + sanitasi nama + tanda tangan otomatis.
        const arrivalText = await StaffReservationService.getArrivalMessageText(tenantId, {
          patientName: rawPatientName,
          therapistName,
        });
        waResult = await liveChatService.sendAdminReply({
          conversationId: conversation.id,
          text: arrivalText,
          tenantId,
          adminName: therapistName,
          forceEscalate: true,
        });
      }

      // 3. Audit trail
      const { auditService } = await import('./audit.service');
      await auditService.logAdminAction({
        tenantId,
        apiKey: 'STAFF_SESSION',
        adminIdentity: staffName,
        action: 'STAFF_ARRIVED',
        targetId: reservationId,
        payload: {
          conversationId: conversation?.id || null,
          arrivedAt: now.toISOString(),
          arrivalWaSuppressed: isRapid || skipWhatsApp,
          otwSentAt: (reservation as any).otw_sent_at ? new Date((reservation as any).otw_sent_at).toISOString() : null,
        },
      });

      return {
        success: true,
        data: {
          reservationId,
          arrivedAt: now,
          waResult,
          arrivalWaSuppressed: isRapid || skipWhatsApp,
        },
      };
    } catch (err: any) {
      console.error('[STAFF RESERVATION] Error recording arrival:', err.message);
      return { success: false, error: `Gagal mencatat kedatangan: ${err.message}` };
    }
  }

  /**
   * Menandai tindakan kunjungan telah selesai dilakukan oleh terapis di lapangan (COMPLETED).
   *
   * Fase 1.3 (Hard Code-Level Guard): kunjungan yang BELUM LUNAS
   * (`purchase_occurred_at` null) ditolak secara deterministik — bukan sekadar
   * peringatan UI. Terapis harus mencatat pembayaran lebih dulu; bila memang
   * harus tetap diselesaikan (mis. pembayaran menyusul disetujui CS), wajib
   * `forceUnpaid: true` eksplisit dan dicatat sebagai audit terpisah.
   */
  static async completeTask(params: {
    reservationId: string;
    staffId: string;
    tenantId: string;
    staffName?: string;
    isSupervisor?: boolean;
    forceUnpaid?: boolean;
  }): Promise<{
    success: boolean;
    data?: any;
    error?: string;
    requiresPayment?: boolean;
    paymentStatus?: 'LUNAS' | 'PERLU_VERIFIKASI' | 'TAGIH_DI_TEMPAT';
    alreadyCompleted?: boolean;
  }> {
    const {
      reservationId,
      staffId,
      tenantId,
      staffName = 'Bidan Terapis',
      isSupervisor = false,
      forceUnpaid = false,
    } = params;
    try {
      const reservation = await prisma.reservation.findUnique({
        where: { id: reservationId },
      });

      if (!reservation || reservation.tenant_id !== tenantId) {
        return { success: false, error: 'Reservasi tidak ditemukan.' };
      }

      // Gate keras 6.1 (Data Hygiene): Penyelesaian kunjungan wajib memiliki bidan/terapis (kecuali supervisor override)
      if (!isSupervisor && (!reservation.assigned_staff_id || reservation.assigned_staff_id !== staffId)) {
        return { success: false, error: 'Anda tidak memiliki akses untuk menyelesaikan jadwal terapis lain atau reservasi belum memiliki bidan.' };
      }

      // FIX 173i-b: guard status — DILARANG menandai completed pada reservasi
      // yang sudah cancelled/rejected (mencegah resurrect data mati).
      if (reservation.status === 'cancelled' || reservation.status === 'rejected') {
        return { success: false, error: `Reservasi berstatus ${reservation.status} tidak dapat diselesaikan.` };
      }

      // F4: Idempotensi di seam operasi — bila reservasi sudah completed
      // (misal telah diselesaikan oleh recordPayment sebelumnya), no-op berhasil.
      if (reservation.status === 'completed') {
        return {
          success: true,
          data: reservation,
          alreadyCompleted: true,
        };
      }

      // Gerbang pelunasan Fase 2 (CG-1): sumber kebenaran = payment_verified_at.
      const gate = evaluateCompleteTaskPaymentGate(reservation as any, { forceUnpaid });
      const { isPaid, proofPending, legacyNeedsAdmin } = gate;
      if (!gate.allowed) {
        return { success: false, requiresPayment: gate.requiresPayment, paymentStatus: gate.paymentStatus, error: gate.error };
      }

      let updated: any;
      try {
        const applied = await reservationStatusService.applyTransition(reservation, {
          to: 'completed',
          allowUnassignedStaff: isSupervisor,
        });
        if (!applied.ok) {
          return { success: false, error: 'Reservasi belum memiliki bidan yang ditugaskan.' };
        }
        updated = applied.reservation;
      } catch (err: any) {
        if (err instanceof InvalidTransitionError) {
          return { success: false, error: `Transisi status tidak valid: ${err.message}` };
        }
        if (err instanceof PrematureCompletionError) {
          return { success: false, error: err.message };
        }
        throw err;
      }

      // FIX 173i-b: jalankan seam completion kanonis (REVIEW/NEXT_TREATMENT +
      // reset sesi V3). Sebelumnya jalur ini melewati lifecycle sepenuhnya
      // sehingga efek samping penyelesaian hilang senyap.
      try {
        const { reservationLifecycleService } = await import('./reservation-lifecycle.service');
        // [AG] Fase 2: bookingDate boleh null — lifecycle mengkonfirmasi loyalty
        // dulu lalu melewati efek follow-up yang membutuhkan tanggal.
        await reservationLifecycleService.onReservationCompleted({
          customerId: reservation.customer_id,
          reservationId: reservation.id,
          bookingDate: reservation.booking_date ?? null,
          treatmentCategory: reservation.treatment_category,
          tenantId,
        });
      } catch (lcErr: any) {
        console.warn('[STAFF RESERVATION] completeTask lifecycle warning:', lcErr?.message);
      }

      const { auditService } = await import('./audit.service');
      const completionAuditPayload: Record<string, unknown> = {};
      if (!isPaid && forceUnpaid) {
        completionAuditPayload.forcedUnpaid = true;
        completionAuditPayload.paymentStatus = legacyNeedsAdmin ? 'PERLU_VERIFIKASI' : 'TAGIH_DI_TEMPAT';
        if (legacyNeedsAdmin) {
          completionAuditPayload.legacyPaymentAnomaly = true;
        }
      }
      if (proofPending) {
        completionAuditPayload.paymentStatus = 'PERLU_VERIFIKASI';
        completionAuditPayload.pendingVerification = true;
      }
      // Gate 6.1: supervisor menyelesaikan kunjungan TANPA bidan.
      // Wajib terrekam agar bisa ditelusuri saat banding payroll / Gate 6.5.
      if (isSupervisor && !reservation.assigned_staff_id) {
        completionAuditPayload.supervisorOverrideUnassigned = true;
        completionAuditPayload.overrideBy = staffId;
      }

      await auditService.logAdminAction({
        apiKey: 'STAFF_SESSION',
        adminIdentity: staffName,
        action: !isPaid && forceUnpaid ? 'STAFF_COMPLETE_VISIT_UNPAID' : 'STAFF_COMPLETE_VISIT',
        targetId: reservationId,
        tenantId,
        ...(Object.keys(completionAuditPayload).length > 0
          ? { payload: completionAuditPayload }
          : {}),
      });

      // Real-time SSE Broadcast: tugas selesai
      try {
        const { getLiveChatHub } = await import('./live-chat-hub.service');
        getLiveChatHub().publish({
          type: 'staff.task_completed',
          tenantId,
          payload: {
            reservationId,
            staffId,
            staffName,
            customerId: reservation.customer_id,
            completedAt: new Date().toISOString(),
          },
        }).catch((_scErr3) => logBestEffortError('staff_reservation.livechat_hub', _scErr3));
      } catch (_scErr3) { logBestEffortError('staff_reservation.livechat_hub', _scErr3); }

      return { success: true, data: updated };
    } catch (err: any) {
      console.error('[STAFF RESERVATION] Error completing task:', err.message);
      return { success: false, error: `Gagal menyelesaikan kunjungan: ${err.message}` };
    }
  }

  /**
   * Mengirimkan informasi pembayaran resmi klinik (QRIS & rekening bank)
   * langsung ke nomor WhatsApp customer secara data-driven dan anti-duplikasi file.
   */
  static async sendPaymentInfo(params: {
    reservationId: string;
    staffId: string;
    tenantId: string;
    staffName?: string;
    isSupervisor?: boolean;
  }): Promise<{ success: boolean; data?: any; error?: string }> {
    const { reservationId, staffId, tenantId, staffName = 'Bidan Terapis', isSupervisor = false } = params;

    try {
      const reservation = await prisma.reservation.findUnique({
        where: { id: reservationId },
        include: {
          customer: {
            include: {
              conversations: {
                where: { tenant_id: tenantId },
                orderBy: { updated_at: 'desc' },
                take: 1,
              },
            },
          },
          assigned_staff: true,
        },
      });

      if (!reservation || reservation.tenant_id !== tenantId) {
        return { success: false, error: 'Reservasi tidak ditemukan.' };
      }

      // Anti-IDOR: Hanya staf yang ditugaskan atau supervisor yang dapat mengirim info pembayaran
      if (!isSupervisor) {
        const assigned = reservation.assigned_staff_id;
        if (!assigned || assigned !== staffId) {
          return {
            success: false,
            error: 'Anda tidak memiliki hak akses untuk jadwal terapis lain.',
          };
        }
      }

      const conversation = (reservation as any).customer?.conversations?.[0];
      if (!conversation) {
        return {
          success: false,
          error: 'Belum ada percakapan WhatsApp yang terhubung dengan customer ini.',
        };
      }

      // Ambil konfigurasi data-driven pembayaran klinik
      const paymentInfo = await this.getPaymentInfo(tenantId);
      const hasQris = !!paymentInfo.qrisImageUrl;
      const hasBank = Array.isArray(paymentInfo.bankAccounts) && paymentInfo.bankAccounts.length > 0;

      if (!hasQris && !hasBank) {
        return {
          success: false,
          error: 'Informasi pembayaran (QRIS / Rekening Bank) belum diatur di Pengaturan Klinik.',
        };
      }

      const patientName = reservation.customer?.name || 'Bunda';
      const therapistName = reservation.assigned_staff?.name || staffName;

      // Hitung rincian biaya dari seam kanonis (diskon + snapshot ongkir).
      const billing = await resolveReservationBilling(reservation as any, tenantId);
      const treatmentFee = billing.treatmentFee;
      const discount = billing.discount;
      const deliveryFee = billing.deliveryFee;
      const totalFee = billing.totalFee;

      // Susun pesan WhatsApp — data-driven: customTemplate dari DB (Tenant.settings.paymentInfo.customTemplate)
      const rawTemplate = (paymentInfo as any).customTemplate;
      const hasCustomTemplate = typeof rawTemplate === 'string' && rawTemplate.trim().length > 0;
      let fullText: string;
      if (hasCustomTemplate) {
        const daftarRekening = hasBank
          ? paymentInfo.bankAccounts.map((a) => `• *${a.bank}*: \`${a.accountNumber}\`\n  a.n. ${a.accountName}`).join('\n')
          : '-';
        const rincianBiaya = totalFee > 0
          ? (discount > 0
            ? `Treatment: Rp ${treatmentFee.toLocaleString('id-ID')} - Diskon: Rp ${discount.toLocaleString('id-ID')} + Ongkir: Rp ${deliveryFee.toLocaleString('id-ID')}`
            : treatmentFee > 0 && deliveryFee > 0
              ? `Treatment: Rp ${treatmentFee.toLocaleString('id-ID')} + Ongkir: Rp ${deliveryFee.toLocaleString('id-ID')}`
              : `Total: Rp ${totalFee.toLocaleString('id-ID')}`)
          : '-';
        const keteranganQris = hasQris ? 'Barcode QRIS terlampir di atas untuk kemudahan scan pembayaran' : '-';
        const vars: Record<string, string> = {
          '{nama_pasien}': patientName,
          '{total_tagihan}': totalFee > 0 ? `Rp ${totalFee.toLocaleString('id-ID')}` : '-',
          '{rincian_biaya}': rincianBiaya,
          '{daftar_layanan}': reservation.treatment_detail || '-',
          '{daftar_rekening}': daftarRekening,
          '{keterangan_qris}': keteranganQris,
          '{petunjuk}': (paymentInfo.instructions || '').trim() || '-',
          '{nama_terapis}': therapistName,
        };
        fullText = rawTemplate;
        for (const [k, v] of Object.entries(vars)) {
          fullText = fullText.split(k).join(v);
        }
        // Variabel tak dikenal dibiarkan kosong tanpa error (hapus sisa placeholder {xxx})
        fullText = fullText.replace(/\{[a-z_]+\}/gi, '');
      } else {
        const lines: string[] = [
          `Halo Bunda ${patientName}, berikut informasi pembayaran resmi klinik:`,
        ];
        if (totalFee > 0) {
          lines.push('');
          lines.push(`💰 *Total Tagihan:* Rp ${totalFee.toLocaleString('id-ID')}`);
          if (discount > 0) {
            lines.push(`_(Treatment: Rp ${treatmentFee.toLocaleString('id-ID')} - Diskon: Rp ${discount.toLocaleString('id-ID')} + Ongkir: Rp ${deliveryFee.toLocaleString('id-ID')})_`);
          } else if (treatmentFee > 0 && deliveryFee > 0) {
            lines.push(`_(Treatment: Rp ${treatmentFee.toLocaleString('id-ID')} + Ongkir: Rp ${deliveryFee.toLocaleString('id-ID')})_`);
          }
          if (reservation.treatment_detail) {
            lines.push(`📋 *Layanan:* ${reservation.treatment_detail}`);
          }
        }
        if (hasBank) {
          lines.push('');
          lines.push('🏦 *Transfer Bank Resmi Klinik:*');
          for (const acc of paymentInfo.bankAccounts) {
            lines.push(`• *${acc.bank}*: \`${acc.accountNumber}\``);
            lines.push(`  a.n. ${acc.accountName}`);
          }
        }
        if (hasQris) {
          lines.push('');
          lines.push('📱 _(Barcode QRIS terlampir di atas untuk kemudahan scan pembayaran)_');
        }
        if (paymentInfo.instructions && paymentInfo.instructions.trim()) {
          lines.push('');
          lines.push(`ℹ️ _${paymentInfo.instructions.trim()}_`);
        }
        lines.push('');
        lines.push('Mohon konfirmasi atau kirimkan bukti transfer ke sini setelah pembayaran ya Bunda. Terima kasih banyak 🙏');
        lines.push('');
        lines.push(`~ ${therapistName}`);
        fullText = lines.join('\n');
      }

      const { liveChatService } = await import('./live-chat.service');

      let sendResult: any = null;

      // Smart Caption Splitter: WhatsApp membatasi caption gambar maks 1024 karakter.
      if (hasQris && paymentInfo.qrisImageUrl) {
        const { splitImageCaption } = await import('./caption-splitter');
        const { imageCaption, followUpTexts } = splitImageCaption(fullText, 1000);

        sendResult = await liveChatService.sendAdminReply({
          conversationId: conversation.id,
          text: imageCaption,
          mediaUrl: paymentInfo.qrisImageUrl,
          mimeType: 'image/png',
          fileName: 'qris-klinik.png',
          tenantId,
          adminName: therapistName,
          forceEscalate: true,
        });

        for (const followUp of followUpTexts) {
          await liveChatService.sendAdminReply({
            conversationId: conversation.id,
            text: followUp,
            tenantId,
            adminName: therapistName,
            forceEscalate: true,
          });
        }
      } else {
        // Hanya teks rekening bank (tanpa QRIS)
        sendResult = await liveChatService.sendAdminReply({
          conversationId: conversation.id,
          text: fullText,
          tenantId,
          adminName: therapistName,
          forceEscalate: true,
        });
      }

      if (!sendResult.success) {
        return {
          success: false,
          error: sendResult.error?.message || 'Gagal mengirim informasi pembayaran ke WhatsApp.',
        };
      }

      // Audit Trail
      const { auditService } = await import('./audit.service');
      await auditService.logAdminAction({
        tenantId,
        apiKey: 'STAFF_SESSION',
        adminIdentity: therapistName,
        action: 'STAFF_SEND_PAYMENT_INFO',
        targetId: reservationId,
        payload: {
          conversationId: conversation.id,
          hasQris,
          totalFee,
          bankAccountsCount: paymentInfo.bankAccounts.length,
        },
      });

      return {
        success: true,
        data: {
          reservationId,
          sentAt: new Date(),
          hasQris,
          totalFee,
          waResult: sendResult,
        },
      };
    } catch (err: any) {
      console.error('[STAFF RESERVATION] Error sending payment info:', err.message);
      return { success: false, error: `Gagal mengirim info pembayaran: ${err.message}` };
    }
  }
}


