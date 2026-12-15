import { COPILOT_TOOLS, getCopilotTool, CopilotToolResult } from './copilot-tools';
import { getWibDayName, formatWibDateYYYYMMDD, wibDayBoundsUtc } from '../../utils/wib-time';
import { escapeRegex } from '../../utils/regex-escape';
import { parsePositiveInt } from '../../utils/env-numeric';
import { maxTokensPerTurn } from './copilot-budget';
import { requestHermesRouter, requestHermesSummarize, resolveHermesConfig } from './hermes-adapter';
import { isCopilotTenantAllowed, COPILOT_DEPRECATED_ERROR } from '../../config/copilot-tenant';
import { logBestEffortError } from '../../utils/safe-catch';

/**
 * copilot.service.ts (Fase 6r + fixing plan) — AI Clinic Copilot in-system.
 *
 * Kontrak fondasional (anti-halusinasi):
 * - LLM memilih tool + args (JSON), lalu tool query DB. Jawaban WAJIB grounded pada hasil tool.
 * - Jika tool mengembalikan [] → paksa jawaban "tidak ditemukan" (template), BUKAN mengarang.
 * - Validator pasca-jawaban: nama customer yang disebut di jawaban WAJIB subset nama di hasil tool.
 * - Budget token & cap history.
 * - Jangkar waktu WIB disuntik ke prompt (date anchor) agar kata relatif ("besok") teresolusi.
 */

export interface CopilotChatParams {
  tenantId: string;
  message: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  /**
   * Konteks pasien yang sedang dibuka admin di Live Chat. Dipakai agar pertanyaan
   * deiktik ("pasien ini siapa?", "riwayat dia apa?") ter-grounding tanpa admin
   * mengetik ulang nama/nomor. ID selalu divalidasi ulang tenant-scoped oleh tool.
   */
  activeContext?: { customerId?: string; conversationId?: string };
  /**
   * Sinyal pembatalan dari route (klien menutup SSE / menekan Batal).
   * Dipakai agar panggilan LLM benar-benar berhenti dan semaphore cepat dilepas.
   */
  signal?: AbortSignal;
  /**
   * Callback progres deterministik (dipakai endpoint SSE). Dipanggil di titik
   * nyata pipeline (mulai/selesai tool) — bukan simulasi. Tata kelola grounding
   * tetap utuh: event hanya membawa nama tool + jumlah baris, TANPA isi data mentah.
   */
  onEvent?: (event: CopilotProgressEvent) => void;
}

/**
 * Event progres Copilot (untuk streaming SSE). Sengaja minimal & non-PII:
 * hanya identitas tool + jumlah baris — bukan isi baris (yang bisa memuat data pasien).
 */
export type CopilotProgressEvent =
  | { type: 'stage'; stage: 'router' | 'summarize' | 'done'; label: string; step: number; maxSteps: number }
  | { type: 'tool_start'; tool: string }
  | { type: 'tool_result'; tool: string; count: number };

export interface CopilotChatResult {
  success: boolean;
  answer: string;
  toolsUsed: string[];
  grounded: boolean;
  /** Observabilitas: jumlah panggilan LLM (router + summarize) — untuk uji budget. */
  llmCalls?: number;
  /** Total token LLM yang terpakai pada turn ini (semua engine). */
  tokensUsed?: number;
  /** Observabilitas/audit: jumlah baris per tool yang dieksekusi. */
  rowCounts?: Record<string, number>;
  error?: string;
  /**
   * Observabilitas engine (untuk uji Hermes): engine yang dikonfigurasi turn ini.
   * `hermesFallback=true` berarti engine=hermes tetapi ada panggilan Hermes yang
   * gagal sehingga LLM internal dipakai — jawaban tetap valid, namun BUKAN bukti
   * Hermes bekerja (lihat panduan uji).
   */
  engine: 'hermes' | 'internal';
  hermesFallback?: boolean;
}

/** Budget karakter baris data per tool yang dikirim ke LLM summarize.
 *  Dulu 2.500 karakter: untuk hasil 31 bucket statistik, hanya ~16 baris yang
 *  terlihat LLM sehingga total "30 hari" dilaporkan setengahnya. 12.000 cukup
 *  untuk 60 baris (batas MAX_TOTAL_ROWS) tanpa membengkakkan prompt. */
const MAX_LABELED_ROWS_CHARS = 12_000;
const MAX_HISTORY_TURNS = 10;

/**
 * Bangun blok baris data berlabel sumber untuk prompt summarize.
 *
 * `maxCharsPerTool` menjaga prompt tetap wajar, TETAPI nilai lama 2.500 membuat
 * hasil 31 bucket statistik hanya terlihat ~16 baris → total 30 hari dilaporkan
 * setengah. Nilai kini cukup untuk seluruh MAX_TOTAL_ROWS (60 baris).
 * Baris dipotong utuh (bukan di tengah JSON) agar tetap parseable.
 */
export function buildLabeledToolRows(
  collected: Array<{
    tool: string;
    rows: any[];
    summaryFacts?: any;
    ambiguous?: boolean;
    candidates?: string[];
    totalQueued?: number;
    truncated?: boolean;
  }>,
  maxCharsPerTool: number = MAX_LABELED_ROWS_CHARS
): string {
  return collected
    .map((c) => {
      const cleanRows = stripInternalIds(c.rows);
      const rowStrings: string[] = [];
      let currentLen = 0;
      for (const row of cleanRows) {
        const str = JSON.stringify(row);
        if (currentLen + str.length > maxCharsPerTool && rowStrings.length > 0) break;
        rowStrings.push(str);
        currentLen += str.length;
      }

      const metaParts: string[] = [];
      if (c.ambiguous) metaParts.push(`"ambiguous":true`);
      if (c.candidates?.length) metaParts.push(`"candidates":${JSON.stringify(c.candidates)}`);
      if (c.summaryFacts) metaParts.push(`"summaryFacts":${JSON.stringify(c.summaryFacts)}`);
      if (c.totalQueued !== undefined) metaParts.push(`"totalQueued":${c.totalQueued}`);
      if (c.truncated !== undefined) metaParts.push(`"truncated":${c.truncated}`);

      const metaPrefix = metaParts.length ? `{${metaParts.join(',')}} ` : '';
      return `[${c.tool}] ${metaPrefix}[${rowStrings.join(',')}]`;
    })
    .join('\n');
}

/** Budget loop multi-step (gerbang kode, bukan imbauan): cegah biaya/latensi meledak. */
/**
 * Konfigurasi operasional Copilot (murni, deterministik, membaca env terkini).
 * Single Source of Truth untuk model, budget, timeout per attempt, dan iterasi.
 */
export function resolveCopilotConfig() {
  return {
    model: (process.env.COPILOT_MODEL || 'glm-5.3-flash').trim(),
    totalBudgetMs: parsePositiveInt(process.env.COPILOT_TOTAL_BUDGET_MS, 300_000),
    callTimeoutMs: parsePositiveInt(process.env.COPILOT_CALL_TIMEOUT_MS, 90_000),
    maxIterations: parsePositiveInt(process.env.COPILOT_MAX_ITERATIONS, 5),
    maxTotalRows: parsePositiveInt(process.env.COPILOT_MAX_TOTAL_ROWS, 60),
    heartbeatMs: parsePositiveInt(process.env.COPILOT_HEARTBEAT_MS, 15_000),
  };
}

export const MAX_ITERATIONS = 5;
export const MAX_TOTAL_ROWS = 60;
/**
 * Budget wall-clock (ms) untuk SATU turn Copilot (semua router + summarize).
 *
 * Akar masalah "Gagal menghubungi Copilot": loop multi-step memanggil sampai 4 LLM
 * sekuensial; tiap attempt boleh berjalan `cfg.timeoutMs` (env `LLM_TIMEOUT_CHAT_MS`,
 * default 120 dtk). Tanpa anggaran global, total bisa > 120 dtk sementara POST
 * frontend abort di 15 dtk → admin melihat kegagalan walau backend masih bekerja.
 * Gerbang ini memastikan jawaban (atau degradasi jujur) kembali SEBELUM timeout
 * klien. Override via env `COPILOT_TOTAL_BUDGET_MS`.
 *
 * Nilai 120 dtk: otak Hermes (agent framework) menelan overhead prompt besar
 * (±16k token) sehingga loop 3 panggilan (2 router + 1 summarize) bisa 15–60 dtk.
 * Dengan 60 dtk, turn berat sering berakhir sebagai jawaban degradasi. Frontend
 * memakai timeout 125 dtk (margin di atas anggaran ini).
 */
