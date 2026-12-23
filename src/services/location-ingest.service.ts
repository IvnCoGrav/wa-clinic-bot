import { DEFAULT_TENANT_ID } from '../config/tenant';
import { type GpsCandidate, pickGpsTier } from '../domain/gps-tier';
import { distanceMeters, hasValidCoords, SAME_PLACE_TOLERANCE_M } from '../domain/location-adequacy';
import { logBestEffortError } from '../utils/safe-catch';
import { maskPhoneNumber } from '../utils/pii-masker';
import { LocationSource } from '@prisma/client';

export type { GpsCandidate };
export { pickGpsTier };

const COORD_EPSILON = 1e-6;

export type IngestResult = { status: 'saved' | 'skipped' | 'error'; reason: string };

/** Provenance pin yang disimpan ke `preferences.location_pin_source`. */
export type PinEvidenceKind =
  | 'url_coords'
  | 'geo_coords'
  | 'pin_text'
  | 'whatsapp_pin'
  | 'live_location'
  | 'history_pin';

/**
 * Hasil resolusi wilayah/jarak yang SUDAH dihitung pemanggil (mis. calculate_delivery V3).
 * Bila diberikan, core DILARANG memanggil geocoding/delivery lagi.
 */
export interface PrecomputedPinDetails {
  kelurahan?: string;
  kecamatan?: string;
  kota?: string;
  zipcode?: string;
  distanceKm?: number;
  ongkir?: number;
  isOutOfCoverage?: boolean;
  isEstimatedCentroid?: boolean;
  labelSource?: 'boundary' | 'centroid' | 'user_stated' | 'manual_staff';
}

export interface PersistResolvedPinParams {
  customerId: string;
  tenantId?: string;
  lat: number;
  lng: number;
  kind: PinEvidenceKind;
  isLive?: boolean;
  accuracyM?: number | null;
  rawAddress?: string;
  rawLandmark?: string;
  precomputed?: PrecomputedPinDetails;
  markShareSent?: boolean;
  source?: 'live' | 'history' | 'webhook' | 'chat_v3';
  /** Disimpan di kontrak untuk guard timestamp history (Fase 6D); belum digating di 6C. */
  messageTimestamp?: string | Date;
}

interface PersistResolvedPinCoreParams {
  customer: any;
  tenantId: string;
  lat: number;
  lng: number;
  kind: PinEvidenceKind;
  isLive?: boolean;
  accuracyM?: number | null;
  rawAddress?: string;
  rawLandmark?: string;
  precomputed?: PrecomputedPinDetails;
  markShareSent: boolean;
  source: 'live' | 'history' | 'webhook' | 'chat_v3';
}

/** Validasi koordinat tunggal (dipakai ingestGpsPin & persistResolvedPin). */
function isValidPinCoords(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    !(lat === 0 && lng === 0) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180
  );
}

/**
 * Log terstruktur hasil ingest GPS untuk SEMUA outcome (saved/skipped/error).
 * Skip TIDAK BOLEH senyap: alasan (not_gps_pin, already_current, dst.) wajib terlihat.
 */
export function logLocationIngestResult(
  result: IngestResult,
  phone: string | null | undefined,
  statusCtx: string
): void {
  console.log(
    JSON.stringify({
      event: 'LOCATION_INGEST_RESULT',
      status: result.status,
      reason: result.reason,
      phoneMasked: maskPhoneNumber(phone),
      status_ctx: statusCtx,
      timestamp: new Date().toISOString(),
    })
  );
}

/**
 * Error choke point di luar ingestGpsPin (mis. customer lookup melempar).
 * WAJIB console.error terlihat, BUKAN logBestEffortError yang tersuppresi.
 */
export function logLocationIngestThrown(
  err: unknown,
  phone: string | null | undefined,
  statusCtx: string
): void {
  console.error(
    JSON.stringify({
      event: 'LOCATION_INGEST_THROWN',
      phoneMasked: maskPhoneNumber(phone),
      status_ctx: statusCtx,
      error: err instanceof Error ? err.message : String(err),
      timestamp: new Date().toISOString(),
    })
  );
}

/** Outbound pin (dari HP staf/admin) tidak di-ingest otomatis; catat agar perilakunya terlihat. */
export function logOutboundLocationNotIngested(
  messageType: string,
  phone: string | null | undefined
): void {
  console.log(
    JSON.stringify({
      event: 'OUTBOUND_LOCATION_NOT_INGESTED',
      phoneMasked: maskPhoneNumber(phone),
      messageType,
      status_ctx: 'webhook_outbound',
      timestamp: new Date().toISOString(),
    })
  );
}

