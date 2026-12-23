import dotenv from 'dotenv';
import axios from 'axios';
import { getStringSimilarity } from '../../utils/similarity';
import { isTypoAtMostOne } from '../../utils/typo-match';
import { measure } from '../../utils/timer';
import { callChatCompletionsWithFallback, getFallbackModel } from '../llm/model-fallback';
import { findPopularLandmark } from '../../config/landmarks';
import { escapeRegex, getGazetteerData, resolvePrefixMatches, findNearestSubdistrict, getGazetteerCanonicalCities, NearestSubdistrictHint } from '../../utils/gazetteer';
import { normalizeToponymAbbreviations, extractCityScope } from '../../utils/toponym-normalizer';
import { integrationGuard, type IntegrationGuard } from '../../services/integration-guard.service';
import { DEFAULT_TENANT_ID } from '../../config/tenant';
import { logBestEffortError } from '../../utils/safe-catch';
dotenv.config();

interface AddressComponent {
  long_name: string;
  short_name: string;
  types: string[];
}

const INDONESIAN_STOP_WORDS = new Set([
  'saya', 'kamu', 'dia', 'mereka', 'kita', 'kami', 'anda', 'bunda', 'bund', 'kak', 'kakak', 'min', 'admin', 'sis', 'gan', 'mbak', 'mas', 'ya', 'ampun', 'elah', 'yaelah', 'yaampun', 'kok', 'gitu', 'sih', 'dong', 'saja', 'aja', 'mahal', 'murah', 'ongkir', 'ongkirnya', 'tarif', 'tarifnya', 'biaya', 'biayanya', 'ongkos', 'ongkosnya', 'harga', 'harganya', 'berapa', 'berapaan', 'kena', 'hitung', 'itung', 'cek', 'info', 'tanya', 'lokasi', 'alamat', 'rumah', 'jalan', 'gang', 'no', 'nomor', 'rt', 'rw', 'kelurahan', 'kecamatan', 'kabupaten', 'kota', 'desa', 'dusun', 'provinsi', 'homecare', 'spa', 'treatment', 'massage', 'pijat', 'booking', 'reservasi', 'jadwal', 'hari', 'tanggal', 'bulan', 'tahun', 'jam', 'waktu', 'bisa', 'mau', 'ingin', 'akan', 'sudah', 'belum', 'tidak', 'bukan', 'ada', 'tidakada', 'gratis', 'free', 'promo', 'diskon', 'banget', 'sangat', 'sekali', 'itu', 'ini', 'yang', 'dari', 'ke', 'di', 'pada', 'untuk', 'dengan', 'atau', 'dan', 'adalah', 'seperti', 'kalau', 'kalo', 'jika', 'bila', 'karena', 'sebab', 'tetapi', 'tapi', 'namun', 'melayani', 'panggil', 'datang', 'selamat', 'pagi', 'siang', 'sore', 'malam', 'halo', 'hola', 'hei', 'helo', 'assalamualaikum', 'salam', 'permisi', 'terima', 'kasih', 'terimakasih', 'thank', 'you'
]);

/**
 * Penanda alamat generik (jalan/gang/perumahan/blok/nomor — linguistik, bukan
 * data bisnis): dipakai geocoding + calculate-delivery tanpa duplikasi pola.
 */
const STREET_ADDRESS_MARKERS = /\b(jalan|jl|jln|gang|gg|perum|perumahan|komplek|kompleks|blok|no|nomor|residence|residences|regency|cluster|villa|apartemen|apartment|mansion|land|park|townhouse|village|garden|green|estate|kost|kos|graha|griya|wisma|dusun|rt|rw|pos|rumdis|tni|al|lanudal|asrama|kavling|kav)\b/i;

export function hasStreetAddressDetail(text: string | null | undefined): boolean {
  if (!text) return false;
  STREET_ADDRESS_MARKERS.lastIndex = 0;
  return STREET_ADDRESS_MARKERS.test(text);
}

/**
 * Spesifisitas resolvable 0ms (pure, sinkron, tanpa LLM): true bila teks memuat
 * (a) penanda alamat jalan/perumahan (STREET_ADDRESS_MARKERS), ATAU
 * (b) nama kelurahan gazetteer (eksak maupun fuzzy Dice ≥0,80, toleransi typo
 * seperti "brebek"≈"Berbek"), ATAU (c) landmark populer terdaftar.
 * Token sisa yang TIDAK cocok ketiganya ("dekat pintu masuk tol") membawa NOL
 * daya resolusi → bukan alasan memanggil LLM.
 */
export function hasResolvableSpecificity(text: string | null | undefined): boolean {
  const lower = (text || '').toLowerCase();
  if (!lower.trim()) return false;
  if (hasStreetAddressDetail(lower)) return true;
  if (findPopularLandmark(text || '')) return true;
  try {
    const data = getGazetteerData();
    const tokens = lower.split(/[^a-z0-9]+/).filter((t) => t.length >= 4);
    for (const d of data) {
      const kel = (d.Kelurahan_Desa || '').toLowerCase();
      if (kel.length < 3) continue;
      const reg = new RegExp(`\\b${escapeRegex(kel)}\\b`, 'i');
      if (reg.test(lower)) return true;
      for (const t of tokens) {
        if (getStringSimilarity(t, kel) >= 0.80) return true;
      }
    }
  } catch { /* safe-catch-ok: pure in-memory parse/matching fallback */ }
  return false;
}

export interface ResolvedLocation {
  isPrecise: boolean;
  isFuzzyMatch?: boolean;
  isLlmResolved?: boolean;
  kelurahan?: string;
  kecamatan?: string;
  kota?: string;
  lat?: number;
  lng?: number;
  formattedAddress?: string;
  ambiguityResults?: any[];
  zipcode?: string;
  matchedSpan?: string;
  /**
   * Kandidat dari tier Google (Jl/nama jalan tak ada di gazetteer). WAJIB
   * masih diverifikasi customer (isPrecise:false) — Google memberi kandidat,
   * gazetteer mengesahkan, customer memutuskan. Lihat insiden Demak 2026-10-03.
   */
  candidateFrom?: 'google';
  isLandmarkMatch?: boolean;
  /**
   * Provenance & derajat kepastian nama wilayah administratif:
   * - 'boundary': Terverifikasi batas administratif resmi (Google Maps / OpenStreetMap)
   * - 'centroid': Hasil estimasi titik tengah kelurahan (gazetteer fallback)
   */
  labelSource?: 'boundary' | 'centroid' | 'user_stated' | 'manual_staff';
  /** True bila nama wilayah berasal dari kalkulasi titik tengah, bukan batas poligon riil. */
  isEstimatedCentroid?: boolean;
}

interface GoogleGeocodeComponent {
  long_name: string;
  short_name: string;
  types: string[];
}

/**
 * Service untuk memproses input lokasi teks dari customer.
 * LOCAL-FIRST: gazetteer + LLM fallback, Google Maps client dihapus (dead code).
 */
export class GeocodingService {
  private apiKey: string;

  constructor(private readonly guard: IntegrationGuard = integrationGuard) {
    this.apiKey = process.env.GOOGLE_MAPS_API_KEY || '';
  }

  /**
   * Mengambil koordinat & informasi administratif dari input teks.
   * LOCAL-FIRST ARCHITECTURE:
   * Tier 1: Periksa database gazetteer resmi (560 kelurahan/desa Surabaya & Sidoarjo) -> 0ms, 100% akurat.
   * Tier 2: Fallback ke Google Maps Geocoding API jika input berupa nama jalan/perumahan spesifik.
   *
   * I-011: `tenantId` menentukan kunci API, kuota harian, dan circuit breaker
   * milik tenant tersebut (bukan kunci env global bersama).
   */
  public async geocodeText(
    locationText: string,
    tenantId: string = DEFAULT_TENANT_ID
  ): Promise<ResolvedLocation> {
    // Kunci efektif tenant (DB override → env). Dipakai sebagai gerbang tier lokal.
    const tenantApiKey = await this.guard.resolveApiKey(tenantId, 'googleGeocode', this.apiKey);
    return measure('GEOCODING_TOTAL', async () => {
      try {
        // --- TIER 1: LOCAL GAZETTEER & LANDMARK MATCHER (PRIMARY) ---
        const landmarkMatch = findPopularLandmark(locationText);
        const localMatch = await this.mockGeocodeText(locationText, tenantId);
        const hasSpecificStreetOrEstate = /\b(jalan|jl|jln|gang|gg|perum|perumahan|komplek|kompleks|blok|residence|residences|regency|cluster|villa|apartemen|apartment|mansion|estate|graha|griya|taman\s+\w+)\b/i.test(locationText);

        // Jika cocok sebagai landmark spesifik atau kelurahan presisi tanpa nama perumahan/jalan spesifik lain, gunakan localMatch
        if (localMatch.isPrecise && localMatch.lat != null && localMatch.lng != null && (landmarkMatch || !hasSpecificStreetOrEstate || !tenantApiKey || tenantApiKey.startsWith('mock'))) {
          console.log(`[GEOCODING LOCAL HIT] Resolved "${locationText}" via local gazetteer -> ${localMatch.kelurahan || '-'}, ${localMatch.kecamatan || '-'}, ${localMatch.kota || '-'}`);
          return localMatch;
        }

        // Jika localMatch mengembalikan ambiguitas nama kecamatan/wilayah luas (misal "Kenjeran", "Jambangan", "Waru") tanpa nama perumahan spesifik,
        // JANGAN fallback ke Google Maps API untuk menebak koordinat acak!
        // Pertahankan ambiguitas agar DecisionMatrix meminta detail kelurahan sesuai SOP.
        if (!localMatch.isPrecise && (localMatch as any).ambiguityResults && (localMatch as any).ambiguityResults.length > 1 && !hasSpecificStreetOrEstate) {
          return localMatch;
        }

        // Google Maps tier dihapus — sistem murni gazetteer + LLM fallback (via mockGeocodeText)
        return localMatch;
      } catch (error) {
        console.error('Error in geocodeText, falling back to local database:', error);
        return this.mockGeocodeText(locationText, tenantId);
      }
    });
  }

