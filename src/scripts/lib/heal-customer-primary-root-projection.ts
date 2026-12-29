/**
 * Lib murni (tanpa Prisma/service) untuk rencana heal proyeksi root <- kartu primary.
 *
 * Dipakai oleh:
 * - src/scripts/heal-customer-primary-root-projection.ts (CLI)
 * - tests/unit/heal-customer-primary-root-projection.test.ts
 */
import {
  buildRootProjectionFromPrimary,
  type RootProjectionResult,
} from '../../domain/customer-address/root-projection';
import type { SavedCustomerAddress } from '../../domain/customer-address/types';

export type HealCandidateCustomer = {
  id: string;
  tenant_id: string;
  phone?: string | null;
  name?: string | null;
  kelurahan: string | null;
  kecamatan: string | null;
  kota: string | null;
  lat: number | null;
  lng: number | null;
  distance_km: number | null;
  ongkir: number | null;
  location_source: 'gps_pin' | 'estimated_area' | 'manual_staff' | null;
  preferences?: unknown;
};

export type HealPlanStatus = 'drift' | 'already_synced' | 'skip_no_primary';

export interface HealPlan {
  status: HealPlanStatus;
  customerId: string;
  tenantId: string;
  primaryId: string | null;
  changedFields: string[];
  projection: RootProjectionResult | null;
  reason: string;
}

function normalizeNum(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function numEqual(a: unknown, b: unknown): boolean {
  const na = normalizeNum(a);
  const nb = normalizeNum(b);
  if (na == null && nb == null) return true;
  if (na == null || nb == null) return false;
  return Math.abs(na - nb) <= 1e-6;
}

function readPrefs(preferences: unknown): Record<string, unknown> {
  return preferences && typeof preferences === 'object' ? (preferences as Record<string, unknown>) : {};
}

export function collectChangedFields(
  customer: HealCandidateCustomer,
  projection: RootProjectionResult,
): string[] {
  const changed: string[] = [];
  const cols = projection.columns;
  if ((customer.kelurahan ?? null) !== cols.kelurahan) changed.push('kelurahan');
  if ((customer.kecamatan ?? null) !== cols.kecamatan) changed.push('kecamatan');
  if ((customer.kota ?? null) !== cols.kota) changed.push('kota');
  if (!numEqual(customer.lat, cols.lat)) changed.push('lat');
  if (!numEqual(customer.lng, cols.lng)) changed.push('lng');
  if (!numEqual(customer.distance_km, cols.distance_km)) changed.push('distance_km');
  const currentOngkir = typeof customer.ongkir === 'number' && Number.isFinite(customer.ongkir)
    ? Math.round(customer.ongkir)
    : null;
  if (currentOngkir !== cols.ongkir) changed.push('ongkir');
  if ((customer.location_source ?? null) !== cols.location_source) changed.push('location_source');

  const prefs = readPrefs(customer.preferences);
  if ((typeof prefs.address === 'string' ? prefs.address : '') !== projection.preferences.address) {
    changed.push('preferences.address');
  }
  if ((typeof prefs.full_address === 'string' ? prefs.full_address : '') !== projection.preferences.full_address) {
    changed.push('preferences.full_address');
  }
  if (((prefs.landmark as string | null | undefined) ?? null) !== projection.preferences.landmark) {
    changed.push('preferences.landmark');
  }
  if (((prefs.address_notes as string | null | undefined) ?? null) !== projection.preferences.address_notes) {
    changed.push('preferences.address_notes');
  }
  return changed;
}

export function planPrimaryRootProjectionHeal(
  customer: HealCandidateCustomer,
  addresses: SavedCustomerAddress[],
): HealPlan {
  const primary = addresses.find((a) => a.isPrimary === true) || null;
  if (!primary) {
    return {
      status: 'skip_no_primary',
      customerId: customer.id,
      tenantId: customer.tenant_id,
      primaryId: null,
      changedFields: [],
      projection: null,
      reason: addresses.length > 0
        ? 'skip: punya kartu alamat tapi tidak ada primary (isPrimary=true)'
        : 'skip: tidak ada kartu alamat',
    };
  }

  const projection = buildRootProjectionFromPrimary(customer, primary);
  if (!projection || !projection.changed) {
    return {
      status: 'already_synced',
      customerId: customer.id,
      tenantId: customer.tenant_id,
      primaryId: primary.id,
      changedFields: [],
      projection,
      reason: 'sudah sinkron (root = proyeksi primary)',
    };
  }

  return {
    status: 'drift',
    customerId: customer.id,
    tenantId: customer.tenant_id,
    primaryId: primary.id,
    changedFields: collectChangedFields(customer, projection),
    projection,
    reason: 'root drift terhadap kartu primary',
  };
}

export interface HealPlanSummary {
  total: number;
  drift: number;
  already_synced: number;
  skip_no_primary: number;
}

export function summarizeHealPlans(plans: Pick<HealPlan, 'status'>[]): HealPlanSummary {
  const summary: HealPlanSummary = { total: plans.length, drift: 0, already_synced: 0, skip_no_primary: 0 };
  for (const p of plans) {
    summary[p.status] += 1;
  }
  return summary;
}

export function maskPhone(phone?: string | null): string {
  const raw = String(phone || '').replace(/\D/g, '');
  if (raw.length < 6) return raw ? '***' : '(no-phone)';
  return `${raw.slice(0, 4)}****${raw.slice(-3)}`;
}
