/**
 * ING-10 — Seam bersama pipeline ingress WAHA & WABA.
 *
 * Sebelumnya kedua route webhook menduplikasi:
 *  1. guard pesan basi (stale/catch-up) beserta bypass GPS/form/reservasi,
 *  2. penentuan bypass admin/Skip,
 *  3. pre-logging inbound yang tidak dibalas (stale, blocked, human-handling).
 *
 * Modul ini adalah sumber tunggal untuk keputusan tersebut agar aturan tidak
 * menyimpang antar provider. Fungsi klasifikasi bersifat MURNI (tanpa I/O)
 * sehingga dapat diuji adversarial tanpa DB/Redis; helper I/O hanya membungkus
 * service yang sudah ada.
 */
import { prisma } from '../../db/client';
import { customerService } from '../customer.service';
import { conversationService } from '../conversation.service';
import { messageService } from '../message.service';
import { hasBypassLabel, checkCustomerBypass } from '../../utils/customer-bypass';

/** Batas umur default pesan masuk (detik) — dipakai bila env tidak diisi. */
export const DEFAULT_MAX_INBOUND_AGE_SECONDS = 300;

/** Ambang batas timestamp milidetik (epoch ms > 1e10; epoch detik jauh di bawahnya). */
const MILLISECOND_THRESHOLD = 10_000_000_000;

/** Batas umur maksimal pesan catch-up yang masih ditandai unread bila belum dibalas (24 jam). */
const CATCHUP_UNREAD_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Parsing deterministik timestamp provider (WAHA/WABA): menerima epoch detik,
 * epoch milidetik, Date, atau string ISO (YYYY-MM-DD...). Nilai tidak valid/<= 0 → undefined.
 */
export function parseProviderTimestamp(timestamp: unknown): Date | undefined {
  if (timestamp === null || timestamp === undefined || timestamp === '') return undefined;
  if (timestamp instanceof Date) {
    return Number.isNaN(timestamp.getTime()) || timestamp.getTime() <= 0 ? undefined : timestamp;
  }
  const rawTs = Number(timestamp);
  if (Number.isFinite(rawTs) && rawTs > 0) {
    const ms = rawTs > MILLISECOND_THRESHOLD ? rawTs : rawTs * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? undefined : d;
  }
  if (typeof timestamp === 'string' && /^\d{4}-\d{2}-\d{2}/.test(timestamp.trim())) {
    const d = new Date(timestamp.trim());
    return Number.isNaN(d.getTime()) || d.getTime() <= 0 ? undefined : d;
  }
  return undefined;
}

export type StaleInboundReason =
  | 'fresh'
  | 'gps_share'
  | 'reservation_form'
  | 'image'
  | 'stale';

export interface StaleInboundDecision {
  /** true bila pesan melewati ambang umur. */
  stale: boolean;
  /** `proceed` = lanjut pipeline; `log_only` = catat ke DB lalu drop. */
  action: 'proceed' | 'log_only';
  reason: StaleInboundReason;
  /** Umur pesan (detik); null bila timestamp tidak valid. */
  ageSeconds: number | null;
}

export interface StaleInboundInput {
  /** Timestamp provider: epoch detik atau milidetik (string/number). */
  timestamp?: string | number | null;
  /** Ambang batas; <= 0 berarti guard dimatikan. Default dari env. */
  maxAgeSeconds?: number;
  /** Sinyal GPS/shareloc — jangan dibuang meski basi. */
  isGpsShare?: boolean;
  /** Formulir reservasi terdeteksi — jangan dibuang meski basi. */
  isReservationForm?: boolean;
  /** Pesan gambar — tetap disimpan ke Live Chat. */
  isImage?: boolean;
  /** Waktu acuan (ms) — diinjeksi pada test. */
  nowMs?: number;
}

