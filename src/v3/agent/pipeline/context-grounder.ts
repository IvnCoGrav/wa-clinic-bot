/**
 * Stage 1 — ContextGrounder: deteksi sinyal percakapan, derivasi fase,
 * pelabelan internal jadwal, dan pra-pengambilan pengetahuan (Hybrid RAG).
 * Bebas dari panggilan LLM router.
 *
 * Fase 2 (dekomposisi god module): logika domain tinggal di modul terfokus —
 * fast-response-gate.ts, medical-signal-detector.ts, booking-commit-gate.ts,
 * phase-resolver.ts. Berkas ini adalah lean coordinator (prepareSession,
 * applySessionLatches, buildContextSummary, ground) + fasad kompatibilitas:
 * seluruh impor lama (`ContextGrounder.X`, `FastResponseGate`, tipe, konstanta)
 * tetap berfungsi 100% tanpa perubahan (zero breaking changes).
 */
import { CustomerGoalSession, GoalTracker } from '../../state/goal-tracker';
import { PatientProfileExtractor } from '../../state/patient-extractor';
import { V3ConversationSummarizer } from '../../state/conversation-summarizer';
import { ConversationState } from '@prisma/client';
import type { AgentRunnerOutput, V3RetrievedChunk } from '../agent-runner';
import type { NormalizedQuotedMessage } from '../../../utils/canonical-message-normalizer';
import {
  deriveConversationPhase,
  buildPhaseDirective,
  deriveConversationState,
} from './phase-resolver';
import type { ConversationPhase } from './phase-resolver';
import {
  isBookingCommitReady,
  detectAgreedTreatment,
} from './booking-commit-gate';
import { hasBookingCommitSignal, hasBookingRetreatSignal } from '../../../utils/date-confirmation';
import {
  hasScheduleSignal,
  isScheduleCheckEngagement,
  isScheduleAvailabilityText,
  assignInternalScheduleLabel,
  hasFallInjurySignal,
  extractTimeHint,
  extractTimeOfDayHint,
  hasVaccineSignal,
  isSubstantiveForPreGrounding,
} from './medical-signal-detector';
import {
  FastResponseGate,
  isShortAcknowledgement,
  isRecruitmentInquiry,
  isPureImageMessage,
  resolvePostReservationAck,
  POST_RESERVATION_CLOSING,
  POST_SCHEDULE_CHECK_CLOSING,
} from './fast-response-gate';
import type { FastGateArgs, FastGateResult } from './fast-response-gate';
import { logBestEffortError } from '../../../utils/safe-catch';

// Re-export total: pemanggil lama & unit test tak perlu mengubah impor.
export type { ConversationPhase };
export type { FastGateArgs, FastGateResult };
export {
  deriveConversationPhase,
  buildPhaseDirective,
  deriveConversationState,
  isBookingCommitReady,
  detectAgreedTreatment,
  hasScheduleSignal,
  isScheduleCheckEngagement,
  isScheduleAvailabilityText,
  assignInternalScheduleLabel,
  hasFallInjurySignal,
  extractTimeHint,
  hasVaccineSignal,
  isSubstantiveForPreGrounding,
  extractTimeOfDayHint,
  FastResponseGate,
  isShortAcknowledgement,
  isRecruitmentInquiry,
  isPureImageMessage,
  resolvePostReservationAck,
  POST_RESERVATION_CLOSING,
  POST_SCHEDULE_CHECK_CLOSING,
};

export interface GroundingInput {
  incomingText: string;
  cleanIncomingText: string;
  session: CustomerGoalSession;
  tenantId: string;
  phone: string;
  conversationId: string;
  isFollowUp: boolean;
  /** Kumpulan kunci chunk yang sudah tercatat turn ini (dedup lintas pre-grounding + tool). */
  seenChunkKeys: Set<string>;
  /** Akumulator observability chunks (dimutasi in-place). */
  retrievedChunks: V3RetrievedChunk[];
}

export interface GroundingOutput {
  phase: ConversationPhase;
  phaseDirective: string;
  hasScheduleSignal: boolean;
  hasFallInjury: boolean;
  hasVaccineSignal: boolean;
  timeHint: string | null;
  retrievedChunks: V3RetrievedChunk[];
  emptyKnowledgeResult: boolean;
  /** Cadangan antarmuka (saat ini selalu null — belum ada logika komposisi di hulu). */
  bundleCompositionNote: string | null;
  preGroundingBlock: string;
}

