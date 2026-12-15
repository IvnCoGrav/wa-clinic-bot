import { describe, it, expect } from 'vitest';
import { classifySendFailure } from '../../src/integrations/whatsapp/send-failure';

describe('classifySendFailure', () => {
  it('500 -> PROVIDER_DOWN (retryable)', () => {
    const r = classifySendFailure({ provider: 'WABA', httpStatus: 500, code: '500', message: 'Internal Server Error' });
    expect(r.kind).toBe('PROVIDER_DOWN');
    expect(r.retryable).toBe(true);
    expect(r.httpStatus).toBe(500);
  });

  it('503 -> PROVIDER_DOWN (retryable)', () => {
    const r = classifySendFailure({ provider: 'WAHA', httpStatus: 503, message: 'Service Unavailable' });
    expect(r.kind).toBe('PROVIDER_DOWN');
    expect(r.retryable).toBe(true);
  });

  it('timeout tanpa status -> PROVIDER_DOWN (retryable)', () => {
    const r = classifySendFailure({ provider: 'WABA', message: 'timeout of 10000ms exceeded', code: 'ECONNABORTED' });
    expect(r.kind).toBe('PROVIDER_DOWN');
    expect(r.retryable).toBe(true);
    expect(r.httpStatus).toBeUndefined();
  });

  it('ECONNREFUSED tanpa status -> PROVIDER_DOWN (retryable)', () => {
    const r = classifySendFailure({ provider: 'WAHA', code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 127.0.0.1:3000' });
    expect(r.kind).toBe('PROVIDER_DOWN');
    expect(r.retryable).toBe(true);
  });

  it('429 -> RATE_LIMIT (retryable)', () => {
    const r = classifySendFailure({ provider: 'WABA', httpStatus: 429, code: '130429', message: 'Rate limit hit' });
    expect(r.kind).toBe('RATE_LIMIT');
    expect(r.retryable).toBe(true);
  });

  it('130429 (Meta rate limit) -> RATE_LIMIT (retryable)', () => {
    const r = classifySendFailure({ provider: 'WABA', code: '130429', message: 'Rate limit hit' });
    expect(r.kind).toBe('RATE_LIMIT');
    expect(r.retryable).toBe(true);
  });

  it('131026 -> RECIPIENT_INVALID (tidak retryable)', () => {
    const r = classifySendFailure({ provider: 'WABA', code: '131026', message: 'Message undeliverable', httpStatus: 400 });
    expect(r.kind).toBe('RECIPIENT_INVALID');
    expect(r.retryable).toBe(false);
  });

  it('131047 -> CONTENT_REJECTED (tidak retryable)', () => {
    const r = classifySendFailure({ provider: 'WABA', code: '131047', message: 'Re-engagement message', httpStatus: 400 });
    expect(r.kind).toBe('CONTENT_REJECTED');
    expect(r.retryable).toBe(false);
  });

  it('400 validasi generik -> tidak retryable', () => {
    const r = classifySendFailure({ provider: 'WABA', httpStatus: 400, code: '100', message: 'Invalid parameter' });
    expect(r.kind).not.toBe('RATE_LIMIT');
    expect(r.kind).not.toBe('PROVIDER_DOWN');
    expect(r.retryable).toBe(false);
  });

  it('WAHA_INTERNAL_CUTOFF -> CUTOFF (tidak retryable)', () => {
    const r = classifySendFailure({ provider: 'WAHA', code: 'WAHA_INTERNAL_CUTOFF', message: 'Cut-off aktif' });
    expect(r.kind).toBe('CUTOFF');
    expect(r.retryable).toBe(false);
  });

  it('WABA_INTERNAL_CUTOFF -> CUTOFF (tidak retryable)', () => {
    const r = classifySendFailure({ provider: 'WABA', code: 'WABA_INTERNAL_CUTOFF', message: 'Cut-off aktif' });
    expect(r.kind).toBe('CUTOFF');
    expect(r.retryable).toBe(false);
  });

  it('kode tak dikenal tanpa status -> PROVIDER_DOWN (fail-safe)', () => {
    const r = classifySendFailure({ provider: 'WAHA', code: 'SOMETHING_WEIRD', message: 'misterius' });
    expect(r.kind).toBe('PROVIDER_DOWN');
    expect(r.retryable).toBe(true);
  });

  it('Phase 10 N-6 WAHA 422 -> PROVIDER_DOWN (retryable, sesi/engine)', () => {
    const r = classifySendFailure({ provider: 'WAHA', httpStatus: 422, message: 'unprocessable' });
    expect(r.kind).toBe('PROVIDER_DOWN');
    expect(r.retryable).toBe(true);
  });

  it('Phase 10 N-6 WABA 422 -> CONTENT_REJECTED (tidak retryable)', () => {
    const r = classifySendFailure({ provider: 'WABA', httpStatus: 422, message: 'unprocessable' });
    expect(r.kind).toBe('CONTENT_REJECTED');
    expect(r.retryable).toBe(false);
  });

  it('Phase 10 N-6 WAHA 404 -> RECIPIENT_INVALID', () => {
    const r = classifySendFailure({ provider: 'WAHA', httpStatus: 404, message: 'chat not found' });
    expect(r.kind).toBe('RECIPIENT_INVALID');
    expect(r.retryable).toBe(false);
  });

  it('Phase 10 N-6 WABA 404 -> UNKNOWN (kemungkinan salah konfigurasi phone_number_id)', () => {
    const r = classifySendFailure({ provider: 'WABA', httpStatus: 404, message: 'not found' });
    expect(r.kind).toBe('UNKNOWN');
    expect(r.retryable).toBe(false);
  });

  it('Phase 10 N-6 400 -> CONTENT_REJECTED untuk WAHA dan WABA; 401/403 -> UNKNOWN keduanya', () => {
    expect(classifySendFailure({ provider: 'WAHA', httpStatus: 400, message: 'bad' }).kind).toBe('CONTENT_REJECTED');
    expect(classifySendFailure({ provider: 'WABA', httpStatus: 400, message: 'bad' }).kind).toBe('CONTENT_REJECTED');
    expect(classifySendFailure({ provider: 'WAHA', httpStatus: 401, message: 'unauthorized' }).kind).toBe('UNKNOWN');
    expect(classifySendFailure({ provider: 'WABA', httpStatus: 403, message: 'forbidden' }).kind).toBe('UNKNOWN');
    expect(classifySendFailure({ provider: 'WABA', httpStatus: 403, message: 'forbidden' }).retryable).toBe(false);
  });

  it('ETIMEDOUT tanpa status -> PROVIDER_DOWN (retryable)', () => {
    const r = classifySendFailure({ provider: 'WABA', code: 'ETIMEDOUT', message: 'connect ETIMEDOUT' });
    expect(r.kind).toBe('PROVIDER_DOWN');
    expect(r.retryable).toBe(true);
  });
});
