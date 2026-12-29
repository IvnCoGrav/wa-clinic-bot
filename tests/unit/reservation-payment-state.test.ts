import { describe, it, expect } from 'vitest';
import {
  getReservationPaymentState,
  hasSubmittedProofEvidence,
  isLegacyUnverifiedPayment,
  isPaymentVerified,
} from '../../src/domain/reservation-payment.js';

describe('reservation payment state (Fase 1)', () => {
  it('payment_verified_at ada => LUNAS_TERVERIFIKASI walau method/proof null', () => {
    const r = {
      payment_verified_at: '2026-12-29T01:00:00.000Z',
      purchase_occurred_at: null,
      payment_method: null,
      proof_url: null,
      receipt_reference: null,
      receipt_amount: null,
    };
    expect(isPaymentVerified(r)).toBe(true);
    expect(getReservationPaymentState(r)).toEqual({ state: 'LUNAS_TERVERIFIKASI', reason: null });
  });

  it('purchase_occurred_at ada + payment_verified_at null + method/proof null => PERLU_VERIFIKASI LEGACY_ANOMALY', () => {
    const r = {
      purchase_occurred_at: '2026-12-27T12:45:06.199Z',
      payment_verified_at: null,
      payment_method: null,
      proof_url: null,
      receipt_reference: null,
      receipt_amount: null,
    };
    expect(isLegacyUnverifiedPayment(r)).toBe(true);
    expect(getReservationPaymentState(r)).toEqual({ state: 'PERLU_VERIFIKASI', reason: 'LEGACY_ANOMALY' });
  });

  it('purchase_occurred_at ada + method TRANSFER + payment_verified_at null => tetap PERLU_VERIFIKASI', () => {
    const r = {
      purchase_occurred_at: '2026-12-27T12:45:06.199Z',
      payment_verified_at: null,
      payment_method: 'TRANSFER',
      proof_url: null,
      receipt_reference: null,
      receipt_amount: null,
    };
    // method saja bukan bukti verifikasi kasir
    expect(getReservationPaymentState(r)).toEqual({ state: 'PERLU_VERIFIKASI', reason: 'LEGACY_ANOMALY' });
  });

  it('proof_url ada tanpa verified => PERLU_VERIFIKASI PROOF_PENDING', () => {
    const r = {
      purchase_occurred_at: null,
      payment_verified_at: null,
      proof_url: 'https://example.com/bukti.jpg',
      payment_method: 'TRANSFER',
    };
    expect(hasSubmittedProofEvidence(r)).toBe(true);
    expect(getReservationPaymentState(r)).toEqual({ state: 'PERLU_VERIFIKASI', reason: 'PROOF_PENDING' });
  });

  it('payment_method saja tanpa proof/purchase/verified => TAGIH_DI_TEMPAT', () => {
    const r = {
      purchase_occurred_at: null,
      payment_verified_at: null,
      payment_method: 'TRANSFER',
      proof_url: null,
      receipt_reference: null,
      receipt_amount: null,
    };
    expect(hasSubmittedProofEvidence(r)).toBe(false);
    expect(getReservationPaymentState(r)).toEqual({ state: 'TAGIH_DI_TEMPAT', reason: null });
  });

  it('receipt_amount 0/null tidak dihitung sebagai bukti', () => {
    expect(hasSubmittedProofEvidence({ receipt_amount: 0 })).toBe(false);
    expect(hasSubmittedProofEvidence({ receipt_amount: null })).toBe(false);
    expect(hasSubmittedProofEvidence({ receipt_amount: undefined })).toBe(false);
    expect(hasSubmittedProofEvidence({ receipt_amount: -1 })).toBe(false);
    expect(hasSubmittedProofEvidence({ receipt_amount: Number.NaN })).toBe(false);
    expect(hasSubmittedProofEvidence({ receipt_amount: Number.POSITIVE_INFINITY })).toBe(false);
  });

  it('receipt_reference / receipt_amount positif dihitung sebagai bukti pending', () => {
    expect(getReservationPaymentState({ receipt_reference: 'REF-001' })).toEqual({
      state: 'PERLU_VERIFIKASI',
      reason: 'PROOF_PENDING',
    });
    expect(getReservationPaymentState({ receipt_amount: 55000 })).toEqual({
      state: 'PERLU_VERIFIKASI',
      reason: 'PROOF_PENDING',
    });
  });

  it('menerima Date object dan ISO string', () => {
    const asDate = getReservationPaymentState({ payment_verified_at: new Date('2026-12-29T00:00:00Z') });
    const asIso = getReservationPaymentState({ payment_verified_at: '2026-12-29T00:00:00Z' });
    expect(asDate).toEqual({ state: 'LUNAS_TERVERIFIKASI', reason: null });
    expect(asIso).toEqual({ state: 'LUNAS_TERVERIFIKASI', reason: null });
  });

  it('null/undefined aman dan menjadi TAGIH_DI_TEMPAT', () => {
    expect(getReservationPaymentState(null)).toEqual({ state: 'TAGIH_DI_TEMPAT', reason: null });
    expect(getReservationPaymentState(undefined)).toEqual({ state: 'TAGIH_DI_TEMPAT', reason: null });
  });

  it('status completed/cancelled tidak memengaruhi state pembayaran', () => {
    const completedNoPay = { status: 'completed', payment_verified_at: null, purchase_occurred_at: null };
    const cancelledNoPay = { status: 'cancelled', payment_verified_at: null, purchase_occurred_at: null };
    const completedLegacy = { status: 'completed', purchase_occurred_at: '2026-12-27T12:45:06.199Z', payment_verified_at: null };
    expect(getReservationPaymentState(completedNoPay)).toEqual({ state: 'TAGIH_DI_TEMPAT', reason: null });
    expect(getReservationPaymentState(cancelledNoPay)).toEqual({ state: 'TAGIH_DI_TEMPAT', reason: null });
    expect(getReservationPaymentState(completedLegacy)).toEqual({ state: 'PERLU_VERIFIKASI', reason: 'LEGACY_ANOMALY' });
  });

  it('verified menang atas bukti/evidence lain (idempoten)', () => {
    const r = {
      payment_verified_at: '2026-12-29T01:00:00.000Z',
      purchase_occurred_at: '2026-12-27T12:45:06.199Z',
      proof_url: 'https://example.com/bukti.jpg',
      receipt_reference: 'REF',
      receipt_amount: 55000,
    };
    expect(getReservationPaymentState(r)).toEqual({ state: 'LUNAS_TERVERIFIKASI', reason: null });
  });
});