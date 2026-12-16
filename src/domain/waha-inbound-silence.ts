/**
 * waha-inbound-silence.ts — evaluator murni untuk alarm "pesan masuk berhenti".
 *
 * Insiden 2026-12-01: sesi WAHA berstatus WORKING dan outbound tetap jalan,
 * tetapi inbound berhenti ±7 jam tanpa notifikasi. Aturan ini hanya menyalakan
 * alarm ketika:
 *  - sesi WORKING,
 *  - ada baseline inbound,
 *  - masih dalam jam operasional (bila dikonfigurasi tenant),
 *  - ADA aktivitas outbound terbaru (artinya sistem/klinik sedang aktif), dan
 *  - inbound sudah sunyi melewati ambang.
 *
 * Dengan begitu, malam hari / hari tutup / sesi mati tidak memicu alarm palsu.
 */

export interface OperationalHoursLike {
  startHourWib?: number | null;
  endHourWib?: number | null;
}

export interface InboundSilenceInput {
  nowMs: number;
  lastInboundAtMs: number | null;
  lastOutboundAtMs: number | null;
  sessionStatus: string;
  thresholdMinutes: number;
  operationalHours?: OperationalHoursLike | null;
  /** Jendela aktivitas outbound yang dianggap "sistem sedang dipakai" (default 60 menit). */
  outboundActivityWindowMinutes?: number;
  /** Offset WIB dalam jam (default 7). */
  wibOffsetHours?: number;
}

export type InboundSilenceReason =
  | 'session_not_working'
  | 'no_inbound_baseline'
  | 'outside_operational_hours'
  | 'no_outbound_activity'
  | 'outbound_idle'
  | 'below_threshold'
  | 'inbound_silent_while_active';

export interface InboundSilenceDecision {
  shouldAlert: boolean;
  reason: InboundSilenceReason;
  minutesSinceInbound: number | null;
}

const MINUTE_MS = 60_000;

export function isWithinOperationalHours(
  nowMs: number,
  hours?: OperationalHoursLike | null,
  wibOffsetHours = 7
): boolean {
  if (!hours) return true;
  const start = hours.startHourWib;
  const end = hours.endHourWib;
  if (
    typeof start !== 'number' ||
    !Number.isFinite(start) ||
    typeof end !== 'number' ||
    !Number.isFinite(end)
  ) {
    return true;
  }

  const wibHour = new Date(nowMs + wibOffsetHours * 60 * MINUTE_MS).getUTCHours();
  if (start === end) return true; // dianggap 24 jam
  if (start < end) return wibHour >= start && wibHour < end;
  return wibHour >= start || wibHour < end; // jam operasional melewati tengah malam
}

export function evaluateInboundSilence(input: InboundSilenceInput): InboundSilenceDecision {
  const {
    nowMs,
    lastInboundAtMs,
    lastOutboundAtMs,
    sessionStatus,
    thresholdMinutes,
  } = input;
  const outboundWindow = input.outboundActivityWindowMinutes ?? 60;

  if (sessionStatus !== 'WORKING') {
    return { shouldAlert: false, reason: 'session_not_working', minutesSinceInbound: null };
  }
  if (lastInboundAtMs == null) {
    return { shouldAlert: false, reason: 'no_inbound_baseline', minutesSinceInbound: null };
  }

  const minutesSinceInbound = (nowMs - lastInboundAtMs) / MINUTE_MS;

  if (!isWithinOperationalHours(nowMs, input.operationalHours, input.wibOffsetHours)) {
    return { shouldAlert: false, reason: 'outside_operational_hours', minutesSinceInbound };
  }
  if (lastOutboundAtMs == null) {
    return { shouldAlert: false, reason: 'no_outbound_activity', minutesSinceInbound };
  }

  const minutesSinceOutbound = (nowMs - lastOutboundAtMs) / MINUTE_MS;
  if (minutesSinceOutbound > outboundWindow) {
    return { shouldAlert: false, reason: 'outbound_idle', minutesSinceInbound };
  }
  if (minutesSinceInbound < thresholdMinutes) {
    return { shouldAlert: false, reason: 'below_threshold', minutesSinceInbound };
  }

  return { shouldAlert: true, reason: 'inbound_silent_while_active', minutesSinceInbound };
}
