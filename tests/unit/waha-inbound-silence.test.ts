import { describe, it, expect } from 'vitest';
import {
  evaluateInboundSilence,
  isWithinOperationalHours,
} from '../../src/domain/waha-inbound-silence';

const MINUTE = 60_000;
// 2026-12-01 12:00 WIB (05:00 UTC)
const NOON_WIB = Date.parse('2026-12-01T05:00:00Z');

function baseInput(overrides: Record<string, unknown> = {}) {
  return {
    nowMs: NOON_WIB,
    lastInboundAtMs: NOON_WIB - 120 * MINUTE,
    lastOutboundAtMs: NOON_WIB - 5 * MINUTE,
    sessionStatus: 'WORKING',
    thresholdMinutes: 60,
    operationalHours: { startHourWib: 8, endHourWib: 20 },
    ...overrides,
  };
}

describe('waha-inbound-silence — alarm inbound berhenti', () => {
  it('menyala saat sesi WORKING, jam operasional, outbound aktif, inbound sunyi > ambang', () => {
    const decision = evaluateInboundSilence(baseInput());
    expect(decision.shouldAlert).toBe(true);
    expect(decision.reason).toBe('inbound_silent_while_active');
    expect(decision.minutesSinceInbound).toBe(120);
  });

  it('tidak menyala bila sesi bukan WORKING (ditangani alert disconnect)', () => {
    expect(evaluateInboundSilence(baseInput({ sessionStatus: 'STARTING' })).shouldAlert).toBe(false);
    expect(evaluateInboundSilence(baseInput({ sessionStatus: 'FAILED' })).shouldAlert).toBe(false);
  });

  it('tidak menyala tanpa baseline inbound', () => {
    const decision = evaluateInboundSilence(baseInput({ lastInboundAtMs: null }));
    expect(decision.shouldAlert).toBe(false);
    expect(decision.reason).toBe('no_inbound_baseline');
  });

  it('tidak menyala di luar jam operasional (anti-spam malam)', () => {
    const nightWib = Date.parse('2026-12-01T18:00:00Z'); // 01:00 WIB
    const decision = evaluateInboundSilence(
      baseInput({
        nowMs: nightWib,
        lastInboundAtMs: nightWib - 120 * MINUTE,
        lastOutboundAtMs: nightWib - 5 * MINUTE,
      })
    );
    expect(decision.shouldAlert).toBe(false);
    expect(decision.reason).toBe('outside_operational_hours');
  });

  it('tidak menyala bila outbound juga sudah idle (klinik memang sepi)', () => {
    const decision = evaluateInboundSilence(
      baseInput({ lastOutboundAtMs: NOON_WIB - 90 * MINUTE })
    );
    expect(decision.shouldAlert).toBe(false);
    expect(decision.reason).toBe('outbound_idle');
  });

  it('tidak menyala bila inbound masih di bawah ambang', () => {
    const decision = evaluateInboundSilence(
      baseInput({ lastInboundAtMs: NOON_WIB - 30 * MINUTE })
    );
    expect(decision.shouldAlert).toBe(false);
    expect(decision.reason).toBe('below_threshold');
  });

  it('mendukung jam operasional yang melewati tengah malam', () => {
    const lateWib = Date.parse('2026-12-01T16:00:00Z'); // 23:00 WIB
    expect(
      isWithinOperationalHours(lateWib, { startHourWib: 22, endHourWib: 6 })
    ).toBe(true);
    expect(
      isWithinOperationalHours(lateWib, { startHourWib: 8, endHourWib: 20 })
    ).toBe(false);
  });

  it('tanpa konfigurasi jam operasional dianggap boleh alert', () => {
    expect(isWithinOperationalHours(NOON_WIB, null)).toBe(true);
    expect(isWithinOperationalHours(NOON_WIB, {})).toBe(true);
  });
});
