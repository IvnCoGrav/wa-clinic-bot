/**
 * tool-masker.ts — Dynamic Tool Masking Engine (FASE 2, SHADOW MODE).
 *
 * Menerapkan prinsip Information Hiding & Least Privilege pada skema tool Call 1.
 * Alih-alih membiarkan seluruh 6 tool selalu terbuka dan bergantung pada 63 instruksi
 * "DILARANG KERAS" di prompt teks, modul ini secara deterministik menyaring ketersediaan
 * tool berdasarkan state percakapan dan bukti persetujuan customer.
 *
 * Menggunakan SATU SUMBER KEBENARAN `isDateConfirmed` dari `src/utils/date-confirmation.ts`.
 * Modul ini murni tanpa I/O, deterministik, dan dapat diuji sepenuhnya secara offline.
 */

import { ALL_V3_TOOLS } from './tool-registry';
import { CustomerGoalSession } from '../domain/types';
import {
  isDateConfirmed,
  DAY_EVIDENCE_WORDS,
  SAME_DAY_EVIDENCE_ALIASES,
  isSameDayRequestText,
  hasBookingCommitSignal,
  isConsultativeUserText,
  isAvailabilityInquiryText,
} from '../../utils/date-confirmation';
import { getGazetteerAreas, getGazetteerKecamatanNames } from '../../utils/gazetteer';
import { findPopularLandmark, resolveArteryCorridor } from '../../config/landmarks';
import { getOutsideCities, getCoverageCities } from '../../config/coverage';
import { isTypoAtMostOne } from '../../utils/typo-match';
import { isPureLeadGreeting } from '../../utils/lead-greeting-detector';
import { extractPinCoordinates } from '../../utils/pin-coordinates';
import { treatmentCatalogService } from '../../services/treatment-catalog.service';
import { DEFAULT_TENANT_ID } from '../../config/tenant';

/**
 * Detektor entitas lokasi baru (sesi 337880, Issue 2): true bila pesan
 * customer SAAT INI menyebut nama daerah/kelurahan/kecamatan, landmark
 * perumahan Tier-0, koridor arteri, penanda jalan (jl/gang/perum/komplek/
 * blok/patokan), kota luar cakupan (Tuban/Lamongan — butuh verdict tool!),
 * atau link Google Maps. Murni, data-driven (gazetteer/landmark/koridor/
 * coverage runtime + token kata utuh ala extractFastIntents — tanpa regex
 * semantik). Tanpa entitas → calculate_delivery di-mask fisik.
 */
// Resolved = ada bukti lokasi presisi di sesi (kelurahan/kecamatan/kota/jarak/ongkir atau verdict luar-jangkauan).
// Predikat field-riil LocationState (domain/types.ts:18-27) — tanpa field fiktif.
export function isLocationFullyResolved(session: { location?: { kelurahan?: string; kecamatan?: string; kota?: string; distanceKm?: number; ongkirNormal?: number; ongkirPromo?: number; isOutOfCoverage?: boolean; rawText?: string } } | null | undefined): boolean {
  const loc = session?.location as any;
  if (!loc) return false;
  if (loc.isOutOfCoverage === true) return true;
  if (loc.kelurahan || loc.kecamatan || loc.kota) return true;
  if (typeof loc.distanceKm === 'number' || typeof loc.ongkirPromo === 'number' || typeof loc.ongkirNormal === 'number') return true;
  return false;
}

/** Cache token inti kecamatan (lazy, data-driven dari gazetteer runtime). */
let kecamatanCoreTokensCache: Set<string> | null = null;
function getKecamatanCoreTokens(): Set<string> {
  if (kecamatanCoreTokensCache) return kecamatanCoreTokensCache;
  const set = new Set<string>();
  try {
    for (const n of getGazetteerKecamatanNames() || []) {
      for (const tok of String(n || '').toLowerCase().split(/[^a-z0-9]+/)) {
        if (tok.length >= 6) set.add(tok);
      }
    }
  } catch { /* safe-catch-ok: pure input parse/token/gazetteer fallback without external I/O */ }
  kecamatanCoreTokensCache = set;
  return set;
}

