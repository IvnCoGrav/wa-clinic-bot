import { executeToolByName } from '../../tools/tool-registry';
import { validateToolArgs } from '../../tools/tool-schemas';
import { hasVaccineSignal } from './medical-signal-detector';
import { CustomerGoalSession, GoalTracker } from '../../state/goal-tracker';
import { treatmentCatalogService, resolveServiceAudience } from '../../../services/treatment-catalog.service';
import { maskPhoneNumber, maskToolArgsForLogging } from '../../../utils/pii-masker';
import { TEMPLATES } from '../../../config/persona';
import { isSpecificTreatmentNameGrounded } from '../../tools/treatment-name-gate';
import type { GroundingOutput } from './context-grounder';
import type { ToolExecutionContext } from '../../tools/tool-registry';
import type { V3RetrievedChunk } from '../agent-runner';
import { logBestEffortError } from '../../../utils/safe-catch';

export interface ToolCallPayload {
  id?: string;
  function?: any;
}

export interface ExecutedToolResult {
  name: string;
  args: any;
  result: any;
}

export interface ToolExecutionInput {
  toolCalls: ToolCallPayload[];
  assistantMessage: any;
  session: CustomerGoalSession;
  tenantId: string;
  customerId?: string;
  phone: string;
  conversationId: string;
  chatId: string;
  conversationHistory: Array<{ role: string; content: string }>;
  cleanIncomingText: string;
  grounding: GroundingOutput;
  seenChunkKeys: Set<string>;
  retrievedChunks: V3RetrievedChunk[];
  /** Riwayat messages LLM turn ini (dimutasi: push assistant + hasil tool). */
  messages: any[];
  /** Daftar nama tool yang diotorisasi untuk dieksekusi turn ini (Task 4.3.1). */
  allowedToolNames?: string[];
}

export interface ToolExecutionOutput {
  executedTools: ExecutedToolResult[];
  updatedSession: CustomerGoalSession;
  isEscalated: boolean;
  escalateReason?: string;
  escalateSeverity?: string;
  selectedLocationText?: string;
  dayEvidenceViolation?: string;
  inquirePriceSignal: boolean;
  emptyKnowledgeResult: boolean;
}

/**
 * A-011: bungkus eksekusi tool dengan batas waktu yang BENAR-BENAR membatalkan.
 *
 * Perbedaan penting dari `Promise.race` lama:
 * - Timeout memicu `AbortController.abort()`, jadi tool yang punya efek tulis
 *   (mis. `save_reservation`) bisa menolak menulis setelah turn dibatalkan.
 * - `awaitSettleMs` dipakai untuk tool tulis: setelah timeout, pipeline masih
 *   menunggu sebentar hasil final. Bila penulisan ternyata sudah commit, hasil
 *   sukses dipakai (bukan dilaporkan gagal palsu ke customer).
 */
export async function runToolWithAbort<T>(
  runner: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  toolName: string,
  opts: { awaitSettleMs?: number } = {}
): Promise<T> {
  const controller = new AbortController();
  const timeoutError = new Error(`Tool "${toolName}" timeout setelah ${timeoutMs}ms`);
  let timer: NodeJS.Timeout | undefined;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort(timeoutError);
      reject(timeoutError);
    }, timeoutMs);
  });

  const runPromise = runner(controller.signal);
  // Jangan biarkan penolakan setelah balapan selesai menjadi unhandled rejection.
  runPromise.catch(() => undefined);

  try {
    return await Promise.race([runPromise, timeoutPromise]);
  } catch (err) {
    const settleMs = opts.awaitSettleMs ?? 0;
    if (settleMs > 0) {
      const settled = await Promise.race([
        runPromise.then(
          (value) => ({ ok: true as const, value }),
          (error) => ({ ok: false as const, error })
        ),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), settleMs)),
      ]);
      if (settled?.ok) return settled.value;
      if (settled && !settled.ok) throw settled.error;
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * C4 (audit #199): saring daftar gejala agar HANYA yang benar-benar muncul di
 * pesan user turn ini yang dipertahankan (verbatim gate, data-driven). Gejala
 * karangan LLM DILARANG menjadi fakta sesi. Murni & testable.
 */
export function filterSymptomsPresentInText(symptoms: any[], cleanIncomingText: string | undefined): any[] {
  const normHay = (cleanIncomingText || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!normHay) return [];
  return (symptoms || []).filter((s: any) => {
    const norm = String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (!norm) return false;
    if (normHay.includes(norm)) return true;
    return norm.split(' ').some((tok: string) => tok.length >= 4 && normHay.includes(tok));
  });
}

/**
 * P1-4 (insiden Waru 2026-10-03): gate verbatim `candidateTreatmentName`.
 * Router LLM kadang mengarang nama treatment pada `calculate_delivery`
 * (mis. "Kala Baby – Pijat Ceria") padahal customer tak pernah menyebutnya.
 * Cermin P1-3 `specificTreatmentName`: teruskan HANYA bila muncul di teks
 * customer turn ini (normalisasi tanda baca). Mengembalikan true = boleh teruskan.
 */
export function isCandidateTreatmentVerbatim(candidateName: unknown, cleanIncomingText: string | undefined): boolean {
  if (typeof candidateName !== 'string' || !candidateName.trim()) return false;
  const normHay = (cleanIncomingText || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!normHay) return false;
  const normNeedle = candidateName.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!normNeedle) return false;
  if (normHay.includes(normNeedle)) return true;
  return normNeedle.split(' ').some((tok: string) => tok.length >= 4 && normHay.includes(tok));
}

/**
 * Stage 2 & 3 — ToolExecutionPipeline: validasi argumen tool, pengayaan
 * kontekstual otomatis, eksekusi via registry, dan reduksi mutasi session
 * (state reducer terpusat — bukan mutasi tersebar).
 */
export class ToolExecutionPipeline {
  /**
   * Strict Tool Information Hiding (Rule 2) — gerbang payload LLM:
   * menyusun salinan hasil tool yang aman dikirim ke `messages` LLM. Field
   * internal ber-prefix `__internal` dan properti nominal yang sudah
   * disembunyikan DILARANG ikut. Ini lapisan pertahanan terakhir: meski tool
   * lupa menyembunyikan nominal, payload LLM tetap bersih bila `ongkirNormal`/
   * `ongkirPromo` bernilai undefined. State sesi memakai objek asli (lihat
   * applyToolEffectsToSession), bukan salinan ini.
   */
  public static buildLlmSafeToolPayload(fnName: string, toolResult: any): any {
    if (!toolResult || typeof toolResult !== 'object') return toolResult;
    const clone: any = { ...toolResult };
    for (const key of Object.keys(clone)) {
      if (key.startsWith('__internal')) delete clone[key];
    }
    // Dekomposisi Arsitektur Tool (Fase 2 — Pure Structured Data):
    // Hapus seluruh template prosa customer-facing siap-saji dari context LLM.
    // Tool bertugas mengembalikan fakta logistik/katalog terstruktur, BUKAN
    // mendiktekan salinan kalimat percakapan ke LLM (anti parrot-effect).
    delete clone.suggestedTemplateReply;
    delete clone.suggestedPriceReply;
    delete clone.suggestedConsultationReply;
    // Jika message memuat blok "Format penyampaian yang disarankan: ...",
    // pangkas hanya fakta inti teknisnya saja.
    if (typeof clone.message === 'string' && clone.message.includes('Format penyampaian yang disarankan:')) {
      const parts = clone.message.split('Format penyampaian yang disarankan:');
      clone.message = parts[0].trim();
    }
    return clone;
  }

