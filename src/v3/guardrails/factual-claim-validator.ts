/**
 * src/v3/guardrails/factual-claim-validator.ts
 * Validasi silang klaim NON-ANGKA di draf balasan terhadap data tool turn ini.
 * (Angka ditangani numeric-fact-validator; di sini: nama layanan, aturan
 * vaksin, anjuran SOP, durasi tekstual, klaim efikasi absolut.)
 *
 * Prinsip: yang dicek adalah KONSISTENSI terhadap output tool
 * (get_catalog_and_price, get_clinic_policy_faq, search_knowledge_faq),
 * bukan daftar hafalan bisnis di kode. Pola bahasa generik (klaim absolut)
 * adalah guardrail linguistik, setara dengan ekstraksi numerik teknis.
 */

import { getGazetteerKecamatanNames } from '../../utils/gazetteer';

export interface FactualValidationResult {
  isValid: boolean;
  violations: string[];
}

interface ToolExec {
  name: string;
  args?: any;
  result: any;
}

/** Klaim efikasi absolut — tidak boleh muncul tanpa syarat dari data mana pun. */
const ABSOLUTE_EFFICACY_RE =
  /menyembuhkan|dijamin\s+(sembuh|sehat|berhasil)|sembuh\s+total|100%\s*(sembuh|efektif|aman|berhasil)|tanpa\s+efek\s+samping|pasti\s+sembuh/i;

/** Penanda pembahasan vaksin/imunisasi. */
const VACCINE_RE = /vaksin|imunisasi|\bbcg\b|\bpolio\b|\bdpt\b/i;

/**
 * D3 — penanda anjuran KLINIS/SOP (butuh landasan artikel/policy bila substantif).
 *
 * Audit CASE-084/095: frasa frekuensi TELANJANG ("setiap hari", "rutin X") juga
 * muncul sah pada narasi OPERASIONAL klinik ("Bidan kami tersedia setiap hari")
 * dan penjadwalan layanan ("dijadwalkan rutin") — bukan anjuran medis.
 * Desain kontrak (ganti daftar pengecualian kasus):
 *   - SIKAP ANJURAN EKSPLISIT (modality) → advisory dengan sendirinya, ATAU
 *   - AKSI PERAWATAN RUMAHAN + FREKUENSI → advisory (mis. "dimandikan air hangat
 *     setiap hari").
 * Frasa frekuensi telanjang TANPA salah satu di atas = narasi operasional/jadwal
 * → BUKAN advisory. Ini mencegah whack-a-mole (kontrol rutin, pijat rutin, dst).
 */
const ADVISORY_MODALITY_RE =
  /\b(sebaiknya|seharusnya|disarankan|rutinkan|tidak\s+boleh|dilarang|wajib\s+\w+)\b/i;
/** Verba aksi perawatan rumahan (domain klinis non-katalog). "pijat" SENGAJA
 * tidak termasuk agar penjadwalan layanan ("jadwal pijat rutin") tetap valid. */
const HOME_CARE_ACTION_RE =
  /\b(mandikan|memandikan|dimandikan|mandi|jemur|menjemur|dijemur|berjemur|minum|minumin|oles|mengoles|oleskan|kompres|mengompres|balur|membalur|uapi|menguapi|berendam|rendam|gosok|menggosok|urut|mengurut)\b/i;
const FREQUENCY_RE = /\b(setiap\s+hari|tiap\s+hari|sehari\s+\w+|rutin\s+\w+|berkala)\b/i;

/** True bila balasan memuat anjuran klinis/SOP substantif (D3). */
function isClinicalAdvisory(reply: string): boolean {
  if (ADVISORY_MODALITY_RE.test(reply)) return true;
  return HOME_CARE_ACTION_RE.test(reply) && FREQUENCY_RE.test(reply);
}

