import { describe, it, expect } from 'vitest';
import * as backend from '../../src/domain/reservation-payment.js';
import * as frontend from '../../packages/admin-dashboard/src/utils/reservationPayment.js';

type Case = {
  name: string;
  input: backend.ReservationPaymentLike | null | undefined;
};

const CASES: Case[] = [
  { name: 'null', input: null },
  { name: 'undefined', input: undefined },
  { name: 'empty object', input: {} },
  { name: 'verified only (ISO)', input: { payment_verified_at: '2026-12-29T01:00:00.000Z' } },
  { name: 'verified only (Date)', input: { payment_verified_at: new Date('2026-12-29T01:00:00.000Z') } },
  { name: 'verified + method+proof', input: { payment_verified_at: '2026-12-29T01:00:00Z', payment_method: 'TRANSFER', proof_url: 'https://x/y.jpg' } },
  { name: 'legacy anomaly: purchase only', input: { purchase_occurred_at: '2026-12-27T12:45:06.199Z' } },
  { name: 'legacy anomaly: purchase+method', input: { purchase_occurred_at: '2026-12-27T12:45:06.199Z', payment_method: 'TRANSFER' } },
  { name: 'legacy anomaly: purchase+status completed', input: { purchase_occurred_at: '2026-12-27T12:45:06.199Z', status: 'completed' } },
  { name: 'proof pending: proof_url', input: { proof_url: 'https://example.com/bukti.jpg' } },
  { name: 'proof pending: receipt_reference', input: { receipt_reference: 'REF-123' } },
  { name: 'proof pending: receipt_amount', input: { receipt_amount: 55000 } },
  { name: 'proof pending: proof+method', input: { proof_url: 'https://example.com/bukti.jpg', payment_method: 'TRANSFER' } },
  { name: 'method only => tagih', input: { payment_method: 'TRANSFER' } },
  { name: 'cash method only => tagih', input: { payment_method: 'CASH' } },
  { name: 'zero amount => tagih', input: { receipt_amount: 0 } },
  { name: 'negative amount => tagih', input: { receipt_amount: -1000 } },
  { name: 'nan amount => tagih', input: { receipt_amount: Number.NaN } },
  { name: 'empty strings => tagih', input: { proof_url: '', receipt_reference: '   ', payment_method: '' } },
  { name: 'whitespace proof_url => tagih', input: { proof_url: '   ' } },
  { name: 'verified beats legacy', input: { payment_verified_at: '2026-12-29T01:00:00Z', purchase_occurred_at: '2026-12-27T12:45:06.199Z' } },
  { name: 'legacy + proof evidence => proof pending wins by priority? evidence checked first', input: { purchase_occurred_at: '2026-12-27T12:45:06.199Z', proof_url: 'https://x/y.jpg' } },
  { name: 'cancelled no pay', input: { status: 'cancelled' } },
  { name: 'completed no pay', input: { status: 'completed' } },
];

describe('reservation payment state parity (backend vs frontend mirror)', () => {
  it('memiliki minimal 20 kasus deterministik', () => {
    expect(CASES.length).toBeGreaterThanOrEqual(20);
  });

  for (const c of CASES) {
    it(`parity: ${c.name}`, () => {
      expect(frontend.isPaymentVerified(c.input as any)).toBe(backend.isPaymentVerified(c.input as any));
      expect(frontend.hasSubmittedProofEvidence(c.input as any)).toBe(backend.hasSubmittedProofEvidence(c.input as any));
      expect(frontend.isLegacyUnverifiedPayment(c.input as any)).toBe(backend.isLegacyUnverifiedPayment(c.input as any));
      expect(frontend.getReservationPaymentState(c.input as any)).toEqual(backend.getReservationPaymentState(c.input as any));
    });
  }
});