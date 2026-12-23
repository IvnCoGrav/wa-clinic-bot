import { describe, it, expect, vi, beforeEach } from 'vitest';
import { prisma } from '../../src/db/client';
import { resolveTaskNavCoords } from '../../src/domain/task-navigation';
import {
  buildEffectiveTaskAddress,
  StaffReservationService,
} from '../../src/services/staff-reservation.service';
import { staffDepartureWatchdogService } from '../../src/services/staff-departure-watchdog.service';
import * as delayWatchdogDomain from '../../src/domain/delay-watchdog';
import { calculateHaversineDistance } from '../../src/utils/haversine';

/**
 * FASE 6E (D5-a) — satu resolver navigasi untuk kartu tugas, itinerary, dan
 * departure watchdog.
 *
 * Prinsip yang diuji adversarial:
 *  - Pin GPS profil yang LEBIH BARU boleh menggeser koordinat NAVIGASI,
 *    tetapi teks alamat & tagihan booking tetap A-015 (tidak relink otomatis).
 *  - Selain kondisi itu (rumah sama, timestamp lebih lama/invalid, reservasi
 *    selesai, sumber bukan gps_pin, tanpa timestamp) perilaku lama byte-identik.
 *  - Kartu tugas, itinerary berantai, dan watchdog memakai titik yang SAMA.
 */

const PROFILE_UPDATED_AT = '2026-12-20T08:00:00.000Z';
const CARD_LAST_USED_AT = '2026-10-01T08:00:00.000Z';

function makeCard(overrides: Record<string, any> = {}) {
  return {
    id: 'addr-1',
    address: 'Jl. Kartu No. 1',
    kelurahan: 'Wonokromo',
    kecamatan: 'Wonokromo',
    kota: 'Surabaya',
    lat: -7.3,
    lng: 112.7,
    location_source: 'estimated_area',
    distance_km: null,
    ongkir: 0,
    last_used_at: CARD_LAST_USED_AT,
    created_at: '2026-09-01T08:00:00.000Z',
    ...overrides,
  };
}

function makeCustomer(overrides: Record<string, any> = {}) {
  return {
    name: 'Bunda Uji',
    lat: -7.25,
    lng: 112.75,
    kelurahan: 'Gubeng',
    kecamatan: 'Gubeng',
    kota: 'Surabaya',
    location_source: 'gps_pin',
    distance_km: null,
    ongkir: 0,
    preferences: {
      address: 'Jl. Profil No. 9',
      location_source: 'gps_pin',
      location_updated_at: PROFILE_UPDATED_AT,
    },
    ...overrides,
  };
}

function resolveFor(card: any, customer: any, isActive = true) {
  return resolveTaskNavCoords({
    effectiveAddr: buildEffectiveTaskAddress(card, customer),
    rawCard: card,
    customer,
    isActive,
  });
}