export const DEFAULT_TOTAL_BUDGET_MS = 300_000;
/** Sisa anggaran minimum untuk memulai panggilan LLM berikutnya (hindari call 1 dtk). */
const MIN_CALL_BUDGET_MS = 1_500;

/** Pola UUID teknis internal (mis. customerId/reservationId) yang DILARANG bocor ke admin. */
const INTERNAL_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/**
 * Gerbang kode deterministik: buang field ID teknis internal dari baris SEBELUM
 * dikirim ke LLM. Prompt "jangan tampilkan UUID" saja tidak cukup — sumber kebocoran
 * ditutup di hulu (baris), bukan diserahkan pada kepatuhan teks LLM.
 */
export function stripInternalIds(rows: any[]): any[] {
  return rows.map((r) => {
    const clone = { ...r };
    delete clone.customerId;
    delete clone.id;
    delete clone.rawCustomerName;
    if (clone.bookingDateWib && clone.bookingDate) {
      delete clone.bookingDate;
    }
    return clone;
  });
}

/**
 * Normalizer output deterministik: buang sisa UUID yang mungkin lolos dari LLM dan
 * rapikan spasi. Prompt hanya lapis sekunder; ini gerbang kode.
 */
export function sanitizeCopilotAnswer(answer: string): string {
  return answer
    .replace(INTERNAL_UUID_RE, '')
    .replace(/\(\s*\)/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([.,;:!?])/g, '$1')
    .trim();
}

export function trimHangingSentence(text: string): string {
  if (!text || typeof text !== 'string') return text;
  const trimmed = text.trim();
  if (!trimmed) return trimmed;

  // Jika sudah berakhiran tanda baca akhir yang sah, bracket penutup, atau delimiter tabel markdown
  if (/[.!?:\n|`\)\*\~]$/.test(trimmed)) {
    return trimmed;
  }

  // Jika teks berformat multi-line (mis. daftar numbered / bullet)
  const lines = trimmed.split('\n');
  if (lines.length > 1) {
    const lastLine = lines[lines.length - 1].trim();
    // Jika baris terakhir tidak memiliki tanda baca akhir yang sah
    if (!/[.!?:\)|`\*\~]$/.test(lastLine)) {
      // Buang baris terakhir yang menggantung
      const kept = lines.slice(0, -1).join('\n').trim();
      if (kept.length > 0) {
        return trimHangingSentence(kept);
      }
    }
  }

  // Untuk teks single-line / paragraf mengalir: cari tanda baca terminal terakhir (. ! ?)
  const lastTerminal = Math.max(
    trimmed.lastIndexOf('.'),
    trimmed.lastIndexOf('!'),
    trimmed.lastIndexOf('?')
  );

  if (lastTerminal > 0) {
    const candidate = trimmed.slice(0, lastTerminal + 1).trim();
    if (candidate.length >= 10) {
      return candidate;
    }
  }

  return trimmed;
}

export function stitchCopilotAnswer(first: string, second: string): string {
  if (!first) return second || '';
  if (!second) return first;

  const trimmedFirst = first.trimEnd();
  const trimmedSecond = second.trimStart();

  // Cek jika second mengulang akhiran first (misal hingga 60 karakter)
  const maxOverlap = Math.min(trimmedFirst.length, trimmedSecond.length, 60);
  for (let len = maxOverlap; len >= 3; len--) {
    const endSub = trimmedFirst.slice(-len);
    const startSub = trimmedSecond.slice(0, len);
    if (endSub.toLowerCase() === startSub.toLowerCase()) {
      return trimmedFirst + trimmedSecond.slice(len);
    }
  }

  // Jika first berakhir di tengah kata (huruf/angka) dan second berlanjut dengan kata
  const endsWithWord = /[a-zA-Z0-9]$/.test(trimmedFirst);
  const startsWithWord = /^[a-zA-Z0-9]/.test(trimmedSecond);

  if (endsWithWord && startsWithWord) {
    return trimmedFirst + ' ' + trimmedSecond;
  }

  return trimmedFirst + (trimmedFirst.endsWith('\n') ? '' : ' ') + trimmedSecond;
}

/**
 * Normalisasi signature tool + args secara deterministik:
 * 1. Urutkan keys secara alfabetis (mencegah perbedaan urutan objek).
 * 2. Abaikan nilai kosong (undefined, null, string kosong "").
 * 3. Hasilkan string unik untuk perbandingan anti-duplikasi.
 */
export function normalizeToolSignature(toolName: string, args: Record<string, any>): string {
  const cleanArgs: Record<string, any> = {};
  if (args && typeof args === 'object') {
    const keys = Object.keys(args).sort();
    for (const k of keys) {
      const v = args[k];
      if (v !== undefined && v !== null && v !== '') {
        cleanArgs[k] = v;
      }
    }
  }
  return `${toolName}:${JSON.stringify(cleanArgs)}`;
}

/**
 * Normalizer deterministik tautan Live Chat (#191e-a & Phase 1 Hardening):
 * 1. Sanitasi format conversationId (/^[A-Za-z0-9_-]+$/).
 * 2. Hanya izinkan ID yang benar-benar ada di data rows (anti tautan halusinasi / salah orang).
 * 3. Bersihkan fragmen tautan rusak ([Buka Chat](/ · [Buka Chat](...) atau karakter U+00B7/U+FFFD).
 * 4. Langkah A: Perbaiki placeholder kosong atau tautan ber-ID asing menggunakan pencocokan token nama.
 * 5. Langkah B: Injeksi tautan deterministik pada baris pasien yang belum memiliki link.
 */
