import { geocodingService, hasStreetAddressDetail } from '../../integrations/google-maps/geocoding';
import type { ResolvedLocation } from '../../integrations/google-maps/geocoding';
import { getGazetteerCoordinates, isCityHomonymKecamatan, getGazetteerKecamatanEntries } from '../../utils/gazetteer';
import { isTypoAtMostOne, GEO_TOKEN_SKIPLIST as KECAMATAN_TOKEN_SKIPLIST } from '../../utils/typo-match';
import { deliveryService } from '../../services/delivery.service';
import { clinicConfig } from '../../config/clinic';
import { DEFAULT_TENANT_ID } from '../../config/tenant';
import { getCoverageCities, getInsideRegions, getOutsideCities } from '../../config/coverage';
import { TEMPLATES } from '../../config/persona';
import { extractLocationEvidence } from '../../domain/location-evidence';
import { resolveLocationFromEvidence } from '../../services/location-resolver.service';
import { extractAddressQueryFromUrlString } from '../../utils/google-maps-url-resolver';
import { isLocationConfirmationAffirmative } from '../state/location-helpers';
import { resolveZipcode } from '../../utils/gazetteer-zipcode-resolver';

export interface CartSnapshotItem {
  name: string;
  price: number;
  promoPrice?: number | null;
}

export interface CalculateDeliveryInput {
  locationText: string;
  streetDetail?: string;
  tenantId?: string;
  candidateTreatmentName?: string;
  /**
   * Phase 2 (audit 315036): snapshot keranjang aktif (dari session, via
   * tool-registry). Bila terisi, output WAJIB memuat rekap subtotal + ongkir
   * + grand total agar Call 2 tidak "kehilangan" total biaya.
   */
  cartSnapshot?: CartSnapshotItem[];
  /**
   * Audit 337101 (anti CTA-looping): waktu yang sudah diminta/disepakati
   * customer ("sekarang"/"hari ini"/nama hari). Bila terisi, template DILARANG
   * menanyakan "di hari apa" lagi — langsung respon pengecekan waktu tsb.
   */
  preferredDate?: string;
  /**
   * Audit 694493 (anti-premature invoicing): gatekeeper mode konsultasi vs
   * transaksional. Rekap keranjang + grand total HANYA bila true (customer
   * sudah pernah tanya harga/total). Bila false/undefined: HANYA jarak + ongkir.
   */
  priceDiscussed?: boolean;
  /**
   * Strict Information Hiding (Rule 2): nominal rupiah ongkir DITAMPILKAN hanya
   * bila customer eksplisit menanyakan ongkir/biaya/promo. Default false =
   * output HANYA konfirmasi jangkauan (tanpa nominal) agar LLM tak membocorkan.
   */
  asksDeliveryFee?: boolean;
  /**
   * Kandidat lokasi Google yang MENUNGGU verifikasi customer (insiden Demak
   * 2026-10-03). Bila diisi + pesan customer afirmatif → promosikan kandidat
   * menjadi lokasi presisi tanpa geocode ulang. Bila pesan negatif/lokasi baru
   * → kandidat dibuang dan alur normal berjalan. Decision dari STATE, bukan
   * pencocokan kalimat.
   */
  pendingLocation?: {
    kelurahan?: string;
    kecamatan?: string;
    kota?: string;
    lat?: number;
    lng?: number;
    /** Kode pos kandidat Google (dipakai saat kandidat dikonfirmasi customer). */
    zipcode?: string;
  };
  /** Teks pesan user turn ini (untuk evaluasi afirmasi kandidat lokasi). */
  incomingText?: string;
  /**
   * Pilihan alamat tersimpan (buku alamat) — DISUNTIK deterministik oleh
   * tool-pipeline setelah validasi kepemilikan (customer+tenant). Bila terisi,
   * jarak/ongkir dihitung langsung dari koordinat tersimpan TANPA geocoding ulang.
   * Bukan berasal dari argumen LLM mentah.
   */
  savedAddress?: {
    id?: string;
    label?: string;
    address?: string;
    kelurahan?: string | null;
    kecamatan?: string | null;
    kota?: string | null;
    lat?: number | null;
    lng?: number | null;
    ongkir?: number | null;
    distanceKm?: number | null;
  };
}

export interface ScheduleCtaOptions {
  preferredDate?: string;
  candidateTreatmentName?: string;
  hasCartItems?: boolean;
  /**
   * Fase 5 (CTA sesuai funnel): false = funnel BELUM committed (eksplorasi/
   * menimbang) → DILARANG todong jadwal; tanya minat. undefined/true =
   * perilaku lama (boleh tanya hari).
   */
  committed?: boolean;
  /** Fase 5: subjek sapa — 'MOMS' menyapa Bunda (tanpa "si kecil"). */
  audience?: 'MOMS' | 'CHILD';
}

/**
 * Audit 337101 + Aturan Emas 20: pilih CTA jadwal STATE-AWARE (pure function,
 * testable). Sandaran pada state sesi (hari/treatment/keranjang), BUKAN pola
 * kalimat. Tiga cabang:
 *   1. Hari sudah diminta → akui + cekkan (jangan tanya hari lagi).
 *   2. Treatment sudah dipilih (nama/keranjang) → tanya hari kunjungan.
 *   3. Treatment belum dipilih → DILARANG menodong jadwal; tanya kebutuhan.
 * Overload menerima `string` (call lama) maupun object (call baru) agar nol
 * breaking-change.
 */
export function buildScheduleCta(opts?: ScheduleCtaOptions | string): string {
  const o: ScheduleCtaOptions = typeof opts === 'string' ? { preferredDate: opts } : (opts || {});
  const preferredDate = (o.preferredDate || '').trim();
  const treatment = (o.candidateTreatmentName || '').trim();

  const subject = o.audience === 'MOMS' ? 'Bunda' : 'si kecil';
  if (preferredDate) {
    return `Untuk ketersediaan jadwal ${preferredDate}nya, akan kami bantu cekkan ketersediaan jadwal terlebih dahulu ya Bunda 🙏😊`;
  }
  if (treatment || o.hasCartItems) {
    // Fase 5: funnel belum committed → jangan todong jadwal, tanya minat dulu.
    if (o.committed === false) {
      const treatClause = treatment ? ` *${treatment}*` : '';
      return `Apakah Bunda tertarik untuk kami bantu siapkan layanan${treatClause} ini? 😊`;
    }
    const treatClause = treatment ? ` *${treatment}*` : 'nya';
    return `Untuk layanan${treatClause}, rencana mau kami bantu jadwalkan di hari apa ya Bunda? 🙏😊`;
  }
  // Single-Vocative Principle: tanpa akhiran "atau Bunda" agar tidak duplikasi vokatif.
  // Fase 5: subjek sapa audience-aware (layanan ibu DILARANG ditutup "si kecil").
  return `Rencana mau dibantu perawatan apa untuk ${subject}? 🤗`;
}

/**
 * Phase 2 (audit 315036): susun blok rekap keranjang + grand total dari
 * snapshot deterministik (harga promo per item + ongkir promo). Pure function.
 */
export function buildCartTotalRecap(
  cart: CartSnapshotItem[] | undefined,
  ongkirPromo: number
): { block: string; grandTotal: number; subtotal: number } | null {
  if (!cart || cart.length === 0) return null;
  const fmtRp = (n: number): string => `Rp ${n.toLocaleString('id-ID')}`;
  const lines = cart.map((it) => {
    const p = typeof it.promoPrice === 'number' ? it.promoPrice : it.price;
    return `- ${it.name}: ${fmtRp(p)}`;
  });
  const subtotal = cart.reduce(
    (s, it) => s + (typeof it.promoPrice === 'number' ? it.promoPrice : it.price), 0
  );
  const grandTotal = subtotal + ongkirPromo;
  const block = `Rincian layanan yang Bunda pilih:\n${lines.join('\n')}\n+ Ongkir promo: ${fmtRp(ongkirPromo)}\nTotal keseluruhan: *${fmtRp(grandTotal)}*`;
  return { block, grandTotal, subtotal };
}

