import { describe, it, expect, vi } from 'vitest';
import { createWahaTransport } from '../../src/integrations/whatsapp/transport';
import { WahaGatewayDriver } from '../../src/integrations/whatsapp/waha.driver';
import { classifySendFailure } from '../../src/integrations/whatsapp/send-failure';

// Phase 9 K-1: status HTTP WAHA tidak boleh dibuang di jalur produksi,
// agar 4xx (nomor/sesi/payload salah) tidak terklasifikasi PROVIDER_DOWN.
function fakeWahaClient(detailed: () => Promise<any>): any {
  return {
    sendSeen: vi.fn().mockResolvedValue(true),
    startTyping: vi.fn().mockResolvedValue(true),
    stopTyping: vi.fn().mockResolvedValue(true),
    sendText: vi.fn().mockResolvedValue(true),
    sendTextDetailed: vi.fn(detailed),
  };
}

describe('WAHA send status propagation (Phase 9 K-1)', () => {
  it('createWahaTransport meneruskan httpStatus 400 dari sendTextDetailed', async () => {
    const client = fakeWahaClient(async () => ({ success: false, status: 400, error: 'bad payload' }));
    const transport = createWahaTransport(client);
    const res = await transport.sendText('628123@c.us', 'halo');
    expect(res.success).toBe(false);
    expect((res.error as any)?.httpStatus).toBe(400);
    expect((res.error as any)?.code).toBe('WAHA_SEND_TEXT');
    expect((res.error as any)?.message).toBe('bad payload');
  });

  it('WahaGatewayDriver 404 → RECIPIENT_INVALID + httpStatus 404', async () => {
    const client = fakeWahaClient(async () => ({ success: false, status: 404, error: 'chat not found' }));
    const driver = new WahaGatewayDriver(client);
    const res = await driver.sendTextMessage('628123', 'halo');
    expect(res.success).toBe(false);
    expect((res.error as any)?.kind).toBe('RECIPIENT_INVALID');
    expect((res.error as any)?.httpStatus).toBe(404);
  });

  it('WahaGatewayDriver 503 → PROVIDER_DOWN + retryable', async () => {
    const client = fakeWahaClient(async () => ({ success: false, status: 503, error: 'service unavailable' }));
    const driver = new WahaGatewayDriver(client);
    const res = await driver.sendTextMessage('628123', 'halo');
    expect(res.success).toBe(false);
    expect((res.error as any)?.kind).toBe('PROVIDER_DOWN');
    expect((res.error as any)?.httpStatus).toBe(503);
    expect(classifySendFailure({ provider: 'WAHA', code: 'WAHA_SEND_TEXT', message: 'service unavailable', httpStatus: 503 }).retryable).toBe(true);
  });

  it('WahaGatewayDriver 403 → UNKNOWN + tidak retryable (auth, bukan provider down)', async () => {
    const client = fakeWahaClient(async () => ({ success: false, status: 403, error: 'forbidden' }));
    const driver = new WahaGatewayDriver(client);
    const res = await driver.sendTextMessage('628123', 'halo');
    expect(res.success).toBe(false);
    expect((res.error as any)?.kind).toBe('UNKNOWN');
    expect((res.error as any)?.httpStatus).toBe(403);
    expect(classifySendFailure({ provider: 'WAHA', code: 'WAHA_SEND_TEXT', message: 'forbidden', httpStatus: 403 }).retryable).toBe(false);
  });

  it('WahaGatewayDriver 429 → RATE_LIMIT', async () => {
    const client = fakeWahaClient(async () => ({ success: false, status: 429, error: 'too many requests' }));
    const driver = new WahaGatewayDriver(client);
    const res = await driver.sendTextMessage('628123', 'halo');
    expect(res.success).toBe(false);
    expect((res.error as any)?.kind).toBe('RATE_LIMIT');
    expect((res.error as any)?.httpStatus).toBe(429);
    expect((res.error as any)?.isRateLimit).toBe(true);
  });

  it('classifier 400 → CONTENT_REJECTED, 401 → UNKNOWN (pemetaan 4xx deterministik)', () => {
    expect(classifySendFailure({ provider: 'WAHA', httpStatus: 400, message: 'bad' }).kind).toBe('CONTENT_REJECTED');
    expect(classifySendFailure({ provider: 'WAHA', httpStatus: 401, message: 'unauthorized' }).kind).toBe('UNKNOWN');
    expect(classifySendFailure({ provider: 'WAHA', httpStatus: 401, message: 'unauthorized' }).retryable).toBe(false);
  });

  it('Phase 10 N-6 provider-aware: WAHA 422 PROVIDER_DOWN vs WABA 422 CONTENT_REJECTED', () => {
    expect(classifySendFailure({ provider: 'WAHA', httpStatus: 422, message: 'unprocessable' }).kind).toBe('PROVIDER_DOWN');
    expect(classifySendFailure({ provider: 'WAHA', httpStatus: 422, message: 'unprocessable' }).retryable).toBe(true);
    expect(classifySendFailure({ provider: 'WABA', httpStatus: 422, message: 'unprocessable' }).kind).toBe('CONTENT_REJECTED');
    expect(classifySendFailure({ provider: 'WABA', httpStatus: 422, message: 'unprocessable' }).retryable).toBe(false);
  });

  it('Phase 10 N-6 provider-aware: WAHA 404 RECIPIENT_INVALID vs WABA 404 UNKNOWN', () => {
    expect(classifySendFailure({ provider: 'WAHA', httpStatus: 404, message: 'not found' }).kind).toBe('RECIPIENT_INVALID');
    expect(classifySendFailure({ provider: 'WABA', httpStatus: 404, message: 'not found' }).kind).toBe('UNKNOWN');
    expect(classifySendFailure({ provider: 'WABA', httpStatus: 404, message: 'not found' }).retryable).toBe(false);
  });

  it('WahaGatewayDriver 422 → PROVIDER_DOWN + retryable (WAHA sesi/engine)', async () => {
    const client = fakeWahaClient(async () => ({ success: false, status: 422, error: 'session not working' }));
    const driver = new WahaGatewayDriver(client);
    const res = await driver.sendTextMessage('628123', 'halo');
    expect(res.success).toBe(false);
    expect((res.error as any)?.kind).toBe('PROVIDER_DOWN');
    expect((res.error as any)?.httpStatus).toBe(422);
  });
});
