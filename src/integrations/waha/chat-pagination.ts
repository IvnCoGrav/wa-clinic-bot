/**
 * Paginasi daftar chat WAHA (GET /api/{session}/chats).
 *
 * WAHA membatasi hasil ke 20 chat bila `limit` tidak dikirim (default OpenAPI).
 * Modul murni ini mengambil SELURUH chat dengan guard anti-infinite-loop,
 * dedupe `id`, batas aman, jeda antar halaman, dan callback pembatalan/progres.
 * Insiden 2026-12-14: banner Live Chat "6 / 20 chat (0 pesan baru)".
 */
import type { WahaChat } from './client';

export interface WahaChatPageOptions {
  /** Jumlah chat per halaman. WAHA default 20 bila tidak diisi �?" selalu kirim eksplisit. */
  limit?: number;
  /** Offset halaman (default 0). */
  offset?: number;
}

export interface WahaAllChatsOptions {
  /** Ukuran halaman (default 200, diklem 1..1000). */
  pageSize?: number;
  /** Batas aman total chat (default 5000) agar tidak pernah infinite loop. */
  maxChats?: number;
  /** Jeda antar halaman dalam ms (default 100). */
  pageDelayMs?: number;
  /** Callback progres: (jumlah terkumpul, offset berikutnya). */
  onPage?: (collected: number, nextOffset: number) => void;
  /** Callback pembatalan: return false �+' loop berhenti rapi. */
  shouldContinue?: () => boolean;
}

export interface WahaAllChatsResult {
  chats: WahaChat[];
  truncated: boolean;
  maxChats: number;
}

function finiteInt(raw: number | undefined, fallback: number): number {
  const value = Math.trunc(raw ?? fallback);
  return Number.isFinite(value) ? value : fallback;
}

function clampPageSize(raw: number | undefined): number {
  return Math.min(Math.max(finiteInt(raw, 200), 1), 1000);
}

function clampMaxChats(raw: number | undefined, pageSize: number): number {
  return Math.max(finiteInt(raw, 5000), pageSize);
}

export function normalizeChatPage(options: WahaChatPageOptions): { limit: number; offset: number } {
  const rawLimit = Math.trunc(options.limit ?? 20);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 1000) : 20;
  const rawOffset = Math.trunc(options.offset ?? 0);
  const offset = Number.isFinite(rawOffset) ? Math.max(rawOffset, 0) : 0;
  return { limit, offset };
}

/**
 * Varian strict + meta: bila fetchPage mengembalikan [] tetapi error terakhir ada,
 * lempar error �?" "gagal jaringan" tidak boleh disamarkan sebagai "daftar habis".
 */
export async function collectAllChatsStrictWithMeta(
  fetchPage: (options: WahaChatPageOptions) => Promise<WahaChat[]>,
  getError: () => unknown,
  setError: (error: unknown) => void,
  options: WahaAllChatsOptions = {}
): Promise<WahaAllChatsResult> {
  setError(null);
  return collectAllChatsWithMeta(async (pageOptions) => {
    const page = await fetchPage(pageOptions);
    if (page.length === 0 && getError()) {
      const err = getError();
      setError(null);
      throw err;
    }
    return page;
  }, options);
}

/**
 * Varian strict: bila fetchPage mengembalikan [] tetapi error terakhir ada,
 * lempar error �?" "gagal jaringan" tidak boleh disamarkan sebagai "daftar habis".
 * Wrapper kompatibel yang mengembalikan array chats saja.
 */
export async function collectAllChatsStrict(
  fetchPage: (options: WahaChatPageOptions) => Promise<WahaChat[]>,
  getError: () => unknown,
  setError: (error: unknown) => void,
  options: WahaAllChatsOptions = {}
): Promise<WahaChat[]> {
  const result = await collectAllChatsStrictWithMeta(fetchPage, getError, setError, options);
  return result.chats;
}

/**
 * Ambil seluruh chat dengan memanggil `fetchPage` berurutan.
 * Berhenti bila: halaman kosong, halaman tidak penuh, provider mengembalikan
 * halaman duplikat (added === 0), `shouldContinue` false, atau mencapai `maxChats`.
 */
export async function collectAllChatsWithMeta(
  fetchPage: (options: WahaChatPageOptions) => Promise<WahaChat[]>,
  options: WahaAllChatsOptions = {}
): Promise<WahaAllChatsResult> {
  const pageSize = clampPageSize(options.pageSize);
  const maxChats = clampMaxChats(options.maxChats, pageSize);
  const pageDelayMs = Math.max(finiteInt(options.pageDelayMs, 100), 0);
  const collected: WahaChat[] = [];
  const seenIds = new Set<string>();
  let offset = 0;
  let hitCap = false;

  while (collected.length < maxChats) {
    if (options.shouldContinue && !options.shouldContinue()) break;

    const page = await fetchPage({ limit: pageSize, offset });
    if (!page.length) break;

    let added = 0;
    for (const chat of page) {
      const id = String(chat?.id || '').trim();
      if (!id || seenIds.has(id)) continue;
      seenIds.add(id);
      collected.push(chat);
      added++;
      if (collected.length >= maxChats) {
        hitCap = true;
        break;
      }
    }

    offset += page.length;
    options.onPage?.(collected.length, offset);

    // Provider mengabaikan offset / mengembalikan halaman duplikat �+' berhenti,
    // jangan pernah infinite loop.
    if (added === 0) break;
    if (page.length < pageSize) break;
    if (pageDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, pageDelayMs));
  }

  if (hitCap) {
    console.warn(`[WAHA CHAT PAGINATION] maxChats=${maxChats} tercapai �?" daftar chat mungkin terpotong.`);
  }

  return { chats: collected, truncated: hitCap, maxChats };
}

/**
 * Wrapper kompatibel: mengembalikan array chats saja.
 */
export async function collectAllChats(
  fetchPage: (options: WahaChatPageOptions) => Promise<WahaChat[]>,
  options: WahaAllChatsOptions = {}
): Promise<WahaChat[]> {
  const result = await collectAllChatsWithMeta(fetchPage, options);
  return result.chats;
}
