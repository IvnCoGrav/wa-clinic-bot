/**
 * scripts/audit-legacy-payment-anomalies.mjs
 * Fase 5 (2026-12-29): audit read-only + backfill terkendali anomali pembayaran lama.
 *
 * Default: DRY-RUN (read-only, tidak menulis DB).
 *
 * Contoh:
 *   node scripts/audit-legacy-payment-anomalies.mjs --tenant=default-tenant --out=docs/audit/2026-12-29
 *   node scripts/audit-legacy-payment-anomalies.mjs --tenant=default-tenant --apply --confirm=RESOLVE_LEGACY_PAYMENT_CONFIRMED --backup-ref=docs/audit/2026-12-29/backup.json --allow-file=docs/audit/2026-12-29/resolve-allowlist.json
 *   node scripts/audit-legacy-payment-anomalies.mjs --rollback-from=docs/audit/2026-12-29/backup.json --confirm=RESOLVE_LEGACY_PAYMENT_CONFIRMED
 */

import { PrismaClient } from '@prisma/client';
import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';

export const APPLY_CONFIRM_TOKEN = 'RESOLVE_LEGACY_PAYMENT_CONFIRMED';
export const AUDIT_ACTION = 'LEGACY_PAYMENT_RESOLVED';

const PAYMENT_AUDIT_ACTIONS = [
  'STAFF_RECORD_PAYMENT',
  'ADMIN_VERIFY_PAYMENT',
  'AUTO_PAYMENT_PROOF_ATTACHED',
  'STAFF_PAYMENT_MISMATCH',
  'APPROVE_PURCHASE_EVENT',
  'BACKFILL_PURCHASE_OCCURRED_AT',
];

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function toIsoOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function normalizeMethod(value) {
  if (!isNonEmptyString(value)) return null;
  return value.trim().toUpperCase();
}