/**
 * Detail alamat spesifik di query selain nama kecamatan/kota: streetDetail
 * eksplisit, penanda alamat generik (perum/gang/blok/no), ATAU token bermakna
 * (nama perumahan/POI seperti "Persada") — tanpa daftar hafalan bisnis.
 */
export function hasSpecificAddressDetail(query: string | null | undefined, streetDetail?: string): boolean {
  if (streetDetail && streetDetail.trim().length > 0) return true;
  // Bersihkan artefak format mesin (tag XML prompt <customer_message>) agar tak
  // dikira token alamat — pembersihan teknis non-semantik.
  const q = (query || '').replace(/<[^>]*>/g, ' ').toLowerCase();
  if (!q) return false;
  if (hasStreetAddressDetail(q)) return true;
  const stop = new Set([
    'di', 'ke', 'dari', 'kecamatan', 'kec', 'kota', 'kabupaten', 'desa', 'kelurahan',
    'rumah', 'saya', 'kami', 'kita', 'kamu', 'anda', 'bunda', 'kakak', 'mbak', 'mas',
    'bapak', 'ibu', 'alamat', 'daerah', 'wilayah', 'jawa', 'timur', 'surabaya', 'sidoarjo', 'gresik', 'sby', 'sda',
  ]);
  const kecName = findKecamatanInQuery(query || '');
  const kecTokens = (kecName || '').toLowerCase().split(/\s+/).filter(Boolean);
  const allTokens = q.split(/[^a-z0-9]+/).filter(Boolean);
  // Detail spesifik (nama perumahan/POI) MENEMPEL LANGSUNG pada nama kecamatan
  // ("Jambangan Persada") — bukan kata berjarak ("Alhamdulillah, ... Sedati",
  // "kami di Sedati"). Jendela ±1 token dari sebutan kecamatan.
  const kecIdx = allTokens.findIndex((t) => kecTokens.includes(t));
  const windowTokens: string[] =
    kecIdx >= 0 ? allTokens.slice(Math.max(0, kecIdx - 1), kecIdx + 2) : [];
  const tokens = windowTokens.filter((t) => {
    if (t.length < 4 || stop.has(t) || kecTokens.includes(t)) return false;
    // Token yang sejatinya typo nama kecamatan itu sendiri (bukan detail alamat).
    // Pencocokan KATA UTUH (isTypoAtMostOne ≤1 edit) — bukan substring mentah yang
    // bisa membuang detail sah / menyedot kata berimbuhan.
    if (kecTokens.some((k) => isTypoAtMostOne(t, k))) return false;
    return true;
  });
  return tokens.length > 0;
}

export interface CalculateDeliveryOutput {
  success: boolean;
  isPrecise: boolean;
  /** True bila koordinat adalah sentroid kecamatan (estimasi wilayah, bukan titik presisi). */
  isEstimatedCentroid?: boolean;
  kelurahan?: string;
  kecamatan?: string;
  kota?: string;
  formattedAddress?: string;
  distanceKm?: number;
  ongkirNormal?: number;
  ongkirPromo?: number;
  isOutOfCoverage: boolean;
  suggestedTemplateReply?: string;
  message: string;
  /**
   * Internal-only (Rule 2 Information Hiding): nominal ongkir asli yang WAJIB
   * disimpan ke state sesi meski disembunyikan dari LLM. tool-pipeline
   * memakainya untuk persist session, lalu MENGHAPUS field ini (dan semua
   * properti nominal) sebelum mem-push payload tool ke `messages` LLM.
   */
  __internalOngkirNormal?: number;
  __internalOngkirPromo?: number;
  /** Internal-only: jarak km asli bila disembunyikan dari payload LLM. */
  __internalDistanceKm?: number;
  /**
   * Internal-only: kode pos hasil reverse geocode / gazetteer. Dipakai
   * tool-pipeline untuk mengisi Customer.zipcode; DILARANG ikut payload LLM
   * (prefix `__internal` di-strip oleh buildLlmSafeToolPayload).
   */
  __internalZipcode?: string;
  /**
   * Internal-only: kandidat lokasi Google yang menunggu verifikasi customer
   * (insiden Demak 2026-10-03). Dibaca tool-pipeline untuk menulis
   * `session.pendingLocation`, lalu di-STRIP dari payload LLM (prefix
   * `__internal`) agar model tak menganggapnya lokasi final.
   */
  __internalPendingLocation?: {
    kelurahan?: string;
    kecamatan?: string;
    kota?: string;
    lat?: number;
    lng?: number;
    zipcode?: string;
  };
  /**
   * Internal-only: bukti koordinat presisi dari PESAN customer turn ini (URL Maps/geo/pin teks).
   * Dipakai tool-pipeline untuk persist ke profil customer; DIHAPUS dari payload LLM (prefix `__internal`).
   */
  __internalPinEvidence?: {
    lat: number;
    lng: number;
    kind: 'url_coords' | 'geo_coords' | 'pin_text';
    rawEvidence: string;
    isLive?: boolean;
  };
}

/**
 * Strict Tool Information Hiding (Rule 2): bila customer TIDAK menanyakan
 * ongkir/biaya, nominal rupiah DILARANG ikut di payload JSON tool yang
 * dikirim ke LLM (payload inilah yang dibaca model — lihat tool-pipeline.ts
 * yang mem-push JSON.stringify(toolResult) ke messages). `distanceKm` juga
 * disembunyikan (Aturan Emas: DILARANG menyebut jarak km bila tidak ditanya).
 * Properti di-OMIT dari payload LLM, sedangkan nilai asli dipindah ke field
 * internal `__internal*` agar state sesi tetap utuh. Teks
 * `message`/`suggestedTemplateReply` WAJIB sudah disusun tanpa nominal di
 * titik konstruksinya (bukan dipotong belakangan — anti mutilasi).
 */
export function applyFeeInformationHiding(
  output: CalculateDeliveryOutput,
  showFeeNominal: boolean
): CalculateDeliveryOutput {
  if (showFeeNominal) return output;
  return {
    ...output,
    ongkirNormal: undefined,
    ongkirPromo: undefined,
    distanceKm: undefined,
    __internalOngkirNormal: output.ongkirNormal,
    __internalOngkirPromo: output.ongkirPromo,
    __internalDistanceKm: output.distanceKm,
  };
}

/**
 * Resolusi kode pos deterministik untuk satu titik/wilayah.
 * Prioritas: kode pos presisi dari reverse geocode (bila ada), lalu gazetteer
 * (kelurahan+kecamatan, kecamatan, atau free-text). Tidak pernah melempar error
 * ke alur chat — kode pos adalah enrichment non-kritis.
 */
function resolveZipcodeForLocation(input: {
  kelurahan?: string | null;
  kecamatan?: string | null;
  kota?: string | null;
  text?: string | null;
}): string | undefined {
  try {
    return resolveZipcode({
      kelurahan: input.kelurahan || undefined,
      kecamatan: input.kecamatan || undefined,
      kota: input.kota || undefined,
      text: input.text || undefined,
    }) || undefined;
  } catch {
    return undefined;
  }
}