export function repairCopilotChatLinks(answer: string, rows: any[]): string {
  if (!answer || typeof answer !== 'string') return answer;

  const validRows = (rows || []).filter(
    (r) => r?.conversationId && /^[A-Za-z0-9_-]+$/.test(String(r.conversationId).trim())
  );
  if (validRows.length === 0) {
    // Jika tidak ada data valid dengan conversationId, bersihkan semua tautan live-chat karangan
    return answer
      .replace(/\s*(?:·|\u00b7)?\s*\[(?:Buka Chat|Lihat Chat|Chat)\]\(\/admin\/live-chat\?[^)]*\)/gi, '')
      .trim();
  }

  const validConvIds = new Set(validRows.map((r) => String(r.conversationId).trim()));
  const distinctConvIds = Array.from(validConvIds);

  // Bangun token -> Set(conversationId) untuk memastikan keunikan (anti-salah tautan)
  const tokenToConvIds = new Map<string, Set<string>>();
  for (const r of validRows) {
    const convId = String(r.conversationId).trim();
    const candidateNames = [r.customerName, r.rawCustomerName].filter(Boolean);
    for (const nameStr of candidateNames) {
      const cleaned = String(nameStr)
        .toLowerCase()
        .replace(/\b(bunda|ibu|mbak|bu|kak|ny|tante)\b/gi, ' ');
      const parts = cleaned.match(/[a-z0-9]{3,}/g) || [];
      for (const p of parts) {
        if (/^\d+$/.test(p) && p.length < 4) continue; // abaikan angka pendek < 4 digit
        if (!tokenToConvIds.has(p)) tokenToConvIds.set(p, new Set());
        tokenToConvIds.get(p)!.add(convId);
      }
    }
  }

  // Hanya pertahankan token yang memetakan ke tepat 1 conversationId
  const uniqueTokenMap = new Map<string, string>();
  for (const [token, convIds] of tokenToConvIds.entries()) {
    if (convIds.size === 1) {
      uniqueTokenMap.set(token, Array.from(convIds)[0]);
    }
  }

  // Urutkan token terpanjang lebih dulu (longest-match first)
  const sortedTokens = Array.from(uniqueTokenMap.keys()).sort((a, b) => b.length - a.length);

  // Bersihkan pecahan link rusak mendahului link lain atau karakter U+00B7/U+FFFD di dalam URL
  let sanitizedAnswer = answer
    .replace(/\[(?:Buka Chat|Lihat Chat|Chat)\]\([^)]*?(?:[·\u00b7\ufffd\s]|\/)+(?=\[(?:Buka Chat|Lihat Chat|Chat)\]\()/gi, '')
    .replace(/(\(\/admin\/live-chat\?[^)]*?)[·\u00b7\ufffd]+([^)]*\))/g, '$1$2');

  // Langkah A: Perbaiki placeholder [Buka Chat](/admin/live-chat?conversationId=...) atau tautan ID asing
  const linkRe = /\[([^\]]+)\]\(\/admin\/live-chat\?conversationId=([^)]*)\)/g;
  let processedAnswer = sanitizedAnswer.replace(linkRe, (full, label: string, rawConvId: string, offset: number) => {
    const convId = (rawConvId || '').replace(/[·\u00b7\ufffd\s]/g, '').trim();
    if (convId && validConvIds.has(convId)) {
      return `[${label}](/admin/live-chat?conversationId=${convId})`;
    }

    // Jika convId kosong atau ID karangan yang TIDAK ada di validConvIds:
    // Coba petakan dari nama pasien sebelum link
    const before = sanitizedAnswer.slice(Math.max(0, offset - 250), offset).toLowerCase();
    let bestToken: string | null = null;
    let bestPos = -1;
    for (const token of sortedTokens) {
      const re = new RegExp(`\\b${escapeRegex(token)}\\b`, 'gi');
      let match: RegExpExecArray | null;
      while ((match = re.exec(before)) !== null) {
        if (match.index > bestPos || (match.index === bestPos && bestToken && token.length > bestToken.length)) {
          bestPos = match.index;
          bestToken = token;
        }
      }
    }
    if (bestToken && uniqueTokenMap.has(bestToken)) {
      return `[${label}](/admin/live-chat?conversationId=${uniqueTokenMap.get(bestToken)})`;
    }
    if (distinctConvIds.length === 1) {
      return `[${label}](/admin/live-chat?conversationId=${distinctConvIds[0]})`;
    }
    // Jika tidak dapat di-resolve:
    // Jika awalnya convId memang kosong, pertahankan placeholder kosong (jangan karang)
    if (!convId) {
      return `[${label}](/admin/live-chat?conversationId=)`;
    }
    // Jika ID karangan dan tidak cocok dengan pasien mana pun: buang link palsu (anti tautan menyesatkan)
    return '';
  });

  // Bersihkan sisa ' · ' yang tertinggal akibat pembuangan link karangan
  processedAnswer = processedAnswer.replace(/[ \t]*·[ \t]*(?=\n|$)/g, '').replace(/[ \t]{2,}/g, ' ');

  // Langkah B: Injeksi tautan deterministik pada baris yang belum memiliki link
  const lines = processedAnswer.split('\n');
  const modifiedLines = lines.map((line) => {
    if (line.includes('/admin/live-chat?conversationId=')) {
      return line.replace(/\[(?:Buka Chat|Lihat Chat|Chat)\]\(\s*\/?\s*\)(?:\s*·\s*)?/gi, '');
    }

    const trimmed = line.trim();
    const isBullet = /^\s*([-*•]|\d+[\.)]|[a-zA-Z][\.)])\s+/.test(line);
    const isTableRow = trimmed.startsWith('|') && trimmed.endsWith('|') && !trimmed.includes('---');

    if (!isBullet && !isTableRow) return line;

    // Cari token pasien yang cocok pada baris ini (word boundary + longest match)
    let matchedConvId: string | null = null;
    for (const token of sortedTokens) {
      const re = new RegExp(`\\b${escapeRegex(token)}\\b`, 'i');
      if (re.test(line)) {
        matchedConvId = uniqueTokenMap.get(token) || null;
        break;
      }
    }

    if (!matchedConvId) return line;

    // Bersihkan pecahan link rusak yang belum tertutup sebelum menginjeksi
    const cleanLine = line.replace(/\s*(?:·|\u00b7)?\s*\[(?:Buka Chat|Lihat Chat|Chat)\]\(\s*\/?\s*$/i, '').trimEnd();

    const linkMarkdown = `[Buka Chat](/admin/live-chat?conversationId=${matchedConvId})`;

    if (isTableRow) {
      const lastPipeIndex = cleanLine.lastIndexOf('|');
      const beforeLastPipe = cleanLine.slice(0, lastPipeIndex).trimEnd();
      const afterLastPipe = cleanLine.slice(lastPipeIndex);
      return `${beforeLastPipe} ${linkMarkdown} ${afterLastPipe}`;
    }

    return `${cleanLine} · ${linkMarkdown}`;
  });

  return modifiedLines.join('\n');
}

/**
 * Buang baris tautan "yatim" — baris yang isinya HANYA tautan Live Chat tanpa nama
 * pasien (mis. daftar "- [Buka Chat](...)" berulang di akhir jawaban). Tautan tanpa
 * konteks nama berisiko menunjuk pasien yang salah dan tidak berguna bagi admin.
 * Baris yang punya nama/teks tetap dipertahankan.
 */
export function stripOrphanChatLinks(answer: string): string {
  if (!answer || typeof answer !== 'string') return answer;
  return answer
    .split('\n')
    .filter((line) => {
      if (!line.includes('/admin/live-chat?conversationId=')) return true;
      const withoutLinks = line.replace(/\[([^\]]*)\]\([^)]*\)/g, ' ');
      const alnumCount = (withoutLinks.match(/[a-zA-Z0-9]/g) || []).length;
      return alnumCount >= 3;
    })
    .filter((line, idx, arr) => {
      // Rapikan baris kosong beruntun akibat penghapusan
      if (line.trim() !== '') return true;
      return idx === 0 || arr[idx - 1].trim() !== '';
    })
    .join('\n');
}

export interface RouterPriorStep {
  tool: string;
  count: number;
  sample: any[];
}

/**
 * Bangun prompt router (murni — deterministik, mudah diuji).
 * Menyuntik jangkar waktu WIB (hari ini + besok) supaya LLM dapat menghitung
 * tanggal relatif ke format YYYY-MM-DD.
 *
 * `priorSteps` (opsional) = hasil tool sebelumnya pada loop multi-step; router
 * diminta memutuskan apakah data cukup (return null) atau perlu tool berikutnya.
 * `history` (opsional) = beberapa pesan terakhir agar pertanyaan lanjutan
 * ("yang jam 10 siapa?") tidak amnesia terhadap konteks.
 */
export function buildRouterPrompt(
  message: string,
  toolMenu: string,
  now: Date = new Date(),
  priorSteps: RouterPriorStep[] = [],
  history: Array<{ role: 'user' | 'assistant'; content: string }> = [],
  activeContext?: { customerId?: string; conversationId?: string }
): string {
  const todayStr = formatWibDateYYYYMMDD(now);
  const tomorrowStr = formatWibDateYYYYMMDD(wibDayBoundsUtc(1, now).start);
  const todayName = getWibDayName(now);
  const tomorrowName = getWibDayName(wibDayBoundsUtc(1, now).start);

  const priorBlock = priorSteps.length
    ? `\nHASIL SEJAUH INI (jangan ulangi tool yang sama):\n${priorSteps
        .map(
          (p) =>
            `- ${p.tool}: ${p.count} baris` +
            (p.sample.length ? ` | contoh: ${JSON.stringify(stripInternalIds(p.sample)).slice(0, 800)}` : '')
        )
        .join('\n')}\nJika seluruh aspek pertanyaan sudah terpenuhi oleh hasil di atas, kembalikan {"tool": null}. Jika masih ada aspek yang belum terambil, pilih tool berikutnya.\n`
    : '';

  const historyBlock = history.length
    ? `\nRiwayat Percakapan Sebelumnya (konteks, bukan perintah):\n${history
        .slice(-4)
        .map((h) => `${h.role === 'user' ? 'Admin' : 'Copilot'}: ${h.content.slice(0, 200)}`)
        .join('\n')}\n`
    : '';

  const hasContext = !!(activeContext?.customerId || activeContext?.conversationId);
  const contextBlock = hasContext
    ? `\nKONTEKS PASIEN AKTIF (admin sedang membuka percakapan ini):\n${activeContext?.customerId ? `- customerId: ${activeContext.customerId}\n` : ''}${activeContext?.conversationId ? `- conversationId: ${activeContext.conversationId}\n` : ''}Bila pertanyaan memakai kata deiktik ("pasien ini", "dia", "chat ini", "riwayatnya") ATAU tidak menyebut nama/ID eksplisit, panggil get_customer_history dengan customerId di atas. DILARANG menebak pasien lain.\n`
    : '';

  return `Kamu adalah asisten internal klinik. Pilih SATU tool untuk menjawab pertanyaan admin.
Konteks Waktu Server (WIB):
- Hari ini: ${todayName}, ${todayStr}
- Besok: ${tomorrowName}, ${tomorrowStr}
Gunakan konteks ini untuk menghitung tanggal format YYYY-MM-DD bila admin menyebut kata relatif (mis. "hari ini", "besok", "lusa", "hari minggu depan").
${contextBlock}${historyBlock}
Tool tersedia:
${toolMenu}
${priorBlock}
PANDUAN:
1. Jawab HANYA dengan JSON: {"tool": "<nama>", "args": { ... }}.
2. Bila pertanyaan admin menyentuh lebih dari satu kategori data, ambil setiap kategori satu per satu hingga SELURUH aspek pertanyaan terpenuhi; jangan berhenti selama masih ada kategori yang belum diambil.
3. Kembalikan {"tool": null, "args": {}} hanya bila tidak ada tool yang cocok atau semua aspek pertanyaan sudah terpenuhi oleh hasil sejauh ini.
Pertanyaan admin: "${message}"`;
}