describe('resolveTaskNavCoords (D5-a) — presedensi pin GPS profil vs kartu', () => {
  it('(a) reservasi aktif + kartu lama + profil gps_pin lebih baru (rumah beda) → navigasi pakai pin profil, teks alamat tetap kartu', () => {
    const card = makeCard();
    const customer = makeCustomer();
    const eff = buildEffectiveTaskAddress(card, customer);
    // Rumah beda → teks alamat tetap milik kartu (A-015).
    expect(eff.address_source).toBe('card');
    expect(eff.address).toBe('Jl. Kartu No. 1');

    const nav = resolveTaskNavCoords({
      effectiveAddr: eff,
      rawCard: card,
      customer,
      isActive: true,
    });

    expect(nav.lat).toBe(customer.lat);
    expect(nav.lng).toBe(customer.lng);
    expect(nav.locationSource).toBe('gps_pin');
    expect(nav.addressSource).toBe('profile_newer_pin');
    expect(nav.addressUpdatedAt).toBe(PROFILE_UPDATED_AT);
    expect(nav.coordOwner).toBe('profile_newer_pin');
  });

  it('(a) murni: tidak memutasi kartu/profil dan tidak menyentuh customer_address_id / delivery_fee', () => {
    const card = makeCard();
    const customer = makeCustomer();
    const reservation = { customer_address_id: 'addr-1', delivery_fee: 5000 };
    const snapshot = JSON.stringify({ card, customer, reservation });

    const nav = resolveFor(card, customer);

    expect(nav.addressSource).toBe('profile_newer_pin');
    expect(JSON.stringify({ card, customer, reservation })).toBe(snapshot);
  });

  it('(a) integrasi kartu tugas: pin profil dipakai, ongkir booking tetap snapshot (tidak relink)', async () => {
    (prisma.reservation.findMany as any).mockResolvedValue([
      {
        id: 'res-a',
        treatment_detail: 'Pijat Bayi',
        treatment_category: 'BABY',
        booking_date: new Date(),
        status: 'confirmed',
        purchase_value: 120000,
        delivery_fee: 5000,
        purchase_occurred_at: new Date(),
        assigned_staff: { id: 'staff-a', name: 'Bidan A', role: 'THERAPIST' },
        customer: makeCustomer(),
        customer_address: makeCard(),
        children: [],
      },
    ]);

    const tasks = await StaffReservationService.getTodayTasks('staff-a', 'default-tenant');

    expect(tasks).toHaveLength(1);
    expect(tasks[0].address.lat).toBe(-7.25);
    expect(tasks[0].address.lng).toBe(112.75);
    expect(tasks[0].address.addressSource).toBe('profile_newer_pin');
    expect(tasks[0].pricing.deliveryFee).toBe(5000);
  });

  it('(b) rumah sama → perilaku lama: buildEffectiveTaskAddress memilih profil, bukan profile_newer_pin', () => {
    const card = makeCard({
      address: 'Jl. Melati No. 5',
      kelurahan: 'Waru',
      kecamatan: 'Waru',
      kota: 'Sidoarjo',
      lat: -7.35,
      lng: 112.72,
    });
    const customer = makeCustomer({
      address: 'Jl. Melati No. 5',
      kelurahan: 'Waru',
      kecamatan: 'Waru',
      kota: 'Sidoarjo',
      lat: -7.3502,
      lng: 112.7202,
    });

    const eff = buildEffectiveTaskAddress(card, customer);
    expect(eff.address_source).toBe('profile');

    const nav = resolveTaskNavCoords({
      effectiveAddr: eff,
      rawCard: card,
      customer,
      isActive: true,
    });
    expect(nav.addressSource).toBe('profile');
    expect(nav.lat).toBe(customer.lat);
  });

  it('(c) timestamp profil lebih lama dari kartu → pakai kartu', () => {
    const customer = makeCustomer({
      preferences: {
        address: 'Jl. Profil No. 9',
        location_source: 'gps_pin',
        location_updated_at: '2026-09-15T08:00:00.000Z',
      },
    });

    const nav = resolveFor(makeCard(), customer);

    expect(nav.addressSource).toBe('card');
    expect(nav.coordOwner).toBe('addr');
    expect(nav.lat).toBe(-7.3);
    expect(nav.lng).toBe(112.7);
  });

  it('(d) reservasi completed (isActive=false) → pakai kartu walau profil lebih baru', () => {
    const nav = resolveFor(makeCard(), makeCustomer(), false);

    expect(nav.addressSource).toBe('card');
    expect(nav.lat).toBe(-7.3);
    expect(nav.locationSource).toBe('estimated_area');
  });

  it('(e) profil estimated_area lebih baru → tidak dipakai', () => {
    const customer = makeCustomer({
      location_source: 'estimated_area',
      preferences: {
        address: 'Jl. Profil No. 9',
        location_source: 'estimated_area',
        location_updated_at: PROFILE_UPDATED_AT,
      },
    });

    const nav = resolveFor(makeCard(), customer);

    expect(nav.addressSource).toBe('card');
    expect(nav.lat).toBe(-7.3);
  });

  it('(f) tanpa timestamp → perilaku lama (kartu)', () => {
    const card = makeCard({ last_used_at: undefined, created_at: undefined });
    const customer = makeCustomer({
      preferences: { address: 'Jl. Profil No. 9', location_source: 'gps_pin' },
    });

    const nav = resolveFor(card, customer);

    expect(nav.addressSource).toBe('card');
    expect(nav.lat).toBe(-7.3);
  });

  it('(h) location_updated_at invalid → fallback kartu', () => {
    const customer = makeCustomer({
      preferences: {
        address: 'Jl. Profil No. 9',
        location_source: 'gps_pin',
        location_updated_at: 'bukan-tanggal',
      },
    });

    const nav = resolveFor(makeCard(), customer);

    expect(nav.addressSource).toBe('card');
    expect(nav.lat).toBe(-7.3);
  });
});

