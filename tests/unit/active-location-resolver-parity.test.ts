import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { resolveCustomerAddressView } from '../../src/domain/customer-address';

/**
 * Paritas seam "alamat aktif" (Fase 4 plan) — diperbaiki (M4/Fase 7):
 * bukan lagi dua pemanggilan fungsi yang sama dengan argumen sama.
 *
 * Bukti paritas yang dipakai:
 * 1) Source-guard: route detail customer dan route dispatch trip sama-sama
 *    memakai resolver kanonis `resolveCustomerAddressView`.
 * 2) Domain seam: resolver menghasilkan field inti yang sama untuk fixture
 *    kartu-reservasi dan fixture fallback-primary (satu assert per kasus).
 */
describe('active-location resolver parity (customers vs dispatch trip)', () => {
  const customer = {
    address: 'Jl. Root',
    kelurahan: 'Rungkut',
    kecamatan: 'Rungkut',
    kota: 'Surabaya',
    lat: -7.32,
    lng: 112.77,
    distance_km: 5,
    ongkir: 10000,
    location_source: 'estimated_area',
    preferences: { address: 'Jl. Root Pref' },
  };

  const reservation = {
    id: 'res-1',
    status: 'confirmed',
    booking_date: new Date(Date.now() + 60 * 60 * 1000),
    created_at: new Date('2026-01-01'),
    customer_address_id: 'card-2',
  };

  const card = {
    id: 'card-2',
    tenant_id: 'default-tenant',
    address: 'Jl. Kenanga No.5',
    kelurahan: 'Waru',
    kecamatan: 'Waru',
    kota: 'Sidoarjo',
    lat: -7.35,
    lng: 112.72,
    distance_km: 18,
    ongkir: 25000,
    landmark: null,
    location_source: 'manual_staff',
  };

  it('source-guard: detail customer dan dispatch trip memakai resolveCustomerAddressView', () => {
    const detailRoute = fs.readFileSync(path.join(process.cwd(), 'src/routes/admin/customers.subroute.ts'), 'utf8');
    const tripRoute = fs.readFileSync(path.join(process.cwd(), 'src/routes/admin/reservation-dispatch-trip.subroute.ts'), 'utf8');
    expect(detailRoute).toContain('resolveCustomerAddressView');
    expect(tripRoute).toContain('resolveCustomerAddressView');
  });

  it('resolver kanonis: kartu reservasi aktif dipilih (bukan root) dengan field inti lengkap', () => {
    const view = resolveCustomerAddressView({
      customer,
      activeReservation: reservation,
      reservationCard: card,
      primaryCard: null,
    });

    expect(view.source).toBe('reservation_card');
    expect(view.cardId).toBe('card-2');
    expect(view.reservationId).toBe('res-1');
    expect(view.address).toBe('Jl. Kenanga No.5');
    expect(view.kelurahan).toBe('Waru');
    expect(view.kecamatan).toBe('Waru');
    expect(view.kota).toBe('Sidoarjo');
    expect(view.lat).toBe(-7.35);
    expect(view.lng).toBe(112.72);
  });

  it('resolver kanonis: fallback primary_card mempertahankan reservationId aktif', () => {
    const primary = { ...card, id: 'card-primary', label: 'Rumah', kota: 'Sidoarjo' };
    const resNoCard = { ...reservation, customer_address_id: null };

    const view = resolveCustomerAddressView({
      customer,
      activeReservation: resNoCard,
      reservationCard: null,
      primaryCard: primary,
    });

    expect(view.source).toBe('primary_card');
    expect(view.cardId).toBe('card-primary');
    expect(view.reservationId).toBe('res-1');
    expect(view.address).toBe('Jl. Kenanga No.5');
    expect(view.kota).toBe('Sidoarjo');
  });
});
