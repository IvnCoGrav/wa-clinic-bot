import { describe, it, expect } from 'vitest';
import {
  formatWhatsAppIdentity,
  isLikelyLidPhone,
} from '../../packages/admin-dashboard/src/utils/whatsappIdentity';

describe('whatsappIdentity — label chat LID di LiveChat', () => {
  it('membiarkan nomor HP Indonesia apa adanya', () => {
    expect(isLikelyLidPhone('6281234567890')).toBe(false);
    expect(formatWhatsAppIdentity('6281234567890')).toBe('6281234567890');
  });

  it('mendeteksi LID 15+ digit dan memberi label', () => {
    expect(isLikelyLidPhone('181948521652234')).toBe(true);
    expect(formatWhatsAppIdentity('181948521652234')).toBe('Kontak LID • 652234');
  });

  it('mendeteksi LID 14 digit yang bukan prefiks 62', () => {
    expect(isLikelyLidPhone('40432889237661')).toBe(true);
    expect(formatWhatsAppIdentity('40432889237661')).toBe('Kontak LID • 237661');
  });

  it('mendeteksi LID 16 digit walau kebetulan berawalan 62', () => {
    expect(isLikelyLidPhone('6289074014634067')).toBe(true);
  });

  it('menangani suffix @lid dan karakter non-digit', () => {
    expect(isLikelyLidPhone('181948521652234@lid')).toBe(true);
    expect(formatWhatsAppIdentity('181948521652234@lid')).toBe('Kontak LID • 652234');
  });

  it('memakai fallback saat kosong', () => {
    expect(formatWhatsAppIdentity(null)).toBe('Unknown');
    expect(formatWhatsAppIdentity('', '-')).toBe('-');
    expect(isLikelyLidPhone(undefined)).toBe(false);
  });
});