  /**
   * Fase 1 — deteksi deterministik intent harga/ongkir/durasi dari teks nyata,
   * BUKAN dari boolean yang diisi LLM. Memakai `extractFastIntents` (kamus
   * terpusat, data-driven) sebagai sumber kebenaran. Murni & murah.
   */
  public static async detectPriceIntent(
    cleanIncomingText: string
  ): Promise<{ asksPrice: boolean; asksDuration: boolean; mentionsNominal: boolean }> {
    const text = cleanIncomingText || '';
    if (!text.trim()) return { asksPrice: false, asksDuration: false, mentionsNominal: false };
    try {
      const raw = text.toLowerCase();
      const intents = (await import('../persona')).extractFastIntents(text);
      // Deteksi nominal eksplisit (angka + satuan rupiah) — cermin hasNominalToken.
      const toks = raw.split(/\s+/).map((t) => t.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')).filter(Boolean);
      const mentionsNominal = toks.some((t) => {
        if (t === 'rp' || t === 'ribu' || t === 'rb' || t === 'juta' || t === 'jt') return true;
        const c = t.charCodeAt(0);
        if (!(c >= 48 && c <= 57)) return false;
        return t.includes('rb') || t.includes('ribu') || t.includes('juta') || t.includes('jt') || t.includes('rp') || t.includes('k');
      });
      return {
        asksPrice: intents.includes('ask_price'),
        asksDuration: intents.includes('ask_duration'),
        mentionsNominal,
      };
    } catch {
      return { asksPrice: false, asksDuration: false, mentionsNominal: false };
    }
  }

  /**
   * Carry-over intent ongkir berbasis STATE (bukan pola kalimat). Bila customer
   * sudah pernah masuk mode transaksional (`priceDiscussed`) dan sesi sudah
   * memiliki lokasi, nominal ongkir tetap sah pada giliran lanjutan (mis.
   * customer membandingkan lokasi). Pure function — testable tanpa pipeline penuh.
   */
  public static shouldCarryOverDeliveryFee(
    session: Pick<CustomerGoalSession, 'priceDiscussed' | 'location'> | undefined
  ): boolean {
    const hasLocationState = !!(session?.location?.kelurahan || session?.location?.kecamatan);
    return session?.priceDiscussed === true && hasLocationState;
  }

  public static async execute(input: ToolExecutionInput): Promise<ToolExecutionOutput> {
    const {
      toolCalls, assistantMessage, tenantId, phone, conversationId,
      chatId, conversationHistory, cleanIncomingText,
    } = input;
    let { session } = input;

    const toolContext: any = {
      tenantId,
      customerId: input.customerId,
      conversationId,
      phone,
      chatId,
      selectedTreatment: session.selectedTreatment,
      allowedToolNames: input.allowedToolNames,
    };

    const executedTools: ExecutedToolResult[] = [];
    let isEscalated = false;
    let inquirePriceSignal = false;
    let emptyKnowledgeResult = false;

    input.messages.push(assistantMessage);

    let reservationCommitted = false;

    // Fase 2.2 — Fail-safe grounding vaksinasi (clinical safety deterministik).
    // Bukti CASE-063 Turn 22 (logs/llm-2026-09-29 IDX 371): router Call 1
    // mengabaikan tool_choice yang di-forcing → executedTools kosong, LLM
    // mengklaim jeda vaksin dari parametric knowledge → validator klaim faktual
    // menolak → eskalasi palsu `unresolved_faq`. Gerbang KODE (bukan prompt):
    // bila sinyal vaksin deterministik ada tapi tool grounding kebijakan klinik
    // TIDAK dieksekusi, jalankan tool NYATA agar Call 2 & validator berpijak
    // data resmi. Injection tool-call kosong DITOLAK (tak lolos policyToolCalled).
    const vaccineSignalDetected = hasVaccineSignal(cleanIncomingText);
    const vaccinePolicyCalled = toolCalls.some(
      (tc) => tc.function?.name === 'get_clinic_policy_faq'
    );
    if (vaccineSignalDetected && !vaccinePolicyCalled) {
      const { clearClinicPolicyCache } = await import('../../tools/clinic-faq.tool');
      clearClinicPolicyCache(tenantId, 'post_vaccine_rules');
      console.warn(JSON.stringify({
        event: 'VACCINE_SAFETY_ROUTING_FALLBACK_APPLIED',
        tenantId, conversationId,
        reason: 'Router Call 1 tidak memanggil grounding kebijakan pasca-vaksinasi; tool dijalankan deterministik',
        timestamp: new Date().toISOString(),
      }));
      const vArgs = { topic: 'post_vaccine_rules' as const };
      const vValidation = validateToolArgs('get_clinic_policy_faq', vArgs);
      let vResult: any = { error: vValidation.success ? undefined : vValidation.error };
      if (vValidation.success) {
        try {
          vResult = await runToolWithAbort(
            (signal) => executeToolByName('get_clinic_policy_faq', vValidation.data, { ...toolContext, signal }),
            7000,
            'get_clinic_policy_faq'
          );
        } catch (vErr: any) {
          vResult = { error: vErr.message };
        }
      }
      const vCallId = `vaccine_safety_${Date.now()}`;
      const vRawCall = {
        id: vCallId,
        type: 'function' as const,
        function: { name: 'get_clinic_policy_faq', arguments: JSON.stringify(vArgs) },
      };
      // Integritas protokol tool: bila assistantMessage tidak membawa tool_calls
      // (router menghasilkan teks langsung), pasangkan call sintetis ini agar
      // pesan `role: 'tool'` berikutnya valid di mata provider LLM Call 2.
      if (!Array.isArray(assistantMessage.tool_calls) || assistantMessage.tool_calls.length === 0) {
        assistantMessage.tool_calls = [vRawCall];
        assistantMessage.content = null;
      } else {
        assistantMessage.tool_calls.push(vRawCall);
      }
      executedTools.push({ name: 'get_clinic_policy_faq', args: vArgs, result: vResult });
      input.messages.push({
        role: 'tool',
        tool_call_id: vCallId,
        name: 'get_clinic_policy_faq',
        content: typeof vResult === 'string' ? vResult : JSON.stringify(
          ToolExecutionPipeline.buildLlmSafeToolPayload('get_clinic_policy_faq', vResult)
        ),
      });
      const vReduced = await ToolExecutionPipeline.applyToolEffectsToSession({
        fnName: 'get_clinic_policy_faq',
        fnArgs: vArgs,
        toolResult: vResult,
        session,
        tenantId,
        conversationId,
        phone,
        cleanIncomingText,
        seenChunkKeys: input.seenChunkKeys,
        retrievedChunks: input.retrievedChunks,
      });
      session = vReduced.session;
    }

    for (const tc of toolCalls) {
      const tcName = tc.function?.name;
      // Task 4.3: Otorisasi eksekusi tool — abaikan bila tool di-mask / di luar allowedToolNames
      if (Array.isArray(input.allowedToolNames) && input.allowedToolNames.length > 0 && !input.allowedToolNames.includes(tcName)) {
        console.warn(`[ToolPipeline] Tool '${tcName}' tidak diizinkan / di-mask, eksekusi dibatalkan`);
        continue;
      }
      if (reservationCommitted) {
        console.warn(JSON.stringify({ event: 'V3_TOOL_POST_COMMIT_IGNORED', tool: tcName, tenantId, conversationId, timestamp: new Date().toISOString() }));
        continue;
      }
      const fnName = tc.function?.name;
      let fnArgs: any = {};
      try {
        fnArgs = typeof tc.function?.arguments === 'string'
          ? JSON.parse(tc.function.arguments)
          : tc.function?.arguments || {};
      } catch (_) { logBestEffortError('tool_pipeline.best_effort', _); }

      // ── Fase 1: Deterministic Tool-Arg Gate (anti-halusinasi router) ──
      // Aturan bisnis mutlak DILARANG diserahkan ke parameter boolean LLM
      // probabilistik. Log bukti (Kasus #9 T3): LLM mengisi
      // `asksDeliveryFee: true` pada pesan MURNI LOKASI → nominal ongkir bocor.
      // Seam ini menimpa argumen LLM deterministik dari teks customer via
      // `extractFastIntents` (satu sumber kebenaran intent ask_price/ongkir).
      const priceIntent = await ToolExecutionPipeline.detectPriceIntent(cleanIncomingText);
      if (fnName === 'calculate_delivery') {
        // Buku alamat (deterministik, ID-based): bila router memilih alamat
        // tersimpan, validasi kepemilikan lalu suntik koordinat terverifikasi —
        // TANPA geocoding ulang. ID tak dikenal → dibuang, jalur normal berjalan.
        if (typeof fnArgs.savedAddressId === 'string' && fnArgs.savedAddressId.trim() && input.customerId) {
          try {
            const { customerService } = await import('../../../services/customer.service');
            const list = await customerService.getSavedAddresses(input.customerId, tenantId);
            const hit = list.find((a) => a.id === fnArgs.savedAddressId.trim());
            if (hit) {
              toolContext.savedAddressSnapshot = {
                id: hit.id,
                label: hit.label,
                address: hit.address,
                kelurahan: hit.kelurahan,
                kecamatan: hit.kecamatan,
                kota: hit.kota,
                lat: hit.lat,
                lng: hit.lng,
                ongkir: hit.ongkir,
                distanceKm: hit.distanceKm,
              };
              if (!fnArgs.locationText || String(fnArgs.locationText).trim().length < 2) {
                fnArgs.locationText =
                  [hit.kelurahan, hit.kecamatan, hit.kota].filter(Boolean).join(' ') || hit.label || 'alamat tersimpan';
              }
            } else {
              delete fnArgs.savedAddressId;
            }
          } catch {
            delete fnArgs.savedAddressId;
          }
        } else if (fnArgs.savedAddressId) {
          delete fnArgs.savedAddressId;
        }
        // Verbatim Gate (wdoro→Wonodoro): tolak halusinasi elongasi LLM.
        // Jika locationText LLM tak punya irisan token dengan cleanIncomingText,
        // cari entitas gazetteer verbatim di teks asli customer dan pakai itu.
        // WAJIB sebelum stale-strip agar prefiks basi tidak mengaburkan cek overlap.
        if (typeof fnArgs.locationText === 'string' && typeof cleanIncomingText === 'string') {
          const origLower = cleanIncomingText.toLowerCase();
          const origToks = new Set(origLower.split(/[^a-z0-9]+/).filter((w: string) => w.length >= 2));
          const locToks = (fnArgs.locationText || '').toLowerCase().split(/[^a-z0-9]+/).filter((w: string) => w.length >= 2);
          // P1-5: hasOverlap hanya untuk token entitas (bukan token generik kak/berapa)
          // + toleransi typo 1-huruf, agar "wdoro" vs "wedoro" dianggap overlap
          const genericChat = new Set(['berapa','berapaan','harga','tarif','ongkir','kak','bunda','bund','min','mas','mbak','gan','sis','kakak','ya','kok','sih','dong','aja','saja']);
          const plausibleOrigToks = Array.from(origToks).filter((t) => t.length >= 4 && !genericChat.has(t));
          let hasOverlap = false;
          try {
            const { isTypoAtMostOne } = require('../../../utils/typo-match');
            for (const lt of locToks) {
              for (const ot of plausibleOrigToks) {
                if (lt === ot) { hasOverlap = true; break; }
                if (lt.length >= 5 && ot.length >= 5 && isTypoAtMostOne(lt, ot)) { hasOverlap = true; break; }
              }
              if (hasOverlap) break;
            }
          } catch {
            hasOverlap = locToks.some((t: string) => (plausibleOrigToks as any).includes(t));
          }
          if (!hasOverlap && locToks.length > 0) {
            try {
              const { getGazetteerData } = await import('../../../utils/gazetteer');
              const { isTypoAtMostOne } = await import('../../../utils/typo-match');
              const data = getGazetteerData();
              const cleanLower = cleanIncomingText.toLowerCase();
              const cleanToks = cleanLower.split(/[^a-z0-9]+/).filter((t: string) => t.length >= 3);
              let verbatim: string | null = null;
              for (const d of data) {
                const kel = (d.Kelurahan_Desa || '').toLowerCase();
                if (!kel || kel.length < 4) continue;
                if (cleanLower.includes(kel)) { verbatim = d.Kelurahan_Desa; break; }
                for (const ct of cleanToks) {
                  if (ct.length >= 5 && (kel.length >= 5) && isTypoAtMostOne(ct, kel)) { verbatim = d.Kelurahan_Desa; break; }
                }
                if (verbatim) break;
              }
              if (!verbatim) {
                for (const d of data) {
                  const kec = (d.Kecamatan || '').toLowerCase();
                  if (!kec || kec.length < 4) continue;
                  if (cleanLower.includes(kec)) { verbatim = d.Kecamatan; break; }
                  for (const ct of cleanToks) {
                    if (ct.length >= 5 && kec.length >= 5 && isTypoAtMostOne(ct, kec)) { verbatim = d.Kecamatan; break; }
                  }
                  if (verbatim) break;
                }
              }
              if (verbatim) fnArgs.locationText = verbatim;
            } catch (_scErr2) { logBestEffortError('tool_pipeline.best_effort', _scErr2); }
          }
        }
        // RC-4 (sesi 535222): router Call 1 dapat menggabungkan wilayah BASI
        // (kecamatan yang sudah dikenal sesi) dengan entitas BARU ("Buduran
        // Bungurasih"). Guard deterministik membuang prefiks basi agar hanya
        // entitas baru yang di-geocode. Fail-open bila tak ada wilayah basi.
        if (typeof fnArgs.locationText === 'string') {
          const { stripStaleRegionPrefix } = await import('../../tools/entity-concatenation-guard');
          fnArgs.locationText = stripStaleRegionPrefix(fnArgs.locationText, session.location);
          // Integritas entitas: LLM memotong "kelurahan jambangan" → "Jambangan"
          // padahal gazetteer butuh kata penjelas untuk bedakan kelurahan vs
          // kecamatan luas (dual-admin Jambangan). Guard deterministik: bila
          // teks asli mengandung "kelurahan"/"desa" tapi locationText tidak,
          // kembalikan prefix administratif.
          const lowerOriginal = (cleanIncomingText || '').toLowerCase();
          const lowerLoc = (fnArgs.locationText || '').toLowerCase();
          if (lowerOriginal.includes('kelurahan') && !lowerLoc.includes('kelurahan')) {
            fnArgs.locationText = `kelurahan ${fnArgs.locationText}`.trim();
          } else if (lowerOriginal.includes('desa') && !lowerLoc.includes('desa') && !lowerLoc.includes('kelurahan')) {
            fnArgs.locationText = `desa ${fnArgs.locationText}`.trim();
          }
        }
        // Ongkir hanya boleh nominal bila customer eksplisit menanyakan harga/ongkir.
        // Carry-over berbasis STATE (bukan pola kalimat): bila customer sudah pernah
        // masuk mode transaksional (`session.priceDiscussed`) dan giliran ini menyebut
        // lokasi baru, nominal ongkir tetap sah disampaikan — mencegah intent hilang
        // saat customer membandingkan lokasi ("kalau ke X?").
        const carryOver = ToolExecutionPipeline.shouldCarryOverDeliveryFee(session);
        fnArgs.asksDeliveryFee = priceIntent.asksPrice || carryOver;
        // P1-4 (insiden Waru): buang candidateTreatmentName karangan LLM yang
        // tidak muncul di pesan customer turn ini (cegah halusinasi treatment).
        if (
          typeof fnArgs.candidateTreatmentName === 'string' &&
          !isCandidateTreatmentVerbatim(fnArgs.candidateTreatmentName, cleanIncomingText)
        ) {
          delete fnArgs.candidateTreatmentName;
        }
      }
      if (fnName === 'get_catalog_and_price') {
        // P1-3 + C-007: gate specificTreatmentName — hanya teruskan bila nama
        // muncul di pesan user TURN INI (bukan riwayat).
        if (typeof fnArgs.specificTreatmentName === 'string' && fnArgs.specificTreatmentName.trim()) {
          if (!isSpecificTreatmentNameGrounded(fnArgs.specificTreatmentName, cleanIncomingText)) {
            delete fnArgs.specificTreatmentName;
          }
        }
        fnArgs.inquirePrice = priceIntent.asksPrice;
        if (!priceIntent.mentionsNominal) {
          delete fnArgs.targetPrice;
        }
        fnArgs.asksDuration = priceIntent.asksDuration;
      }

      // Pengayaan deterministik: bila LLM memanggil save_reservation tanpa
      // data ibu padahal session.momProfile sudah diketahui dari turn
      // sebelumnya, suntikkan agar usia kehamilan tidak hilang saat booking.
      if (fnName === 'save_reservation' && session.momProfile) {
        if (fnArgs.gestationalWeeks == null && session.momProfile.gestationalWeeks != null) {
          fnArgs.gestationalWeeks = session.momProfile.gestationalWeeks;
        }
        if (fnArgs.momStage == null && session.momProfile.stage != null) {
          fnArgs.momStage = session.momProfile.stage;
        }
        if ((fnArgs.momNotes == null || fnArgs.momNotes === '') && (session.momProfile.complaints || []).length > 0) {
          fnArgs.momNotes = session.momProfile.complaints.join(', ');
        }
      }

      // Fase 2 — fakta klinis deterministik untuk gerbang booking.
      if (fnName === 'save_reservation') {
        if (fnArgs.feverContraindication == null && (session as any).feverContraindication === true) {
          fnArgs.feverContraindication = true;
        }
      }

      // Fase 4' (Turn 4: presisi usia & durasi): bila LLM memanggil
      // get_catalog_and_price tanpa usia anak padahal profil sesi sudah tahu
      // (mis. balita 2 tahun), suntikkan agar filter tier usia + peringkat
      // katalog tepat — cermin pola pengayaan momProfile di atas.
      if (fnName === 'get_catalog_and_price') {
        if (fnArgs.childAgeMonths == null) {
          const sessionChildAge = (session as any).childProfile?.ageMonths
            ?? (session as any).children?.[0]?.ageMonths ?? null;
          if (typeof sessionChildAge === 'number') fnArgs.childAgeMonths = sessionChildAge;
        }
        // Fallback turn-ini (insiden Rizky 19 bln): bila sesi belum sempat
        // mencatat usia (mis. sinkron tertunda), ekstrak dari pesan masuk agar
        // filter tier usia Newborn tetap aktif. Murni via extractor terpusat.
        if (fnArgs.childAgeMonths == null && cleanIncomingText) {
          try {
            const { PatientProfileExtractor } = await import('../../state/patient-extractor');
            const ages = PatientProfileExtractor.extractAgesMonths(cleanIncomingText.toLowerCase());
            if (ages.length > 0 && Number.isFinite(ages[0])) fnArgs.childAgeMonths = ages[0];
          } catch (_scErr2) { logBestEffortError('tool_pipeline.best_effort', _scErr2); }
        }
      }

      console.log(`[V3 AGENT TOOL EXECUTE] Tool: "${fnName}", Args:`, JSON.stringify(maskToolArgsForLogging(fnName, fnArgs)));

      const validation = validateToolArgs(fnName, fnArgs);
      let toolResult: any;
      if (!validation.success) {
        console.warn(JSON.stringify({ event: 'V3_TOOL_SCHEMA_REJECTED', tenantId, conversationId, phone: maskPhoneNumber(phone), tool: fnName, error: validation.error, timestamp: new Date().toISOString() }));
        toolResult = { error: validation.error };
      } else {
        const TOOL_TIMEOUT_MS = fnName === 'calculate_delivery' ? 12000 : 7000;
        try {
          // Phase 2 (audit 315036): snapshot keranjang terbaru disuntik ke
          // konteks tool agar calculate_delivery bisa mengagregasikan
          // subtotal + ongkir + grand total di outputnya (anti total hilang).
          toolContext.cartSnapshot = (session.cartItems || []).map((it) => ({
            name: it.name,
            price: it.price,
            promoPrice: it.promoPrice,
          }));
          // Audit 337101: snapshot waktu yang diminta (kesepakatan menang
          // atas petunjuk inquiry) agar CTA ongkir context-aware.
          toolContext.preferredDateSnapshot =
            session.booking?.preferredDate || session.booking?.requestedTimeHint || undefined;
          // Audit 694493: gate mode konsultasi vs transaksional untuk calculate_delivery.
          toolContext.priceDiscussedSnapshot = Boolean(session.priceDiscussed);
          // Insiden Demak 2026-10-03: kandidat lokasi menunggu verifikasi + teks
          // turn ini diteruskan agar tool dapat mempromosikan kandidat saat
          // customer afirmatif (state-gated, bukan pola kalimat).
          toolContext.pendingLocationSnapshot = (session as any).pendingLocation;
          toolContext.incomingText = cleanIncomingText;
          // Audit 833178: jejak pesan user untuk Day Evidence Gate
          // save_reservation (anti "Besok" karangan — tanpa bukti = tolak).
          toolContext.recentUserTexts = [
            ...conversationHistory
              .filter((h) => h.role === 'user')
              .map((h) => h.content),
            cleanIncomingText,
          ];
          // Buku alamat (Fase 3): alamat tersimpan aktif dari sesi (dikunci oleh
          // calculate_delivery saat customer memilih rumah tersimpan) diteruskan
          // ke save_reservation untuk tag [SAVED_ADDR] + snapshot delivery_fee.
          if (fnName === 'save_reservation') {
            const activeSa = (session as any).activeSavedAddress;
            if (activeSa?.id && !toolContext.savedAddressSnapshot) {
              toolContext.savedAddressSnapshot = {
                id: activeSa.id,
                label: activeSa.label,
                address: activeSa.address,
                kelurahan: activeSa.kelurahan,
                kecamatan: activeSa.kecamatan,
                kota: activeSa.kota,
                lat: activeSa.lat,
                lng: activeSa.lng,
                ongkir: activeSa.ongkir,
                distanceKm: activeSa.distanceKm,
              };
            }
            const locOngkir = session.location?.ongkirPromo ?? session.location?.ongkirNormal;
            toolContext.deliveryFeeSnapshot = typeof locOngkir === 'number' ? locOngkir : undefined;
          }
          // Phase 4 (audit 222655): snapshot ongkir sesi agar
          // get_catalog_and_price menyusun template total otomatis.
          // Fase 4' (anti-kaset rusak): sertakan keluhan yang SUDAH diketahui
          // sesi (agregat deterministik cermin formatGoalSessionForPrompt) agar
          // tool tak menanyakan ulang keluhan yang sudah disampaikan customer.
          const pipeChildSymptoms: string[] = [
            ...((session as any).childProfile?.symptoms || []),
            ...(((session as any).children || []).flatMap((c: any) => c?.symptoms || [])),
          ];
          const pipeMomComplaints: string[] = [...(((session as any).momProfile?.complaints || []) as string[])];
          const pipeIsMomSubject = (session as any).targetAudience === 'MOMS'
            || (session as any).targetAudience === 'BOTH'
            || Boolean((session as any).momProfile?.gestationalWeeks != null || (session as any).momProfile?.stage);
          const pipeKnownSymptoms: string[] = (pipeIsMomSubject && pipeMomComplaints.length > 0 && pipeChildSymptoms.length === 0
            ? pipeMomComplaints
            : [...pipeChildSymptoms, ...((session as any).targetAudience === 'BOTH' ? pipeMomComplaints : [])]
          ).filter((s, i, arr) => arr.indexOf(s) === i);
          // Plan regresi Fase 3+5: teruskan riwayat konsultasi & audiens sesi
          // agar tool katalog audience-aware (anti skrining ulang).
          const pipeDiscussed: string[] = Array.isArray((session as any).discussedTreatments)
            ? (session as any).discussedTreatments.filter((n: any) => typeof n === 'string' && n.length > 0)
            : [];
          const pipeTargetAudience: string | undefined =
            typeof (session as any).targetAudience === 'string' ? (session as any).targetAudience : undefined;
          // Fase 1 (Clinical Safety): teruskan fase ibu + minggu kehamilan DARI
          // SESI agar tool katalog punya gerbang klinis deterministik bumil
          // walau LLM lupa menyalinnya di argumen turn ini.
          const pipeMomStage: string | undefined =
            typeof (session as any).momProfile?.stage === 'string' ? (session as any).momProfile.stage : undefined;
          const pipeGestWeeks: number | undefined =
            typeof (session as any).momProfile?.gestationalWeeks === 'number'
              ? (session as any).momProfile.gestationalWeeks : undefined;
          const pipeAudienceCtx = {
            ...(pipeDiscussed.length > 0 ? { discussedTreatments: pipeDiscussed } : {}),
            ...(pipeTargetAudience ? { targetAudience: pipeTargetAudience } : {}),
            ...(pipeMomStage ? { momStage: pipeMomStage } : {}),
            ...(typeof pipeGestWeeks === 'number' ? { gestationalWeeks: pipeGestWeeks } : {}),
          };
          toolContext.locationSnapshot = session.location
            ? {
                kelurahan: session.location.kelurahan,
                ongkirPromo: session.location.ongkirPromo,
                ongkirNormal: session.location.ongkirNormal,
                ongkirStatus: session.ongkirStatus,
                knownSymptoms: pipeKnownSymptoms,
                incomingText: cleanIncomingText,
                ...pipeAudienceCtx,
              }
            : (pipeKnownSymptoms.length > 0 || pipeDiscussed.length > 0 || pipeTargetAudience
              || pipeMomStage || typeof pipeGestWeeks === 'number'
              ? { knownSymptoms: pipeKnownSymptoms, incomingText: cleanIncomingText, ...pipeAudienceCtx }
              : { incomingText: cleanIncomingText } as any);
          toolResult = await runToolWithAbort(
            (signal) => executeToolByName(fnName, validation.data, { ...toolContext, signal }),
            TOOL_TIMEOUT_MS,
            fnName,
            // Tool tulis: beri jendela singkat agar commit yang sudah berjalan
            // tidak dilaporkan sebagai kegagalan (anti "gagal palsu" A-011).
            { awaitSettleMs: fnName === 'save_reservation' ? 1500 : 0 }
          );
        } catch (toolErr: any) {
          console.warn(JSON.stringify({ event: 'V3_TOOL_TIMEOUT_ERROR', tenantId, conversationId, phone: maskPhoneNumber(phone), tool: fnName, error: toolErr.message, timestamp: new Date().toISOString() }));
          if (fnName === 'calculate_delivery') {
            // Kontrak pemulihan fondasional: Call 2 menerima jangkar terstruktur
            // (bukan error mentah) — konfirmasi jangkauan + minta kelurahan,
            // TANPA nominal. Template via TEMPLATES terpusat (tenant-aware).
            toolResult = {
              success: false,
              isPrecise: false,
              isOutOfCoverage: false,
              error: toolErr.message,
              suggestedTemplateReply: TEMPLATES.askKelurahanRetry({
                textLocation: String((fnArgs as any)?.locationText || 'area tersebut'),
                currentAttempts: 1,
              }),
              message: `Perhitungan jarak otomatis terkendala teknis (${toolErr.message}). Sampaikan bahwa area tersebut masuk jangkauan layanan homecare kami, lalu tanyakan nama kelurahan atau perumahan spesifik agar Bidan kami dapat memastikan jarak dan rutenya. DILARANG menyebut nominal jarak maupun ongkir.`,
            };
          } else {
            toolResult = { error: toolErr.message };
          }
        }
      }

      executedTools.push({ name: fnName, args: fnArgs, result: toolResult });

      // Grounding kosong: tool dipanggil tapi knowledge base tak punya jawaban.
      if (fnName === 'search_knowledge_faq' && Array.isArray(toolResult?.chunks) && toolResult.chunks.length === 0) {
        emptyKnowledgeResult = true;
      }

      // Observability: tampung RAG chunks — pakai skor riil (similarity/score/rank) jika ada, fallback 0.90 hanya bila tidak ada.
      if (fnName === 'search_knowledge_faq' && Array.isArray(toolResult?.chunks)) {
        for (const c of toolResult.chunks) {
          const key = String(c?.id || c?.title || '');
          if (key && !input.seenChunkKeys.has(key)) {
            input.seenChunkKeys.add(key);
            const realScore = typeof c?.similarity === 'number' ? c.similarity : (typeof c?.score === 'number' ? c.score : (typeof (c as any)?.rank === 'number' ? (c as any).rank : null));
            input.retrievedChunks.push({
              id: String(c?.id || key),
              title: String(c?.title || ''),
              content: String(c?.content || ''),
              similarity: realScore !== null ? realScore : 0.90,
              score: realScore !== null ? realScore : 0.90,
            } as any);
          }
        }
      }

      // State reducer: perbarui session state berdasarkan hasil tool.
      const reduced = await ToolExecutionPipeline.applyToolEffectsToSession({
        fnName,
        fnArgs,
        toolResult,
        session,
        tenantId,
        conversationId,
        phone,
        cleanIncomingText,
        seenChunkKeys: input.seenChunkKeys,
        retrievedChunks: input.retrievedChunks,
        savedAddressSnapshot: toolContext.savedAddressSnapshot,
        customerId: input.customerId,
      });
      session = reduced.session;
      if (fnName === 'escalate_to_human') isEscalated = true;
      if (fnName === 'get_catalog_and_price' && fnArgs.inquirePrice === true) inquirePriceSignal = true;

      input.messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        name: fnName,
        content: typeof toolResult === 'string' ? toolResult : JSON.stringify(
          ToolExecutionPipeline.buildLlmSafeToolPayload(fnName, toolResult)
        ),
      });

      if (fnName === 'save_reservation' && toolResult?.success === true) {
        reservationCommitted = true;
      }
    }