  /**
   * Reverse Geocode koordinat native WhatsApp share location (Latitude & Longitude).
   * Murni gazetteer — Google Maps client dihapus.
   */
  public async reverseGeocode(
    lat: number,
    lng: number,
    hint?: NearestSubdistrictHint,
    tenantId: string = DEFAULT_TENANT_ID
  ): Promise<ResolvedLocation> {
    return this.mockReverseGeocode(lat, lng, hint, tenantId);
  }

  /**
   * Helper untuk mengekstrak komponen alamat spesifik berdasarkan type tags Google Maps
   */
  private extractComponent(components: AddressComponent[], targetTypes: string[]): string | undefined {
    for (const type of targetTypes) {
      const found = components.find((comp) => comp.types.includes(type as any));
      if (found) {
        return found.long_name;
      }
    }
    return undefined;
  }

  /**
   * Comparator untuk menentukan kandidat match mana yang lebih baik (tie-breaking).
   */
  private isBetterMatch(
    candidate: { score: number; level: 'kelurahan' | 'kecamatan'; matchedSpan: string },
    current: { score: number; level: 'kelurahan' | 'kecamatan'; matchedSpan: string } | null
  ): boolean {
    if (!current) return true;
    // Skor berdekatan (≤0.15 = toleransi typo isKelTypo) dianggap IMBANG agar
    // spesifisitas menang atas eksak-ness pendek: kelurahan "Tambak Kemerakan"
    // (skor ≈0.94–0.97) DILARANG dibajak token "krian" (skor 1.0) yang merupakan
    // kelurahan sekaligus kecamatan (dual-admin) dalam "Tambak kemerakkan krian".
    const margin = 0.15;
    if (Math.abs(candidate.score - current.score) > margin) {
      return candidate.score > current.score;
    }
    if (candidate.level !== current.level) {
      return candidate.level === 'kelurahan'; // 'kelurahan' wins over 'kecamatan' (more specific)
    }
    const candWords = candidate.matchedSpan.split(' ').length;
    const currWords = current.matchedSpan.split(' ').length;
    if (candWords !== currWords) {
      return candWords > currWords; // prefer spans with more words
    }
    if (candidate.matchedSpan.length !== current.matchedSpan.length) {
      return candidate.matchedSpan.length > current.matchedSpan.length; // prefer longer spans
    }
    return candidate.score > current.score;
  }

  /**
   * Memecah teks menjadi semua kombinasi n-gram kandidat.
   * Tetap menggunakan kata asli dari urutan kalimat untuk menghindari adjacency palsu,
   * lalu mengabaikan span yang seluruhnya berisi kata-kata stop words.
   */
  private generateCandidateSpans(text: string, maxWords = 4): string[] {
    // Normalisasi teknis: abaikan token Google Plus Code (Open Location Code, misal: JP96+9WG / 7P28+VX)
    // agar token kode grid tidak memecah span toponimi wilayah (misal: "9wg bohar taman").
    const withoutPlusCode = text.replace(/\b[A-Za-z0-9]{2,8}\+[A-Za-z0-9]{2,3}\b/g, ' ');
    const cleanText = withoutPlusCode.replace(/[,.!?()\-+;:]/g, ' ');
    const words = cleanText.split(/\s+/)
      .map(w => w.trim().toLowerCase())
      .filter(w => w.length > 0);
      
    const spans: string[] = [];
    
    for (let len = 1; len <= maxWords; len++) {
      for (let i = 0; i <= words.length - len; i++) {
        const rawSpanWords = words.slice(i, i + len);
        
        // Skip span jika SELURUH kata di dalamnya adalah stop word atau terlalu pendek (<3 karakter)
        const isAllNoise = rawSpanWords.every(w => w.length < 3 || INDONESIAN_STOP_WORDS.has(w));
        if (isAllNoise) {
          continue;
        }

        const span = rawSpanWords.join(' ').trim();
        if (span) {
          spans.push(span);
        }
      }
    }
    return Array.from(new Set(spans)).sort((a, b) => {
      const aWords = a.split(' ').length;
      const bWords = b.split(' ').length;
      if (aWords !== bWords) {
        return bWords - aWords;
      }
      return b.length - a.length;
    });
  }

  /**
   * Mencari entri gazetteer terbaik berdasarkan candidate spans.
   * kelurahanThreshold = 0.75: untuk menangani typo ejaan kelurahan (misal 'kenjern' vs 'kenjeran' Dice=0.769).
   * kecamatanThreshold = 0.82: batas lebih ketat karena nama kecamatan cenderung pendek (misal 'candi', 'waru') rawan false positive.
   */
  private findBestGazetteerMatch(
    rawText: string,
    data: any[],
    kelurahanThreshold = 0.75,
    kecamatanThreshold = 0.82
  ): {
    item: any;
    score: number;
    level: 'kelurahan' | 'kecamatan';
    matchedSpan: string;
  } | null {
    const spans = this.generateCandidateSpans(rawText);
    let bestMatch: {
      item: any;
      score: number;
      level: 'kelurahan' | 'kecamatan';
      matchedSpan: string;
    } | null = null;

    for (const span of spans) {
      const lowerSpan = span.toLowerCase();
      
      for (const entry of data) {
        const kelName = entry.Kelurahan_Desa.toLowerCase();
        const kecName = entry.Kecamatan.toLowerCase();
        const combinedName1 = `${entry.Kelurahan_Desa} ${entry.Kecamatan}`.toLowerCase();
        const combinedName2 = `${entry.Kecamatan} ${entry.Kelurahan_Desa}`.toLowerCase();

        // 1. Check Kecamatan
        if (lowerSpan === kecName) {
          const cand = { item: entry, score: 1.0, level: 'kecamatan' as const, matchedSpan: span };
          if (this.isBetterMatch(cand, bestMatch)) {
            bestMatch = cand;
          }
        } else {
          const similarity = getStringSimilarity(lowerSpan, kecName);
          const dynamicKecThreshold = kecName.length <= 4 ? 0.85 : 0.75;
          const isKecTypo = (lowerSpan.length >= 5 || kecName.length >= 5) && isTypoAtMostOne(lowerSpan, kecName);
          if (similarity >= dynamicKecThreshold || isKecTypo) {
            const score = isKecTypo ? Math.max(similarity, 0.85) : similarity;
            const cand = { item: entry, score, level: 'kecamatan' as const, matchedSpan: span };
            if (this.isBetterMatch(cand, bestMatch)) {
              bestMatch = cand;
            }
          }
        }

        // 2. Check Kelurahan
        if (lowerSpan === kelName) {
          const cand = { item: entry, score: 1.0, level: 'kelurahan' as const, matchedSpan: span };
          if (this.isBetterMatch(cand, bestMatch)) {
            bestMatch = cand;
          }
        } else {
          const similarity = getStringSimilarity(lowerSpan, kelName);
          const isKelTypo = (lowerSpan.length >= 5 || kelName.length >= 5) && isTypoAtMostOne(lowerSpan, kelName);
          if (similarity >= kelurahanThreshold || isKelTypo) {
            const score = isKelTypo ? Math.max(similarity, 0.85) : similarity;
            const cand = { item: entry, score, level: 'kelurahan' as const, matchedSpan: span };
            if (this.isBetterMatch(cand, bestMatch)) {
              bestMatch = cand;
            }
          }
        }

        // 3. Check combined Kelurahan + Kecamatan
        if (lowerSpan === combinedName1 || lowerSpan === combinedName2) {
          const cand = { item: entry, score: 1.0, level: 'kelurahan' as const, matchedSpan: span };
          if (this.isBetterMatch(cand, bestMatch)) {
            bestMatch = cand;
          }
        } else {
          const sim1 = getStringSimilarity(lowerSpan, combinedName1);
          const sim2 = getStringSimilarity(lowerSpan, combinedName2);
          const maxSim = Math.max(sim1, sim2);
          if (maxSim >= kelurahanThreshold) {
            const cand = { item: entry, score: maxSim, level: 'kelurahan' as const, matchedSpan: span };
            if (this.isBetterMatch(cand, bestMatch)) {
              bestMatch = cand;
            }
          }
        }
      }
    }

    return bestMatch;
  }

