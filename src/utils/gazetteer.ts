import fs from 'fs';
import path from 'path';
import { resolveArteryCorridor } from '../config/landmarks';
import {
  normalizeToponymAbbreviations,
  normalizeCompoundToponym,
  buildCompoundToponymMap,
  extractCityScope,
  getCanonicalCities,
} from './toponym-normalizer';
import { isTypoAtMostOne, GEO_TOKEN_SKIPLIST } from './typo-match';
import { setNameSanitizerDistrictLexicon } from './name-sanitizer';
import { escapeRegex } from './regex-escape';

export { escapeRegex };

export interface GazetteerRow {
  Kabupaten_Kota: string;
  Kecamatan: string;
  Kelurahan_Desa: string;
  Kode_Pos: string;
  Koordinat: string;
}

// ---------------------------------------------------------------------------
// Single Source of Truth — lazy single-load + indexes built once
// ---------------------------------------------------------------------------
let initialized = false;
let rawDataCache: GazetteerRow[] | null = null;

let cachedGazetteerAreas: Map<string, string> | null = null;
let cachedPrefixIndex: Map<string, string[]> | null = null;
let cachedKecamatanNames: string[] | null = null;
let cachedKecamatanEntries: Array<{ lower: string; orig: string }> | null = null;
let cachedCanonicalCities: string[] = [];
let cachedCompoundToponymMap: Map<string, string> = new Map();
let cachedCrossCityDuplicateSet: Set<string> | null = null;

// For O(1) coordinate lookups
let coordByKelLower = new Map<string, { lat: number; lng: number; row: GazetteerRow }>();
let coordByKecLower = new Map<string, { lat: number; lng: number; row: GazetteerRow }>();
let coordByKelKecKey = new Map<string, { lat: number; lng: number; row: GazetteerRow }>(); // "kel|kec"
let sortedByKelLengthDesc: GazetteerRow[] = [];
let sortedByKecLengthDesc: GazetteerRow[] = [];

function getCandidates(): string[] {
  return [
    path.join(process.cwd(), 'src', 'config', 'surabaya_sidoarjo_subdistricts.json'),
    path.join(process.cwd(), 'dist', 'config', 'surabaya_sidoarjo_subdistricts.json'),
    path.resolve(__dirname, '../config/surabaya_sidoarjo_subdistricts.json'),
    path.resolve(__dirname, '../../src/config/surabaya_sidoarjo_subdistricts.json'),
    path.resolve(__dirname, '../../../src/config/surabaya_sidoarjo_subdistricts.json'),
  ];
}

function loadRawDataInternal(): GazetteerRow[] {
  if (rawDataCache) return rawDataCache;
  for (const c of getCandidates()) {
    if (fs.existsSync(c)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(c, 'utf-8')) as GazetteerRow[];
        rawDataCache = parsed;
        return parsed;
      } catch (_) {
        continue;
      }
    }
  }
  rawDataCache = [];
  return rawDataCache;
}

function parseKoordinat(koordinat: string): { lat: number; lng: number } | null {
  if (!koordinat) return null;
  const parts = koordinat.split(',');
  if (parts.length < 2) return null;
  const lat = parseFloat(parts[0].trim());
  const lng = parseFloat(parts[1].trim());
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng };
}