export const CALCULATE_DELIVERY_TOOL_SCHEMA = {
  type: 'function',
  function: {
    name: 'calculate_delivery',
    description: 'Wajib dipanggil setiap kali customer menyebutkan nama lokasi/rumah/daerah/kelurahan/desa/kecamatan/kota (termasuk Surabaya, Sidoarjo, Gresik, Menganti, atau daerah sekitar lainnya) untuk memverifikasi apakah jarak rute jalan masih dalam jangkauan homecare (<= 30 km) serta menghitung tarif ongkir resmi (normal & promo). DILARANG menanyakan jarak km kepada customer.',
    parameters: {
      type: 'object',
      properties: {
        locationText: {
          type: 'string',
          description: 'Nama kelurahan, desa, perumahan, patokan, kecamatan, kota, alamat lengkap customer (misal: "Pelemwatu Menganti Gresik"), ATAU tautan lokasi Google Maps yang dikirim customer (share.google, maps.app.goo.gl, goo.gl/maps — kirim URL apa adanya, tool akan meresolve koordinatnya otomatis).'
        },
        streetDetail: {
          type: 'string',
          description: 'Detail nomor rumah atau RT/RW jika ada.'
        },
        candidateTreatmentName: {
          type: 'string',
          description: 'Nama perawatan yang disebut customer pada pesan saat ini, bila ada; kosongkan bila tidak disebut.'
        },
        savedAddressId: {
          type: 'string',
          description: 'ID alamat tersimpan yang sedang dipilih customer dari daftar [ALAMAT TERSIMPAN CUSTOMER] (bila customer memilih salah satu rumah yang sudah pernah dipakai). ID ditulis APA ADANYA dari daftar. Kosongkan bila customer menyebut alamat/daerah baru.'
        },
        asksDeliveryFee: {
          type: 'boolean',
          description: 'TRUE hanya bila customer eksplisit menanyakan ongkir/biaya/promo ("ada ongkir?", "berapa ongkirnya"). Bila ragu, isi false.'
        }
      },
      // locationText ATAU savedAddressId wajib terisi — dijaga zod refine
      // (validateToolArgs). Daftar kosong agar LLM bebas kirim savedAddressId
      // saja tanpa locationText saat customer memilih alamat tersimpan.
      required: []
    }
  }
};

// Validasi batas & wilayah luas — data-driven tanpa regex hafalan (Pilar 5):
// - Daftar kota luar sebagai DATA (bukan regex); keputusan final tetap berbasis
//   jarak koordinat riil (distanceKm > 30) + kota hasil geocoding hierarkis.
// - Wilayah luas dicek via pencocokan token includes terhadap gazetteer/kota,
//   bukan regex kaku.
const OUTSIDE_CITY_NAMES = getOutsideCities();

/** Sinyal awal kota luar via word-boundary data-driven (bukan regex, bukan substring mentah). */
function textMentionsOutsideCity(text: string): boolean {
  const lower = (text || '').toLowerCase();
  if (!lower) return false;
  const normalized = ' ' + lower.replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  const words = new Set(lower.split(/[^a-z0-9]+/).filter(Boolean));
  return OUTSIDE_CITY_NAMES.some((c) => {
    const name = String(c || '').toLowerCase();
    if (!name) return false;
    return name.includes(' ') ? normalized.includes(' ' + name + ' ') : words.has(name);
  });
}

/** Kota hasil geocoding di luar hierarki cakupan homecare — daftar dari config/coverage (env-driven). */
function isOutsideCoverageKota(kota: string | undefined): boolean {
  const lower = (kota || '').toLowerCase();
  if (!lower) return false;
  const inside = getInsideRegions();
  if (inside.some((k) => lower.includes(k))) return false;
  return textMentionsOutsideCity(lower);
}

const COVERAGE_CITY_NAMES = getCoverageCities();
const CITY_DIRECTION_WORDS = ['barat', 'timur', 'selatan', 'utara', 'pusat'];
const BROAD_PREFIXES = ['rumah d ', 'rumah di ', 'daerah ', 'wilayah ', 'di ', 'ke ', 'kecamatan ', 'kec ', 'kota '];

/** Normalisasi ringan tanpa regex: lowercase + trim + rapikan spasi ganda. */
function normalizeRegionQuery(text: string): string {
  let s = (text || '').toLowerCase().trim();
  let collapsed = '';
  let prevSpace = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const isSpace = ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
    if (isSpace) {
      if (!prevSpace) collapsed += ' ';
      prevSpace = true;
    } else {
      collapsed += ch;
      prevSpace = false;
    }
  }
  return collapsed.trim();
}

/**
 * Deteksi wilayah terlalu luas secara data-driven (pengganti BROAD_REGION_RE):
 * query yang setelah dikupas prefix-nya hanya tersisa nama kota/kabupaten besar
 * ("surabaya", "sidoarjo", "gresik") atau kota + arah ("surabaya barat").
 */
function isBroadRegionQuery(text: string): boolean {
  let s = normalizeRegionQuery(text);
  if (!s) return false;
  let stripped = true;
  while (stripped) {
    stripped = false;
    for (const p of BROAD_PREFIXES) {
      if (s.startsWith(p)) {
        s = s.slice(p.length).trim();
        stripped = true;
        break;
      }
    }
  }
  if (COVERAGE_CITY_NAMES.includes(s)) return true;
  const parts = s.split(' ').filter((t) => t.length > 0);
  if (parts.length === 2 && COVERAGE_CITY_NAMES.includes(parts[0]) && CITY_DIRECTION_WORDS.includes(parts[1])) {
    return true;
  }
  return false;
}

// Data-driven kecamatan matcher (toleran typo ringan, tanpa regex patchwork):
// mengenali nama kecamatan resmi dari database gazetteer di dalam query,
// termasuk varian salah ketik 1 huruf (misal "memganti" → "Menganti").
// Delegates to central gazetteer service (Single Source of Truth) — no direct fs I/O.
function getKecamatanNames(): Array<{ lower: string; orig: string }> {
  // Filter len >=4 to match previous behavior (skip short kecamatan names)
  return getGazetteerKecamatanEntries().filter((e) => e.lower.length >= 4);
}

export function initKecamatanGazetteerSync(): void {
  // Eagerly warm central cache — no-op if already initialized
  getKecamatanNames();
}
initKecamatanGazetteerSync();
function findKecamatanInQuery(query: string): string | null {
  const rawLower = (query || '').toLowerCase();
  const queryNormalized = ' ' + rawLower.replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  const tokens = rawLower
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 4 && !KECAMATAN_TOKEN_SKIPLIST.has(t));
  if (tokens.length === 0) return null;
  for (const { lower, orig } of getKecamatanNames()) {
    if (lower.includes(' ')) {
      // Frasa multi-kata (mis. "tenggilis mejoyo", "karang pilang") — berbatas kata.
      if (queryNormalized.includes(' ' + lower + ' ')) return orig;
    } else {
      // Kata tunggal: WAJIB exact match kata utuh (bukan substring t.includes(lower)
      // yang menghalusinasi "tertarik" → Kecamatan Tarik).
      if (tokens.includes(lower)) return orig;
      // Typo 1-huruf pada kata tunggal panjang (selisih panjang ≤1).
      if (lower.length >= 6) {
        for (const t of tokens) {
          if (Math.abs(t.length - lower.length) <= 1 && isTypoAtMostOne(t, lower)) return orig;
        }
      }
    }
  }
  return null;
}

