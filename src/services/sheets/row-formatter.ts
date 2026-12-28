import { resolveSheetTarget, DEFAULT_MONTH_TAB_NAMES } from './month-resolver';
import { isValidChildName } from '../../utils/name-sanitizer';
import { escapeSheetCell } from '../../utils/spreadsheet-escape';

/**
 * row-formatter.ts — konversi entitas reservasi → TEPAT 17 elemen array sesuai
 * kolom A–Q rekapan operasional klinik. Modul MURNI (tanpa I/O) agar deterministik
 * dan dapat diuji offline. Semua keputusan berbasis STATE/KONTRAK DATA, bukan
 * pencocokan kalimat.
 *
 * Pemetaan kolom:
 *   A Tanggal | B Hari | C Customer | D Lokasi | E Bayi/Layanan | F Tipe Customer
 *   G Layanan Detail | H Ongkir | I Total | J Diskon | K Harga akhir | L Metode Bayar
 *   M Bukti Bayar | N Bidan | O Tip | P Follow up | Q Catatan
 */

/** Placeholder seragam agar kolom tidak pernah bergeser (17 sel selalu terisi). */
export const EMPTY_CELL = '-';

export type SheetColumnKey =
  | 'tanggal' | 'hari' | 'customer' | 'lokasi' | 'bayi_layanan' | 'tipe_customer'
  | 'layanan_detail' | 'ongkir' | 'total' | 'diskon' | 'harga_akhir' | 'metode_bayar'
  | 'bukti_bayar' | 'bidan' | 'tip' | 'follow_up' | 'catatan';

const SHEET_COLUMNS: readonly SheetColumnKey[] = [
  'tanggal', 'hari', 'customer', 'lokasi', 'bayi_layanan', 'tipe_customer',
  'layanan_detail', 'ongkir', 'total', 'diskon', 'harga_akhir', 'metode_bayar',
  'bukti_bayar', 'bidan', 'tip', 'follow_up', 'catatan',
];
export const SHEET_COLUMN_COUNT = SHEET_COLUMNS.length; // 17

/**
 * Kontrak label header kanonis A–Q (layout sheet). Urutan WAJIB sama dengan
 * SHEET_COLUMNS. Perbandingan di gateway toleran huruf besar/kecil, trim, dan
 * spasi (termasuk spasi sekitar "/") — jadi "bukti bayar"/"Bukti Bayar" dan
 * "Bayi/Layanan"/"Bayi / Layanan" sama-sama lolos.
 * Ini kontrak layout sheet (bukan hardcode data bisnis/runtime).
 */
export const SHEET_HEADER_LABELS: readonly string[] = [
  'Tanggal', 'Hari', 'Customer', 'Lokasi', 'Bayi/Layanan', 'Tipe Customer',
  'Layanan Detail', 'Ongkir', 'Total', 'Diskon', 'Harga akhir', 'Metode Bayar',
  'bukti bayar', 'Bidan', 'Tip', 'Follow up', 'Catatan',
] as const;

if (SHEET_HEADER_LABELS.length !== SHEET_COLUMN_COUNT) {
  throw new Error(`SHEET_HEADER_LABELS length mismatch: ${SHEET_HEADER_LABELS.length} != ${SHEET_COLUMN_COUNT}`);
}

const PROTECTED_COLUMN_KEYS: readonly SheetColumnKey[] = ['harga_akhir', 'tip', 'follow_up', 'catatan'];
/** Indeks 0-based: K(10), O(14), P(15), Q(16). */
export const SHEET_PROTECTED_COLUMN_INDEXES: ReadonlySet<number> = new Set(
  PROTECTED_COLUMN_KEYS.map((key) => SHEET_COLUMNS.indexOf(key))
);

export interface SheetRowReservation {
  id?: string | null;
  booking_date: Date | null;
  treatment_detail?: string | null;
  treatment_category?: string | null;
  purchase_value?: number | null;
  delivery_fee?: number | null;
  discount_amount?: number | null;
  payment_method?: string | null;
  proof_url?: string | null;
  receipt_amount?: number | null;
  is_repeat_order?: boolean | null;
  /** Ordinal riwayat transaksi nyata (jumlah reservasi qualifying lebih awal).
   *  Bila angka → otoritas new-vs-repeat; flag `is_repeat_order` DB diabaikan
   *  karena bisa terkontaminasi (bug follow-up lama). */
  prior_reservations_count?: number | null;
  status?: string | null;
  raw_text?: string | null;
}

