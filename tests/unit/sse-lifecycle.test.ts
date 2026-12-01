import { describe, it, expect, vi } from 'vitest';
import { createSseCleanup } from '../../src/utils/sse-lifecycle';

/**
 * Insiden 2026-12-01 (A-004): penutupan koneksi SSE oleh klien bukan error
 * server. Helper ini adalah seam tunggal yang dipakai ketiga endpoint SSE.
 */
describe('sse-lifecycle: cleanup SSE idempoten & aman', () => {
  it('menghentikan heartbeat, melepas subscription, menutup socket, lalu idempoten', () => {
    const clearSpy = vi.spyOn(global, 'clearInterval');
    const heartbeat = setInterval(() => {}, 10_000);
    const unsubscribe = vi.fn();
    const end = vi.fn();
    const onClose = vi.fn();

    const cleanup = createSseCleanup({
      raw: { writableEnded: false, destroyed: false, end },
      heartbeat,
      unsubscribe,
      onClose,
    });

    cleanup();

    expect(clearSpy).toHaveBeenCalledWith(heartbeat);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);

    cleanup();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);

    clearSpy.mockRestore();
  });

  it('TIDAK memanggil end() pada socket yang sudah ditutup/dihancurkan klien', () => {
    const end = vi.fn();
    const cleanup = createSseCleanup({
      raw: { writableEnded: true, destroyed: false, end },
    });
    cleanup();
    expect(end).not.toHaveBeenCalled();

    const end2 = vi.fn();
    const cleanup2 = createSseCleanup({
      raw: { writableEnded: false, destroyed: true, end: end2 },
    });
    cleanup2();
    expect(end2).not.toHaveBeenCalled();
  });

  it('tidak melempar bila unsubscribe/end/callback gagal', () => {
    const cleanup = createSseCleanup({
      raw: {
        writableEnded: false,
        destroyed: false,
        end: () => {
          throw new Error('ECONNRESET');
        },
      },
      unsubscribe: () => {
        throw new Error('hub down');
      },
      onClose: () => {
        throw new Error('callback error');
      },
    });

    expect(() => cleanup()).not.toThrow();
  });
});