/** C.1: true bila teks hanyalah nama kota/kabupaten general (bukan alamat presisi). */
function isBroadRegionText(text: string): boolean {
  let s = (text || '').toLowerCase().trim();
  if (!s) return false;
  const prefixes = ['rumah d ', 'rumah di ', 'daerah ', 'wilayah ', 'di ', 'ke ', 'kecamatan ', 'kec ', 'kota ', 'kabupaten '];
  let stripped = true;
  while (stripped) {
    stripped = false;
    for (const p of prefixes) {
      if (s.startsWith(p)) { s = s.slice(p.length).trim(); stripped = true; break; }
    }
  }
  const cities = getCoverageCities() || [];
  if (cities.includes(s)) return true;
  const parts = s.split(/\s+/).filter(Boolean);
  const directions = ['barat', 'timur', 'selatan', 'utara', 'pusat'];
  if (parts.length === 2 && cities.includes(parts[0]) && directions.includes(parts[1])) return true;
  return false;
}

/**
 * Ekstraksi entitas wilayah kanonis (data-driven, word-boundary) dari data
 * gazetteer + coverage/outside cities. Sumber tunggal dipakai `hasNewLocationEntity`
 * (boolean) dan guard anti-redundansi ongkir. Mengembalikan nama kanonis (casing
 * asli dataset) tanpa duplikat — BUKAN hafalan kalimat, murni pencarian dataset.
 */
export function getDetectedLocationEntities(text: string | undefined): string[] {
  const input = text || '';
  const lower = input.toLowerCase();
  const found = new Set<string>();
  if (!lower.trim()) return [];
  const textNormalized = ' ' + lower.replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  const textWords = new Set(lower.split(/[^a-z0-9]+/).filter(Boolean));

  // 1. Gazetteer kelurahan/desa: kata utuh (single) / frasa berbatas (multi).
  try {
    for (const [areaLower, orig] of getGazetteerAreas().entries()) {
      if (areaLower.length >= 4) {
        if (areaLower.includes(' ')) {
          if (textNormalized.includes(' ' + areaLower + ' ')) found.add(orig);
        } else if (textWords.has(areaLower)) {
          found.add(orig);
        }
      }
    }
  } catch { /* safe-catch-ok: pure input parse/token/gazetteer fallback without external I/O */ }
  // 2. Gazetteer kecamatan: kata utuh / frasa berbatas.
  try {
    for (const n of getGazetteerKecamatanNames() || []) {
      if (n && n.length >= 4) {
        const nl = n.toLowerCase();
        if (nl.includes(' ')) {
          if (textNormalized.includes(' ' + nl + ' ')) found.add(n);
        } else if (textWords.has(nl)) {
          found.add(n);
        }
      }
    }
  } catch { /* safe-catch-ok: pure input parse/token/gazetteer fallback without external I/O */ }
  // 3. Typo-tolerant 1-huruf terpusat (shared utils/typo-match) — HANYA token
  // kata utuh mandiri, panjang selisih ≤1, agar "sedti"→"sedati" tertangani
  // tanpa membocorkan kata berimbuhan panjang (tertarik vs tarik).
  try {
    const toks = Array.from(textWords).filter((t) => t.length >= 5);
    if (toks.length > 0) {
      for (const [areaLower, orig] of getGazetteerAreas().entries()) {
        if (areaLower.length >= 5 && !areaLower.includes(' ')) {
          if (toks.some((t) => Math.abs(t.length - areaLower.length) <= 1 && isTypoAtMostOne(t, areaLower))) found.add(orig);
        }
      }
      for (const n of getGazetteerKecamatanNames() || []) {
        const nl = String(n || '').toLowerCase();
        if (nl.length >= 5 && !nl.includes(' ')) {
          if (toks.some((t) => Math.abs(t.length - nl.length) <= 1 && isTypoAtMostOne(t, nl))) found.add(n);
        }
      }
    }
  } catch { /* safe-catch-ok: pure input parse/token/gazetteer fallback without external I/O */ }
  // 4. Kota luar cakupan (kata utuh: "bali" tidak cocok dengan "kembali").
  try {
    for (const c of getOutsideCities() || []) {
      const name = String(c || '').toLowerCase();
      if (name.length >= 3) {
        if (name.includes(' ')) {
          if (textNormalized.includes(' ' + name + ' ')) found.add(String(c));
        } else if (textWords.has(name)) {
          found.add(String(c));
        }
      }
    }
  } catch { /* safe-catch-ok: pure input parse/token/gazetteer fallback without external I/O */ }
  // 5. Kota cakupan utama (kata utuh).
  try {
    for (const c of getCoverageCities() || []) {
      const name = String(c || '').toLowerCase();
      if (name.length >= 3) {
        if (name.includes(' ')) {
          if (textNormalized.includes(' ' + name + ' ')) found.add(String(c));
        } else if (textWords.has(name)) {
          found.add(String(c));
        }
      }
    }
  } catch { /* safe-catch-ok: pure input parse/token/gazetteer fallback without external I/O */ }
  return Array.from(found);
}

