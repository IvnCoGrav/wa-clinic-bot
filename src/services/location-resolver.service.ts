import { resolveGoogleMapsUrl } from '../utils/google-maps-url-resolver';
import { extractLocationEvidence, type LocationEvidenceItem } from '../domain/location-evidence';
import { geocodingService } from '../integrations/google-maps/geocoding';
import type { NearestSubdistrictHint } from '../utils/gazetteer';
import { deliveryService } from './delivery.service';
import { customerService } from './customer.service';

// Re-export for convenience
export { extractGoogleMapsUrls } from '../utils/google-maps-url-resolver';

export interface ResolveLocationResult {
  success: boolean;
  source?: 'url_coords' | 'url_text_geocoded' | 'db_coords' | 'geocoding' | 'geo_coords' | 'pin_coords';
  sourceLabel?: string;
  lat?: number;
  lng?: number;
  kelurahan?: string;
  kecamatan?: string;
  kota?: string;
  distanceKm?: number;
  ongkir?: number;
  isOutOfCoverage?: boolean;
  zipcode?: string;
  formattedAddress?: string;
  addressQueryUsed?: string;
  error?: string;
}

/**
 * Resolusi koordinat → wilayah + jarak/ongkir. Satu tempat untuk
 * reverseGeocode + calculateDelivery agar tidak diduplikasi per sumber bukti.
 */
async function resolveCoordsToLocation(
  lat: number,
  lng: number,
  tenantId: string,
  hint?: NearestSubdistrictHint
): Promise<Pick<ResolveLocationResult, 'lat' | 'lng' | 'kelurahan' | 'kecamatan' | 'kota' | 'distanceKm' | 'ongkir' | 'isOutOfCoverage' | 'zipcode' | 'formattedAddress'>> {
  const geo = await geocodingService.reverseGeocode(lat, lng, hint, tenantId);
  const delivery = await deliveryService.calculateDelivery({ lat, lng }, undefined, tenantId);
  return {
    lat,
    lng,
    kelurahan: geo.kelurahan,
    kecamatan: geo.kecamatan,
    kota: geo.kota,
    distanceKm: delivery.distanceKm,
    ongkir: delivery.ongkir,
    isOutOfCoverage: delivery.isOutOfCoverage,
    zipcode: geo.zipcode,
    formattedAddress: geo.formattedAddress,
  };
}

/**
 * Shared helper: resolve Google Maps shortlink/URL with transparent geocode fallback.
 * - Murni resolver: tidak memutuskan provenance pin GPS.
 * - Pintu masuk call-site: refreshCustomerLocationAndOngkir, human enrichment,
 *   reservation lifecycle, dan calculate_delivery V3 (via seam bukti lokasi).
 * - Kembalikan `source` eksplisit agar tier/lock tidak korup.
 */
export async function resolveLocationFromUrl(
  url: string,
  tenantId: string = 'default-tenant',
  hint?: NearestSubdistrictHint
): Promise<ResolveLocationResult> {
  try {
    const resolved = await resolveGoogleMapsUrl(url);

    // Kasus 1: URL sudah bawa koordinat presisi
    if (resolved.success && resolved.lat != null && resolved.lng != null) {
      const base = await resolveCoordsToLocation(resolved.lat, resolved.lng, tenantId, hint);
      return {
        success: true,
        source: 'url_coords',
        sourceLabel: '📍 Shareloc Google Maps (URL)',
        ...base,
      };
    }

    // Kasus 2: URL bawa teks tempat (?q=...) → geocode teks transparan
    if (resolved.addressQuery) {
      const geo = await geocodingService.geocodeText(resolved.addressQuery, tenantId);
      if (geo.isPrecise && geo.lat != null && geo.lng != null) {
        const delivery = await deliveryService.calculateDelivery(
          { lat: geo.lat, lng: geo.lng },
          undefined,
          tenantId
        );
        return {
          success: true,
          source: 'url_text_geocoded',
          sourceLabel: '📍 Shareloc Google Maps (Teks → Geocode)',
          lat: geo.lat,
          lng: geo.lng,
          kelurahan: geo.kelurahan,
          kecamatan: geo.kecamatan,
          kota: geo.kota,
          distanceKm: delivery.distanceKm,
          ongkir: delivery.ongkir,
          isOutOfCoverage: delivery.isOutOfCoverage,
          zipcode: geo.zipcode,
          formattedAddress: geo.formattedAddress,
          addressQueryUsed: resolved.addressQuery,
        };
      }
      return { success: false, error: `Geocode teks dari URL tidak presisi: ${resolved.addressQuery}`, addressQueryUsed: resolved.addressQuery };
    }

    return { success: false, error: 'URL tidak mengandung koordinat atau teks tempat yang valid' };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Gagal resolve URL Google Maps' };
  }
}

/**
 * Resolve satu item bukti lokasi (maps URL / geo: URI / pin teks) menjadi
 * wilayah + jarak/ongkir. `maps_url` memakai perilaku lama `resolveLocationFromUrl`;
 * `geo_uri` & `pin_coords` memakai koordinatnya langsung (tanpa jaringan).
 */
export async function resolveLocationFromEvidence(
  item: LocationEvidenceItem,
  tenantId: string = 'default-tenant',
  hint?: NearestSubdistrictHint
): Promise<ResolveLocationResult> {
  try {
    if (item.kind === 'maps_url') {
      return await resolveLocationFromUrl(item.url || item.raw, tenantId, hint);
    }
    if (item.lat == null || item.lng == null) {
      return { success: false, error: `Bukti lokasi ${item.kind} tidak memuat koordinat` };
    }
    const base = await resolveCoordsToLocation(item.lat, item.lng, tenantId, hint);
    if (item.kind === 'geo_uri') {
      return { success: true, source: 'geo_coords', sourceLabel: '📍 Shareloc geo URI', ...base };
    }
    return { success: true, source: 'pin_coords', sourceLabel: '📍 Shareloc Pin Teks', ...base };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Gagal resolve bukti lokasi' };
  }
}

/**
 * Coba setiap bukti lokasi di teks secara berurutan sampai satu berhasil.
 * Satu-satunya pintu masuk untuk call-site yang butuh "bukti lokasi apa pun".
 */
export async function resolveFirstLocationEvidenceInText(
  text: string,
  tenantId: string,
  hint?: NearestSubdistrictHint
): Promise<ResolveLocationResult | null> {
  for (const item of extractLocationEvidence(text)) {
    const res = await resolveLocationFromEvidence(item, tenantId, hint);
    if (res.success) return res;
  }
  return null;
}

/**
 * Extract first valid Google Maps URL from text and resolve location.
 * Returns null if no valid URL found.
 * Dipertahankan sebagai wrapper backward-compatible (hanya maps URL) di atas
 * seam bukti lokasi; call-site baru memakai `resolveFirstLocationEvidenceInText`.
 */
export async function resolveFirstMapsUrlInText(
  text: string,
  tenantId: string
): Promise<ResolveLocationResult | null> {
  for (const item of extractLocationEvidence(text)) {
    if (item.kind !== 'maps_url') continue;
    const res = await resolveLocationFromEvidence(item, tenantId);
    if (res.success) return res;
  }
  return null;
}