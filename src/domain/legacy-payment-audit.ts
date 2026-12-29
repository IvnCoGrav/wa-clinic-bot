/**
 * legacy-payment-audit.ts
 * Domain murni (tanpa I/O) untuk klasifikasi anomali pembayaran lama.
 * Sumber kebenaran: kontrak Fase 5 plan 2026-12-29-status-lunas-terapis-payment-verified-at.md
 *
 * Aturan deterministik:
 * - VERIFIED_EVIDENCE: ada bukti kasir sah (STAFF_RECORD_PAYMENT, ADMIN_VERIFY_PAYMENT,
 *   atau AUTO_PAYMENT_PROOF_ATTACHED dengan needsVerification=false).
 * - PROOF_PENDING_REVIEW: ada bukti transfer yang belum diverifikasi (AUTO_PAYMENT_PROOF_ATTACHED
 *   needsVerification=true) atau ada proof/method tanpa bukti kasir sah.
 * - UNVERIFIED_LEGACY: purchase_occurred_at ada tapi tidak ada bukti kasir/bukti apa pun
 *   (termasuk baris yang hanya punya APPROVE_PURCHASE_EVENT / BACKFILL_PURCHASE_OCCURRED_AT).
 * - CONFLICT: ada STAFF_PAYMENT_MISMATCH atau sinyal bertentangan.
 */

export type LegacyPaymentClassification =
  | 'VERIFIED_EVIDENCE'
  | 'PROOF_PENDING_REVIEW'
  | 'UNVERIFIED_LEGACY'
  | 'CONFLICT';

export type LegacyPaymentRecommendedAction =
  | 'BACKFILL_VERIFIED'
  | 'MARK_UNPAID_OR_VERIFY_MANUAL'
  | 'MANUAL_REVIEW'
  | 'SKIP_ALREADY_VERIFIED';

export type LegacyPaymentDecision = 'VERIFIED' | 'UNPAID';

export interface LegacyAuditLogLike {
  action: string | null | undefined;
  payload?: unknown;
  created_at?: Date | string | null;
}

export interface LegacyReservationLike {
  id: string;
  tenant_id?: string | null;
  created_at?: Date | string | null;
  booking_date?: Date | string | null;
  status?: string | null;
  purchase_occurred_at?: Date | string | null;
  payment_verified_at?: Date | string | null;
  payment_method?: string | null;
  proof_url?: string | null;
  receipt_reference?: string | null;
  receipt_amount?: number | null;
  purchase_review_status?: string | null;
  purchase_event_sent_at?: Date | string | null;
}

export interface LegacyPaymentClassificationResult {
  classification: LegacyPaymentClassification;
  recommendedAction: LegacyPaymentRecommendedAction;
  evidenceActions: string[];
  hasCashierEvidence: boolean;
  hasMismatch: boolean;
  hasProofPending: boolean;
  hasApprovePurchaseOnly: boolean;
  hasBackfillOnly: boolean;
  suggestedPaymentMethod: string | null;
  suggestedPaidAt: string | null;
  notes: string[];
}

export interface LegacyAllowlistRow {
  reservationId: string;
  decision: LegacyPaymentDecision;
  paymentMethod?: string | null;
  paidAt?: string | null;
  reason?: string | null;
}

export interface LegacyAllowlistFile {
  tenantId: string;
  rows: LegacyAllowlistRow[];
}

export interface LegacyApplyRowResult {
  reservationId: string;
  decision: LegacyPaymentDecision;
  status: 'APPLIED' | 'SKIPPED' | 'REJECTED';
  reason: string;
  previous_purchase_occurred_at: string | null;
  previous_payment_verified_at: string | null;
  next_purchase_occurred_at: string | null;
  next_payment_verified_at: string | null;
  next_payment_method: string | null;
}

const CASHIER_ACTIONS = new Set(['STAFF_RECORD_PAYMENT', 'ADMIN_VERIFY_PAYMENT']);
const AUTO_PROOF_ACTION = 'AUTO_PAYMENT_PROOF_ATTACHED';
const APPROVE_ACTION = 'APPROVE_PURCHASE_EVENT';
const BACKFILL_ACTION = 'BACKFILL_PURCHASE_OCCURRED_AT';
const MISMATCH_ACTION = 'STAFF_PAYMENT_MISMATCH';

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPositiveFiniteAmount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