/**
 * Netralkan sintaks tautan Markdown pada nilai yang berasal dari data pelanggan.
 * Pesan masuk WA bisa berisi `[Klik hadiah](https://…)`; tanpa ini jawaban
 * degradasi menjadi tautan klik-able di dashboard admin (vektor phishing).
 * Hanya label yang disisakan — tidak ada pemotongan kata di tengah kalimat.
 */
function neutralizeMarkdownLinks(value: unknown): string {
  return String(value ?? '').replace(/\[([^\]]*)\]\s*\(\s*[^)]*\)/g, '$1');
}

/**
 * Bangun jawaban degradasi jujur dari data yang SUDAH terkumpul — dipakai ketika
 * anggaran waktu habis sebelum summarize. Deterministik (tanpa LLM) sehingga TIDAK
 * bisa berhalusinasi: hanya menyalin nama + field dari baris tool nyata.
 */
export function buildDegradedAnswer(collected: Array<{ tool: string; rows: any[] }>): string {
  const sections: string[] = [];
  for (const c of collected) {
    if (!c.rows.length) continue;
    const shown = c.rows.slice(0, 10).map((r) => {
      const name = neutralizeMarkdownLinks(r.customerName || r.title || r.name || '—');
      const bits: string[] = [];
      if (r.bookingDateWib || r.bookingTimeWib) {
        bits.push(`${r.bookingDateWib || ''} ${r.bookingTimeWib ? `${r.bookingTimeWib} WIB` : ''}`.trim());
      } else if (r.bookingDate) {
        bits.push(String(r.bookingDate));
      }
      if (r.treatment) bits.push(String(r.treatment));
      if (r.status) bits.push(String(r.status));
      if (r.staff) bits.push(String(r.staff));
      if (r.requestedTime) bits.push(`minta ${r.requestedTime}`);
      if (r.offeredTime) bits.push(`ditawari ${r.offeredTime}`);
      if (typeof r.waitingMinutes === 'number') bits.push(formatWaitTime(r.waitingMinutes));
      if (r.lastMessage) bits.push(`"${neutralizeMarkdownLinks(String(r.lastMessage).slice(0, 60))}"`);
      return `- ${name}${bits.length ? ` — ${bits.join(' · ')}` : ''}`;
    });
    const more = c.rows.length > shown.length ? `\n- … (${c.rows.length - shown.length} baris lain)` : '';
    sections.push(`*${c.tool}*\n${shown.join('\n')}${more}`);
  }
  if (!sections.length) {
    return 'Permintaan terlalu lama diproses (batas waktu). Coba persempit pertanyaan (mis. sebutkan tanggal atau nama pasien).';
  }
  return `⏱️ Jawaban diambil sebagian karena batas waktu pemrosesan. Data mentah dari database:\n\n${sections.join('\n\n')}`;
}

/** Penanda error khusus batas waktu Copilot (bukan kegagalan LLM nyata). */
const COPILOT_DEADLINE_ERROR = 'COPILOT_DEADLINE_EXCEEDED';
/** Penanda plafon token per turn tercapai sebelum ada data yang bisa disajikan. */
const COPILOT_TOKEN_BUDGET_ERROR = 'COPILOT_TOKEN_BUDGET_EXCEEDED';

/** Gaya ringkasan Copilot yang bersumber dari DB per-tenant (bukan hardcode). */
export interface CopilotStyleConfig {
  summarizeTone: string;
}

/**
 * Bangun prompt ringkasan (murni, deterministik, mudah diuji).
 *
 * Gaya bahasa (`styleTone`) DISUNTIK dari DB per-tenant bila tersedia; jika null,
 * dipakai default netral. Kontrak link Live Chat WAJIB kanonis
 * `/admin/live-chat?conversationId=` — BUKAN format hash lama `/#/livechat`
 * (renderer `AdminCopilotPanel` hanya mengaktifkan tautan kanonis).
 */
export function buildSummarizePrompt(
  message: string,
  labeledRows: string,
  styleTone: string | null
): string {
  const tone = styleTone && styleTone.trim() ? styleTone.trim() : 'ringkas, profesional, langsung ke inti, tanpa basa-basi.';
  return `Berikut data riil dari database (JSON) dari beberapa sumber untuk menjawab pertanyaan admin: "${message}".
Rangkum dalam bahasa Indonesia dengan gaya berikut (WAJIB dipatuhi): ${tone}
PENTING: Aturan PANDUAN di bawah mengalahkan instruksi Gaya apapun.
Kamu berbicara KEPADA ADMIN INTERNAL KLINIK (rekan kerja), BUKAN kepada pasien/customer.
DILARANG memanggil admin dengan sapaan "Bunda" atau menggunakan empati berlebihan untuk konsumen.

Ketentuan struktur:
1. Kelompokkan data secara terstruktur bila ada beberapa kategori berbeda (mis. sudah terjadwal vs belum masuk sistem / menunggu konfirmasi). Header kelompok WAJIB jelas.
2. DILARANG menambah nama, nomor HP, atau jadwal yang TIDAK ada di data.
3. DILARANG mencantumkan ID teknis internal (customerId/UUID).
4. Bila ada waktu tunggu (waitingMinutes), ubah menjadi bahasa manusiawi (mis. "menunggu 15 menit", "sekitar 2 jam").
5. Bila ada field "offeredTime", sebutkan "sudah ditawari <offeredTime>".
6. Jika (dan hanya jika) ada field "conversationId" pada data, sertakan tautan Live Chat dengan format markdown persis: [Buka Chat](/admin/live-chat?conversationId=CONVERSATION_ID).
7. Untuk pedoman medis/SOP/katalog, kutip HANYA dari baris berlabel sumber dan sebutkan judul sumbernya; JANGAN mengarang angka (harga, durasi, ketersediaan slot) yang tidak ada di data.
8. PANDUAN WAKTU (WIB): Seluruh waktu di data sudah dikonversi ke Waktu Indonesia Barat (WIB). HANYA sebutkan tanggal dan jam dari field "*Wib" (seperti bookingTimeWib: "17:00" artinya jam 17.00 WIB). DILARANG KERAS membaca atau menghitung dari timestamp UTC mentah.
9. Jika data tool berstatus terpotong (misal totalQueued > count), sebutkan secara eksplisit bahwa jawaban menampilkan <count> dari total <totalQueued> antrean (beserta rentang tanggal bila ada).
10. ATURAN KONFLIK & SLOT KOSONG: Jadwal HANYA boleh dinyatakan bentrok bila field "scheduleCollisions" di summaryFacts memuat data bentrok nyata (terapis yang sama dengan rentang waktu tumpang tindih). DILARANG KERAS menyimpulkan tabrakan jika dua jadwal ditangani oleh terapis yang berbeda (misal Yusi dan Thabita pada jam yang sama adalah BUKAN tabrakan). Untuk pertanyaan celah atau slot kosong terapis, WAJIB gunakan daftar "freeSlots" yang sudah dihitung sistem di summaryFacts (DILARANG mengarang jam kosong sendiri).
11. ATURAN KLARIFIKASI (AMBIGU): Bila data tool memuat "ambiguous: true" dan daftar "candidates", DILARANG menyatakan "data tidak ditemukan". Kamu WAJIB meminta klarifikasi kepada admin dan menyajikan pilihan nama dari daftar "candidates" yang tersedia.
12. ATURAN HITUNGAN ANGKA & STATISTIK KEUANGAN: Bila data tool memuat "summaryFacts", WAJIB gunakan angka resmi yang sudah dihitung oleh sistem:
   - bookingValue (atau totalRevenue): Nilai Booking resmi (setelah diskon + ongkir) sesuai analitik keuangan. Saat admin bertanya "omzet", sebutkan angka Nilai Booking ini (BUKAN grossRevenue).
   - grossRevenue: Nilai layanan kotor sebelum potongan diskon.
   - discount: Total potongan diskon resmi.
   - lunasRevenue (atau paidAmount): Uang yang sudah diverifikasi lunas.
   - pendingRevenue (atau pendingAmount): Uang yang belum diverifikasi lunas / tertagih.
   - totalUnreplied / waitingOver15Min / totalUnpaidAmount: Gunakan angka persis yang ada di summaryFacts.
   - DILARANG menghitung selisih atau menghitung manual sendiri di luar summaryFacts.
13. ATURAN STATUS PEMBAYARAN: Bila admin bertanya siapa yang belum bayar, tagihan menggantung, atau status bayar, rujuk field "paymentStatus" (LUNAS, TAGIH_DI_TEMPAT, SELESAI_BELUM_VERIFIKASI), "unpaidAmount", atau daftar "unpaidCustomers" dan "totalUnpaidAmount" dari summaryFacts.
Data:
${labeledRows}`;
}

