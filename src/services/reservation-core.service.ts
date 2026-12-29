import { ACTIVE_RESERVATION_STATUSES } from '../domain/reservation-status';
import { prisma } from '../db/client';
import { TreatmentCategory } from '@prisma/client';
import type { Prisma } from '@prisma/client';
import type { BabyDetail } from '../utils/reservation-text-parser';
import { PURCHASE_REVIEW_NOT_APPLICABLE } from './capi-review-status';
import { resolveMaternalState } from './maternal-state.service';
import { effectiveDuration, intervalsOverlap } from './slot-overlap.service';
import { logBestEffortError } from '../utils/safe-catch';
import { resolveContactPolicy } from '../utils/contact-policy';
import { toSlotMs as toTupleMs } from '../domain/financial-booking-timing';

/**
 * Canonical Reservation Domain Service — Single Source of Truth untuk SEMUA
 * mutasi reservasi (Admin Manual, Quick Hold, Bot State Machine, Webhook,
 * Agent Tool). Menggantikan 6 titik masuk yang sebelumnya langsung
 * `prisma.reservation.create` / deduplikasi sendiri-sendiri.
 *
 * Aturan kanal (channel-aware):
 * - ADMIN_PANEL: strict check → lempar ReservationConflictError (HTTP 409)
 *   kecuali `force: true` (override disengaja, wajib dicatat di audit_logs).
 * - BOT / WEBHOOK / AGENT: idempotent upsert & auto-konsolidasi duplikat.
 */

export type ReservationSource = 'ADMIN_PANEL' | 'BOT' | 'WEBHOOK' | 'AGENT';

export interface ReservationMutationParams {
  tenantId: string;
  customerId: string;
  chatId?: string;
  bookingDate?: Date | null;
  treatmentCategory?: TreatmentCategory | string | null;
  treatmentDetail?: string | null;
  durationMinutes?: number | null;
  assignedStaffId?: string | null;
  purchaseValue?: number | null;
  /** Diskon promosi / potongan harga reservasi (A-002, A-014). */
  discountAmount?: number | null;
  /** KB-6: snapshot ongkir saat booking (riwayat abadi). Null = tidak diubah. */
  deliveryFee?: number | null;
  rawText?: string;
  /** Fase 1: usia kehamilan (minggu) dari state sesi/parser. Null = bukan hamil. */
  gestationalWeeks?: number | null;
  /** Fase 1: tahap ibu (PREGNANT/POSTPARTUM/BREASTFEEDING/LACTATING/GENERAL). */
  momStage?: string | null;
  /** Fase 1: waktu jangkar saat minggu kehamilan dicatat (untuk HPL). */
  maternalAnchorAt?: Date | null;
  babies?: BabyDetail[];
  customerName?: string;
  kecamatan?: string;
  kota?: string;
  kelurahan?: string;
  address?: string;
  source: ReservationSource;
  /** Override disengaja dari admin (dashboard mengirim { force: true }). */
  force?: boolean;
  /** Status awal untuk jalur admin (default 'confirmed' / terjadwal). */
  status?: 'pending' | 'confirmed' | 'hold';
  /**
   * Stage 7 (R6): idempotency key per-tenant. Bila diisi dan sudah ada baris
   * dengan request_id sama → kembalikan baris itu (isNew:false) tanpa membuat
   * ganda. Dipakai jalur bot/webhook untuk retry-safe.
   */
  requestId?: string;
  /** ID entri tabel customer_addresses yang digunakan reservasi ini (Fase 3C). */
  customerAddressId?: string | null;
  /** Rincian layanan terstruktur untuk tabel reservation_items (Fase 3C). */
  items?: Array<{
    clinicServiceId?: string | null;
    serviceName: string;
    price: number;
    durationMinutes?: number | null;
  }>;
}

export interface ReservationResult {
  reservation: any;
  isNew: boolean;
  isUpdate: boolean;
  consolidatedCount?: number;
}

export class ReservationConflictError extends Error {
  statusCode = 409;
  code: 'DUPLICATE_BOOKING' | 'STAFF_COLLISION';
  existingReservation: any;
  constructor(code: 'DUPLICATE_BOOKING' | 'STAFF_COLLISION', existingReservation: any) {
    super(code === 'DUPLICATE_BOOKING' ? 'DUPLICATE_BOOKING' : 'STAFF_COLLISION');
    this.code = code;
    this.existingReservation = existingReservation;
  }
}

const ACTIVE_STATUSES = ACTIVE_RESERVATION_STATUSES;
const WIB_OFFSET_MS = 7 * 3600000;

/** Error saat cek bentrok tidak dapat dijalankan (DB error) di production. */
export class ConflictCheckUnavailableError extends Error {
  public readonly code = 'CONFLICT_CHECK_UNAVAILABLE';
  public readonly statusCode = 503;
  constructor(scope: string, reason?: string) {
    super(`Cek bentrok ${scope} tidak tersedia: ${reason || 'DB error'}`);
  }
}

/** KB-3: kuota kapasitas harian (staf belum ditunjuk) terlampaui. */
export class CapacityExceededError extends Error {
  public readonly code = 'CAPACITY_EXCEEDED';
  public readonly statusCode = 409;
  public readonly capacity: number;
  public readonly booked: number;
  constructor(capacity: number, booked: number) {
    super(`CAPACITY_EXCEEDED (${booked}/${capacity})`);
    this.capacity = capacity;
    this.booked = booked;
  }
}

/**
 * A2 (KB-4): booking_date WAJIB. Reservasi tanpa tanggal = data sampah —
 * tidak bisa dicek bentrok/kuota, tidak bisa dijadwalkan, dan memicu
 * invariant CONFIRMED_NULL_DATE. Gerbang deterministik di lapisan data.
 */
export class MissingBookingDateError extends Error {
  public readonly code = 'MISSING_BOOKING_DATE';
  public readonly statusCode = 400;
  constructor() {
    super('MISSING_BOOKING_DATE');
  }
}

/**
 * A3: kunci serialisasi per (tenant + staf + hari WIB). Nilai deterministik
 * (FNV-1a → int32) sehingga dua permintaan pada slot yang sama memakai kunci
 * identik untuk `pg_advisory_xact_lock`. Staf null = grup `__unassigned__`
 * (melindungi race kuota KB-3). Murni & dapat diuji offline.
 */
export function computeAdvisoryLockKey(tenantId: string, staffId: string | null, bookingDate: Date): number {
  const wib = new Date(bookingDate.getTime() + WIB_OFFSET_MS);
  const dayKey = `${wib.getUTCFullYear()}-${wib.getUTCMonth() + 1}-${wib.getUTCDate()}`;
  const raw = `${tenantId}|${staffId || '__unassigned__'}|${dayKey}`;
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash | 0;
}

/** Error domain yang HARUS dilempar ke pemanggil (bukan alasan fallback lock). */
function isBusinessError(e: any): boolean {
  return (
    e instanceof ReservationConflictError ||
    e instanceof CapacityExceededError ||
    e instanceof ConflictCheckUnavailableError ||
    e instanceof MissingBookingDateError
  );
}

/**
 * KB-3: hitung jumlah terapis aktif tenant (data-driven dari tabel Staff).
 * DB offline → null (pemanggil memperlakukan sebagai "tidak diketahui").
 */
async function countActiveTherapists(tenantId: string): Promise<number | null> {
  try {
    const n = await prisma.staff.count({ where: { tenant_id: tenantId, active: true } });
    return typeof n === 'number' ? n : null;
  } catch {
    return null;
  }
}

/**
 * KB-2: beri tahu admin saat ada permintaan same-day (status pending +
 * penanda [SAME_DAY_REQUEST]) agar rutenya segera dicek. Best-effort,
 * tidak pernah melempar. Badge dashboard bersumber dari status pending.
 */
