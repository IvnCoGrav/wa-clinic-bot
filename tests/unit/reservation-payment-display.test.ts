import { describe, it, expect } from 'vitest';
import {
  isReservationPaid,
  isPaymentVerified,
  getPaymentDisplayStatus,
  getPaymentDisplayLabel,
} from '../../src/domain/reservation-payment';

/**
 * Kontrak seam kanonis status finansial (Fase 3).
 * LUNAS = payment_verified_at ada (verifikasi kasir). purchase_occurred_at saja
 * BUKAN bukti lunas.
 */
describe('reservation-payment - seam kanonis status bayar (tri-state, verified)', () => {
  it('completed + payment_verified_at NULL -> SELESAI_BELUM_VERIFIKASI (bukan TAGIH_DI_TEMPAT)', () => {
    expect(getPaymentDisplayStatus({ status: 'completed', payment_verified_at: null })).toBe(
      'SELESAI_BELUM_VERIFIKASI'
    );
  });

  it('completed + payment_verified_at ada -> LUNAS', () => {
    expect(getPaymentDisplayStatus({ status: 'completed', payment_verified_at: new Date() })).toBe('LUNAS');
  });

  it('purchase_occurred_at saja (tanpa payment_verified_at) BUKAN LUNAS', () => {
    expect(isReservationPaid({ purchase_occurred_at: '2026-10-01T04:30:00.000Z', payment_verified_at: null } as any)).toBe(false);
    expect(isPaymentVerified({ payment_verified_at: null, purchase_occurred_at: '2026-10-01T04:30:00.000Z' } as any)).toBe(false);
    expect(getPaymentDisplayStatus({ status: 'completed', purchase_occurred_at: '2026-10-01T04:30:00.000Z', payment_verified_at: null } as any)).toBe(
      'SELESAI_BELUM_VERIFIKASI'
    );
  });

  it('confirmed + payment_verified_at NULL -> TAGIH_DI_TEMPAT', () => {
    expect(getPaymentDisplayStatus({ status: 'confirmed', payment_verified_at: null })).toBe('TAGIH_DI_TEMPAT');
  });

  it('en_route + payment_verified_at ada (dibayar di muka terverifikasi) -> LUNAS', () => {
    expect(getPaymentDisplayStatus({ status: 'en_route', payment_verified_at: '2026-10-01T04:30:00.000Z' })).toBe(
      'LUNAS'
    );
  });

  it('adversarial: payment_verified_at sebagai ISO string tetap LUNAS', () => {
    expect(isReservationPaid({ payment_verified_at: '2026-10-01T04:30:00.000Z' })).toBe(true);
    expect(getPaymentDisplayStatus({ status: 'completed', payment_verified_at: '2026-10-01T04:30:00.000Z' })).toBe(
      'LUNAS'
    );
  });

  it('adversarial: status null/undefined tanpa verified -> TAGIH_DI_TEMPAT (fail-safe)', () => {
    expect(getPaymentDisplayStatus(null)).toBe('TAGIH_DI_TEMPAT');
    expect(getPaymentDisplayStatus(undefined)).toBe('TAGIH_DI_TEMPAT');
    expect(getPaymentDisplayStatus({ status: null, payment_verified_at: null })).toBe('TAGIH_DI_TEMPAT');
  });

  it('adversarial: status COMPLETED huruf besar tetap dikenali (case-insensitive)', () => {
    expect(getPaymentDisplayStatus({ status: 'COMPLETED', payment_verified_at: null })).toBe(
      'SELESAI_BELUM_VERIFIKASI'
    );
  });

  it('cancelled tanpa verified -> TAGIH_DI_TEMPAT (seam tidak menebak; pemanggil menyaring cancelled)', () => {
    expect(getPaymentDisplayStatus({ status: 'cancelled', payment_verified_at: null })).toBe('TAGIH_DI_TEMPAT');
  });

  it('label deterministik per status', () => {
    expect(getPaymentDisplayLabel('LUNAS')).toBe('Lunas');
    expect(getPaymentDisplayLabel('SELESAI_BELUM_VERIFIKASI')).toBe('Selesai — verifikasi bayar');
    expect(getPaymentDisplayLabel('TAGIH_DI_TEMPAT')).toBe('Tagih di Tempat');
  });
});