export function parseAuditPayload(payload: unknown): Record<string, unknown> | null {
  if (payload === null || payload === undefined) return null;
  if (typeof payload === 'object' && !Array.isArray(payload)) return payload as Record<string, unknown>;
  if (typeof payload !== 'string') return null;
  try {
    const parsed = JSON.parse(payload);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function toIsoOrNull(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function normalizeMethod(value: unknown): string | null {
  if (!isNonEmptyString(value)) return null;
  return value.trim().toUpperCase();
}

function hasProofEvidence(row: LegacyReservationLike): boolean {
  return isNonEmptyString(row.proof_url)
    || isNonEmptyString(row.receipt_reference)
    || isPositiveFiniteAmount(row.receipt_amount);
}

export function isLegacyPaymentAuditTarget(row: LegacyReservationLike): boolean {
  if (row.payment_verified_at) return false;
  if (row.purchase_occurred_at) return true;
  return hasProofEvidence(row);
}

function extractSuggestedFromPayload(
  action: string,
  payload: Record<string, unknown> | null,
  row: LegacyReservationLike,
): { method: string | null; paidAt: string | null } {
  const method = normalizeMethod(payload?.payment_method ?? payload?.method ?? payload?.paymentMethod ?? row.payment_method);
  const paidAt = toIsoOrNull(payload?.paid_at ?? payload?.paidAt ?? payload?.purchase_occurred_at ?? row.purchase_occurred_at ?? row.created_at);
  if (action === AUTO_PROOF_ACTION || CASHIER_ACTIONS.has(action)) {
    return { method, paidAt };
  }
  return { method: normalizeMethod(row.payment_method), paidAt: toIsoOrNull(row.purchase_occurred_at ?? row.created_at) };
}

export function classifyLegacyPaymentRow(input: {
  row: LegacyReservationLike;
  auditLogs: LegacyAuditLogLike[];
}): LegacyPaymentClassificationResult {
  const { row, auditLogs } = input;
  const evidenceActions: string[] = [];
  const notes: string[] = [];
  let hasCashierEvidence = false;
  let hasMismatch = false;
  let hasProofPending = false;
  let hasApprove = false;
  let hasBackfill = false;
  let suggestedPaymentMethod: string | null = normalizeMethod(row.payment_method);
  let suggestedPaidAt: string | null = toIsoOrNull(row.purchase_occurred_at ?? row.created_at);

  for (const log of auditLogs) {
    const action = String(log.action || '').trim();
    if (!action) continue;
    evidenceActions.push(action);
    const payload = parseAuditPayload(log.payload);

    if (action === MISMATCH_ACTION) {
      hasMismatch = true;
      notes.push('Ada STAFF_PAYMENT_MISMATCH.');
      continue;
    }

    if (CASHIER_ACTIONS.has(action)) {
      hasCashierEvidence = true;
      const suggestion = extractSuggestedFromPayload(action, payload, row);
      if (suggestion.method) suggestedPaymentMethod = suggestion.method;
      if (suggestion.paidAt) suggestedPaidAt = suggestion.paidAt;
      notes.push(`Bukti kasir sah: ${action}.`);
      continue;
    }

    if (action === AUTO_PROOF_ACTION) {
      const needsVerification = payload?.needsVerification;
      const suggestion = extractSuggestedFromPayload(action, payload, row);
      if (suggestion.method) suggestedPaymentMethod = suggestion.method;
      if (suggestion.paidAt) suggestedPaidAt = suggestion.paidAt;
      if (needsVerification === false) {
        hasCashierEvidence = true;
        notes.push('AUTO_PAYMENT_PROOF_ATTACHED needsVerification=false (bukti sah).');
      } else {
        hasProofPending = true;
        notes.push('AUTO_PAYMENT_PROOF_ATTACHED needsVerification=true/unknown (wajib review).');
      }
      continue;
    }

    if (action === APPROVE_ACTION) {
      hasApprove = true;
      notes.push('APPROVE_PURCHASE_EVENT bukan bukti kasir.');
      continue;
    }

    if (action === BACKFILL_ACTION) {
      hasBackfill = true;
      notes.push('BACKFILL_PURCHASE_OCCURRED_AT bukan bukti kasir.');
      continue;
    }
  }

  const proofEvidence = hasProofEvidence(row);
  const hasApprovePurchaseOnly = hasApprove && !hasCashierEvidence && !hasProofPending && !proofEvidence;
  const hasBackfillOnly = hasBackfill && !hasApprove && !hasCashierEvidence && !hasProofPending && !proofEvidence;

  if (row.payment_verified_at) {
    return {
      classification: 'VERIFIED_EVIDENCE',
      recommendedAction: 'SKIP_ALREADY_VERIFIED',
      evidenceActions,
      hasCashierEvidence: true,
      hasMismatch,
      hasProofPending,
      hasApprovePurchaseOnly,
      hasBackfillOnly,
      suggestedPaymentMethod,
      suggestedPaidAt: toIsoOrNull(row.payment_verified_at),
      notes: ['Baris sudah memiliki payment_verified_at (bukan target).'],
    };
  }

  if (hasMismatch) {
    return {
      classification: 'CONFLICT',
      recommendedAction: 'MANUAL_REVIEW',
      evidenceActions,
      hasCashierEvidence,
      hasMismatch,
      hasProofPending,
      hasApprovePurchaseOnly,
      hasBackfillOnly,
      suggestedPaymentMethod,
      suggestedPaidAt,
      notes,
    };
  }

  if (hasCashierEvidence && hasProofPending) {
    return {
      classification: 'CONFLICT',
      recommendedAction: 'MANUAL_REVIEW',
      evidenceActions,
      hasCashierEvidence,
      hasMismatch,
      hasProofPending,
      hasApprovePurchaseOnly,
      hasBackfillOnly,
      suggestedPaymentMethod,
      suggestedPaidAt,
      notes: [...notes, 'Ada bukti kasir sah sekaligus bukti pending/review; butuh keputusan manusia.'],
    };
  }

  if (hasCashierEvidence) {
    return {
      classification: 'VERIFIED_EVIDENCE',
      recommendedAction: 'BACKFILL_VERIFIED',
      evidenceActions,
      hasCashierEvidence,
      hasMismatch,
      hasProofPending,
      hasApprovePurchaseOnly,
      hasBackfillOnly,
      suggestedPaymentMethod,
      suggestedPaidAt,
      notes,
    };
  }

  if (hasProofPending || proofEvidence) {
    return {
      classification: 'PROOF_PENDING_REVIEW',
      recommendedAction: 'MANUAL_REVIEW',
      evidenceActions,
      hasCashierEvidence,
      hasMismatch,
      hasProofPending: hasProofPending || proofEvidence,
      hasApprovePurchaseOnly,
      hasBackfillOnly,
      suggestedPaymentMethod,
      suggestedPaidAt,
      notes: proofEvidence && !hasProofPending
        ? [...notes, 'Ada proof_url/receipt_reference/receipt_amount tanpa bukti kasir sah.']
        : notes,
    };
  }

  // No cashier evidence, no proof pending, no proof evidence.
  return {
    classification: 'UNVERIFIED_LEGACY',
    recommendedAction: 'MARK_UNPAID_OR_VERIFY_MANUAL',
    evidenceActions,
    hasCashierEvidence,
    hasMismatch,
    hasProofPending,
    hasApprovePurchaseOnly,
    hasBackfillOnly,
    suggestedPaymentMethod,
    suggestedPaidAt,
    notes: notes.length > 0 ? notes : ['Tidak ada bukti kasir/proof; hanya marker non-kasir atau tanpa audit.'],
  };
}

export function validateAllowlistFile(input: unknown): { ok: true; value: LegacyAllowlistFile } | { ok: false; error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'Allowlist harus berupa object JSON.' };
  }
  const obj = input as Record<string, unknown>;
  if (!isNonEmptyString(obj.tenantId)) {
    return { ok: false, error: 'Allowlist.tenantId wajib string non-kosong.' };
  }
  if (!Array.isArray(obj.rows)) {
    return { ok: false, error: 'Allowlist.rows wajib array.' };
  }
  const rows: LegacyAllowlistRow[] = [];
  for (const [idx, raw] of obj.rows.entries()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: `Allowlist.rows[${idx}] harus object.` };
    }
    const row = raw as Record<string, unknown>;
    if (!isNonEmptyString(row.reservationId)) {
      return { ok: false, error: `Allowlist.rows[${idx}].reservationId wajib.` };
    }
    if (row.decision !== 'VERIFIED' && row.decision !== 'UNPAID') {
      return { ok: false, error: `Allowlist.rows[${idx}].decision harus VERIFIED atau UNPAID.` };
    }
    const decision = row.decision as LegacyPaymentDecision;
    const paymentMethod = row.paymentMethod == null ? null : normalizeMethod(row.paymentMethod);
    const paidAt = row.paidAt == null ? null : toIsoOrNull(row.paidAt);
    if (row.paidAt != null && !paidAt) {
      return { ok: false, error: `Allowlist.rows[${idx}].paidAt tidak valid.` };
    }
    if (decision === 'VERIFIED' && !paymentMethod) {
      return { ok: false, error: `Allowlist.rows[${idx}] VERIFIED wajib paymentMethod non-kosong.` };
    }
    rows.push({
      reservationId: row.reservationId.trim(),
      decision,
      paymentMethod,
      paidAt,
      reason: isNonEmptyString(row.reason) ? row.reason.trim() : null,
    });
  }
  return { ok: true, value: { tenantId: obj.tenantId.trim(), rows } };
}

