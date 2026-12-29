/**
 * Cache in-memory TTL untuk label chat & resolusi LID (WAHA).
 *
 * Tujuan: mengurangi HTTP call blocking ke WAHA di jalur webhook — satu pesan
 * masuk tidak boleh memicu request /labels/chats/* atau /lids/* berulang kali
 * dalam window TTL yang pendek (default 15 detik).
 *
 * Best-effort murni: cache tidak pernah melempar error, dan selalu bisa
 * di-invalidate setelah mutasi label (addLabel/removeLabel/batchUpdateLabels).
 */

interface CacheEntry {
  labels: string[];
  expiresAt: number;
}

interface LidEntry {
  pn: string;
  expiresAt: number;
}

interface LabelObject {
  id: string;
  name: string;
}

const CACHE_TTL_MS = parseInt(process.env.WAHA_LABEL_CACHE_TTL_MS || '15000', 10);
const cache = new Map<string, CacheEntry>();
const lidCache = new Map<string, LidEntry>();
const labelObjectsCache = new Map<string, { labels: LabelObject[]; expiresAt: number }>();

const LID_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 jam (mapping LID -> nomor HP bersifat permanen)

export function getCachedLabels(chatId: string): string[] | null {
  const entry = cache.get(chatId);
  if (!entry || entry.expiresAt < Date.now()) return null;
  return entry.labels;
}

export function setCachedLabels(chatId: string, labels: string[]): void {
  cache.set(chatId, { labels, expiresAt: Date.now() + CACHE_TTL_MS });
}

export function getCachedLabelObjects(chatId: string): LabelObject[] | null {
  const entry = labelObjectsCache.get(chatId);
  if (!entry || entry.expiresAt < Date.now()) return null;
  return entry.labels;
}

export function setCachedLabelObjects(chatId: string, labels: LabelObject[]): void {
  labelObjectsCache.set(chatId, { labels, expiresAt: Date.now() + CACHE_TTL_MS });
}

function jidVariants(chatId: string): string[] {
  const raw = String(chatId || '').trim();
  if (!raw) return [];
  const out = new Set<string>([raw]);
  // normalisasi bentuk JID phone umum agar invalidasi lintas bentuk (@lid/@c.us/@s.whatsapp.net/digit)
  if (raw.endsWith('@s.whatsapp.net')) {
    const pn = raw.replace(/@s\.whatsapp\.net$/, '');
    if (pn) { out.add(pn); out.add(`${pn}@c.us`); }
  } else if (raw.endsWith('@c.us')) {
    const pn = raw.replace(/@c\.us$/, '');
    if (pn) { out.add(pn); out.add(`${pn}@s.whatsapp.net`); }
  } else if (raw.endsWith('@lid')) {
    // LID murni: tidak ada cara deterministik lokal ke PN; hapus bentuk mentah + digit.
    const lid = raw.replace(/@lid$/, '');
    if (lid) out.add(lid);
  } else if (/^\d+$/.test(raw)) {
    out.add(`${raw}@c.us`);
    out.add(`${raw}@s.whatsapp.net`);
  }
  return Array.from(out);
}

export function invalidateCachedLabels(chatId: string): void {
  for (const key of jidVariants(chatId)) {
    cache.delete(key);
    labelObjectsCache.delete(key);
  }
}

/**
 * Invalidasi cache label untuk sebuah chat dengan alias JID tambahan (mis. hasil resolusi LID->PN).
 * Dipakai handler event label agar entri cache yang di-key dengan @c.us ikut terhapus saat event datang sebagai @lid.
 */
export function invalidateCachedLabelsForChat(chatId: string, ...aliases: Array<string | undefined | null>): void {
  invalidateCachedLabels(chatId);
  for (const a of aliases) {
    if (typeof a === 'string' && a.trim()) invalidateCachedLabels(a);
  }
}

export function getCachedLidPhone(lid: string): string | null {
  const cleanLid = lid.replace(/@lid$/, '');
  const entry = lidCache.get(cleanLid) || lidCache.get(`${cleanLid}@lid`);
  if (!entry || entry.expiresAt < Date.now()) return null;
  return entry.pn;
}

export function setCachedLidPhone(lid: string, pn: string): void {
  const cleanLid = lid.replace(/@lid$/, '');
  const entry = { pn, expiresAt: Date.now() + LID_CACHE_TTL_MS };
  lidCache.set(cleanLid, entry);
  lidCache.set(`${cleanLid}@lid`, entry);
}

/** Bersihkan seluruh cache (dipakai test & saat perlu reset deterministik). */
export function clearLabelCache(): void {
  cache.clear();
  lidCache.clear();
  labelObjectsCache.clear();
}