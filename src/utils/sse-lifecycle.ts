/**
 * sse-lifecycle.ts — helper kanonis untuk menutup koneksi Server-Sent Events.
 *
 * Masalah yang diselesaikan (insiden 2026-12-01 / A-004):
 * - Setiap endpoint SSE menulis ulang blok `cleanup` yang sama (duplikasi kode)
 *   dan beberapa di antaranya memanggil `end()` pada socket yang sudah
 *   dihancurkan klien → memicu log `premature close` level error.
 * - Penutupan koneksi oleh klien (refresh/navigasi tab) bukan kegagalan server.
 *
 * Kontrak: `cleanup()` idempoten, selalu membersihkan timer, melepas
 * subscription, dan hanya menutup socket yang masih bisa ditutup.
 */

export interface SseCleanupTarget {
  writableEnded?: boolean;
  destroyed?: boolean;
  end: () => void;
}

export interface SseCleanupOptions {
  /** Objek socket mentah (`reply.raw`). */
  raw: SseCleanupTarget;
  /** Timer heartbeat yang harus dihentikan. */
  heartbeat?: NodeJS.Timeout | null;
  /** Pelepas subscription hub (opsional, boleh throw). */
  unsubscribe?: () => void;
  /** Callback tambahan (mis. set flag `closed` lokal). */
  onClose?: () => void;
}

export function createSseCleanup(options: SseCleanupOptions): () => void {
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;

    if (options.heartbeat) {
      try {
        clearInterval(options.heartbeat);
      } catch {
        // best effort saat shutdown
      }
    }

    try {
      options.unsubscribe?.();
    } catch {
      // Pelepas subscription tidak boleh menggagalkan cleanup.
    }

    try {
      if (!options.raw.writableEnded && !options.raw.destroyed) options.raw.end();
    } catch {
      // Koneksi memang sudah hilang (ECONNRESET/premature close).
    }

    try {
      options.onClose?.();
    } catch {
      // Callback observability tidak boleh menggagalkan cleanup.
    }
  };
}
