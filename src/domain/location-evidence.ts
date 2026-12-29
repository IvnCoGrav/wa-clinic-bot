import {
  extractGoogleMapsUrls,
  extractCoordinatesFromUrlString,
  parseLatLngPair,
} from '../utils/google-maps-url-resolver';
import { extractPinCoordinates } from '../utils/pin-coordinates';

/**
 * location-evidence.ts — seam kanonis BUKTI LOKASI dari teks/pesan.
 *
 * Satu kontrak tunggal (murni, TANPA I/O jaringan) untuk mengekstrak bukti
 * lokasi dari teks bebas: link Google Maps, `geo:` URI (RFC 5870), dan pin
 * koordinat teks. Dipakai webhook, human enrichment, refresh lokasi,
 * reservation lifecycle, dan calculate_delivery V3 agar tidak ada duplikasi
 * pembacaan link antar call-site.
 *
 * Yang SENGAJA tidak di-parse:
 * - Plus Code telanjang di teks bebas (hanya di dalam URL Maps) — risiko false
 *   positive token pendek; keputusan plan 6B.
 * - Link shareloc WhatsApp (`whatsapp.com`/`s.whatsapp.net`) sampai formatnya
 *   terbukti dari data nyata (Fase 0 belum bisa dijalankan).
 */

export type LocationEvidenceKind = 'maps_url' | 'geo_uri' | 'pin_coords';

export interface LocationEvidenceItem {
  kind: LocationEvidenceKind;
  /** URL / token geo: / potongan teks pin. */
  raw: string;
  url?: string;
  /** Terisi bila koordinat bisa diekstrak sinkron (tanpa jaringan). */
  lat?: number;
  lng?: number;
  source: 'url_coords' | 'geo_coords' | 'pin_text';
}

function isValidLatLng(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180
  );
}

/**
 * Ekstrak bukti `geo:` URI per token whitespace.
 * Koordinat diambil dari `?q=lat,lng` bila ada (prioritas), lalu pathname
 * `lat,lng` (parameter RFC 5870 setelah `;` dibuang). Token non-valid diabaikan.
 */
function extractGeoUriEvidence(text: string): LocationEvidenceItem[] {
  const out: LocationEvidenceItem[] = [];
  const tokens = String(text || '').split(/\s+/);
  for (const token of tokens) {
    if (!/^geo:/i.test(token)) continue;
    try {
      const url = new URL(token);
      if (url.protocol.toLowerCase() !== 'geo:') continue;
      const q = url.searchParams.get('q');
      const coords =
        (q ? parseLatLngPair(q) : null) ||
        parseLatLngPair(decodeURIComponent(url.pathname.split(';')[0]));
      if (!coords || !isValidLatLng(coords.lat, coords.lng)) continue;
      out.push({
        kind: 'geo_uri',
        raw: token,
        url: token,
        lat: coords.lat,
        lng: coords.lng,
        source: 'geo_coords',
      });
    } catch {
      // safe-catch-ok: Bukan URI valid → bukan bukti lokasi.
    }
  }
  return out;
}

/**
 * Ekstraksi bukti lokasi SINKRON (tanpa jaringan), deduplikasi by kind+raw.
 * Urutan deterministik: maps_url → geo_uri → pin_coords.
 */
export function extractLocationEvidence(text: string): LocationEvidenceItem[] {
  const rawText = String(text || '');
  const out: LocationEvidenceItem[] = [];
  const seen = new Set<string>();
  const push = (item: LocationEvidenceItem): void => {
    const key = `${item.kind}:${item.raw}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(item);
  };

  for (const url of extractGoogleMapsUrls(rawText)) {
    const coords = extractCoordinatesFromUrlString(url);
    push({
      kind: 'maps_url',
      raw: url,
      url,
      ...(coords ? { lat: coords.lat, lng: coords.lng } : {}),
      source: 'url_coords',
    });
  }

  for (const item of extractGeoUriEvidence(rawText)) push(item);

  const pin = extractPinCoordinates(rawText);
  if (pin) {
    push({
      kind: 'pin_coords',
      raw: `${pin.lat},${pin.lng}`,
      lat: pin.lat,
      lng: pin.lng,
      source: 'pin_text',
    });
  }

  return out;
}

export function hasLocationEvidence(text: string): boolean {
  return extractLocationEvidence(text).length > 0;
}

/**
 * True hanya bila evidence benar-benar berasal dari pesan user turn ini
 * (anti halusinasi LLM / anti bukti dari riwayat chat).
 * - maps_url / geo_uri: `raw` harus muncul sebagai substring persis.
 * - pin_coords: angka lat & lng harus ada pada hasil ekstraksi teks masuk
 *   (toleransi numerik 1e-9).
 */
export function evidenceMatchesIncoming(
  ev: { kind: string; lat?: number; lng?: number; raw?: string; url?: string },
  incomingText: string
): boolean {
  const text = String(incomingText || '');
  if (!ev || !text) return false;

  if (ev.kind === 'maps_url' || ev.kind === 'geo_uri') {
    const raw = ev.raw || ev.url || '';
    return !!raw && text.includes(raw);
  }

  if (ev.kind === 'pin_coords') {
    if (ev.lat == null || ev.lng == null) return false;
    const lat = ev.lat;
    const lng = ev.lng;
    return extractLocationEvidence(text)
      .filter((e) => e.lat != null && e.lng != null)
      .some(
        (e) => Math.abs((e.lat as number) - lat) < 1e-9 && Math.abs((e.lng as number) - lng) < 1e-9
      );
  }

  return false;
}