  /**
   * Geocode Mock Local Database Fallback untuk testing tanpa API key.
   */
  private async mockGeocodeText(
    locationText: string,
    tenantId: string = DEFAULT_TENANT_ID
  ): Promise<ResolvedLocation> {
    // Normalisasi toponimi (gn→gunung, gg→gang, jl→jalan, dst) + scope kota.
    const lower = normalizeToponymAbbreviations(locationText).toLowerCase().trim();
    const cityScope = extractCityScope(lower, getGazetteerCanonicalCities());
    let kecamatanOnlyFallback: ResolvedLocation | null = null;

    // 0. Cek Landmark / Apartemen / Mall Populer terlebih dahulu
    const landmark = findPopularLandmark(locationText);
    if (landmark) {
      const gazetteerMatch = this.crossCheckGazetteer(landmark.kelurahan, landmark.kecamatan, landmark.kota, cityScope, true);
      if (gazetteerMatch) {
        return {
          ...gazetteerMatch,
          isPrecise: true,
          lat: landmark.lat !== undefined ? landmark.lat : gazetteerMatch.lat,
          lng: landmark.lng !== undefined ? landmark.lng : gazetteerMatch.lng,
          formattedAddress: `${landmark.name}, Kel. ${landmark.kelurahan}, Kec. ${landmark.kecamatan}, ${landmark.kota}`,
        };
      }
    }
    
    // Pembersihan prefix/suffix teks lokasi
    let cleanText = lower
      .replace(/^(saya\s+)?di\s+/, '')
      .replace(/^alamat\s+saya\s+di\s+/, '')
      .replace(/^rumah\s+saya\s+di\s+/, '')
      .replace(/^kelurahan\s+/, '')
      .replace(/^desa\s+/, '')
      .replace(/^kel\s+/, '')
      .replace(/^ds\s+/, '')
      .replace(/\s+(bund|bunda|ya|kak|min|mbak|mas|gan|sis|aja|saja|dong|kok|deh)\b/g, '')
      .trim();

    // Hapus conversational redirect wrappers (seperti "ganti ke", "salah alamat di")
    cleanText = cleanText
      .replace(/^.*?\b(ganti|pindah|ubah|salah|yang\s+bener)\s+(ke|di|hanya|saja)\s+/i, '')
      .replace(/^.*?\balamat\s+(ke|di)\s+/i, '')
      .trim();

    // --- HARD GATE: Kecamatan/Kota-only tanpa kelurahan → TOLAK, minta detail ---
    // Pindahkan dari bawah ke sini SEBELUM gazetteer/LLM processing.
    // "waru" = kecamatan → harus ditolak, jangan coba resolve via LLM.
    // TAPI: kalau user sebut "kelurahan/desa/kel/ds" (di mana pun), jangan ditolak.
    const hasExplicitKelurahanKeyword = lower.includes('kelurahan') || lower.includes('desa') || lower.includes('kel ') || lower.includes('kelurahan ') || lower.includes('ds ');

    // Kumpulkan daftar nama kecamatan & kota luas langsung dari gazetteer (central cache)
    let kecamatanMap = new Map<string, any[]>();
    try {
      const dataForGate = getGazetteerData();
      for (const entry of dataForGate) {
        const kecKey = entry.Kecamatan.toLowerCase().replace(/\s+/g, '');
        const existing = kecamatanMap.get(kecKey) || [];
        existing.push(entry);
        kecamatanMap.set(kecKey, existing);
      }
    } catch (e) {
      logBestEffortError('geocoding.gazetteer_gate', e);
    }

    const cleanNorm = cleanText.replace(/\s+/g, '');
    const lowerNorm = lower.replace(/\s+/g, '');
    const staticImpreciseWords = [
      'surabaya', 'jakarta', 'bandung', 'sidoarjo', 'gresik', 'malang', 'rungkut', 'gubeng', 'waru',
      'sby', 'sda', 'sbybarat', 'surabayabarat', 'sbytimur', 'surabayatimur', 'sbyselatan', 'surabayaselatan',
      'sbyutara', 'surabayautara', 'sbypusat', 'surabayapusat', 'sidoarjobarat', 'sidoarjotimur',
      'sidoarjoselatan', 'sidoarjoutara', 'sidoarjokota'
    ];

    // Cek apakah cleanNorm persis sama dengan nama kelurahan tertentu di gazetteer
    // atau apakah teks mengandung nama kelurahan riil di database
    let isExactKelurahanName = false;
    let hasAnyKelurahanInText = false;
    try {
      const dataForGate = getGazetteerData();
      isExactKelurahanName = dataForGate.some((entry: any) => {
        const kelKey = entry.Kelurahan_Desa.toLowerCase().replace(/\s+/g, '');
        return kelKey === cleanNorm;
      });

      // Typo-aware (data-driven): gate kecamatan-luas DILARANG membajak query yang
      // menyebut kelurahan riil walau ada 1 typo huruf (mis. "tambak kemerakkan"
      // vs kanonis "Tambak Kemerakan" — dobel-k). Bandingkan tiap span n-gram kata
      // query (tanpa spasi) dengan nama kelurahan (tanpa spasi) Levenshtein ≤1,
      // toleransi yang sama dengan findBestGazetteerMatch (isKelTypo).
      const querySpansSpaceless = this.generateCandidateSpans(lower)
        .map((s) => s.replace(/\s+/g, ''))
        .filter((s) => s.length >= 5);
      hasAnyKelurahanInText = dataForGate.some((entry: any) => {
        const kelLower = entry.Kelurahan_Desa.toLowerCase().trim();
        if (kelLower.length < 3) return false;
        if (['sidoarjo', 'surabaya', 'kota', 'desa'].includes(kelLower)) return false;
        const reg = new RegExp(`\\b${escapeRegex(kelLower)}\\b`, 'i');
        if (reg.test(lower)) return true;
        const kelKey = kelLower.replace(/\s+/g, '');
        if (kelKey.length < 5) return false;
        return querySpansSpaceless.some((s) => isTypoAtMostOne(s, kelKey));
      });
    } catch (_) { /* safe-catch-ok: pure in-memory parse/matching fallback */ }

    // Cek apakah cleanText/lowerNorm mencocoki nama kecamatan luas di database (termasuk fuzzy typo)
    let matchedKecSubdistricts: any[] | null = null;
    let matchedKecName = '';
    for (const [kecKey, entries] of kecamatanMap.entries()) {
      const origKec = entries[0]?.Kecamatan ? entries[0].Kecamatan.toLowerCase() : kecKey;
      const kecRegex = new RegExp(`\\b${escapeRegex(origKec)}\\b`, 'i');
      const isDirectMatch = cleanNorm === kecKey || kecRegex.test(lower);
      const sim = !isDirectMatch ? getStringSimilarity(cleanNorm, kecKey) : 1.0;
      const kecThreshold = kecKey.length <= 4 ? 0.85 : 0.75;
      if (isDirectMatch || sim >= kecThreshold) {
        // Dual-admin: nama yang sama sebagai Kecamatan SEKALIGUS Kelurahan (mis. Jambangan)
        // — bila cleanNorm persis nama kelurahan, jangan anggap kecamatan luas (jawab sebagai kelurahan presisi).
        const isDualAdmin = isExactKelurahanName && cleanNorm === kecKey;
        // Jika cleanNorm persis nama kelurahan dan BUKAN persis nama kecamatan, jangan anggap sebagai kecamatan luas
        if ((cleanNorm !== kecKey && (isExactKelurahanName || hasAnyKelurahanInText)) || isDualAdmin) {
          continue;
        }
        matchedKecSubdistricts = entries;
        matchedKecName = entries[0]?.Kecamatan || cleanText;
        break;
      }
    }

    const isExactKecamatanName = Array.from(kecamatanMap.keys()).some(k => k === cleanNorm);
    const isStaticImpreciseWord = cleanText.length > 0 && staticImpreciseWords.some(w => cleanNorm === w.replace(/\s+/g, ''));
    const hasSpecificKelurahanInText = matchedKecSubdistricts ? matchedKecSubdistricts.some(d => {
      const kelLower = d.Kelurahan_Desa.toLowerCase();
      const kecLower = d.Kecamatan.toLowerCase();
      const reg = new RegExp(`\\b${escapeRegex(kelLower)}\\b`, 'i');
      return kelLower !== kecLower && reg.test(lower);
    }) : false;
    const hasStreetAddressKeyword = hasStreetAddressDetail(lower);

    // Periksa apakah ada kata bermakna lain di luar nama kota/kecamatan dan stop words
    // Misal: "banjarmukti", "wonosari", "safira", "sukodono permai", "citragarden"
    const matchedKecWords = new Set(matchedKecName.toLowerCase().split(/\s+/));
    const wordsInClean = cleanText.split(/\s+/).filter(w => {
      const cleanW = w.toLowerCase().replace(/[^a-z0-9]/g, '');
      return cleanW.length >= 3 && 
             !INDONESIAN_STOP_WORDS.has(cleanW) && 
             cleanW !== 'sidoarjo' && 
             cleanW !== 'surabaya' && 
             cleanW !== 'kota' &&
             cleanW !== 'kabupaten' &&
             !matchedKecWords.has(cleanW);
    });
    const hasMeaningfulPoiTokens = wordsInClean.length > 0;
    // Vaga vs POI: token sisa generik ("dekat pintu masuk tol") BUKAN POI.
    // Gunakan hasResolvableSpecificity (kelurahan/landmark/street-marker) sebagai
    // penentu spesifik, BUKAN semua kata bermakna. Exact-kecamatan dikecualikan
    // agar "pabean cantian" tetapambigu (kelurahan "pabean" di kecamatan lain
    // tidak dihitung sebagai POI untuk kecamatan tersebut).
    const hasResolvablePoI = hasResolvableSpecificity(lower) && !isExactKecamatanName;
    const hasSpecificLocationContext = hasStreetAddressKeyword || hasSpecificKelurahanInText || hasResolvablePoI;

    if ((matchedKecSubdistricts || isStaticImpreciseWord) && !hasExplicitKelurahanKeyword && !hasSpecificKelurahanInText && (isExactKecamatanName || (!isExactKelurahanName && !hasAnyKelurahanInText))) {
      if (hasSpecificLocationContext) {
        // Jika ada nama perumahan / POI / jalan, jangan tolak langsung — simpan sebagai fallback agar LLM/Google Maps dapat mengidentifikasi kelurahannya
        if (matchedKecSubdistricts && matchedKecSubdistricts.length > 1) {
          kecamatanOnlyFallback = {
            isPrecise: false,
            ambiguityResults: matchedKecSubdistricts,
            matchedSpan: matchedKecName,
          };
        }
      } else {
        if (matchedKecSubdistricts && matchedKecSubdistricts.length > 1) {
          return {
            isPrecise: false,
            ambiguityResults: matchedKecSubdistricts,
            matchedSpan: matchedKecName,
          };
        }
        return {
          isPrecise: false,
          kota: cleanText,
        };
      }
    }

    // 1. Coba cocokkan dengan local gazetteer (central cache)
    try {
      const data = getGazetteerData();
      if (data.length > 0) {
        // Partisi scope kota: bila query menyebut kota, hanya entri kota tsb
        // yang boleh menang (anti-hijack lintas kota, misal "Surabaya, Kupang…").
        const scopeData = cityScope ? data.filter((d: any) => d.Kabupaten_Kota === cityScope) : data;
        const searchData = cityScope && scopeData.length > 0 ? scopeData : data;
        
        // --- PRIORITAS: PREFIX COLLOQUIAL INDEX (Lapis 1) ---
        // Customer bilang "Manukan" → match Manukan Kulon/Wetan via prefix index
        {
          const singleWord = (cleanText || lower).trim().toLowerCase();
          // Hanya untuk input 1 kata (atau 1 kata + kota seperti "Manukan surabaya")
          const wordsOnly = singleWord.replace(/\b(surabaya|sidoarjo|gresik|sby|sda|jawa timur|jawa|timur|kota|kabupaten)\b/gi, '').trim().replace(/\s+/g, ' ');
          const isSinglePrefixCandidate = wordsOnly && !wordsOnly.includes(' ') && wordsOnly.length >= 3;
          if (isSinglePrefixCandidate) {
            try {
              const prefixKelurahanList = resolvePrefixMatches(wordsOnly);
              if (prefixKelurahanList && prefixKelurahanList.length > 0) {
                const prefixEntries = searchData.filter((d: any) => prefixKelurahanList.includes(d.Kelurahan_Desa));
                if (prefixEntries.length === 1) {
                  const match = prefixEntries[0];
                  const coords = match.Koordinat.split(',');
                  const lat = parseFloat(coords[0].trim());
                  const lng = parseFloat(coords[1].trim());
                  console.log(`[GEOCODING PREFIX HIT] "${singleWord}" → ${match.Kelurahan_Desa}, ${match.Kecamatan} via prefix index`);
                  return {
                    isPrecise: true,
                    kelurahan: match.Kelurahan_Desa,
                    kecamatan: match.Kecamatan,
                    kota: match.Kabupaten_Kota,
                    lat,
                    lng,
                    formattedAddress: `${match.Kelurahan_Desa}, ${match.Kecamatan}, ${match.Kabupaten_Kota}`,
                    zipcode: match.Kode_Pos,
                    matchedSpan: wordsOnly,
                  };
                } else if (prefixEntries.length > 1) {
                  const firstKec = prefixEntries[0].Kecamatan;
                  const allSameKec = prefixEntries.every((e: any) => e.Kecamatan === firstKec);
                  if (allSameKec) {
                    const match = prefixEntries[0];
                    const coords = match.Koordinat.split(',');
                    const lat = parseFloat(coords[0].trim());
                    const lng = parseFloat(coords[1].trim());
                    console.log(`[GEOCODING PREFIX HIT SAME-KEC] "${singleWord}" → ${match.Kelurahan_Desa}, ${match.Kecamatan} via prefix index`);
                    return {
                      isPrecise: true,
                      kelurahan: match.Kelurahan_Desa,
                      kecamatan: match.Kecamatan,
                      kota: match.Kabupaten_Kota,
                      lat,
                      lng,
                      formattedAddress: `${match.Kelurahan_Desa}, ${match.Kecamatan}, ${match.Kabupaten_Kota}`,
                      zipcode: match.Kode_Pos,
                      matchedSpan: wordsOnly,
                    };
                  }
                  // Ambigu lintas kecamatan berbeda: kembalikan sebagai ambiguity untuk disambiguasi di DecisionMatrix
                  console.log(`[GEOCODING PREFIX AMBIGUOUS] "${singleWord}" → ${prefixEntries.length} kelurahan: ${prefixKelurahanList.join(', ')}`);
                  return {
                    isPrecise: false,
                    ambiguityResults: prefixEntries,
                    matchedSpan: wordsOnly,
                  };
                }
              }
            } catch (_) { /* safe-catch-ok: pure in-memory parse/matching fallback */ }
          }
        }

        // --- PRIORITAS: N-GRAM GAZEETTEER MATCH ---
        const bestMatch = this.findBestGazetteerMatch(cleanText || lower, searchData);
        if (bestMatch) {
          const { item, score, level, matchedSpan } = bestMatch;
          
          if (level === 'kecamatan') {
            const hasExplicitKelurahan = lower.includes('kelurahan') || lower.includes('desa') || lower.includes('kel') || lower.includes('ds');
            if (!hasExplicitKelurahan) {
              const subdistrictsInKec = searchData.filter((d: any) => d.Kecamatan.toLowerCase() === item.Kecamatan.toLowerCase());
              if (!kecamatanOnlyFallback || !kecamatanOnlyFallback.ambiguityResults) {
                kecamatanOnlyFallback = {
                  isPrecise: false,
                  ambiguityResults: subdistrictsInKec.length > 1 ? subdistrictsInKec : undefined,
                  kota: item.Kabupaten_Kota || matchedSpan,
                  matchedSpan: item.Kecamatan || matchedSpan,
                };
              }
            }
          } else {
            // Find all entries for this kelurahan (to handle ambiguity if there are duplicates)
            const matchedKelurahanLower = item.Kelurahan_Desa.toLowerCase();
            
            // Check if this kelurahan name is also a broad kecamatan name in Sidoarjo/Surabaya
            const matchedKelNorm = matchedKelurahanLower.replace(/\s+/g, '');
            const kecNames = new Set<string>(searchData.map((d: any) => String(d.Kecamatan || '').toLowerCase()));
            const isAlsoKecamatanName = Array.from(kecNames).some(k => k === matchedKelurahanLower || k.replace(/\s+/g, '') === matchedKelNorm);
            const hasExplicitKelurahan = lower.includes('kelurahan') || lower.includes('desa') || lower.includes('kel ') || lower.includes('kelurahan ') || lower.includes('ds ');

            if (isAlsoKecamatanName && !hasExplicitKelurahan) {
              const subdistrictsInKec = searchData.filter((d: any) =>
                d.Kecamatan.toLowerCase() === matchedKelurahanLower ||
                d.Kecamatan.toLowerCase().replace(/\s+/g, '') === matchedKelNorm
              );
              if (subdistrictsInKec.length > 1) {
                return {
                  isPrecise: false,
                  ambiguityResults: subdistrictsInKec,
                  matchedSpan,
                };
              }
            }

            const exactMatches = searchData.filter((d: any) => d.Kelurahan_Desa.toLowerCase() === matchedKelurahanLower);
            
            if (exactMatches.length > 0) {
              // Check if user input explicitly mentions one of the kecamatans to resolve ambiguity
              const matchesWithKec = exactMatches.filter((m: any) => lower.includes(m.Kecamatan.toLowerCase()));
              
              if (matchesWithKec.length === 1) {
                const match = matchesWithKec[0];
                const coords = match.Koordinat.split(',');
                const lat = parseFloat(coords[0].trim());
                const lng = parseFloat(coords[1].trim());
                const isExact = score === 1.0;
                return {
                  isPrecise: isExact,
                  isFuzzyMatch: !isExact,
                  kelurahan: match.Kelurahan_Desa,
                  kecamatan: match.Kecamatan,
                  kota: match.Kabupaten_Kota,
                  lat,
                  lng,
                  formattedAddress: `${match.Kelurahan_Desa}, ${match.Kecamatan}, ${match.Kabupaten_Kota}`,
                  zipcode: match.Kode_Pos,
                  matchedSpan,
                };
              } else if (cityScope) {
                // Scope kota eksplisit → resolusi otoritatif dalam kota tsb.
                const matchesWithKota = exactMatches.filter((m: any) => m.Kabupaten_Kota === cityScope);
                if (matchesWithKota.length === 1) {
                  const match = matchesWithKota[0];
                  const coords = match.Koordinat.split(',');
                  const lat = parseFloat(coords[0].trim());
                  const lng = parseFloat(coords[1].trim());
                  const isExact = score === 1.0;
                  return {
                    isPrecise: isExact,
                    isFuzzyMatch: !isExact,
                    kelurahan: match.Kelurahan_Desa,
                    kecamatan: match.Kecamatan,
                    kota: match.Kabupaten_Kota,
                    lat,
                    lng,
                    formattedAddress: `${match.Kelurahan_Desa}, ${match.Kecamatan}, ${match.Kabupaten_Kota}`,
                    zipcode: match.Kode_Pos,
                    matchedSpan,
                  };
                }
                return {
                  isPrecise: false,
                  ambiguityResults: exactMatches,
                  matchedSpan,
                };
              } else if (exactMatches.length === 1) {
                const match = exactMatches[0];
                const coords = match.Koordinat.split(',');
                const lat = parseFloat(coords[0].trim());
                const lng = parseFloat(coords[1].trim());
                const isExact = score === 1.0;
                return {
                  isPrecise: isExact,
                  isFuzzyMatch: !isExact,
                  kelurahan: match.Kelurahan_Desa,
                  kecamatan: match.Kecamatan,
                  kota: match.Kabupaten_Kota,
                  lat,
                  lng,
                  formattedAddress: `${match.Kelurahan_Desa}, ${match.Kecamatan}, ${match.Kabupaten_Kota}`,
                  zipcode: match.Kode_Pos,
                  matchedSpan,
                };
              } else {
                return {
                  isPrecise: false,
                  ambiguityResults: exactMatches,
                  matchedSpan,
                };
              }
            }
          }
        }

        // Cek jika input customer sama dengan nama Kecamatan luas
        const kecNames = new Set(searchData.map((d: any) => d.Kecamatan.toLowerCase()));
        const hasExplicitKelurahan = lower.includes('kelurahan') || lower.includes('desa') || lower.includes('kel') || lower.includes('ds');
        if (kecNames.has(cleanText) && !hasExplicitKelurahan) {
          return {
            isPrecise: false,
            kota: cleanText,
          };
        }

        // --- ATURAN PRESEDEN 1: EXACT MATCH ---
        const exactMatches = searchData.filter((d: any) => d.Kelurahan_Desa.toLowerCase() === cleanText);
        if (exactMatches.length > 0) {
          if (exactMatches.length === 1) {
            const match = exactMatches[0];
            const coords = match.Koordinat.split(',');
            const lat = parseFloat(coords[0].trim());
            const lng = parseFloat(coords[1].trim());
            return {
              isPrecise: true,
              kelurahan: match.Kelurahan_Desa,
              kecamatan: match.Kecamatan,
              kota: match.Kabupaten_Kota,
              lat,
              lng,
              formattedAddress: `${match.Kelurahan_Desa}, ${match.Kecamatan}, ${match.Kabupaten_Kota}`,
              zipcode: match.Kode_Pos,
            };
          } else {
            return {
              isPrecise: false,
              ambiguityResults: exactMatches,
            };
          }
        }

        // --- ATURAN PRESEDEN 2: FUZZY MATCH (Sorensen-Dice >= 0.80) ---
        const fuzzyCandidates = searchData.map((d: any) => {
          const kelName = d.Kelurahan_Desa.toLowerCase();
          const similarity = getStringSimilarity(cleanText, kelName);
          return { item: d, similarity };
        }).filter((c: any) => c.similarity >= 0.80);

        if (fuzzyCandidates.length > 0) {
          // Kelompokkan kandidat berdasarkan kombinasi Kelurahan + Kecamatan unik
          const uniqueCombinations = new Map<string, any>();
          for (const cand of fuzzyCandidates) {
            const key = `${cand.item.Kelurahan_Desa.toLowerCase()}_${cand.item.Kecamatan.toLowerCase()}`;
            if (!uniqueCombinations.has(key)) {
              uniqueCombinations.set(key, cand.item);
            }
          }

          if (uniqueCombinations.size === 1) {
            // Tepat 1 kelurahan unik -> single fuzzy match confirmation
            const match = Array.from(uniqueCombinations.values())[0];
            const coords = match.Koordinat.split(',');
            const lat = parseFloat(coords[0].trim());
            const lng = parseFloat(coords[1].trim());
             return {
              isPrecise: false,
              isFuzzyMatch: true,
              kelurahan: match.Kelurahan_Desa,
              kecamatan: match.Kecamatan,
              kota: match.Kabupaten_Kota,
              lat,
              lng,
              formattedAddress: `${match.Kelurahan_Desa}, ${match.Kecamatan}, ${match.Kabupaten_Kota}`,
              zipcode: match.Kode_Pos,
            };
          } else if (uniqueCombinations.size > 1) {
            // Lebih dari 1 kelurahan unik -> alur ambiguitas pilih-kecamatan
            return {
              isPrecise: false,
              ambiguityResults: Array.from(uniqueCombinations.values()),
            };
          }
        }

        // --- ATURAN PRESEDEN 3: SUBSTRING MATCH / SCORING LAMA ---
        const candidates = searchData.map((d: any) => {
          const kelName = d.Kelurahan_Desa.toLowerCase();
          const kecName = d.Kecamatan.toLowerCase();
          const kotaName = d.Kabupaten_Kota.toLowerCase();
          
          let score = 0;
          const kelRegex = new RegExp(`\\b${escapeRegex(kelName)}\\b`, 'i');
          if (kelRegex.test(cleanText)) {
            score += 10;
            const startsWithRegex = new RegExp(`^${escapeRegex(kelName)}\\b`, 'i');
            if (startsWithRegex.test(cleanText)) {
              score += 5;
            }
          }
          if (score === 0) return { item: d, score: 0 };

          const kecRegex = new RegExp(`\\b${escapeRegex(kecName)}\\b`, 'i');
          if (kecRegex.test(cleanText)) {
            score += 2;
          }
          const kotaRegex = new RegExp(`\\b${escapeRegex(kotaName)}\\b`, 'i');
          if (kotaRegex.test(cleanText)) {
            score += 1;
          }
          return { item: d, score };
        }).filter((c: any) => c.score >= 10);

        if (candidates.length > 0) {
          const maxScore = Math.max(...candidates.map((c: any) => c.score));
          const bestCandidates = candidates.filter((c: any) => c.score === maxScore).map((c: any) => c.item);

          if (bestCandidates.length === 1) {
            const match = bestCandidates[0];
            const coords = match.Koordinat.split(',');
            const lat = parseFloat(coords[0].trim());
            const lng = parseFloat(coords[1].trim());
            return {
              isPrecise: true,
              kelurahan: match.Kelurahan_Desa,
              kecamatan: match.Kecamatan,
              kota: match.Kabupaten_Kota,
              lat,
              lng,
              formattedAddress: `${match.Kelurahan_Desa}, ${match.Kecamatan}, ${match.Kabupaten_Kota}`,
              zipcode: match.Kode_Pos,
            };
          }

          if (bestCandidates.length > 1) {
            return {
              isPrecise: false,
              ambiguityResults: bestCandidates,
            };
          }
        }
      }
    } catch (e) {
      console.error('[LOCAL GEOCODING ERROR]', e);
    }

    // 3. Tier kandidat Google (insiden Demak 2026-10-03): nama jalan/kawasan
    // yang tidak ada di gazetteer (mis. "Jl. Demak") diselesaikan Google, lalu
    // DIAHKAN oleh gazetteer (kelurahan+kecamatan wajib eksis) dan tetap
    // berstatus kandidat (isPrecise:false) untuk diverifikasi customer.
    const googleCandidate = await this.googleResolveCandidate(locationText, cityScope, tenantId);
    if (googleCandidate) {
      return googleCandidate;
    }

    // 4. LLM Fallback: coba resolve via LLM jika gazetteer gagal
    const llmResult = await this.llmResolveLocation(locationText, cityScope);
    if (llmResult) {
      return llmResult;
    }

    // 5. Return kecamatan-only fallback jika ada (dari match kecamatan tanpa kelurahan)
    if (kecamatanOnlyFallback) {
      return kecamatanOnlyFallback;
    }

    // Default fallback: kembalikan isPrecise: false jika tidak ada kecocokan
    return {
      isPrecise: false,
    };
  }

