import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  reportClientError,
  flushClientErrors,
  installGlobalErrorReporter,
  configureClientErrorReporterForTest,
  resetClientErrorReporterForTest,
} from '../../packages/admin-dashboard/src/services/clientErrorReporter';

describe('Fase 5 — clientErrorReporter (scrubbing, cooldown, batching, routing)', () => {
  const listeners: Record<string, Array<(ev: any) => void>> = {};
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetClientErrorReporterForTest();
    configureClientErrorReporterForTest({ forceEnable: true });
    for (const k of Object.keys(listeners)) delete listeners[k];

    fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('window', {
      location: { pathname: '/admin/reservations' },
      addEventListener: (ev: string, cb: (e: any) => void) => {
        (listeners[ev] ||= []).push(cb);
      },
    });
  });

  afterEach(() => {
    resetClientErrorReporterForTest();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('melakukan scrubbing Bearer token, api_key, secret, dan nomor HP sebelum dikirim ke /api/admin/client-errors', async () => {
    reportClientError(
      new Error('Fetch failed Bearer eyJhbGciOiJIUzI1NiJ9.secret token=my-top-secret phone 081234567890'),
      'Reservations.load'
    );
    flushClientErrors(false);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/admin/client-errors');
    const body = JSON.parse(init.body);
    expect(body.errors).toHaveLength(1);
    const msg = body.errors[0].message as string;
    expect(msg).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(msg).not.toContain('my-top-secret');
    expect(msg).not.toContain('081234567890');
    expect(msg).toContain('Bearer [REDACTED]');
    expect(msg).toContain('token=[REDACTED]');
    expect(msg).toContain('[PHONE]');
    expect(body.errors[0].scope).toBe('Reservations.load');
  });

  it('mengarahkan route /admin/staff ke /api/staff/client-errors dan menduplikasi error identik dalam cooldown 30 detik', () => {
    vi.stubGlobal('window', {
      location: { pathname: '/admin/staff/today' },
      addEventListener: () => {},
    });

    reportClientError(new Error('Same network glitch'), 'StaffToday.poll');
    reportClientError(new Error('Same network glitch'), 'StaffToday.poll');
    reportClientError(new Error('Same network glitch'), 'StaffToday.poll');
    reportClientError(new Error('Different glitch'), 'StaffToday.poll');
    flushClientErrors(true);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/staff/client-errors');
    expect(init.keepalive).toBe(true);
    const body = JSON.parse(init.body);
    expect(body.errors).toHaveLength(2);
  });

  it('installGlobalErrorReporter menangkap window error, unhandledrejection, dan flush saat pagehide', () => {
    installGlobalErrorReporter();
    expect(listeners.error).toHaveLength(1);
    expect(listeners.unhandledrejection).toHaveLength(1);
    expect(listeners.pagehide).toHaveLength(1);

    listeners.error[0]({
      message: 'ReferenceError: boom',
      filename: 'app.js',
      lineno: 42,
      error: new Error('ReferenceError: boom'),
    });
    listeners.unhandledrejection[0]({
      reason: new Error('Unhandled API timeout'),
    });
    listeners.pagehide[0]({});

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.errors).toHaveLength(2);
    expect(body.errors[0].kind).toBe('window.error');
    expect(body.errors[1].kind).toBe('unhandledrejection');
  });

  it('tidak mengirim apa pun ketika test guard aktif (default di NODE_ENV=test)', () => {
    configureClientErrorReporterForTest({ forceEnable: false });
    reportClientError(new Error('Should be suppressed in test env'), 'TestScope');
    flushClientErrors(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
