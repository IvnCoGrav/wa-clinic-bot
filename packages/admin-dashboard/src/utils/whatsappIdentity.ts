/**
 * whatsappIdentity.ts — format identitas WhatsApp untuk tampilan LiveChat.
 *
 * Chat `@lid` yang tidak bisa dipetakan ke nomor HP disimpan memakai digit LID
 * (14–16 digit, sering tanpa prefiks 62). Menampilkannya sebagai nomor telepon
 * membingungkan staf, jadi beri label "Kontak LID".
 */

export function isLikelyLidPhone(phone?: string | null): boolean {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return false;
  // Nomor HP Indonesia ternormalisasi 62 + 9..12 digit (11–14 digit total).
  if (digits.length >= 15) return true;
  if (digits.length >= 14 && !digits.startsWith('62')) return true;
  return false;
}

export function formatWhatsAppIdentity(
  phone?: string | null,
  fallback = 'Unknown'
): string {
  const raw = String(phone || '').trim();
  if (!raw) return fallback;
  if (isLikelyLidPhone(raw)) {
    const digits = raw.replace(/\D/g, '');
    const tail = digits.slice(-6);
    return tail ? `Kontak LID • ${tail}` : 'Kontak LID';
  }
  return raw;
}