async function notifySameDayRequest(params: {
  tenantId: string;
  reservationId: string;
  customerName?: string;
  treatmentDetail?: string;
  bookingDate?: Date;
}): Promise<void> {
  const { tenantId, reservationId, customerName, treatmentDetail, bookingDate } = params;
  const title = '⏰ Permintaan Jadwal HARI INI';
  const body = `${customerName || 'Bunda'} — ${treatmentDetail || 'Treatment'}${bookingDate ? ` @ ${bookingDate.toISOString().slice(11, 16)}Z` : ''}. Mohon cek ketersediaan rute terapis.`;
  try {
    const { webPushService } = await import('./web-push.service');
    await webPushService.sendPushToRole(tenantId, 'ADMIN', {
      title,
      body,
      url: '/admin/reservations',
      tag: `same_day_${reservationId}`,
      data: { reservationId, type: 'SAME_DAY_REQUEST' },
    });
  } catch (e: any) {
    console.warn('[RESERVATION CORE] KB-2 Web Push same-day gagal:', e?.message);
  }
  try {
    const { alertService, AlertType, AlertSeverity } = await import('./alert.service');
    await alertService.notifyAlert({
      type: AlertType.MEDICAL_CONCERN_MEDIUM,
      severity: AlertSeverity.WARNING,
      tenantId,
      message: `Permintaan jadwal HARI INI: ${body}`,
      metadata: { reservationId, type: 'SAME_DAY_REQUEST' },
    });
  } catch (e: any) {
    console.warn('[RESERVATION CORE] KB-2 alert same-day gagal:', e?.message);
  }
}

/**
 * KB-3: gerbang kuota kapasitas harian untuk booking yang BELUM punya staf.
 * Batas = jumlah terapis aktif pada tenant tsb. Menghitung reservasi aktif
 * (confirmed/pending/hold) hari WIB yang sama dengan assigned_staff_id NULL.
 * Return true bila MASIH ada kapasitas; false bila penuh.
 * DB error → true (fail-open + alert) agar operasional tidak berhenti.
 */
export async function hasCapacityForUnassignedBooking(tenantId: string, bookingDate: Date, db: any = prisma): Promise<boolean> {
  const capacity = await countActiveTherapists(tenantId);
  if (capacity === null) {
    reportConflictCheckDegraded('customer', tenantId, 'staff.count gagal (kuota KB-3 dilewati)');
    return true;
  }
  if (capacity <= 0) return false;
  const { dayStart, dayEnd } = getWibCalendarDayBounds(bookingDate);
  try {
    const booked = await db.reservation.count({
      where: {
        tenant_id: tenantId,
        assigned_staff_id: null,
        status: { in: ['confirmed', 'en_route', 'pending', 'hold'] },
        booking_date: { gte: dayStart, lte: dayEnd },
      },
    });
    return (booked || 0) < capacity;
  } catch {
    return true;
  }
}

/**
 * 173d: cek bentrok yang gagal (DB error) DILARANG senyap.
 * - production → fail-CLOSED: throw agar reservasi ditolak (lebih aman daripada
 *   meloloskan double-booking tanpa validasi).
 * - non-production (dev/test) → fail-open + alert, agar suite offline tetap jalan.
 */
function reportConflictCheckDegraded(scope: 'customer' | 'staff', tenantId: string, reason?: string): void {
  const msg = `[RESERVATION CORE] Cek bentrok ${scope} DEGRADASI tenant=${tenantId}: ${reason || 'unknown'}`;
  console.warn(msg);
  import('./alert.service')
    .then(({ alertService, AlertType, AlertSeverity }) =>
      alertService.notifyAlert({
        type: AlertType.DATABASE_OFFLINE,
        severity: AlertSeverity.WARNING,
        tenantId,
        message: `Cek bentrok ${scope} gagal (DB error). ${process.env.NODE_ENV === 'production' ? 'Reservasi DITOLAK (fail-closed).' : 'Reservasi diloloskan tanpa validasi (non-production).'}`,
        metadata: { scope, reason },
      })
    )
    .catch((alertErr) => {
      logBestEffortError('reservation.conflict_alert', alertErr, { scope, tenantId });
    });
  if (process.env.NODE_ENV === 'production') {
    throw new ConflictCheckUnavailableError(scope, reason);
  }
}

/**
 * A3: jalankan mutasi di dalam `pg_advisory_xact_lock` per (tenant+staf+hari)
 * untuk menutup race condition check-then-insert double-booking.
 *
 * Fail-open deterministik: bila `$transaction`/`$executeRawUnsafe` tidak
 * tersedia (mock test offline / driver Accelerate) → jalankan `work()` langsung
 * tanpa lock (perilaku lama, aman untuk suite offline). Bila lock GAGAL
 * diakuisisi, `work()` dijalankan sekali di luar transaksi; bila `work()` sendiri
 * yang gagal, error diteruskan TANPA diulang (cegah efek samping ganda).
 */
export async function runWithAdvisoryLock<T>(key: number, work: (tx: any) => Promise<T>): Promise<T> {
  const prismaAny = prisma as any;
  if (typeof prismaAny.$transaction !== 'function' || typeof prismaAny.$executeRawUnsafe !== 'function') {
    return work(prisma);
  }
  let entered = false;
  try {
    return await prismaAny.$transaction(async (tx: any) => {
      await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock($1)', key);
      entered = true;
      return work(tx);
    });
  } catch (e: any) {
    if (entered) throw e; // error berasal dari work() → teruskan, jangan ulang.
    if (isBusinessError(e)) throw e;
    console.error(JSON.stringify({
      event: 'ADVISORY_LOCK_FALLBACK',
      reason: e?.message || String(e),
      nodeEnv: process.env.NODE_ENV || 'unknown',
    }));
    const allowFallback = process.env.ALLOW_ADVISORY_LOCK_FALLBACK === 'true';
    if (process.env.NODE_ENV === 'production' && !allowFallback) {
      throw new ConflictCheckUnavailableError('advisory_lock', e?.message);
    }
    return work(prisma); // lock tak tersedia → fallback tanpa lock.
  }
}

function getWibCalendarDayBounds(date: Date): { dayStart: Date; dayEnd: Date } {
  const utcTime = date.getTime();
  const wibTime = new Date(utcTime + WIB_OFFSET_MS);
  const year = wibTime.getUTCFullYear();
  const month = wibTime.getUTCMonth();
  const day = wibTime.getUTCDate();
  const dayStart = new Date(Date.UTC(year, month, day, 0, 0, 0, 0) - WIB_OFFSET_MS);
  const dayEnd = new Date(Date.UTC(year, month, day, 23, 59, 59, 999) - WIB_OFFSET_MS);
  return { dayStart, dayEnd };
}

export async function findOverlappingCustomerReservations(params: {
  tenantId: string;
  customerId: string;
  bookingDate: Date;
  durationMinutes: number;
  excludeId?: string;
  db?: any;
}): Promise<{ exactConflicts: any[]; sameDayReservations: any[] }> {
  const { tenantId, customerId, bookingDate, durationMinutes } = params;
  const db = params.db || prisma;
  const { dayStart, dayEnd } = getWibCalendarDayBounds(bookingDate);
  let candidates: any[] = [];
  try {
    candidates = await db.reservation.findMany({
      where: {
        tenant_id: tenantId,
        customer_id: customerId,
        status: { in: ['confirmed', 'en_route', 'hold', 'pending'] },
        booking_date: { gte: dayStart, lte: dayEnd },
      },
      orderBy: { booking_date: 'asc' },
    });
  } catch (err: any) {
    // 173d: JANGAN senyap. Cek bentrok degradasi (fail-open) → log + alert agar
    // operator tahu ada risiko double-booking yang tidak tervalidasi.
    reportConflictCheckDegraded('customer', tenantId, err?.message);
    return { exactConflicts: [], sameDayReservations: [] };
  }
  const activeCandidates = (candidates || []).filter((r: any) => {
    if (!r.booking_date) return false;
    if (params.excludeId && r.id === params.excludeId) return false;
    return true;
  });
  const exactConflicts = activeCandidates.filter((r: any) => {
    const existingStart = new Date(r.booking_date);
    const existingDur = effectiveDuration((r as any).duration_minutes, 60);
    return intervalsOverlap(bookingDate, durationMinutes, existingStart, existingDur);
  });
  return { exactConflicts, sameDayReservations: activeCandidates };
}

