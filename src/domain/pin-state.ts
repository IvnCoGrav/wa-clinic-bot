/**
 * pin-state.ts — Normalisasi nilai `pinned` WAHA menjadi status pin domain.
 *
 * Modul daun murni (tanpa I/O) agar dapat diuji dan dipakai lintas service.
 * Semantik nilai WAHA: `pinned` adalah timestamp saat chat ter-pin
 * (milidetik), `null`/`0` berarti lepas, kunci absen berarti tidak diketahui.
 */

export type NormalizedWahaPin =
  | { known: false }
  | { known: true; isPinned: true; pinnedAt: Date | null }
  | { known: true; isPinned: false; pinnedAt: null };

export function normalizeWahaPinnedValue(input: {
  pinnedKnown: boolean;
  pinned: number | null;
}): NormalizedWahaPin {
  if (!input.pinnedKnown) return { known: false };
  if (input.pinned === null || input.pinned === 0) {
    return { known: true, isPinned: false, pinnedAt: null };
  }
  if (!Number.isFinite(input.pinned) || input.pinned < 0) return { known: false };
  const ms =
    input.pinned >= 1e12
      ? input.pinned
      : input.pinned >= 1e9
        ? input.pinned * 1000
        : null;
  return { known: true, isPinned: true, pinnedAt: ms !== null ? new Date(ms) : null };
}

export function buildPinTargetJids(phone: string): {
  pnJids: string[];
  lidJid: string | null;
  digits: string;
  isLidPhone: boolean;
} {
  const raw = String(phone || '').trim();
  const isLidPhone = raw.endsWith('@lid');
  const digits = raw.replace(/@.*$/, '').replace(/\D/g, '');
  return {
    digits,
    isLidPhone,
    pnJids: isLidPhone || !digits ? [] : [`${digits}@s.whatsapp.net`, `${digits}@c.us`],
    lidJid: isLidPhone && digits ? `${digits}@lid` : null,
  };
}

export function resolveAuthoritativePinRow(
  rows: Map<string, { pinnedKnown: boolean; pinned: number | null }>,
  args: { pnJids: string[]; lidJid: string | null }
): { row: { id: string; pinnedKnown: boolean; pinned: number | null }; source: 'lid' | 'pn' } | null {
  if (args.lidJid) {
    const lidRow = rows.get(args.lidJid);
    if (lidRow && lidRow.pinnedKnown) {
      return { row: { id: args.lidJid, ...lidRow }, source: 'lid' };
    }
  }
  for (const jid of args.pnJids) {
    const pnRow = rows.get(jid);
    if (pnRow && pnRow.pinnedKnown) {
      return { row: { id: jid, ...pnRow }, source: 'pn' };
    }
  }
  return null;
}