function ensureInit(): void {
  if (initialized) return;
  const data = loadRawDataInternal();

  // Build areas map (kelurahan + kecamatan)
  const areaMap = new Map<string, string>();
  const seenKec = new Map<string, string>(); // lower -> orig
  const kelList: GazetteerRow[] = [];
  const kecDedupSet = new Set<string>();

  for (const item of data) {
    if (item.Kelurahan_Desa) {
      const raw = item.Kelurahan_Desa.trim();
      const lower = raw.toLowerCase();
      if (lower.length >= 3 && !['surabaya', 'sidoarjo', 'desa', 'kota'].includes(lower)) {
        if (!areaMap.has(lower)) areaMap.set(lower, raw);
      }
    }
    if (item.Kecamatan) {
      const raw = item.Kecamatan.trim();
      const lower = raw.toLowerCase();
      if (lower.length >= 3 && !['surabaya', 'sidoarjo', 'kota'].includes(lower)) {
        if (!areaMap.has(lower)) areaMap.set(lower, raw);
      }
      if (lower.length >= 3 && !seenKec.has(lower)) {
        seenKec.set(lower, raw);
      }
      if (!kecDedupSet.has(lower)) kecDedupSet.add(lower);
    }
  }
  cachedGazetteerAreas = areaMap;

  // Kanonis kota (data-driven) — dipakai extractCityScope di setiap query.
  cachedCanonicalCities = getCanonicalCities(rawDataCache || []);

  // Toponimi majemuk (data-driven): "tambak oso" -> "Tambakoso".
  cachedCompoundToponymMap = buildCompoundToponymMap(data);

  // Injeksi leksikon distrik data-driven ke name-sanitizer (single source:
  // dataset). Mencakup nama kanonis + varian spasi majemuk, agar dedup nama
  // kontak ganda ("Gisik Cemandi Gisik Cemandi") bekerja tanpa daftar hafalan.
  setNameSanitizerDistrictLexicon([
    ...areaMap.keys(),
    ...cachedCompoundToponymMap.keys(),
  ]);

  // Build kecamatan names / entries
  cachedKecamatanNames = Array.from(seenKec.values());
  cachedKecamatanEntries = Array.from(seenKec.entries()).map(([lower, orig]) => ({ lower, orig }));

  // Build prefix index
  const prefixMap = new Map<string, string[]>();
  const seenPrefix = new Map<string, Set<string>>();
  for (const item of data) {
    const kelurahan = (item.Kelurahan_Desa || '').trim();
    const words = kelurahan.split(/\s+/);
    if (words.length >= 2) {
      const prefix = words[0].toLowerCase();
      if (prefix.length < 3 || ['desa', 'kelurahan', 'kota', 'kabupaten'].includes(prefix)) continue;
      if (!seenPrefix.has(prefix)) seenPrefix.set(prefix, new Set());
      seenPrefix.get(prefix)!.add(kelurahan);
    }
  }
  for (const [prefix, kelSet] of seenPrefix.entries()) {
    const list = Array.from(kelSet);
    if (list.length >= 1) prefixMap.set(prefix, list);
  }
  cachedPrefixIndex = prefixMap;

  // Build coordinate indexes (O(1) maps + sorted lists for substring scan)
  coordByKelLower = new Map();
  coordByKecLower = new Map();
  coordByKelKecKey = new Map();
  for (const row of data) {
    const coord = parseKoordinat(row.Koordinat || '');
    if (!coord) continue;
    const kelLower = (row.Kelurahan_Desa || '').trim().toLowerCase();
    const kecLower = (row.Kecamatan || '').trim().toLowerCase();
    if (kelLower && !coordByKelLower.has(kelLower)) {
      coordByKelLower.set(kelLower, { lat: coord.lat, lng: coord.lng, row });
    }
    if (kecLower && !coordByKecLower.has(kecLower)) {
      coordByKecLower.set(kecLower, { lat: coord.lat, lng: coord.lng, row });
    }
    if (kelLower && kecLower) {
      const key = `${kelLower}|${kecLower}`;
      if (!coordByKelKecKey.has(key)) coordByKelKecKey.set(key, { lat: coord.lat, lng: coord.lng, row });
    }
  }
  // Sorted lists longest first for substring matching (e.g., "sawotratap" before "waru")
  sortedByKelLengthDesc = [...data].sort((a, b) => (b.Kelurahan_Desa || '').length - (a.Kelurahan_Desa || '').length);
  sortedByKecLengthDesc = [...data].sort((a, b) => (b.Kecamatan || '').length - (a.Kecamatan || '').length);

  // Himpunan nama duplikat lintas kota (data-driven dari dataset, tanpa hardcode literal).
  const nameToCities = new Map<string, Set<string>>();
  for (const row of data) {
    const city = (row.Kabupaten_Kota || '').trim();
    if (!city) continue;
    for (const field of [row.Kelurahan_Desa, row.Kecamatan]) {
      if (!field) continue;
      const name = field.trim().toLowerCase();
      if (name.length < 3 || ['desa', 'kelurahan', 'kecamatan', 'kabupaten', 'kota'].includes(name)) continue;
      if (!nameToCities.has(name)) nameToCities.set(name, new Set());
      nameToCities.get(name)!.add(city);
    }
  }
  const crossCityDups = new Set<string>();
  for (const [name, cities] of nameToCities.entries()) {
    if (cities.size > 1) {
      crossCityDups.add(name);
    }
  }
  cachedCrossCityDuplicateSet = crossCityDups;

  initialized = true;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Raw dataset — cached, no redundant JSON I/O */
export function getGazetteerData(): GazetteerRow[] {
  ensureInit();
  return rawDataCache || [];
}

export function getGazetteerAreas(): Map<string, string> {
  ensureInit();
  return cachedGazetteerAreas!;
}

/** Nama kota kanonis unik dari dataset (cache sekali boot) — untuk city scope. */
export function getGazetteerCanonicalCities(): string[] {
  ensureInit();
  return [...cachedCanonicalCities];
}

/**
  * Helper data-driven untuk mengecek apakah suatu nama wilayah (kelurahan/kecamatan)
  * muncul di lebih dari 1 Kabupaten/Kota dalam dataset (mis. Wonocolo, Krembangan, Semampir).
  */
export function isCrossCityDuplicate(name: string): boolean {
  ensureInit();
  if (!name || !cachedCrossCityDuplicateSet) return false;
  return cachedCrossCityDuplicateSet.has(name.trim().toLowerCase());
}

/**
 * Homonym Safety Gate (fondasional, berbasis DATASET — bukan hafalan kalimat):
 * True bila sebuah hasil gazetteer HANYA selevel 'kecamatan' DAN nama
 * kecamatannya sekadar HOMONIM nama kota resmi (mis. kecamatan "Sidoarjo" ⊂
 * kota "Kabupaten Sidoarjo"; kecamatan "Surabaya" ⊂ "Kota Surabaya").
 *
 * Artinya customer hanya menyebut KOTA LUAS, BUKAN kecamatan tersebut. Sentroid
 * desa-pertama (mis. Suko untuk kecamatan Sidoarjo) DILARANG dikunci sebagai
 * lokasi. Satu sumber untuk SEMUA seam tulis (reservation-lifecycle, tool
 * calculate_delivery, google-contacts) agar tidak ada aturan bercabang.
 */
export function isCityHomonymKecamatan(hit: {
  kecamatan?: string | null;
  matchedLevel?: 'kelurahan' | 'kecamatan';
} | null): boolean {
  if (!hit || hit.matchedLevel !== 'kecamatan') return false;
  const kecCore = (hit.kecamatan || '').trim().toLowerCase();
  if (!kecCore) return false;
  for (const city of getGazetteerCanonicalCities()) {
    const cityCore = String(city)
      .toLowerCase()
      .replace(/^(kabupaten|kota|kab\.?|kotamadya)\s+/i, '')
      .trim();
    if (cityCore && (cityCore === kecCore || cityCore.includes(kecCore) || kecCore.includes(cityCore))) {
      return true;
    }
  }
  return false;
}

/**
 * Prefix auto-index: untuk kelurahan 2 kata (misal "Manukan Kulon"),
 * index kata pertamanya ("manukan") → daftar kelurahan lengkap yang berbagi prefix sama.
 */
export function getGazetteerPrefixIndex(): Map<string, string[]> {
  ensureInit();
  return cachedPrefixIndex!;
}

/**
 * Cek apakah sebuah kata tunggal adalah prefix colloquial untuk kelurahan di SBY/SDA.
 */
export function resolvePrefixMatches(singleWord: string): string[] | null {
  const prefixIndex = getGazetteerPrefixIndex();
  const lower = singleWord.toLowerCase().trim();
  const exact = prefixIndex.get(lower);
  if (exact) return exact;
  for (const [prefix, list] of prefixIndex.entries()) {
    if (prefix.length >= 4 && lower.startsWith(prefix) && lower.length >= prefix.length + 2) {
      return list;
    }
  }
  const aliasMap: Record<string, string> = {
    'jemursari': 'jemur',
    'jemur sari': 'jemur',
  };
  const alias = aliasMap[lower];
  if (alias) {
    const aliased = prefixIndex.get(alias);
    if (aliased) return aliased;
  }
  return null;
}

/** Daftar nama kecamatan unik (raw casing) */
export function getGazetteerKecamatanNames(): string[] {
  ensureInit();
  return cachedKecamatanNames ? [...cachedKecamatanNames] : [];
}

/** Daftar kecamatan sebagai { lower, orig } untuk matching toleran-typo */
export function getGazetteerKecamatanEntries(): Array<{ lower: string; orig: string }> {
  ensureInit();
  return cachedKecamatanEntries ? [...cachedKecamatanEntries] : [];
}

/**
 * O(1) / indexed coordinate lookup.
 * - Exact kelurahan lower → hit
 * - Exact kecamatan lower → hit
 * - Substring scan longest-first (kelurahan then kecamatan)
 * Returns lat/lng + row metadata, or null.
 */
export interface GazetteerCoordinateHit {
  lat: number;
  lng: number;
  kelurahan: string;
  kecamatan: string;
  kota: string;
  zipcode: string;
  /**
   * #161a: level pencocokan deterministik. 'kelurahan' = customer menyebut
   * kelurahan/desa secara eksplisit; 'kecamatan' = fallback sentroid kecamatan
   * (nama desa pada `kelurahan` adalah baris pertama dataset, BUKAN sebutan
   * customer). Konsumen WAJIB memakai flag ini, bukan menebak dari nama.
   */
  matchedLevel: 'kelurahan' | 'kecamatan';
}

export function getGazetteerCoordinates(query: string): GazetteerCoordinateHit | null {
  ensureInit();
  if (!query) return null;
  const qNorm = normalizeCompoundToponym(
    normalizeToponymAbbreviations(query).replace(/\s+/g, ' ').trim(),
    cachedCompoundToponymMap
  );
  const cityScope = extractCityScope(qNorm, getGazetteerCanonicalCities());
  if (!qNorm) return null;

  // Koridor arteri (Plan 6 FASE 3, Issue #21): nama jalan populer tanpa "Jl."
  // langsung terpetakan ke kelurahan induk — tanpa menodong customer.
  // Koordinat tetap dari dataset (single source); rantai fallback:
  // kelurahan koridor → kecamatan koridor → logika eksisting di bawah.
  const corridor = resolveArteryCorridor(qNorm);
  if (corridor) {
    // Guard homonim (fondasional): bila customer menyebut kecamatan LAIN yang
    // ada di dataset, JANGAN short-circuit ke koridor — serahkan ke ranked scan
    // yang sadar-kecamatan (mis. "tropodo krian" ≠ Tropodo/Waru; "pondok candra
    // waru" tetap sah). Berbasis STATE (nama kecamatan dataset), bukan hafalan.
    const mentionedOtherKec = getGazetteerKecamatanEntries().some(
      (e) => e.lower !== corridor.kecamatan.toLowerCase() && boundedMatchIndex(qNorm, e.lower) !== null
    );
    if (!mentionedOtherKec) {
      const kelHit = coordByKelLower.get(corridor.kelurahan.toLowerCase());
      if (kelHit) {
        return { lat: kelHit.lat, lng: kelHit.lng, kelurahan: kelHit.row.Kelurahan_Desa, kecamatan: kelHit.row.Kecamatan, kota: kelHit.row.Kabupaten_Kota, zipcode: kelHit.row.Kode_Pos, matchedLevel: 'kelurahan' };
      }
      const kecHit = coordByKecLower.get(corridor.kecamatan.toLowerCase());
      if (kecHit) {
        return { lat: kecHit.lat, lng: kecHit.lng, kelurahan: kecHit.row.Kelurahan_Desa, kecamatan: kecHit.row.Kecamatan, kota: kecHit.row.Kabupaten_Kota, zipcode: kecHit.row.Kode_Pos, matchedLevel: 'kecamatan' };
      }
    }
  }

  // Fast exact map lookups (O(1)) — city-aware: bila query menyebut kota dan
  // exact-hit bertentangan kota, atau nama merupakan duplikat lintas kota tanpa city scope,
  // biarkan ranked scan menentukannya (jangan short-circuit).
  const isCrossDup = isCrossCityDuplicate(qNorm);
  const exactKel = coordByKelLower.get(qNorm);
  if (exactKel && (!isCrossDup || cityScope != null)) {
    if (!cityScope || exactKel.row.Kabupaten_Kota === cityScope) {
      return { lat: exactKel.lat, lng: exactKel.lng, kelurahan: exactKel.row.Kelurahan_Desa, kecamatan: exactKel.row.Kecamatan, kota: exactKel.row.Kabupaten_Kota, zipcode: exactKel.row.Kode_Pos, matchedLevel: 'kelurahan' };
    }
  }
  const exactKec = coordByKecLower.get(qNorm);
  if (exactKec && (!isCrossDup || cityScope != null)) {
    if (!cityScope || exactKec.row.Kabupaten_Kota === cityScope) {
      return { lat: exactKec.lat, lng: exactKec.lng, kelurahan: exactKec.row.Kelurahan_Desa, kecamatan: exactKec.row.Kecamatan, kota: exactKec.row.Kabupaten_Kota, zipcode: exactKec.row.Kode_Pos, matchedLevel: 'kecamatan' };
    }
  }

  return rankedGazetteerScan(qNorm, cityScope);
}

/**
 * Thin zipcode delegate — resolves via central data so resolver can delegate.
 * For full 3-layer logic use gazetteer-zipcode-resolver.ts (which itself now delegates to this dataset).
 */
export function getGazetteerZipcode(query: string): string | null {
  const hit = getGazetteerCoordinates(query);
  return hit ? hit.zipcode : null;
}

// ---------------------------------------------------------------------------
// Ranked phrase-hit scan (Fondasional: city scope + anti-subtoken hijack)
// ---------------------------------------------------------------------------
interface PhraseCandidate {
  row: GazetteerRow;
  level: 'kelurahan' | 'kecamatan';
  phrase: string;
  start: number;
  end: number;
}

const BOUNDED_REGEX_CACHE = new Map<string, RegExp>();
function getBoundedRegex(phrase: string): RegExp {
  let re = BOUNDED_REGEX_CACHE.get(phrase);
  if (!re) {
    re = new RegExp(`\\b${escapeRegex(phrase)}\\b`);
    if (BOUNDED_REGEX_CACHE.size < 2000) {
      BOUNDED_REGEX_CACHE.set(phrase, re);
    }
  }
  return re;
}

function boundedMatchIndex(qNorm: string, phrase: string): { start: number; end: number } | null {
  const re = getBoundedRegex(phrase);
  const m = re.exec(qNorm);
  if (!m) return null;
  return { start: m.index, end: m.index + phrase.length };
}

function wordCount(s: string): number {
  return s.split(/\s+/).filter(Boolean).length;
}

/**
 * Pencocokan frase berbatas kata (word boundary) + partisi scope kota +
 * anti-subtoken hijack generik + ranking deterministik.
 * - Anti-subtoken hijack: tolak kelurahan 1 kata yang span-nya tertutup penuh
 *   oleh frasa kandidat lebih panjang (misal "kupang" ⊂ frasa majemuk) —
 *   generik, tanpa daftar token.
 * - City scope: bila query menyebut kota, entri kota lain DIDISKUALIFIKASI.
 * - Ranking: jumlah kata desc → kecamatan-cocok-yang-disebut desc → panjang
 *   frase desc → kelurahan > kecamatan.
 */
function rankedGazetteerScan(
  qNorm: string,
  cityScope: string | null
): GazetteerCoordinateHit | null {
  const rows = rawDataCache || [];
  const candidates: PhraseCandidate[] = [];
  const alreadyMatchedPhrases = new Set<string>();

  for (const row of rows) {
    const kec = (row.Kecamatan || '').toLowerCase().trim();
    if (kec && kec.length >= 3) {
      const km = boundedMatchIndex(qNorm, kec);
      if (km) {
        candidates.push({ row, level: 'kecamatan', phrase: kec, start: km.start, end: km.end });
        alreadyMatchedPhrases.add(`kec:${kec}`);
      }
    }
    const kel = (row.Kelurahan_Desa || '').toLowerCase().trim();
    if (kel && kel.length >= 3 && kel !== kec && !['surabaya', 'sidoarjo', 'gresik', 'desa', 'kota', 'kabupaten'].includes(kel)) {
      const km = boundedMatchIndex(qNorm, kel);
      if (km) {
        candidates.push({ row, level: 'kelurahan', phrase: kel, start: km.start, end: km.end });
        alreadyMatchedPhrases.add(`kel:${kel}`);
      }
    }
  }

  // Fase 2: fallback typo generik 1-edit untuk kelurahan/kecamatan single-word (tanpa hardcode desa)
  // Contoh: 'damarsih' (typo) → 'damarsi'. Hanya token ≥4 huruf, bukan skiplist, dan tidak sudah exact-match.
  if (qNorm && qNorm.length >= 3) {
    const qTokens = qNorm
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 4 && !GEO_TOKEN_SKIPLIST.has(t));
    if (qTokens.length > 0) {
      const findTypoIndex = (phraseLower: string): { start: number; end: number } | null => {
        if (phraseLower.includes(' ') || phraseLower.length < 4) return null;
        for (const tok of qTokens) {
          if (isTypoAtMostOne(tok, phraseLower)) {
            // cari posisi token di qNorm (first occurrence)
            const idx = qNorm.toLowerCase().indexOf(tok);
            if (idx !== -1) return { start: idx, end: idx + tok.length };
          }
        }
        return null;
      };
      for (const row of rows) {
        const kec = (row.Kecamatan || '').toLowerCase().trim();
        if (kec && kec.length >= 4 && !alreadyMatchedPhrases.has(`kec:${kec}`)) {
          const typoIdx = findTypoIndex(kec);
          if (typoIdx) {
            candidates.push({ row, level: 'kecamatan', phrase: kec, start: typoIdx.start, end: typoIdx.end });
            alreadyMatchedPhrases.add(`kec:${kec}`);
          }
        }
        const kel = (row.Kelurahan_Desa || '').toLowerCase().trim();
        if (kel && kel.length >= 4 && kel !== kec && !['surabaya', 'sidoarjo', 'gresik', 'desa', 'kota', 'kabupaten'].includes(kel) && !alreadyMatchedPhrases.has(`kel:${kel}`)) {
          const typoIdx = findTypoIndex(kel);
          if (typoIdx) {
            candidates.push({ row, level: 'kelurahan', phrase: kel, start: typoIdx.start, end: typoIdx.end });
            alreadyMatchedPhrases.add(`kel:${kel}`);
          }
        }
      }
    }
  }

  if (candidates.length === 0) return null;

  // Coverage guard (generic): tolak kelurahan 1 kata yang tertutup frasa lebih panjang.
  const kept = candidates.filter((c) => {
    if (c.level !== 'kelurahan' || c.phrase.includes(' ')) return true;
    return !candidates.some((o) => o.phrase.length > c.phrase.length && o.start <= c.start && o.end >= c.end);
  });
  if (kept.length === 0) return null;

  // Partisi scope kota.
  const scoped = cityScope ? kept.filter((c) => c.row.Kabupaten_Kota === cityScope) : kept;
  if (cityScope && scoped.length === 0) return null;

  // Anti-homonim hijacking: token kota ("sidoarjo"/"gresik") jangan kalahkan distrik spesifik karena panjang karakter.
  // cityBaseTokens data-driven dari dataset (tanpa hardcode).
  const canonicalCities = getGazetteerCanonicalCities();
  const cityBaseTokens = new Set(
    canonicalCities.map((c) => c.toLowerCase().replace(/^(kabupaten|kota)\s+/i, '').trim().replace(/[()]/g, '').replace(/\s+/g, ' ').trim())
  );
  const normalizeParen = (s: string): string => s.toLowerCase().replace(/[()]/g, '').replace(/\s+/g, ' ').trim();
  const isSpecificDistrict = (c: PhraseCandidate): boolean => !cityBaseTokens.has(normalizeParen(c.phrase));

  const kecMentioned = (c: PhraseCandidate): boolean => {
    if (!c.row.Kecamatan) return false;
    const kecLower = c.row.Kecamatan.toLowerCase().trim();
    if (c.level === 'kecamatan' && c.phrase === kecLower) return true;
    return boundedMatchIndex(qNorm, kecLower) != null;
  };

  // Anti-homonim lintas kota (data-driven): jika query tanpa scope kota dan mengandung
  // nama yang duplikat di >1 kota dengan kandidat tersebar lintas kota,
  // kandidat dengan kecMentioned diprioritaskan di atas bobot kelurahan > kecamatan.
  const distinctCities = new Set(scoped.map((c) => c.row.Kabupaten_Kota)).size;
  const hasCrossCityDup = scoped.some((c) => isCrossCityDuplicate(c.phrase));
  const isCrossCityAmbiguity = cityScope == null && distinctCities > 1 && hasCrossCityDup;

  const best = scoped.reduce<PhraseCandidate | null>((bestSoFar, c) => {
    if (!bestSoFar) return c;
    const a = isCrossCityAmbiguity
      ? [wordCount(c.phrase), kecMentioned(c) ? 1 : 0, c.level === 'kelurahan' ? 1 : 0, isSpecificDistrict(c) ? 1 : 0, c.phrase.length]
      : [wordCount(c.phrase), c.level === 'kelurahan' ? 1 : 0, isSpecificDistrict(c) ? 1 : 0, kecMentioned(c) ? 1 : 0, c.phrase.length];
    const b = isCrossCityAmbiguity
      ? [wordCount(bestSoFar.phrase), kecMentioned(bestSoFar) ? 1 : 0, bestSoFar.level === 'kelurahan' ? 1 : 0, isSpecificDistrict(bestSoFar) ? 1 : 0, bestSoFar.phrase.length]
      : [wordCount(bestSoFar.phrase), bestSoFar.level === 'kelurahan' ? 1 : 0, isSpecificDistrict(bestSoFar) ? 1 : 0, kecMentioned(bestSoFar) ? 1 : 0, bestSoFar.phrase.length];
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return a[i] > b[i] ? c : bestSoFar;
    }
    return bestSoFar;
  }, null);
  if (!best) return null;

  const coord = parseKoordinat(best.row.Koordinat || '');
  if (!coord) return null;
  return {
    lat: coord.lat,
    lng: coord.lng,
    kelurahan: best.row.Kelurahan_Desa,
    kecamatan: best.row.Kecamatan,
    kota: best.row.Kabupaten_Kota,
    zipcode: best.row.Kode_Pos,
    matchedLevel: best.level,
  };
}