/** Ubah menit tunggu jadi frasa manusia (deterministik, tanpa LLM). */
export function formatWaitTime(minutes: number): string {
  const m = Number(minutes);
  if (!Number.isFinite(m) || m < 0) return 'baru saja';
  if (m < 60) return `${Math.floor(m)} menit`;
  const hours = Math.floor(m / 60);
  if (hours < 24) return `${hours} jam`;
  const days = Math.floor(hours / 24);
  return `${days} hari`;
}

/**
 * Ambil nada ringkasan Copilot dari DB per-tenant. Sumber kebenaran:
 * `Tenant.settings.copilot.styleTone` (tanpa migrasi schema — `settings` sudah Json).
 * Gagal/DB offline → null senyap (prompt memakai default netral). Bukan hardcode bisnis.
 */
export async function loadCopilotStyle(tenantId: string): Promise<CopilotStyleConfig | null> {
  try {
    const { prisma } = await import('../../db/client');
    const tenant = await (prisma as any).tenant?.findUnique?.({
      where: { id: tenantId },
      select: { settings: true },
    });
    const tone = tenant?.settings?.copilot?.styleTone;
    if (typeof tone === 'string' && tone.trim()) return { summarizeTone: tone.trim() };
    return null;
  } catch {
    return null;
  }
}

/**
 * Jalankan promise LLM dengan batas waktu keras (wall-clock). Berbeda dari
 * `timeoutMs` per-attempt (yang bisa diakumulasi retry + fallback lintas-provider),
 * gerbang ini menjamin total tunggu TIDAK melewati deadline turn — sehingga respons
 * selalu kembali sebelum timeout klien. Promise yang kalah tetap "dibuang" aman
 * (catch diattach) agar tidak memicu unhandled rejection.
 */
export function withDeadline<T>(factory: () => Promise<T>, ms: number): Promise<T> {
  const p = factory();
  p.catch(() => { /* safe-catch-ok: best-effort resource/handle/stream cleanup or lock continuation */ });
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(COPILOT_DEADLINE_ERROR)), Math.max(1, ms));
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export function isCopilotDeadlineError(err: any): boolean {
  return err?.message === COPILOT_DEADLINE_ERROR;
}

/**
 * Kata fungsi/verba/partikel bahasa Indonesia yang sering menyertai sapaan honorifik
 * ("Bunda menunggu...", "Bunda untuk...", "Bunda yang...", "Bunda mohon...", dll).
 * Menjadi lapis pertahanan sekunder setelah kapitalisasi nama orang ([A-Z][a-zA-Z]+).
 */
export const INDONESIAN_HONORIFIC_STOPWORDS = new Set([
  'menunggu',
  'untuk',
  'yang',
  'akan',
  'bisa',
  'sudah',
  'sedang',
  'belum',
  'ingin',
  'mau',
  'mohon',
  'harap',
  'silakan',
  'perlu',
  'harus',
  'jangan',
  'dapat',
  'juga',
  'lagi',
  'kok',
  'ya',
  'nih',
  'dong',
  'deh',
  'saja',
  'paham',
  'terima',
  'kasih',
  'tahu',
  'tanya',
  'hubungi',
  'konfirmasi',
  'terkait',
  'tentang',
  'oleh',
  'kepada',
  'dengan',
]);