/** Audit persisten gagal saat mencatat kegagalan ingest lokasi (tidak boleh tersuppresi). */
function logLocationIngestAuditFailed(err: unknown, customerId?: string): void {
  console.error(
    JSON.stringify({
      event: 'LOCATION_INGEST_AUDIT_FAILED',
      customerId,
      error: err instanceof Error ? err.message : String(err),
      timestamp: new Date().toISOString(),
    })
  );
}

/**
 * Satu-satunya penyusun `incomingMessage.location` untuk choke point GPS.
 * Dipakai webhook WAHA & WABA (anti duplikasi + menjaga route tetap ramping).
 */
export function buildPinIncomingMessage(loc: {
  latitude: number | string | null | undefined;
  longitude: number | string | null | undefined;
  address?: string | null;
  name?: string | null;
  isLive?: boolean;
  accuracyM?: number | null;
}): {
  type: 'location' | 'live_location';
  location: { latitude: number; longitude: number; isLive?: boolean; accuracyM?: number; address?: string; name?: string };
} {
  const address = typeof loc.address === 'string' && loc.address.trim() ? loc.address.trim() : undefined;
  const name = typeof loc.name === 'string' && loc.name.trim() ? loc.name.trim() : undefined;
  const lat = Number(loc.latitude);
  const lng = Number(loc.longitude);
  const isLive = loc.isLive === true;
  const acc = typeof loc.accuracyM === 'number' && Number.isFinite(loc.accuracyM) ? loc.accuracyM : undefined;
  return {
    type: isLive ? 'live_location' : 'location',
    location: {
      latitude: lat,
      longitude: lng,
      ...(isLive ? { isLive: true } : {}),
      ...(acc !== undefined ? { accuracyM: acc } : {}),
      ...(address ? { address } : {}),
      ...(name ? { name } : {}),
    },
  };
}

/**
 * Pemetaan `parseCanonicalInboundMessage` → kontrak `buildPinIncomingMessage`.
 * Dipisah agar route webhook tetap ramping (bukan God Object) dan aturan
 * live/accuracy/address hidup di satu seam.
 */
export function buildPinIncomingMessageFromCanonical(canonical: {
  type?: string;
  location?: {
    latitude?: number;
    longitude?: number;
    address?: string | null;
    name?: string | null;
    isLive?: boolean;
    accuracyM?: number | null;
  } | null;
}): ReturnType<typeof buildPinIncomingMessage> {
  return buildPinIncomingMessage({
    latitude: canonical?.location?.latitude,
    longitude: canonical?.location?.longitude,
    address: canonical?.location?.address,
    name: canonical?.location?.name,
    isLive: canonical?.type === 'live_location' || canonical?.location?.isLive === true,
    accuracyM: canonical?.location?.accuracyM ?? null,
  });
}

/**
 * Kontrak TUNGGAL untuk semua penulis koordinat GPS pin WhatsApp.
 *
 * Kasus nyata (Bunda Agatha, 25 Sep 2026 13:39:36 UTC — KNOWN_ISSUES #138):
 *   GPS pin masuk saat chat sedang dipegang admin; sinkronisasi GPS hanya ada di
 *   cabang human-handling dan kegagalan `updateCustomerLocation` ditelan console.warn
 *   diam-diam → koordinat basi sampai admin menekan "Refresh & Hitung Ulang".
 *
 * Invarian:
 *   1. GPS pin BARU selalu menimpa koordinat lama (isNativePin), walau
 *      share_location_sent=true (bukan hanya saat refresh).
 *   2. Kegagalan tulis TIDAK pernah diam: audit persisten LOCATION_INGEST_FAILED.
 *   3. Idempoten: koordinat identik + jarak/ongkir + share_location_sent terpenuhi
 *      → skip tanpa memanggil API eksternal (aman untuk retry / choke point ganda).
 */
export class LocationIngestService {
  /**
   * Deteksi GPS pin tidak bergantung pada bentuk payload tunggal:
   * type === 'location'/'live_location' ATAU field location.latitude/longitude terisi.
   */
  public isIncomingGpsPin(incomingMessage: any): boolean {
    if (!incomingMessage) return false;
    const t = incomingMessage.type;
    if (t === 'location' || t === 'live_location') return true;
    const loc = incomingMessage.location;
    return !!loc && loc.latitude != null && loc.longitude != null;
  }