export class ContextGrounder {
  public static deriveConversationPhase = deriveConversationPhase;
  public static buildPhaseDirective = buildPhaseDirective;
  public static deriveConversationState = deriveConversationState;
  public static isBookingCommitReady = isBookingCommitReady;
  public static detectAgreedTreatment = detectAgreedTreatment;
  public static hasScheduleSignal = hasScheduleSignal;
  public static assignInternalScheduleLabel = assignInternalScheduleLabel;
  public static hasFallInjurySignal = hasFallInjurySignal;
  public static extractTimeHint = extractTimeHint;
  public static hasVaccineSignal = hasVaccineSignal;
  public static isSubstantiveForPreGrounding = isSubstantiveForPreGrounding;
  public static extractTimeOfDayHint = extractTimeOfDayHint;

  /**
   * Fondasi 3 (sesi 983902) — deteksi pertanyaan cakupan area/wilayah layanan
   * secara deterministik: kata cakupan + penanda "mana", atau pemanggilan
   * "dipanggil ke mana". Kata "area" tanpa pola ("ada area yang sakit")
   * DILARANG false-positive. Jika aktif + lokasi belum dikenal, Call 1
   * diarahkan ke get_clinic_policy_faq(homebase_and_coverage).
   */
  public static hasClinicAreaSignal(text: string): boolean {
    const lower = (text || '').toLowerCase();
    if (!lower.trim()) return false;
    const tokens = lower.replace(/[^a-z0-9]+/g, ' ').split(' ').filter((t) => t.length > 0);
    const asksMana = tokens.some((t) => t === 'mana' || t === 'mananya' || t === 'manaa' || t === 'mna');
    if (!asksMana) return false;
    const hasCoverageNoun = ['area', 'wilayah', 'cakupan', 'jangkauan', 'cover']
      .some((w) => lower.includes(w));
    if (hasCoverageNoun) return true;
    if (lower.includes('panggil')) return true;
    return false;
  }

  private static buildQuotedBlock(q?: NormalizedQuotedMessage): string {
    const raw = (q?.content || '').replace(/\s+/g, ' ').trim();
    if (!raw) return '';
    const snippet = raw.length > 140 ? `${raw.slice(0, 137)}...` : raw;
    return (
      `[PESAN YANG DIBALAS CUSTOMER]: "${snippet}"\n` +
      '(Respon dan pilihan customer di bawah ini merujuk langsung pada pesan yang dikutip tersebut.)\n'
    );
  }

  /**
   * Ringkasan konteks deterministik (0 token): apa yang SUDAH dibahas, FOKUS saat ini,
   * dan apa yang DILARANG diulang — anti kaset-rusak & anti amnesia antar turn.
   */
  public static buildContextSummary(
    session: CustomerGoalSession,
    cleanIncomingText: string,
    conversationHistory: Array<{ role: string; content: string }>,
    quotedContext?: NormalizedQuotedMessage
  ): string {
    try {
      const summary = V3ConversationSummarizer.summarize(session, cleanIncomingText, {
        history: conversationHistory.map((h) => ({ role: h.role as 'user' | 'assistant', content: h.content })),
        customerInput: cleanIncomingText,
      });
      const quotedBlock = this.buildQuotedBlock(quotedContext);
      const body = quotedBlock ? `${quotedBlock}${summary}` : summary;
      // Pin lokasi permanen di baris teratas grounding (Rule 16 anti-amnesia):
      // begitu lokasi tersimpan di sesi, LLM melihatnya SEBELUM ringkasan lain.
      const loc = (session as any)?.location;
      if (loc && (loc.kelurahan || loc.kecamatan || loc.kota || loc.rawText)) {
        const label = loc.kelurahan || loc.kecamatan || loc.kota || loc.rawText;
        // C.3 (audit #199): jarak km disuntik HANYA untuk lokasi PRESISI
        // (kelurahan/kecamatan/kota terstruktur) — bukan rawText kota luas.
        // Pertajam kontrak lama 779408: jangan bocorkan angka jarak dari label
        // wilayah kasar (anti "sebut jarak tanpa ditanya").
        const isPrecise = Boolean(loc.kelurahan || loc.kecamatan || loc.kota);
        const dist = (isPrecise && loc.distanceKm != null) ? ` (${loc.distanceKm} km, rute aktif)` : '';
        return `[LOKASI TERKUNCI]: ${label}${dist}\n${body}`;
      }
      return body;
    } catch (e) {
      return '';
    }
  }