type RepeatOrderTuple = {
  bookingDate?: Date | string | null;
  createdAt?: Date | string | null;
  id?: string | null;
};

/**
 * Urutan kronologis deterministik untuk repeat-order (#395).
 * - booking_date adalah kunci utama.
 * - tie-breaker: created_at, lalu id.
 * - Baris tanpa booking_date TIDAK dianggap lebih awal dari baris bertanggal
 *   (mencegah false-repeat hanya karena ada row tanpa tanggal).
 * - Bila kedua sisi tanpa booking_date: bandingkan created_at lalu id.
 */
export function isReservationPriorTo(a: RepeatOrderTuple, b: RepeatOrderTuple): boolean {
  const aDate = toTupleMs(a.bookingDate);
  const bDate = toTupleMs(b.bookingDate);
  if (aDate != null && bDate != null) {
    if (aDate !== bDate) return aDate < bDate;
    const ac = toTupleMs(a.createdAt);
    const bc = toTupleMs(b.createdAt);
    if (ac != null && bc != null && ac !== bc) return ac < bc;
    if (ac != null && bc == null) return true;
    if (ac == null && bc != null) return false;
    return String(a.id || '') < String(b.id || '');
  }
  if (aDate == null && bDate == null) {
    const ac = toTupleMs(a.createdAt);
    const bc = toTupleMs(b.createdAt);
    if (ac != null && bc != null && ac !== bc) return ac < bc;
    if (ac != null && bc == null) return true;
    if (ac == null && bc != null) return false;
    return String(a.id || '') < String(b.id || '');
  }
  // Satu bertanggal, satu tidak: yang bertanggal dianggap lebih "riil/awal".
  // Undated tidak boleh membuat dated menjadi repeat secara keliru.
  return aDate != null;
}

/**
 * Hitung status repeat order secara kronologis (#395).
 * Repeat = ada reservasi qualifying customer lain yang lebih awal dari reservasi ini.
 * Qualifying status (kanonis patient-lifecycle): confirmed/en_route/completed.
 * - excludeId ada (update/merge): bandingkan terhadap tuple baris saat ini.
 * - excludeId tidak ada (create): bandingkan terhadap bookingDate/createdAt yang diberikan.
 * Fail-safe: DB offline / error → false (tidak pernah menggagalkan operasi inti).
 */