  public async ingestGpsPin(params: {
    customer: any;
    incomingMessage: any;
    tenantId?: string;
    /** Fase 6D: 'history' tidak memanggil markShareLocationSent (D8). Default 'live'. */
    source?: 'live' | 'history' | 'webhook';
    /** Fase 6D (D8): timestamp pesan asal untuk guard history. */
    messageTimestamp?: string | Date;
  }): Promise<IngestResult> {
    const { customer, incomingMessage } = params;
    const tenantId: string = params.tenantId || customer?.tenant_id || DEFAULT_TENANT_ID;

    if (!this.isIncomingGpsPin(incomingMessage)) {
      return { status: 'skipped', reason: 'not_gps_pin' };
    }

    const loc = incomingMessage.location || {};
    const lat = Number(loc.latitude);
    const lng = Number(loc.longitude);
    const rawLandmark = typeof loc.name === 'string' && loc.name.trim() ? loc.name.trim() : undefined;
    const rawAddress = typeof loc.address === 'string' && loc.address.trim() ? loc.address.trim() : undefined;
    if (!isValidPinCoords(lat, lng)) {
      console.warn(
        JSON.stringify({
          event: 'LOCATION_INGEST_INVALID_COORDS',
          phoneMasked: maskPhoneNumber(customer?.phone),
          lat,
          lng,
          timestamp: new Date().toISOString(),
        })
      );
      return { status: 'skipped', reason: 'invalid_coords' };
    }

    // [FASE 6D/D8] History TIDAK BOLEH menimpa pin yang lebih baru. Hanya ingest
    // bila belum ada GPS, atau timestamp pesan history TERBUKTI lebih baru dari pin
    // tersimpan. Fail-closed: timestamp tidak diketahui/invalid → skip.
    if (params.source === 'history') {
      const prefs = (customer?.preferences as any) || {};
      const storedTs = Date.parse(prefs.location_updated_at || '');
      const hasGps = customer?.lat != null && customer?.lng != null;
      const msgTs = params.messageTimestamp ? new Date(params.messageTimestamp).getTime() : NaN;
      if (hasGps && !(Number.isFinite(storedTs) && Number.isFinite(msgTs) && msgTs > storedTs)) {
        const reason =
          Number.isFinite(storedTs) && Number.isFinite(msgTs)
            ? 'history_older_than_current_pin'
            : 'history_timestamp_unknown';
        return { status: 'skipped', reason };
      }
    }

    const isLive = loc.isLive === true || incomingMessage?.type === 'live_location';
    return this.persistResolvedPinCore({
      customer,
      tenantId,
      lat,
      lng,
      kind: isLive ? 'live_location' : 'whatsapp_pin',
      isLive,
      accuracyM: typeof loc.accuracyM === 'number' && Number.isFinite(loc.accuracyM) ? loc.accuracyM : null,
      rawAddress,
      rawLandmark,
      markShareSent: params.source !== 'history',
      source: params.source || 'live',
    });
  }

  /**
   * Seam persist kanonis untuk koordinat yang sudah diresolusi di luar (mis.
   * calculate_delivery V3). Bila `precomputed` terisi, TIDAK ada panggilan
   * geocoding/delivery ulang; provenance pin dicatat di `preferences`.
   */
  public async persistResolvedPin(params: PersistResolvedPinParams): Promise<IngestResult> {
    const tenantId: string = params.tenantId || DEFAULT_TENANT_ID;
    const lat = Number(params.lat);
    const lng = Number(params.lng);
    if (!isValidPinCoords(lat, lng)) {
      return { status: 'skipped', reason: 'invalid_coords' };
    }

    let customer: any = null;
    try {
      const { prisma } = await import('../db/client');
      customer = await prisma.customer.findFirst({ where: { id: params.customerId, tenant_id: tenantId } });
    } catch (dbErr) {
      logBestEffortError('location_ingest.customer_lookup', dbErr);
    }
    if (!customer) {
      try {
        const { customerService } = await import('./customer.service');
        customer = await customerService.getCustomerById(params.customerId, tenantId);
      } catch (memErr) {
        logBestEffortError('location_ingest.customer_lookup_memory', memErr);
      }
    }
    if (!customer) {
      return { status: 'skipped', reason: 'customer_not_found' };
    }

    return this.persistResolvedPinCore({
      customer,
      tenantId,
      lat,
      lng,
      kind: params.kind,
      isLive: params.isLive === true,
      accuracyM: params.accuracyM ?? null,
      rawAddress: params.rawAddress,
      rawLandmark: params.rawLandmark,
      precomputed: params.precomputed,
      markShareSent: params.markShareSent === true,
      source: params.source || 'live',
    });
  }