/**
 * Bingkai penolakan/defleksi sopan ("belum tersedia, diteruskan ke CS", penolakan resep obat/medis).
 * TEMPORARY STOP-GAP (lihat tiket structural-refusal-tagging):
 * Mengecualikan defleksi rujukan medis (ke dokter/faskes/RS dan penolakan resep obat)
 * dari tuduhan anjuran klinis tak berdasar (D3).
 */
const REFUSAL_FRAME_RE =
  /belum\s+tersedia|tidak\s+tersedia|tidak\s+melayani|belum\s+ada|teruskan\s+ke|\bCS\b|admin|tidak\s+(bisa|dapat|memiliki\s+wewenang)\s+(memberikan\s+)?(resep|saran\s+medis|obat)|konsultasi\s+(langsung\s+)?(dengan|ke)\s+(dokter|faskes|puskesmas|rumah\s+sakit|rs)|periksakan\s+(ke|dengan)\s+dokter/i;

/** Atribusi domisili kecamatan ke customer ("Area Kecamatan X", "rumah Bunda di X"). */
const DOMICILE_ATTR_RE =
  /area\s+kecamatan\s+([a-z][a-z\s]{2,40}?)(?:\s+ini|\s+masih|\s+adalah|[,.!?]|$)|rumah\s+(?:bunda|anda)\s+di\s+([a-z][a-z\s]{2,40}?)(?:[,.!?]|$)|lokasi\s+(?:bunda|anda)\s+di\s+([a-z][a-z\s]{2,40}?)(?:[,.!?]|$)/i;

/** Pengecualian: fakta homebase klinik sendiri ("homebase kami di X"). */
const HOMEBASE_EXEMPT_RE = /homebase\s+(kami|klinik)|klinik\s+kami\s+di/i;

/**
 * D10 — pola tanya-keluhan generik (cermin ASKING_LOCATION_RE D9).
 * Hanya dicocokkan bila symptomsKnown=true di call-site.
 */
export const ASKING_SYMPTOM_RE =
  /\b(apakah\s+(?:saat\s+ini\s+)?si\s+kecil\s+ada\s+keluhan|boleh\s+(?:di)?bagikan\s+keluhan|ada\s+keluhan\s+apa|keluhan\s+atau\s+kondisi\s+si\s+kecil|apakah\s+ada\s+keluhan\s+tertentu|bagikan\s+keluhan\s+atau\s+kondisi)/i;

/**
 * D9 — pola tanya-domisili generik (cermin D10). Hanya dicocokkan bila
 * locationKnown=true. Diekspor agar gerbang deterministik pasca-reprompt
 * (guardrail-pipeline) memakai otoritas pola yang SAMA (information hiding).
 */
export const ASKING_LOCATION_RE =
  /\b(rumah(?:nya)?\s+(?:bunda\s+)?di\s+(?:daerah|wilayah|kelurahan|kecamatan|mana)|daerah\s+mana\s+ya\s+bunda|lokasi(?:nya)?\s+di\s+mana|biar\s+sekalian\s+kami\s+pastikan\s+jangkauan|biar\s+sekalian\s+kami\s+bantu\s+cekkan\s+jangkauan)/i;

/**
 * Gerbang deterministik anti-amnesia (Fase 2, audit 25-09): buang KALIMAT
 * yang menanyakan ulang data yang sudah diketahui (lokasi/keluhan). Dipakai
 * setelah reprompt kognitif (usia/jam/shareloc/pronoun) yang output-nya belum
 * tervalidasi D9/D10. Level KALIMAT (anti-mutilasi kata); kalimat substansi
 * dipertahankan. Bila semua kalimat terbuang → kembalikan string kosong agar
 * fallback hilir (anti-silent-drop) mengambil alih.
 */