export async function executeCalculateDelivery(input: CalculateDeliveryInput): Promise<CalculateDeliveryOutput> {
  const { locationText, streetDetail, tenantId = DEFAULT_TENANT_ID, candidateTreatmentName, cartSnapshot, preferredDate, priceDiscussed, asksDeliveryFee } = input;

  // ── Buku alamat: alamat tersimpan (deterministik, koordinat terverifikasi) ──
  // Bila pipeline menyuntik entri alamat tersimpan yang valid milik customer ini,
  // pakai koordinatnya langsung — tanpa geocoding ulang (anti degradasi akurasi).
  const sa = input.savedAddress;
  if (sa && sa.lat != null && sa.lng != null && Number.isFinite(sa.lat) && Number.isFinite(sa.lng)) {
    const shouldShowCartRecapSa = priceDiscussed === true;
    const askedFeeSa = asksDeliveryFee === true;
    const deliveryResult = await deliveryService.calculateDelivery({ lat: sa.lat, lng: sa.lng }, undefined, tenantId);
    const distanceKm = deliveryResult.distanceKm;
    const ongkirNormal = deliveryResult.normalPrice;
    const ongkirPromo = deliveryResult.ongkir;
    const maxCoverageKm = deliveryResult.maxCoverageKm ?? clinicConfig.maxDeliveryDistanceKm;
    const isOutOfCoverage = deliveryResult.isOutOfCoverage || distanceKm > maxCoverageKm;
    const kelurahan = sa.kelurahan || sa.kecamatan || sa.address || 'Titik Lokasi Tersimpan';
    const hasCartItems = (cartSnapshot || []).length > 0;
    const showFeeNominal = askedFeeSa || !isOutOfCoverage;
    const scheduleCta = !isOutOfCoverage
      ? buildScheduleCta({ preferredDate, candidateTreatmentName, hasCartItems })
      : undefined;
    const saTemplate = isOutOfCoverage
      ? TEMPLATES.outOfCoverage({ distanceKm, maxCoverageKm })
      : showFeeNominal
        ? TEMPLATES.ongkirInfo({
            distanceKm,
            normalPrice: ongkirNormal,
            promoPrice: ongkirPromo,
            freeTierKm: deliveryResult.freeTierKm,
            candidateTreatmentName,
            ...(scheduleCta && preferredDate ? { scheduleCta } : {}),
          })
        : TEMPLATES.inCoverageNoFee({ kelurahan, scheduleCta: scheduleCta! });
    const saRecap = isOutOfCoverage || !shouldShowCartRecapSa ? null : buildCartTotalRecap(cartSnapshot, ongkirPromo);
    const saTemplateWithRecap = saRecap ? `${saTemplate}\n\n${saRecap.block}` : saTemplate;
    const saMessageBase = isOutOfCoverage
      ? `Alamat tersimpan (${sa.label || kelurahan}) berada di luar batas jangkauan layanan homecare klinik (${distanceKm} km, maks ${maxCoverageKm} km).`
      : `Alamat tersimpan ${sa.label ? `"${sa.label}" ` : ''}(${kelurahan}) masuk dalam area jangkauan layanan homecare Bidan kami (${distanceKm} km).`;
    const saOutput: CalculateDeliveryOutput = {
      success: true,
      isPrecise: true,
      kelurahan: sa.kelurahan ?? undefined,
      kecamatan: sa.kecamatan ?? undefined,
      kota: sa.kota ?? undefined,
      distanceKm,
      ongkirNormal,
      ongkirPromo,
      isOutOfCoverage,
      suggestedTemplateReply: saTemplateWithRecap,
      message: saRecap ? `${saMessageBase}\n\n${saRecap.block}` : saMessageBase,
      __internalZipcode: resolveZipcodeForLocation({
        kelurahan: sa.kelurahan,
        kecamatan: sa.kecamatan,
        kota: sa.kota,
        text: sa.address,
      }),
    };
    return applyFeeInformationHiding(saOutput, showFeeNominal);
  }
  // Audit 694493: gatekeeper mode konsultasi vs transaksional — rekap nota
  // HANYA bila customer sudah tanya harga/total.
  const shouldShowCartRecap = priceDiscussed === true;
  // Kontrak sesi 779408 (keputusan user): nominal ongkir dibuka bila customer
  // menanyakan biaya ATAU lokasi terverifikasi PRESISI (lihat `showFeeNominal`
  // final per-branch di bawah — bergantung hasil geocoding). Centroid kecamatan
  // (estimasi) & kecamatan luas (imprecise) TIDAK membuka nominal.
  const askedFee = asksDeliveryFee === true;
  // Normalisasi deterministik singkatan wilayah (anti-degradasi akurasi)
  let normalizedLocation = locationText.trim();
  if (/^kel\.?\s+/i.test(normalizedLocation)) {
    normalizedLocation = normalizedLocation.replace(/^kel\.?\s+/i, 'Kelurahan ');
  } else if (/^kec\.?\s+/i.test(normalizedLocation)) {
    normalizedLocation = normalizedLocation.replace(/^kec\.?\s+/i, 'Kecamatan ');
  } else if (/^ds\.?\s+/i.test(normalizedLocation)) {
    normalizedLocation = normalizedLocation.replace(/^ds\.?\s+/i, 'Desa ');
  }
  // `let` agar fallback addressQuery dari link Maps bisa menggantikan query
  // mentah secara transparan (Phase 0 audit 315036).
  let compositeQuery = streetDetail ? `${normalizedLocation} ${streetDetail}` : normalizedLocation;

  // Phase 0 — Resolusi shortlink Google Maps (share.google / maps.app.goo.gl /
  // goo.gl/maps): customer yang kirim link lokasi LANGSUNG dihitung jarak &
  // ongkirnya tanpa diminta shareloc ulang. Gagal resolve → jatuh ke jalur
  // geocoding teks biasa di bawah (tidak pernah melempar error ke customer).
  // Deviasi dari plan: deliveryService.calculateDeliveryByCoords() tidak ada —
  // dipakai calculateDelivery({lat, lng}, undefined, tenantId) sesuai API riil
  // (preseden: human-background-enrichment.service.ts).
  try {
    const urlEvidence = extractLocationEvidence(compositeQuery).find((e) => e.kind === 'maps_url');
    if (urlEvidence) {
      const resolvedCoords = await resolveLocationFromEvidence(urlEvidence, tenantId, { addressTextHint: compositeQuery });
      // Hanya sumber GPS presisi yang boleh membuka nominal; hasil geocode teks
      // (`url_text_geocoded`) tetap diperlakukan sebagai perkiraan seperti dulu.
      const isGpsEvidenceSource =
        resolvedCoords.source === 'url_coords' ||
        resolvedCoords.source === 'geo_coords' ||
        resolvedCoords.source === 'pin_coords';
      if (resolvedCoords.success && isGpsEvidenceSource && resolvedCoords.lat != null && resolvedCoords.lng != null) {
        const lat = resolvedCoords.lat;
        const lng = resolvedCoords.lng;
        // reverseGeocode sudah dilakukan seam resolver dengan hint yang sama;
        // pakai hasilnya agar tidak ada panggilan ganda.
        const reversed = {
          kelurahan: resolvedCoords.kelurahan,
          kecamatan: resolvedCoords.kecamatan,
          kota: resolvedCoords.kota,
          formattedAddress: resolvedCoords.formattedAddress,
          zipcode: resolvedCoords.zipcode,
        };
        const deliveryResult = await deliveryService.calculateDelivery({ lat, lng }, undefined, tenantId);
        const distanceKm = deliveryResult.distanceKm;
        const ongkirNormal = deliveryResult.normalPrice;
        const ongkirPromo = deliveryResult.ongkir;
        // Batas jangkauan & gratis-ongkir WAJIB dari tier DB (SaaS-ready), bukan
        // literal 30/5. calculateDelivery sudah mengembalikan maxCoverageKm &
        // freeTierKm dari tier tenant; fallback ke konfigurasi klinik bila kosong.
        const maxCoverageKm = deliveryResult.maxCoverageKm ?? clinicConfig.maxDeliveryDistanceKm;
        const isOutOfCoverage = deliveryResult.isOutOfCoverage || distanceKm > maxCoverageKm;
        const kelurahan = reversed?.kelurahan || 'Titik Lokasi Terpilih';
        const hasCartItems = (cartSnapshot || []).length > 0;
        // Kontrak 779408: lokasi presisi (bukan centroid) membuka nominal.
        const urlShowFeeNominal = askedFee || (resolvedCoords.success && !isOutOfCoverage);
        const scheduleCta = !isOutOfCoverage
          ? buildScheduleCta({ preferredDate, candidateTreatmentName, hasCartItems })
          : undefined;
        const suggestedTemplateReply = isOutOfCoverage
          ? TEMPLATES.outOfCoverage({ distanceKm, maxCoverageKm })
          : urlShowFeeNominal
            ? TEMPLATES.ongkirInfo({
                distanceKm,
                normalPrice: ongkirNormal,
                promoPrice: ongkirPromo,
                freeTierKm: deliveryResult.freeTierKm,
                candidateTreatmentName,
                // Audit 337101: override CTA di DALAM template (bukan append)
                // agar pertanyaan "hari apa" bawaan template ikut terganti.
                ...(scheduleCta && preferredDate ? { scheduleCta } : {}),
              })
            : TEMPLATES.inCoverageNoFee({ kelurahan, scheduleCta: scheduleCta! });
        console.log(JSON.stringify({ event: 'V3_TOOL_DELIVERY_URL_RESOLVED', tenantId, lat, lng, distanceKm, timestamp: new Date().toISOString() }));
        // Phase 2 (audit 315036) diharmonisasikan audit 694493: rekap nota
        // HANYA bila priceDiscussed (mode transaksional).
        const urlCartRecap = isOutOfCoverage || !shouldShowCartRecap ? null : buildCartTotalRecap(cartSnapshot, ongkirPromo);
        const urlTemplate = urlCartRecap
          ? `${suggestedTemplateReply}\n\n${urlCartRecap.block}${preferredDate ? '' : `\n\n${buildScheduleCta({ candidateTreatmentName, hasCartItems: true })}`}`
          : suggestedTemplateReply;
        // Mandat total otomatis (audit 315036): recap grand total ikut di
        // `message` (payload LLM), bukan hanya di suggestedTemplateReply —
        // Call 2 tidak boleh "kehilangan" total biaya saat mode transaksional.
        const urlMessageBase = isOutOfCoverage
          ? `Titik share location berhasil diidentifikasi: jarak rute kurang lebih ${distanceKm} km, melebihi batas jangkauan layanan klinik (maks ${maxCoverageKm} km).`
          : `Area ${kelurahan} masuk dalam area jangkauan layanan homecare Bidan kami (${distanceKm} km).`;
        const urlMessage = urlCartRecap
          ? `${urlMessageBase}\n\n${urlCartRecap.block}`
          : urlMessageBase;
        const urlOutput: CalculateDeliveryOutput = {
          success: true,
          isPrecise: true,
          kelurahan,
          kecamatan: reversed?.kecamatan,
          kota: reversed?.kota || 'Sidoarjo/Surabaya',
          formattedAddress: reversed?.formattedAddress,
          distanceKm,
          ongkirNormal,
          ongkirPromo,
          isOutOfCoverage,
          suggestedTemplateReply: urlTemplate,
          message: urlMessage,
          // Bukti pin presisi dari pesan turn ini (6C.1) — internal-only, di-strip
          // dari payload LLM oleh buildLlmSafeToolPayload (prefix `__internal`).
          __internalPinEvidence: {
            lat,
            lng,
            kind: resolvedCoords.source === 'geo_coords' ? 'geo_coords' : 'url_coords',
            rawEvidence: urlEvidence.raw,
          },
          __internalZipcode: reversed?.zipcode || resolveZipcodeForLocation({
            kelurahan: reversed?.kelurahan,
            kecamatan: reversed?.kecamatan,
            kota: reversed?.kota,
            text: compositeQuery,
          }),
        };
        return applyFeeInformationHiding(urlOutput, urlShowFeeNominal);
      }
      // Fallback alamat (audit 315036): pin tempat tanpa koordinat tetapi
      // membawa teks alamat (?q=...) → gantikan query mentah dengan teks
      // alamatnya agar geocoding teks di bawah memprosesnya transparan.
      // Raw URL Maps DILARANG dilempar ke geocodingService.geocodeText().
      const addressQuery = resolvedCoords.addressQueryUsed || extractAddressQueryFromUrlString(urlEvidence.url || '');
      if (addressQuery) {
        compositeQuery = streetDetail
          ? `${addressQuery} ${streetDetail}`
          : addressQuery;
        console.log(JSON.stringify({ event: 'V3_TOOL_DELIVERY_URL_ADDRESS_FALLBACK', tenantId, addressQuery, timestamp: new Date().toISOString() }));
      }
    }
  } catch (urlErr: any) {
    console.warn(JSON.stringify({ event: 'V3_TOOL_DELIVERY_URL_FALLBACK', tenantId, error: urlErr?.message, timestamp: new Date().toISOString() }));
  }

  // Sinyal awal kota luar (data-driven includes, bukan regex hafalan).
  // Keputusan final tetap berbasis jarak koordinat riil + hierarki kota geocoding.
  const isExplicitOutsideCity = textMentionsOutsideCity(locationText);

  // Phase 0b — Pin lokasi WhatsApp native (insiden Rizky 6285236127747).
  // Teks "[Shared Location: lat, lng]" / "[LOCATION: Lat ..., Lng ...]" jatuh
  // ke geocoding NAMA daerah (guzzle) dan gagal → bot malah minta kelurahan
  // padahal koordinat sudah di tangan. Cabang ini menghitung jarak/ongkir
  // langsung dari koordinat, cermin cabang URL Maps di atas.
  try {
    const pinEvidence = extractLocationEvidence(locationText).find((e) => e.kind === 'pin_coords');
    if (pinEvidence && pinEvidence.lat != null && pinEvidence.lng != null) {
      const { lat, lng } = { lat: pinEvidence.lat, lng: pinEvidence.lng };
      const [reversed, deliveryResult] = await Promise.all([
        geocodingService.reverseGeocode(lat, lng, { addressTextHint: locationText }, tenantId).catch(() => null),
        deliveryService.calculateDelivery({ lat, lng }, { lat: clinicConfig.lat, lng: clinicConfig.lng }, tenantId),
      ]);
      const distanceKm = deliveryResult.distanceKm;
      const ongkirNormal = deliveryResult.normalPrice;
      const ongkirPromo = deliveryResult.ongkir;
      const maxCoverageKm = deliveryResult.maxCoverageKm ?? clinicConfig.maxDeliveryDistanceKm;
      const isOutOfCoverage = deliveryResult.isOutOfCoverage || distanceKm > maxCoverageKm;
      const kelurahan = reversed?.kelurahan || 'Titik Lokasi Terpilih';
      const hasCartItems = (cartSnapshot || []).length > 0;
      const pinShowFeeNominal = askedFee || !isOutOfCoverage;
      const scheduleCta = !isOutOfCoverage
        ? buildScheduleCta({ preferredDate, candidateTreatmentName, hasCartItems })
        : undefined;
      const pinTemplate = isOutOfCoverage
        ? TEMPLATES.outOfCoverage({ distanceKm, maxCoverageKm })
        : pinShowFeeNominal
          ? TEMPLATES.ongkirInfo({
              distanceKm,
              normalPrice: ongkirNormal,
              promoPrice: ongkirPromo,
              freeTierKm: deliveryResult.freeTierKm,
              candidateTreatmentName,
              ...(scheduleCta && preferredDate ? { scheduleCta } : {}),
            })
          : TEMPLATES.inCoverageNoFee({ kelurahan, scheduleCta: scheduleCta! });
      const pinRecap = isOutOfCoverage || !shouldShowCartRecap ? null : buildCartTotalRecap(cartSnapshot, ongkirPromo);
      const pinTemplateWithRecap = pinRecap ? `${pinTemplate}\n\n${pinRecap.block}` : pinTemplate;
      const pinMessageBase = isOutOfCoverage
        ? `Titik share location berhasil diidentifikasi: jarak rute kurang lebih ${distanceKm} km, melebihi batas jangkauan layanan klinik (maks ${maxCoverageKm} km).`
        : `Area ${kelurahan} masuk dalam area jangkauan layanan homecare Bidan kami (${distanceKm} km).`;
      const pinMessage = pinRecap ? `${pinMessageBase}\n\n${pinRecap.block}` : pinMessageBase;
      console.log(JSON.stringify({ event: 'V3_TOOL_DELIVERY_PIN_RESOLVED', tenantId, lat, lng, distanceKm, timestamp: new Date().toISOString() }));
      // Penanda mesin (bukan pola kalimat): normalizer menulis prefix kanonis
      // `[LIVE_LOCATION: ...]` untuk live location. Dipakai sebagai flag provenance.
      const isLivePin = /\[live_location\b/i.test(locationText);
      const pinOutput: CalculateDeliveryOutput = {
        success: true,
        isPrecise: true,
        kelurahan,
        kecamatan: reversed?.kecamatan,
        kota: reversed?.kota || 'Sidoarjo/Surabaya',
        formattedAddress: reversed?.formattedAddress,
        distanceKm,
        ongkirNormal,
        ongkirPromo,
        isOutOfCoverage,
        suggestedTemplateReply: pinTemplateWithRecap,
        message: pinMessage,
        // Bukti pin presisi dari pesan turn ini (6C.1) — internal-only.
        __internalPinEvidence: {
          lat,
          lng,
          kind: 'pin_text',
          rawEvidence: pinEvidence.raw,
          ...(isLivePin ? { isLive: true } : {}),
        },
        __internalZipcode: reversed?.zipcode || resolveZipcodeForLocation({
          kelurahan: reversed?.kelurahan,
          kecamatan: reversed?.kecamatan,
          kota: reversed?.kota,
          text: locationText,
        }),
      };
      return applyFeeInformationHiding(pinOutput, pinShowFeeNominal);
    }
  } catch (pinErr: any) {
    console.warn(JSON.stringify({ event: 'V3_TOOL_DELIVERY_PIN_FALLBACK', tenantId, error: pinErr?.message, timestamp: new Date().toISOString() }));
  }

  if (!locationText || locationText.trim().length < 2) {
    return {
      success: false,
      isPrecise: false,
      isOutOfCoverage: false,
      message: 'Lokasi terlalu singkat atau kosong. Mohon tanyakan nama daerah/kelurahan yang lebih jelas.'
    };
  }

  // 1. Cek Wilayah Terlalu Luas (Surabaya Barat, Surabaya Timur, Sidoarjo, dll.)
  // Data-driven via gazetteer level kota (pengganti BROAD_REGION_RE).
  if (isBroadRegionQuery(compositeQuery) || isBroadRegionQuery(locationText)) {
    return {
      success: false,
      isPrecise: false,
      isOutOfCoverage: false,
      message: `Area "${locationText}" masih terlalu luas untuk menghitung jarak dan tarif ongkir pasti. Mohon sampaikan dengan ramah bahwa area ${locationText} cukup luas, lalu tanyakan nama kelurahan, perumahan, atau patokan terdekatnya agar bisa kami bantu cekkan jarak pasti dan ketersediaan Bidan.`
    };
  }

  try {
    // Verifikasi kandidat lokasi Google (insiden Demak 2026-10-03): bila turn
    // sebelumnya menitipkan kandidat (session.pendingLocation) dan pesan
    // customer turn ini AFIRMATIF ("iya/ya betul"), promosikan kandidat menjadi
    // lokasi presisi TANPA geocode ulang. State-gated (bukan pola kalimat):
    // kandidat yang negatif/kosong → dibuang, alur normal (geocode) berjalan.
    const pendingLoc = input.pendingLocation;
    let resolved: ResolvedLocation;
    const pendingAffirmed = Boolean(
      pendingLoc?.kelurahan &&
      isLocationConfirmationAffirmative(input.incomingText)
    );
    if (pendingAffirmed) {
      resolved = {
        isPrecise: true,
        kelurahan: pendingLoc!.kelurahan,
        kecamatan: pendingLoc!.kecamatan,
        kota: pendingLoc!.kota,
        lat: pendingLoc!.lat,
        lng: pendingLoc!.lng,
        zipcode: pendingLoc!.zipcode,
        formattedAddress: `${pendingLoc!.kelurahan}, ${pendingLoc!.kecamatan || ''}, ${pendingLoc!.kota || ''}`.replace(/, \s*$/, ''),
      };
      console.log(JSON.stringify({ event: 'V3_LOCATION_CANDIDATE_CONFIRMED', tenantId, kelurahan: pendingLoc!.kelurahan, timestamp: new Date().toISOString() }));
    } else {
      resolved = await geocodingService.geocodeText(compositeQuery, tenantId);

      if (!resolved.isPrecise && compositeQuery !== locationText) {
        const locResolved = await geocodingService.geocodeText(locationText, tenantId);
        if (locResolved.isPrecise) {
          resolved = locResolved;
        }
      }

      // Kandidat Google (nama jalan, mis. "Jl. Demak") — Google memberi
      // kandidat, gazetteer mengesahkan (sudah di crossCheckGazetteer), tapi
      // DILARANG dikunci sebagai lokasi sebelum customer mengonfirmasi.
      // Kembalikan pertanyaan verifikasi (bukan pernyataan) + titipkan
      // kandidat ke sesi via field internal.
      if (!resolved.isPrecise && (resolved as any).candidateFrom === 'google' && resolved.kelurahan && resolved.kecamatan) {
        return {
          success: false,
          isPrecise: false,
          isOutOfCoverage: false,
          kelurahan: resolved.kelurahan,
          kecamatan: resolved.kecamatan,
          kota: resolved.kota,
          suggestedTemplateReply: TEMPLATES.confirmFuzzyLocation({
            kelurahan: resolved.kelurahan,
            kecamatan: resolved.kecamatan,
          }),
          message: `Lokasi "${compositeQuery}" terdeteksi mengarah ke Kelurahan ${resolved.kelurahan}, Kec. ${resolved.kecamatan}, ${resolved.kota || ''}. Mohon KONFIRMASI ke customer apakah sudah benar (misal: "Apakah yang Bunda maksud kelurahan ${resolved.kelurahan}, Kec. ${resolved.kecamatan}? 😊"). DILARANG mengeluarkan nominal km atau tarif ongkir sebelum customer mengonfirmasi!`,
          __internalPendingLocation: {
            kelurahan: resolved.kelurahan,
            kecamatan: resolved.kecamatan,
            kota: resolved.kota,
            lat: resolved.lat,
            lng: resolved.lng,
            zipcode: resolved.zipcode || resolveZipcodeForLocation({
              kelurahan: resolved.kelurahan,
              kecamatan: resolved.kecamatan,
              kota: resolved.kota,
              text: compositeQuery,
            }),
          },
        } as any;
      }
    }

    // Centroid fallback (kasus #26 Jambangan — anti infinite-loop tanya kelurahan):
    // kecamatan terdeteksi + detail alamat spesifik → kunci ke sentroid kecamatan
    // gazetteer (success:true, isEstimatedCentroid) agar tersimpan ke sesi.
    // Tanpa detail spesifik → perilaku lama (minta kelurahan).
    let centroidActive = false;
    if (!resolved.isPrecise && !resolved.kelurahan && !(resolved.lat != null && resolved.lng != null)) {
      const kecName = findKecamatanInQuery(compositeQuery);
      if (kecName && hasSpecificAddressDetail(compositeQuery, streetDetail)) {
        const centro = getGazetteerCoordinates(compositeQuery) || getGazetteerCoordinates(kecName);
        // Homonym Safety Gate: kecamatan yang sekadar homonim nama kota (mis.
        // "Sidoarjo" ⊂ "Kabupaten Sidoarjo") DILARANG jadi sentroid (desa-pertama
        // = Suko). Kecamatan asli ("Jambangan") tetap sah.
        if (centro && Number.isFinite(centro.lat) && Number.isFinite(centro.lng) && !isCityHomonymKecamatan(centro)) {
          resolved = {
            isPrecise: false,
            kecamatan: centro.kecamatan,
            kota: centro.kota,
            lat: centro.lat,
            lng: centro.lng,
            formattedAddress: `${centro.kecamatan} (estimasi wilayah)`,
          };
          centroidActive = true;
        }
      }
    }

    const ambiguityList = (resolved as any).ambiguityResults;
    if (!centroidActive && ambiguityList && ambiguityList.length > 1 && !streetDetail) {
      const kecName = ambiguityList[0]?.Kecamatan || locationText;
      const kotaName = ambiguityList[0]?.Kabupaten_Kota || resolved.kota || 'Surabaya/Sidoarjo';
      return {
        success: false,
        isPrecise: false,
        kecamatan: kecName,
        kota: kotaName,
        isOutOfCoverage: false,
        suggestedTemplateReply: TEMPLATES.askKelurahanAmbiguous({ kecamatanName: kecName }),
        message: `Area "${compositeQuery}" adalah nama kecamatan (${kecName}) yang masih luas dan membawahi ${ambiguityList.length} kelurahan/desa. Karena beda kelurahan bisa berbeda jarak dan tarif ongkir, mohon sampaikan dengan ramah bahwa area kecamatan tersebut masih luas, lalu tanyakan nama kelurahan, desa, perumahan, atau patokan terdekatnya secara ramah Bunda (tanpa menanyakan nomor jalan atau share location). DILARANG mengeluarkan nominal jarak km atau tarif ongkir!`
      };
    }

    if (!resolved.lat || !resolved.lng) {
      if (isExplicitOutsideCity) {
        return {
          success: true,
          isPrecise: false,
          isOutOfCoverage: true,
          distanceKm: 99,
          message: `Lokasi "${compositeQuery}" berada di luar jangkauan area layanan klinik Kala Spa (maksimal 30 km dari Surabaya & Sidoarjo).`
        };
      }

      // Query tanpa koordinat tapi memuat nama kecamatan (termasuk typo ringan) —
      // tetap intersepsi sebagai kecamatan luas, bukan generic "tidak ditemukan".
      const kecNoCoords = findKecamatanInQuery(compositeQuery);
      if (kecNoCoords) {
        return {
          success: false,
          isPrecise: false,
          kecamatan: kecNoCoords,
          kota: resolved.kota,
          isOutOfCoverage: false,
          suggestedTemplateReply: TEMPLATES.askKelurahanAmbiguous({ kecamatanName: kecNoCoords }),
          message: `Area "${kecNoCoords}" adalah nama kecamatan yang masih cukup luas dan membawahi banyak kelurahan/desa. Mohon sampaikan dengan ramah bahwa area kecamatan tersebut masih luas, lalu tanyakan nama kelurahan, desa, perumahan, atau patokan terdekatnya secara ramah Bunda. DILARANG mengeluarkan nominal jarak km atau tarif ongkir!`
        };
      }

      return {
        success: false,
        isPrecise: false,
        isOutOfCoverage: false,
        suggestedTemplateReply: TEMPLATES.askKelurahanRetry({ textLocation: compositeQuery, currentAttempts: 1 }),
        message: `Lokasi "${compositeQuery}" belum dapat ditemukan secara presisi. Mohon sampaikan dengan ramah dan tanyakan nama kelurahan, perumahan, atau patokan terdekatnya secara ramah. DILARANG mengeluarkan nominal km atau tarif ongkir!`
      };
    }

    // Intersepsi KECAMATAN LUAS: hasil hanya setingkat kecamatan (tanpa kelurahan/desa),
    // baik via ambiguity gazetteer maupun komponen Google administrative_area_level_3 —
    // WAJIB minta kelurahan/desa, DILARANG mengeluarkan nominal jarak/ongkir.
    const kecAmbiguity = (resolved as any).ambiguityResults;
    const kecLevelName = (!resolved.kelurahan && resolved.kecamatan)
      ? resolved.kecamatan
      : (Array.isArray(kecAmbiguity) && kecAmbiguity.length > 0
        ? (kecAmbiguity[0]?.Kecamatan || (resolved as any).matchedSpan || null)
        : findKecamatanInQuery(compositeQuery));
    if (!centroidActive && !resolved.isPrecise && !resolved.kelurahan && !streetDetail && kecLevelName) {
      return {
        success: false,
        isPrecise: false,
        kecamatan: typeof kecLevelName === 'string' ? kecLevelName : undefined,
        kota: resolved.kota,
        isOutOfCoverage: false,
        suggestedTemplateReply: TEMPLATES.askKelurahanAmbiguous({
          kecamatanName: typeof kecLevelName === 'string' ? kecLevelName : compositeQuery,
        }),
        message: `Area "${kecLevelName}" adalah nama kecamatan yang masih cukup luas dan membawahi banyak kelurahan/desa. Mohon sampaikan dengan ramah bahwa area kecamatan tersebut masih luas, lalu tanyakan nama kelurahan, desa, perumahan, atau patokan terdekatnya secara ramah Bunda. DILARANG mengeluarkan nominal jarak km atau tarif ongkir!`
      };
    }

    if (!centroidActive && !resolved.isPrecise && !resolved.kelurahan && !streetDetail) {
      return {
        success: false,
        isPrecise: false,
        isOutOfCoverage: false,
        suggestedTemplateReply: TEMPLATES.askKelurahanRetry({ textLocation: compositeQuery, currentAttempts: 1 }),
        message: `Lokasi "${compositeQuery}" masih terlalu umum (belum ada nama kelurahan/perumahan spesifik). Mohon tanyakan nama kelurahan atau perumahan terdekatnya secara ramah. DILARANG mengeluarkan nominal km atau tarif ongkir!`
      };
    }

    const deliveryResult = await deliveryService.calculateDelivery(
      { lat: resolved.lat, lng: resolved.lng },
      { lat: clinicConfig.lat, lng: clinicConfig.lng },
      tenantId
    );

    const distanceKm = deliveryResult.distanceKm;
    const ongkirNormal = deliveryResult.normalPrice;
    const ongkirPromo = deliveryResult.ongkir;
    // Batas jangkauan & gratis-ongkir WAJIB dari tier DB (SaaS-ready), bukan
    // literal 30/5. Lihat delivery.service.ts (freeTierKm & maxCoverageKm).
    const maxCoverageKm = deliveryResult.maxCoverageKm ?? clinicConfig.maxDeliveryDistanceKm;
    // Hierarki batas jangkauan: jarak riil > maxCoverageKm (dari tier tenant) ATAU
    // kota administratif hasil geocoding di luar Surabaya/Sidoarjo/Gresik. Sinyal
    // mention kota luar hanya dipakai bila geocoding tidak mengembalikan kota pembanding.
    const kotaOutside = isOutsideCoverageKota(resolved.kota);
    const isOutOfCoverage = deliveryResult.isOutOfCoverage || distanceKm > maxCoverageKm || kotaOutside
      || (isExplicitOutsideCity && !resolved.kota);

    const hasCartItemsText = (cartSnapshot || []).length > 0;
    // Kontrak 779408: nominal ongkir dibuka bila customer menanya biaya ATAU
    // lokasi terverifikasi PRESISI (bukan centroid estimasi) & dalam jangkauan.
    const resolvedIsPrecise = resolved.isPrecise || Boolean(resolved.kelurahan);
    const hasSpecificAddress = hasSpecificAddressDetail(compositeQuery, streetDetail);
    // Buka nominal ongkir bila: customer bertanya biaya, ATAU lokasi presisi kelurahan,
    // ATAU field streetDetail TERSTRUKTUR terisi (sinyal kuat alamat spesifik, cc56c1fd).
    // Centroid + detail area DALAM query ('Jambangan Persada', kasus #26) TETAP sembunyi:
    // jarak centroid kasar DILARANG bocor ke LLM (kontrak 779408 "bukan centroid estimasi").
    // hasSpecificAddress (termasuk detail query) tetap dipakai aktivasi centroid di atas — bukan di sini.
    const hasStructuredStreetDetail = Boolean(streetDetail && streetDetail.trim().length > 0);
    const showFeeNominal = askedFee
      || (resolvedIsPrecise && !centroidActive && !isOutOfCoverage)
      || (hasStructuredStreetDetail && !isOutOfCoverage);
    const baseTemplateReply = isOutOfCoverage
      ? TEMPLATES.outOfCoverage({ distanceKm, maxCoverageKm })
      : showFeeNominal
        ? TEMPLATES.ongkirInfo({
            distanceKm,
            normalPrice: ongkirNormal,
            promoPrice: ongkirPromo,
            freeTierKm: deliveryResult.freeTierKm,
            candidateTreatmentName,
            // Audit 337101: override CTA di DALAM template (bukan append)
            // agar pertanyaan "hari apa" bawaan template ikut terganti.
            ...(preferredDate
              ? { scheduleCta: buildScheduleCta({ preferredDate, candidateTreatmentName, hasCartItems: hasCartItemsText }) }
              : {}),
          })
        : TEMPLATES.inCoverageNoFee({
            kelurahan: locationText,
            scheduleCta: buildScheduleCta({ preferredDate, candidateTreatmentName, hasCartItems: hasCartItemsText }),
          });

    // Phase 2 (audit 315036) diharmonisasikan audit 694493:
    // Rekap keranjang + grand total HANYA bila priceDiscussed (transaksional).
    // Rekap nota (memuat harga treatment) TIDAK BOLEH muncul bila customer belum
    // eksplisit menanyakan biaya — bahkan saat ongkir dibuka karena lokasi presisi.
    const cartRecap = isOutOfCoverage || !shouldShowCartRecap || !showFeeNominal ? null : buildCartTotalRecap(cartSnapshot, ongkirPromo);
    const suggestedTemplateReply = cartRecap
      ? `Jika dilihat dari jaraknya kurang lebih ${distanceKm} km. Dari pricelist kami di jarak ini ada tambahan ongkir Rp ${ongkirNormal.toLocaleString('id-ID')}, tetapi karena promo menjadi Rp ${ongkirPromo.toLocaleString('id-ID')} saja ya Bunda ☺️\n\n${cartRecap.block}${preferredDate ? '' : `\n\n${buildScheduleCta({ candidateTreatmentName, hasCartItems: true })}`}`
      : baseTemplateReply;

    // RC-2 (sesi 535222): JANGAN suntikkan nama kecamatan dalam tanda kurung.
    // Nama kecamatan bisa memuat basecamp klinik (mis. "Waru") yang DILARANG
    // disebut kecuali customer menyebutkannya (Rule 11). Cukup label kelurahan/
    // lokasi terbaik; kecamatan tetap tersedia sebagai field terstruktur.
    const targetAreaLabel = resolved.kelurahan || resolved.kecamatan || locationText;
    // Informasi Hiding Rule 2: `message` dibaca LLM Call 2 dan TIDAK disanitasi
    // oleh applyFeeInformationHiding (yang hanya meng-omit field numerik). Maka
    // nominal ongkir & jarak km HANYA boleh masuk `message` bila showFeeNominal
    // membuka fee. Mode konsultasi tersembunyi = kalimat jangkauan murni tanpa
    // angka (cegah kebocoran lewat string).
    const feeText = showFeeNominal
      ? (ongkirPromo === 0
          ? `Layanan GRATIS ongkir (masih dalam jangkauan hingga ${deliveryResult.freeTierKm ?? 5} km).`
          : `Ongkir normal Rp ${ongkirNormal.toLocaleString('id-ID')}, promo menjadi Rp ${ongkirPromo.toLocaleString('id-ID')}.`)
      : '';
    // Mandat total otomatis (audit 315036): recap grand total ikut di `message`
    // (payload LLM) pada mode transaksional, selaras dengan cabang URL-Maps.
    const textMessageBase = isOutOfCoverage
      ? `Area ${targetAreaLabel} di luar batas jangkauan layanan homecare klinik (${distanceKm} km, maks ${maxCoverageKm} km).`
      : showFeeNominal
        ? `Area ${targetAreaLabel} masuk dalam area jangkauan layanan homecare Bidan kami (${distanceKm} km). ${feeText}`
        : `Area ${targetAreaLabel} masuk dalam area jangkauan layanan homecare Bidan kami.`;
    const mainOutput: CalculateDeliveryOutput = {
      success: true,
      isPrecise: resolvedIsPrecise,
      isEstimatedCentroid: centroidActive ? true : undefined,
      kelurahan: resolved.kelurahan,
      kecamatan: resolved.kecamatan,
      kota: resolved.kota,
      formattedAddress: resolved.formattedAddress,
      distanceKm,
      ongkirNormal,
      ongkirPromo,
      isOutOfCoverage,
      suggestedTemplateReply,
      message: cartRecap ? `${textMessageBase}\n\n${cartRecap.block}` : textMessageBase,
      __internalZipcode: resolved.zipcode || resolveZipcodeForLocation({
        kelurahan: resolved.kelurahan,
        kecamatan: resolved.kecamatan,
        kota: resolved.kota,
        text: compositeQuery,
      }),
    };
    return applyFeeInformationHiding(mainOutput, showFeeNominal);
  } catch (error: any) {
    console.error(JSON.stringify({ event: 'V3_TOOL_DELIVERY_ERROR', tenantId, error: error.message, timestamp: new Date().toISOString() }));
    return {
      success: false,
      isPrecise: false,
      isOutOfCoverage: false,
      suggestedTemplateReply: TEMPLATES.askKelurahanRetry({
        textLocation: String(locationText || 'area tersebut'),
        currentAttempts: 1,
      }),
      message: `Perhitungan jarak otomatis terkendala teknis (${error.message}). Sampaikan bahwa area tersebut masuk jangkauan layanan homecare kami, lalu tanyakan nama kelurahan atau perumahan spesifik agar Bidan kami dapat memastikan jarak dan rutenya. DILARANG menyebut nominal jarak maupun ongkir.`,
    };
  }
}
