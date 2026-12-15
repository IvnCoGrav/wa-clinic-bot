export type SendFailureKind =
  | 'PROVIDER_DOWN'
  | 'RATE_LIMIT'
  | 'RECIPIENT_INVALID'
  | 'CONTENT_REJECTED'
  | 'CUTOFF'
  | 'UNKNOWN';

export interface NormalizedSendFailure {
  kind: SendFailureKind;
  code: string;
  message: string;
  httpStatus?: number;
  retryable: boolean; // true hanya untuk PROVIDER_DOWN & RATE_LIMIT
}

const CUTOFF_CODES = new Set(['WAHA_INTERNAL_CUTOFF', 'WABA_INTERNAL_CUTOFF']);
const RATE_LIMIT_CODES = new Set(['130429']);
const RECIPIENT_INVALID_CODES = new Set(['131026']);
const CONTENT_REJECTED_CODES = new Set(['131047']);
const NETWORK_DOWN_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNABORTED']);

function normalizeCode(code?: string | null): string {
  if (typeof code !== 'string') return '';
  return code.trim();
}

function normalizeMessage(message?: string | null): string {
  if (typeof message !== 'string') return '';
  return message.trim();
}

function isTimeoutMessage(message: string): boolean {
  return message.toLowerCase().includes('timeout');
}

function buildResult(
  kind: SendFailureKind,
  input: { code?: string | null; message?: string | null; httpStatus?: number | null },
): NormalizedSendFailure {
  const httpStatus = typeof input.httpStatus === 'number' ? input.httpStatus : undefined;
  const code = normalizeCode(input.code) || (httpStatus ? String(httpStatus) : 'UNKNOWN');
  const message = normalizeMessage(input.message) || 'Unknown send failure';
  return {
    kind,
    code,
    message,
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    retryable: kind === 'PROVIDER_DOWN' || kind === 'RATE_LIMIT',
  };
}

/** Klasifikasi murni — tanpa DB, tanpa regex kalimat bisnis. */
export function classifySendFailure(input: {
  provider: 'WAHA' | 'WABA';
  code?: string | null;
  message?: string | null;
  httpStatus?: number | null;
  isRateLimit?: boolean;
}): NormalizedSendFailure {
  const code = normalizeCode(input.code);
  const message = normalizeMessage(input.message);
  const httpStatus = typeof input.httpStatus === 'number' ? input.httpStatus : undefined;

  // Cut-off internal (bukan gangguan provider, jangan retry/sentuh item).
  if (CUTOFF_CODES.has(code)) {
    return buildResult('CUTOFF', input);
  }

  // Kode Meta spesifik — prioritas di atas flag isRateLimit mentah.
  if (RATE_LIMIT_CODES.has(code)) {
    return buildResult('RATE_LIMIT', input);
  }
  if (RECIPIENT_INVALID_CODES.has(code)) {
    // 131026: undeliverable/recipient invalid, BUKAN rate limit.
    return buildResult('RECIPIENT_INVALID', input);
  }
  if (CONTENT_REJECTED_CODES.has(code)) {
    return buildResult('CONTENT_REJECTED', input);
  }

  // Sinyal jaringan/timeout -> provider down.
  if (NETWORK_DOWN_CODES.has(code) || isTimeoutMessage(message)) {
    return buildResult('PROVIDER_DOWN', input);
  }

  // HTTP status eksplisit.
  if (typeof httpStatus === 'number') {
    if (httpStatus === 429) {
      return buildResult('RATE_LIMIT', input);
    }
    if (httpStatus >= 500) {
      return buildResult('PROVIDER_DOWN', input);
    }
    // Pemetaan 4xx provider-aware deterministik (Phase 10 N-6): makna status
    // yang sama berbeda antara WAHA dan WABA.
    if (httpStatus === 404) {
      // WAHA: chat/JID tidak ditemukan → penerima invalid untuk item ini.
      // WABA: biasanya salah konfigurasi phone_number_id, bukan nomor customer.
      return buildResult(input.provider === 'WAHA' ? 'RECIPIENT_INVALID' : 'UNKNOWN', input);
    }
    if (httpStatus === 422) {
      // WAHA memakai 422 juga untuk masalah sesi/engine → gangguan provider.
      // WABA: payload/template ditolak → konten item yang ditolak.
      return buildResult(input.provider === 'WAHA' ? 'PROVIDER_DOWN' : 'CONTENT_REJECTED', input);
    }
    if (httpStatus === 400) {
      return buildResult('CONTENT_REJECTED', input);
    }
    if (httpStatus === 401 || httpStatus === 403) {
      // Masalah auth/konfigurasi sesi → UNKNOWN: tidak retry, tidak suspend.
      return buildResult('UNKNOWN', input);
    }
    if (httpStatus >= 400 && httpStatus < 500) {
      // 4xx lain = kesalahan permintaan/konten/penerima, tidak retryable.
      return buildResult('UNKNOWN', input);
    }
  }

  // Flag isRateLimit dari driver hanya dipakai bila tidak ada sinyal kode/status yang lebih spesifik.
  if (input.isRateLimit === true) {
    return buildResult('RATE_LIMIT', input);
  }

  // Fail-safe: kode/status tak dikenal dianggap gangguan provider (mengikuti circuit-breaker).
  return buildResult('PROVIDER_DOWN', input);
}
