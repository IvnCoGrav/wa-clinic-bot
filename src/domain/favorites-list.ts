export const FAVORITES_LABEL_NAME = 'Favorites';
export const FAVORITES_MAX_ITEMS = 100;

/** Cocokkan nama label internal Favorites (case-insensitive, toleran mark tak terlihat). */
export function isFavoritesLabelName(name: unknown): boolean {
  const normalized = String(name ?? '')
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim()
    .toLowerCase();
  return normalized === FAVORITES_LABEL_NAME.toLowerCase();
}

function asJidString(raw: unknown): string | null {
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object' && typeof (raw as any).id === 'string') {
    return (raw as any).id;
  }
  return null;
}

function isDigitsOnly(value: string): boolean {
  return value.length > 0 && /^[0-9]+$/.test(value);
}

/**
 * Normalisasi JID favorite WhatsApp ke bentuk kanonis.
 * Terima: @s.whatsapp.net (PN, digit>=8), @lid (digit>=8), @g.us (local nonempty).
 * Tolak: device suffix (:...), @broadcast, @newsletter, status@, format lain.
 * @c.us dinormalisasi ke @s.whatsapp.net.
 */
export function normalizeFavoriteJid(raw: unknown): string | null {
  const str = asJidString(raw);
  if (typeof str !== 'string') return null;
  const trimmed = str.trim();
  if (!trimmed) return null;

  // Device suffix (mis. 628...:12@s.whatsapp.net / ...@lid:2) ditolak — jangan silent strip.
  if (trimmed.includes(':')) return null;

  // Normalisasi @c.us -> @s.whatsapp.net (kanonis) sebelum validasi.
  let jid = trimmed;
  if (jid.toLowerCase().endsWith('@c.us')) {
    jid = jid.slice(0, -'@c.us'.length) + '@s.whatsapp.net';
  }

  const lower = jid.toLowerCase();

  if (lower.endsWith('@s.whatsapp.net')) {
    const local = jid.slice(0, -'@s.whatsapp.net'.length);
    if (isDigitsOnly(local) && local.length >= 8) return `${local}@s.whatsapp.net`;
    return null;
  }

  if (lower.endsWith('@lid')) {
    const local = jid.slice(0, -'@lid'.length);
    if (isDigitsOnly(local) && local.length >= 8) return `${local}@lid`;
    return null;
  }

  if (lower.endsWith('@g.us')) {
    const local = jid.slice(0, -'@g.us'.length);
    // local part nonempty; reject broadcast/newsletter/status-like artifacts
    if (!local) return null;
    if (lower.includes('@broadcast') || lower.includes('@newsletter')) return null;
    if (lower.startsWith('status@')) return null;
    // group JID local part is typically digits-timestamp; accept any nonempty without ':'
    return `${local}@g.us`;
  }

  // Reject explicit broadcast/newsletter/status or anything else unknown.
  if (lower.endsWith('@broadcast') || lower.includes('@broadcast')) return null;
  if (lower.endsWith('@newsletter') || lower.includes('@newsletter')) return null;
  if (lower.startsWith('status@') || lower === 'status') return null;

  return null;
}

export type ParseFavoritesListResult =
  | { status: 'ok'; ids: string[]; rejected: number }
  | { status: 'malformed' };

/**
 * Parse daftar favorites full-list. Input harus array.
 * Elemen invalid dibuang & dihitung rejected; duplikat setelah normalisasi
 * dibuang dengan mempertahankan posisi pertama; urutan dipertahankan.
 */
export function parseFavoritesList(input: unknown): ParseFavoritesListResult {
  if (!Array.isArray(input)) return { status: 'malformed' };

  const ids: string[] = [];
  const seen = new Set<string>();
  let rejected = 0;

  for (const item of input) {
    const normalized = normalizeFavoriteJid(item);
    if (!normalized) {
      rejected += 1;
      continue;
    }
    if (seen.has(normalized)) {
      // duplikat dibuang, tidak dihitung sebagai rejected (plan: "duplikat ... dibuang");
      // tetap aman: tidak menambah output.
      continue;
    }
    seen.add(normalized);
    ids.push(normalized);
  }

  return { status: 'ok', ids, rejected };
}

/** Ambil digit nomor HP dari JID tipe phone saja; lid/group -> null. */
export function phoneDigitsFromFavoriteJid(jid: string): string | null {
  const normalized = normalizeFavoriteJid(jid);
  if (!normalized) return null;
  if (normalized.endsWith('@s.whatsapp.net')) {
    const local = normalized.slice(0, -'@s.whatsapp.net'.length);
    return isDigitsOnly(local) && local.length >= 8 ? local : null;
  }
  return null;
}