/** Hasil pencocokan spasial terbalik terdekat (reverse geocoding lokal). */
export interface NearestSubdistrictMatch {
  kelurahan: string;
  kecamatan: string;
  kota: string;
  zipcode: string;
  distanceKm: number;
  lat: number;
  lng: number;
  isHintMatched?: boolean;
}

/**
 * Petunjuk wilayah dari profil atau teks customer untuk disambiguasi batas perbatasan.
 */
export interface NearestSubdistrictHint {
  preferredKelurahan?: string | null;
  preferredKecamatan?: string | null;
  addressTextHint?: string | null;
}

/**
 * Toleransi perbatasan (border margin) untuk evaluasi centroid gazetteer:
 * Dalam radius perbatasan (selisih <= BORDER_MARGIN_KM dari centroid terdekat),
 * kandidat yang cocok dengan hint wilayah (teks jalan/kelurahan/kecamatan pelanggan)
 * diprioritaskan di atas centroid tetangga yang hanya menang beberapa ratus meter garis lurus.
 */
export const GAZETTEER_BORDER_MARGIN_KM = 0.5; // 500 meter
export const GAZETTEER_MAX_BORDER_DIST_KM = 4.0; // Maksimal jarak pin ke centroid kandidat

/** Jarak Haversine antar dua titik koordinat (km). */
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371.0;
  const toRad = (d: number): number => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.asin(Math.sqrt(Math.min(1, Math.max(0, a))));
}

