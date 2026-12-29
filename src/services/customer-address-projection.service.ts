/**
 * Seam fondasional: proyeksi/sinkron alamat customer ke root + buku alamat.
 *
 * Dipisah dari customer.service.ts (file raksasa) agar gate reuse
 * FILE_SIZE_INCREASED tidak dilanggar. Logika TIDAK diubah — hanya dipindah.
 */
import { getCustomerRepository } from '../repositories/customer.repository';
import { logBestEffortError } from '../utils/safe-catch';
import {
  SavedCustomerAddress,
  UpsertSavedAddressInput,
  AddressTombstone,
  buildRootProjectionFromPrimary,
  resolveActiveAddress as resolveActiveAddressFromList,
  parseAddressTombstones,
  matchesTombstone,
  selectEnrichmentTarget,
  upsertAddressIntoList,
} from '../domain/customer-address';

type AddressProjectionDeps = {
  memoryCustomers: Map<string, any>;
  isTestRuntime: () => boolean;
  mergeCustomerPreferences: (customerId: string, tenantId: string, patch: Record<string, unknown>) => Promise<void>;
};

/**
 * Proyeksikan kartu primary ke kolom root Customer + preferences alamat.
 * Idempoten: tidak menulis bila proyeksi tidak berubah.
 */
export async function projectPrimaryAddressToRoot(
  customer: any,
  tenantId: string,
  primary: SavedCustomerAddress,
  deps: AddressProjectionDeps
): Promise<boolean> {
  const projection = buildRootProjectionFromPrimary(customer, primary);
  if (!projection || !projection.changed) return false;

  // 1) Update kolom root (sumber kebenaran snapshot root)
  try {
    const updated = await getCustomerRepository().update(
      customer.id,
      projection.columns as any,
      tenantId
    );
    Object.assign(customer, projection.columns);
    if (updated?.phone) {
      const mem = deps.memoryCustomers.get(updated.phone);
      if (mem && mem.tenant_id === tenantId) Object.assign(mem, projection.columns);
      else deps.memoryCustomers.set(updated.phone, updated);
    }
    if (customer?.id) {
      const memById = deps.memoryCustomers.get(customer.id);
      if (memById && memById.tenant_id === tenantId) Object.assign(memById, projection.columns);
      else deps.memoryCustomers.set(customer.id, updated || { ...customer, ...projection.columns });
    }
  } catch (error) {
    if (!deps.isTestRuntime()) {
      console.error('[CustomerService] CUSTOMER_ROOT_PROJECTION_FAILED:', (error as Error)?.message);
      throw error;
    }
    // Fallback memory HANYA saat test offline
    Object.assign(customer, projection.columns);
    for (const cust of deps.memoryCustomers.values()) {
      if (cust.id === customer.id && cust.tenant_id === tenantId) {
        Object.assign(cust, projection.columns);
      }
    }
  }

  // 2) Merge preferences alamat (atomic merge; kunci lain tidak ditimpa)
  const prefPatch: Record<string, unknown> = {
    ...projection.preferences,
    location_updated_at: new Date().toISOString(),
    location_updated_by_staff_name: 'Admin CS',
  };
  try {
    await deps.mergeCustomerPreferences(customer.id, tenantId, prefPatch);
    customer.preferences = { ...((customer.preferences as any) || {}), ...prefPatch };
    for (const cust of deps.memoryCustomers.values()) {
      if (cust.id === customer.id && cust.tenant_id === tenantId) {
        cust.preferences = { ...((cust.preferences as any) || {}), ...prefPatch };
      }
    }
  } catch (error) {
    if (!deps.isTestRuntime()) throw error;
    // Test runtime: sinkronkan memory agar deterministik
    customer.preferences = { ...((customer.preferences as any) || {}), ...prefPatch };
    for (const cust of deps.memoryCustomers.values()) {
      if (cust.id === customer.id && cust.tenant_id === tenantId) {
        cust.preferences = { ...((cust.preferences as any) || {}), ...prefPatch };
      }
    }
  }

  // 3) Audit best-effort (jangan blokir alur utama)
  try {
    const { auditService } = await import('./audit.service');
    await auditService.logAdminAction({
      apiKey: 'SYSTEM',
      adminIdentity: 'SYSTEM_ADDRESS_PROJECTION',
      action: 'CUSTOMER_PRIMARY_ADDRESS_PROJECTED',
      targetId: customer.id,
      payload: {
        addressId: primary.id,
        label: primary.label,
        kecamatan: projection.columns.kecamatan,
        kota: projection.columns.kota,
        lat: projection.columns.lat,
        lng: projection.columns.lng,
        location_source: projection.columns.location_source,
      },
      tenantId,
    } as any).catch((_scErr3) => logBestEffortError('customer.audit_log', _scErr3));
  } catch (_scErr3) {
    logBestEffortError('customer.audit_log', _scErr3);
  }

  return true;
}