  /**
   * Tier kandidat Google (fondasional insiden Demak 2026-10-03).
   *
   * Kontrak: Google HANYA memberi kandidat jalan→kelurahan, DIKSAHKAN gazetteer,
   * dan TIDAK PERNAH dipakai untuk memvonis. Aturan deterministik:
   *  1. Tanpa API key / key mock → null (fail-closed, degradasi ke tanya netral).
   *  2. Bias teritori DATA-DRIVEN: user tak sebut kota cakupan → tempel
   *     ", Surabaya, Jawa Timur, Indonesia" (soft bias) tapi hasilnya
   *     DILARANG presisi (wajib konfirmasi).
   *  3. Kota respons di luar cakupan (mis. Kab. Demak Jateng) → tolak.
   *  4. cityScope user (mis. Surabaya) ≠ kota respons → tolak (anti-kembaran kota,
   *     tanpa daftar kota hardcode — keputusan dari data gazetteer).
   *  5. Kelurahan+kecamatan hasil Google WAJIB eksis di gazetteer (otoritas).
   *  6. partial_match → tetap kandidat (wajib konfirmasi), tidak pernah presisi.
   */
  private async googleResolveCandidate(
    locationText: string,
    cityScope?: string | null,
    tenantId: string = DEFAULT_TENANT_ID
  ): Promise<ResolvedLocation | null> {
    // I-011: kunci per tenant (DB override → env), bukan env global bersama.
    const key = await this.guard.resolveApiKey(
      tenantId,
      'googleGeocode',
      this.apiKey || process.env.GOOGLE_MAPS_API_KEY || ''
    );
    // Fail-closed: tanpa key/kunci mock → tier mati (bukan mengarang).
    if (!key || key.startsWith('mock') || key === '<ISI_MANUAL_DI_ENV_JANGAN_HARDCODE>') {
      return null;
    }
    // Offline deterministik (mandat test): tier network hanya boleh berjalan di
    // test bila axios di-mock penuh DAN opt-in eksplisit. Tanpa opt-in, tidak
    // ada panggilan network nyata dari unit test.
    if (process.env.NODE_ENV === 'test' && process.env.GOOGLE_GEOCODE_ALLOW_TEST !== '1') {
      return null;
    }
    const query = (locationText || '').trim();
    if (query.length < 3) return null;

    const coverageCities = getGazetteerCanonicalCities();
    const scopeLower = (cityScope || '').toLowerCase();
    // User TIDAK menyebut kota cakupan → soft-bias ke Surabaya (perilaku kode
    // lama yang ikut terbuang saat dekomisioning), tapi hasilnya tetap kandidat.
    const biased = !scopeLower || !coverageCities.some((c) => c.toLowerCase() === scopeLower);
    const queryText = biased ? `${query}, Surabaya, Jawa Timur, Indonesia` : query;

    try {
      const url =
        'https://maps.googleapis.com/maps/api/geocode/json' +
        `?address=${encodeURIComponent(queryText)}` +
        '&language=id&region=id&components=country:ID' +
        `&key=${encodeURIComponent(key)}`;
      const data: any = await this.guard.run(tenantId, 'googleGeocode', async () =>
        (await axios.get(url, { timeout: 2500 })).data
      );
      if (!data || data.status !== 'OK' || !Array.isArray(data.results) || data.results.length === 0) {
        return null;
      }

      const coverageSet = new Set(coverageCities.map((c) => c.toLowerCase()));
      for (const result of data.results.slice(0, 3)) {
        const comps: GoogleGeocodeComponent[] = result.address_components || [];
        const pick = (...types: string[]): string | null => {
          for (const c of comps) {
            if (types.some((t) => c.types.includes(t))) return c.long_name;
          }
          return null;
        };
        // Kota/kabupaten respons (administrative_area_level_2) — penentu luar-cakupan.
        const resKota = pick('administrative_area_level_2') || pick('locality') || pick('administrative_area_level_1');
        const resKotaLower = (resKota || '').toLowerCase();
        if (!resKotaLower) continue;
        // (3) kota respons di luar cakupan → tolak (mis. Kab. Demak, Jateng).
        if (!coverageSet.has(resKotaLower)) continue;
        // (4) scope user eksplisit tak cocok dengan kota respons → tolak.
        if (cityScope && `${cityScope}`.toLowerCase() !== resKotaLower) continue;

        const kel = pick('administrative_area_level_4', 'sublocality_level_2', 'sublocality', 'neighborhood');
        const kec = pick('administrative_area_level_3', 'sublocality_level_1');
        if (!kel || !kec) continue;

        // (5) otoritas gazetteer: kelurahan+kecamatan WAJIB eksis di dataset.
        // WAJIB isPrecise (kelurahan eksak) — DILARANG menerima fallback
        // kecamatan-saja, agar kelurahan Google fiktif (mis. "WilayahFiktif" →
        // "Semampir") tidak lolos sebagai kandidat sah.
        const authorized = this.crossCheckGazetteer(kel, kec, resKota, resKota, true);
        if (!authorized || authorized.isPrecise !== true || !authorized.kelurahan) continue;

        // (6) Google tak pernah memvonis: selalu kandidat untuk konfirmasi.
        return {
          isPrecise: false,
          isFuzzyMatch: true,
          candidateFrom: 'google',
          kelurahan: authorized.kelurahan,
          kecamatan: authorized.kecamatan,
          kota: authorized.kota,
          lat: authorized.lat,
          lng: authorized.lng,
          formattedAddress: authorized.formattedAddress,
          zipcode: authorized.zipcode,
        };
      }
      return null;
    } catch (e: any) {
      console.warn(`[GOOGLE GEOCODE CANDIDATE] gagal resolve "${locationText}": ${e?.message || e}`);
      return null;
    }
  }