/**
 * Reverse geocoding lokal: cari kelurahan/desa terdekat dari koordinat
 * terhadap dataset gazetteer (local-first, tanpa API).
 * Di luar radius operasional (default 35 km) kembalikan null —
 * pemanggil WAJIB meneruskan koordinat murni tanpa mengarang nama wilayah.
 */
export function findNearestSubdistrict(
  lat: number,
  lng: number,
  maxDistanceKm = 35,
  hint?: NearestSubdistrictHint
): NearestSubdistrictMatch | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  ensureInit();
  const data = rawDataCache || [];
  let best: GazetteerRow | null = null;
  let bestLat = 0;
  let bestLng = 0;
  let bestDist = Number.POSITIVE_INFINITY;

  const candidates: Array<{ row: GazetteerRow; lat: number; lng: number; dist: number }> = [];

  for (const row of data) {
    const coord = parseKoordinat(row.Koordinat || '');
    if (!coord) continue;
    const dist = haversineKm(lat, lng, coord.lat, coord.lng);
    if (dist < bestDist) {
      bestDist = dist;
      best = row;
      bestLat = coord.lat;
      bestLng = coord.lng;
    }
    if (dist <= maxDistanceKm) {
      candidates.push({ row, lat: coord.lat, lng: coord.lng, dist });
    }
  }

  if (!best || bestDist > maxDistanceKm) return null;

  // Semantic Anchoring (bila ada hint wilayah):
  // Evaluasi kandidat di perbatasan: selisih jarak ke centroid terdekat <= 0.5 km dan jarak pin <= 4 km.
  if (hint && (hint.preferredKelurahan || hint.preferredKecamatan || hint.addressTextHint)) {
    const normText = (s?: string | null) => String(s ?? '').trim().toLowerCase();
    const prefKel = normText(hint.preferredKelurahan);
    const prefKec = normText(hint.preferredKecamatan);
    const textHint = normText(hint.addressTextHint);

    const borderCandidates = candidates.filter(
      (c) => c.dist <= bestDist + GAZETTEER_BORDER_MARGIN_KM && c.dist <= GAZETTEER_MAX_BORDER_DIST_KM
    );

    if (borderCandidates.length > 0) {
      // Prioritas 1: Kelurahan exact match (dari preferredKelurahan atau disebut utuh di addressTextHint)
      const kelMatch = borderCandidates.find((c) => {
        const kelName = normText(c.row.Kelurahan_Desa);
        if (!kelName || kelName.length < 3) return false;
        if (prefKel && (kelName === prefKel || isTypoAtMostOne(kelName, prefKel))) return true;
        if (textHint) {
          const reg = new RegExp(`\\b${escapeRegex(kelName)}\\b`, 'i');
          if (reg.test(textHint)) return true;
        }
        return false;
      });

      if (kelMatch) {
        return {
          kelurahan: (kelMatch.row.Kelurahan_Desa || '').trim(),
          kecamatan: (kelMatch.row.Kecamatan || '').trim(),
          kota: (kelMatch.row.Kabupaten_Kota || '').trim(),
          zipcode: (kelMatch.row.Kode_Pos || '').trim(),
          distanceKm: kelMatch.dist,
          lat: kelMatch.lat,
          lng: kelMatch.lng,
          isHintMatched: true,
        };
      }

      // Prioritas 2: Kecamatan exact match (dari preferredKecamatan atau disebut utuh di addressTextHint)
      const kecCandidates = borderCandidates.filter((c) => {
        const kecName = normText(c.row.Kecamatan);
        if (!kecName || kecName.length < 3) return false;
        if (prefKec && (kecName === prefKec || isTypoAtMostOne(kecName, prefKec))) return true;
        if (textHint) {
          const reg = new RegExp(`\\b${escapeRegex(kecName)}\\b`, 'i');
          if (reg.test(textHint)) return true;
        }
        return false;
      });

      if (kecCandidates.length > 0) {
        // Dari kandidat yang cocok kecamatannya, pilih yang centroidnya paling dekat ke pin
        kecCandidates.sort((a, b) => a.dist - b.dist);
        const bestKecCandidate = kecCandidates[0];
        return {
          kelurahan: (bestKecCandidate.row.Kelurahan_Desa || '').trim(),
          kecamatan: (bestKecCandidate.row.Kecamatan || '').trim(),
          kota: (bestKecCandidate.row.Kabupaten_Kota || '').trim(),
          zipcode: (bestKecCandidate.row.Kode_Pos || '').trim(),
          distanceKm: bestKecCandidate.dist,
          lat: bestKecCandidate.lat,
          lng: bestKecCandidate.lng,
          isHintMatched: true,
        };
      }
    }
  }

  return {
    kelurahan: (best.Kelurahan_Desa || '').trim(),
    kecamatan: (best.Kecamatan || '').trim(),
    kota: (best.Kabupaten_Kota || '').trim(),
    zipcode: (best.Kode_Pos || '').trim(),
    distanceKm: bestDist,
    lat: bestLat,
    lng: bestLng,
    isHintMatched: false,
  };
}

/** Reset all caches — for tests that mock dataset */
export function __resetGazetteerCache(): void {
  initialized = false;
  rawDataCache = null;
  cachedGazetteerAreas = null;
  cachedPrefixIndex = null;
  cachedKecamatanNames = null;
  cachedKecamatanEntries = null;
  cachedCompoundToponymMap = new Map();
  coordByKelLower = new Map();
  coordByKecLower = new Map();
  coordByKelKecKey = new Map();
  sortedByKelLengthDesc = [];
  sortedByKecLengthDesc = [];
  cachedCrossCityDuplicateSet = null;
  try {
    // Also reset dependent resolver cache so next resolveZipcode re-reads fresh central data
    const resolver = require('./gazetteer-zipcode-resolver') as { __resetGazetteerResolverCache?: () => void };
    if (resolver && typeof resolver.__resetGazetteerResolverCache === 'function') {
      resolver.__resetGazetteerResolverCache();
    }
  } catch { /* safe-catch-ok: pure input parse/token/gazetteer fallback without external I/O */ }
}