    return {
      executedTools,
      updatedSession: session,
      isEscalated,
      inquirePriceSignal,
      emptyKnowledgeResult,
    };
  }

  private static async applyToolEffectsToSession(args: {
    fnName: string;
    fnArgs: any;
    toolResult: any;
    session: CustomerGoalSession;
    tenantId: string;
    conversationId: string;
    phone: string;
    cleanIncomingText: string;
    seenChunkKeys: Set<string>;
    retrievedChunks: V3RetrievedChunk[];
    /** Alamat tersimpan terpilih turn ini (dari toolContext; null bila tak dipilih). */
    savedAddressSnapshot?: ToolExecutionContext['savedAddressSnapshot'];
    /** Customer pemilik percakapan; dipakai untuk persistensi zipcode. */
    customerId?: string;
  }): Promise<{ session: CustomerGoalSession }> {
    const { fnName, fnArgs, toolResult, tenantId, conversationId, cleanIncomingText, customerId } = args;
    let { session } = args;
    const savedHit = args.savedAddressSnapshot;

    // C4 (audit #199): gate verbatim gejala — `fnArgs.symptoms` dari LLM Call 1
    // HANYA boleh dipersist bila benar-benar muncul di pesan user turn ini.
    // Mencegah gejala karangan LLM menjadi fakta sesi permanen (kontaminasi
    // rekomendasi klinis berikutnya). Dipanggil PASCA eksekusi tool (yang tetap
    // memakai args asli), jadi hanya memengaruhi persistensi. Pola sama dengan
    // gate specificTreatmentName.
    if ((fnName === 'get_catalog_and_price' || fnName === 'save_reservation')
        && Array.isArray(fnArgs.symptoms) && fnArgs.symptoms.length > 0) {
      try {
        fnArgs.symptoms = filterSymptomsPresentInText(fnArgs.symptoms, cleanIncomingText);
      } catch (_scErr2) { logBestEffortError('tool_pipeline.best_effort', _scErr2); }
    }

    // Insiden Demak 2026-10-03: rekonsiliasi kandidat lokasi Google menunggu
    // verifikasi. Kandidat baru ditulis ke sesi; kandidat usang (turn ini tidak
    // menghasilkan kandidat — entah sudah dipromosikan presisi atau dialihkan ke
    // alamat lain) DIBERSIHKAN agar tidak dipromosikan kelak.
    if (fnName === 'calculate_delivery') {
      if (toolResult.__internalPendingLocation) {
        session = await GoalTracker.updateGoalSession(conversationId, {
          pendingLocation: toolResult.__internalPendingLocation,
        } as any, tenantId);
      } else if ((session as any).pendingLocation) {
        session = await GoalTracker.updateGoalSession(conversationId, {
          pendingLocation: undefined,
        } as any, tenantId);
      }
    }

    if (fnName === 'calculate_delivery' && toolResult.success) {
      session = await GoalTracker.updateGoalSession(conversationId, {
        location: {
          rawText: fnArgs.locationText,
          kelurahan: toolResult.kelurahan,
          kecamatan: toolResult.kecamatan,
          kota: toolResult.kota,
          distanceKm: toolResult.distanceKm ?? toolResult.__internalDistanceKm,
          // Rule 2: nilai nominal asli disimpan dari field internal saat
          // disembunyikan dari payload LLM (ongkirNormal/Promo = undefined).
          ongkirNormal: toolResult.ongkirNormal ?? toolResult.__internalOngkirNormal,
          ongkirPromo: toolResult.ongkirPromo ?? toolResult.__internalOngkirPromo,
          isOutOfCoverage: toolResult.isOutOfCoverage,
          // A-007: bawa status centroid ke sesi agar gerbang booking bisa
          // membedakan titik presisi dari estimasi kota/kecamatan.
          isEstimatedCentroid: toolResult.isEstimatedCentroid === true,
        },
      }, tenantId);
      // Persistensi zipcode: satu seam kanonis non-destruktif. Kode pos dipakai
      // Meta CAPI (advanced matching) dan tidak perlu hidup di state prompt.
      if (toolResult.__internalZipcode && customerId) {
        try {
          const { customerService } = await import('../../../services/customer.service');
          await customerService.updateCustomerZipcodeIfEmpty(
            customerId,
            toolResult.__internalZipcode,
            tenantId
          );
        } catch (_scErr2) {
          logBestEffortError('tool_pipeline.customer_updateCustomerZipcodeIfEmpty', _scErr2);
        }
      }
      // Fase 6C.3: persist koordinat presisi dari pesan customer turn ini (URL Maps/
      // geo/pin teks) ke profil customer via seam kanonis. Hanya bila bukti pin
      // benar-benar berasal dari teks masuk turn ini (anti riwayat/halusinasi LLM).
      const pinEv = (toolResult as any).__internalPinEvidence;
      if (pinEv && customerId) {
        try {
          const { evidenceMatchesIncoming } = await import('../../../domain/location-evidence');
          // Kontrak internal calculate_delivery memakai kosakata provenance
          // (url_coords/geo_coords/pin_text + rawEvidence); seam domain memakai
          // kosakata bukti (maps_url/geo_uri/pin_coords + raw). Petakan di sini.
          const evidenceKind =
            pinEv.kind === 'pin_text' ? 'pin_coords' : pinEv.kind === 'geo_coords' ? 'geo_uri' : 'maps_url';
          if (
            evidenceMatchesIncoming(
              { kind: evidenceKind, lat: pinEv.lat, lng: pinEv.lng, raw: pinEv.rawEvidence },
              cleanIncomingText || ''
            )
          ) {
            const { locationIngestService } = await import('../../../services/location-ingest.service');
            await locationIngestService.persistResolvedPin({
              customerId,
              tenantId,
              lat: pinEv.lat,
              lng: pinEv.lng,
              kind: pinEv.kind,
              isLive: pinEv.isLive === true,
              rawAddress: toolResult.formattedAddress,
              precomputed: {
                kelurahan: toolResult.kelurahan,
                kecamatan: toolResult.kecamatan,
                kota: toolResult.kota,
                zipcode: toolResult.__internalZipcode,
                distanceKm: (toolResult as any).__internalDistanceKm ?? toolResult.distanceKm,
                ongkir: (toolResult as any).__internalOngkirPromo ?? toolResult.ongkirPromo
                  ?? (toolResult as any).__internalOngkirNormal ?? toolResult.ongkirNormal,
                isOutOfCoverage: toolResult.isOutOfCoverage,
                isEstimatedCentroid: toolResult.isEstimatedCentroid === true,
              },
              markShareSent: pinEv.kind === 'url_coords' || pinEv.kind === 'geo_coords',
              source: 'chat_v3',
            });
          } else {
            console.log(JSON.stringify({ event: 'V3_PIN_PERSIST_SKIPPED_NOT_IN_TURN', conversationId, customerId, timestamp: new Date().toISOString() }));
          }
        } catch (e) {
          console.warn(JSON.stringify({ event: 'V3_PIN_PERSIST_FAILED', conversationId, customerId, error: (e as any)?.message || String(e), timestamp: new Date().toISOString() }));
        }
      }
      // Buku alamat (Fase 3): pilihan rumah tersimpan DIKUNCI ke sesi agar
      // save_reservation pada giliran berikutnya tahu titik kunjungan mana
      // yang disepakati. Lokasi baru (bukan pilihan tersimpan) → kunci dibuka.
      if ((savedHit?.id || savedHit?.label || (savedHit?.lat != null))) {
        session = await GoalTracker.updateGoalSession(conversationId, {
          activeSavedAddress: {
            id: savedHit.id,
            label: savedHit.label,
            address: savedHit.address,
            kelurahan: savedHit.kelurahan,
            kecamatan: savedHit.kecamatan,
            kota: savedHit.kota,
            lat: savedHit.lat,
            lng: savedHit.lng,
            ongkir: savedHit.ongkir,
            distanceKm: savedHit.distanceKm,
          },
        }, tenantId);
      } else if ((session as any).activeSavedAddress) {
        session = await GoalTracker.updateGoalSession(conversationId, {
          activeSavedAddress: undefined,
        }, tenantId);
      }
      // Auto-sync Google Contacts saat kelurahan/kecamatan baru terverifikasi di chat.
      // Jalur chat V3 persist via mirror GoalTracker (bukan customerService) sehingga
      // hook updateCustomerLocation tidak terpicu — sinkronisasi eksplisit non-blocking.
      // customerId di-resolve via conversation (CustomerGoalSession tidak membawa customerId).
      if (toolResult.kelurahan || toolResult.kecamatan) {
        void (async () => {
          try {
            const { prisma } = await import('../../../db/client');
            const conv = await prisma.conversation.findUnique({
              where: { id: conversationId },
              select: { customer_id: true },
            });
            const resolvedId = (conv as any)?.customer_id as string | undefined;
            if (!resolvedId) return;
            const { googleContactsService } = await import('../../../services/google-contacts.service');
            await googleContactsService.syncCustomer(tenantId, resolvedId, { trigger: 'chat' }).catch((_scErr3) => logBestEffortError('tool_pipeline.google_contacts', _scErr3));
          } catch (_scErr3) { logBestEffortError('tool_pipeline.conversation_findUnique', _scErr3); }
        })();
      }
      // Lifecycle ongkir (RC-3, sesi 535222; diperluas sesi 779408): QUOTED sah
      // bila nominal ongkir BENAR-BENAR diekspos ke LLM/customer. Kontrak baru:
      // ekspos terjadi bila customer menanya biaya (asksDeliveryFee) ATAU lokasi
      // terverifikasi presisi (ongkirPromo tersedia & bukan centroid). Estimasi
      // sentroid kecamatan BUKAN kutipan pasti → tetap jangan tandai QUOTED.
      const ongkirExposed =
        !toolResult.isOutOfCoverage &&
        !toolResult.isEstimatedCentroid &&
        (fnArgs.asksDeliveryFee === true || typeof toolResult.ongkirPromo === 'number');
      if (ongkirExposed) {
        session = await GoalTracker.markOngkirQuoted(conversationId, tenantId);
      }
    } else if (fnName === 'get_catalog_and_price' && toolResult.success) {
      // Audit 854065: inquirePrice eksplisit dari LLM = sinyal transaksional.
      if (fnArgs.inquirePrice === true && !session.priceDiscussed) {
        try {
          session = await GoalTracker.updateGoalSession(conversationId, { priceDiscussed: true }, tenantId);
        } catch (e) { logBestEffortError('tool_pipeline.goal_tracker', e); }
      }
      // Unified Knowledge Observability: daftarkan spesifikasi katalog resmi
      // ke trace retrievedChunks agar Inspector menampilkan seluruh ground truth
      // (artikel SOP + katalog layanan) yang dipakai LLM di Call 2.
      try {
        if (Array.isArray(toolResult.treatments)) {
          for (const t of toolResult.treatments.slice(0, 5)) {
            const key = `catalog-${String(t?.id || t?.name || '')}`;
            if (key && !args.seenChunkKeys.has(key)) {
              args.seenChunkKeys.add(key);
              args.retrievedChunks.push({
                id: key,
                title: `[Katalog Layanan] ${String(t?.name || '')}`,
                content: `${String(t?.description || '')}\nKategori: ${String(t?.category || '')}${typeof t?.durationMinutes === 'number' ? `, Durasi: ${Number(t.durationMinutes)} menit` : ''}, Promo: Rp ${Number(t?.promoPrice || 0).toLocaleString('id-ID')}`,
                similarity: 1.0,
                score: 1.0,
              } as any);
            }
          }
        }
      } catch (_) { logBestEffortError('tool_pipeline.best_effort', _); }
      // Fondasional sesi 973126: get_catalog_and_price adalah tool READ-ONLY.
      // Tanya katalog/harga/konsultasi gejala DILARANG mengunci
      // session.selectedTreatment. Status paket HANYA diset via
      // persetujuan eksplisit customer (GoalTracker.detectAgreedTreatment
      // khusus pesan user, afirmasi swap, atau save_reservation).
      // Blok auto-locking warisan (treatments[0] fallback) dihapus total.
      void fnArgs;
      void toolResult;
      // Audience-aware routing (anti cross-contamination 100% di tingkat tool):
      // MOMS/gestationalWeeks/momStage -> momProfile; BABY/KIDS/childAgeMonths -> children.
      const isMomArgs = fnArgs.category === 'MOMS' || fnArgs.category === 'BOTH'
        || fnArgs.gestationalWeeks != null || fnArgs.momStage != null;
      const isChildArgs = fnArgs.category === 'BABY' || fnArgs.category === 'KIDS' || fnArgs.category === 'BOTH'
        || fnArgs.childAgeMonths != null;
      // Fondasional BOTH: partisi gejala data-driven (bukan broadcast ke dua profil)
      const partitionBothSymptoms = (syms: string[]): { mom: string[]; child: string[] } => {
        if (!syms || syms.length === 0) return { mom: [], child: [] };
        try {
          const all = treatmentCatalogService.getAllServices(true, tenantId) || [];
          const byId = new Map(all.map((s: any) => [(s?.id || '').toLowerCase(), s]));
          const isMomService = (s: any): boolean => {
            if (s.category === 'MOMS') return true;
            if (s.category === 'BUNDLE') {
              try { return resolveServiceAudience(s as any, (id: string) => byId.get(id.toLowerCase())) === 'MOMS'; } catch { return false; }
            }
            return false;
          };
          const isChildService = (s: any): boolean => {
            if (s.category === 'BABY' || s.category === 'KIDS') return true;
            if (s.category === 'BUNDLE') {
              try { return resolveServiceAudience(s as any, (id: string) => byId.get(id.toLowerCase())) !== 'MOMS'; } catch { return true; }
            }
            return false;
          };
          const momPool = all.filter(isMomService);
          const childPool = all.filter(isChildService);
          const scoreAgainst = (symLower: string, pool: any[]): number => {
            let best = 0;
            for (const svc of pool) {
              const hay = `${svc.name || ''} ${svc.description || ''}`.toLowerCase();
              if (hay.includes(symLower)) {
                const inName = (svc.name || '').toLowerCase().includes(symLower) ? 4 : 0;
                best = Math.max(best, inName || 2);
              } else {
                for (const tok of symLower.split(/[^a-z0-9]+/).filter((w: string) => w.length > 2)) {
                  if ((svc.name || '').toLowerCase().includes(tok)) { best = Math.max(best, 4); break; }
                  if ((svc.description || '').toLowerCase().includes(tok)) best = Math.max(best, 2);
                }
              }
            }
            return best;
          };
          const mom: string[] = [];
          const child: string[] = [];
          for (const raw of syms) {
            const lower = String(raw || '').toLowerCase().trim();
            if (!lower) continue;
            const momScore = scoreAgainst(lower, momPool);
            const childScore = scoreAgainst(lower, childPool);
            if (momScore > childScore) mom.push(raw);
            else if (childScore > momScore) child.push(raw);
            else {
              // Tie: maternal keywords eksplisit → mom, selain itu child (data-driven fallback)
              const maternalTie = ['hamil','nifas','menyusui','laktasi','oksitosin','payudara','perineum','prenatal','postpartum','pegal','relaksasi'].some((k) => lower.includes(k));
              if (maternalTie) mom.push(raw); else child.push(raw);
            }
          }
          // Jika partisi kosong salah satu sisi (gejala ambigu) → jangan hilangkan: biarkan sisi yang ada
          return { mom, child };
        } catch {
          return { mom: [], child: [...syms] };
        }
      };
      if (isMomArgs) {
        const prevMom = session.momProfile || { complaints: [] as string[] };
        const mergedComplaints = [...(prevMom.complaints || [])];
        const momSymptoms = fnArgs.category === 'BOTH' ? partitionBothSymptoms(fnArgs.symptoms || []).mom : (fnArgs.symptoms || []);
        for (const s of momSymptoms) {
          if (s && !mergedComplaints.includes(s)) mergedComplaints.push(s);
        }
        const patch: any = { complaints: mergedComplaints };
        if (fnArgs.gestationalWeeks != null) patch.gestationalWeeks = fnArgs.gestationalWeeks;
        if (fnArgs.momStage != null) patch.stage = fnArgs.momStage;
        else if (!prevMom.stage && fnArgs.category === 'MOMS') patch.stage = 'GENERAL';
        session = await GoalTracker.updateGoalSession(conversationId, {
          momProfile: { ...prevMom, ...patch },
          ...(fnArgs.category ? { targetAudience: fnArgs.category as any } : {}),
        }, tenantId);
      }
      if (isChildArgs && (fnArgs.childAgeMonths != null || (fnArgs.symptoms && fnArgs.symptoms.length > 0))) {
        // BOTH: gejala anak tetap dicatat ke anak; MOMS-only: JANGAN timpa anak.
        const shouldWriteChild = fnArgs.category !== 'MOMS' || fnArgs.childAgeMonths != null;
        if (shouldWriteChild) {
          const childSymptoms = fnArgs.category === 'BOTH' ? partitionBothSymptoms(fnArgs.symptoms || []).child : (fnArgs.category === 'MOMS' ? [] : (fnArgs.symptoms || []));
          if (fnArgs.childAgeMonths != null || childSymptoms.length > 0) {
            const prevChild = session.childProfile || { symptoms: [] as string[] };
            const merged = [...(prevChild.symptoms || [])];
            for (const s of childSymptoms) {
              if (s && !merged.includes(s)) merged.push(s);
            }
            session = await GoalTracker.updateGoalSession(conversationId, {
              childProfile: {
                ageMonths: fnArgs.childAgeMonths ?? (prevChild as any).ageMonths,
                symptoms: merged,
              } as any,
            }, tenantId);
          }
        }
      } else if (!isMomArgs && !isChildArgs && fnArgs.symptoms && fnArgs.symptoms.length > 0) {
        // Fase 1 Track 1 (Anti Subject Contamination):
        // Jika targetAudience MOMS -> tulis ke momProfile.complaints
        // Jika BABY / KIDS -> tulis ke childProfile
        // Jika ambigu/kosong -> JANGAN tulis ke anak; aktifkan pendingSubjectClarification
        if (session.targetAudience === 'MOMS') {
          const prevMom = session.momProfile || { complaints: [] as string[] };
          const mergedComplaints = [...(prevMom.complaints || [])];
          for (const s of fnArgs.symptoms) {
            if (s && !mergedComplaints.includes(s)) mergedComplaints.push(s);
          }
          session = await GoalTracker.updateGoalSession(conversationId, {
            momProfile: { ...prevMom, complaints: mergedComplaints },
          }, tenantId);
        } else if (session.targetAudience === 'BABY' || session.targetAudience === 'KIDS') {
          session = await GoalTracker.updateGoalSession(conversationId, {
            childProfile: {
              ageMonths: fnArgs.childAgeMonths,
              symptoms: fnArgs.symptoms || [],
            },
          }, tenantId);
        } else {
          session = await GoalTracker.updateGoalSession(conversationId, {
            pendingSubjectClarification: true,
          }, tenantId);
        }
      }
    } else if (fnName === 'save_reservation' && toolResult.success) {
      // Reservasi tercatat sebagai pending (ketersediaan dicekkan tim Bidan);
      // isConfirmed tetap false agar state = RESERVATION_SENT, bukan COMPLETED.
      // Skema 462651: tandai butuh verifikasi staf agar acknowledgement
      // berikutnya (oke/siap) memicu 1x closing + handoff, bukan loop LLM.
      // Reset bookingCommitConfirmed agar turn berikutnya tidak otomatis membuka save_reservation.
      session = await GoalTracker.updateGoalSession(conversationId, {
        selectedTreatment: fnArgs.treatmentName,
        bookingCommitConfirmed: false,
        booking: {
          preferredDate: fnArgs.bookingDate,
          preferredTime: fnArgs.bookingTime,
          reservationId: toolResult.reservationId,
          isConfirmed: false,
          needsStaffVerification: true,
          handoffClosingSent: false,
        },
      }, tenantId);
    }
    // escalate_to_human: tanpa mutasi session (flag isEscalated di level execute).

    return { session };
  }
}