export interface SheetRowCustomer {
  name?: string | null;
  kelurahan?: string | null;
  kecamatan?: string | null;
  kota?: string | null;
  ongkir?: number | null;
  hasAds?: boolean | null;
  adClick?: { id?: string; fbclid?: string | null; utmSource?: string | null; ctwa_clid?: string | null } | null;
}

export interface SheetRowChild {
  name?: string | null;
  raw_age_text?: string | null;
  age_months_at_registration?: number | null;
}

export interface SheetRowCustomerAddress {
  kelurahan?: string | null;
  kecamatan?: string | null;
  kota?: string | null;
  ongkir?: number | null;
}

export interface SheetRowInput {
  reservation: SheetRowReservation;
  customer?: SheetRowCustomer | null;
  customerAddress?: SheetRowCustomerAddress | null;
  child?: SheetRowChild | null;
  assignedStaffName?: string | null;
  /** Nama 12 tab bulan dari DB (TenantSheetsConfig.month_tab_names). */
  monthTabNames?: readonly string[] | null;
  /** Domain publik bot (mis. "https://app.kalababyspa.online") untuk formula hyperlink bukti bayar. */
  publicBaseUrl?: string | null;
}

const KNOWN_TAGS = [
  /\[HOLD\]/gi,
  /\[SAME_DAY_REQUEST\]/gi,
  /\[OUTSIDE_HOURS\]/gi,
  /\[V3_NATIVE_AGENT_TOOL\]/gi,
  /\[RESERVATION:[^\]]*\]/gi,
];

/** Rapikan teks bebas: buang tag internal, pipa pemisah, dan spasi berlebih. */
function cleanFreeText(value: string | null | undefined): string {
  if (value == null) return '';
  let s = String(value);
  for (const re of KNOWN_TAGS) s = s.replace(re, ' ');
  s = s.replace(/\[\s*Total[^\]]*\]/gi, ' ');
  s = s.replace(/\|/g, ' ').replace(/\s+/g, ' ').trim();
  return s;
}

function toCell(value: string | null | undefined): string {
  const s = cleanFreeText(value);
  if (!s) return EMPTY_CELL;
  if (s === EMPTY_CELL) return EMPTY_CELL;
  return escapeSheetCell(s);
}

/** Lokasi: kelurahan saja; fallback ke kecamatan/kota bila kelurahan kosong.
 * Prioritas KANONIS: customerAddress (alamat spesifik reservasi) -> customer (alamat profil).
 *
 * CERMIN dari kanon `buildEffectiveTaskAddress` (staff-reservation.service):
 * kartu reservasi = alamat yang disepakati booking. Override "profil lebih baru bila
 * rumah SAMA" TIDAK diterapkan di sini karena (a) sel hanya butuh kelurahan, dan
 * (b) tipe SheetRow* tidak membawa koordinat/timestamp. Dicatat di docs/KNOWN_ISSUES.md.
 */
export function resolveLocation(
  customer?: SheetRowCustomer | null,
  customerAddress?: SheetRowCustomerAddress | null
): string {
  if (customerAddress) {
    const kel = (customerAddress.kelurahan || '').trim();
    if (kel) return kel;
    const kec = (customerAddress.kecamatan || '').trim();
    if (kec) return kec;
    const kota = (customerAddress.kota || '').trim();
    if (kota) return kota;
  }
  if (customer) {
    const kel = (customer.kelurahan || '').trim();
    if (kel) return kel;
    const kec = (customer.kecamatan || '').trim();
    if (kec) return kec;
    const kota = (customer.kota || '').trim();
    if (kota) return kota;
  }
  return EMPTY_CELL;
}

/** Nama Bidan: cukup nama saja, tanpa prefix "Bidan". */
function sanitizeStaffName(staffName: string | null | undefined): string {
  if (!staffName) return EMPTY_CELL;
  const cleaned = staffName.replace(/^bidan\s+/i, '').trim();
  return toCell(cleaned);
}