  private async mockReverseGeocode(
    lat: number,
    lng: number,
    hint?: NearestSubdistrictHint,
    tenantId: string = DEFAULT_TENANT_ID
  ): Promise<ResolvedLocation> {
    // I-011: kunci + kuota + circuit per tenant untuk tier boundary Google.
    const tenantApiKey = await this.guard.resolveApiKey(
      tenantId,
      'googleGeocode',
      this.apiKey || process.env.GOOGLE_MAPS_API_KEY || ''
    );
    // TIER 1: Boundary API (Google Maps) bila API key aktif dan bukan test environment
    if (
      process.env.NODE_ENV !== 'test' &&
      tenantApiKey &&
      !tenantApiKey.startsWith('mock')
    ) {
      try {
        const url =
          'https://maps.googleapis.com/maps/api/geocode/json' +
          `?latlng=${lat},${lng}` +
          '&language=id&region=id&components=country:ID' +
          `&key=${encodeURIComponent(tenantApiKey)}`;
        const data: any = await this.guard.run(tenantId, 'googleGeocode', async () =>
          (await axios.get(url, { timeout: 2500 })).data
        );
        if (data && data.status === 'OK' && Array.isArray(data.results) && data.results.length > 0) {
          const comps: GoogleGeocodeComponent[] = data.results[0].address_components || [];
          const pick = (...types: string[]): string | null => {
            for (const c of comps) {
              if (types.some((t) => c.types.includes(t))) return c.long_name;
            }
            return null;
          };
          const rawKec = pick('administrative_area_level_3', 'sublocality_level_1');
          const cleanKec = rawKec ? rawKec.replace(/^(?:kec\.?|kecamatan)\s+/i, '').trim() : undefined;
          const kel = pick('administrative_area_level_4', 'sublocality_level_2', 'sublocality', 'neighborhood') || undefined;
          const kota = pick('administrative_area_level_2', 'locality') || 'Kota Surabaya';
          const zipcode = pick('postal_code') || undefined;
          if (cleanKec) {
            return {
              isPrecise: true,
              kelurahan: kel,
              kecamatan: cleanKec,
              kota,
              lat,
              lng,
              formattedAddress: data.results[0].formatted_address,
              zipcode,
              labelSource: 'boundary',
              isEstimatedCentroid: false,
            };
          }
        }
      } catch (e: any) {
        console.warn(JSON.stringify({ event: 'GEOCODING_GOOGLE_FAILED_CENTROID_FALLBACK', error: e?.message || String(e), timestamp: new Date().toISOString() }));
      }
    }

    // TIER 2: Local-first gazetteer centroid evaluation dengan semantic anchoring
    try {
      const match = findNearestSubdistrict(lat, lng, 35, hint);
      if (match) {
        return {
          isPrecise: true,
          kelurahan: match.kelurahan,
          kecamatan: match.kecamatan,
          kota: match.kota,
          lat,
          lng,
          formattedAddress: `${match.kelurahan}, ${match.kecamatan}, ${match.kota}`,
          zipcode: match.zipcode,
          labelSource: 'centroid',
          isEstimatedCentroid: true,
        };
      }
    } catch { /* safe-catch-ok: pure in-memory parse/matching fallback */ }
    // Di luar coverage: koordinat murni tanpa nama — isPrecise false (kontrak tipe)
    return {
      isPrecise: false,
      lat,
      lng,
      labelSource: 'centroid',
      isEstimatedCentroid: true,
    } as any;
  }

