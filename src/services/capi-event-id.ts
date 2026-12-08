import { buildDeterministicPurchaseEventId } from './capi.helpers';

/**
 * capi-event-id.ts — kontrak kanonis `event_id` server-side Meta CAPI.
 *
 * Satu sumber kebenaran untuk `sendCapiEvent` DAN preview antrean admin.
 * Sebelumnya rumus yang sama hidup di dua tempat (backend + MetaCapiQueue.tsx)
 * dan melenceng: preview memakai format legacy ber-timestamp.
 *
 * Aturan idempotensi:
 * - `eventTime` eksplisit (dari pemanggil/approval) SELALU menang.
 * - Event organik tanpa `eventTime` memakai bucket PER JAM, bukan `created_at`.
 *   Mengikat ke `created_at` akan membuat Contact/InitiateCheckout berulang
 *   memiliki `event_id` identik selamanya → Meta men-dedup dan konversi hilang.
 * - `Lead` boleh memakai `mql_triggered_at` sebagai anchor karena satu lead
 *   adalah satu sinyal; retry approval tetap memakai `eventTime` eksplisit.
 */

const BROWSER_DEDUP_EVENTS = new Set([
  'AddToCart',
  'Lead',
  'InitiateCheckout',
  'Contact',
  'ViewContent',
  'CompleteRegistration',
  'Search',
  'StartTrial',
  'Subscribe',
  'CustomizeProduct',
]);

export interface ServerEventIdParams {
  eventName: string;
  tenantId?: string;
  customerId?: string;
  trackingCode?: string | null;
  ctwaClid?: string | null;
  reservationId?: string | null;
  /** Waktu konversi eksplisit (detik). */
  eventTimeSec?: number;
  /** Anchor konversi turunan (detik), mis. adClick.createdAt / customer.created_at. */
  anchorSec?: number;
  /** Anchor khusus Lead (detik), mis. mql_triggered_at. */
  leadAnchorSec?: number;
  /** event_id yang dipaksa pemanggil (approval/resend). */
  customEventId?: string;
  /** event_id eksplisit generik. */
  explicitEventId?: string;
  /** Waktu sekarang (detik), injectable untuk tes deterministik. */
  nowSec?: number;
}

export function buildServerEventId(params: ServerEventIdParams): string {
  const {
    eventName,
    tenantId,
    reservationId,
    eventTimeSec,
    anchorSec,
    leadAnchorSec,
    customEventId,
    explicitEventId,
  } = params;

  if (customEventId) return customEventId;
  if (explicitEventId) return explicitEventId;

  const customerId = params.customerId || 'anon';
  const trackingCode = params.trackingCode || null;
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);

  if (eventName === 'Purchase') {
    // Kontrak baru: satu kunci bisnis imutabel = satu event_id.
    if (reservationId) {
      return buildDeterministicPurchaseEventId(tenantId, reservationId);
    }
    // Tanpa reservasi: ikat ke anchor WAKTU KONVERSI, bukan waktu kirim.
    const anchor = eventTimeSec ?? anchorSec ?? nowSec;
    return `${trackingCode || 'org'}_pur_${customerId}_${anchor}`;
  }

  if (eventName === 'PageView') {
    // PageView: pertahankan eventID browser murni untuk deduplikasi Pixel ↔ CAPI.
    return trackingCode || `pv_${customerId}_${nowSec}`;
  }

  if (trackingCode) {
    // Event dengan counterpart browser WAJIB memakai trackingCode murni.
    if (BROWSER_DEDUP_EVENTS.has(eventName)) return trackingCode;
    const suffix = `_${eventName.toLowerCase()}`;
    return trackingCode.endsWith(suffix) ? trackingCode : `${trackingCode}${suffix}`;
  }

  if (params.ctwaClid) {
    // CTWA native tanpa promo code: stabil satu perjalanan.
    return `ctwa_${params.ctwaClid.slice(0, 20)}_${customerId}_${eventName.toLowerCase()}`;
  }

  // Organik: bucket per jam agar retry dalam jam yang sama tetap idempoten,
  // tetapi event pada jam berbeda tidak saling menimpa.
  const anchor = eventTimeSec
    ?? (eventName === 'Lead' ? leadAnchorSec : undefined)
    ?? nowSec;
  const hourBucket = Math.floor(anchor / 3600);
  return `org_${customerId}_${eventName.toLowerCase()}_${hourBucket}`;
}