/**
 * Tipe customer:
 * - 'Repeat' bila repeat order
 * - 'New Ads' bila pelanggan baru dan traffic datang dari iklan (adClick / hasAds)
 * - 'New' bila pelanggan baru organik/langsung
 *
 * Otoritas new-vs-repeat = ORDINAL riwayat transaksi nyata (`priorCount`), bukan
 * flag `is_repeat_order` DB yang pernah terkontaminasi bug follow-up lama. Bila
 * `priorCount` tersedia (angka), `priorCount > 0` MUTLAK menentukan; flag DB hanya
 * dipakai sebagai fallback bila ordinal tidak dihitung (mis. store non-Prisma/uji).
 */
export function resolveCustomerType(
  isRepeatOrder: boolean | null | undefined,
  customer?: SheetRowCustomer | null,
  priorCount?: number | null
): 'Repeat' | 'New Ads' | 'New' {
  const isRepeat = typeof priorCount === 'number'
    ? priorCount > 0
    : Boolean(isRepeatOrder);
  if (isRepeat) return 'Repeat';
  const hasAds = Boolean(
    customer?.hasAds ||
    customer?.adClick != null
  );
  return hasAds ? 'New Ads' : 'New';
}

/** Ongkir: snapshot reservasi menang, fallback ke customerAddress.ongkir -> Customer.ongkir (pola KB-6). */
function resolveOngkir(
  reservation: SheetRowReservation,
  customer?: SheetRowCustomer | null,
  customerAddress?: SheetRowCustomerAddress | null
): number {
  if (typeof reservation.delivery_fee === 'number') return reservation.delivery_fee;
  if (customerAddress && typeof customerAddress.ongkir === 'number') return customerAddress.ongkir;
  if (customer && typeof customer.ongkir === 'number') return customer.ongkir;
  return 0;
}

/**
 * Pencocokan nama customer defensif: toleran terhadap prefix "Bunda", tanda baca, spasi, case.
 * Contoh: "Bunda Riska Elia" vs "Riska Elia" -> MATCH.
 */
export function isCustomerMatch(sheetName: string | null | undefined, dbName: string | null | undefined): boolean {
  if (!sheetName || !dbName) return false;
  const clean = (s: string) =>
    s
      .toLowerCase()
      .replace(/^bunda\s+/i, '')
      .replace(/[^a-z0-9]/gi, '')
      .trim();
  const cSheet = clean(sheetName);
  const cDb = clean(dbName);
  if (!cSheet || !cDb) return false;
  if (cSheet === cDb) return true;
  if (cSheet.includes(cDb) || cDb.includes(cSheet)) return true;
  return false;
}

/**
 * Metode Bayar:
 * Bila reservasi memiliki foto bukti bayar (`proof_url` ada) dan `id` reservasi ada,
 * bungkus sebagai formula Google Sheets `=HYPERLINK("https://.../proof/{id}"; "{label}")`.
 * Jika tidak ada bukti, tampilkan label metode pembayaran polos (misal "Transfer BCA" atau "-").
 */
export function resolvePaymentMethodCell(
  reservation: SheetRowReservation,
  baseUrl?: string | null
): string {
  const method = (reservation.payment_method || '').trim();
  const hasProof = Boolean(reservation.proof_url && reservation.proof_url.trim());
  const label = method || (hasProof ? 'Bukti Bayar' : EMPTY_CELL);

  if (hasProof && reservation.id) {
    const domain = (baseUrl || process.env.PUBLIC_BASE_URL || 'https://app.kalababyspa.online').replace(/\/$/, '');
    const proofUrl = `${domain}/proof/${reservation.id}`;
    const escapedLabel = label.replace(/"/g, '""');
    // Catatan: Spreadsheet klinik ber-locale Indonesia (in_ID) memakai pemisah parameter titik-koma (;)
    return `=HYPERLINK("${proofUrl}"; "${escapedLabel}")`;
  }

  return toCell(label);
}

export function resolveReceiptAmountCell(reservation: SheetRowReservation): number | '' {
  const hasProof = Boolean(reservation.proof_url && reservation.proof_url.trim());
  if (!hasProof) return '';
  const amount = reservation.receipt_amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) return '';
  return Math.round(amount);
}