export function evaluateLegacyApplyDecision(input: {
  row: LegacyReservationLike;
  allow: LegacyAllowlistRow;
  classification: LegacyPaymentClassificationResult;
}): LegacyApplyRowResult {
  const { row, allow, classification } = input;
  const prevOccurred = toIsoOrNull(row.purchase_occurred_at);
  const prevVerified = toIsoOrNull(row.payment_verified_at);
  const base = {
    reservationId: row.id,
    decision: allow.decision,
    previous_purchase_occurred_at: prevOccurred,
    previous_payment_verified_at: prevVerified,
  };

  if (row.payment_verified_at) {
    return {
      ...base,
      status: 'SKIPPED',
      reason: 'Sudah terverifikasi (idempoten).',
      next_purchase_occurred_at: prevOccurred,
      next_payment_verified_at: prevVerified,
      next_payment_method: normalizeMethod(row.payment_method),
    };
  }

  if (allow.decision === 'VERIFIED') {
    const method = normalizeMethod(allow.paymentMethod);
    if (!method) {
      return {
        ...base,
        status: 'REJECTED',
        reason: 'VERIFIED wajib paymentMethod non-kosong.',
        next_purchase_occurred_at: prevOccurred,
        next_payment_verified_at: prevVerified,
        next_payment_method: normalizeMethod(row.payment_method),
      };
    }
    const paidAt = toIsoOrNull(allow.paidAt) || toIsoOrNull(row.purchase_occurred_at) || toIsoOrNull(row.created_at);
    if (!paidAt) {
      return {
        ...base,
        status: 'REJECTED',
        reason: 'VERIFIED butuh paidAt atau purchase_occurred_at/created_at yang valid.',
        next_purchase_occurred_at: prevOccurred,
        next_payment_verified_at: prevVerified,
        next_payment_method: normalizeMethod(row.payment_method),
      };
    }
    return {
      ...base,
      status: 'APPLIED',
      reason: 'Layak ditandai VERIFIED oleh allowlist.',
      next_purchase_occurred_at: prevOccurred,
      next_payment_verified_at: paidAt,
      next_payment_method: method,
    };
  }

  // UNPAID
  if (isNonEmptyString(row.proof_url)) {
    return {
      ...base,
      status: 'REJECTED',
      reason: 'UNPAID ditolak: proof_url terisi.',
      next_purchase_occurred_at: prevOccurred,
      next_payment_verified_at: prevVerified,
      next_payment_method: normalizeMethod(row.payment_method),
    };
  }
  if (classification.hasCashierEvidence) {
    return {
      ...base,
      status: 'REJECTED',
      reason: 'UNPAID ditolak: ada bukti kasir sah.',
      next_purchase_occurred_at: prevOccurred,
      next_payment_verified_at: prevVerified,
      next_payment_method: normalizeMethod(row.payment_method),
    };
  }
  return {
    ...base,
    status: 'APPLIED',
    reason: allow.reason || 'Ditandai UNPAID oleh allowlist.',
    next_purchase_occurred_at: null,
    next_payment_verified_at: null,
    next_payment_method: normalizeMethod(row.payment_method),
  };
}

export function buildAllowlistRowHash(row: LegacyAllowlistRow): string {
  // Deterministic small hash input string (not crypto) for audit payload traceability.
  const normalized = JSON.stringify({
    reservationId: row.reservationId,
    decision: row.decision,
    paymentMethod: normalizeMethod(row.paymentMethod) || null,
    paidAt: toIsoOrNull(row.paidAt),
    reason: row.reason || null,
  });
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a:${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function toCsvValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function buildCsv(rows: Array<Record<string, unknown>>, columns: string[]): string {
  const header = columns.map(toCsvValue).join(',');
  const lines = rows.map((row) => columns.map((col) => toCsvValue(row[col])).join(','));
  return [header, ...lines].join('\n') + '\n';
}

