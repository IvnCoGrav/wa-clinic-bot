import { describe, expect, it } from 'vitest';
import {
  planPrimaryRootProjectionHeal,
  summarizeHealPlans,
  type HealCandidateCustomer,
} from '../../src/scripts/lib/heal-customer-primary-root-projection';

function makeAddress(overrides: Record<string, unknown> = {}) {
  return {
    id: 'addr-primary',
    label: 'Rumah',
    address: 'Jl. Sidoarjo No. 1',
    kelurahan: 'Sidoarjo',
    kecamatan: 'Sidoarjo',
    kota: 'Sidoarjo',
    lat: -7.45,
    lng: 112.71,
    distanceKm: 5,
    ongkir: 10000,
    landmark: null,
    locationSource: 'gps_pin' as const,
    isPrimary: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastUsedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeCustomer(overrides: Record<string, unknown> = {}): HealCandidateCustomer {
  return {
    id: 'cust-1',
    tenant_id: 'default-tenant',
    phone: '6281234567890',
    name: 'Bunda Test',
    kelurahan: 'Rungkut',
    kecamatan: 'Rungkut',
    kota: 'Surabaya',
    lat: -7.32,
    lng: 112.79,
    distance_km: 2,
    ongkir: 5000,
    location_source: 'estimated_area',
    preferences: { address: 'Jl. Rungkut Lama', full_address: 'Jl. Rungkut Lama' },
    ...overrides,
  };
}

describe('heal-customer-primary-root-projection (plan)', () => {
  it('mendeteksi drift root Rungkut vs primary Sidoarjo dan menyebut field yang berubah', () => {
    const customer = makeCustomer();
    const primary = makeAddress();
    const plan = planPrimaryRootProjectionHeal(customer, [primary]);

    expect(plan.status).toBe('drift');
    expect(plan.primaryId).toBe('addr-primary');
    expect(plan.changedFields).toEqual(
      expect.arrayContaining([
        'kelurahan',
        'kecamatan',
        'kota',
        'lat',
        'lng',
        'distance_km',
        'ongkir',
        'location_source',
        'preferences.address',
        'preferences.full_address',
      ])
    );
    expect(plan.projection?.columns.kota).toBe('Sidoarjo');
    expect(plan.projection?.columns.lat).toBe(-7.45);
  });

  it('tidak memilih customer yang sudah sinkron', () => {
    const primary = makeAddress();
    const synced = makeCustomer({
      kelurahan: 'Sidoarjo',
      kecamatan: 'Sidoarjo',
      kota: 'Sidoarjo',
      lat: -7.45,
      lng: 112.71,
      distance_km: 5,
      ongkir: 10000,
      location_source: 'gps_pin',
      preferences: {
        address: 'Jl. Sidoarjo No. 1',
        full_address: 'Jl. Sidoarjo No. 1',
        landmark: null,
        address_notes: null,
      },
    });

    const plan = planPrimaryRootProjectionHeal(synced, [primary]);
    expect(plan.status).toBe('already_synced');
    expect(plan.changedFields).toEqual([]);
  });

  it('primary tanpa koordinat menghasilkan rencana anti-hibrida (koordinat/ongkir/jarak root ikut null)', () => {
    const customer = makeCustomer({
      lat: -7.32,
      lng: 112.79,
      distance_km: 2,
      ongkir: 5000,
      location_source: 'gps_pin',
    });
    const primary = makeAddress({
      lat: null,
      lng: null,
      distanceKm: null,
      ongkir: null,
      locationSource: null,
      address: 'Alamat teks saja',
    });

    const plan = planPrimaryRootProjectionHeal(customer, [primary]);
    expect(plan.status).toBe('drift');
    expect(plan.projection?.columns.lat).toBeNull();
    expect(plan.projection?.columns.lng).toBeNull();
    expect(plan.projection?.columns.distance_km).toBeNull();
    expect(plan.projection?.columns.ongkir).toBeNull();
    expect(plan.projection?.columns.location_source).toBeNull();
  });

  it('customer tanpa primary tapi punya kartu -> skip no_primary', () => {
    const customer = makeCustomer();
    const nonPrimary = makeAddress({ id: 'addr-2', isPrimary: false });
    const plan = planPrimaryRootProjectionHeal(customer, [nonPrimary]);
    expect(plan.status).toBe('skip_no_primary');
    expect(plan.projection).toBeNull();
  });

  it('customer tanpa kartu -> skip no_primary', () => {
    const plan = planPrimaryRootProjectionHeal(makeCustomer(), []);
    expect(plan.status).toBe('skip_no_primary');
  });

  it('idempoten: setelah proyeksi diterapkan, rencana berikutnya kosong', () => {
    const customer = makeCustomer();
    const primary = makeAddress();
    const first = planPrimaryRootProjectionHeal(customer, [primary]);
    expect(first.status).toBe('drift');
    expect(first.projection).not.toBeNull();

    // Simulasikan keadaan setelah apply (root + preferences sudah mengikuti proyeksi)
    const appliedCustomer: HealCandidateCustomer = {
      ...customer,
      ...first.projection!.columns,
      preferences: {
        ...((customer.preferences as Record<string, unknown>) || {}),
        ...first.projection!.preferences,
      },
    };

    const second = planPrimaryRootProjectionHeal(appliedCustomer, [primary]);
    expect(second.status).toBe('already_synced');
    expect(second.changedFields).toEqual([]);
  });

  it('ringkasan menghitung drift/skip/synced', () => {
    const summary = summarizeHealPlans([
      { status: 'drift' } as any,
      { status: 'already_synced' } as any,
      { status: 'skip_no_primary' } as any,
      { status: 'drift' } as any,
    ]);
    expect(summary).toEqual({
      total: 4,
      drift: 2,
      already_synced: 1,
      skip_no_primary: 1,
    });
  });
});