  /**
   * Latch session pra-routing (fire-and-forget aman, tak pernah menggagalkan turn):
   * pelabelan internal jadwal, pembuka eksposur transaksional, dan petunjuk waktu.
   * Mengembalikan session terbaru (identity sama bila tak ada perubahan).
   */
  public static async applySessionLatches(
    session: CustomerGoalSession,
    cleanIncomingText: string,
    conversationId: string,
    tenantId: string
  ): Promise<CustomerGoalSession> {
    // Phase 3 — pelabelan internal "Tanya Jadwal" (DB only, zero WAHA).
    if (conversationId && hasScheduleSignal(cleanIncomingText)) {
      await assignInternalScheduleLabel(conversationId, tenantId);
    }

    // Audit 854065 (MODE TRANSASIONAL): pertanyaan harga membuka eksposur
    // total resmi di grounding (sekali dibuka, berlaku sisa sesi).
    const { extractFastIntents } = await import('../persona');
    if (conversationId && !session.priceDiscussed
      && extractFastIntents(cleanIncomingText).includes('ask_price')) {
      // Persist best-effort; JANGAN timpa sesi lokal dengan hasil GoalTracker
      // (saat DB offline hasilnya kehilangan `booking` → amnesia jadwal).
      session.priceDiscussed = true;
      try {
        await GoalTracker.updateGoalSession(conversationId, { priceDiscussed: true }, tenantId);
      } catch (e) { logBestEffortError('context_grounder.goal_tracker', e); }
    }

    // Fase 2 + 152a — LIFECYCLE pendingScheduleCheck (CASE-039, anti eskalasi palsu):
    // flag "menunggu ack" hanya sah bila turn ini benar-benar ENGAGEMENT jadwal
    // (ack / verba komitmen / pertanyaan ketersediaan). Kalimat deklaratif yang
    // sekadar MENYEBUT nama hari untuk menunda ("belum dulu ya karena jumat kami
    // pergi") BUKAN engagement → penantian dibatalkan (state lifecycle, bukan
    // daftar frasa "batal/jangan").
    if (conversationId && session.booking?.pendingScheduleCheck === true
      && !session.booking?.reservationId
      && !isScheduleCheckEngagement(cleanIncomingText)) {
      const clearedBooking = {
        ...(session.booking || {}),
        pendingScheduleCheck: false,
        requestedTimeHint: undefined,
        handoffClosingSent: false,
      };
      session = { ...session, booking: clearedBooking } as CustomerGoalSession;
      // Persist best-effort; sumber kebenaran turn ini tetap sesi lokal (anti
      // kehilangan booking saat DB offline / fallback memory).
      try {
        await GoalTracker.updateGoalSession(conversationId, { booking: clearedBooking }, tenantId);
      } catch (e) { logBestEffortError('context_grounder.goal_tracker', e); }
    }

    // Audit 337101 & Plan 7 (anti CTA-looping, latch resilience & pendingScheduleCheck):
    // petunjuk waktu yang diminta ("sekarang", nama hari, "hari biasa") dicatat ke
    // booking.requestedTimeHint walau reservasi BELUM dibuat — agar turn ongkir
    // berikutnya tidak menodong hari lagi, dan diperbarui bila customer mengganti hari.
    // Jika lokasi atau treatment sudah diketahui, tandai pendingScheduleCheck agar ack
    // penegasan ("oke/baik/tunggu") dapat dieskalasi ke antrean staf tanpa loop.
    if (conversationId
      && isScheduleCheckEngagement(cleanIncomingText)
      && (isScheduleAvailabilityText(cleanIncomingText)
        || extractTimeHint(cleanIncomingText) !== null
        || hasBookingCommitSignal(cleanIncomingText))
      && !session.booking?.preferredDate
      && !session.booking?.reservationId) {
      const hint = extractTimeHint(cleanIncomingText);
      const hasLocationOrTreatment = Boolean(
        session.location?.kelurahan ||
        session.location?.distanceKm != null ||
        session.selectedTreatment ||
        (session.cartItems && session.cartItems.length > 0)
      );

      let bookingChanged = false;
      const nextBooking = { ...(session.booking || {}), isConfirmed: false };

      if (hint && hint !== session.booking?.requestedTimeHint) {
        nextBooking.requestedTimeHint = hint;
        bookingChanged = true;
      }
      if (hasLocationOrTreatment && !session.booking?.pendingScheduleCheck) {
        nextBooking.pendingScheduleCheck = true;
        bookingChanged = true;
      }

      // Sesi 180166 FM3 (anti-amnesia jam): preferensi jam kunjungan
      // ("jam 10 pagi") dicatat ke booking.preferredTime. Hanya diisi saat
      // terdeteksi; DILARANG menghapus preferredTime yang sudah ada bila turn
      // berikutnya membahas hal lain (tanpa sinyal jam baru).
      const timeOfDay = extractTimeOfDayHint(cleanIncomingText);
      if (timeOfDay && timeOfDay !== session.booking?.preferredTime) {
        nextBooking.preferredTime = timeOfDay;
        bookingChanged = true;
      }

      if (bookingChanged) {
        session.booking = nextBooking;
        try {
          session = await GoalTracker.updateGoalSession(conversationId, {
            ...session,
            booking: nextBooking,
          }, tenantId);
        } catch (e) { logBestEffortError('context_grounder.goal_tracker', e); }
      }
    }
    // Kontraindikasi demam: suhu ≥ ambang (default 37.8°C, ClinicPolicy DB bila ada) atau demam terindikasi (feverSuspected).
    const feverTemp = PatientProfileExtractor.parseFeverTemperature(cleanIncomingText);
    const feverSuspected = PatientProfileExtractor.isFeverSuspected(cleanIncomingText);
    if (conversationId && (feverTemp !== null || feverSuspected)) {
      // Threshold dari ClinicPolicy bila tersedia, fallback 37.8
      let feverThreshold = 37.8;
      try {
        const { prisma } = await import('../../../db/client');
        const policy = await (prisma as any).clinicPolicy?.findFirst?.({ where: { tenant_id: tenantId, topic: 'fever_contraindication' } });
        const summary = policy?.factual_summary || '';
        const m = summary.match(/(\d{2}(?:[.,]\d)?)\s*°?C/);
        if (m) {
          const v = parseFloat(m[1].replace(',', '.'));
          if (Number.isFinite(v) && v >= 37 && v <= 39) feverThreshold = v;
        }
      } catch (_scErr2) { logBestEffortError('context_grounder.best_effort', _scErr2); }
      const isContraindicated = feverTemp !== null ? feverTemp >= feverThreshold : feverSuspected;
      if (isContraindicated) {
        try {
          session = await GoalTracker.updateGoalSession(conversationId, { feverContraindication: true, feverSuspected: true } as any, tenantId);
        } catch (_scErr2) { logBestEffortError('context_grounder.goal_tracker', _scErr2); }
        (session as any).feverContraindication = true;
        (session as any).feverSuspected = true;
      }
    }

    // Rule 5 (Active User Commitment Gate, sticky latch): bila pesan customer
    // saat ini memuat verba komitmen booking eksplisit, kunci flag sesi agar
    // tetap terbaca pada turn-turn berikutnya (customer menjawab hari/jam di
    // turn terpisah tanpa mengulang verba komitmen). Data-driven via
    // hasBookingCommitSignal — satu sumber kebenaran, tanpa regex hafalan.
    if (conversationId && !session.bookingCommitConfirmed) {
      if (hasBookingCommitSignal(cleanIncomingText)) {
        try {
          session = await GoalTracker.updateGoalSession(conversationId, { bookingCommitConfirmed: true }, tenantId);
        } catch (e) { logBestEffortError('context_grounder.goal_tracker', e); }
      }
    }
    // Fase 2.1 (anti-sticky-leak): flag komitmen DILEPAS bila customer mundur /
    // menunda / kembali bertanya ketersediaan ("tunggu dulu mba", "batal",
    // "sabtu jam 10 kosong gak") — TANPA verba komitmen baru di turn ini.
    // Berbasis sinyal state, bukan hafalan kalimat (hasBookingRetreatSignal).
    else if (conversationId && session.bookingCommitConfirmed === true
      && !hasBookingCommitSignal(cleanIncomingText)
      && hasBookingRetreatSignal(cleanIncomingText)) {
      session = { ...session, bookingCommitConfirmed: false } as CustomerGoalSession;
      try {
        await GoalTracker.updateGoalSession(conversationId, { bookingCommitConfirmed: false }, tenantId);
      } catch (e) { logBestEffortError('context_grounder.goal_tracker', e); }
    }

    return session;
  }

