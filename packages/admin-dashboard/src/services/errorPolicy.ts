import { toast } from '../lib/toastBridge';
import { reportClientError } from './clientErrorReporter';

/**
 * Kontrak error dashboard (T-1.4).
 *
 * Sebelum ini, kegagalan ditangkap dengan `catch {}` di ~150 tempat: ada yang
 * memang boleh diabaikan, ada yang seharusnya memberi tahu staf. Tiga pembungkus
 * ini membuat pilihan itu eksplisit, sehingga tidak ada lagi kegagalan yang
 * hilang tanpa keputusan.
 */

/** Kegagalan opsional: tidak mengganggu pengguna, dicatat ke console & reporter backend. */
export function fireAndForget(p: Promise<unknown>, label: string): void {
  void p.catch((e) => {
    console.debug(`[opsional] ${label}`, e);
    reportClientError(e, `fireAndForget:${label}`);
  });
}

/** Kegagalan opsional dengan satu percobaan ulang senyap, lalu lapor bila tetap gagal. */
export function retrySilently<T>(fn: () => Promise<T>, label: string, retries = 1): Promise<T | null> {
  const attempt = (n: number): Promise<T | null> =>
    fn().catch((e) => {
      if (n > 0) return attempt(n - 1);
      console.debug(`[dilewati] ${label}`, e);
      reportClientError(e, `retrySilently:${label}`);
      return null;
    });
  return attempt(retries);
}

/** Kegagalan wajib terlihat: pengguna harus tahu dan bisa mencoba lagi. */
export async function mustSucceed<T>(fn: () => Promise<T>, label: string): Promise<T> {
  try {
    return await fn();
  } catch (e: any) {
    reportClientError(e, `mustSucceed:${label}`);
    toast(`${label} gagal: ${e?.message || 'coba lagi'}`, 'error');
    throw e;
  }
}
