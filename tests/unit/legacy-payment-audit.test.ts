import { describe, expect, it } from 'vitest';
import {
  buildAllowlistRowHash,
  buildCsv,
  classifyLegacyPaymentRow,
  evaluateLegacyApplyDecision,
  isLegacyPaymentAuditTarget,
  parseAuditPayload,
  validateAllowlistFile,
} from '../../src/domain/legacy-payment-audit';

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'res-1',
    tenant_id: 'default-tenant',
    created_at: '2026-12-27T12:45:06.199Z',
    booking_date: '2026-12-29T02:30:00.000Z',
    status: 'confirmed',
    purchase_occurred_at: '2026-12-27T12:45:06.199Z',
    payment_verified_at: null,
    payment_method: null,
    proof_url: null,
    receipt_reference: null,
    receipt_amount: null,
    purchase_review_status: 'approved',
    purchase_event_sent_at: '2026-12-28T00:00:47.109Z',
    ...overrides,
  };
}

function log(action: string, payload?: unknown) {
  return { action, payload, created_at: '2026-12-28T00:00:00.000Z' };
}

describe('legacy-payment-audit (Fase 5)', () => {
  it('hanya APPROVE_PURCHASE_EVENT => UNVERIFIED_LEGACY', () => {
    const result = classifyLegacyPaymentRow({
      row: row(),
      auditLogs: [log('APPROVE_PURCHASE_EVENT', { purchase_occurred_at: '2026-12-27T12:45:06.199Z' })],
    });
    expect(result.classification).toBe('UNVERIFIED_LEGACY');
    expect(result.recommendedAction).toBe('MARK_UNPAID_OR_VERIFY_MANUAL');
    expect(result.hasApprovePurchaseOnly).toBe(true);
  });

  it('BACKFILL_PURCHASE_OCCURRED_AT => UNVERIFIED_LEGACY', () => {
    const result = classifyLegacyPaymentRow({
      row: row(),
      auditLogs: [log('BACKFILL_PURCHASE_OCCURRED_AT', { source: 'reservation.booking_date' })],
    });
    expect(result.classification).toBe('UNVERIFIED_LEGACY');
    expect(result.hasBackfillOnly).toBe(true);
  });

  it('APPROVE + BACKFILL saja => UNVERIFIED_LEGACY (bukan bukti kasir)', () => {
    const result = classifyLegacyPaymentRow({
      row: row(),
      auditLogs: [
        log('APPROVE_PURCHASE_EVENT', { source: 'created_at' }),
        log('BACKFILL_PURCHASE_OCCURRED_AT', { source: 'reservation.booking_date' }),
      ],
    });
    expect(result.classification).toBe('UNVERIFIED_LEGACY');
  });

  it('STAFF_RECORD_PAYMENT => VERIFIED_EVIDENCE', () => {
    const result = classifyLegacyPaymentRow({
      row: row({ payment_method: null }),
      auditLogs: [log('STAFF_RECORD_PAYMENT', { payment_method: 'CASH', paid_at: '2026-12-29T03:00:00.000Z' })],
    });
    expect(result.classification).toBe('VERIFIED_EVIDENCE');
    expect(result.recommendedAction).toBe('BACKFILL_VERIFIED');
    expect(result.suggestedPaymentMethod).toBe('CASH');
    expect(result.suggestedPaidAt).toBe('2026-12-29T03:00:00.000Z');
  });

  it('ADMIN_VERIFY_PAYMENT => VERIFIED_EVIDENCE', () => {
    const result = classifyLegacyPaymentRow({
      row: row(),
      auditLogs: [log('ADMIN_VERIFY_PAYMENT', { method: 'TRANSFER', paidAt: '2026-12-29T04:00:00.000Z' })],
    });
    expect(result.classification).toBe('VERIFIED_EVIDENCE');
    expect(result.suggestedPaymentMethod).toBe('TRANSFER');
  });

  it('AUTO_PAYMENT_PROOF_ATTACHED needsVerification=false => VERIFIED_EVIDENCE', () => {
    const result = classifyLegacyPaymentRow({
      row: row({ proof_url: 'https://example.com/bukti.jpg', payment_method: 'TRANSFER' }),
      auditLogs: [log('AUTO_PAYMENT_PROOF_ATTACHED', { needsVerification: false, payment_method: 'TRANSFER' })],
    });
    expect(result.classification).toBe('VERIFIED_EVIDENCE');
    expect(result.hasCashierEvidence).toBe(true);
  });

  it('AUTO_PAYMENT_PROOF_ATTACHED needsVerification=true => PROOF_PENDING_REVIEW', () => {
    const result = classifyLegacyPaymentRow({
      row: row({ proof_url: 'https://example.com/bukti.jpg', payment_method: 'TRANSFER' }),
      auditLogs: [log('AUTO_PAYMENT_PROOF_ATTACHED', { needsVerification: true })],
    });
    expect(result.classification).toBe('PROOF_PENDING_REVIEW');
    expect(result.recommendedAction).toBe('MANUAL_REVIEW');
  });

  it('AUTO_PAYMENT_PROOF_ATTACHED needsVerification unknown/missing => PROOF_PENDING_REVIEW (aman)', () => {
    const result = classifyLegacyPaymentRow({
      row: row({ proof_url: 'https://example.com/bukti.jpg' }),
      auditLogs: [log('AUTO_PAYMENT_PROOF_ATTACHED', { foo: 'bar' })],
    });
    expect(result.classification).toBe('PROOF_PENDING_REVIEW');
  });

  it('STAFF_PAYMENT_MISMATCH => CONFLICT', () => {
    const result = classifyLegacyPaymentRow({
      row: row({ proof_url: 'https://example.com/bukti.jpg' }),
      auditLogs: [log('STAFF_PAYMENT_MISMATCH', { expected: 100000, actual: 50000 })],
    });
    expect(result.classification).toBe('CONFLICT');
    expect(result.recommendedAction).toBe('MANUAL_REVIEW');
  });

  it('proof_url ada tanpa audit => PROOF_PENDING_REVIEW', () => {
    const result = classifyLegacyPaymentRow({
      row: row({ proof_url: 'https://example.com/bukti.jpg', purchase_occurred_at: null }),
      auditLogs: [],
    });
    expect(result.classification).toBe('PROOF_PENDING_REVIEW');
  });

  it('receipt_amount > 0 tanpa audit => PROOF_PENDING_REVIEW', () => {
    const result = classifyLegacyPaymentRow({
      row: row({ receipt_amount: 55000, purchase_occurred_at: null }),
      auditLogs: [],
    });
    expect(result.classification).toBe('PROOF_PENDING_REVIEW');
  });

  it('idempoten: baris sudah verified bukan target', () => {
    const verified = row({ payment_verified_at: '2026-12-29T01:00:00.000Z' });
    expect(isLegacyPaymentAuditTarget(verified)).toBe(false);
    const result = classifyLegacyPaymentRow({ row: verified, auditLogs: [] });
    expect(result.recommendedAction).toBe('SKIP_ALREADY_VERIFIED');
  });

  it('apply UNPAID dengan proof ditolak', () => {
    const r = row({ proof_url: 'https://example.com/bukti.jpg' });
    const classification = classifyLegacyPaymentRow({ row: r, auditLogs: [] });
    const decision = evaluateLegacyApplyDecision({
      row: r,
      allow: { reservationId: r.id, decision: 'UNPAID', reason: 'test' },
      classification,
    });
    expect(decision.status).toBe('REJECTED');
    expect(decision.reason).toMatch(/proof_url/);
  });

  it('apply VERIFIED tanpa paymentMethod ditolak', () => {
    const r = row();
    const classification = classifyLegacyPaymentRow({ row: r, auditLogs: [log('STAFF_RECORD_PAYMENT', { paid_at: '2026-12-29T03:00:00.000Z' })] });
    const decision = evaluateLegacyApplyDecision({
      row: r,
      allow: { reservationId: r.id, decision: 'VERIFIED', paymentMethod: '' },
      classification,
    });
    expect(decision.status).toBe('REJECTED');
    expect(decision.reason).toMatch(/paymentMethod/);
  });

  it('apply VERIFIED valid menghasilkan next state terverifikasi', () => {
    const r = row();
    const classification = classifyLegacyPaymentRow({ row: r, auditLogs: [log('STAFF_RECORD_PAYMENT', { payment_method: 'CASH' })] });
    const decision = evaluateLegacyApplyDecision({
      row: r,
      allow: { reservationId: r.id, decision: 'VERIFIED', paymentMethod: 'CASH', paidAt: '2026-12-29T05:00:00.000Z' },
      classification,
    });
    expect(decision.status).toBe('APPLIED');
    expect(decision.next_payment_verified_at).toBe('2026-12-29T05:00:00.000Z');
    expect(decision.next_payment_method).toBe('CASH');
    expect(decision.next_purchase_occurred_at).toBe(r.purchase_occurred_at);
  });

  it('apply UNPAID tanpa proof dan tanpa bukti kasir => APPLIED (mengosongkan purchase_occurred_at)', () => {
    const r = row();
    const classification = classifyLegacyPaymentRow({ row: r, auditLogs: [log('APPROVE_PURCHASE_EVENT')] });
    const decision = evaluateLegacyApplyDecision({
      row: r,
      allow: { reservationId: r.id, decision: 'UNPAID', reason: 'belum dibayar' },
      classification,
    });
    expect(decision.status).toBe('APPLIED');
    expect(decision.next_purchase_occurred_at).toBeNull();
    expect(decision.next_payment_verified_at).toBeNull();
  });

  it('apply UNPAID ditolak bila ada bukti kasir sah', () => {
    const r = row({ proof_url: null });
    const classification = classifyLegacyPaymentRow({ row: r, auditLogs: [log('ADMIN_VERIFY_PAYMENT', { method: 'TRANSFER' })] });
    const decision = evaluateLegacyApplyDecision({
      row: r,
      allow: { reservationId: r.id, decision: 'UNPAID' },
      classification,
    });
    expect(decision.status).toBe('REJECTED');
    expect(decision.reason).toMatch(/bukti kasir/);
  });

  it('rollback shape: backup row memulihkan nilai lama (simulasi murni)', () => {
    const before = row({ purchase_occurred_at: '2026-12-27T12:45:06.199Z', payment_verified_at: null, payment_method: null });
    const classification = classifyLegacyPaymentRow({ row: before, auditLogs: [log('APPROVE_PURCHASE_EVENT')] });
    const applied = evaluateLegacyApplyDecision({
      row: before,
      allow: { reservationId: before.id, decision: 'UNPAID', reason: 'operator' },
      classification,
    });
    expect(applied.status).toBe('APPLIED');
    // Simulasi "DB setelah apply"
    const after = { ...before, purchase_occurred_at: applied.next_purchase_occurred_at, payment_verified_at: applied.next_payment_verified_at };
    expect(after.purchase_occurred_at).toBeNull();
    // Rollback = restore dari backup (nilai before)
    const restored = { ...after, purchase_occurred_at: before.purchase_occurred_at, payment_verified_at: before.payment_verified_at, payment_method: before.payment_method };
    expect(restored.purchase_occurred_at).toBe(before.purchase_occurred_at);
    expect(restored.payment_verified_at).toBe(before.payment_verified_at);
  });

  it('validateAllowlistFile menolak format buruk dan menerima format benar', () => {
    expect(validateAllowlistFile(null).ok).toBe(false);
    expect(validateAllowlistFile({}).ok).toBe(false);
    expect(validateAllowlistFile({ tenantId: 't', rows: [] }).ok).toBe(true);
    expect(validateAllowlistFile({ tenantId: 't', rows: [{ reservationId: 'r1', decision: 'VERIFIED' }] }).ok).toBe(false);
    expect(validateAllowlistFile({ tenantId: 't', rows: [{ reservationId: 'r1', decision: 'VERIFIED', paymentMethod: 'CASH' }] }).ok).toBe(true);
    expect(validateAllowlistFile({ tenantId: 't', rows: [{ reservationId: 'r1', decision: 'UNPAID' }] }).ok).toBe(true);
  });

  it('parseAuditPayload aman untuk string JSON / object / null', () => {
    expect(parseAuditPayload(null)).toBeNull();
    expect(parseAuditPayload('{"a":1}')).toEqual({ a: 1 });
    expect(parseAuditPayload({ a: 1 })).toEqual({ a: 1 });
    expect(parseAuditPayload('not-json')).toBeNull();
  });

  it('CSV builder escape koma/kutip/newline', () => {
    const csv = buildCsv([{ a: 'halo, "bunda"', b: 1 }], ['a', 'b']);
    expect(csv).toContain('"halo, ""bunda"""');
    expect(csv.split('\n')[0]).toBe('a,b');
  });

  it('allowlist row hash deterministik', () => {
    const h1 = buildAllowlistRowHash({ reservationId: 'r1', decision: 'UNPAID', reason: 'x' });
    const h2 = buildAllowlistRowHash({ reservationId: 'r1', decision: 'UNPAID', reason: 'x' });
    const h3 = buildAllowlistRowHash({ reservationId: 'r1', decision: 'VERIFIED', paymentMethod: 'CASH' });
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
    expect(h1).toMatch(/^fnv1a:/);
  });
});