function resolveDiscount(reservation: SheetRowReservation): number | string {
  const d = reservation.discount_amount;
  if (typeof d === 'number' && Number.isFinite(d) && d > 0) {
    return d;
  }
  return '';
}



/**
 * Catatan Sel Kolom Total:
 * Bila reservasi memiliki nominal transfer (`receipt_amount` > 0) dan berbeda dengan
 * total yang diharapkan (layanan + ongkir - diskon), kembalikan teks keterangan selisih.
 * Bila nominal transfer pas atau belum ada bukti nominal, kembalikan string kosong.
 */
export function resolveTotalCellNote(
  reservation: SheetRowReservation,
  expectedTotal: number
): string {
  const receipt = reservation.receipt_amount;
  if (typeof receipt !== 'number' || !Number.isFinite(receipt) || receipt <= 0) {
    return '';
  }
  if (expectedTotal <= 0) return '';
  const diff = receipt - expectedTotal;
  if (diff === 0) return '';
  const formatRp = (n: number) => `Rp ${Math.abs(n).toLocaleString('id-ID')}`;
  if (diff < 0) {
    return `⚠️ Nominal transfer: ${formatRp(receipt)} (Kurang ${formatRp(diff)})`;
  }
  return `Nominal transfer: ${formatRp(receipt)} (Lebih ${formatRp(diff)})`;
}

/**
 * Bangun baris 17 kolom. WAJIB mengembalikan array panjang tepat 17.
 * @throws INVALID_BOOKING_DATE bila `booking_date` kosong/rusak.
 */
export function formatReservationToRow(input: SheetRowInput): (string | number)[] {
  const { reservation, customer, customerAddress, child, assignedStaffName } = input;

  const target = resolveSheetTarget(
    reservation.booking_date,
    input.monthTabNames ?? DEFAULT_MONTH_TAB_NAMES
  );

  const ongkir = resolveOngkir(reservation, customer, customerAddress);
  const discount = resolveDiscount(reservation);
  // Di spreadsheet klinik: "Total" = Layanan + Ongkir (sebelum diskon).
  const hargaLayanan = typeof reservation.purchase_value === 'number' ? reservation.purchase_value : 0;
  const total = hargaLayanan + ongkir;

  // Bayi: hanya nama bayi saja, tanpa usia — ghost (bukan nama manusia) disembunyikan.
  const rawChildName = child && child.name ? child.name.trim() : '';
  const childName = rawChildName && isValidChildName(rawChildName) ? rawChildName : '';

  const row: (string | number)[] = [
    target.isoDate,                                             // A Tanggal
    target.dayName,                                             // B Hari
    toCell(customer?.name),                                     // C Customer
    toCell(resolveLocation(customer, customerAddress)),         // D Lokasi (kelurahan saja)
    toCell(childName),                                          // E Bayi/Layanan (nama saja)
    resolveCustomerType(reservation.is_repeat_order, customer, reservation.prior_reservations_count), // F Tipe Customer (Repeat / New Ads / New)
    toCell(reservation.treatment_detail),                       // G Layanan Detail
    ongkir,                                                     // H Ongkir
    total,                                                      // I Total
    discount,                                                   // J Diskon (nominal bila >0, else '')
    '',                                                         // K Harga akhir (selalu kosong, dihitung rumus spreadsheet klinik)
    resolvePaymentMethodCell(reservation, input.publicBaseUrl), // L Metode Bayar
    resolveReceiptAmountCell(reservation),                      // M Bukti Bayar (nominal bukti bayar; '' bila tidak ada)
    sanitizeStaffName(assignedStaffName),                       // N Bidan
    '',                                                         // O Tip
    '',                                                         // P Follow up
    '',                                                         // Q Catatan
  ];

  if (row.length !== SHEET_COLUMN_COUNT) {
    throw new Error(`SHEET_ROW_LENGTH_MISMATCH:${row.length}`);
  }
  return row;
}

/** Ambil blok "Catatan: ..." dari raw_text (pola `extractNotesFromRawText`). */
function extractManualNote(rawText: string | null | undefined): string {
  if (!rawText) return '';
  const m = String(rawText).match(/(?:^|\n)Catatan:\s*([\s\S]*)$/i);
  return m && m[1].trim() ? m[1].trim() : '';
}