  /**
   * LLM Fallback: Resolve lokasi teks yang tidak ter-deteksi oleh gazetteer.
   * Menggunakan LLM untuk identifikasi kelurahan/kecamatan/kota, lalu cross-check ke gazetteer.
   */
  private async llmResolveLocation(locationText: string, cityScope?: string | null): Promise<ResolvedLocation | null> {
    const apiKey = process.env.LLM_API_KEY || '';
    const baseUrl = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
    let model = process.env.AI_MODEL_NLU || '';
    if (!model) {
      try {
        const { AiModelConfigService } = await import('../../config/ai-models.config');
        model = AiModelConfigService.getModelConfig('INTENT_CLASSIFICATION')?.modelName || 'MiniMax-M2.7-highspeed';
      } catch {
        model = 'MiniMax-M2.7-highspeed';
      }
    }

    if (!apiKey || apiKey.startsWith('mock')) {
      return null;
    }

    // Skip LLM network call di test environment supaya unit test cepat & deterministik
    if (process.env.NODE_ENV === 'test') {
      return null;
    }

    if (locationText.trim().length < 3) {
      return null;
    }

    // Validasi input: skip LLM jika input terlalu generik/tidak mengandung indikasi lokasi
    const cleanedInput = locationText.toLowerCase()
      .replace(/\s+(bund|bunda|ya|kak|min|mbak|mas|gan|sis|aja|saja|dong|kok|deh)\b/g, '')
      .replace(/^(saya\s+)?di\s+/, '')
      .trim();

    // Jika input bersih terlalu pendek (<2 karakter) atau hanya kata tanya/filler, skip LLM
    // Normalisasi multi-spasi jadi 1 spasi untuk pola seperti "gtau ah"
    const normalizedForCheck = cleanedInput.replace(/\s+/g, ' ').trim();
    const fillerPatterns = /^(gtau\s*ah?|ga\s+tau|gak\s+tau|tidak\s+tau|ntau|sana|sini|gitu|gini|gtw|tauh?|ah|eh|oh|ih|uh|ya|iy|ok|oke|ga|gk|g|gitu\s+deh|ya\s+gitu\s+deh|lah|udah|dah|gapaham|gatau|nggak\s*tahu)$/i;
    if (normalizedForCheck.length < 2 || fillerPatterns.test(normalizedForCheck)) {
      return null;
    }

    // F-04: skip LLM untuk token tunggal tak dikenal (tanpa street marker, tanpa hit gazetteer)
    // Contoh: "Wonodoro" fiktif (halusinasi router) → tanpa manggil LLM 12s. "wdoro" sudah
    // di-handle lokal via typo (findBestGazetteerMatch) sebelum sampai sini.
    const singleToks = normalizedForCheck.split(/\s+/).filter(Boolean);
    if (singleToks.length === 1) {
      const tok = singleToks[0].toLowerCase();
      if (tok.length >= 4 && tok.length <= 12 && !hasStreetAddressDetail(locationText) && !hasResolvableSpecificity(locationText)) {
        return null;
      }
    }

    try {
      const systemPrompt = `Anda adalah asisten geocoding untuk area Sidoarjo dan Surabaya, Jawa Timur, Indonesia.
Tugas: Identifikasi nama kelurahan/desa, kecamatan, dan kota/kabupaten dari teks lokasi atau nama jalan yang diberikan.

CONTOH:
- "jl kyai husein no 57, sedati, sidoarjo" → kelurahan: "Pabean", kecamatan: "Sedati", kota: "Kabupaten Sidoarjo"
- "banjarmukti residence sidoarjo" → kelurahan: "Banjarkemantren", kecamatan: "Buduran", kota: "Kabupaten Sidoarjo"
- "perumahan banjar mukti residence" → kelurahan: "Banjarkemantren", kecamatan: "Buduran", kota: "Kabupaten Sidoarjo"
- "safira garden sidoarjo" → kelurahan: "Sepande", kecamatan: "Candi", kota: "Kabupaten Sidoarjo"
- "citragarden sidoarjo" → kelurahan: "Entalsewu", kecamatan: "Buduran", kota: "Kabupaten Sidoarjo"
- "puri surya jaya gedangan" → kelurahan: "Ketajen", kecamatan: "Gedangan", kota: "Kabupaten Sidoarjo"
- "rumdis tni al wonosari a132" → kelurahan: "Bulakbanteng", kecamatan: "Kenjeran", kota: "Kota Surabaya"
- "komplek tni al wonosari" → kelurahan: "Bulakbanteng", kecamatan: "Kenjeran", kota: "Kota Surabaya"
- "lanudal juanda" → kelurahan: "Semambung", kecamatan: "Gedangan", kota: "Kabupaten Sidoarjo"
- "brebek waru" → kelurahan: "Berbek", kecamatan: "Waru", kota: "Kabupaten Sidoarjo"
- "apartemen anderson (diatasnya pakuwon mall sby barat)" → kelurahan: "Babatan", kecamatan: "Wiyung", kota: "Kota Surabaya"
- "pakuwon mall surabaya barat" → kelurahan: "Babatan", kecamatan: "Wiyung", kota: "Kota Surabaya"
- "apartemen orchard / tanglin pakuwon mall" → kelurahan: "Babatan", kecamatan: "Wiyung", kota: "Kota Surabaya"
- "ciputra world surabaya" → kelurahan: "Gunung Sari", kecamatan: "Dukuh Pakis", kota: "Kota Surabaya"
- "royal plaza surabaya" → kelurahan: "Wonokromo", kecamatan: "Wonokromo", kota: "Kota Surabaya"
- "tunjungan plaza surabaya" → kelurahan: "Kedungdoro", kecamatan: "Tegalsari", kota: "Kota Surabaya"
- "galaxy mall surabaya" → kelurahan: "Mulyorejo", kecamatan: "Mulyorejo", kota: "Kota Surabaya"
- "jl raya wadungasri no 12 waru" → kelurahan: "Wadungasri", kecamatan: "Waru", kota: "Kabupaten Sidoarjo"
- "kutisari indah surabaya" → kelurahan: "Kutisari", kecamatan: "Tenggilis Mejoyo", kota: "Kota Surabaya"
- "perumahan rewwin" → kelurahan: "Wedoro", kecamatan: "Waru", kota: "Kabupaten Sidoarjo"
- "pondok candra" → kelurahan: "Tambaksumur", kecamatan: "Waru", kota: "Kabupaten Sidoarjo"

ATURAN:
- Hanya return JSON, tanpa penjelasan tambahan
- Jika lokasi tidak dikenali atau terlalu vagu, return null untuk semua field
- Fokus pada area Sidoarjo dan Surabaya saja
- Nama kelurahan harus nama resmi dari data administrasi, bukan nama dusun/RT

PENTING: Anda WAJIB mengakhiri jawaban dengan blok JSON final berikut (boleh berisi null),
walaupun Anda melakukan reasoning internal terlebih dahulu — JSON final harus lengkap.

KONTEKS LOKASI SAAT INI:
${
  cityScope
    ? `Customer EKSPLISIT menyebut kota: "${cityScope}". Nama kelurahan/kecamatan yang Anda hasilkan WAJIB berasal dari kota tersebut — jangan pernah mengarahkan ke kota lain bila kota jelas disebut.`
    : 'Customer TIDAK menyebut kota secara eksplisit. Berikan tebakan terbaik secara lokal (Sidoarjo/Surabaya).'
}

OUTPUT JSON:
{
  "kelurahan": "nama kelurahan atau null",
  "kecamatan": "nama kecamatan atau null",
  "kota": "nama kota/kabupaten atau null"
}`;

      const startedAt = Date.now();
      let callResult: Awaited<ReturnType<typeof callChatCompletionsWithFallback>>;
      try {
        callResult = await measure('LLM_GEOCODE_API_CALL', () =>
          callChatCompletionsWithFallback({
            baseUrl,
            apiKey,
            model,
            fallbackModel: getFallbackModel(),
            timeoutMs: Number(process.env.LLM_TIMEOUT_GEOCODE_MS || process.env.LLM_TIMEOUT_NLU_MS || 8000),
            payload: {
              temperature: 0.1,
              max_tokens: 512,
              response_format: { type: 'json_object' },
              messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: `Lokasi: "${locationText}"` },
              ],
            },
          })
        );
      } catch (err: any) {
        try {
          const { auditLlmCall } = await import('../llm/../llm/model-fallback').then(() => import('../../utils/llm-audit-buffer'));
          auditLlmCall({
            customer_phone: 'geocode-audit',
            task_type: 'GEOCODE_RESOLVER',
            model_name: model,
            baseUrl,
            startedAt,
            error: err,
          });
        } catch (_scErr4) {
          logBestEffortError('geocoding.best_effort', _scErr4);
        }
        throw err;
      }