type SyncSavedAddressDeps = {
  withAddressBookLock: <T>(customerId: string, fn: () => Promise<T>) => Promise<T>;
  getCustomerById: (customerId: string, tenantId: string) => Promise<any>;
  canonicalAddressListFor: (customer: any, tenantId: string) => Promise<SavedCustomerAddress[]>;
  persistSavedAddresses: (customer: any, tenantId: string, list: SavedCustomerAddress[], nowIso: string, tombstones?: AddressTombstone[]) => Promise<void>;
};

/** Sinkronkan sebuah lokasi tulis ke buku alamat (dipakai seam update lokasi). */
export async function syncSavedAddressFromLocation(
  customer: any,
  tenantId: string,
  loc: UpsertSavedAddressInput & { isPrimary?: boolean },
  deps: SyncSavedAddressDeps
): Promise<void> {
  if (!customer?.id) return;
  return deps.withAddressBookLock(customer.id, async () => {
    // Baca state TERBARU di dalam lock — jangan memakai snapshot pemanggil
    // yang bisa saja sudah basi oleh tulisan buku alamat paralel.
    const fresh = await deps.getCustomerById(customer.id, tenantId);
    if (!fresh) return;
    const tombstones = parseAddressTombstones(fresh.preferences);
    if (tombstones.some((t) => matchesTombstone(t, loc))) {
      return;
    }
    const list = await deps.canonicalAddressListFor(fresh, tenantId);
    const nowIso = new Date().toISOString();
    // GERBANG: pin GPS memperkaya kartu lama yang belum ber-GPS presisi, bukan membuat kartu baru.
    const target = selectEnrichmentTarget(list, loc);
    const { list: nextList } = upsertAddressIntoList(
      list,
      target ? { ...loc, id: target.id } : loc,
      nowIso
    );
    await deps.persistSavedAddresses(fresh, tenantId, nextList, nowIso);
    // Pertahankan kontrak pemanggil lama: objek customer yang dipegang
    // pemanggil ikut melihat preferences terbaru.
    customer.preferences = fresh.preferences;
  });
}

/** 6F: kegagalan sinkron buku alamat WAJIB terlihat (event + audit best-effort). */
export async function logAddressSyncFailure(scope: string, tenantId: string, customerId: string, err: unknown): Promise<void> {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(JSON.stringify({ event: 'CUSTOMER_ADDRESS_SYNC_FAILED', scope, error: msg, timestamp: new Date().toISOString() }));
  const { auditService } = await import('./audit.service').catch(() => ({ auditService: null as any }));
  await auditService?.logAdminAction({ apiKey: 'SYSTEM', adminIdentity: 'SYSTEM_ADDRESS_SYNC', action: 'CUSTOMER_ADDRESS_SYNC_FAILED', targetId: customerId, payload: { scope, error: msg }, tenantId } as any).catch((e: unknown) => logBestEffortError('customer.address_sync_audit', e));
}