function parsePayload(payload) {
  if (payload === null || payload === undefined) return null;
  if (typeof payload === 'object' && !Array.isArray(payload)) return payload;
  if (typeof payload !== 'string') return null;
  try {
    const parsed = JSON.parse(payload);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function hasProofEvidence(row) {
  return isNonEmptyString(row.proof_url)
    || isNonEmptyString(row.receipt_reference)
    || (typeof row.receipt_amount === 'number' && Number.isFinite(row.receipt_amount) && row.receipt_amount > 0);
}

export function isTargetRow(row) {
  if (row.payment_verified_at) return false;
  if (row.purchase_occurred_at) return true;
  return hasProofEvidence(row);
}

export function classifyRow(row, auditLogs) {
  const evidenceActions = [];
  const notes = [];
  let hasCashierEvidence = false;
  let hasMismatch = false;
  let hasProofPending = false;
  let hasApprove = false;
  let hasBackfill = false;
  let suggestedPaymentMethod = normalizeMethod(row.payment_method);
  let suggestedPaidAt = toIsoOrNull(row.purchase_occurred_at ?? row.created_at);

  for (const log of auditLogs) {
    const action = String(log.action || '').trim();
    if (!action) continue;
    evidenceActions.push(action);
    const payload = parsePayload(log.payload);

    if (action === 'STAFF_PAYMENT_MISMATCH') {
      hasMismatch = true;
      notes.push('Ada STAFF_PAYMENT_MISMATCH.');
      continue;
    }
    if (action === 'STAFF_RECORD_PAYMENT' || action === 'ADMIN_VERIFY_PAYMENT') {
      hasCashierEvidence = true;
      const method = normalizeMethod(payload?.payment_method ?? payload?.method ?? payload?.paymentMethod ?? row.payment_method);
      const paidAt = toIsoOrNull(payload?.paid_at ?? payload?.paidAt ?? payload?.purchase_occurred_at ?? row.purchase_occurred_at ?? row.created_at);
      if (method) suggestedPaymentMethod = method;
      if (paidAt) suggestedPaidAt = paidAt;
      notes.push(`Bukti kasir sah: ${action}.`);
      continue;
    }
    if (action === 'AUTO_PAYMENT_PROOF_ATTACHED') {
      const method = normalizeMethod(payload?.payment_method ?? payload?.method ?? payload?.paymentMethod ?? row.payment_method);
      const paidAt = toIsoOrNull(payload?.paid_at ?? payload?.paidAt ?? payload?.purchase_occurred_at ?? row.purchase_occurred_at ?? row.created_at);
      if (method) suggestedPaymentMethod = method;
      if (paidAt) suggestedPaidAt = paidAt;
      if (payload?.needsVerification === false) {
        hasCashierEvidence = true;
        notes.push('AUTO_PAYMENT_PROOF_ATTACHED needsVerification=false (bukti sah).');
      } else {
        hasProofPending = true;
        notes.push('AUTO_PAYMENT_PROOF_ATTACHED needsVerification=true/unknown (wajib review).');
      }
      continue;
    }
    if (action === 'APPROVE_PURCHASE_EVENT') {
      hasApprove = true;
      notes.push('APPROVE_PURCHASE_EVENT bukan bukti kasir.');
      continue;
    }
    if (action === 'BACKFILL_PURCHASE_OCCURRED_AT') {
      hasBackfill = true;
      notes.push('BACKFILL_PURCHASE_OCCURRED_AT bukan bukti kasir.');
      continue;
    }
  }

  const proofEvidence = hasProofEvidence(row);
  const hasApprovePurchaseOnly = hasApprove && !hasCashierEvidence && !hasProofPending && !proofEvidence;
  const hasBackfillOnly = hasBackfill && !hasApprove && !hasCashierEvidence && !hasProofPending && !proofEvidence;

  if (row.payment_verified_at) {
    return { classification: 'VERIFIED_EVIDENCE', recommendedAction: 'SKIP_ALREADY_VERIFIED', evidenceActions, hasCashierEvidence: true, hasMismatch, hasProofPending, hasApprovePurchaseOnly, hasBackfillOnly, suggestedPaymentMethod, suggestedPaidAt: toIsoOrNull(row.payment_verified_at), notes: ['Baris sudah memiliki payment_verified_at (bukan target).'] };
  }
  if (hasMismatch) {
    return { classification: 'CONFLICT', recommendedAction: 'MANUAL_REVIEW', evidenceActions, hasCashierEvidence, hasMismatch, hasProofPending, hasApprovePurchaseOnly, hasBackfillOnly, suggestedPaymentMethod, suggestedPaidAt, notes };
  }
  if (hasCashierEvidence && hasProofPending) {
    return { classification: 'CONFLICT', recommendedAction: 'MANUAL_REVIEW', evidenceActions, hasCashierEvidence, hasMismatch, hasProofPending, hasApprovePurchaseOnly, hasBackfillOnly, suggestedPaymentMethod, suggestedPaidAt, notes: [...notes, 'Ada bukti kasir sah sekaligus bukti pending/review; butuh keputusan manusia.'] };
  }
  if (hasCashierEvidence) {
    return { classification: 'VERIFIED_EVIDENCE', recommendedAction: 'BACKFILL_VERIFIED', evidenceActions, hasCashierEvidence, hasMismatch, hasProofPending, hasApprovePurchaseOnly, hasBackfillOnly, suggestedPaymentMethod, suggestedPaidAt, notes };
  }
  if (hasProofPending || proofEvidence) {
    return { classification: 'PROOF_PENDING_REVIEW', recommendedAction: 'MANUAL_REVIEW', evidenceActions, hasCashierEvidence, hasMismatch, hasProofPending: hasProofPending || proofEvidence, hasApprovePurchaseOnly, hasBackfillOnly, suggestedPaymentMethod, suggestedPaidAt, notes: proofEvidence && !hasProofPending ? [...notes, 'Ada proof_url/receipt_reference/receipt_amount tanpa bukti kasir sah.'] : notes };
  }
  return { classification: 'UNVERIFIED_LEGACY', recommendedAction: 'MARK_UNPAID_OR_VERIFY_MANUAL', evidenceActions, hasCashierEvidence, hasMismatch, hasProofPending, hasApprovePurchaseOnly, hasBackfillOnly, suggestedPaymentMethod, suggestedPaidAt, notes: notes.length > 0 ? notes : ['Tidak ada bukti kasir/proof; hanya marker non-kasir atau tanpa audit.'] };
}

function toCsvValue(value) {
  if (value === null || value === undefined) return '';
  const text = String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function buildCsv(rows, columns) {
  const header = columns.map(toCsvValue).join(',');
  const lines = rows.map((row) => columns.map((col) => toCsvValue(row[col])).join(','));
  return [header, ...lines].join('\n') + '\n';
}

export function parseArgs(argv) {
  const out = { tenant: 'default-tenant', out: null, apply: false, confirm: null, backupRef: null, allowFile: null, rollbackFrom: null, limit: null };
  for (const arg of argv) {
    if (arg === '--apply') out.apply = true;
    else if (arg.startsWith('--tenant=')) out.tenant = arg.slice('--tenant='.length).trim() || out.tenant;
    else if (arg.startsWith('--out=')) out.out = arg.slice('--out='.length).trim();
    else if (arg.startsWith('--confirm=')) out.confirm = arg.slice('--confirm='.length).trim();
    else if (arg.startsWith('--backup-ref=')) out.backupRef = arg.slice('--backup-ref='.length).trim();
    else if (arg.startsWith('--allow-file=')) out.allowFile = arg.slice('--allow-file='.length).trim();
    else if (arg.startsWith('--rollback-from=')) out.rollbackFrom = arg.slice('--rollback-from='.length).trim();
    else if (arg.startsWith('--limit=')) out.limit = Number(arg.slice('--limit='.length));
  }
  return out;
}

async function fileExists(filePath) {
  try {
    await access(filePath, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

export async function loadAllowlist(allowFile) {
  const raw = JSON.parse(await readFile(allowFile, 'utf8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Allowlist harus object JSON.');
  if (!isNonEmptyString(raw.tenantId)) throw new Error('Allowlist.tenantId wajib.');
  if (!Array.isArray(raw.rows)) throw new Error('Allowlist.rows wajib array.');
  const rows = raw.rows.map((r, idx) => {
    if (!r || typeof r !== 'object') throw new Error(`Allowlist.rows[${idx}] harus object.`);
    if (!isNonEmptyString(r.reservationId)) throw new Error(`Allowlist.rows[${idx}].reservationId wajib.`);
    if (r.decision !== 'VERIFIED' && r.decision !== 'UNPAID') throw new Error(`Allowlist.rows[${idx}].decision harus VERIFIED/UNPAID.`);
    const paymentMethod = r.paymentMethod == null ? null : normalizeMethod(r.paymentMethod);
    const paidAt = r.paidAt == null ? null : toIsoOrNull(r.paidAt);
    if (r.paidAt != null && !paidAt) throw new Error(`Allowlist.rows[${idx}].paidAt tidak valid.`);
    if (r.decision === 'VERIFIED' && !paymentMethod) throw new Error(`Allowlist.rows[${idx}] VERIFIED wajib paymentMethod.`);
    return {
      reservationId: String(r.reservationId).trim(),
      decision: r.decision,
      paymentMethod,
      paidAt,
      reason: isNonEmptyString(r.reason) ? r.reason.trim() : null,
    };
  });
  return { tenantId: String(raw.tenantId).trim(), rows };
}

export function buildAllowlistRowHash(row) {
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

async function fetchTargetRows(prisma, tenantId, limit) {
  const rows = await prisma.reservation.findMany({
    where: {
      tenant_id: tenantId,
      payment_verified_at: null,
      OR: [
        { purchase_occurred_at: { not: null } },
        { proof_url: { not: null } },
        { receipt_reference: { not: null } },
        { receipt_amount: { gt: 0 } },
      ],
    },
    select: {
      id: true,
      tenant_id: true,
      created_at: true,
      booking_date: true,
      status: true,
      purchase_occurred_at: true,
      payment_verified_at: true,
      payment_method: true,
      proof_url: true,
      receipt_reference: true,
      receipt_amount: true,
      purchase_review_status: true,
      purchase_event_sent_at: true,
    },
    orderBy: [{ created_at: 'asc' }],
    ...(limit ? { take: limit } : {}),
  });
  return rows;
}

async function fetchAuditLogsForReservations(prisma, tenantId, reservationIds) {
  if (reservationIds.length === 0) return new Map();
  const logs = await prisma.auditLog.findMany({
    where: {
      tenant_id: tenantId,
      target_id: { in: reservationIds },
      action: { in: PAYMENT_AUDIT_ACTIONS },
    },
    select: { target_id: true, action: true, payload: true, created_at: true },
    orderBy: [{ created_at: 'asc' }],
  });
  const map = new Map();
  for (const log of logs) {
    const key = String(log.target_id || '');
    if (!key) continue;
    const arr = map.get(key) || [];
    arr.push(log);
    map.set(key, arr);
  }
  return map;
}

function summarize(rows) {
  const summary = {
    total: rows.length,
    byClassification: {},
    byRecommendedAction: {},
  };
  for (const row of rows) {
    summary.byClassification[row.classification] = (summary.byClassification[row.classification] || 0) + 1;
    summary.byRecommendedAction[row.recommended_action] = (summary.byRecommendedAction[row.recommended_action] || 0) + 1;
  }
  return summary;
}

function toReportRow(row, classification) {
  return {
    reservation_id: row.id,
    tenant_id: row.tenant_id,
    created_at: toIsoOrNull(row.created_at),
    booking_date: toIsoOrNull(row.booking_date),
    status: row.status ?? '',
    purchase_occurred_at: toIsoOrNull(row.purchase_occurred_at),
    payment_verified_at: toIsoOrNull(row.payment_verified_at),
    payment_method: row.payment_method ?? '',
    proof_url: row.proof_url ?? '',
    receipt_amount: row.receipt_amount ?? '',
    purchase_review_status: row.purchase_review_status ?? '',
    purchase_event_sent_at: toIsoOrNull(row.purchase_event_sent_at),
    classification: classification.classification,
    evidence_actions: classification.evidenceActions.join('|'),
    recommended_action: classification.recommendedAction,
    suggested_payment_method: classification.suggestedPaymentMethod ?? '',
    suggested_paid_at: classification.suggestedPaidAt ?? '',
    notes: classification.notes.join(' '),
  };
}

const CSV_COLUMNS = [
  'reservation_id',
  'tenant_id',
  'created_at',
  'booking_date',
  'status',
  'purchase_occurred_at',
  'payment_verified_at',
  'payment_method',
  'proof_url',
  'receipt_amount',
  'purchase_review_status',
  'purchase_event_sent_at',
  'classification',
  'evidence_actions',
  'recommended_action',
];

async function writeDryRunOutput(outDir, payload, csvRows) {
  await mkdir(outDir, { recursive: true });
  const jsonPath = path.join(outDir, 'legacy-payment-dry-run.json');
  const csvPath = path.join(outDir, 'legacy-payment-dry-run.csv');
  await writeFile(jsonPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  await writeFile(csvPath, buildCsv(csvRows, CSV_COLUMNS), 'utf8');
  return { jsonPath, csvPath };
}

async function runDryRun({ prisma, tenant, outDir, limit, logger }) {
  const targetRows = await fetchTargetRows(prisma, tenant, limit);
  const auditMap = await fetchAuditLogsForReservations(prisma, tenant, targetRows.map((r) => r.id));
  const reportRows = targetRows.map((row) => toReportRow(row, classifyRow(row, auditMap.get(row.id) || [])));
  const payload = {
    mode: 'dry-run',
    generatedAt: new Date().toISOString(),
    tenantId: tenant,
    dbAvailable: true,
    summary: summarize(reportRows),
    rows: reportRows,
  };
  let outputs = null;
  if (outDir) {
    outputs = await writeDryRunOutput(outDir, payload, reportRows);
  }
  logger.log(JSON.stringify({ ...payload, rows: undefined, rowCount: reportRows.length, outputs }, null, 2));
  return { payload, reportRows, outputs };
}

export function assertApplyArgs({ confirm, backupRef, allowFile }) {
  if (confirm !== APPLY_CONFIRM_TOKEN) {
    throw new Error(`REFUSED: --confirm wajib bernilai ${APPLY_CONFIRM_TOKEN}`);
  }
  if (!isNonEmptyString(backupRef)) {
    throw new Error('REFUSED: --apply wajib menyertakan --backup-ref=<path>');
  }
  if (!isNonEmptyString(allowFile)) {
    throw new Error('REFUSED: --apply wajib menyertakan --allow-file=<path>');
  }
}

async function runApply({ prisma, tenant, confirm, backupRef, allowFile, outDir, limit, logger }) {
  assertApplyArgs({ confirm, backupRef, allowFile });
  const allowlist = await loadAllowlist(allowFile);
  if (allowlist.tenantId !== tenant) {
    throw new Error(`REFUSED: tenant allowlist (${allowlist.tenantId}) != --tenant (${tenant})`);
  }

  const targetRows = await fetchTargetRows(prisma, tenant, limit);
  const auditMap = await fetchAuditLogsForReservations(prisma, tenant, targetRows.map((r) => r.id));
  const classified = targetRows.map((row) => ({ row, classification: classifyRow(row, auditMap.get(row.id) || []) }));
  const byId = new Map(classified.map((item) => [item.row.id, item]));

  // Tulis backup JSON semua baris target SEBELUM apply.
  await mkdir(path.dirname(path.resolve(backupRef)), { recursive: true });
  const backupPayload = {
    kind: 'legacy-payment-audit-backup',
    generatedAt: new Date().toISOString(),
    tenantId: tenant,
    backupRef,
    allowFile,
    rowCount: targetRows.length,
    rows: targetRows.map((r) => ({
      id: r.id,
      tenant_id: r.tenant_id,
      purchase_occurred_at: toIsoOrNull(r.purchase_occurred_at),
      payment_verified_at: toIsoOrNull(r.payment_verified_at),
      payment_method: r.payment_method ?? null,
      proof_url: r.proof_url ?? null,
      receipt_reference: r.receipt_reference ?? null,
      receipt_amount: r.receipt_amount ?? null,
      purchase_review_status: r.purchase_review_status ?? null,
      purchase_event_sent_at: toIsoOrNull(r.purchase_event_sent_at),
    })),
  };
  await writeFile(backupRef, JSON.stringify(backupPayload, null, 2) + '\n', 'utf8');
  if (!(await fileExists(backupRef))) {
    throw new Error(`REFUSED: backup-ref tidak ditemukan setelah ditulis: ${backupRef}`);
  }

  const results = [];
  for (const allow of allowlist.rows) {
    const item = byId.get(allow.reservationId);
    if (!item) {
      results.push({ reservationId: allow.reservationId, decision: allow.decision, status: 'REJECTED', reason: 'reservationId tidak ditemukan pada target tenant/target set (atau sudah verified).', previous_purchase_occurred_at: null, previous_payment_verified_at: null, next_purchase_occurred_at: null, next_payment_verified_at: null, next_payment_method: null });
      continue;
    }
    const { row, classification } = item;
    const prevOccurred = toIsoOrNull(row.purchase_occurred_at);
    const prevVerified = toIsoOrNull(row.payment_verified_at);
    const prevMethod = normalizeMethod(row.payment_method);

    if (row.payment_verified_at) {
      results.push({ reservationId: row.id, decision: allow.decision, status: 'SKIPPED', reason: 'Sudah terverifikasi (idempoten).', previous_purchase_occurred_at: prevOccurred, previous_payment_verified_at: prevVerified, next_purchase_occurred_at: prevOccurred, next_payment_verified_at: prevVerified, next_payment_method: prevMethod });
      continue;
    }

    if (allow.decision === 'VERIFIED') {
      const method = normalizeMethod(allow.paymentMethod);
      const paidAt = toIsoOrNull(allow.paidAt) || toIsoOrNull(row.purchase_occurred_at) || toIsoOrNull(row.created_at);
      if (!method) {
        results.push({ reservationId: row.id, decision: allow.decision, status: 'REJECTED', reason: 'VERIFIED wajib paymentMethod non-kosong.', previous_purchase_occurred_at: prevOccurred, previous_payment_verified_at: prevVerified, next_purchase_occurred_at: prevOccurred, next_payment_verified_at: prevVerified, next_payment_method: prevMethod });
        continue;
      }
      if (!paidAt) {
        results.push({ reservationId: row.id, decision: allow.decision, status: 'REJECTED', reason: 'VERIFIED butuh paidAt/purchase_occurred_at/created_at valid.', previous_purchase_occurred_at: prevOccurred, previous_payment_verified_at: prevVerified, next_purchase_occurred_at: prevOccurred, next_payment_verified_at: prevVerified, next_payment_method: prevMethod });
        continue;
      }
      const applied = await prisma.$transaction(async (tx) => {
        const updated = await tx.reservation.updateMany({
          where: { id: row.id, tenant_id: tenant, payment_verified_at: null },
          data: {
            payment_verified_at: new Date(paidAt),
            payment_method: method,
            // purchase_occurred_at dipertahankan; jangan ubah field CAPI/review status
          },
        });
        if (updated.count === 0) return { count: 0 };
        await tx.auditLog.create({
          data: {
            tenant_id: tenant,
            admin_key: 'SYSTEM_LEGACY_PAYMENT_AUDIT',
            admin_identity: 'system:legacy-payment-audit',
            action: AUDIT_ACTION,
            target_id: row.id,
            payload: JSON.stringify({
              decision: 'VERIFIED',
              previous_purchase_occurred_at: prevOccurred,
              previous_payment_verified_at: prevVerified,
              source: 'allowlist',
              allowlistRowHash: buildAllowlistRowHash(allow),
            }),
          },
        });
        return { count: updated.count };
      });
      if (applied.count === 0) {
        results.push({ reservationId: row.id, decision: allow.decision, status: 'SKIPPED', reason: 'Tidak diubah (sudah verified oleh proses lain / idempoten).', previous_purchase_occurred_at: prevOccurred, previous_payment_verified_at: prevVerified, next_purchase_occurred_at: prevOccurred, next_payment_verified_at: prevVerified, next_payment_method: prevMethod });
      } else {
        results.push({ reservationId: row.id, decision: allow.decision, status: 'APPLIED', reason: 'Ditandai VERIFIED oleh allowlist.', previous_purchase_occurred_at: prevOccurred, previous_payment_verified_at: prevVerified, next_purchase_occurred_at: prevOccurred, next_payment_verified_at: paidAt, next_payment_method: method });
      }
      continue;
    }

    // UNPAID
    if (hasProofEvidence(row)) {
      results.push({ reservationId: row.id, decision: allow.decision, status: 'REJECTED', reason: 'UNPAID ditolak: ada bukti pembayaran (proof_url/receipt_reference/receipt_amount).', previous_purchase_occurred_at: prevOccurred, previous_payment_verified_at: prevVerified, next_purchase_occurred_at: prevOccurred, next_payment_verified_at: prevVerified, next_payment_method: prevMethod });
      continue;
    }
    if (classification.hasCashierEvidence) {
      results.push({ reservationId: row.id, decision: allow.decision, status: 'REJECTED', reason: 'UNPAID ditolak: ada bukti kasir sah.', previous_purchase_occurred_at: prevOccurred, previous_payment_verified_at: prevVerified, next_purchase_occurred_at: prevOccurred, next_payment_verified_at: prevVerified, next_payment_method: prevMethod });
      continue;
    }
    const applied = await prisma.$transaction(async (tx) => {
      const updated = await tx.reservation.updateMany({
        where: { id: row.id, tenant_id: tenant, payment_verified_at: null },
        data: {
          purchase_occurred_at: null,
          // jangan ubah CAPI fields / purchase_review_status / purchase_event_*
        },
      });
      if (updated.count === 0) return { count: 0 };
      await tx.auditLog.create({
        data: {
          tenant_id: tenant,
          admin_key: 'SYSTEM_LEGACY_PAYMENT_AUDIT',
          admin_identity: 'system:legacy-payment-audit',
          action: AUDIT_ACTION,
          target_id: row.id,
          payload: JSON.stringify({
            decision: 'UNPAID',
            previous_purchase_occurred_at: prevOccurred,
            previous_payment_verified_at: prevVerified,
            source: 'allowlist',
            allowlistRowHash: buildAllowlistRowHash(allow),
          }),
        },
      });
      return { count: updated.count };
    });
    if (applied.count === 0) {
      results.push({ reservationId: row.id, decision: allow.decision, status: 'SKIPPED', reason: 'Tidak diubah (sudah verified oleh proses lain / idempoten).', previous_purchase_occurred_at: prevOccurred, previous_payment_verified_at: prevVerified, next_purchase_occurred_at: prevOccurred, next_payment_verified_at: prevVerified, next_payment_method: prevMethod });
    } else {
      results.push({ reservationId: row.id, decision: allow.decision, status: 'APPLIED', reason: allow.reason || 'Ditandai UNPAID oleh allowlist.', previous_purchase_occurred_at: prevOccurred, previous_payment_verified_at: prevVerified, next_purchase_occurred_at: null, next_payment_verified_at: null, next_payment_method: prevMethod });
    }
  }

  const summary = {
    totalAllowlistRows: allowlist.rows.length,
    applied: results.filter((r) => r.status === 'APPLIED').length,
    skipped: results.filter((r) => r.status === 'SKIPPED').length,
    rejected: results.filter((r) => r.status === 'REJECTED').length,
  };
  const payload = { mode: 'apply', generatedAt: new Date().toISOString(), tenantId: tenant, backupRef, allowFile, summary, results };
  if (outDir) {
    await mkdir(outDir, { recursive: true });
    await writeFile(path.join(outDir, 'legacy-payment-apply-result.json'), JSON.stringify(payload, null, 2) + '\n', 'utf8');
  }
  logger.log(JSON.stringify(payload, null, 2));
  return payload;
}

async function runRollback({ prisma, rollbackFrom, confirm, logger }) {
  if (confirm !== APPLY_CONFIRM_TOKEN) {
    throw new Error(`REFUSED: --rollback-from wajib disertai --confirm=${APPLY_CONFIRM_TOKEN}`);
  }
  if (!isNonEmptyString(rollbackFrom)) {
    throw new Error('REFUSED: --rollback-from=<backup-json> wajib.');
  }
  const backup = JSON.parse(await readFile(rollbackFrom, 'utf8'));
  if (!backup || backup.kind !== 'legacy-payment-audit-backup' || !Array.isArray(backup.rows)) {
    throw new Error('REFUSED: format backup tidak valid.');
  }
  const tenantId = String(backup.tenantId || '').trim();
  if (!tenantId) throw new Error('REFUSED: backup.tenantId kosong.');

  const results = [];
  for (const row of backup.rows) {
    const reservationId = String(row.id || '').trim();
    if (!reservationId) {
      results.push({ reservationId: null, status: 'REJECTED', reason: 'id kosong.' });
      continue;
    }
    const purchaseOccurredAt = row.purchase_occurred_at ? new Date(row.purchase_occurred_at) : null;
    const paymentVerifiedAt = row.payment_verified_at ? new Date(row.payment_verified_at) : null;
    const paymentMethod = row.payment_method ?? null;
    const updated = await prisma.$transaction(async (tx) => {
      const res = await tx.reservation.updateMany({
        where: { id: reservationId, tenant_id: tenantId },
        data: {
          purchase_occurred_at: purchaseOccurredAt,
          payment_verified_at: paymentVerifiedAt,
          payment_method: paymentMethod,
        },
      });
      if (res.count > 0) {
        await tx.auditLog.create({
          data: {
            tenant_id: tenantId,
            admin_key: 'SYSTEM_LEGACY_PAYMENT_AUDIT',
            admin_identity: 'system:legacy-payment-audit',
            action: 'LEGACY_PAYMENT_ROLLBACK',
            target_id: reservationId,
            payload: JSON.stringify({
              source: 'rollback-from-backup',
              backupRef: rollbackFrom,
              restored_purchase_occurred_at: toIsoOrNull(purchaseOccurredAt),
              restored_payment_verified_at: toIsoOrNull(paymentVerifiedAt),
              restored_payment_method: paymentMethod,
            }),
          },
        });
      }
      return res.count;
    });
    results.push({ reservationId, status: updated > 0 ? 'APPLIED' : 'SKIPPED', reason: updated > 0 ? 'Dipulihkan dari backup.' : 'Baris tidak ditemukan / tenant mismatch.' });
  }

  const payload = {
    mode: 'rollback',
    generatedAt: new Date().toISOString(),
    tenantId,
    rollbackFrom,
    summary: {
      total: results.length,
      applied: results.filter((r) => r.status === 'APPLIED').length,
      skipped: results.filter((r) => r.status === 'SKIPPED').length,
      rejected: results.filter((r) => r.status === 'REJECTED').length,
    },
    results,
  };
  logger.log(JSON.stringify(payload, null, 2));
  return payload;
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const args = parseArgs(argv);
  const logger = deps.logger || console;
  const prisma = deps.prisma || new PrismaClient();

  try {
    if (args.rollbackFrom) {
      const result = await runRollback({ prisma, rollbackFrom: args.rollbackFrom, confirm: args.confirm, logger });
      return result;
    }

    if (args.apply) {
      const result = await runApply({
        prisma,
        tenant: args.tenant,
        confirm: args.confirm,
        backupRef: args.backupRef,
        allowFile: args.allowFile,
        outDir: args.out,
        limit: args.limit,
        logger,
      });
      return result;
    }

    const result = await runDryRun({
      prisma,
      tenant: args.tenant,
      outDir: args.out,
      limit: args.limit,
      logger,
    });
    return result;
  } finally {
    if (!deps.prisma) {
      await prisma.$disconnect().catch(() => {});
    }
  }
}

const invokedDirectly =
  process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  main().catch((err) => {
    console.error(JSON.stringify({ error: err.message, stack: err.stack }));
    process.exit(1);
  });
}