      const responseData = callResult.data;
      try {
        const { auditLlmCall } = await import('../../utils/llm-audit-buffer');
        auditLlmCall({
          customer_phone: 'geocode-audit',
          task_type: 'GEOCODE_RESOLVER',
          model_name: callResult.model,
          baseUrl: callResult.baseUrl,
          startedAt,
          usage: responseData?.usage,
        });
      } catch (_scErr3) {
        logBestEffortError('geocoding.best_effort', _scErr3);
      }

      let content = responseData?.choices?.[0]?.message?.content?.trim();
      const reasoning = responseData?.choices?.[0]?.message?.reasoning_content || '';

      if (reasoning) {
        console.log(`\n[LLM REASONING (GEOCODE)]:\n${reasoning}\n`);
      }
      
      // Handle DeepSeek reasoning models: content kosong, jawaban di reasoning_content
      if (!content && reasoning) {
        // Coba extract JSON dari reasoning content
        const jsonMatch = reasoning.match(/\{[\s\S]*?"kelurahan"[\s\S]*?\}/);
        if (jsonMatch) {
          content = jsonMatch[0];
          console.log(`[LLM GEOCODE] Extracted JSON from reasoning_content`);
        }
      }

      if (!content) {
        return null;
      }

      // Bersihkan teks dari markdown code block (seperti ```json ... ```) agar tidak merusak JSON.parse
      content = content.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();

