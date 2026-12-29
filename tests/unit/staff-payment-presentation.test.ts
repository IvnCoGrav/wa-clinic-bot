import { describe, it, expect } from 'vitest';
import { resolveStaffPaymentPresentation } from '../../packages/admin-dashboard/src/utils/staffPaymentPresentation';
import fs from 'node:fs';
import path from 'node:path';

describe('resolveStaffPaymentPresentation', () => {
  it('LUNAS + proof: badge hijau, view+upload, tanpa record-payment', () => {
    const p = resolveStaffPaymentPresentation({ paymentStatus: 'LUNAS', paymentStateReason: null, proofUrl: 'https://x/proof.jpg' });
    expect(p.badgeLabel).toBe('LUNAS TERVERIFIKASI');
    expect(p.tone).toBe('success');
    expect(p.actions).toEqual(['view-proof', 'upload-proof']);
    expect(p.actions).not.toContain('record-payment');
    expect(p.helperText).toMatch(/sudah terverifikasi/i);
  });

  it('LUNAS tanpa proof: tetap terverifikasi, hanya upload-proof', () => {
    const p = resolveStaffPaymentPresentation({ paymentStatus: 'LUNAS', paymentStateReason: null, proofUrl: null });
    expect(p.badgeLabel).toBe('LUNAS TERVERIFIKASI');
    expect(p.tone).toBe('success');
    expect(p.actions).toEqual(['upload-proof']);
    expect(p.actions).not.toContain('record-payment');
  });

  it('PERLU_VERIFIKASI + PROOF_PENDING + proof: menunggu verifikasi, lihat+unggah, tanpa record-payment', () => {
    const p = resolveStaffPaymentPresentation({ paymentStatus: 'PERLU_VERIFIKASI', paymentStateReason: 'PROOF_PENDING', proofUrl: 'https://x/p.jpg' });
    expect(p.badgeLabel).toBe('MENUNGGU VERIFIKASI BUKTI');
    expect(p.tone).toBe('warning');
    expect(p.actions).toEqual(['view-proof', 'upload-proof']);
    expect(p.actions).not.toContain('record-payment');
    expect(p.helperText).toMatch(/sedang diperiksa admin/i);
  });

  it('PERLU_VERIFIKASI + LEGACY_ANOMALY tanpa proof: perlu verifikasi admin, upload saja, tanpa record-payment', () => {
    const p = resolveStaffPaymentPresentation({ paymentStatus: 'PERLU_VERIFIKASI', paymentStateReason: 'LEGACY_ANOMALY', proofUrl: null });
    expect(p.badgeLabel).toBe('PERLU VERIFIKASI ADMIN');
    expect(p.tone).toBe('warning');
    expect(p.actions).toEqual(['upload-proof']);
    expect(p.actions).not.toContain('record-payment');
    expect(p.helperText).toMatch(/Data pembayaran lama/i);
  });

  it('TAGIH_DI_TEMPAT: belum bayar, boleh QRIS + catat pembayaran', () => {
    const p = resolveStaffPaymentPresentation({ paymentStatus: 'TAGIH_DI_TEMPAT', paymentStateReason: null, proofUrl: null });
    expect(p.badgeLabel).toBe('BELUM BAYAR');
    expect(p.tone).toBe('danger');
    expect(p.actions).toEqual(['show-qris', 'record-payment']);
    expect(p.helperText).toMatch(/Tagih di tempat/i);
  });

  it('tidak pernah mengandung teks SUDAH LUNAS: JANGAN TAGIH', () => {
    const cases = [
      { paymentStatus: 'LUNAS', paymentStateReason: null, proofUrl: 'x' },
      { paymentStatus: 'LUNAS', paymentStateReason: null, proofUrl: null },
      { paymentStatus: 'PERLU_VERIFIKASI', paymentStateReason: 'PROOF_PENDING', proofUrl: 'x' },
      { paymentStatus: 'PERLU_VERIFIKASI', paymentStateReason: 'LEGACY_ANOMALY', proofUrl: null },
      { paymentStatus: 'TAGIH_DI_TEMPAT', paymentStateReason: null, proofUrl: null },
    ] as const;
    for (const c of cases) {
      const p = resolveStaffPaymentPresentation(c);
      expect(p.badgeLabel).not.toContain('SUDAH LUNAS: JANGAN TAGIH');
      expect(p.helperText).not.toContain('SUDAH LUNAS: JANGAN TAGIH');
    }
  });

  it('helper dipakai oleh layar terapis (bukan label hardcode di kartu)', () => {
    const card = fs.readFileSync(path.resolve('packages/admin-dashboard/src/pages/staff/StaffTodayTaskCard.tsx'), 'utf8');
    expect(card).toContain('resolveStaffPaymentPresentation');
    expect(card).not.toContain('SUDAH LUNAS: JANGAN TAGIH');
  });
});