export async function computeIsRepeatOrder(params: {
  tenantId: string;
  customerId: string;
  excludeId?: string;
  bookingDate?: Date | string | null;
  createdAt?: Date | string | null;
  db?: any;
}): Promise<boolean> {
  const { tenantId, customerId, excludeId, bookingDate, createdAt } = params;
  const db = params.db || prisma;
  try {
    const rows = await db.reservation.findMany({
      where: {
        customer_id: customerId,
        tenant_id: tenantId,
        status: { in: ['confirmed', 'en_route', 'completed'] },
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: { id: true, booking_date: true, created_at: true },
    });

    let current: RepeatOrderTuple = { bookingDate: bookingDate ?? null, createdAt: createdAt ?? null, id: excludeId ?? null };
    if (excludeId) {
      // Untuk update/merge, tuple "saat ini" wajib mencerminkan baris target.
      // Jika caller tidak memberi tuple, ambil dari DB.
      const needsLookup = bookingDate === undefined || createdAt === undefined;
      if (needsLookup) {
        const self = await db.reservation.findUnique({
          where: { id: excludeId },
          select: { id: true, booking_date: true, created_at: true },
        });
        if (self) {
          current = {
            bookingDate: bookingDate !== undefined ? bookingDate : (self as any).booking_date,
            createdAt: createdAt !== undefined ? createdAt : (self as any).created_at,
            id: (self as any).id ?? excludeId,
          };
        }
      }
    } else {
      // Create: jika createdAt tidak diberikan, pakai now (baris baru akan dibuat sekarang).
      if (current.createdAt == null) current = { ...current, createdAt: new Date() };
    }

    return (rows || []).some((r: any) =>
      isReservationPriorTo(
        { bookingDate: r.booking_date, createdAt: r.created_at, id: r.id },
        current,
      ),
    );
  } catch {
    return false;
  }
}

export async function findOverlappingStaffReservations(params: {
  tenantId: string;
  staffId: string;
  bookingDate: Date;
  durationMinutes: number;
  excludeId?: string;
  /** A3: bila diberikan (dalam transaksi lock), query memakai handle `tx`. */
  db?: any;
}): Promise<any[]> {
  const { tenantId, staffId, bookingDate, durationMinutes } = params;
  const db = params.db || prisma;
  // Kontrak durasi TUNGGAL (audit Fase 3.1): `duration_minutes` = TOTAL menit
  // terjadwal SUDAH termasuk 1x buffer transisi 20 menit. Backend DILARANG
  // menambah buffer lagi (sebelumnya 60 → 80 frontend → 100 backend = 409 palsu).
  //
  // FIX R2.1 (H5 silent staff collision): window sempit [bookingDate ± durasi]
  // TIDAK menangkap booking panjang yang MULAI sebelum windowStart namun
  // bertabrakan (mis. existing 08:00-10:00 vs new 09:30-10:00 → 0 konflik).
  // Ambil seluruh hari kalender WIB (mirror findOverlappingCustomerReservations),
  // lalu saring irisan presisi di memori via intervalsOverlap.
  const { dayStart, dayEnd } = getWibCalendarDayBounds(bookingDate);
  let candidates: any[] = [];
  try {
    candidates = await db.reservation.findMany({
      where: {
        tenant_id: tenantId,
        assigned_staff_id: staffId,
        status: { in: ACTIVE_STATUSES },
        booking_date: { gte: dayStart, lte: dayEnd },
      },
      orderBy: { booking_date: 'asc' },
    });
  } catch (err: any) {
    // 173d: JANGAN senyap. Degradasi cek bentrok staf (fail-open) → log + alert.
    reportConflictCheckDegraded('staff', tenantId, err?.message);
    return [];
  }
  return (candidates || []).filter((r: any) => {
    if (!r.booking_date) return false;
    if (params.excludeId && r.id === params.excludeId) return false;
    const existingStart = new Date(r.booking_date);
    // Kontrak tunggal: durasi tersimpan SUDAH termasuk buffer — bandingkan apa adanya.
    const existingDur = effectiveDuration((r as any).duration_minutes, 60);
    return intervalsOverlap(bookingDate, durationMinutes, existingStart, existingDur);
  });
}

/**
 * KB-6: resolver ongkir per-reservasi + evaluasi tagihan kanonis kini hidup di
 * `src/domain/payment-expected.ts` (murni, tanpa I/O). Re-export menjaga
 * kontrak impor lama dari service reservasi.
 */
export { resolveDeliveryFeeSnapshot, resolveReservationPaymentEvaluation } from '../domain/payment-expected';

/**
 * Fase 3C: Resolusi ID alamat customer_addresses.
 * Prioritas: addressId eksplisit -> cocok via addressesMatch -> buat Rumah 2 baru bila ada kandidat beda -> primary/terbaru.
 */
export async function resolveCustomerAddressId(params: {
  tenantId: string;
  customerId: string;
  explicitAddressId?: string | null;
  candidate?: {
    address?: string | null;
    kelurahan?: string | null;
    kecamatan?: string | null;
    kota?: string | null;
    lat?: number | null;
    lng?: number | null;
    distanceKm?: number | null;
    ongkir?: number | null;
    locationSource?: 'gps_pin' | 'estimated_area' | 'manual_staff' | null;
  };
  db?: any;
}): Promise<string | null> {
  const { tenantId, customerId, explicitAddressId, candidate } = params;
  if (explicitAddressId) return explicitAddressId; // pilihan eksplisit menang mutlak

  const { customerService } = await import('./customer.service');
  const {
    addressesMatch,
    normalizeAddressText,
    parseAddressTombstones,
    pruneAddressTombstones,
    matchesTombstone,
    selectEnrichmentTarget,
  } = await import('../domain/customer-address');

  try {
    let list: any[] = await customerService.getSavedAddresses(customerId, tenantId);
    if (!list.length && params.db && typeof params.db.customerAddress?.findMany === 'function') {
      try {
        const rows = await params.db.customerAddress.findMany({
          where: { tenant_id: tenantId, customer_id: customerId },
          orderBy: [{ is_primary: 'desc' }, { last_used_at: 'desc' }],
        });
        // Normalisasi baris tabel (snake_case) ke kontrak domain (camelCase)
        // agar isPreciseGps/isPrimary/lastUsedAt terbaca benar. Tanpa ini,
        // kartu gps_pin dianggap "belum presisi" dan bisa ditimpa.
        list = (rows || []).map((r: any) => ({
          id: r.id,
          label: r.label ?? 'Rumah',
          address: r.address ?? '',
          kelurahan: r.kelurahan ?? null,
          kecamatan: r.kecamatan ?? null,
          kota: r.kota ?? null,
          lat: r.lat ?? null,
          lng: r.lng ?? null,
          distanceKm: r.distance_km ?? null,
          ongkir: r.ongkir ?? null,
          landmark: r.landmark ?? null,
          locationSource: r.location_source ?? null,
          isPrimary: Boolean(r.is_primary),
          createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
          lastUsedAt: r.last_used_at ? new Date(r.last_used_at).toISOString() : new Date().toISOString(),
        }));
      } catch (_scErr3) { logBestEffortError('reservation_core.best_effort', _scErr3); }
    }
    if (!list.length) return null;

    // 1. Baca data customer untuk pewarisan koordinat yang aman
    let customer: any = null;
    try {
      customer = await customerService.getCustomerById(customerId, tenantId);
    } catch (_scErr3) { logBestEffortError('reservation_core.best_effort', _scErr3); }
    if (!customer && params.db && typeof params.db.customer?.findUnique === 'function') {
      try {
        customer = await params.db.customer.findUnique({
          where: { id: customerId, tenant_id: tenantId },
        });
      } catch (_scErr3) { logBestEffortError('reservation_core.best_effort', _scErr3); }
    }

    if (
      candidate &&
      (candidate.address ||
        candidate.kelurahan ||
        candidate.kecamatan ||
        (typeof candidate.lat === 'number' && typeof candidate.lng === 'number'))
    ) {
      // 1b. Identitas rumah berbasis TEKS: teks alamat yang persis sama dengan
      // sebuah kartu adalah bukti terkuat. Tanpa ini, koordinat root bisa
      // "menarik" kandidat ke kartu primary yang berbeda rumah (insiden
      // Gunung Anyar tertaut ke kartu Tandes, 2026-11-05).
      const candidateStreet = normalizeAddressText((candidate as any).address);
      if (candidateStreet) {
        const textMatches = list.filter(
          (a: any) => normalizeAddressText(a.address) === candidateStreet
        );
        if (textMatches.length === 1) return textMatches[0].id;
      }

      // 2. Bila candidate.lat/lng kosong TAPI customer punya koordinat valid, warisi secara aman
      const candidateHasCoords =
        typeof candidate.lat === 'number' &&
        typeof candidate.lng === 'number' &&
        Number.isFinite(candidate.lat) &&
        Number.isFinite(candidate.lng);

      // Warisan koordinat root HANYA sah bila kandidat jelas rumah yang sama
      // dengan profil root (teks jalan identik ATAU wilayah+kecamatan cocok).
      // Rumah berbeda WAJIB membawa koordinat sendiri — DILARANG meminjam
      // pin rumah lain (menyebabkan reservasi tertaut ke kartu yang salah).
      const rootStreet = normalizeAddressText((customer?.preferences as any)?.address);
      const sameStreetAsRoot = Boolean(candidateStreet) && candidateStreet === rootStreet;
      const sameHouseAsRoot =
        sameStreetAsRoot ||
        (!!customer &&
          addressesMatch(
            {
              address: (customer.preferences as any)?.address ?? '',
              kelurahan: customer.kelurahan ?? null,
              kecamatan: customer.kecamatan ?? null,
              kota: customer.kota ?? null,
            },
            {
              address: candidate.address,
              kelurahan: candidate.kelurahan,
              kecamatan: candidate.kecamatan,
              kota: candidate.kota,
            }
          ));

      if (!candidateHasCoords && customer && sameHouseAsRoot) {
        const custLat = customer.lat;
        const custLng = customer.lng;
        if (
          typeof custLat === 'number' &&
          typeof custLng === 'number' &&
          Number.isFinite(custLat) &&
          Number.isFinite(custLng)
        ) {
          candidate.lat = custLat;
          candidate.lng = custLng;
          if (candidate.distanceKm == null && typeof customer.distance_km === 'number') {
            candidate.distanceKm = customer.distance_km;
          }
          if (candidate.ongkir == null && typeof customer.ongkir === 'number') {
            candidate.ongkir = customer.ongkir;
          }
          // 3. Kunci presisi: bila customer presisi, kunci gps_pin; jangan turunkan ke estimated/manual
          const isPrecise = customer.location_source === 'gps_pin' || customer.share_location_sent === true;
          candidate.locationSource = isPrecise ? 'gps_pin' : (customer.location_source || 'estimated_area');
        }
      }

      const hit = list.find((a: any) =>
        addressesMatch(
          {
            address: a.address,
            kelurahan: a.kelurahan,
            kecamatan: a.kecamatan,
            kota: a.kota,
            lat: a.lat,
            lng: a.lng,
          },
          candidate as any
        )
      );
      if (hit) return hit.id; // cocok → pakai entri itu

      // Cek apakah kandidat cocok dengan tombstone (kartu yang pernah dihapus pelanggan/admin)
      const tombstones = pruneAddressTombstones(parseAddressTombstones(customer?.preferences));
      const isTombstoned = tombstones.some((t) => matchesTombstone(t, candidate as any));
      if (!isTombstoned) {
        // GERBANG: pin/koordinat yang melengkapi kartu lama TIDAK boleh melahirkan rumah baru.
        const enrichTarget = selectEnrichmentTarget(list as any, candidate as any);
        if (enrichTarget) {
          const target: any = enrichTarget;
          // Pertahankan identitas kartu (label + teks jalan lama). Teks kartu
          // menang atas kandidat agar shareloc tanpa teks tidak mengosongkan alamat.
          const enriched = await customerService.upsertSavedAddress(
            customerId,
            {
              id: target.id,
              label: target.label,
              address: target.address || (candidate as any).address || '',
              kelurahan: (candidate as any).kelurahan ?? target.kelurahan ?? null,
              kecamatan: (candidate as any).kecamatan ?? target.kecamatan ?? null,
              kota: (candidate as any).kota ?? target.kota ?? null,
              lat: candidate.lat ?? target.lat ?? null,
              lng: candidate.lng ?? target.lng ?? null,
              distanceKm: candidate.distanceKm ?? target.distanceKm ?? null,
              ongkir: candidate.ongkir ?? target.ongkir ?? null,
              landmark: target.landmark ?? null,
              locationSource: candidate.locationSource ?? target.locationSource ?? null,
            },
            tenantId
          );
          if (enriched) return enriched.id;
        }

        // tidak cocok + bukan tombstone + ada kandidat alamat baru → BUAT Rumah 2 via customerService
        // 4. Teruskan koordinat, jarak, ongkir, dan locationSource
        const upserted = await customerService.upsertSavedAddress(
          customerId,
          {
            address: candidate.address || '',
            kelurahan: candidate.kelurahan ?? null,
            kecamatan: candidate.kecamatan ?? null,
            kota: candidate.kota ?? null,
            lat: candidate.lat ?? null,
            lng: candidate.lng ?? null,
            distanceKm: candidate.distanceKm ?? null,
            ongkir: candidate.ongkir ?? null,
            locationSource: candidate.locationSource ?? null,
          },
          tenantId
        );
        if (upserted) return upserted.id;
      }
    }

    const primary = list.find((a: any) => a.isPrimary || a.is_primary) || list[0];
    return primary?.id || null;
  } catch {
    return null;
  }
}

/**
 * Fase 3C: Sinkronisasi rincian layanan ke tabel relasional reservation_items.
 * Idempoten: menghapus item lama reservasi tsb lalu menuliskan item baru.
 */
async function syncReservationItems(params: {
  reservationId: string;
  tenantId: string;
  treatmentDetail?: string | null;
  treatmentCategory?: string | null;
  durationMinutes?: number | null;
  purchaseValue?: number | null;
  items?: Array<{
    clinicServiceId?: string | null;
    serviceName: string;
    price: number;
    durationMinutes?: number | null;
  }>;
  db?: any;
}): Promise<void> {
  const { reservationId, tenantId, treatmentDetail, durationMinutes, purchaseValue, items } = params;
  const db = params.db || prisma;
  if (typeof db.reservationItem?.createMany !== 'function' && typeof db.reservationItem?.create !== 'function') {
    return;
  }

  try {
    let itemsToInsert: Array<{
      tenant_id: string;
      reservation_id: string;
      service_id: string | null;
      custom_name: string;
      price: number;
      duration_minutes: number | null;
    }> = [];

    if (items && items.length > 0) {
      itemsToInsert = items.map((it) => ({
        tenant_id: tenantId,
        reservation_id: reservationId,
        service_id: it.clinicServiceId || null,
        custom_name: it.serviceName,
        price: it.price,
        duration_minutes: it.durationMinutes ?? durationMinutes ?? 60,
      }));
    } else if (treatmentDetail && treatmentDetail.trim().length > 0) {
      const rawNames = treatmentDetail
        .split(/[,;\n+]/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);

      let catalogServices: any[] = [];
      try {
        catalogServices = await db.clinicService.findMany({
          where: { tenant_id: tenantId },
          select: { id: true, service_id: true, name: true, promo_price: true, original_price: true, duration_minutes: true },
        });
      } catch (_scErr3) { logBestEffortError('reservation_core.best_effort', _scErr3); }

      for (const name of rawNames) {
        const matched = (catalogServices || []).find(
          (s: any) =>
            s.name.toLowerCase() === name.toLowerCase() ||
            s.service_id.toLowerCase() === name.toLowerCase() ||
            name.toLowerCase().includes(s.name.toLowerCase())
        );

        let price = 0;
        let duration = durationMinutes || 60;
        let serviceId: string | null = null;
        let finalName = name;

        if (matched) {
          serviceId = matched.id;
          price = matched.promo_price ?? matched.original_price ?? 0;
          duration = matched.duration_minutes ?? duration;
          finalName = matched.name;
        } else {
          try {
            const { resolveTreatmentValue } = await import('./capi.service');
            const resolved = await resolveTreatmentValue(name, tenantId);
            price = (resolved && resolved > 0) ? resolved : (purchaseValue ? Math.round(purchaseValue / rawNames.length) : 0);
          } catch {
            price = purchaseValue ? Math.round(purchaseValue / rawNames.length) : 0;
          }
        }

        itemsToInsert.push({
          tenant_id: tenantId,
          reservation_id: reservationId,
          service_id: serviceId,
          custom_name: finalName,
          price,
          duration_minutes: duration,
        });
      }
    }

    if (itemsToInsert.length > 0) {
      try {
        await db.reservationItem.deleteMany({ where: { reservation_id: reservationId } });
      } catch (delErr) {
        logBestEffortError('reservation.sync_items_delete', delErr, { reservationId, tenantId });
      }

      if (typeof db.reservationItem.createMany === 'function') {
        await db.reservationItem.createMany({ data: itemsToInsert });
      } else {
        for (const item of itemsToInsert) {
          await db.reservationItem.create({ data: item });
        }
      }
    }
  } catch (err: any) {
    // Best-effort dual-write ke reservation_items (harus tercatat ke log forensik).
    logBestEffortError('reservation.sync_items', err, { reservationId, tenantId });
  }
}

export class ReservationCoreService {
  async saveReservation(params: ReservationMutationParams): Promise<ReservationResult> {
    const {
      tenantId,
      customerId,
      chatId = '',
      bookingDate = null,
      treatmentCategory,
      treatmentDetail,
      durationMinutes,
      assignedStaffId,
      purchaseValue,
      discountAmount,
      rawText,
      gestationalWeeks,
      momStage,
      maternalAnchorAt,
      babies = [],
      customerName,
      kecamatan,
      kota,
      kelurahan,
      address,
      source,
      force = false,
      status = 'confirmed',
      requestId,
      deliveryFee,
      customerAddressId,
      items,
    } = params;

    // Benteng invariant terakhir: staf internal tidak boleh dibuatkan reservasi pasien.
    // [AG][M-4][GC] Fail-closed: error DB nyata tidak boleh menelan guard (booking lolos).
    // Pengecualian sempit: sentinel "Database offline" dari tests/setup.ts (mock offline global)
    // bukan error DB nyata; guard di-skip agar suite offline tetap bisa memock jalur reservasi.
    if (customerId) {
      try {
        const findFirst = (prisma as any)?.customer?.findFirst;
        if (typeof findFirst !== 'function') {
          // Mock prisma tidak lengkap (test) — skip guard; prisma nyata selalu punya findFirst.
        } else {
          const custCheck = await findFirst({
            where: { id: customerId, tenant_id: tenantId },
            select: { id: true, phone: true, name: true, status: true, is_internal_staff: true, is_sandbox_test: true, is_admin_labeled: true, labels: { include: { label: true } } },
          });
          if (custCheck) {
            const reservationPolicy = resolveContactPolicy(custCheck);
            if (!reservationPolicy.allowAutoReservation && (custCheck as any).is_internal_staff) {
              throw new Error('INTERNAL_STAFF_RESERVATION_BLOCKED: Kontak staf internal tidak dapat dibuatkan reservasi pasien.');
            }
          }
        }
      } catch (guardErr: any) {
        if (String(guardErr?.message || '').includes('INTERNAL_STAFF_RESERVATION_BLOCKED')) throw guardErr;
        const msg = String(guardErr?.message || '');
        if (msg.includes('Database offline')) {
          // sentinel mock offline (tests/setup.ts) — skip guard; DB nyata tetap fail-closed di bawah
        } else {
          throw guardErr;
        }
      }
    }

    // A2 (KB-4): booking_date WAJIB untuk JALUR CUSTOMER (BOT/AGENT) — gerbang
    // deterministik fondasional. DILARANG menyimpan booking customer tanpa
    // tanggal (tidak bisa cek bentrok/kuota, tidak bisa dijadwalkan, memicu
    // invariant CONFIRMED_NULL_DATE). Ditaruh SEBELUM idempotency agar permintaan
    // tak bertanggal tidak "menyamar" jadi hit request_id.
    //
    // CHANNEL-AWARE: jalur ADMIN_PANEL / WEBHOOK (auto-capture admin-outbound)
    // SAH melakukan intake tanpa tanggal — admin melengkapi tanggal menyusul
    // (mis. tombol set-date). Baris intake dipaksa status 'pending' agar tidak
    // pernah menjadi `confirmed` tanpa tanggal (anti INV1), lalu di-dedup 24 jam.
    const hasValidDate = Boolean(bookingDate && !isNaN((bookingDate as Date).getTime()));
    const isCustomerChannel = source === 'BOT' || source === 'AGENT';
    if (!hasValidDate && isCustomerChannel) {
      throw new MissingBookingDateError();
    }
    // Status efektif: intake tanpa tanggal TIDAK BOLEH 'confirmed'/'hold'.
    const bookingStatus: 'pending' | 'confirmed' | 'hold' = hasValidDate ? status : 'pending';

    // Single Source of Truth: durasi NULL diresolve via katalog kanonis agar DB
    // tidak menyimpan NULL saat nama layanan valid. Anti-fabrikasi: angka hasil
    // resolve HANYA dipersist bila seluruh item dikenali katalog / tag eksplisit —
    // teks tak dikenali dibiarkan null (UI memakai estimasi tampilan).
    let duration = durationMinutes != null ? effectiveDuration(durationMinutes, 60) : null;
    if (duration == null && treatmentDetail && treatmentDetail.trim()) {
      try {
        const { treatmentCatalogService } = await import('./treatment-catalog.service');
        const breakdown = treatmentCatalogService.resolveDurationBreakdown(treatmentDetail, tenantId);
        if (breakdown.confident || breakdown.usedExplicitTag) {
          duration = effectiveDuration(breakdown.totalMinutes, 60);
        }
      } catch {
        duration = null;
      }
    }
    const validCategory = ((treatmentCategory as TreatmentCategory) || TreatmentCategory.BABY) as TreatmentCategory;
    // Fase 4.1: tandai booking di luar jam operasional (jam FLEKSIBEL — tidak
    // ditolak, hanya diberi ekspektasi + badge dashboard agar bidan menyanggupi).
    let outsideHoursTag = '';
    if (bookingDate && !isNaN(bookingDate.getTime())) {
      try {
        const { getOperationalHours, isOutsideOperationalHours } = await import('../config/operational-hours');
        const hours = await getOperationalHours(tenantId);
        if (isOutsideOperationalHours(bookingDate, hours)) outsideHoursTag = '[OUTSIDE_HOURS] Perlu konfirmasi bidan (di luar jam operasional)\n';
      } catch (_scErr2) { logBestEffortError('reservation_core.best_effort', _scErr2); }
    }
    const effectiveRawText =
      `${outsideHoursTag}${rawText ||
      `[RESERVATION:${source}] ${treatmentDetail || '-'} | ${bookingDate ? bookingDate.toISOString().slice(0, 10) : '-'} | ${customerName || '-'}`}`;

    // Fase 1 — state maternal diturunkan dari eksplisit (state sesi) atau raw_text.
    // Deep seam: semua pemanggil (bot, webhook, admin) otomatis mendapat data
    // terstruktur tanpa duplikasi parser di tiap call-site.
    const maternal = resolveMaternalState({
      rawText: effectiveRawText,
      treatmentDetail,
      treatmentCategory: validCategory,
      gestationalWeeks,
      momStage,
      anchorAt: maternalAnchorAt ?? new Date(),
    });

    // A3: baca-cek + tulis kritis (idempotency, cek bentrok, merge/create) dijalankan
    // di dalam advisory lock per (tenant+staf+hari WIB) — menutup race check-then-insert
    // double-booking. Efek samping (lifecycle/follow-up/notifikasi) dijalankan SETELAH
    // commit agar transaksi interaktif tidak tertahan (cegah timeout → rollback).
    const lockKey = computeAdvisoryLockKey(tenantId, assignedStaffId || null, hasValidDate ? (bookingDate as Date) : new Date());
    type SaveOutcome = { mode: 'idempotent' | 'reactivated' | 'merged' | 'created'; result: ReservationResult };
    // [Fase 7][A] Guard default-0 form: jangan timpa diskon existing (legacy/manual) saat merge/reactivated.
    let effectiveManualDiscountForLoyalty: number | undefined = discountAmount ?? undefined;
    let existingDiscountBeforeBooking: number | null | undefined = undefined;

    const outcome = await runWithAdvisoryLock<SaveOutcome>(lockKey, async (db) => {
    const resolvedAddressId = await resolveCustomerAddressId({
      tenantId,
      customerId,
      explicitAddressId: customerAddressId,
      candidate: (address || kelurahan || kecamatan || kota) ? {
        address: address || null,
        kelurahan: kelurahan || null,
        kecamatan: kecamatan || null,
        kota: kota || null,
      } : undefined,
      db,
    });

    // Stage 7 (R6): idempotency — bila request_id sudah pernah tersimpan untuk
    // tenant ini, kembalikan baris yang ada (retry webhook / concurrency aman).
    if (requestId && requestId.trim().length > 0) {
      try {
        const existingByRequest = await db.reservation.findFirst({
          where: { tenant_id: tenantId, request_id: requestId },
        });
        if (existingByRequest) {
          // FIX R2.3 (H9): baris `cancelled` menyimpan request_id sehingga
          // re-booking dengan kunci identik sebelumnya mengembalikan baris mati
          // (false success tanpa reservasi aktif). Reaktivasi ke status diminta.
          if (existingByRequest.status === 'cancelled') {
            // [Fase 7][A] Jangan timpa diskon existing legacy/manual dengan default-0 form.
            const existingDisc = (existingByRequest as any).discount_amount ?? null;
            const incomingDiscountRaw = (discountAmount !== undefined && discountAmount !== null) ? Math.round(Number(discountAmount)) : undefined;
            const isDefaultZeroNoChange = incomingDiscountRaw === 0 && Number(existingDisc ?? 0) > 0;
            effectiveManualDiscountForLoyalty = isDefaultZeroNoChange ? undefined : (discountAmount ?? undefined);
            existingDiscountBeforeBooking = existingDisc;
            const reactivated = await db.reservation.update({
              where: { id: existingByRequest.id },
              data: {
                status: bookingStatus,
                // Queue-First reaktivasi: booking baru = antrean baru. Reset jejak kiriman lama agar tidak dikira sudah terkirim.
                purchase_review_status: bookingStatus === 'confirmed'
                  ? 'pending'
                  : PURCHASE_REVIEW_NOT_APPLICABLE,
                purchase_event_sent_at: null,
                purchase_occurred_at: null,
                payment_verified_at: null,
                // Fase 1: state maternal terbaru (reaktivasi = booking baru).
                gestational_weeks: maternal.gestationalWeeks ?? (existingByRequest as any).gestational_weeks ?? null,
                mom_stage: maternal.momStage ?? (existingByRequest as any).mom_stage ?? null,
                hpl_date: maternal.hplDate ?? (existingByRequest as any).hpl_date ?? null,
                // Intake tanpa tanggal: pertahankan tanggal lama (jangan null-kan).
                booking_date: hasValidDate ? bookingDate : (existingByRequest as any).booking_date,
                assigned_staff_id:
                  assignedStaffId !== undefined ? assignedStaffId || null : existingByRequest.assigned_staff_id,
                duration_minutes: duration ?? (existingByRequest as any).duration_minutes ?? null,
                // KB-6: snapshot ongkir ikut direaktivasi bila diberikan eksplisit.
                ...(deliveryFee !== undefined && deliveryFee !== null ? { delivery_fee: deliveryFee } : {}),
                ...(resolvedAddressId ? { customer_address_id: resolvedAddressId } : {}),
              },
            });
            console.log(`[RESERVATION CORE] Reactivated cancelled reservation ${existingByRequest.id} via request_id=${requestId}.`);
            return { mode: 'reactivated', result: { reservation: reactivated, isNew: false, isUpdate: true } };
          }
          console.log(`[RESERVATION CORE] Idempotent hit request_id=${requestId} → reservation ${existingByRequest.id}.`);
          return { mode: 'idempotent', result: { reservation: existingByRequest, isNew: false, isUpdate: false } };
        }
      } catch (_scErr3) {
        logBestEffortError('reservation_core.best_effort', _scErr3);
      }
    }

    // --- Validasi 1 & 2: hanya bermakna bila ada bookingDate ---
    if (bookingDate && !isNaN(bookingDate.getTime())) {
      const durForCheck = duration ?? 60;

      // KB-3: gerbang kuota kapasitas harian. Berlaku untuk booking TANPA staf
      // dari jalur otomatis (BOT/AGENT) — mencegah bot menumpuk reservasi
      // confirmed tanpa terapis. Admin panel dikecualikan (admin menugaskan manual).
      if ((source === 'BOT' || source === 'AGENT') && !assignedStaffId && !force) {
        const ok = await hasCapacityForUnassignedBooking(tenantId, bookingDate, db);
        if (!ok) {
          const capacity = (await countActiveTherapists(tenantId)) ?? 0;
          throw new CapacityExceededError(capacity, capacity);
        }
      }

       const { exactConflicts, sameDayReservations } = await findOverlappingCustomerReservations({
         tenantId,
         customerId,
         bookingDate,
         durationMinutes: durForCheck,
         db,
       });

       const confirmedSameDay = sameDayReservations.filter((r: any) => r.status !== 'hold');
       const holdSameDay = sameDayReservations.filter((r: any) => r.status === 'hold');
       const customerSameDayActive = sameDayReservations.length > 0;

       // Kasus 1: Konflik Nyata ADMIN_PANEL — customer SUDAH memiliki reservasi 'confirmed'/'pending' hari ini
       if (source === 'ADMIN_PANEL' && !force && confirmedSameDay.length > 0) {
         const conflict = exactConflicts.find((r: any) => r.status === 'confirmed') || confirmedSameDay[0];
         console.warn(
           `[RESERVATION CORE] DUPLICATE_BOOKING rejected: tenantId=${tenantId}, customerId=${customerId}, date=${bookingDate ? bookingDate.toISOString() : 'null'}, treatment=${treatmentDetail || '-'}, existingId=${conflict?.id}, existingStatus=${conflict?.status}`
         );
         throw new ReservationConflictError('DUPLICATE_BOOKING', conflict);
       }

       // Validasi bentrok terapis (jika ada assignedStaffId)
       if (assignedStaffId) {
         const staffConflicts = await findOverlappingStaffReservations({
           tenantId,
           staffId: assignedStaffId,
           bookingDate,
           durationMinutes: durForCheck,
           excludeId: sameDayReservations[0]?.id,
           db,
         });
        if (staffConflicts.length > 0 && !force) {
            throw new ReservationConflictError('STAFF_COLLISION', staffConflicts[0]);
          }
       }

        // P2-4: kunci sempit (slot+treatment) — hanya merge bila interval tumpang tindih
        // (exactConflicts), bukan semua same-day. Mencegah booking pagi+sore beda treatment saling timpa.
        // Pengecualian fondasional: primary HOLD placeholder ('[HOLD] ...' / status hold) adalah wildcard —
        // upgrade hold→confirmed SELALU mengganti teks placeholder dengan treatment riil, jadi equality
        // string tidak pernah terpenuhi. Tanpa ini P2-4 me-regresi jalur auto-upgrade kasus (a) di bawah.
        const primaryDetail = sameDayReservations[0]?.treatment_detail || '';
        const primaryIsHoldPlaceholder =
          sameDayReservations[0]?.status === 'hold' || /\[HOLD\]/i.test(primaryDetail);
        const sameTreatment = Boolean(
          treatmentDetail && (primaryDetail === treatmentDetail || primaryIsHoldPlaceholder)
        );
        // KEPUTUSAN PRODUCT OWNER (dikunci): kanal otomatis (BOT / AGENT /
        // WEBHOOK) memperlakukan form berulang pada HARI KALENDER yang sama
        // sebagai pemBARUAN reservasi yang sama — update baris lama, walau
        // redaksi treatment sedikit berbeda. Mencegah duplikat slot (kasus
        // Bunda Detya/Ismail). ADMIN_PANEL tetap butuh `force` (series manual).
        const isAutomatedChannel = source === 'BOT' || source === 'AGENT' || source === 'WEBHOOK';
        const shouldMerge = exactConflicts.length > 0 && (sameTreatment || !treatmentDetail || isAutomatedChannel);
        const automatedSameDayMerge = isAutomatedChannel && customerSameDayActive;
        if (shouldMerge || automatedSameDayMerge || (customerSameDayActive && sameTreatment)) {
          if (source === 'ADMIN_PANEL' && force) {
            console.log(
              `[RESERVATION CORE] Force override: admin membuat reservasi baru meski ${exactConflicts.length} konflik menit & ${sameDayReservations.length} same-day active.`,
              `customer=${customerId} date=${bookingDate.toISOString()}`
            );
          } else {
            // Berlaku untuk:
            // a) ADMIN_PANEL saat customer HANYA punya hold (confirmedSameDay.length === 0 & holdSameDay.length > 0)
            //    -> Auto-upgrade slot hold milik customer tersebut menjadi confirmed!
            // b) BOT / WEBHOOK / AGENT -> Idempotent merge hanya bila slot & treatment sama
            const primary = sameDayReservations[0];
           const duplicates = sameDayReservations.slice(1);
           const targetStatus = status || 'confirmed';

           const isRepeatOrder = await computeIsRepeatOrder({
             tenantId,
             customerId,
             excludeId: primary.id,
             bookingDate: bookingDate,
             createdAt: (primary as any).created_at ?? null,
             db,
           });

            // [Fase 7][A] Jangan timpa diskon existing legacy/manual dengan default-0 dari form create.
            const primaryDiscountBefore = (primary as any).discount_amount ?? null;
            const incomingDiscountRaw = (discountAmount !== undefined && discountAmount !== null) ? Math.round(Number(discountAmount)) : undefined;
            const isDefaultZeroNoChange = incomingDiscountRaw === 0 && Number(primaryDiscountBefore ?? 0) > 0;
            const effectiveDiscountForMerge = isDefaultZeroNoChange ? undefined : incomingDiscountRaw;
            effectiveManualDiscountForLoyalty = isDefaultZeroNoChange ? undefined : (discountAmount ?? undefined);
            existingDiscountBeforeBooking = primaryDiscountBefore;

            const updated = await db.reservation.update({
              where: { id: primary.id },
              data: {
                status: targetStatus,
                treatment_category: (treatmentCategory as TreatmentCategory) || primary.treatment_category,
                treatment_detail: treatmentDetail !== undefined ? treatmentDetail : primary.treatment_detail,
                booking_date: bookingDate,
                duration_minutes: duration ?? (primary as any).duration_minutes ?? null,
                assigned_staff_id: assignedStaffId !== undefined ? assignedStaffId || null : primary.assigned_staff_id,
                raw_text: effectiveRawText,
                purchase_value: purchaseValue !== undefined && purchaseValue !== null ? purchaseValue : primary.purchase_value,
                // Fase 1: state maternal ikut diperbarui pada merge same-day.
                gestational_weeks: maternal.gestationalWeeks ?? (primary as any).gestational_weeks ?? null,
                mom_stage: maternal.momStage ?? (primary as any).mom_stage ?? null,
                hpl_date: maternal.hplDate ?? (primary as any).hpl_date ?? null,
                ...(effectiveDiscountForMerge !== undefined
                  ? {
                      discount_amount: Math.min(
                        effectiveDiscountForMerge,
                        Math.max(
                          0,
                          Math.round(
                            typeof purchaseValue === 'number' && Number.isFinite(purchaseValue)
                              ? purchaseValue
                              : Number(primary.purchase_value) || 0
                          )
                        )
                      ),
                    }
                  : {}),
                is_repeat_order: isRepeatOrder,
                // KB-6: snapshot ongkir bila diberikan eksplisit.
                ...(deliveryFee !== undefined && deliveryFee !== null ? { delivery_fee: deliveryFee } : {}),
                ...(resolvedAddressId ? { customer_address_id: resolvedAddressId } : {}),
              },
            });

           let consolidatedCount = 0;
           for (const dup of duplicates) {
             try {
               await db.reservation.update({ where: { id: dup.id }, data: { status: 'cancelled' } });
               consolidatedCount++;
             } catch (_scErr3) { logBestEffortError('reservation_core.best_effort', _scErr3); }
           }
           if (consolidatedCount > 0) {
             console.log(`[RESERVATION CORE] Auto-consolidated ${consolidatedCount} duplicate(s) for customer ${customerId} (kept ${primary.id}).`);
           }

           // Efek samping dijalankan SETELAH commit (di luar closure) — lihat postActions.
           return {
             mode: 'merged',
             result: { reservation: updated, isNew: false, isUpdate: true, consolidatedCount },
           };
         }
       }
    }

    // --- Tidak ada konflik: buat baru. ---
    // A2: jalur customer (BOT/AGENT) SELALU punya tanggal (dijamin gerbang atas).
    // Jalur admin/webhook tanpa tanggal = intake: dipaksa 'pending' (bookingStatus)
    // dan di-dedup 24 jam agar tidak menumpuk baris pending untuk 1 customer.
    if (!hasValidDate) {
      let recentPending: any = null;
      try {
        recentPending = await db.reservation.findFirst({
          where: {
            customer_id: customerId,
            tenant_id: tenantId,
            booking_date: null,
            created_at: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
            status: { notIn: ['cancelled', 'rejected', 'completed'] },
          },
          orderBy: { created_at: 'desc' },
        });
      } catch {
        recentPending = null;
      }
      if (recentPending) {
        const updated = await db.reservation.update({
          where: { id: recentPending.id },
          data: {
            treatment_category: validCategory,
            treatment_detail: treatmentDetail !== undefined ? treatmentDetail : recentPending.treatment_detail,
            raw_text: effectiveRawText,
            // Fase 1: intake merge mempertahankan state maternal lama bila baru kosong.
            gestational_weeks: maternal.gestationalWeeks ?? (recentPending as any).gestational_weeks ?? null,
            mom_stage: maternal.momStage ?? (recentPending as any).mom_stage ?? null,
            hpl_date: maternal.hplDate ?? (recentPending as any).hpl_date ?? null,
            purchase_value: purchaseValue !== undefined ? purchaseValue : recentPending.purchase_value,
            duration_minutes: duration ?? recentPending.duration_minutes ?? null,
            assigned_staff_id: assignedStaffId !== undefined ? assignedStaffId || null : recentPending.assigned_staff_id,
            ...(deliveryFee !== undefined && deliveryFee !== null ? { delivery_fee: deliveryFee } : {}),
            ...(resolvedAddressId ? { customer_address_id: resolvedAddressId } : {}),
          },
        });
        return { mode: 'merged', result: { reservation: updated, isNew: false, isUpdate: true } };
      }
    }

    const isRepeatOrder = await computeIsRepeatOrder({
      tenantId,
      customerId,
      bookingDate: hasValidDate ? bookingDate : null,
      createdAt: new Date(),
      db,
    });
    const createData: Prisma.ReservationUncheckedCreateInput = {
      tenant_id: tenantId,
      customer_id: customerId,
      treatment_category: validCategory,
      treatment_detail: treatmentDetail,
      booking_date: hasValidDate ? bookingDate : null,
      duration_minutes: duration,
      assigned_staff_id: assignedStaffId || null,
      raw_text: effectiveRawText,
      // Fase 1: state maternal terstruktur (usia kehamilan, tahap ibu, HPL).
      gestational_weeks: maternal.gestationalWeeks,
      mom_stage: maternal.momStage,
      hpl_date: maternal.hplDate,
      status: bookingStatus,
      purchase_value: purchaseValue ?? null,
      discount_amount: (() => {
        if (typeof discountAmount !== 'number' || !Number.isFinite(discountAmount) || discountAmount < 0) return null;
        const gross =
          typeof purchaseValue === 'number' && Number.isFinite(purchaseValue) && purchaseValue > 0
            ? Math.round(purchaseValue)
            : Math.round(discountAmount);
        return Math.min(Math.round(discountAmount), gross);
      })(),
      // Queue-First: confirmed masuk antrean CAPI. Non-purchase (hold/intake) memakai
      // sentinel eksplisit agar kolom NOT NULL tidak pernah menerima null.
      purchase_review_status: bookingStatus === 'confirmed'
        ? 'pending'
        : PURCHASE_REVIEW_NOT_APPLICABLE,
      // Integritas kasir: WAJIB null sampai uang riil diterima via recordPayment / payment-proof.
      purchase_occurred_at: null,
      // KB-6: snapshot ongkir saat booking (riwayat abadi).
      delivery_fee: deliveryFee ?? null,
      customer_address_id: resolvedAddressId || null,
      is_repeat_order: isRepeatOrder,
      request_id: requestId && requestId.trim().length > 0 ? requestId : null,
      // CG-05 (opsi flag): bot/agent non-same-day berstatus confirmed = slot
      // belum diverifikasi staf → tandai agar admin memverifikasi.
      needs_staff_verification: source !== 'ADMIN_PANEL' && bookingStatus === 'confirmed',
    };
    // Create di dalam transaksi/lock (A3). Bila gagal → pemanggil memutuskan
    // fallback in-memory (admin routes punya fallback).
    const created = await db.reservation.create({ data: createData });
    if (!created) throw new Error('Gagal membuat reservasi (hasil kosong).');
    return { mode: 'created', result: { reservation: created, isNew: true, isUpdate: false } };
    }); // akhir runWithAdvisoryLock (A3)

    // === Efek samping pasca-commit (di luar lock; best-effort) ===
    let reservation = outcome.result.reservation;

    // [AG] Fase 2: loyalty OTOMATIS semua jalur booking (created/merged/reactivated saja;
    // mode idempotent tidak memicu). Best-effort: kegagalan loyalty tidak menggagalkan booking.
    if (outcome.mode === 'created' || outcome.mode === 'merged' || outcome.mode === 'reactivated') {
      try {
        const { loyaltyService } = await import('./loyalty.service');
        const autoResult = await loyaltyService.applyAutoLoyaltyForReservation({
          tenantId,
          reservationId: reservation.id,
          manualDiscountAmount: effectiveManualDiscountForLoyalty,
          existingDiscountAmountBeforeUpdate: existingDiscountBeforeBooking,
          recomputePending: outcome.mode !== 'created',
          trigger: 'booking',
        });
        if ((autoResult as any)?.reservation) {
          reservation = (autoResult as any).reservation;
          outcome.result.reservation = reservation;
        }
      } catch (autoErr: any) {
        logBestEffortError('reservation.loyalty_auto_apply', autoErr, { reservationId: reservation.id, tenantId });
      }
    }

    // Sinkronisasi item reservasi ke tabel relasional reservation_items (Fase 3C)
    if (outcome.mode === 'merged' || outcome.mode === 'created' || outcome.mode === 'reactivated') {
      await syncReservationItems({
        reservationId: reservation.id,
        tenantId,
        treatmentDetail: treatmentDetail ?? reservation.treatment_detail,
        treatmentCategory: validCategory,
        durationMinutes: duration,
        purchaseValue,
        items,
      }).catch((err) => {
        logBestEffortError('reservation.sync_items', err, { reservationId: reservation.id, tenantId });
      });
    }

    if (outcome.mode === 'merged' || outcome.mode === 'created') {
      const { reservationLifecycleService } = await import('./reservation-lifecycle.service');
      await reservationLifecycleService.onReservationCreated({
        customerId, reservationId: reservation.id, tenantId, chatId, babies,
        customerName, kecamatan, kota, kelurahan: kelurahan || undefined, address,
      });
    }

    // KB-2: same-day request (status pending + penanda [SAME_DAY_REQUEST]) →
    // beri tahu admin segera (Web Push + Telegram) agar dicek rutenya. Badge di
    // dashboard bersumber dari status 'pending'; hilang otomatis begitu admin
    // mengubah status (confirm/cancel).
    if (
      ((reservation as any).status === 'pending' || status === 'pending') &&
      /\[SAME_DAY_REQUEST\]/i.test((reservation as any).raw_text || effectiveRawText)
    ) {
      notifySameDayRequest({
        tenantId,
        reservationId: reservation.id,
        customerName: customerName || undefined,
        treatmentDetail: treatmentDetail || undefined,
        bookingDate: bookingDate || undefined,
      }).catch((err) => {
        logBestEffortError('reservation.notify_same_day', err, { reservationId: reservation.id, tenantId });
      });
    }

    // Follow-up otomatis untuk reservasi confirmed (efek samping terstandarisasi).
    if ((reservation as any).status === 'confirmed' && bookingDate) {
      try {
        const { followUpService } = await import('./follow-up.service');
        await followUpService.createReservationFollowUps({
          reservationId: reservation.id,
          customerId,
          bookingDate,
          treatmentCategory: validCategory,
          tenantId,
        });
      } catch (fuErr: any) {
        console.warn('[RESERVATION CORE] Failed to create follow-ups:', fuErr.message);
      }
    }

    return outcome.result;
  }
}

export const reservationCoreService = new ReservationCoreService();