export function hasNewLocationEntity(text: string | undefined): boolean {
  const input = text || '';
  const lower = input.toLowerCase();
  if (!lower.trim()) return false;
  const textWords = new Set(lower.split(/[^a-z0-9]+/).filter(Boolean));
  // 0. Pin/koordinat GPS presisi (format kanonis WhatsApp "[LOCATION: Lat ...]",
  //    "[LIVE_LOCATION: Lat ...]", atau koordinat berdesimal). Membuka
  //    calculate_delivery — sebelumnya lolos celah (insiden Rizky 6285236...).
  if (isPreciseNewPinpoint(input)) return true;
  // 0b. Landmark populer / koridor arteri (sumber terpisah dari gazetteer).
  try {
    if (findPopularLandmark(input) || resolveArteryCorridor(input)) return true;
  } catch { /* safe-catch-ok: pure input parse/token/gazetteer fallback without external I/O */ }
  // 1. Entitas wilayah kanonis (gazetteer + coverage/outside) — word-boundary.
  if (getDetectedLocationEntities(input).length > 0) return true;
  // 2. Token inti kecamatan (kata utuh saja) — anti-amnesia domisili parsial.
  try {
    for (const tok of getKecamatanCoreTokens()) {
      if (textWords.has(tok)) return true;
    }
  } catch { /* safe-catch-ok: pure input parse/token/gazetteer fallback without external I/O */ }
  // 3. Link Google Maps.
  if (lower.includes('google.com/maps') || lower.includes('goo.gl') || lower.includes('share.google') || lower.includes('maps.app')) {
    return true;
  }
  // 4. Penanda jalan/perumahan (kata utuh).
  const STREET_MARKERS = new Set([
    'jl', 'jln', 'jalan', 'gang', 'gg', 'perum', 'perumahan',
    'komplek', 'kompleks', 'blok', 'cluster', 'ruko', 'patokan',
  ]);
  return Array.from(textWords).some((w) => STREET_MARKERS.has(w));
}

/**
 * Deteksi pinpoint presisi BARU (link Google Maps / koordinat GPS). Menggunakan
 * API standar `URL` (bukan regex hafalan URL) + validasi pasangan angka
 * lat/lng (format teknis mesin, non-semantik).
 */