  /**
   * Penyiapan session pra-gate (rehidrasi riwayat + sinkronisasi profil):
   * auto-capture treatment disepakati, sinkronisasi keranjang, profil anak,
   * dan profil ibu — deterministik, fail-safe per blok. Urutan dipertahankan
   * persis seperti orkestrator monolitik (pra-gate sapaan).
   */
  public static async prepareSession(args: {
    session: CustomerGoalSession;
    conversationId: string;
    tenantId: string;
    incomingText: string;
    history: Array<{ role: string; content: string }>;
  }): Promise<{
    session: CustomerGoalSession;
    conversationHistory: Array<{ role: string; content: string }>;
    cleanIncomingText: string;
    isFollowUp: boolean;
  }> {
    const { conversationId, tenantId, incomingText } = args;
    let { session } = args;
    // Teks bersih (tanpa tag iklan Promo[...]) khusus lapisan inferensi LLM.
    const { stripAdTags } = await import('../../../utils/lead-greeting-detector');
    const cleanIncomingText = stripAdTags(incomingText) || incomingText;
    let conversationHistory = [...args.history];
    if (conversationHistory.length === 0 && conversationId) {
      try {
        const { messageService } = await import('../../../services/message.service');
        const recentMsgs = await messageService.getRecentMessages(conversationId, 20, tenantId);
        conversationHistory = (recentMsgs || []).map((m: any) => ({
          role: (m.direction === 'INBOUND' ? 'user' : 'assistant') as 'user' | 'assistant',
          content: m.content,
        }));
      } catch (e) { logBestEffortError('context_grounder.best_effort', e); }
    }

    // Auto-capture ringan: jika riwayat obrolan aktif menyebut layanan katalog yang
    // disepakati (misal Pulih Ceria, Cukur) sementara session belum mencatatnya,
    // sinkronkan selectedTreatment agar header status tidak amnesia pada turn berikut.
    // Data-driven dari katalog aktif (tanpa regex/daftar hardcode).
    if (!session.selectedTreatment && conversationId) {
      try {
        const { treatmentCatalogService } = await import('../../../services/treatment-catalog.service');
        const agreed = detectAgreedTreatment(
          conversationHistory,
          treatmentCatalogService.getAllServices(true, tenantId).map((s) => s.name),
          session
        );
        if (agreed) {
          session = await GoalTracker.updateGoalSession(conversationId, {
            selectedTreatment: agreed,
          }, tenantId);
        }
      } catch (e) { logBestEffortError('context_grounder.goal_tracker', e); }
    }

    const isFollowUp = conversationHistory.some((m) => m.role === 'assistant');

    // Sinkronisasi keranjang layanan dari riwayat + pesan masuk (deterministik),
    // agar penambahan add-on (Sinar Moksa, Cukur) tidak amnesia antar turn.
    if (conversationId) {
      try {
        const { treatmentCatalogService } = await import('../../../services/treatment-catalog.service');
        const catalogMapped = treatmentCatalogService.getAllServices(true, tenantId).map((s) => ({
          id: (s as any).id,
          name: s.name,
          promoPrice: s.promoPrice,
          originalPrice: s.originalPrice,
          category: s.category,
          // Audit 887216: metadata rentang usia mengalir ke cart-manager agar
          // collision multi-tier usia dapat diputus deterministik dari DB.
          ageTier: (s as any).ageTier,
          // Phase 2 (audit 315036): metadata komposisi bundle untuk
          // rekonsiliasi bundle vs parsial di syncCartItems (data-driven).
          bundleItemIds: (s as any).bundleItemIds || [],
          isAddon: (treatmentCatalogService as any).isAddonService
            ? (treatmentCatalogService as any).isAddonService(s)
            : false,
        }));
        const cartHistory = [...conversationHistory, { role: 'user', content: cleanIncomingText }];
        const syncedCart = GoalTracker.syncCartItems(session, cartHistory, catalogMapped);
        if (JSON.stringify(syncedCart) !== JSON.stringify(session.cartItems || [])) {
          // Audit 854065 (swap): afirmasi tukar → selectedTreatment ikut ke
          // layanan baru agar grounding & template tidak tertinggal di lama.
          const swap = GoalTracker.resolveAffirmativeSwap(
            { ...session, cartItems: session.cartItems } as any, cartHistory, catalogMapped
          );
          const swappedNow = swap && syncedCart.some(
            (c) => c.name.toLowerCase() === swap.newName.toLowerCase()
          );
          session = await GoalTracker.updateGoalSession(conversationId, {
            cartItems: syncedCart,
            totalPrice: GoalTracker.calcCartTotal({ ...session, cartItems: syncedCart }),
            ...(swappedNow ? { selectedTreatment: swap.newName } : {}),
          }, tenantId);
        }
      } catch (e) { logBestEffortError('context_grounder.goal_tracker', e); }
    }

    // Ekstraksi profil anak otomatis dari pesan masuk (usia, gejala, peran Adik/Kakak),
    // sinkron ke session.children (+ mirror childProfile) sebelum pemanggilan LLM.
    // Guard maternal-only di dalam syncChildrenProfiles mencegah "38 weeks" bocor ke usia anak.
    if (conversationId && cleanIncomingText) {
      try {
        const nextChildren = GoalTracker.syncChildrenProfiles(session, cleanIncomingText);
        // Gerbang disambiguasi multi-anak (sesi 214956): latch naik saat usia
        // kedua muncul tanpa sinyal eksplisit; turun HANYA saat sinyal jumlah
        // eksplisit tiba (bukan tiap turn netral — anti hilang sebelum jawab).
        const unconfirmedNow = GoalTracker.detectUnconfirmedMultiChild(session.children, cleanIncomingText);
        let multiLatch: boolean | undefined;
        if (unconfirmedNow) multiLatch = true;
        else if (GoalTracker.isExplicitChildCountSignal(cleanIncomingText)) multiLatch = false;
        const latchChanged = multiLatch !== undefined && multiLatch !== (session.isMultiChildUnconfirmed || false);
        if (JSON.stringify(nextChildren) !== JSON.stringify(session.children || []) || latchChanged) {
          const firstChild = nextChildren[0];
          session = await GoalTracker.updateGoalSession(conversationId, {
            children: nextChildren,
            childProfile: firstChild
              ? { name: firstChild.name, roleLabel: firstChild.roleLabel, ageMonths: firstChild.ageMonths, symptoms: [...(firstChild.symptoms || [])] }
              : session.childProfile,
            ...(multiLatch !== undefined ? { isMultiChildUnconfirmed: multiLatch } : {}),
          }, tenantId);
        }
      } catch (e) { logBestEffortError('context_grounder.goal_tracker', e); }
    }

    // Ekstraksi profil ibu multi-audience (kehamilan/nifas/keluhan Bunda) + subjek perawatan.
    // First-class MomProfileState — terpisah 100% dari data anak (anti kontaminasi silang).
    if (conversationId && cleanIncomingText) {
      try {
        const nextMom = GoalTracker.syncMomProfile(session, cleanIncomingText);
        const nextAudience = GoalTracker.detectTargetAudience(cleanIncomingText);
        const momChanged = JSON.stringify(nextMom || null) !== JSON.stringify(session.momProfile || null);
        // Naikkan ke BOTH bila kedua sinyal hadir di turn berbeda (misal turn 1 MOMS, turn 2 anak)
        let resolvedAudience = nextAudience || session.targetAudience;
        if (session.targetAudience && nextAudience && session.targetAudience !== nextAudience) {
          const oneMom = session.targetAudience === 'MOMS' || nextAudience === 'MOMS';
          const oneChild = session.targetAudience === 'BABY' || session.targetAudience === 'KIDS' || nextAudience === 'BABY' || nextAudience === 'KIDS';
          if (oneMom && oneChild) resolvedAudience = 'BOTH';
          else resolvedAudience = nextAudience;
        }
        if (momChanged || (resolvedAudience && resolvedAudience !== session.targetAudience)) {
          session = await GoalTracker.updateGoalSession(conversationId, {
            ...(momChanged ? { momProfile: nextMom } : {}),
            ...(resolvedAudience ? { targetAudience: resolvedAudience } : {}),
          }, tenantId);
        }
      } catch (e) { logBestEffortError('context_grounder.goal_tracker', e); }
    }

    return { session, conversationHistory, cleanIncomingText, isFollowUp };
  }