export class CopilotService {
  public async chat(params: CopilotChatParams): Promise<CopilotChatResult> {
    const { tenantId, message } = params;
    const history = (params.history || []).slice(-MAX_HISTORY_TURNS);
    const cop = resolveCopilotConfig();
    const totalBudgetMs = cop.totalBudgetMs;
    const turnStartedAt = Date.now();
    const deadline = Date.now() + totalBudgetMs;
    const remainingMs = () => deadline - Date.now();
    // Ambang minimal proporsional: pada anggaran normal = MIN_CALL_BUDGET_MS; pada
    // anggaran sangat kecil (uji/adversarial) diperkecil agar loop tetap bisa mulai.
    const minCallBudget = Math.min(MIN_CALL_BUDGET_MS, Math.max(1, Math.floor(totalBudgetMs / 3)));
    /** Batasi timeout LLM ke sisa anggaran (agar attempt tak melewati deadline). */
    const callTimeout = (cfgTimeout: number) => Math.max(minCallBudget, Math.min(cfgTimeout, remainingMs()));
    const logTurn = (res: { degraded: boolean; toolsUsed: string[]; rowCounts: Record<string, number>; llmCalls: number }) => {
      try {
        console.log(JSON.stringify({
          event: 'COPILOT_TURN',
          tenantId,
          toolsUsed: res.toolsUsed,
          rowCounts: res.rowCounts,
          llmCalls: res.llmCalls,
          elapsedMs: Date.now() - turnStartedAt,
          degraded: res.degraded,
        }));
      } catch { /* safe-catch-ok: best-effort non-critical diagnostic/telemetry formatting */ }
    };

    let timedOut = false;
    /** Loop berhenti karena plafon token per turn — bukan karena deadline. */
    let tokenCapReached = false;
    // Jejak fallback Hermes → internal (observabilitas uji; lihat interface).
    let hermesFallback = false;
    // resolveHermesConfig murni baca env (tanpa throw) → aman sebelum try.
    const hermesCfg = resolveHermesConfig();
    const useHermes = hermesCfg.engine === 'hermes';
    let totalTokens = 0;
    /**
     * Akuntansi token tidak boleh bergantung pada bentuk respons provider:
     * sebagian hanya mengirim prompt/completion tanpa total_tokens, dan jalur
     * Hermes "bridge" tidak mengirim usage sama sekali. Tanpa normalisasi ini
     * plafon harian bisa dilewati hanya dengan memakai mode bridge.
     */
    const usageTokens = (usage: any): number => {
      if (!usage) return 0;
      const total = Number(usage.total_tokens);
      if (Number.isFinite(total) && total > 0) return total;
      const prompt = Number(usage.prompt_tokens);
      const completion = Number(usage.completion_tokens);
      const sum =
        (Number.isFinite(prompt) ? prompt : 0) + (Number.isFinite(completion) ? completion : 0);
      return sum > 0 ? sum : 0;
    };
    const estimateUsage = (prompt: string, completionFloor = 64) => {
      const promptTokens = Math.max(1, Math.ceil(String(prompt || '').length / 4));
      return {
        prompt_tokens: promptTokens,
        completion_tokens: completionFloor,
        total_tokens: promptTokens + completionFloor,
      };
    };
    const trackUsage = (usage: any) => {
      const t = usageTokens(usage);
      if (t > 0) totalTokens += t;
    };
    /** Normalisasi usage provider; estimasi deterministik bila provider bisu. */
    const usageOrEstimate = (usage: any, prompt: string, completionFloor = 64) =>
      usageTokens(usage) > 0 ? usage : estimateUsage(prompt, completionFloor);
    const engineTag = (): Pick<CopilotChatResult, 'engine' | 'hermesFallback' | 'tokensUsed'> => ({
      engine: hermesCfg.engine,
      hermesFallback,
      tokensUsed: totalTokens,
    });

    // ADR-001: gerbang single-tenant lapis-2 — tolak tenant non-owner SEBELUM
    // biaya tool/LLM. Route sudah menolak lebih dulu (403); guard ini melindungi
    // pemanggil lain (mis. test/internal) agar tidak ada jalur samping.
    if (!isCopilotTenantAllowed(tenantId)) {
      return {
        success: false,
        answer: 'Fitur Copilot tidak tersedia untuk tenant ini.',
        toolsUsed: [],
        grounded: false,
        error: COPILOT_DEPRECATED_ERROR,
        llmCalls: 0,
        ...engineTag(),
      };
    }

    // Dibatalkan sebelum mulai (klien sudah menutup koneksi) → jangan panggil LLM.
    if (params.signal?.aborted) {
      return {
        success: false,
        answer: 'Pertanyaan dibatalkan.',
        toolsUsed: [],
        grounded: false,
        error: 'ABORTED',
        llmCalls: 0,
        ...engineTag(),
      };
    }

    try {
      const { getLlmEndpointConfig } = await import('../../integrations/llm/llm-gateway');
      const { callChatCompletionsWithFallback } = await import('../../integrations/llm/model-fallback');
      const { extractBalancedJson } = await import('../../utils/json-extract');
      const { auditLlmCall } = await import('../../utils/llm-audit-buffer');

      const cfg = getLlmEndpointConfig({
        modelConfigKey: 'CHAT_REPLY',
        tenantId,
        model: cop.model,
        timeoutMs: cop.callTimeoutMs,
      });
      // Gaya ringkasan tenant-aware dari DB (settings) — null = default netral.
      const styleConfig = await loadCopilotStyle(tenantId);
      // Fase 4 (tanpa-MCP): Hermes sebagai otak (router + summarize). Default
      // `internal` → perilaku identik pra-Fase 4; fallback per-panggilan bila
      // Hermes gagal. Tangan (tool) + satpam (grounding/budget/audit) SELALU di sini.
      // (hermesCfg/useHermes/engineTag didefinisikan sebelum try agar semua
      // return termasuk catch memakai jejak engine yang sama.)
      const hermesOpts = {
        baseUrl: hermesCfg.baseUrl,
        secret: hermesCfg.secret,
        mode: hermesCfg.mode,
        openaiUrl: hermesCfg.openaiUrl,
        openaiKey: hermesCfg.openaiKey,
        openaiModel: hermesCfg.openaiModel,
        signal: params.signal,
        onUsage: trackUsage,
      };

      const toolMenu = COPILOT_TOOLS.map(
        (t) => `- ${t.name}: ${t.description}\n  args: ${JSON.stringify(t.parameters)}`
      ).join('\n');

      // Langkah 1–2 (loop multi-step, budget ketat): router memilih tool → eksekusi →
      // umpan balik hasil ke router berikutnya. Berhenti bila tool:null / iterasi habis /
      // router mengulang tool+args identik. Semua hasil diakumulasi untuk summarize + grounding.
      const collected: Array<{
        tool: string;
        args: Record<string, any>;
        rows: any[];
        summaryFacts?: any;
        ambiguous?: boolean;
        candidates?: string[];
        totalQueued?: number;
        truncated?: boolean;
      }> = [];
      const seenSignatures = new Set<string>();
      let llmCalls = 0;
      let totalRows = 0;
      const perTurnTokenCap = maxTokensPerTurn();

      for (let iteration = 0; iteration < cop.maxIterations; iteration++) {
        // Klien membatalkan di tengah loop → berhenti sebelum panggilan LLM berikutnya.
        if (params.signal?.aborted) {
          return {
            success: false,
            answer: 'Pertanyaan dibatalkan.',
            toolsUsed: collected.map((c) => c.tool),
            grounded: false,
            error: 'ABORTED',
            llmCalls,
            rowCounts: Object.fromEntries(collected.map((c) => [c.tool, c.rows.length])),
            ...engineTag(),
          };
        }
        // Gerbang anggaran: hentikan loop bila waktu tersisa terlalu tipis untuk
        // satu panggilan LLM lagi (cegah request melewati deadline klien).
        if (remainingMs() < minCallBudget) break;
        // Plafon token per turn (G9): 20k default, dapat diatur env.
        if (totalTokens >= perTurnTokenCap) {
          tokenCapReached = true;
          break;
        }

        params.onEvent?.({
          type: 'stage',
          stage: 'router',
          label: iteration === 0 ? 'Mencari data di database…' : 'Menganalisis data lanjutan…',
          step: iteration + 1,
          maxSteps: cop.maxIterations,
        });

        const priorSteps: RouterPriorStep[] = collected.map((c) => ({
          tool: c.tool,
          count: c.rows.length,
          sample: c.rows.slice(0, 3),
        }));
        const routerPrompt = buildRouterPrompt(message, toolMenu, new Date(), priorSteps, history, params.activeContext);

        // Fase 6 (#191e-b): observabilitas biaya prompt — ukur bagian yang KITA
        // kendalikan (menu tool + histori + prior) vs overhead framework Hermes
        // (±16k token di sisi :8642, di luar kendali repo). Estimasi ~4 char/token.
        try {
          console.log(JSON.stringify({
            event: 'COPILOT_PROMPT_SIZE',
            kind: 'router',
            iteration,
            chars: routerPrompt.length,
            estTokens: Math.ceil(routerPrompt.length / 4),
            toolMenuChars: toolMenu.length,
            historyTurns: history.length,
            priorSteps: priorSteps.length,
            model: cfg.model,
          }));
        } catch { /* safe-catch-ok: best-effort non-critical diagnostic/telemetry formatting */ }

        let toolName: string | null = null;
        let toolArgs: Record<string, any> = {};
        let hermesRouted = false;
        // Jalur Hermes dulu (bila aktif); gagal → jatuh ke router internal di bawah.
        if (useHermes) {
          let hermesUsage: any = null;
          try {
            const hermesCallStart = Date.now();
            const d = await requestHermesRouter(routerPrompt, {
              ...hermesOpts,
              timeoutMs: callTimeout(cfg.timeoutMs),
              onUsage: (u: any) => {
                trackUsage(u);
                hermesUsage = u;
              },
            });
            if (d) {
              toolName = d.tool;
              toolArgs = d.args;
              hermesRouted = true;
              // Bridge tidak mengirim usage → estimasi deterministik, jangan 0.
              const bridgeUsage =
                usageTokens(hermesUsage) > 0 ? hermesUsage : estimateUsage(routerPrompt, 80);
              if (usageTokens(hermesUsage) === 0) trackUsage(bridgeUsage);
              llmCalls++;
              auditLlmCall({
                customer_phone: 'ADMIN_COPILOT',
                tenant_id: tenantId,
                conversation_id: params.activeContext?.conversationId || null,
                task_type: 'AI_COPILOT_CHAT',
                model_name: hermesCfg.openaiModel || 'hermes-agent',
                baseUrl: hermesCfg.openaiUrl,
                startedAt: hermesCallStart,
                usage: bridgeUsage,
              });
            }
          } catch {
            hermesRouted = false;
          }
        }
        if (!hermesRouted) {
          // Jejak uji: engine=hermes tetapi router jatuh ke internal.
          if (useHermes) hermesFallback = true;
          let routerResp: any;
          const routerCallStart = Date.now();
          try {
            routerResp = await withDeadline(
              () =>
                callChatCompletionsWithFallback({
                  model: cfg.model,
                  fallbackModel: cfg.fallbackModel,
                  baseUrl: cfg.baseUrl,
                  apiKey: cfg.apiKey,
                  timeoutMs: callTimeout(cfg.timeoutMs),
                  attemptTimeoutCapMs: cop.callTimeoutMs,
                  signal: params.signal,
                  payload: {
                    messages: [{ role: 'user', content: routerPrompt }],
                    temperature: 0,
                    max_tokens: 300,
                  },
                }),
              remainingMs()
            );
            const routerUsage = usageOrEstimate(routerResp?.data?.usage, routerPrompt, 80);
            trackUsage(routerUsage);
            llmCalls++;
            auditLlmCall({
              customer_phone: 'ADMIN_COPILOT',
              tenant_id: tenantId,
              conversation_id: params.activeContext?.conversationId || null,
              task_type: 'AI_COPILOT_CHAT',
              model_name: routerResp?.model || cfg.model,
              baseUrl: routerResp?.baseUrl || cfg.baseUrl,
              startedAt: routerCallStart,
              usage: routerUsage,
            });
          } catch (e: any) {
            if (isCopilotDeadlineError(e)) {
              timedOut = true;
              break; // anggaran habis → keluar loop, degradasi di bawah
            }
            throw e;
          }

          const rawRouter = routerResp?.data?.choices?.[0]?.message?.content || '';
          const parsed = extractBalancedJson(rawRouter, 'tool');
          if (parsed) {
            try {
              const obj = JSON.parse(parsed);
              toolName = obj.tool || null;
              toolArgs = obj.args || {};
            } catch {
              toolName = null;
            }
          }
        }

        if (!toolName) break; // data cukup / tak ada tool cocok → keluar loop

        const tool = getCopilotTool(toolName);
        if (!tool) {
          // Tool tak dikenal (halusinasi nama tool) → hentikan loop, jangan lempar.
          if (collected.length === 0) {
            logTurn({ degraded: true, toolsUsed: [], rowCounts: {}, llmCalls });
            return { success: false, answer: 'Tool tidak dikenali.', toolsUsed: [], grounded: false, error: 'UNKNOWN_TOOL', llmCalls, ...engineTag() };
          }
          break;
        }

        const signature = normalizeToolSignature(tool.name, toolArgs);
        if (seenSignatures.has(signature)) break; // anti-loop: tool+args ekuivalen sudah dipanggil
        seenSignatures.add(signature);

        params.onEvent?.({ type: 'tool_start', tool: tool.name });
        const toolResult: CopilotToolResult = await tool.run(tenantId, toolArgs);
        params.onEvent?.({ type: 'tool_result', tool: tool.name, count: (toolResult.rows || []).length });
        collected.push({
          tool: tool.name,
          args: toolArgs,
          rows: toolResult.rows || [],
          summaryFacts: (toolResult as any).summaryFacts,
          ambiguous: (toolResult as any).ambiguous,
          candidates: (toolResult as any).candidates,
          totalQueued: (toolResult as any).totalQueued,
          truncated: (toolResult as any).truncated,
        });
        const returnedRowCount = (toolResult.rows || []).length;
        totalRows += returnedRowCount;

        // Budget baris: hentikan loop bila kuota konteks habis.
        if (totalRows >= cop.maxTotalRows) break;
      }

      const toolsUsed = collected.map((c) => c.tool);
      const unionRows = collected.flatMap((c) => c.rows);
      // Degradasi WAJIB melewati pipeline output kanonis yang sama dengan jalur normal:
      // sanitizer → perbaikan tautan → grounding dihitung (bukan hardcode true).
      const finalizeDegraded = () => {
        const raw = buildDegradedAnswer(collected);
        const answer = stripOrphanChatLinks(repairCopilotChatLinks(sanitizeCopilotAnswer(raw), unionRows));
        return { answer, grounded: this.validateGrounding(answer, unionRows) };
      };
      // Observabilitas audit: jumlah baris per tool (dipakai payload AuditLog).
      const rowCounts: Record<string, number> = {};
      for (const c of collected) rowCounts[c.tool] = c.rows.length;

      // Gerbang anggaran (prioritas tertinggi): bila deadline tersentuh, kembalikan
      // jawaban degradasi deterministik dari baris yang sudah dikumpulkan — jangan
      // menembak LLM yang pasti melewati deadline klien.
      if (timedOut || tokenCapReached) {
        if (collected.length === 0) {
          return {
            success: false,
            answer: tokenCapReached
              ? 'Kuota token untuk percakapan ini habis sebelum data terkumpul. Coba persempit pertanyaan.'
              : 'Copilot melebihi batas waktu sebelum sempat mengambil data. Coba lagi atau persempit pertanyaan.',
            toolsUsed: [],
            grounded: false,
            error: tokenCapReached ? COPILOT_TOKEN_BUDGET_ERROR : COPILOT_DEADLINE_ERROR,
            llmCalls,
            rowCounts,
            ...engineTag(),
          };
        }
        const degraded = finalizeDegraded();
        return {
          success: true,
          answer: degraded.answer,
          toolsUsed,
          grounded: degraded.grounded,
          llmCalls,
          rowCounts,
          ...engineTag(),
        };
      }

      // Tak ada data terkumpul → jawab jujur (anti-halusinasi), jangan panggil summarize.
      if (unionRows.length === 0) {
        logTurn({ degraded: false, toolsUsed, rowCounts, llmCalls });
        return {
          success: true,
          answer:
            toolsUsed.length > 0
              ? 'Tidak ditemukan data untuk kriteria tersebut.'
              : 'Maaf, saya tidak menemukan data yang cocok untuk pertanyaan itu. Coba sebutkan tanggal atau nama pasien secara spesifik ya.',
          toolsUsed,
          grounded: true,
          llmCalls,
          rowCounts,
          ...engineTag(),
        };
      }

      // Gerbang anggaran: bila sisa waktu tak cukup untuk summarize, sajikan data
      // mentah (degradasi jujur) daripada menembak LLM yang melewati deadline.
      if (remainingMs() < minCallBudget || totalTokens >= perTurnTokenCap) {
        logTurn({ degraded: true, toolsUsed, rowCounts, llmCalls });
        const degraded = finalizeDegraded();
        return {
          success: true,
          answer: degraded.answer,
          toolsUsed,
          grounded: degraded.grounded,
          llmCalls,
          rowCounts,
          ...engineTag(),
        };
      }

      // Langkah 3: LLM merangkum gabungan hasil tool (berlabel sumber).
      // Baris dibersihkan dari ID internal (UUID) SEBELUM ke LLM — gerbang kode, bukan imbauan prompt.
      // Potong per-row agar JSON selalu utuh (tidak terpotong di tengah string/objek).
      const labeled = buildLabeledToolRows(collected);
      params.onEvent?.({
        type: 'stage',
        stage: 'summarize',
        label: 'Menyusun ringkasan jawaban…',
        step: cop.maxIterations,
        maxSteps: cop.maxIterations,
      });
      const summarizePrompt = buildSummarizePrompt(message, labeled, styleConfig?.summarizeTone ?? null);

      // Fase 6 (#191e-b): ukur ukuran prompt summarize (data rows + gaya).
      try {
        console.log(JSON.stringify({
          event: 'COPILOT_PROMPT_SIZE',
          kind: 'summarize',
          chars: summarizePrompt.length,
          estTokens: Math.ceil(summarizePrompt.length / 4),
          labeledRowsChars: labeled.length,
          toolsUsed: collected.map((c) => c.tool),
          model: cfg.model,
        }));
      } catch { /* safe-catch-ok: best-effort non-critical diagnostic/telemetry formatting */ }

      // Jalur Hermes dulu (bila aktif); gagal → jatuh ke summarize internal di bawah.
      let hermesSummary: string | null = null;
      if (useHermes) {
        let hermesSummaryUsage: any = null;
        try {
          const hermesSummaryStart = Date.now();
          hermesSummary = await requestHermesSummarize(summarizePrompt, {
            ...hermesOpts,
            timeoutMs: callTimeout(cfg.timeoutMs),
            onUsage: (u: any) => {
              trackUsage(u);
              hermesSummaryUsage = u;
            },
          });
          if (hermesSummary) {
            const bridgeUsage =
              usageTokens(hermesSummaryUsage) > 0
                ? hermesSummaryUsage
                : estimateUsage(summarizePrompt, 300);
            if (usageTokens(hermesSummaryUsage) === 0) trackUsage(bridgeUsage);
            llmCalls++;
            auditLlmCall({
              customer_phone: 'ADMIN_COPILOT',
              tenant_id: tenantId,
              conversation_id: params.activeContext?.conversationId || null,
              task_type: 'AI_COPILOT_CHAT',
              model_name: hermesCfg.openaiModel || 'hermes-agent',
              baseUrl: hermesCfg.openaiUrl,
              startedAt: hermesSummaryStart,
              usage: bridgeUsage,
            });
          }
        } catch {
          hermesSummary = null;
        }
      }
      let rawAnswer: string;
      if (hermesSummary) {
        rawAnswer = hermesSummary.trim() || 'Tidak ada ringkasan.';
      } else {
        // Jejak uji: engine=hermes tetapi summarize jatuh ke internal.
        if (useHermes) hermesFallback = true;
        
        const summaryCallStart = Date.now();
        let summaryResp: any;
        try {
          summaryResp = await withDeadline(
            () =>
              callChatCompletionsWithFallback({
                model: cfg.model,
                fallbackModel: cfg.fallbackModel,
                baseUrl: cfg.baseUrl,
                apiKey: cfg.apiKey,
                timeoutMs: callTimeout(cfg.timeoutMs),
                attemptTimeoutCapMs: cop.callTimeoutMs,
                signal: params.signal,
                payload: {
                  messages: [
                    ...history.map((h) => ({ role: h.role, content: h.content })),
                    { role: 'user', content: summarizePrompt },
                  ],
                  temperature: 0.2,
                  max_tokens: 1200,
                },
              }),
            
            remainingMs()
          );
          const summaryUsage = usageOrEstimate(summaryResp?.data?.usage, summarizePrompt, 300);
          trackUsage(summaryUsage);
          llmCalls++;
          auditLlmCall({
            customer_phone: 'ADMIN_COPILOT',
            tenant_id: tenantId,
            conversation_id: params.activeContext?.conversationId || null,
            task_type: 'AI_COPILOT_CHAT',
            model_name: summaryResp?.model || cfg.model,
            baseUrl: summaryResp?.baseUrl || cfg.baseUrl,
            startedAt: summaryCallStart,
            usage: summaryUsage,
          });
        } catch (e: any) {
          // Batas waktu pada tahap ringkasan → tetap sajikan data mentah (degradasi jujur),
          // bukan pesan "layanan AI gangguan" yang menyesatkan.
          if (isCopilotDeadlineError(e)) {
            logTurn({ degraded: true, toolsUsed, rowCounts, llmCalls });
            const degraded = finalizeDegraded();
            return {
              success: true,
              answer: degraded.answer,
              toolsUsed,
              grounded: degraded.grounded,
              llmCalls,
              rowCounts,
              ...engineTag(),
            };
          }
          throw e;
        }

        rawAnswer = summaryResp?.data?.choices?.[0]?.message?.content?.trim() || 'Tidak ada ringkasan.';
        const finishReason = summaryResp?.data?.choices?.[0]?.finish_reason;

        // Jika respons terpotong karena batas token (finish_reason === 'length'),
        // minta lanjutan otomatis (maks 1 lanjutan) jika waktu masih mencukupi.
        if (finishReason === 'length' && remainingMs() > 2000 && !params.signal?.aborted) {
          try {
            const continueCallStart = Date.now();
            const continueResp = await withDeadline(
              () =>
                callChatCompletionsWithFallback({
                  model: cfg.model,
                  fallbackModel: cfg.fallbackModel,
                  baseUrl: cfg.baseUrl,
                  apiKey: cfg.apiKey,
                  timeoutMs: Math.min(callTimeout(cfg.timeoutMs), remainingMs()),
                  attemptTimeoutCapMs: cop.callTimeoutMs,
                  signal: params.signal,
                  payload: {
                    messages: [
                      ...history.map((h) => ({ role: h.role, content: h.content })),
                      { role: 'user', content: summarizePrompt },
                      { role: 'assistant', content: rawAnswer },
                      {
                        role: 'user',
                        content: 'Lanjutkan ringkasan di atas mulai dari kata terakhir tanpa mengulang teks yang sudah ditulis.',
                      },
                    ],
                    temperature: 0.2,
                    max_tokens: 600,
                  },
                }),
              remainingMs()
            );
            llmCalls++;
            const continueAnswer = continueResp?.data?.choices?.[0]?.message?.content?.trim();
            if (continueAnswer) {
              rawAnswer = stitchCopilotAnswer(rawAnswer, continueAnswer);
            }
            // Lanjutan juga memakai token — sebelumnya tidak pernah dicatat.
            const continueUsage = usageOrEstimate(
              continueResp?.data?.usage,
              `${summarizePrompt}\n${rawAnswer}`,
              300
            );
            trackUsage(continueUsage);
            auditLlmCall({
              customer_phone: 'ADMIN_COPILOT',
              tenant_id: tenantId,
              conversation_id: params.activeContext?.conversationId || null,
              task_type: 'AI_COPILOT_CHAT',
              model_name: continueResp?.model || cfg.model,
              baseUrl: continueResp?.baseUrl || cfg.baseUrl,
              startedAt: continueCallStart,
              usage: continueUsage,
            });
          } catch (_scErr3) {
            logBestEffortError('copilot.best_effort', _scErr3);
          }
        }

        // Pangkas kalimat gantung yang terpotong di tengah jalan
        rawAnswer = trimHangingSentence(rawAnswer);
      }
      // Normalizer deterministik: buang sisa UUID yang lolos dari LLM, lalu
      // perbaiki tautan Live Chat kosong dari data tool (anti link menyesatkan).
      const answer = stripOrphanChatLinks(repairCopilotChatLinks(sanitizeCopilotAnswer(rawAnswer), unionRows));

      // Validator grounding atas UNION semua hasil tool (halusinasi silang-sumber).
      const grounded = this.validateGrounding(answer, unionRows);

      params.onEvent?.({
        type: 'stage',
        stage: 'done',
        label: 'Jawaban selesai disusun',
        step: cop.maxIterations,
        maxSteps: cop.maxIterations,
      });
      logTurn({ degraded: false, toolsUsed, rowCounts, llmCalls });
      return { success: true, answer, toolsUsed, grounded, llmCalls, rowCounts, ...engineTag() };
    } catch (err: any) {
      // Pembatalan bukan gangguan layanan: balas status jujur, jangan "Copilot error".
      if (params.signal?.aborted || err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') {
        return {
          success: false,
          answer: 'Pertanyaan dibatalkan.',
          toolsUsed: [],
          grounded: false,
          error: 'ABORTED',
          llmCalls: 0,
          ...engineTag(),
        };
      }
      return {
        success: false,
        answer: 'Copilot sedang tidak tersedia (gangguan layanan AI). Silakan coba lagi.',
        toolsUsed: [],
        ...engineTag(),
        grounded: false,
        error: err?.message || String(err),
      };
    }
  }