function isPreciseNewPinpoint(text: string): boolean {
  const t = text || '';
  if (extractPinCoordinates(t)) return true;
  for (const token of t.split(/\s+/)) {
    if (!/^https?:\/\//i.test(token)) continue;
    try {
      const url = new URL(token);
      const host = url.hostname.toLowerCase();
      const path = url.pathname.toLowerCase();
      if (
        host.includes('maps.google') ||
        host.includes('maps.app.goo.gl') ||
        host.includes('goo.gl') ||
        host.includes('share.google') ||
        (host.includes('google') && path.includes('/maps'))
      ) {
        return true;
      }
    } catch { /* safe-catch-ok: pure input parse/token/gazetteer fallback without external I/O */ }
  }
  return false;
}

/**
 * Anti-Redundant Location Guard (insiden double-ongkir Velicia lovitasari):
 * true bila pesan customer HANYA mengulang entitas wilayah yang SUDAH tercatat
 * di session.location yang sudah ter-resolve, dan ongkir sudah QUOTED/CONFIRMED.
 *
 * Deterministik & berbasis STATE (bukan hafalan frasa "pindah ke"/"ganti ke"):
 * - Pesan dengan entitas wilayah yang SEMUANYA sudah dikenal → redundant.
 * - Pesan tanpa entitas baru namun seluruh katanya tercakup rawText lama → redundant.
 * - Entitas wilayah BARU / link Maps / koordinat GPS → false (tool tetap tersedia).
 * Selama false → calculate_delivery di-mask fisik (cegah hitung ulang ongkir).
 */
export function isRedundantLocationRepeat(
  text: string | undefined,
  session: CustomerGoalSession | null | undefined
): boolean {
  const input = (text || '').trim();
  if (!input || !session?.location) return false;
  // Hanya saat lokasi sudah ter-resolve (presisi/out-of-coverage) & ongkir terlapor.
  if (!isLocationFullyResolved(session)) return false;
  const isQuoted =
    session.ongkirStatus === 'QUOTED' ||
    session.ongkirStatus === 'CONFIRMED' ||
    typeof session.location.distanceKm === 'number';
  if (!isQuoted) return false;
  // Pinpoint presisi baru selalu lolos.
  if (isPreciseNewPinpoint(input)) return false;

  const knownTokens = new Set<string>();
  const addTokens = (val?: string) => {
    if (!val) return;
    val.toLowerCase().split(/[^a-z0-9]+/).forEach((t) => {
      if (t.length >= 3) knownTokens.add(t);
    });
  };
  addTokens(session.location.kelurahan);
  addTokens(session.location.kecamatan);
  addTokens(session.location.kota);
  addTokens(session.location.rawText);
  if (knownTokens.size === 0) return false;

  // Prioritaskan perbandingan ENTITAS WILAYAH: bila ada entitas baru → BUKAN redundant.
  // Token dianggap "sudah dikenal" bila persis ada di sesi ATAU typo-1-huruf dari
  // token sesi (mencegah tetangga fuzzy gazetteer — mis. "gading"≈"gadung" —
  // dianggap alamat baru).
  const isTokenKnown = (tok: string): boolean => {
    if (knownTokens.has(tok)) return true;
    for (const k of knownTokens) {
      if (k.length >= 5 && Math.abs(k.length - tok.length) <= 1 && isTypoAtMostOne(tok, k)) return true;
    }
    return false;
  };
  const detected = getDetectedLocationEntities(input);
  if (detected.length > 0) {
    return detected.every((entity) => {
      const entityTokens = entity.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
      return entityTokens.length > 0 && entityTokens.every(isTokenKnown);
    });
  }

  // Tanpa entitas gazetteer: redundant HANYA bila seluruh kata pesan
  // seluruhnya tercakup rawText lokasi lama (mis. fragmen "regency").
  const inputWords = input.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
  if (inputWords.length === 0) return false;
  return inputWords.every(isTokenKnown);
}

export interface ToolMaskingEvaluation {
  /** Daftar tool yang diizinkan untuk dikirim ke LLM jika dalam enforce mode */
  availableTools: any[];
  /** Nama-nama tool yang disembunyikan (di-mask) */
  maskedToolNames: string[];
  /** Status apakah save_reservation diizinkan */
  isSaveReservationAllowed: boolean;
  /** Alasan penolakan / pembukaan masking */
  reason: string;
  /**
   * Indikasi kecurigaan 'over-restrictive' (kebablasan menutup):
   * True bila ada indikasi kata waktu/jadwal dari customer tetapi belum
   * lolos date confirmation (misal bertanda tanya atau format belum pas).
   * Digunakan untuk audit trail manual review sebelum enforce mode.
   */
  suspectOverRestrictive: boolean;
}

/**
 * Merakit bukti teks (evidenceTexts) dari riwayat percakapan dan pesan masuk saat ini.
 * Mempertahankan urutan kronologis pesan user.
 */
export function buildEvidenceTexts(
  cleanIncomingText: string,
  session: CustomerGoalSession,
  conversationHistory?: Array<{ role: string; content: string }>
): string[] {
  const texts: string[] = [];
  if (conversationHistory && conversationHistory.length > 0) {
    for (const h of conversationHistory) {
      if (h.role === 'user' && typeof h.content === 'string' && h.content.trim()) {
        texts.push(h.content.trim());
      }
    }
  }
  if (cleanIncomingText && cleanIncomingText.trim()) {
    // Hindari duplikasi jika pesan terakhir di history identik dengan cleanIncomingText
    const last = texts[texts.length - 1];
    if (last !== cleanIncomingText.trim()) {
      texts.push(cleanIncomingText.trim());
    }
  }
  return texts;
}

/**
 * Mendeteksi target booking date kandidat dari session atau teks customer.
 */
export function resolveCandidateBookingDate(
  session: CustomerGoalSession,
  cleanIncomingText: string,
  evidenceTexts: string[]
): string | undefined {
  if (session.booking?.preferredDate?.trim()) {
    return session.booking.preferredDate.trim();
  }
  if (session.booking?.requestedTimeHint?.trim()) {
    return session.booking.requestedTimeHint.trim();
  }

  // Cari kemunculan kata waktu pertama dari pesan masuk terkini
  const incomingLower = (cleanIncomingText || '').toLowerCase();
  for (const word of DAY_EVIDENCE_WORDS) {
    if (incomingLower.includes(word)) {
      return word;
    }
  }

  // Jika tidak ada di pesan masuk, cari dari riwayat pesan user terbaru (mundur)
  for (let i = evidenceTexts.length - 1; i >= 0; i--) {
    const textLower = (evidenceTexts[i] || '').toLowerCase();
    for (const word of DAY_EVIDENCE_WORDS) {
      if (textLower.includes(word)) {
        return word;
      }
    }
  }

  return undefined;
}

/**
 * Resolusi kandidat treatment anaphoric (Fase 1 enforce-gap): customer
 * menyetujui paket TANPA mengulang nama lengkap ("Oke jadwalkan besok lusa
 * ya mbak") setelah asisten merekomendasikan/memberi harga suatu layanan.
 *
 * Rekonsiliasi dengan audit 973126 (hanya USER yang boleh menyetujui):
 * persetujuan TETAP harus datang dari sinyal komitmen di pesan user saat ini;
 * riwayat asisten HANYA mengidentifikasi paket mana yang dimaksud (bukan
 * dianggap persetujuan). Tanpa sinyal komitmen → undefined (tetap diblokir).
 *
 * Murni, deterministik; pola `*Nama*` adalah penanda format markdown teknis
 * (bukan hafalan semantik) — nama valid apa pun yang tertulis di-bold lolos.
 */
export function resolveCandidateTreatment(
  session: CustomerGoalSession,
  cleanIncomingText: string,
  conversationHistory?: Array<{ role: string; content: string }>
): string | undefined {
  if (session.selectedTreatment?.trim()) return session.selectedTreatment.trim();
  if (session.cartItems && session.cartItems.length > 0) return session.cartItems[0].name;
  const lower = (cleanIncomingText || '').toLowerCase();
  // Fondasional: pertanyaan konsultatif murni (nama + ?) bukan komitmen — DILARANG seed treatment
  if (isConsultativeUserText(cleanIncomingText, session as any)) return undefined;
  const hasCommitSignal = hasBookingCommitSignal(lower);
  if (!hasCommitSignal || !conversationHistory) return undefined;

  const tenantId = (session as any).tenantId || (session as any).tenant_id || DEFAULT_TENANT_ID;
  const allServices = treatmentCatalogService.getAllServices(true, tenantId) || [];
  if (allServices.length === 0) return undefined;

  // D4: Treatment anaphora HANYA dari pesan asisten terakhir dan harus tepat satu layanan
  const lastAssistantIdx = (() => {
    for (let i = conversationHistory.length - 1; i >= 0; i--) {
      if (conversationHistory[i].role === 'assistant') return i;
    }
    return -1;
  })();
  if (lastAssistantIdx === -1) return undefined;

  const content = conversationHistory[lastAssistantIdx].content || '';
  const matches = new Set<string>();

  // 1. Bold *Nama Layanan* — exact + normalized
  const boldMatches = content.matchAll(/\*([^*]+)\*/g);
  for (const m of boldMatches) {
    const candidate = m[1].trim();
    if (!candidate) continue;
    const matched = allServices.find((s) => s.name.toLowerCase() === candidate.toLowerCase());
    if (matched) {
      matches.add(matched.name);
      continue;
    }
    const normCand = candidate.replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
    const normMatched = allServices.find((s) => {
      const norm = s.name.replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
      return norm && norm === normCand;
    });
    if (normMatched) {
      matches.add(normMatched.name);
    }
  }

  // 2. Fallback substring tanpa bold hanya bila tidak ada bold
  if (matches.size === 0) {
    const contentLower = content.toLowerCase();
    const sorted = [...allServices].sort((a, b) => b.name.length - a.name.length);
    const matchedSpans: Array<{ start: number; end: number }> = [];

    for (const s of sorted) {
      const sLower = s.name.toLowerCase();
      if (s.name.length >= 5) {
        let idx = contentLower.indexOf(sLower);
        let found = false;
        while (idx !== -1) {
          const end = idx + sLower.length;
          const isSubspan = matchedSpans.some((span) => idx >= span.start && end <= span.end);
          if (!isSubspan) {
            matches.add(s.name);
            matchedSpans.push({ start: idx, end });
            found = true;
          }
          idx = contentLower.indexOf(sLower, idx + 1);
        }
        if (!found) {
          const norm = s.name.replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
          if (norm.length >= 5) {
            let nIdx = contentLower.indexOf(norm);
            while (nIdx !== -1) {
              const nEnd = nIdx + norm.length;
              const isSubspan = matchedSpans.some((span) => nIdx >= span.start && nEnd <= span.end);
              if (!isSubspan) {
                matches.add(s.name);
                matchedSpans.push({ start: nIdx, end: nEnd });
              }
              nIdx = contentLower.indexOf(norm, nIdx + 1);
            }
          }
        }
      }
    }
  }

  // D4: lebih dari satu layanan = ambigu → jangan menebak
  if (matches.size !== 1) return undefined;
  return [...matches][0];
}

/**
 * Evaluasi penyaringan tool (Tool Masking) secara deterministik.
 *
 * Aturan untuk save_reservation:
 * 1. Keranjang layanan tidak boleh kosong — session.cartItems/selectedTreatment
 *    ATAU kandidat anaphoric sah (komitmen user + paket terakhir asisten).
 * 2. Lokasi tidak boleh kosong (minimal salah satu kelurahan/kecamatan/kota/rawText).
 * 3. Tanggal/hari wajib terkonfirmasi via isDateConfirmed(candidateDate, evidenceTexts).
 *    Jika tanggal hanya berasal dari kalimat tanya ("Bisa hari Sabtu?"), fail-closed menolak booking.
 */
export function evaluateToolMasking(
  allTools: any[] = ALL_V3_TOOLS,
  session: CustomerGoalSession,
  cleanIncomingText: string,
  conversationHistory?: Array<{ role: string; content: string }>
): ToolMaskingEvaluation {
  const evidenceTexts = buildEvidenceTexts(cleanIncomingText, session, conversationHistory);
  const candidateDate = resolveCandidateBookingDate(session, cleanIncomingText, evidenceTexts);

  // 1. Cek prasyarat layanan/treatment (termasuk resolusi anaphoric sah).
  const candidateTreatment = resolveCandidateTreatment(session, cleanIncomingText, conversationHistory);
  const hasTreatment =
    (session.cartItems && session.cartItems.length > 0) ||
    Boolean(session.selectedTreatment) ||
    Boolean(candidateTreatment);

  // 2. Cek prasyarat lokasi
  const hasLocation = Boolean(
    session.location?.kelurahan ||
    session.location?.kecamatan ||
    session.location?.kota ||
    session.location?.rawText
  );

  // C.1 (audit #199) + A-007: lokasi PRESISI wajib kelurahan/kecamatan, ATAU
  // rawText yang BUKAN nama kota luas, ATAU jarak+ongkir yang bukan estimasi
  // centroid. Nama kota saja (atau centroid) TIDAK cukup untuk mengunci
  // reservasi — rute bidan belum terverifikasi.
  const hasPreciseLocation = Boolean(
    session.location?.kelurahan ||
    session.location?.kecamatan
  ) || (() => {
    if (session.location?.isEstimatedCentroid === true) return false;
    const raw = (session.location?.rawText || '').trim();
    if (raw) {
      try {
        if (!isBroadRegionText(raw)) return true;
      } catch {
        return true;
      }
    }
    return session.location?.distanceKm != null
      && session.location?.ongkirNormal != null;
  })();

  // 3. Panggil isDateConfirmed dengan signature ASLI: isDateConfirmed(bookingDate, evidence)
  const dateVerdict = isDateConfirmed(candidateDate, evidenceTexts);

  // Deteksi indikasi kata waktu dari customer untuk audit over-restrictive
  const allUserTextsCombined = evidenceTexts.join(' ').toLowerCase();
  const containsAnyTimeWord =
    DAY_EVIDENCE_WORDS.some((w) => allUserTextsCombined.includes(w)) ||
    SAME_DAY_EVIDENCE_ALIASES.some((a) => allUserTextsCombined.includes(a));

  let isSaveReservationAllowed = false;
  let reason = '';
  let suspectOverRestrictive = false;

  // Aturan 4 (Rule 5 — Active User Commitment Gate, sticky): hari/tanggal
  // terkonfirmasi saja TIDAK cukup. Customer yang baru menjawab preferensi
  // hari tentatif ("Besok, tpi bisanya siang diatas jam 1") atau menyebut
  // tanggal saat menjawab pertanyaan asisten BUKAN komitmen booking final.
  // Dua sumber komitmen (satu sumber kebenaran verba: hasBookingCommitSignal):
  // (a) flag lengket session.bookingCommitConfirmed (diset di lintas turn oleh
  //     ContextGrounder.applySessionLatches) — agar jawaban hari di turn
  //     terpisah TETAP membuka booking;
  // (b) verba komitmen pada pesan saat ini (komitmen + hari dalam satu turn).
  const hasCommitment = session.bookingCommitConfirmed === true
    || hasBookingCommitSignal(cleanIncomingText);

  // Fase 2.2/2.3: pertanyaan ketersediaan slot TANPA '?' bukan komitmen final.
  const availabilityInquiry = isAvailabilityInquiryText(cleanIncomingText);

  if (!hasTreatment) {
    isSaveReservationAllowed = false;
    reason = 'TREATMENT_EMPTY: Layanan/keranjang belum dipilih';
  } else if (!hasLocation) {
    isSaveReservationAllowed = false;
    reason = 'LOCATION_EMPTY: Lokasi/domisili customer belum diketahui';
  } else if (!hasPreciseLocation) {
    // C.1: rawText hanya nama kota luas ("Surabaya") tapi kelurahan/kecamatan
    // presisi belum ada → TAHAN reservasi, minta detail lokasi dulu.
    isSaveReservationAllowed = false;
    reason = 'LOCATION_IMPRECISE: Lokasi terlalu luas (butuh kelurahan/kecamatan presisi untuk kunci jadwal)';
  } else if (availabilityInquiry && !session.bookingCommitConfirmed) {
    // Customer menanyakan ketersediaan slot ("sabtu jam 10 kosong gak") tanpa
    // komitmen lengket lintas-turn → DILARANG buka save_reservation.
    isSaveReservationAllowed = false;
    reason = 'AVAILABILITY_INQUIRY: Customer menanyakan ketersediaan slot, belum menyetujui booking final';
    if (containsAnyTimeWord) suspectOverRestrictive = true;
  } else if (!dateVerdict.confirmed) {
    isSaveReservationAllowed = false;
    reason = `DATE_NOT_CONFIRMED: ${dateVerdict.rejectionReason || 'Hari/tanggal belum disepakati'}`;

    // Jika customer pernah menyebut kata waktu tetapi gate menolak (misal karena tanda tanya),
    // tandai sebagai suspectOverRestrictive untuk keperluan audit review.
    if (containsAnyTimeWord) {
      suspectOverRestrictive = true;
    }
  } else if (!hasCommitment) {
    // Hari/tanggal sudah disebut, tetapi customer belum memberi komitmen final
    // (baru memilih hari/jam tentatif sebagai respon pertanyaan asisten).
    isSaveReservationAllowed = false;
    reason = 'BOOKING_COMMIT_PENDING: Customer menyebut preferensi hari/jam tentatif, belum memberikan persetujuan final booking';
    if (containsAnyTimeWord) {
      suspectOverRestrictive = true;
    }
  } else {
    isSaveReservationAllowed = true;
    reason = 'ALL_PRECONDITIONS_MET: Layanan, lokasi, tanggal, dan komitmen booking terkonfirmasi';
  }

  const maskedToolNames: string[] = [];
  if (!isSaveReservationAllowed) {
    maskedToolNames.push('save_reservation');
  }
  // State-gate deterministik (anti-recycle 337880 "Waru Kepuh"):
  // - Bila ada entitas lokasi baru → BUKA (LLM/geocoding validasi)
  // - Bila respons pendek (≤4 kata) pasca-tanya-domisili walau typo → BUKA (Sesi 640820 "bngurasi berapa kak")
  // - Selain itu → TUTUP (jangan hitung ulang kota luas / jangan bocorkan calculate_delivery untuk pure "biayanya brp")
  const isAskedLocationRecentlyForMask = (() => {
    try {
      const recent = (conversationHistory || []).filter((h) => h.role === 'assistant').slice(-2);
      return recent.some((m) => {
        const c = (m.content || '').toLowerCase();
        return c.includes('daerah atau kelurahan') || c.includes('kelurahan mana') || c.includes('rumah bunda dimana') || c.includes('rumah bunda di mana') || c.includes('rumahnya dimana') || c.includes('rumahnya di mana') || c.includes('daerah mana') || c.includes('lokasi rumah') || c.includes('alamat rumah') || c.includes('tinggal dimana') || c.includes('tinggal di mana');
      });
    } catch { return false; }
  })();
  const customerWordsForMask = (cleanIncomingText || '').toLowerCase().trim().split(/\s+/).filter(Boolean);
  // Saringan murni-minat deterministik: jawaban pendek pasca-tanya-domisili yang
  // sejatinya sapaan/minat pembuka ("saya tertarik kak") DILARANG membuka
  // calculate_delivery — memakai detektor lead-greeting yang sudah ada (bukan
  // daftar hafalan baru). Jawaban lokasi/typo ("bngurasi berapa kak") tetap lolos.
  const isPureInterestOnly = (() => {
    try { return isPureLeadGreeting(cleanIncomingText).isLeadGreeting; } catch { return false; }
  })();
  const isShortCompositeResponse = isAskedLocationRecentlyForMask && !isLocationFullyResolved(session) && customerWordsForMask.length > 0 && customerWordsForMask.length <= 4 && !isPureInterestOnly;
  const rawHasLocation = hasNewLocationEntity(cleanIncomingText) || isShortCompositeResponse;
  // Hard Code-Level Guard (insiden double-ongkir Velicia): jika pesan HANYA
  // mengulang wilayah yang sudah tersimpan + ongkir sudah QUOTED, maka BUKAN
  // entitas lokasi baru → cabut calculate_delivery secara fisik.
  const isRedundant = isRedundantLocationRepeat(cleanIncomingText, session);
  const hasLocationEntity = rawHasLocation && !isRedundant;
  if (!hasLocationEntity) {
    maskedToolNames.push('calculate_delivery');
  }

  const availableTools = allTools.filter(
    (t: any) => !maskedToolNames.includes(t.function?.name || t.name)
  );

  return {
    availableTools,
    maskedToolNames,
    isSaveReservationAllowed,
    reason,
    suspectOverRestrictive,
  };
}
