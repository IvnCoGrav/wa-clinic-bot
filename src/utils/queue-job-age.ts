/**
 * queue-job-age.ts — gerbang umur job antrean pesan.
 *
 * Insiden 2026-12-14: Redis lokal menyimpan ±2.300 job sisa test berbulan-bulan.
 * Saat WAHA kembali WORKING, monitor me-resume antrean dan BullMQ mengeksekusi
 * SEMUA job lama sebagai pesan nyata (4.160 customer sintetis masuk DB lokal).
 *
 * Aturan sengaja fail-safe ke arah MEMPROSES pesan:
 * - Timestamp tidak valid / 0 / negatif / di masa depan → TIDAK stale. Jangan
 *   pernah membuang pesan nyata hanya karena metadata waktunya rusak.
 * - Ambang 0 (`QUEUE_JOB_MAX_AGE_MS=0`) → gerbang dimatikan secara eksplisit
 *   oleh operator.
 * - Env tidak valid / negatif → fallback default 6 jam (BUKAN 0 yang akan
 *   mematikan gerbang secara diam-diam).
 */

/** Default batas umur job: 6 jam (selaras gerbang `isJobExpired` di queue.service). */
const DEFAULT_QUEUE_JOB_MAX_AGE_MS = 6 * 60 * 60 * 1000;

/**
 * Baca batas umur job dari `QUEUE_JOB_MAX_AGE_MS`.
 * - tidak diset / tidak valid / negatif → default 6 jam
 * - "0" → 0 (gerbang dimatikan secara eksplisit)
 */
export function resolveQueueJobMaxAgeMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.QUEUE_JOB_MAX_AGE_MS;
  if (raw === undefined) return DEFAULT_QUEUE_JOB_MAX_AGE_MS;

  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_QUEUE_JOB_MAX_AGE_MS;

  return parsed;
}

/**
 * Apakah job sudah kedaluwarsa dan harus DIBUANG tanpa diproses?
 * Hanya `true` bila umur job valid dan MELEBIHI batas (tepat di batas masih diproses).
 */
export function isQueueJobStale(
  timestamp: number | null | undefined,
  opts: { now?: number; maxAgeMs?: number } = {}
): boolean {
  const maxAgeMs = opts.maxAgeMs ?? resolveQueueJobMaxAgeMs();
  if (!(maxAgeMs > 0)) return false;

  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) return false;

  const now = opts.now ?? Date.now();
  const ageMs = now - timestamp;
  if (ageMs < 0) return false;

  return ageMs > maxAgeMs;
}