/** Baca ambang umur dari env (data teknis, bukan data bisnis). */
export function resolveMaxInboundAgeSeconds(
  raw: string | number | undefined = process.env.MAX_INBOUND_MESSAGE_AGE_SECONDS
): number {
  // Kosong/tidak diisi → batas default; terisi tapi bukan angka → guard mati (0),
  // mempertahankan perilaku `parseInt(...)` lama di kedua route.
  if (raw === undefined || raw === null || raw === '') return DEFAULT_MAX_INBOUND_AGE_SECONDS;
  const parsed = typeof raw === 'number' ? raw : parseInt(String(raw), 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Umur pesan dalam detik. Timestamp detik (10 digit) dan milidetik (13 digit)
 * sama-sama diterima; nilai tidak valid/0 → null (dianggap bukan pesan basi).
 */
export function computeInboundAgeSeconds(
  timestamp: string | number | null | undefined,
  nowMs: number = Date.now()
): number | null {
  const parsed = parseProviderTimestamp(timestamp);
  if (!parsed) return null;
  return Math.floor((nowMs - parsed.getTime()) / 1000);
}

/**
 * Klasifikasi deterministik pesan basi.
 *
 * Urutan prioritas WAJIB dipertahankan (paritas perilaku lama):
 *  1. GPS/shareloc  → lanjut (ingest GPS tidak boleh hilang),
 *  2. form reservasi → lanjut (capture tidak boleh hilang),
 *  3. gambar         → log-only (media tetap tersimpan),
 *  4. selain itu     → log-only.
 */
export function classifyStaleInbound(input: StaleInboundInput): StaleInboundDecision {
  const maxAgeSeconds = input.maxAgeSeconds ?? resolveMaxInboundAgeSeconds();
  const ageSeconds = computeInboundAgeSeconds(input.timestamp, input.nowMs);
  const notStale = !(maxAgeSeconds > 0) || ageSeconds === null || ageSeconds <= maxAgeSeconds;

  if (notStale) {
    return { stale: false, action: 'proceed', reason: 'fresh', ageSeconds };
  }
  if (input.isGpsShare) {
    return { stale: true, action: 'proceed', reason: 'gps_share', ageSeconds };
  }
  if (input.isReservationForm) {
    return { stale: true, action: 'proceed', reason: 'reservation_form', ageSeconds };
  }
  if (input.isImage) {
    return { stale: true, action: 'log_only', reason: 'image', ageSeconds };
  }
  return { stale: true, action: 'log_only', reason: 'stale', ageSeconds };
}

/** Cek bypass murni dari objek customer (staf internal, flag kolom, atau relasi label). */
export function hasInboundBypassFlag(customer: unknown): boolean {
  if (!customer) return false;
  return (
    (customer as any).is_internal_staff === true ||
    (customer as any).is_admin_labeled === true ||
    hasBypassLabel(customer)
  );
}

/**
 * Bypass admin/Skip: flag in-memory dulu, lalu pengecekan DB/phone.
 * Sumber tunggal untuk WAHA & WABA (sebelumnya dua salinan berbeda).
 */
export async function resolveInboundBypass(params: {
  customer?: any;
  phone: string;
  tenantId: string;
}): Promise<boolean> {
  const { customer, phone, tenantId } = params;
  if (hasInboundBypassFlag(customer)) return true;
  return checkCustomerBypass({ customerId: customer?.id, phone, tenantId });
}

export interface LogInboundWithoutReplyInput {
  tenantId: string;
  phone: string;
  contactName?: string | null;
  content: string;
  waMessageId?: string | null;
  payloadRaw?: unknown;
  /** Timestamp kirim asli dari provider (WhatsApp). */
  createdAt?: Date;
  /** Override status baca (null = paksa unread; Date = tandai terbaca). */
  readAt?: Date | null;
  /**
   * Jika true bersama `isHistorical` + `createdAt`: pesan catch-up dalam 24 jam
   * terakhir tetap dibiarkan unread (`read_at = null`) apabila belum ada balasan
   * OUTBOUND yang lebih baru dari waktu kirim pesan tersebut.
   */
  preserveUnreadIfUnreplied?: boolean;
  /** true = pesan historis (catch-up), tidak memicu evaluasi MQL. */
  isHistorical?: boolean;
  /** true = lewati evaluasi MQL (pesan bypass/admin). */
  skipMqlEvaluation?: boolean;
  /** Objek yang sudah dimuat route — mencegah lookup ganda. */
  customer?: any;
  conversation?: any;
}

/**
 * Tentukan `read_at` untuk pesan catch-up (`isHistorical: true`):
 * - Usia > 24 jam → dianggap arsip lama (`read_at = msgDate`) agar tidak membanjiri unread.
 * - Sudah ada balasan OUTBOUND pada >= `msgDate` → sudah tertangani (`read_at = msgDate`).
 * - Belum ada balasan OUTBOUND → biarkan `null` agar tetap muncul sebagai Unread di LiveChat.
 */
export async function resolveCatchUpReadAt(params: {
  conversationId: string;
  tenantId: string;
  messageDate: Date;
  nowMs?: number;
}): Promise<Date | null> {
  const { conversationId, tenantId, messageDate } = params;
  const nowMs = params.nowMs ?? Date.now();
  if (nowMs - messageDate.getTime() > CATCHUP_UNREAD_WINDOW_MS) {
    return messageDate;
  }
  try {
    const newerOutbound = await prisma.message.findFirst({
      where: {
        conversation_id: conversationId,
        tenant_id: tenantId,
        direction: 'OUTBOUND',
        created_at: { gte: messageDate },
      },
      select: { id: true },
    });
    return newerOutbound ? messageDate : null;
  } catch {
    const memOut = messageService
      .getMemoryMessages()
      .some(
        (m) =>
          m.conversation_id === conversationId &&
          m.tenant_id === tenantId &&
          String(m.direction) === 'OUTBOUND' &&
          new Date(m.created_at).getTime() >= messageDate.getTime()
      );
    return memOut ? messageDate : null;
  }
}

/**
 * Pre-logging inbound yang TIDAK dibalas bot (stale, blocked, human-handling,
 * bypass). Memastikan audit trail & Live Chat tetap menerima pesan pada semua
 * jalur return dini — perilaku yang sebelumnya ditulis ulang di dua route.
 */
export async function logInboundWithoutReply(
  input: LogInboundWithoutReplyInput
): Promise<{ customerId: string; conversationId: string }> {
  const customer =
    input.customer ??
    (await customerService.getOrCreateCustomer(input.phone, input.contactName ?? undefined, input.tenantId));
  const conversation =
    input.conversation ?? (await conversationService.getOrCreateConversation(customer.id, input.tenantId));

  let resolvedReadAt = input.readAt;
  if (
    resolvedReadAt === undefined &&
    input.isHistorical &&
    input.preserveUnreadIfUnreplied &&
    input.createdAt
  ) {
    resolvedReadAt = await resolveCatchUpReadAt({
      conversationId: conversation.id,
      tenantId: input.tenantId,
      messageDate: input.createdAt,
    });
  }

  await messageService.logMessage({
    tenantId: input.tenantId,
    conversationId: conversation.id,
    direction: 'INBOUND',
    content: input.content,
    ...(input.waMessageId ? { waMessageId: input.waMessageId } : {}),
    ...(input.payloadRaw !== undefined ? { payloadRaw: input.payloadRaw } : {}),
    ...(input.createdAt ? { createdAt: input.createdAt } : {}),
    ...(resolvedReadAt !== undefined ? { readAt: resolvedReadAt } : {}),
    ...(input.isHistorical ? { isHistorical: true } : {}),
    ...(input.skipMqlEvaluation ? { skipMqlEvaluation: true } : {}),
  });

  return { customerId: customer.id, conversationId: conversation.id };
}