  /**
   * Grounding komposit Stage 1: fase + direktif + sinyal + Hybrid RAG
   * pre-retrieval. Panggilan RAG knowledgeService terbungkus di sini;
   * chunks diakumulasikan ke retrievedChunks (milik pemanggil) dengan
   * dedup via seenChunkKeys. Tanpa mutasi messages (pemanggil menempel
   * preGroundingBlock ke system prompt).
   */
  public static async ground(input: GroundingInput): Promise<GroundingOutput> {
    const { cleanIncomingText, session, tenantId, isFollowUp } = input;
    const phase = deriveConversationPhase(session, isFollowUp);
    const phaseDirective = buildPhaseDirective(phase, session);
    const scheduleSignal = hasScheduleSignal(cleanIncomingText);
    const fallInjury = hasFallInjurySignal(cleanIncomingText);
    const vaccineSignal = hasVaccineSignal(cleanIncomingText);
    const timeHint = extractTimeHint(cleanIncomingText);

    let preGroundingBlock = '';
    try {
      if (isSubstantiveForPreGrounding(cleanIncomingText)) {
        const { knowledgeBaseService } = await import('../../../services/knowledge.service');
        // Audit 315036: limit 3 agar pertanyaan multi-topik ("cukur + pijat
        // terapi") tidak memotong artikel definisi terapi.
        let preChunks = await knowledgeBaseService.searchRelevantChunks(cleanIncomingText, 3, tenantId);
        // Defense-in-depth: filter rank rendah yang lolos dari service (≥0.35)
        if (preChunks && preChunks.length > 0) {
          preChunks = (preChunks as any[]).filter((c: any) => {
            const r = typeof c.rank === 'number' ? c.rank : typeof c.similarity === 'number' ? c.similarity : typeof c.score === 'number' ? c.score : 0.9;
            return r >= 0.35;
          });
        }
        if (preChunks && preChunks.length > 0) {
          preGroundingBlock = `[PANDUAN KNOWLEDGE BASE RESMI KLINIK]\n`
            + `Berikut panduan resmi klinik yang relevan dengan pertanyaan customer saat ini. Jadikan sebagai acuan utama jawaban (grounded), jangan mengarang di luar panduan ini:\n`
            + preChunks.map((c: any, i: number) => `Artikel ${i + 1} — ${c.title}:\n${c.content}`).join('\n\n');
          for (const c of preChunks as any[]) {
            const key = String((c as any)?.id || (c as any)?.title || '');
            if (key && !input.seenChunkKeys.has(key)) {
              input.seenChunkKeys.add(key);
              const realScore = typeof (c as any)?.similarity === 'number' ? (c as any).similarity
                : (typeof (c as any)?.score === 'number' ? (c as any).score
                : (typeof (c as any)?.rank === 'number' ? (c as any).rank : 0.9));
              input.retrievedChunks.push({
                id: String((c as any)?.id || key),
                title: String((c as any)?.title || ''),
                content: String((c as any)?.content || ''),
                similarity: realScore,
                score: realScore,
              } as any);
            }
          }
        } else {
          preGroundingBlock = `[PANDUAN KNOWLEDGE BASE]\nTidak ditemukan artikel spesifik untuk pertanyaan ini. Jawab berdasarkan informasi umum yang terverifikasi dan jangan mengarang informasi klinis di luar kewenangan.`;
        }
      }
    } catch (e) { logBestEffortError('context_grounder.best_effort', e); }

    return {
      phase,
      phaseDirective,
      hasScheduleSignal: scheduleSignal,
      hasFallInjury: fallInjury,
      hasVaccineSignal: vaccineSignal,
      timeHint,
      retrievedChunks: input.retrievedChunks,
      emptyKnowledgeResult: false,
      bundleCompositionNote: null,
      preGroundingBlock,
    };
  }
}