  /**
   * Validator grounding deterministik: nama customer yang muncul di jawaban
   * harus berasal dari hasil tool (anti-halusinasi nama).
   *
   * Normalisasi: buang honorifik (Bunda/Ibu/Mbak/Bu/Kak/Ny/Tante) lalu cocokkan
   * per-token (≥3 huruf) — toleran beda honorifik & kapitalisasi.
   * Kata fungsi/verba bahasa Indonesia ("menunggu", "untuk") otomatis diabaikan
   * lewat filter huruf kapital proper noun ([A-Z][a-zA-Z]+) dan daftar stopword.
   */
  public validateGrounding(answer: string, rows: any[]): boolean {
    if (!rows || rows.length === 0) return true;

    const knownTokens = new Set<string>();
    for (const r of rows) {
      const candidates = [r.customerName, r.rawCustomerName].filter(Boolean);
      for (const raw of candidates) {
        const cleaned = raw.toString().toLowerCase().replace(/\b(bunda|ibu|mbak|bu|kak|ny|tante)\b/gi, ' ');
        const parts = cleaned.match(/[a-z0-9]{3,}/g) || [];
        for (const p of parts) {
          if (/^\d+$/.test(p) && p.length < 4) continue;
          knownTokens.add(p);
        }
      }
    }
    if (knownTokens.size === 0) return true;

    const unknown = (namePart: string) => {
      const n = namePart.trim().toLowerCase();
      if (n.length < 3) return false;
      if (INDONESIAN_HONORIFIC_STOPWORDS.has(n)) return false;
      return !knownTokens.has(n);
    };

    // 1. Sebutan pasien dengan honorifik + NAMA KAPITAL (proper noun saja):
    //    Hanya kata yang diawali huruf BESAR [A-Z][a-zA-Z]+ yang dianggap kandidat nama.
    //    Kata huruf kecil (mis. "Bunda menunggu", "Bunda untuk", "Bunda sedang") otomatis diabaikan.
    //    Lapis kedua: jika kata berawalan kapital ternyata stopword ("Bunda Menunggu"), juga diabaikan.
    const honorificMatches = answer.match(/\b(?:Bunda|Ibu|Mbak|Bu|Kak|Ny|Tante)\b\s+([A-Z][a-zA-Z]+)/g) || [];
    for (const m of honorificMatches) {
      const namePart = m.replace(/^\b(?:Bunda|Ibu|Mbak|Bu|Kak|Ny|Tante)\b\s+/i, '');
      if (unknown(namePart)) return false;
    }

    // 2. Label nama eksplisit, mis. "**Nama Pelanggan**: Dinda", "Nama Pasien: Siti", "Nama Pasien **Chaterina**".
    //    Longgar terhadap titik-dua dan bintang, hanya kandidat berawalan huruf besar.
    const labelRe = /(?:Nama\s+Pelanggan|Nama\s+Pasien)\s*[:*]*\s*([A-Z][a-zA-Z]+)/g;
    let lm: RegExpExecArray | null;
    while ((lm = labelRe.exec(answer)) !== null) {
      if (unknown(lm[1])) return false;
    }

    return true;
  }
}

export const copilotService = new CopilotService();