      const parsed = JSON.parse(content);
      if (!parsed.kelurahan && !parsed.kecamatan) {
        return null;
      }

      // F-07: tolak tebakan LLM yang tak punya irisan dengan teks asli (mis. Wonokromo untuk wdoro)
      {
        const locLower = locationText.toLowerCase();
        const kelLower = (parsed.kelurahan || '').toLowerCase().trim();
        const kecLower = (parsed.kecamatan || '').toLowerCase().trim();
        const hasOverlap = (s: string): boolean => {
          if (!s) return false;
          if (locLower.includes(s)) return true;
          if (s.length >= 5) {
            const toks = locLower.split(/[^a-z0-9]+/).filter((t: string) => t.length >= 4);
            for (const tok of toks) {
              if (isTypoAtMostOne(tok, s)) return true;
            }
          }
          return false;
        };
        if (kelLower && kecLower) {
          if (!hasOverlap(kelLower) && !hasOverlap(kecLower)) return null;
        } else if (kelLower) {
          if (!hasOverlap(kelLower)) return null;
        } else if (kecLower) {
          if (!hasOverlap(kecLower)) return null;
        }
      }

      console.log(`[LLM GEOCODE] Resolved "${locationText}" → ${JSON.stringify(parsed)}`);

      // Cross-check ke gazetteer untuk ambil koordinat
      const gazetteerResult = this.crossCheckGazetteer(parsed.kelurahan, parsed.kecamatan, parsed.kota, cityScope, false, locationText);
      if (gazetteerResult) {
        gazetteerResult.isLlmResolved = true;
      }
      return gazetteerResult;
    } catch (error: any) {
      console.warn(`[LLM GEOCODE ERROR] Failed to resolve "${locationText}":`, error.message);
      return null;
    }
  }

  /**
   * Cross-check hasil LLM ke gazetteer untuk ambil koordinat.
   */
  private crossCheckGazetteer(
    kelurahan?: string | null,
    kecamatan?: string | null,
    kota?: string | null,
    cityScope?: string | null,
    authoritative = false,
    originalLocationText?: string
  ): ResolvedLocation | null {
    try {
      const data = getGazetteerData();
      if (data.length === 0) return null;

      // Cari berdasarkan kelurahan + kecamatan
      if (kelurahan) {
        const kelLower = kelurahan.toLowerCase().trim();
        const kelNorm = kelLower.replace(/\s+/g, '');
        const matches = data.filter((d: any) => {
          const dKel = d.Kelurahan_Desa.toLowerCase().trim();
          return dKel === kelLower || dKel.replace(/\s+/g, '') === kelNorm;
        });

        // Kota eksplisit dari LLM = otoritas pemutus sebelum fallback kecamatan.
        // Jika kota tidak ada, gunakan cityScope (dari extractCityScope) sebagai filter.
        const effectiveKota = kota || cityScope;
        if (effectiveKota) {
          const kotaLower = effectiveKota.toLowerCase();
          const kotaMatches = matches.filter((m: any) => (m.Kabupaten_Kota || '').toLowerCase() === kotaLower);
          if (kotaMatches.length > 0) {
            matches.splice(0, matches.length, ...kotaMatches);
          } else if (matches.length > 0 && !authoritative) {
            // Kota disebut tapi tidak cocok dengan hasil -> ambiguity, jangan return precise
            return {
              isPrecise: false,
              ambiguityResults: matches,
              matchedSpan: kelurahan,
            };
          }
        }

        if (matches.length === 1) {
          const match = matches[0];
          // Dual-admin check: kelurahan name == kecamatan name (e.g., Wonocolo)
          // If so, and the kecamatan has multiple kelurahan, return ambiguity instead of precise
          const isDualAdmin = match.Kelurahan_Desa.toLowerCase().trim() === match.Kecamatan.toLowerCase().trim();
          if (isDualAdmin && !authoritative) {
            const subdistricts = data.filter((d: any) => d.Kecamatan === match.Kecamatan && d.Kabupaten_Kota === match.Kabupaten_Kota);
            if (subdistricts.length > 1) {
              return {
                isPrecise: false,
                ambiguityResults: subdistricts,
                matchedSpan: kelurahan,
              };
            }
          }
          const coords = match.Koordinat.split(',');
          return {
            isPrecise: true,
            kelurahan: match.Kelurahan_Desa,
            kecamatan: match.Kecamatan,
            kota: match.Kabupaten_Kota,
            lat: parseFloat(coords[0].trim()),
            lng: parseFloat(coords[1].trim()),
            formattedAddress: `${match.Kelurahan_Desa}, ${match.Kecamatan}, ${match.Kabupaten_Kota}`,
            zipcode: match.Kode_Pos,
          };
        }

        // Ambiguitas: ada beberapa kelurahan dengan nama sama
        if (matches.length > 1 && kecamatan) {
          const kecLower = kecamatan.toLowerCase().trim();
          const kecNorm = kecLower.replace(/\s+/g, '');
          const exact = matches.find((m: any) => {
            const dKec = m.Kecamatan.toLowerCase().trim();
            return dKec === kecLower || dKec.replace(/\s+/g, '') === kecNorm;
          });
          if (exact) {
            const coords = exact.Koordinat.split(',');
            return {
              isPrecise: true,
              kelurahan: exact.Kelurahan_Desa,
              kecamatan: exact.Kecamatan,
              kota: exact.Kabupaten_Kota,
              lat: parseFloat(coords[0].trim()),
              lng: parseFloat(coords[1].trim()),
              formattedAddress: `${exact.Kelurahan_Desa}, ${exact.Kecamatan}, ${exact.Kabupaten_Kota}`,
              zipcode: exact.Kode_Pos,
            };
          }
        }
      }

      // Fallback: cari berdasarkan kecamatan saja — isPrecise false TANPA koordinat (kontrak tipe)
      if (kecamatan) {
        const kecLower = kecamatan.toLowerCase().trim();
        // Guard anti-halusinasi (insiden Demak 2026-10-03): bila kelurahan inferensi
        // TIDAK eksis di gazetteer, DILARANG blind-fallback ke kecamatan tebakan LLM
        // yang tidak pernah disebut customer. Contoh: "Daerah Demak surabaya" →
        // LLM menebak kelurahan "Demak" + kecamatan "Semampir" (keduanya fiktif dari
        // input) → tanpa guard, bot mengklaim "area Kecamatan Semampir". Guard hanya
        // berlaku pada jalur inferensi (authoritative=false), bukan lookup kamus.
        if (!authoritative && originalLocationText) {
          const locTokens = originalLocationText
            .toLowerCase()
            .split(/[^a-z0-9]+/)
            .filter(Boolean);
          const kecWords = kecLower.split(/\s+/).filter(Boolean);
          const allKecWordsMentioned = kecWords.length > 0 && kecWords.every((w) => {
            if (w.length <= 2) return locTokens.includes(w);
            return locTokens.includes(w) || locTokens.some((t) => isTypoAtMostOne(t, w));
          });
          const kecPhraseMentioned = kecLower.includes(' ')
            && ` ${locTokens.join(' ')} `.includes(` ${kecLower} `);
          if (!allKecWordsMentioned && !kecPhraseMentioned) {
            console.log(`[LLM GEOCODE] Cross-check guard: kelurahan "${kelurahan}" tak ada di gazetteer & kecamatan "${kecamatan}" TIDAK disebut customer di "${originalLocationText}" → tolak halusinasi`);
            return null;
          }
        }
        // Respect cityScope/kota if provided
        const effectiveKota = kota || cityScope;
        let matches = data.filter((d: any) => d.Kecamatan.toLowerCase() === kecLower);
        if (effectiveKota) {
          const kotaLower = effectiveKota.toLowerCase();
          matches = matches.filter((m: any) => (m.Kabupaten_Kota || '').toLowerCase() === kotaLower);
        }
        if (matches.length > 0) {
          return {
            isPrecise: false,
            kecamatan: matches[0].Kecamatan,
            kota: matches[0].Kabupaten_Kota,
            formattedAddress: `${matches[0].Kecamatan}, ${matches[0].Kabupaten_Kota}`,
            ambiguityResults: matches.length > 1 ? matches : undefined,
          };
        }
      }

      console.log(`[LLM GEOCODE] Cross-check: "${kelurahan}" not found in gazetteer`);
      return null;
    } catch (e) {
      console.error('[LLM GEOCODE CROSS-CHECK ERROR]', e);
      return null;
    }
  }
}

export const geocodingService = new GeocodingService();
