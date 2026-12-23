/**
 * task-navigation.ts — seam kanonis D5(a): satu resolver koordinat NAVIGASI
 * untuk kartu tugas staf, itinerary berantai, dan departure watchdog.
 *
 * Prinsip yang dijaga:
 *  - A-015: teks alamat & tagihan booking tetap milik kartu reservasi. Pin
 *    profil yang lebih baru TIDAK me-relink `reservation.customer_address_id`
 *    maupun `delivery_fee`; modul ini murni (tanpa I/O/mutasi).
 *  - Navigasi boleh memakai pin GPS profil terverifikasi terbaru bila pin itu
 *    LEBIH BARU dari kartu dan reservasi masih aktif. UI menandai kondisi ini
 *    lewat `addressSource: 'profile_newer_pin'` agar terapis tahu pin berasal
 *    dari chat, bukan dari alamat booking.
 *  - Tanpa timestamp / timestamp invalid / bukan `gps_pin` → perilaku lama
 *    `resolveTaskLocationPrecedence` (byte-identik).
 */

import {
  hasValidCoords,
  resolveTaskLocationPrecedence,
} from './location-adequacy';
import { resolveEffectiveLocationSource, type LocationSourceKind } from './location-source';

/**
 * Asal teks alamat yang ditampilkan:
 *  - `card`              : kartu buku alamat saat booking,
 *  - `profile`           : koreksi profil pada rumah yang SAMA,
 *  - `profile_newer_pin` : teks tetap kartu, tetapi koordinat navigasi dari pin
 *                          GPS profil yang lebih baru (rumah bisa berbeda).
 */
export type TaskAddressSource = 'card' | 'profile' | 'profile_newer_pin' | null;

export interface TaskNavResolution {
  lat: number | null;
  lng: number | null;
  locationSource: LocationSourceKind;
  addressSource: TaskAddressSource;
  addressUpdatedAt: string | null;
  /** Entitas pemilik koordinat yang dipakai (null = tidak ada koordinat). */
  coordOwner: 'addr' | 'customer' | 'profile_newer_pin' | null;
}

/**
 * D5(a): tagihan/tautan booking tetap A-015; koordinat NAVIGASI memakai pin GPS
 * profil yang LEBIH BARU dari kartu walau rumah berbeda, asalkan:
 *  - reservasi aktif (bila isActive true),
 *  - sumber profil `gps_pin`,
 *  - preferences.location_updated_at > (addr.last_used_at || addr.created_at).
 * TIDAK mengubah `reservation.customer_address_id` / `delivery_fee`.
 */
export function resolveTaskNavCoords(params: {
  effectiveAddr: any;
  rawCard?: any;
  customer: any;
  isActive?: boolean;
}): TaskNavResolution {
  const { effectiveAddr, rawCard, customer, isActive } = params;

  // Perilaku lama: label presisi mengikuti pemilik koordinat (D4/A-002/A-016).
  const precedence = resolveTaskLocationPrecedence({ effectiveAddr, customer });
  const base: TaskNavResolution = {
    lat: precedence.coordOwner === 'addr' ? effectiveAddr?.lat ?? null : customer?.lat ?? null,
    lng: precedence.coordOwner === 'addr' ? effectiveAddr?.lng ?? null : customer?.lng ?? null,
    locationSource: precedence.locationSource,
    addressSource: effectiveAddr?.address_source ?? null,
    addressUpdatedAt: effectiveAddr?.address_updated_at ?? null,
    coordOwner: precedence.coordOwner,
  };

  if (!isActive) return base;

  const prefs = (customer?.preferences as any) || {};
  const profTs = Date.parse(prefs.location_updated_at || '');
  const cardTs = Date.parse(rawCard?.last_used_at || rawCard?.created_at || '');
  if (!Number.isFinite(profTs) || !Number.isFinite(cardTs) || profTs <= cardTs) return base;

  // Hanya pin GPS presisi yang boleh menggeser koordinat navigasi; estimasi
  // wilayah profil tidak lebih baik dari kartu.
  if (resolveEffectiveLocationSource(customer) !== 'gps_pin') return base;
  if (!hasValidCoords(customer)) return base;

  // Rumah SAMA → buildEffectiveTaskAddress sudah memilih profil
  // (`address_source: 'profile'`); hasil lama dipertahankan.
  if (effectiveAddr?.address_source === 'profile') return base;

  return {
    lat: customer.lat,
    lng: customer.lng,
    locationSource: 'gps_pin',
    addressSource: 'profile_newer_pin',
    addressUpdatedAt: prefs.location_updated_at ?? null,
    coordOwner: 'profile_newer_pin',
  };
}