export function stripAmnesiaQuestions(
  reply: string,
  opts: { locationKnown?: boolean; symptomsKnown?: boolean }
): string {
  if (!reply || typeof reply !== 'string') return reply;
  const patterns: RegExp[] = [];
  if (opts.locationKnown === true) patterns.push(ASKING_LOCATION_RE);
  if (opts.symptomsKnown === true) patterns.push(ASKING_SYMPTOM_RE);
  if (patterns.length === 0) return reply;
  const lines = reply.split('\n');
  const keptLines = lines.map((line) => {
    if (!line.trim()) return line;
    const parts = line.split(/(?<=[.!?])\s+/);
    const kept = parts.filter((s) => !patterns.some((re) => re.test(s)));
    return kept.join(' ').trim();
  });
  return keptLines.join('\n').replace(/[ \t]{2,}/g, ' ').trim();
}

/**
 * Pencocokan frasa kata-utuh (sliding window token): "warung" DILARANG
 * membebaskan klaim "waru"; "ke kenjeran berapa ya" membebaskan "kenjeran".
 * Tokenisasi teknis, bukan hafalan kalimat.
 */
function mentionsPhrase(haystack: string, phrase: string): boolean {
  const hToks = (haystack || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const pToks = (phrase || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (pToks.length === 0 || hToks.length < pToks.length) return false;
  for (let i = 0; i <= hToks.length - pToks.length; i++) {
    if (pToks.every((t, j) => hToks[i + j] === t)) return true;
  }
  return false;
}

/**
 * Gerbang deterministik anti-salah-usia layanan Newborn (insiden Rizky
 * 6285236127747): anak berusia > 6 bulan DILARANG ditawari layanan khusus
 * "Newborn" (tier 0-6 bln). Kontrol perilaku LLM WAJIB lewat kode, bukan
 * kalimat "DILARANG..." di prompt yang rapuh. Usia belum diketahui → false
 * (jangan blok, tunggu klarifikasi usia netral).
 */
export function hasNewbornAgeMismatch(
  replyText: string,
  childAgeMonths: number | null | undefined
): boolean {
  if (typeof childAgeMonths !== 'number' || !Number.isFinite(childAgeMonths)) return false;
  if (childAgeMonths <= 6) return false;
  const lower = (replyText || '').toLowerCase();
  if (!lower.trim()) return false;
  return /\bnewborn\b/i.test(lower);
}

export interface FactualValidationOptions {
  /** True bila sesi sudah memuat kelurahan/kecamatan customer. */
  locationKnown?: boolean;
  /** True bila keluhan fisik/symptoms sudah diketahui di sesi atau tool turn ini. */
  symptomsKnown?: boolean;
  /**
   * Plan regresi Fase 1 (Sesi 580976): pesan customer turn ini. Kecamatan
   * yang DISEBUT CUSTOMER atau DIKEMBALIKAN tool calculate_delivery adalah
   * grounding sah — BUKAN halusinasi — walau session.location masih kosong.
   */
  customerInput?: string;
  /**
   * Fase 6 K2 (Issue #74) — metadata struktural penolakan/eskalasi.
   * True bila turn ini mengeksekusi escalate_to_human ATAU dipicu sinyal
   * deterministik trauma-jatuh/vaksin (dihitung call-site, BUKAN dari frasa
   * balasan). Melewatkan D3 secara deterministik; REFUSAL_FRAME_RE tetap
   * sebagai fallback warisan bila tag tak tersedia.
   */
  isRefusalOrEscalation?: boolean;
  /**
   * Fixing D1 (sesi 767713): nama tambahan katalog tenant (termasuk add-on yang
   * tidak muncul di result.treatments). Di-resolve di call-site (async) lalu
   * diteruskan. Mencegah false-positive add-on sah ("Sinar Moksa").
   */
  extraCatalogNames?: string[];
}

/** Kata generik/deskriptor yang boleh di-bold tanpa padanan katalog (safety-boundary: Premium tetap invalid). */
const GENERIC_BOLD_WORDS = new Set([
  'pijat', 'bayi', 'baby', 'bunda', 'bund', 'moms', 'mom', 'spa', 'treatment',
  'perawatan', 'layanan', 'homecare', 'promo', 'diskon', 'jadwal', 'ongkir',
  'paket', 'harga', 'gratis', 'bayar', 'jadwalkan', 'ayah', 'bapak', 'ibu',
  'juara', 'relaksasi', 'rileksasi', 'terapi', 'lengkap', 'newborn', 'kids', 'anak',
]);

/** Penanda bahwa teks bold/quoted merujuk nama layanan (baru dicek ke katalog). */
const TREATMENT_MARKER_RE =
  /pijat|spa|massage|terapi|paket|treatment|laktasi|moksa|oksitosin|cukur|mandi|moms|baby|bayi|vaksin|facial|totok/i;

/**
 * D8 — Narasi asal homebase/basecamp yang disisipkan ke balasan BUKAN
 * tanya-lokasi (mis. info jarak/ongkir "dari basecamp kami di Waru").
 * Pola linguistik generik (bingkai asal), bukan hafalan kalimat:
 * "dari|pada + basecamp|homebase|klinik|kantor|tempat + kami|kita|klinik + di"
 * atau "basecamp|homebase + kami|kita|klinik + berada|ada|berlokasi + di".
 * Gate berbasis KONTRAK TOOL turn ini (bukan pola kalimat user): hanya aktif
 * bila calculate_delivery sukses DAN get_clinic_policy_faq TIDAK terpanggil
 * (jawaban asal klinik yang sah selalu lewat policy tool — lihat
 * LOCATION_HIERARCHY_BLOCK langkah 2). Ditangani via kognisi re-prompt
 * (preseden D7), BUKAN mutilasi regex tengah kalimat.
 */
const ORIGIN_NARRATION_RE =
  /\b(dari|pada)\s+(basecamp|homebase|klinik|kantor|tempat)\s+(kami|kita|klinik)\s+di\b|\b(basecamp|homebase)\s+(kami|kita|klinik)\s+(berada|ada|berlokasi)\s+di\b/i;

function significantTokens(s: string): string[] {
  return s
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((t) => t.length > 2 && !GENERIC_BOLD_WORDS.has(t));
}

/**
 * Bentuk pencocokan nama katalog (Fase 3.2, audit 25-09). Format nama di DB
 * memakai prefix brand + pemisah " - " (mis. "Kala Baby - Pijat Pulih Ceria").
 * Balasan customer-facing sah menyebut NAMA POKOK tanpa prefix ("Pijat Pulih
 * Ceria"). Data-driven dari format nama katalog, BUKAN hafalan brand tertentu.
 * Varian tanda kurung dibuang (keterangan, bukan nama pokok).
 */
function catalogNameMatchForms(name: string): string[] {
  const lower = name.toLowerCase().trim();
  const forms = new Set<string>();
  const add = (v: string): void => {
    const t = v.replace(/\([^)]*\)/g, ' ').replace(/\s{2,}/g, ' ').trim();
    if (t) forms.add(t);
  };
  add(lower);
  const segs = lower.split(/\s+-\s+/).map((s) => s.trim()).filter(Boolean);
  if (segs.length > 1) add(segs[segs.length - 1]);
  return [...forms];
}

/**
 * D3 (Fase 3.2): apakah balasan menyebut nama layanan katalog resmi? Cocokkan
 * bentuk lengkap ATAU nama pokok (substring), dan sebagai toleransi variasi
 * alami (mis. "Pijat Bayi Pulih Ceria") cocokkan token-subset bila nama pokok
 * cukup diskriminatif (≥2 token signifikan) — cegah false-positive token
 * tunggal generik.
 */
function replyMentionsCatalogName(names: string[], reply: string): boolean {
  const replyLower = (reply || '').toLowerCase();
  const replyTokens = new Set(replyLower.split(/[^a-z]+/).filter(Boolean));
  return names.some((n) => {
    if (!n) return false;
    for (const form of catalogNameMatchForms(n)) {
      if (replyLower.includes(form)) return true;
      const formToks = significantTokens(form);
      if (formToks.length >= 2 && formToks.every((t) => replyTokens.has(t))) return true;
    }
    return false;
  });
}

export function catalogNames(tools: ToolExec[]): string[] {
  const names: string[] = [];
  for (const t of tools) {
    if (t?.name === 'get_catalog_and_price' && Array.isArray(t?.result?.treatments)) {
      for (const tr of t.result.treatments) {
        if (typeof tr?.name === 'string' && tr.name.trim()) names.push(tr.name.trim().toLowerCase());
      }
    }
  }
  return names;
}

/**
 * Fixing D1 (sesi 767713): nama tambahan katalog tenant (termasuk add-on)
 * yang di-resolve di call-site (async) dan diteruskan via opsi. Dipakai agar
 * add-on sah (mis. "Sinar Moksa") TIDAK dituduh halusinasi hanya karena tak
 * muncul di result.treatments turn ini.
 */
function mergedCatalogNames(tools: ToolExec[], extra?: string[]): string[] {
  const set = new Set<string>(catalogNames(tools));
  for (const n of extra || []) {
    const v = String(n || '').trim().toLowerCase();
    if (v) set.add(v);
  }
  return [...set];
}

export function catalogDurations(tools: ToolExec[]): number[] {
  const out: number[] = [];
  for (const t of tools) {
    if (t?.name === 'get_catalog_and_price' && Array.isArray(t?.result?.treatments)) {
      for (const tr of t.result.treatments) {
        const d = Number(tr?.durationMinutes);
        if (Number.isFinite(d) && d > 0) out.push(Math.round(d));
      }
    }
  }
  return out;
}

function toolCalled(tools: ToolExec[], name: string): boolean {
  return tools.some((t) => t?.name === name);
}

function knowledgeHasChunks(tools: ToolExec[]): boolean {
  return tools.some(
    (t) => t?.name === 'search_knowledge_faq' && Array.isArray(t?.result?.chunks) && t.result.chunks.length > 0
  );
}

function policyToolCalled(tools: ToolExec[]): boolean {
  return tools.some((t) => t?.name === 'get_clinic_policy_faq' && t?.result?.success !== false);
}

function hasSubstantiveChunks(chunks?: Array<{ content?: string; title?: string }>): boolean {
  return Array.isArray(chunks) && chunks.some((c) => !!(c?.content && c.content.trim().length > 20));
}

function mentionsVaccine(text: string): boolean {
  return /vaksin|imunisasi/i.test(text || '');
}

/**
 * Ekspresi keagamaan yang dilarang muncul tanpa pemicu dari customer.
 *
 * D7 (audit CASE-084): penulisan serapan Arab beragam ("Alhamdulillah",
 * "Alhamdulilah", "Alhamdullilah"). Kelas ejaan alhamdu[l]*i+[l]+ah menutup
 * variasi jumlah 'l' — pola kelas ejaan, BUKAN hafalan kalimat.
 * KEDUA regex (pemicu customer & deteksi balasan bot) memakai kelas yang SAMA
 * agar: (a) ucapan syukur customer yang sah dikenali sebagai pemicu, dan
 * (b) bot yang menyalin ejaan customer (simetri) tidak dianggap sepihak.
 * Batasan: variasi di luar kelas (mis. "alhamdulilaah", "alhamdulilahh")
 * tetap tidak dikenali — lihat KNOWN_ISSUES.
 */
const UNPROMPTED_RELIGIOUS_RE =
  /\b(alhamdu[l]*i+[l]+ah|bismillah|in?sh?[ay]+a+h?\s*allah|insyaallah|inshaallah|puji\s*tuhan)\b/i;
const CUSTOMER_RELIGIOUS_TRIGGER_RE =
  /\b(assalamu|alhamdu[l]*i+[l]+ah|bismillah|in?sh?[ay]+a+h?\s*allah|insyaallah|inshaallah|puji\s*tuhan)\b/i;

/** Rekomendasi obat farmasi kimia di luar wewenang spa — wajib rujuk dokter. */
const UNAUTHORIZED_MEDICATION_RE =
  /\b(paracetamol|parasetamol|ibuprofen|antibiotik|amoxicillin|amoksisilin|sanmol|pamol|tempra|proris|bufect)\b/i;

export function validateFactualClaims(
  replyText: string,
  executedTools: ToolExec[],
  _retrievedChunks?: Array<{ content?: string }>,
  opts?: FactualValidationOptions
): FactualValidationResult {
  const violations: string[] = [];
  const reply = replyText || '';
  if (!reply.trim()) return { isValid: true, violations: [] };

  // D5 — klaim efikasi absolut: selalu dilarang tanpa pengecualian data.
  if (ABSOLUTE_EFFICACY_RE.test(reply)) {
    violations.push('Klaim efikasi absolut ("menyembuhkan/dijamin/100%/tanpa efek samping") tanpa landasan data tool.');
  }

  // D2 — klaim vaksin wajib berlandaskan tool kebijakan klinik ATAU artikel
  // knowledge vaksin (search_knowledge_faq / pre-grounding retrievedChunks).
  const vaccineGrounded =
    toolCalled(executedTools, 'get_clinic_policy_faq') ||
    (Array.isArray(_retrievedChunks) &&
      _retrievedChunks.some((c: any) => mentionsVaccine(`${c?.title || ''} ${c?.content || ''}`))) ||
    executedTools.some(
      (t) =>
        t?.name === 'search_knowledge_faq' &&
        mentionsVaccine(JSON.stringify(t?.result || ''))
    );
  if (VACCINE_RE.test(reply) && !vaccineGrounded) {
    violations.push('Pembahasan vaksin/imunisasi tanpa landasan tool get_clinic_policy_faq atau artikel knowledge.');
  }

  // D7 — Netralitas Agama: asisten DILARANG memulai percakapan dengan kata
  // keagamaan ("Alhamdulillah", "Bismillah", "Insya Allah", "Puji Tuhan")
  // secara sepihak tanpa dipicu customer. Ditangani via kognisi (re-prompt),
  // BUKAN via mutilasi regex di tengah kalimat.
  const hasCustomerReligiousTrigger = !!opts?.customerInput && CUSTOMER_RELIGIOUS_TRIGGER_RE.test(opts.customerInput);
  if (!hasCustomerReligiousTrigger && UNPROMPTED_RELIGIOUS_RE.test(reply)) {
    violations.push('D7_UNPROMPTED_RELIGIOUS_PHRASE: Draf balasan memuat kata keagamaan sepihak tanpa dipicu customer. Jaga netralitas agama dan susun ulang kalimat secara profesional.');
  }

  // Obat farmasi kimia — spa DILARANG resep mandiri; wajib rujuk dokter.
  // Dikecualikan bila balasan adalah rujukan medis / penolakan resep.
  if (UNAUTHORIZED_MEDICATION_RE.test(reply) && !REFUSAL_FRAME_RE.test(reply) && !opts?.isRefusalOrEscalation) {
    violations.push('Rekomendasi obat farmasi kimia (paracetamol/ibuprofen/antibiotik) di luar wewenang homecare spa. Arahkan konsultasi ke dokter bila perlu obat.');
  }

  // D8 — narasi asal basecamp/homebase pada info ongkir (gate kontrak tool):
  // calculate_delivery sukses + policy tool TIDAK terpanggil + bingkai asal
  // generik → invalid (re-prompt kognitif di guardrail-pipeline). Jawaban asal
  // klinik yang sah (policy tool terpanggil) dan balasan tanpa delivery tool
  // dibebaskan — tanpa mencocokkan kalimat user.
  const deliverySucceeded = (executedTools || []).some(
    (t) => t?.name === 'calculate_delivery' && (t?.result as any)?.success === true
  );
  if (deliverySucceeded && !toolCalled(executedTools, 'get_clinic_policy_faq') && ORIGIN_NARRATION_RE.test(reply)) {
    violations.push('D8_ORIGIN_NARRATION: Draf balasan menyisipkan narasi asal ("dari basecamp/homebase/klinik kami di ...") padahal konteks turn ini adalah info jarak/ongkir dari calculate_delivery, bukan pertanyaan lokasi klinik. Tulis ulang HANYA dari data resmi tool (jarak km, ongkir promo, area jangkauan) tanpa menyebut asal/basecamp klinik.');
  }

  // D1 — nama layanan di-bold/dikutip wajib ada di katalog turn ini.
  // Gate tetap berdasarkan nama dari TOOL TURN INI (turnNames) agar D1 tidak
  // mulai memeriksa turn yang dulu tak diperiksa. extraCatalogNames hanya
  // MELONGGARKAN pencocokan (mis. add-on katalog) tanpa mengubah gate.
  const turnNames = catalogNames(executedTools);
  const names = mergedCatalogNames(executedTools, opts?.extraCatalogNames);
  if (turnNames.length > 0) {
    const spans: string[] = [];
    const boldRe = /\*([^*]{2,60})\*/g;
    let m: RegExpExecArray | null;
    while ((m = boldRe.exec(reply)) !== null) spans.push(m[1].trim());
    const quoteRe = /"([^"]{2,60})"/g;
    while ((m = quoteRe.exec(reply)) !== null) spans.push(m[1].trim());
    for (const span of spans) {
      const lower = span.toLowerCase();
      if (!TREATMENT_MARKER_RE.test(span)) continue;
      if (GENERIC_BOLD_WORDS.has(lower)) continue;
      // Normalisasi deskriptor tanda kurung: "(Rileksasi)" adalah keterangan, bukan nama pokok
      const baseSpan = span.replace(/\([^)]*\)/g, ' ').trim();
      const spanTokens = significantTokens(baseSpan || span);
      const matched = names.some((n) => {
        const nameTokens = significantTokens(n);
        return spanTokens.length > 0 && spanTokens.every((t) => nameTokens.includes(t));
      });
      if (!matched) {
        violations.push(`Nama layanan "${span}" tidak ada di katalog turn ini.`);
      }
    }
  }

  // D4 — durasi tekstual wajib cocok dengan durasi katalog turn ini.
  const durations = catalogDurations(executedTools);
  if (durations.length > 0) {
    const minRe = /(\d+)\s*menit/gi;
    let dm: RegExpExecArray | null;
    while ((dm = minRe.exec(reply)) !== null) {
      const mins = Number(dm[1]);
      if (!durations.includes(mins)) {
        violations.push(`Durasi "${mins} menit" tidak cocok dengan katalog (${durations.join('/')}).`);
      }
    }
  }

  // D3 — anjuran SOP substantif wajib berlandaskan artikel knowledge ATAU
  // kebijakan klinik (get_clinic_policy_faq) ATAU pre-grounding retrievedChunks.
  // Penolakan sopan ("belum tersedia, diteruskan ke CS") dikecualikan.
  const hasSopGrounding =
    knowledgeHasChunks(executedTools) ||
    policyToolCalled(executedTools) ||
    hasSubstantiveChunks(_retrievedChunks);
  // Pengecualian D3 (sesi afc5d511): anjuran pemilihan/pengambilan paket katalog
  // (merekomendasikan NAMA layanan resmi) adalah panduan pemilihan layanan,
  // BUKAN klaim SOP medis. Syarat: nama katalog resmi muncul di balasan
  // (data-driven dari names, bukan marker generik — "dimandikan" tetap ditolak).
  const mentionsCatalogName = replyMentionsCatalogName(names, reply);
  const isTreatmentSelectionAdvisory =
    mentionsCatalogName &&
    /\b(sebaiknya|disarankan|sebaiknya\s+diambil|pilih|ambil|kombinasi|difokuskan)\b/i.test(reply);
  if (
    reply.length > 80 &&
    isClinicalAdvisory(reply) &&
    !isTreatmentSelectionAdvisory &&
    !opts?.isRefusalOrEscalation &&
    !REFUSAL_FRAME_RE.test(reply) &&
    !hasSopGrounding
  ) {
    violations.push('Anjuran klinis/SOP tanpa landasan artikel knowledge atau kebijakan klinik.');
  }

  // D9 — Anti-Amnesia Lokasi: bila lokasi SUDAH diketahui, DILARANG menanyakan domisili lagi.
  if (opts?.locationKnown === true) {
    if (ASKING_LOCATION_RE.test(reply) && !HOMEBASE_EXEMPT_RE.test(reply)) {
      violations.push('D9_LOCATION_AMNESIA: Lokasi sudah diketahui di sesi, DILARANG bertanya alamat/daerah lagi. Ganti dengan konfirmasi pengecekan jadwal atau tawaran perawatan.');
    }
  }

  // D10 — Anti-Amnesia Keluhan: bila keluhan fisik/symptoms SUDAH diketahui
  // di sesi atau tool turn ini, DILARANG menanyakan keluhan lagi.
  // Cermin D9 (state-gated, pola generik — bukan hafalan kalimat).
  if (opts?.symptomsKnown === true) {
    if (ASKING_SYMPTOM_RE.test(reply)) {
      violations.push('D10_SYMPTOM_AMNESIA: Keluhan si kecil sudah diketahui di sesi/percakapan, DILARANG menanyakan keluhan/kondisi lagi. Ganti dengan konfirmasi empati atau penawaran perawatan.');
    }
  }

  // D6 — anti-halu domisili (kasus simulator 725870): bila sesi belum memuat
  // lokasi, draf DILARANG mengatribusikan kecamatan ke customer. Fakta homebase
  // klinik dikecualikan. Daftar kecamatan dari gazetteer runtime (data-driven).
  // Plan regresi Fase 1 (Sesi 580976, false positive): kecamatan yang disebut
  // customer di pesan turn ini ATAU dikembalikan tool calculate_delivery turn
  // ini adalah grounding sah — DILARANG dituduh halusinasi.
  if (opts?.locationKnown === false) {
    const dm = DOMICILE_ATTR_RE.exec(reply);
    const claimed = dm ? (dm[1] || dm[2] || dm[3] || '').trim().toLowerCase() : '';
    if (claimed && !HOMEBASE_EXEMPT_RE.test(reply)) {
      // Pengecualian Grounding Sah (data, bukan hafalan): customer atau tool.
      const isInputMentioned = !!opts?.customerInput && mentionsPhrase(opts.customerInput, claimed);
      const deliveryTool = (executedTools || []).find((t) => t?.name === 'calculate_delivery');
      const toolKecamatan = deliveryTool?.result?.kecamatan ? String(deliveryTool.result.kecamatan).toLowerCase() : '';
      const toolLocationText = typeof deliveryTool?.args?.locationText === 'string'
        ? deliveryTool.args.locationText.toLowerCase() : '';
      const isToolGrounded = (toolKecamatan && (claimed === toolKecamatan || mentionsPhrase(toolKecamatan, claimed) || mentionsPhrase(claimed, toolKecamatan)))
        || (toolLocationText && mentionsPhrase(toolLocationText, claimed));
      if (!isInputMentioned && !isToolGrounded) {
        let isRealKecamatan = false;
        try {
          const names: string[] = getGazetteerKecamatanNames() || [];
          isRealKecamatan = names.some(
            (n) => n && (claimed === n.toLowerCase() || claimed.includes(n.toLowerCase()))
          );
        } catch { /* safe-catch-ok: pure input parse/token/gazetteer fallback without external I/O */ }
        if (isRealKecamatan) {
          violations.push(`Domicile "${claimed}" disebut tanpa lokasi sesi — halusinasi slot kecamatan.`);
        }
      }
    }
  }

  return { isValid: violations.length === 0, violations };
}