describe('(g) paritas koordinat: kartu tugas = itinerary = departure watchdog', () => {
  beforeEach(() => vi.restoreAllMocks());

  function makeRow(id: string, card: any, customer: any) {
    return {
      id,
      treatment_detail: 'Pijat Bayi',
      treatment_category: 'BABY',
      booking_date: new Date(), // reservasi aktif
      status: 'confirmed',
      purchase_value: 120000,
      delivery_fee: 0,
      purchase_occurred_at: new Date(),
      assigned_staff: {
        id: 'staff-a',
        name: 'Bidan A',
        role: 'THERAPIST',
        base_lat: null,
        base_lng: null,
        base_address: null,
      },
      customer,
      customer_address: card,
      children: [],
    };
  }

  it('ketiga permukaan memakai pin profil yang sama saat rumah beda & profil lebih baru', async () => {
    const card1 = makeCard({ id: 'addr-1' });
    const cust1 = makeCustomer({ name: 'Bunda Satu' });
    const card2 = makeCard({
      id: 'addr-2',
      address: 'Jl. Kartu No. 2',
      lat: -7.31,
      lng: 112.71,
      last_used_at: '2026-10-02T08:00:00.000Z',
    });
    const cust2 = makeCustomer({
      name: 'Bunda Dua',
      lat: -7.26,
      lng: 112.76,
      preferences: {
        address: 'Jl. Profil No. 10',
        location_source: 'gps_pin',
        location_updated_at: '2026-12-21T08:00:00.000Z',
      },
    });
    const rows = [makeRow('r1', card1, cust1), makeRow('r2', card2, cust2)];

    // 1) Kartu tugas
    (prisma.reservation.findMany as any).mockResolvedValue(rows);
    const tasks = await StaffReservationService.getTodayTasks('staff-a', 'default-tenant');
    const t1 = tasks.find((t) => t.reservationId === 'r1')!;
    const t2 = tasks.find((t) => t.reservationId === 'r2')!;
    expect(t1.address.lat).toBe(cust1.lat);
    expect(t1.address.addressSource).toBe('profile_newer_pin');
    expect(t2.address.lat).toBe(cust2.lat);

    // 2) Itinerary: leg r2 dihitung dari pin profil r1 → pin profil r2.
    const expectedKm = parseFloat(
      (
        calculateHaversineDistance(
          { lat: cust1.lat, lng: cust1.lng },
          { lat: cust2.lat, lng: cust2.lng }
        ) * 1.6
      ).toFixed(1)
    );
    expect(t2.address.distanceSource).toBe('PREVIOUS_PATIENT');
    expect(t2.address.distanceKm).toBe(expectedKm);

    // 3) Watchdog: input computeItineraryDelays memakai pin profil yang sama.
    const spy = vi.spyOn(delayWatchdogDomain, 'computeItineraryDelays');
    (prisma.reservation.findMany as any).mockResolvedValue(rows);
    await staffDepartureWatchdogService.listTodayDelayAlerts('default-tenant', new Date());

    expect(spy).toHaveBeenCalled();
    const passed = spy.mock.calls[0][0].tasks;
    expect(passed.find((t) => t.id === 'r1')!.customerLat).toBe(cust1.lat);
    expect(passed.find((t) => t.id === 'r1')!.customerLng).toBe(cust1.lng);
    expect(passed.find((t) => t.id === 'r2')!.customerLat).toBe(cust2.lat);
    expect(passed.find((t) => t.id === 'r2')!.customerLng).toBe(cust2.lng);
  });
});