  private async persistResolvedPinCore(params: PersistResolvedPinCoreParams): Promise<IngestResult> {
    const { customer, tenantId, lat, lng, precomputed } = params;
    const rawAddress =
      typeof params.rawAddress === 'string' && params.rawAddress.trim() ? params.rawAddress.trim() : undefined;
    const rawLandmark =
      typeof params.rawLandmark === 'string' && params.rawLandmark.trim() ? params.rawLandmark.trim() : undefined;

    // F6.3 (A-003): bila pin baru >150m dari titik tersimpan, simpan address_candidate
    // dan jangan timpa alamat/landmark teks kartu utama secara diam-diam.
    const existingCoords = {
      lat: customer?.lat != null ? Number(customer.lat) : null,
      lng: customer?.lng != null ? Number(customer.lng) : null,
    };
    const newCoords = { lat, lng };
    const sameHouse =
      !hasValidCoords(existingCoords) ||
      !hasValidCoords(newCoords) ||
      distanceMeters(existingCoords, newCoords) <= SAME_PLACE_TOLERANCE_M;
    // [FASE 6D/D5-live] Live location = snapshot koordinat: TIDAK boleh menimpa
    // teks alamat/landmark. Kandidat alamat tetap hanya untuk konflik pin jauh.
    const allowAddressWrite = sameHouse && params.isLive !== true;
    const candidateAddress = !sameHouse ? (rawAddress || rawLandmark || null) : null;

    // Idempoten: GPS identik dengan yang sudah tersimpan + jarak/ongkir lengkap +
    // share_location_sent (bila memang diminta ditandai) → tidak perlu API eksternal ulang.
    const existingCandidate = (customer?.preferences as any)?.address_candidate;
    const candidateAlreadyStored =
      !candidateAddress ||
      (existingCandidate && String(existingCandidate.address || '') === String(candidateAddress));
    const shareMarkOk = !params.markShareSent || customer?.share_location_sent === true;
    const alreadyCurrent =
      customer?.lat != null &&
      customer?.lng != null &&
      Math.abs(Number(customer.lat) - lat) < COORD_EPSILON &&
      Math.abs(Number(customer.lng) - lng) < COORD_EPSILON &&
      customer?.distance_km != null &&
      customer?.ongkir != null &&
      shareMarkOk &&
      (!rawLandmark || (customer.preferences as any)?.landmark === rawLandmark || !allowAddressWrite) &&
      (allowAddressWrite ? (!rawAddress || (customer.preferences as any)?.address === rawAddress) : candidateAlreadyStored);
    if (alreadyCurrent) {
      return { status: 'skipped', reason: 'already_current' };
    }

    let phase: 'reverse_geocode' | 'calculate_delivery' | 'update' = precomputed ? 'update' : 'reverse_geocode';
    try {
      const { customerService } = await import('./customer.service');

      let resolved: {
        kelurahan?: string;
        kecamatan?: string;
        kota?: string;
        zipcode?: string;
        isEstimatedCentroid?: boolean;
        labelSource?: 'boundary' | 'centroid' | 'user_stated' | 'manual_staff';
      };
      let delivery: { distanceKm?: number; ongkir?: number; isOutOfCoverage?: boolean };

      if (precomputed) {
        // Precomputed dari pemanggil (calculate_delivery V3) — DILARANG memanggil
        // geocoding/delivery ulang (risiko panggilan API ganda).
        resolved = {
          kelurahan: precomputed.kelurahan,
          kecamatan: precomputed.kecamatan,
          kota: precomputed.kota,
          zipcode: precomputed.zipcode,
          isEstimatedCentroid: precomputed.isEstimatedCentroid === true,
          labelSource: precomputed.labelSource,
        };
        delivery = {
          distanceKm: precomputed.distanceKm,
          ongkir: precomputed.ongkir,
          isOutOfCoverage: precomputed.isOutOfCoverage,
        };
      } else {
        const { geocodingService } = await import('../integrations/google-maps/geocoding');
        const { deliveryService } = await import('./delivery.service');
        const hint = {
          preferredKelurahan: customer?.kelurahan,
          preferredKecamatan: customer?.kecamatan,
          addressTextHint: (customer?.preferences as any)?.address || (customer?.preferences as any)?.full_address || '',
        };
        resolved = await geocodingService.reverseGeocode(lat, lng, hint, tenantId);
        phase = 'calculate_delivery';
        delivery = await deliveryService.calculateDelivery({ lat, lng }, undefined, tenantId);
      }
      phase = 'update';

      // Provenance presisi: precomputed dari evidence GPS → gps_pin; centroid → estimated_area.
      // Jalur webhook (tanpa precomputed) mempertahankan perilaku lama: isNativePin true
      // dan sumber diturunkan customer.service sendiri.
      const preciseEvidence = !!precomputed && precomputed.isEstimatedCentroid !== true;
      const isCentroid = precomputed
        ? precomputed.isEstimatedCentroid === true
        : resolved.isEstimatedCentroid === true;

      await customerService.updateCustomerLocation(
        customer.id,
        {
          address: allowAddressWrite ? rawAddress : undefined,
          landmark: allowAddressWrite ? rawLandmark : undefined,
          kelurahan: resolved.kelurahan,
          kecamatan: resolved.kecamatan,
          kota: resolved.kota,
          lat,
          lng,
          distanceKm: delivery.distanceKm,
          ongkir: delivery.ongkir,
          isOutOfCoverage: delivery.isOutOfCoverage,
          zipcode: resolved.zipcode,
          isNativePin: precomputed ? preciseEvidence : true,
          ...(precomputed
            ? { locationSource: preciseEvidence ? LocationSource.gps_pin : LocationSource.estimated_area }
            : {}),
          isEstimatedCentroid: isCentroid ? true : undefined,
          labelSource: resolved.labelSource,
          // Provenance pin (preferences.location_pin_*) — bukan `location_accuracy_m`
          // (field verifikasi lapangan staf).
          pinMeta: {
            kind: params.kind,
            isLive: params.isLive === true,
            accuracyM: params.accuracyM ?? null,
          },
        },
        tenantId
      );
      if (candidateAddress) {
        try {
          const { prisma } = await import('../db/client');
          const fresh = await prisma.customer.findFirst({
            where: { id: customer.id, tenant_id: tenantId },
            select: { preferences: true },
          });
          const prefs = (fresh?.preferences as any) || {};
          await prisma.customer.updateMany({
            where: { id: customer.id, tenant_id: tenantId },
            data: {
              preferences: {
                ...prefs,
                address_candidate: {
                  address: rawAddress || null,
                  landmark: rawLandmark || null,
                  lat,
                  lng,
                  capturedAt: new Date().toISOString(),
                  reason: 'far_pin_conflict',
                },
              } as any,
            },
          });
        } catch (candErr: any) {
          console.error(
            JSON.stringify({
              event: 'LOCATION_CANDIDATE_SAVE_FAILED',
              customerId: customer?.id,
              phoneMasked: maskPhoneNumber(customer?.phone),
              error: candErr?.message || String(candErr),
              timestamp: new Date().toISOString(),
            })
          );
        }
      }
      if (params.markShareSent) {
        await customerService.markShareLocationSent(customer.id, tenantId);
      }
      const summary =
        delivery.distanceKm != null ? `${delivery.distanceKm}km ongkir ${delivery.ongkir}` : 'precomputed pin';
      console.log(`[LOCATION INGEST] GPS pin saved for ${customer.phone}: ${summary} (${params.kind})`);
      return { status: 'saved', reason: 'gps_pin' };
    } catch (err: any) {
      const msg = err?.message || String(err);
      console.warn(
        `[LOCATION_INGEST_FAILED] ${JSON.stringify({
          customerId: customer?.id,
          phone: customer?.phone,
          lat,
          lng,
          tenantId,
          phase,
          error: msg,
        })}`
      );
      // Sinyal persisten (G2): kegagalan tulis lokasi tidak boleh hilang seperti
      // pada insiden #138 (console.warn saja, log container hangus saat recreate).
      try {
        const { auditService } = await import('./audit.service');
        await auditService.logAdminAction({
          apiKey: 'SYSTEM',
          adminIdentity: 'SYSTEM_LOCATION_INGEST',
          action: 'LOCATION_INGEST_FAILED',
          targetId: customer?.id,
          payload: { error: msg, lat, lng, phone: customer?.phone, phase },
          tenantId,
        } as any).catch((_scErr3) => logLocationIngestAuditFailed(_scErr3, customer?.id));
      } catch (auditErr: any) {
        logLocationIngestAuditFailed(auditErr, customer?.id);
      }
      return { status: 'error', reason: `${phase}_failed: ${msg}` };
    }
  }
}

export const locationIngestService = new LocationIngestService();
