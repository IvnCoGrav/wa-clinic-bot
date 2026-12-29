import { prisma } from '../db/client';
import { getCustomerRepository } from '../repositories/customer.repository';
import { Customer, LocationSource } from '@prisma/client';
import { DEFAULT_TENANT_ID } from '../config/tenant';
import { isDummyOrTestContact } from '../utils/dummy-filter';
import { hasBypassLabel } from '../utils/customer-bypass';
import { tenantScopedRow } from '../utils/tenant-scope';
import { responseCacheService } from './response-cache.service';
import { pickGpsTier, GpsCandidate } from './location-ingest.service';
import { sanitizeKelurahanInput } from '../utils/kelurahan-guard';
import { splitWilayahComposite } from '../utils/wilayah-normalizer';
import { sanitizeCustomerNameForStorage, isValidChildName, isGenericCustomerName } from '../utils/name-sanitizer';
import { toTitleCasePreservingPrefix, normalizeHonorificPrefix } from '../utils/customer-name-healing';
import {
  SavedCustomerAddress,
  UpsertSavedAddressInput,
  AddressTombstone,
  parseSavedAddresses,
  upsertAddressIntoList,
  ensureSinglePrimary,
  resolveActiveAddress as resolveActiveAddressFromList,
  removeAddressFromList,
  parseAddressTombstones,
  pruneAddressTombstones,
  matchesTombstone,
  removeMatchingTombstones,
  buildAddressKey,
  selectEnrichmentTarget,
  reconcileAddressLists,
  buildRootProjectionFromPrimary,
} from '../domain/customer-address';
import { ACTIVE_RESERVATION_STATUSES, isActiveReservation } from '../domain/reservation-status';
import { buildLocationSourceLabel, resolveLocationSource, resolveEffectiveLocationSource } from '../domain/location-source';
import { staffOwnershipService, StaffOwnershipView } from './staff-ownership.service';
import { logBestEffortError } from '../utils/safe-catch';
import { mapCustomerListChildren, resolveChildBirthDateUpdate } from '../domain/child-display';
import {
  tokenizeCustomerSearch,
  buildCustomerSearchWhere,
  matchesCustomerSearchInMemory,
  resolvePreferenceMatchedIds,
} from '../domain/customer-search';
import { customerLabelStateService } from './customer-label-state.service';
import { classifyInternalLabelFlags, deriveLabelFlagsFromNames } from '../domain/label-flags';
import { projectPrimaryAddressToRoot as projectPrimaryAddressToRootFn, syncSavedAddressFromLocation as syncSavedAddressFromLocationFn, logAddressSyncFailure as logAddressSyncFailureFn } from './customer-address-projection.service';

// In-Memory store fallback â€” HANYA untuk test offline (VITEST). Produksi: fail-fast + alert.
// Mandat: silent fallback ke RAM yang hilang saat restart adalah data-loss di prod.
// Seluruh catch yang menulis ke memoryCustomers WAJIB guard isTestRuntime().
const memoryCustomers = new Map<string, any>();
function isTestRuntime(): boolean {
  return Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
}

export type CustomerNameSource = 'pushname' | 'sync' | 'reservation' | 'admin';

const NAME_SOURCE_RANK: Record<string, number> = {
  unknown: 0,
  pushname: 1,
  sync: 1,
  reservation: 2,
  admin: 3,
};

export class CustomerService {
  public getMemoryCustomers(): Map<string, any> {
    return memoryCustomers;
  }

  /**
   * Koerce input koordinat (bisa string dari WAHA/LLM/DB) menjadi number,
   * demi menghindari error Prisma "Expected Float, provided String".
   * null/undefined/NaN â†’ null.
   */
  private static toNumberOrNull(value: unknown): number | null {
    if (value === undefined || value === null) return null;
    const n = typeof value === 'number' ? value : parseFloat(String(value));
    return Number.isFinite(n) ? n : null;
  }

  /**
   * Gerbang deterministik: apakah customer sudah memiliki koordinat PRESISI
   * (pin GPS asli / shareloc native / link Maps ber-koordinat) yang WAJIB
   * dilindungi dari penimpaan oleh hasil geocoding teks / sentroid gazetteer.
   *
   * Invarian (fondasional, satu definisi â€” dipakai SEMUA seam tulis):
   *   - `location_source === 'gps_pin'`  â†’ pin presisi (native / url_coords / bidan).
   *   - `share_location_sent === true`   â†’ penanda VERIFIED_GPS historis.
   *   - WAJIB punya lat/lng valid.
   *
   * CATATAN PENTING: "punya lat/lng" saja TIDAK cukup mengunci â€” sentroid
   * `estimated_area` (hasil teks) sengaja TIDAK dikunci agar alamat baru yang
   * lebih akurat tetap bisa mengoreksi wilayah. Hanya pin presisi yang dikunci;
   * pembaruan titik presisi baru tetap diizinkan lewat `isNativePin` /
   * `locationSource: gps_pin` / `forceUpdateGps` (tombol eksplisit "pindah rumah").
   */
  private static isPreciseGps(c: any): boolean {
    if (!c) return false;
    if (c.lat == null || c.lng == null) return false;
    return c.location_source === LocationSource.gps_pin || c.share_location_sent === true;
  }

  /**
   * Set flag label chat (is_admin_labeled / is_hold_labeled) pada semua customer
   * yang memiliki nomor HP yang sama (baik awalan 62 maupun 0).
   * Menjamin konsistensi status chat di seluruh record customer.
   */
  public async setChatLabelFlag(
    phone: string,
    flag: 'is_admin_labeled' | 'is_hold_labeled',
    value: boolean
  ): Promise<void> {
    const raw = phone.replace(/\D/g, '');
    const clean = raw.startsWith('62') ? raw.slice(2) : raw.startsWith('0') ? raw.slice(1) : raw;
    const formats = [`62${clean}`, `0${clean}`, clean];

    try {
      await prisma.customer.updateMany({
        where: {
          phone: { in: formats },
        },
        data: {
          [flag]: value,
          labels_synced_at: new Date(),
        },
      });
    } catch (e) {
      if (!isTestRuntime()) {
        console.error('[CustomerService] setChatLabelFlag DB failed (fail-fast, no memory fallback in prod):', (e as Error)?.message);
        throw e;
      }
      for (const fmt of formats) {
        if (memoryCustomers.has(fmt)) {
          const cust = memoryCustomers.get(fmt);
          cust[flag] = value;
          cust.labels_synced_at = new Date();
        }
      }
    }
  }

  private static staffPhoneCache = new Map<string, { phones: Set<string>; expiresAt: number }>();
  private static readonly STAFF_PHONE_CACHE_TTL_MS = 60_000;

  /** Invalidate cache nomor staf per tenant (dipanggil saat CRUD Staff). */
  public invalidateStaffPhoneCache(tenantId?: string): void {
    if (tenantId) {
      CustomerService.staffPhoneCache.delete(tenantId);
    } else {
      CustomerService.staffPhoneCache.clear();
    }
  }

  /** Cek nomor staf aktif (cache 60s). GC fail-closed; opt-out failOpenOnDbError hanya klasifikasi non-transaksional. */
  public async isStaffPhoneInTenant(phone: string, tenantId: string = DEFAULT_TENANT_ID, opts?: { failOpenOnDbError?: boolean }): Promise<boolean> {
    if (!phone) return false;
    try {
      const { normalizePhoneToE164 } = await import('./capi.service');
      const target = normalizePhoneToE164(phone);
      if (!target) return false;

      const now = Date.now();
      const cached = CustomerService.staffPhoneCache.get(tenantId);
      if (cached && cached.expiresAt > now) {
        return cached.phones.has(target);
      }

      const staffRows = await prisma.staff.findMany({
        where: { tenant_id: tenantId, active: true },
        select: { phone: true },
      });
      if (!Array.isArray(staffRows)) return false;

      const phoneSet = new Set<string>();
      for (const row of staffRows) {
        const norm = normalizePhoneToE164(row?.phone || '');
        if (norm) phoneSet.add(norm);
      }
      CustomerService.staffPhoneCache.set(tenantId, {
        phones: phoneSet,
        expiresAt: now + CustomerService.STAFF_PHONE_CACHE_TTL_MS,
      });
      return phoneSet.has(target);
    } catch {
      // GC fail-closed; opt-out eksplisit hanya klasifikasi.
      return opts?.failOpenOnDbError ? false : true;
    }
  }

  /**
   * Set atau cabut flag `is_internal_staff` pada record customer yang nomornya
   * cocok (normalisasi E.164). Idempoten & best-effort.
   */
  public async syncInternalStaffCustomerFlag(
    phone: string,
    isInternalStaff: boolean,
    tenantId: string = DEFAULT_TENANT_ID
  ): Promise<void> {
    try {
      const { normalizePhoneToE164 } = await import('./capi.service');
      const target = normalizePhoneToE164(phone);
      if (!target) return;
      const repo = (await import('../repositories/customer.repository')).getCustomerRepository();
      const candidates: any[] = [];
      try {
        const byNorm = await prisma.customer.findMany({
          where: { tenant_id: tenantId },
          select: { id: true, phone: true, is_internal_staff: true },
        });
        if (Array.isArray(byNorm)) candidates.push(...byNorm);
      } catch (_scErr3) {
        logBestEffortError('customer.customer_findMany', _scErr3);
      }
      for (const c of candidates) {
        if (normalizePhoneToE164(c?.phone || '') !== target) continue;
        if (Boolean(c.is_internal_staff) === isInternalStaff) continue;
        await repo.update(c.id, { is_internal_staff: isInternalStaff } as any, tenantId);
      }
    } catch (err: any) {
      console.warn('[CustomerService] syncInternalStaffCustomerFlag error:', err?.message);
    }
  }

  /**
   * Menandai seluruh record customer yang nomornya cocok dengan nomor staf
   * (tenant yang sama) sebagai `is_internal_staff` (koordinasi internal, bukan pelanggan).
   * Normalisasi digit reuse `normalizePhoneToE164` â€” tanpa regex hafalan baru.
   * Idempoten & best-effort (dipanggil saat staf dibuat).
   */
  public async markInternalStaffCustomer(
    phone: string,
    tenantId: string = DEFAULT_TENANT_ID
  ): Promise<void> {
    await this.syncInternalStaffCustomerFlag(phone, true, tenantId);
  }

  /**
   * Backfill idempoten seluruh staf aktif pada tenant ke `Customer.is_internal_staff`.
   */
  public async reconcileAllStaffCustomerFlags(
    tenantId: string = DEFAULT_TENANT_ID
  ): Promise<number> {
    try {
      const { normalizePhoneToE164 } = await import('./capi.service');
      const staffRows = await prisma.staff.findMany({
        where: { tenant_id: tenantId, active: true },
        select: { phone: true },
      });
      if (!Array.isArray(staffRows) || staffRows.length === 0) return 0;
      const staffSet = new Set(
        staffRows.map((s) => normalizePhoneToE164(s?.phone || '')).filter(Boolean)
      );
      if (staffSet.size === 0) return 0;

      const customers = await prisma.customer.findMany({
        where: { tenant_id: tenantId, is_internal_staff: false },
        select: { id: true, phone: true },
      });
      let updated = 0;
      const repo = (await import('../repositories/customer.repository')).getCustomerRepository();
      for (const c of customers) {
        if (staffSet.has(normalizePhoneToE164(c?.phone || ''))) {
          await repo.update(c.id, { is_internal_staff: true } as any, tenantId);
          updated++;
        }
      }
      return updated;
    } catch {
      return 0;
    }
  }

  public async setLabelFlags(
    phone: string,
    flags: { isAdminLabeled?: boolean; isHoldLabeled?: boolean },
    tenantId: string,
    opts?: { holdLabelId?: string | null; adminLabelId?: string | null }
  ): Promise<void> {
    const data: any = { labels_synced_at: new Date() };
    if (flags.isAdminLabeled !== undefined) data.is_admin_labeled = flags.isAdminLabeled;
    if (flags.isHoldLabeled !== undefined) data.is_hold_labeled = flags.isHoldLabeled;

    // Tenant-scoped update via Repository (fail-closed di produksi).
    // Sinkronkan juga cache baca memoryCustomers karena kode yang belum termigrasi
    // masih membacanya langsung (akan hilang seluruhnya setelah Fase 5c).
    const repo = (await import('../repositories/customer.repository')).getCustomerRepository();
    let customerId: string | null = null;
    try {
      const rec = await repo.findByPhone(phone, tenantId);
      customerId = rec?.id ?? null;
    } catch (e) {
      logBestEffortError('customer.setLabelFlags.findCustomer', e);
    }

    const lockKey = `label-state:${tenantId}:${customerId ?? phone}`;
    await customerLabelStateService.runExclusive(lockKey, async () => {
      await repo.updateManyByPhoneTenant(phone, tenantId, data);
      const cust = memoryCustomers.get(phone);
      if (cust && cust.tenant_id === tenantId) {
        if (flags.isAdminLabeled !== undefined) cust.is_admin_labeled = flags.isAdminLabeled;
        if (flags.isHoldLabeled !== undefined) cust.is_hold_labeled = flags.isHoldLabeled;
        cust.labels_synced_at = new Date();
      }

      if (customerId) {
        await customerLabelStateService.syncFlagsToRows({
          tenantId,
          customerId,
          isHoldLabeled: flags.isHoldLabeled,
          isAdminLabeled: flags.isAdminLabeled,
          holdLabelId: opts?.holdLabelId,
          adminLabelId: opts?.adminLabelId,
        });
      }
    });

    // Fase 1.3: hook auto-skip â€” tenant-isolated, best-effort, SKIPPED kanonis
    if (flags.isAdminLabeled === true) {
      try {
        const rec = customerId ? { id: customerId } : await repo.findByPhone(phone, tenantId);
        if (rec?.id) {
          const { followUpService } = await import('./follow-up.service');
          await followUpService.skipFollowUpsForBypassCustomer(rec.id, tenantId);
        }
      } catch (_scErr2) { logBestEffortError('customer.followup', _scErr2); }
    }
  }

  /**
   * Terapkan perubahan asosiasi label (inbound WAHA / source-of-truth label row)
   * secara generik: upsert/delete customer_labels, lalu turunkan boolean Hold/Admin
   * hanya bila label yang berubah termasuk kategori Hold/Admin.
   *
   * Error DB dilempar agar caller (webhook handler) bisa retry.
   */
  public async applyCustomerLabelAssociation(args: {
    tenantId: string;
    phone: string;
    labelId: string;
    labelName: string;
    added: boolean;
  }): Promise<void> {
    const { tenantId, phone, labelId, labelName, added } = args;
    const repo = (await import('../repositories/customer.repository')).getCustomerRepository();
    const customer = await repo.findByPhone(phone, tenantId);
    if (!customer?.id) {
      console.warn(`[LABEL STATE] Customer ${phone} (tenant=${tenantId}) tidak ditemukan, skip applyCustomerLabelAssociation labelId=${labelId}`);
      return;
    }

    const lockKey = `label-state:${tenantId}:${customer.id}`;
    await customerLabelStateService.runExclusive(lockKey, async () => {
      await customerLabelStateService.applyLabelAssociationRowChange({
        customerId: customer.id,
        labelId,
        added,
      });

      const changedFlags = classifyInternalLabelFlags(labelName);
      const now = new Date();

      if (changedFlags.isHold || changedFlags.isAdmin) {
        const rows = await prisma.customerLabel.findMany({
          where: { customer_id: customer.id },
          include: { label: { select: { name: true } } },
        });
        const names = rows.map((r: any) => r.label?.name || '').filter(Boolean);
        const derived = deriveLabelFlagsFromNames(names);

        await repo.update(customer.id, {
          is_hold_labeled: derived.isHold,
          is_admin_labeled: derived.isAdmin,
          labels_synced_at: now,
        }, tenantId);

        const mem = memoryCustomers.get(phone);
        if (mem && mem.tenant_id === tenantId) {
          mem.is_hold_labeled = derived.isHold;
          mem.is_admin_labeled = derived.isAdmin;
          mem.labels_synced_at = now;
        }
        const memById = memoryCustomers.get(customer.id);
        if (memById && memById.tenant_id === tenantId) {
          memById.is_hold_labeled = derived.isHold;
          memById.is_admin_labeled = derived.isAdmin;
          memById.labels_synced_at = now;
        }

        if (derived.isAdmin) {
          try {
            const { followUpService } = await import('./follow-up.service');
            await followUpService.skipFollowUpsForBypassCustomer(customer.id, tenantId);
          } catch (_scErr2) { logBestEffortError('customer.followup', _scErr2); }
        }
      } else {
        await repo.update(customer.id, { labels_synced_at: now } as any, tenantId);
        const mem = memoryCustomers.get(phone);
        if (mem && mem.tenant_id === tenantId) mem.labels_synced_at = now;
        const memById = memoryCustomers.get(customer.id);
        if (memById && memById.tenant_id === tenantId) memById.labels_synced_at = now;
      }
    });
  }

  /**
   * Turunkan boolean Hold/Admin dari baris label yang terpasang (row -> boolean).
   * Tidak menulis customer_labels. Dipakai jalur row-authoritative (labels route).
   */
  public async syncFlagsFromAssignedLabels(
    customerId: string,
    tenantId: string,
    assignedLabels?: Array<{ name: string }>
  ): Promise<{ isHold: boolean; isAdmin: boolean }> {
    const repo = (await import('../repositories/customer.repository')).getCustomerRepository();
    let names: string[];
    if (assignedLabels) {
      names = assignedLabels.map((l) => l.name).filter(Boolean);
    } else {
      const rows = await prisma.customerLabel.findMany({
        where: { customer_id: customerId },
        include: { label: { select: { name: true } } },
      });
      names = rows.map((r: any) => r.label?.name || '').filter(Boolean);
    }

    const derived = deriveLabelFlagsFromNames(names);
    const lockKey = `label-state:${tenantId}:${customerId}`;

    await customerLabelStateService.runExclusive(lockKey, async () => {
      const now = new Date();
      await repo.update(customerId, {
        is_hold_labeled: derived.isHold,
        is_admin_labeled: derived.isAdmin,
        labels_synced_at: now,
      }, tenantId);

      // Sinkronkan cache memori (cari by id, lalu by phone)
      const memById = memoryCustomers.get(customerId);
      if (memById && memById.tenant_id === tenantId) {
        memById.is_hold_labeled = derived.isHold;
        memById.is_admin_labeled = derived.isAdmin;
        memById.labels_synced_at = now;
        if (memById.phone) {
          const memByPhone = memoryCustomers.get(memById.phone);
          if (memByPhone && memByPhone.tenant_id === tenantId) {
            memByPhone.is_hold_labeled = derived.isHold;
            memByPhone.is_admin_labeled = derived.isAdmin;
            memByPhone.labels_synced_at = now;
          }
        }
      } else {
        // fallback: scan by id
        for (const [, cust] of memoryCustomers.entries()) {
          if (cust?.id === customerId && cust?.tenant_id === tenantId) {
            cust.is_hold_labeled = derived.isHold;
            cust.is_admin_labeled = derived.isAdmin;
            cust.labels_synced_at = now;
          }
        }
      }
    });

    if (derived.isAdmin) {
      try {
        const { followUpService } = await import('./follow-up.service');
        await followUpService.skipFollowUpsForBypassCustomer(customerId, tenantId);
      } catch (_scErr2) { logBestEffortError('customer.followup', _scErr2); }
    }

    return derived;
  }

  /**
   * Cari customer berdasarkan nomor telepon unik dan tenantId, atau buat record baru jika belum ada.
   */
  public async getOrCreateCustomer(
    phone: string,
    name: string | undefined,
    tenantId: string,
    options?: { skipFollowUpScheduling?: boolean }
  ): Promise<any> {
    // PLAN 8 FASE 5a: persistensi via Repository seam. Adapter Postgres melempar
    // error DB (fail-closed); adapter InMemory (test) tidak pernah melempar.
    // TIDAK ADA lagi pembuatan objek mock diam-diam saat DB mati di produksi.
    const repo = (await import('../repositories/customer.repository')).getCustomerRepository();
    const isSandbox = isDummyOrTestContact(phone, name);
    const isStaffPhone = await this.isStaffPhoneInTenant(phone, tenantId, { failOpenOnDbError: true }); // fail-open: klasifikasi record, bukan aksi transaksional
    // Gerbang SEAM TULIS (fondasional): nama mentah dari buku telepon WAHA /
    // pushname / booking SELALU dibersihkan dari noise toponimi sebelum persist.
    const safeName = sanitizeCustomerNameForStorage(name);

    let customer = await repo.findByPhone(phone, tenantId);
    let isNewlyCreated = false;

    // SEC-AUDIT-14: customer yang sebelumnya di-arsipkan (/reset) akan di-revive
    // saat nomor yang sama mengirim pesan baru (soft-delete, bukan data hilang).
    if (customer && (customer as any).deleted_at) {
      try {
        customer = await repo.update(customer.id, { deleted_at: null, status: 'active' } as any, tenantId);
      } catch (_scErr2) {
        logBestEffortError('customer.best_effort', _scErr2);
      }
    }

    if (!customer) {
      // Skema: @@unique([tenant_id, phone]) â€” nomor boleh ada di tenant berbeda.
      // Create atomic; bila race (P2002) â†’ re-read dalam tenant (bukan global).
      const rawPushName = typeof name === 'string' && name.trim() ? name.trim() : null;
      const isPushnameGeneric = !safeName || isGenericCustomerName(safeName, { strictPushnameGate: true });
      const initialName = isPushnameGeneric ? null : safeName;
      const initialSource = initialName ? 'pushname' : null;

      try {
        customer = await repo.create({
          tenant_id: tenantId,
          phone,
          name: initialName,
          name_source: initialSource,
          whatsapp_push_name: rawPushName,
          is_sandbox_test: isSandbox,
          is_internal_staff: isStaffPhone,
        });
        isNewlyCreated = true;
      } catch (createErr: any) {
        const code = createErr?.code || createErr?.cause?.code;
        if (code === 'P2002') {
          customer = await repo.findByPhone(phone, tenantId);
          if (!customer) throw createErr;
        } else {
          throw createErr;
        }
      }

      // skipFollowUpScheduling: true saat dipanggil dari migration service
      // agar legacy customer tidak mendapat follow-up NO_PURCHASE yang tidak relevan.
      if (isNewlyCreated && customer && !options?.skipFollowUpScheduling && !isSandbox && !isStaffPhone && !customer.is_internal_staff && !customer.is_admin_labeled && !hasBypassLabel(customer)) {
        try {
          const { followUpService } = await import('./follow-up.service');
          await followUpService.createNoPurchaseFollowUps(customer.id, tenantId);
        } catch (err) {
          console.error('[Customer Service] Failed to trigger follow-up creation:', err);
        }
      }
    } else if (!customer.is_sandbox_test && isSandbox) {
      // Otomatis sinkronkan flag jika nomor/nama terdeteksi dummy
      try {
        customer = await repo.update(customer.id, { is_sandbox_test: true }, tenantId);
      } catch (_) { logBestEffortError('customer.best_effort', _); }
    } else if (!customer.is_internal_staff && isStaffPhone) {
      // Otomatis sinkronkan flag jika nomor terdaftar sebagai staf aktif
      try {
        customer = await repo.update(customer.id, { is_internal_staff: true } as any, tenantId);
      } catch (_) { logBestEffortError('customer.best_effort', _); }
    }

    memoryCustomers.set(phone, customer);
    if (customer?.id) memoryCustomers.set(customer.id, customer);
    return customer;
  }

  /**
   * Update detail data lokasi dan ongkir customer
   */
  public async updateCustomerLocation(
    customerId: string,
    data: {
      address?: string;
      landmark?: string;
      kelurahan?: string;
      kecamatan?: string;
      kota?: string;
      lat?: number;
      lng?: number;
      distanceKm?: number;
      ongkir?: number;
      isOutOfCoverage?: boolean;
      zipcode?: string;
      isNativePin?: boolean;
      locationSource?: LocationSource;
      isEstimatedCentroid?: boolean;
      labelSource?: 'boundary' | 'centroid' | 'user_stated' | 'manual_staff';
      /**
       * Override eksplisit (tombol "Perbarui Titik Lokasi") untuk customer yang
       * benar-benar pindah rumah. DILARANG di-set true oleh jalur otomatis.
       */
      forceUpdateGps?: boolean;
      /**
       * Pilihan alamat tersimpan (buku alamat). Bila ID valid milik customer ini,
       * koordinat/wilayah diambil dari entri tersebut dan dianggap PINDAH RUMAH
       * eksplisit (boleh melewati penguncian pin presisi lama). Sumber deterministik,
       * BUKAN pencocokan kalimat.
       */
      savedAddressId?: string;
      /** Provenance pin GPS (Fase 6C) â†’ preferences.location_pin_*; BUKAN location_accuracy_m. */
      pinMeta?: { kind: string; isLive?: boolean; accuracyM?: number | null };
    },
    tenantId: string
  ): Promise<any> {
    // Gerbang SEAM TULIS (Fase 165b): kolom `kelurahan` DILARANG diisi detail
    // alamat jalan/perumahan/URL (jalur form reservasi mengirim field "Alamat").
    // Dihitung di luar try agar jalur fallback memori juga memakai nilai bersih.
    const safeKelurahanRaw = data.kelurahan;
    let safeKelurahan = safeKelurahanRaw !== undefined
      ? sanitizeKelurahanInput(safeKelurahanRaw)
      : undefined;
    let safeKecamatan = data.kecamatan?.trim() || undefined;

        // Normalisasi wilayah koma/composite (misal "pacar Keling, Tambaksari")
    if (safeKecamatan && /[,/;]/.test(safeKecamatan)) {
      const split = splitWilayahComposite(safeKecamatan);
      if (split.kecamatan) {
        safeKecamatan = split.kecamatan;
        if (!safeKelurahan && split.kelurahan) {
          safeKelurahan = split.kelurahan;
        }
        if (!data.kota && split.kota) {
          data.kota = split.kota;
        }
      }
    }
    try {
      const existing = await prisma.customer.findFirst({
        where: { id: customerId, tenant_id: tenantId },
      });
      if (!existing) {
        throw new Error(`Customer ${customerId} not found for tenant ${tenantId}`);
      }

      // Pilihan alamat tersimpan = pindah rumah EKSPLISIT deterministik (bukan
      // tebakan kalimat): ambil koordinat/wilayah dari entri buku alamat.
      const savedEntry = data.savedAddressId
        ? parseSavedAddresses(existing.preferences).find((a) => a.id === data.savedAddressId)
        : undefined;
      if (savedEntry) {
        data = {
          ...data,
          kelurahan: savedEntry.kelurahan ?? data.kelurahan,
          kecamatan: savedEntry.kecamatan ?? data.kecamatan,
          kota: savedEntry.kota ?? data.kota,
          lat: savedEntry.lat ?? data.lat,
          lng: savedEntry.lng ?? data.lng,
          distanceKm: savedEntry.distanceKm ?? data.distanceKm,
          ongkir: savedEntry.ongkir ?? data.ongkir,
          locationSource: (savedEntry.locationSource as LocationSource | null) ?? data.locationSource,
        };
      }
      const explicitMove = data.forceUpdateGps === true || Boolean(savedEntry);

      // GPS PRIORITY GUARD (fondasional): customer dengan koordinat PRESISI
      // (pin GPS asli / shareloc / link Maps ber-koordinat â†’ location_source
      // 'gps_pin' ATAU share_location_sent=true) TIDAK BOLEH ditimpa oleh hasil
      // geocoding teks / sentroid gazetteer. Update hanya sah bila datang dari
      // pin GPS baru (isNativePin / locationSource gps_pin), pilih alamat tersimpan,
      // atau override eksplisit (forceUpdateGps).
      const isNewGpsInput = data.isNativePin === true || data.locationSource === LocationSource.gps_pin;
      const preserveExactGps = CustomerService.isPreciseGps(existing) && !isNewGpsInput && !explicitMove;
      // Saat pin presisi dipertahankan dan TIDAK ada teks alamat baru, input
      // wilayah hanya boleh menjadi metadata kartu â€” DILARANG menimpa wilayah
      // root. Ini menutup hybrid write "koordinat Karangpilang + teks Buduran".
      const hasExplicitAddressText = Boolean(String((data as any)?.address ?? '').trim());
      // Root region FREEZE selama pin presisi dipertahankan. Teks alamat baru
      // tetap boleh membuat/memperbarui KARTU, tetapi tidak boleh mengubah
      // wilayah profil root (anti data hibrida "koordinat A + teks B").
      const freezePreservedRegion = preserveExactGps;

      const effectiveLat = preserveExactGps
        ? existing.lat
        : data.lat !== undefined
          ? CustomerService.toNumberOrNull(data.lat)
          : existing.lat;
      const effectiveLng = preserveExactGps
        ? existing.lng
        : data.lng !== undefined
          ? CustomerService.toNumberOrNull(data.lng)
          : existing.lng;
      const effectiveDistance = preserveExactGps
        ? existing.distance_km
        : data.distanceKm !== undefined
          ? data.distanceKm
          : existing.distance_km;
      const effectiveOngkir = preserveExactGps
        ? existing.ongkir
        : data.ongkir !== undefined
          ? data.ongkir
          : existing.ongkir;

      // Sumber lokasi: eksplisit bila diberikan; selain itu diturunkan deterministik
      // (pin GPS asli â†’ gps_pin, koordinat hasil teks/gazetteer â†’ estimated_area).
      // Saat koordinat presisi dipertahankan (preserveExactGps), sumber lama TIDAK diubah.
      const effectiveSource: LocationSource | undefined = preserveExactGps
        ? (existing.location_source as LocationSource | null) ?? undefined
        : data.locationSource
          ? data.locationSource
          : data.isNativePin
            ? LocationSource.gps_pin
            : data.lat !== undefined || data.lng !== undefined
              ? LocationSource.estimated_area
              : undefined;

      // LABEL OVERWRITE GUARD:
      // Label hasil estimasi centroid (isEstimatedCentroid: true / labelSource: 'centroid')
      // DILARANG menimpa kelurahan/kecamatan yang sudah ada bila:
      // 1. Profil customer sudah memiliki kecamatan yang valid, DAN
      // 2. Kecamatan yang baru berbeda dengan kecamatan profil lama, DAN
      // 3. Bukan perpindahan eksplisit (explicitMove === false).
      let finalKelurahan = freezePreservedRegion
        ? existing.kelurahan
        : (safeKelurahan ?? existing.kelurahan);
      let finalKecamatan = freezePreservedRegion
        ? existing.kecamatan
        : (safeKecamatan ?? existing.kecamatan);
      const finalKota = freezePreservedRegion ? existing.kota : (data.kota ?? existing.kota);
      let labelConflict: any = null;

      const isCentroidEstimate = (data as any)?.isEstimatedCentroid === true || (data as any)?.labelSource === 'centroid';
      const hasExistingKec = Boolean(existing.kecamatan && existing.kecamatan.trim());

      if (isCentroidEstimate && hasExistingKec && !explicitMove && safeKecamatan) {
        const normKec = (s?: string | null) => String(s ?? '').trim().toLowerCase();
        if (normKec(safeKecamatan) !== normKec(existing.kecamatan)) {
          console.warn(`[LABEL GUARD] Centroid estimate (${safeKecamatan}) rejected against existing customer region (${existing.kecamatan}) for customer ${customerId}`);
          finalKecamatan = existing.kecamatan;
          finalKelurahan = existing.kelurahan ?? safeKelurahan ?? null;
          labelConflict = {
            existingKecamatan: existing.kecamatan,
            rejectedCentroidKecamatan: safeKecamatan,
            rejectedCentroidKelurahan: safeKelurahan,
            detectedAt: new Date().toISOString(),
          };
        }
      }

      const updated = await getCustomerRepository().update(
        customerId,
        {
          kelurahan: finalKelurahan,
          kecamatan: finalKecamatan,
          kota: finalKota,
          lat: effectiveLat,
          lng: effectiveLng,
          distance_km: effectiveDistance,
          ongkir: effectiveOngkir,
          is_out_of_coverage: data.isOutOfCoverage ?? false,
          zipcode: data.zipcode ?? existing.zipcode,
          ...(effectiveSource !== undefined ? { location_source: effectiveSource } : {}),
        },
        tenantId
      );

      // P2-5: seam atomik â€” tulis history + audit (jangan campur nama-teks + koordinat-GPS parsial)
      try {
        const prevPrefs = (existing.preferences as any) || {};
        const hist: any[] = Array.isArray(prevPrefs.location_history) ? prevPrefs.location_history : [];
        const entry = {
          kelurahan: finalKelurahan,
          kecamatan: finalKecamatan,
          kota: finalKota,
          lat: effectiveLat,
          lng: effectiveLng,
          distance_km: effectiveDistance,
          ongkir: effectiveOngkir,
          source: effectiveSource || existing.location_source || null,
          timestamp: new Date().toISOString(),
        };
        const rawAddr = (data as any)?.address?.trim();
        const rawLandmark = (data as any)?.landmark?.trim();
        await getCustomerRepository().update(
          customerId,
          {
            preferences: {
              ...prevPrefs,
              ...(rawAddr ? { address: rawAddr, full_address: rawAddr } : {}),
              ...(rawLandmark ? { landmark: rawLandmark } : {}),
              ...(labelConflict ? { address_label_conflict: labelConflict } : {}),
              location_history: [...hist.slice(-9), entry],
              location_updated_at: new Date().toISOString(),
              ...(data.pinMeta ? {
                location_pin_source: data.pinMeta.kind,
                location_pin_is_live: data.pinMeta.isLive === true,
                location_pin_accuracy_m: data.pinMeta.accuracyM ?? null,
                location_pin_captured_at: new Date().toISOString(),
              } : {}),
            } as any,
          },
          tenantId
        );
      } catch (_scErr3) { logBestEffortError('customer.best_effort', _scErr3); }
      try {
        const { auditService } = await import('./audit.service');
        await auditService.logAdminAction({
          apiKey: 'SYSTEM',
          adminIdentity: 'SYSTEM_LOCATION_SEAM',
          action: 'CUSTOMER_LOCATION_UPDATE',
          targetId: customerId,
          payload: { kelurahan: finalKelurahan, kecamatan: finalKecamatan, kota: finalKota, lat: effectiveLat, lng: effectiveLng },
          tenantId,
        } as any).catch((_scErr3) => logBestEffortError('customer.audit_log', _scErr3));
      } catch (_scErr3) { logBestEffortError('customer.audit_log', _scErr3); }

      // Auto-sync Google Contacts jika kelurahan / kecamatan diperbarui
      if (safeKelurahan || safeKecamatan) {
        import('./google-contacts.service')
          .then(({ googleContactsService }) => {
            googleContactsService.syncCustomer(tenantId, customerId, { trigger: 'chat' }).catch((_scErr3) => logBestEffortError('customer.google_contacts', _scErr3));
          })
          .catch((_scErr2) => logBestEffortError('customer.google_contacts', _scErr2));
      }

      // Sinkronkan lokasi tulis ke buku alamat (deterministik). Pada mode
      // preserve pin (teks area rumah-2), catat area BARU sebagai estimated_area
      // tanpa menyentuh pin root (anti data hibrida).
      try {
        const existingCards = parseSavedAddresses(existing.preferences);
        const singleCard = existingCards.length === 1 ? existingCards[0] : null;
        const prevAddress = (data as any)?.address?.trim()
          || singleCard?.address
          || (existing.preferences as any)?.address
          || '';
        const prevLandmark = (data as any)?.landmark?.trim()
          || singleCard?.landmark
          || (existing.preferences as any)?.landmark
          || null;
        const writeLoc = savedEntry
          ? {
              address: prevAddress,
              landmark: prevLandmark,
              kelurahan: finalKelurahan,
              kecamatan: finalKecamatan,
              kota: finalKota,
              lat: effectiveLat,
              lng: effectiveLng,
              distanceKm: effectiveDistance,
              ongkir: effectiveOngkir,
              locationSource: (effectiveSource as any) ?? 'manual_staff',
              isPrimary: true,
            }
          : preserveExactGps
            ? {
                address: prevAddress,
                landmark: prevLandmark,
                kelurahan: finalKelurahan,
                kecamatan: finalKecamatan,
                kota: finalKota,
                lat: data.lat ?? null,
                lng: data.lng ?? null,
                distanceKm: data.distanceKm ?? null,
                ongkir: data.ongkir ?? null,
                locationSource: 'estimated_area' as const,
              }
            : {
                address: prevAddress,
                landmark: prevLandmark,
                kelurahan: finalKelurahan,
                kecamatan: finalKecamatan,
                kota: finalKota,
                lat: effectiveLat,
                lng: effectiveLng,
                distanceKm: effectiveDistance,
                ongkir: effectiveOngkir,
                locationSource: (effectiveSource as any) ?? (data.isNativePin ? 'gps_pin' : undefined),
                isPrimary: true,
              };
        const hasLoc = Boolean(
          finalKelurahan || finalKecamatan || finalKota || data.lat !== undefined || data.lng !== undefined || savedEntry
        );
        if (hasLoc && (!preserveExactGps || hasExplicitAddressText)) {
          await this.syncSavedAddressFromLocation(existing, tenantId, writeLoc as any);
        }
      } catch (syncErr) { await this.logAddressSyncFailure('updateCustomerLocation', tenantId, customerId, syncErr); }

      // Seam kanonis: selaraskan jadwal aktif ke alamat terbaru (anti ghost-address).
      await this.syncActiveReservationsAfterLocationChange(customerId, tenantId);

      return updated;
    } catch (error) {
      if (!isTestRuntime()) {
        console.error('[CustomerService] updateCustomerLocation DB failed (fail-fast):', (error as Error)?.message);
        throw error;
      }
      for (const [phone, cust] of memoryCustomers.entries()) {
        if (cust.id === customerId && cust.tenant_id === tenantId) {
          const savedEntry = data.savedAddressId
            ? parseSavedAddresses(cust.preferences).find((a) => a.id === data.savedAddressId)
            : undefined;
          const d = savedEntry
            ? {
                ...data,
                kelurahan: savedEntry.kelurahan ?? data.kelurahan,
                kecamatan: savedEntry.kecamatan ?? data.kecamatan,
                kota: savedEntry.kota ?? data.kota,
                lat: savedEntry.lat ?? data.lat,
                lng: savedEntry.lng ?? data.lng,
                distanceKm: savedEntry.distanceKm ?? data.distanceKm,
                ongkir: savedEntry.ongkir ?? data.ongkir,
                locationSource: (savedEntry.locationSource as LocationSource | null) ?? data.locationSource,
              }
            : data;
          const explicitMove = d.forceUpdateGps === true || Boolean(savedEntry);
          const isNewGpsInput = d.isNativePin === true || d.locationSource === LocationSource.gps_pin;
          const preserveGps = CustomerService.isPreciseGps(cust) && !isNewGpsInput && !explicitMove;
          const hasExplicitAddressTextMem = Boolean(String((d as any)?.address ?? '').trim());
          const freezeMemRegion = preserveGps;
          const effLat = preserveGps ? cust.lat : (d.lat !== undefined ? (CustomerService.toNumberOrNull(d.lat) ?? cust.lat) : cust.lat);
          const effLng = preserveGps ? cust.lng : (d.lng !== undefined ? (CustomerService.toNumberOrNull(d.lng) ?? cust.lng) : cust.lng);
          const effDist = preserveGps ? cust.distance_km : (d.distanceKm !== undefined ? d.distanceKm : cust.distance_km);
          const effOngkir = preserveGps ? cust.ongkir : (d.ongkir !== undefined ? d.ongkir : cust.ongkir);
          const effSource = preserveGps
            ? cust.location_source
            : d.locationSource
              ? d.locationSource
              : d.isNativePin
                ? LocationSource.gps_pin
                : (d.lat !== undefined || d.lng !== undefined)
                  ? LocationSource.estimated_area
                  : cust.location_source;
          const currentPrefs = (cust.preferences as any) || {};
          if ((d as any)?.address) {
            currentPrefs.address = (d as any).address;
            currentPrefs.full_address = (d as any).address;
          }
          let memSafeKel = freezeMemRegion
            ? cust.kelurahan
            : (savedEntry?.kelurahan ?? safeKelurahan ?? cust.kelurahan);
          let memSafeKec = freezeMemRegion
            ? cust.kecamatan
            : (savedEntry?.kecamatan ?? safeKecamatan ?? cust.kecamatan);
          const memSafeKota = freezeMemRegion
            ? cust.kota
            : (savedEntry?.kota ?? d.kota ?? cust.kota);

          const isMemCentroidEstimate = (d as any)?.isEstimatedCentroid === true || (d as any)?.labelSource === 'centroid';
          const hasMemExistingKec = Boolean(cust.kecamatan && cust.kecamatan.trim());
          if (isMemCentroidEstimate && hasMemExistingKec && !explicitMove && safeKecamatan) {
            const normKec = (s?: string | null) => String(s ?? '').trim().toLowerCase();
            if (normKec(safeKecamatan) !== normKec(cust.kecamatan)) {
              memSafeKec = cust.kecamatan;
              memSafeKel = cust.kelurahan || safeKelurahan;
              currentPrefs.address_label_conflict = {
                existingKecamatan: cust.kecamatan,
                rejectedCentroidKecamatan: safeKecamatan,
                rejectedCentroidKelurahan: safeKelurahan,
                detectedAt: new Date().toISOString(),
              };
            }
          }
          const pinMeta = (d as any).pinMeta;
          if (pinMeta) Object.assign(currentPrefs, {
            location_pin_source: pinMeta.kind,
            location_pin_is_live: pinMeta.isLive === true,
            location_pin_accuracy_m: pinMeta.accuracyM ?? null,
            location_pin_captured_at: new Date().toISOString(),
          });
          Object.assign(cust, {
            kelurahan: memSafeKel,
            kecamatan: memSafeKec,
            kota: memSafeKota,
            lat: effLat,
            lng: effLng,
            distance_km: effDist,
            ongkir: effOngkir,
            is_out_of_coverage: d.isOutOfCoverage ?? cust.is_out_of_coverage,
            zipcode: d.zipcode !== undefined ? d.zipcode : cust.zipcode,
            ...(effSource !== undefined ? { location_source: effSource } : {}),
            preferences: currentPrefs,
            updated_at: new Date(),
          });
          if (d.isNativePin) cust.share_location_sent = true;
          // Sinkronkan ke buku alamat (best-effort â€” jangan gagalkan update lokasi).
          try {
            const existingCards = parseSavedAddresses(cust.preferences);
            const singleCard = existingCards.length === 1 ? existingCards[0] : null;
            const prevAddress = (d as any)?.address || singleCard?.address || (cust.preferences as any)?.address || '';
            const writeLoc = savedEntry
              ? {
                  address: prevAddress,
                  kelurahan: memSafeKel,
                  kecamatan: memSafeKec,
                  kota: memSafeKota,
                  lat: effLat,
                  lng: effLng,
                  distanceKm: effDist,
                  ongkir: effOngkir,
                  locationSource: (effSource as any) ?? 'manual_staff',
                  isPrimary: true,
                }
              : preserveGps
                ? {
                    address: prevAddress,
                    kelurahan: memSafeKel,
                    kecamatan: memSafeKec,
                    kota: memSafeKota,
                    lat: d.lat ?? null,
                    lng: d.lng ?? null,
                    distanceKm: d.distanceKm ?? null,
                    ongkir: d.ongkir ?? null,
                    locationSource: 'estimated_area' as const,
                  }
                : {
                    address: prevAddress,
                    kelurahan: memSafeKel,
                    kecamatan: memSafeKec,
                    kota: memSafeKota,
                    lat: effLat,
                    lng: effLng,
                    distanceKm: effDist,
                    ongkir: effOngkir,
                    locationSource: (effSource as any) ?? undefined,
                    isPrimary: true,
                  };
            const hasLoc = Boolean(
              memSafeKel || memSafeKec || memSafeKota || d.lat !== undefined || d.lng !== undefined || savedEntry
            );
            if (hasLoc && (!preserveGps || hasExplicitAddressTextMem)) {
              await this.syncSavedAddressFromLocation(cust, tenantId, writeLoc as any);
            }
          } catch (syncErr) { await this.logAddressSyncFailure('updateCustomerLocation:memory', tenantId, customerId, syncErr); }
          // Seam kanonis (jalur memori): selaraskan jadwal aktif.
          await this.syncActiveReservationsAfterLocationChange(customerId, tenantId);
          return cust;
        }
      }
      return null;
    }
  }

  /**
   * Seam kanonis pengisian kode pos (non-destruktif).
   *
   * Hanya mengisi `Customer.zipcode` bila masih kosong. DILARANG menimpa kode
   * pos yang sudah ada. Dipakai oleh pipeline chat, enrichment background,
   * CAPI, dan lifecycle reservasi agar hanya ada satu jalur tulis kode pos.
   */
  public async updateCustomerZipcodeIfEmpty(
    customerId: string,
    zipcode: string | null | undefined,
    tenantId: string = DEFAULT_TENANT_ID
  ): Promise<boolean> {
    const zip = String(zipcode ?? '').trim();
    // Kode pos Indonesia = 5 digit. Tolak nilai kosong/placeholder.
    if (!customerId || !/^\d{5}$/.test(zip)) return false;

    const applyToMemory = (): boolean => {
      for (const [, cust] of memoryCustomers.entries()) {
        if (cust?.id === customerId && cust?.tenant_id === tenantId) {
          if (cust.zipcode) return false;
          cust.zipcode = zip;
          cust.updated_at = new Date();
          return true;
        }
      }
      return false;
    };

    try {
      const updated = await prisma.customer.updateMany({
        where: {
          id: customerId,
          tenant_id: tenantId,
          OR: [{ zipcode: null }, { zipcode: '' }],
        },
        data: { zipcode: zip },
      });
      return updated.count > 0;
    } catch (error) {
      if (!isTestRuntime()) {
        console.error(
          '[CustomerService] updateCustomerZipcodeIfEmpty DB failed (best-effort):',
          (error as Error)?.message
        );
        return false;
      }
      return applyToMemory();
    }
  }

  /**
   * Best-effort: selaraskan jadwal aktif ke alamat pelanggan terkini setelah
   * lokasi berubah. Delegasi penuh ke seam kanonis reservation-address-sync
   * (single source of truth) â€” tidak menduplikasi logika di sini.
   */
  private async syncActiveReservationsAfterLocationChange(customerId: string, tenantId: string): Promise<void> {
    try {
      const { syncActiveReservationsForCustomer } = await import('./reservation-address-sync.service');
      await syncActiveReservationsForCustomer({ tenantId, customerId });
    } catch (e) {
      // Tanpa throw (R-1, keputusan user): ~10 pemanggil tidak konsisten punya
      // try/catch; throw = risiko 500 webhook chat. Kegagalan di-log keras dan
      // ditutup test drift (S-4).
      console.error('[CustomerService] active reservation sync FAILED:', {
        customerId,
        message: (e as Error)?.message,
      });
    }
  }

  /**
   * Menandai bahwa customer pernah mengirimkan share-location native (pin GPS) di WhatsApp.
   * Dipakai untuk memutuskan apakah bot perlu meminta shareloc saat form reservasi dikirim.
   */
  public async markShareLocationSent(customerId: string, tenantId: string): Promise<any> {
    try {
      const updated = await getCustomerRepository().update(
        customerId,
        { share_location_sent: true },
        tenantId
      );
      memoryCustomers.set(updated.phone, updated);
      return updated;
    } catch (error) {
      const cust = Array.from(memoryCustomers.values()).find(
        (c) => c.id === customerId && c.tenant_id === tenantId
      );
      if (cust) {
        cust.share_location_sent = true;
        cust.updated_at = new Date();
      }
      return cust;
    }
  }

  /**
   * Meng-update alamat pending/sementara milik customer
   */
  public async updateCustomerPendingLocation(
    customerId: string,
    data: {
      kelurahan?: string | null;
      kecamatan?: string | null;
      kota?: string | null;
      lat?: number | null;
      lng?: number | null;
      zipcode?: string | null;
    },
    tenantId: string
  ): Promise<any> {
    try {
      const existing = await prisma.customer.findFirst({
        where: { id: customerId, tenant_id: tenantId },
      });
      if (!existing) {
        throw new Error(`Customer ${customerId} not found for tenant ${tenantId}`);
      }

      return await getCustomerRepository().update(
        customerId,
        {
          pending_kelurahan: data.kelurahan,
          pending_kecamatan: data.kecamatan,
          pending_kota: data.kota,
          pending_lat: CustomerService.toNumberOrNull(data.lat),
          pending_lng: CustomerService.toNumberOrNull(data.lng),
          pending_zipcode: data.zipcode,
        },
        tenantId
      );
    } catch (error) {
      // Fallback in-memory
      for (const [phone, cust] of memoryCustomers.entries()) {
        if (cust.id === customerId && cust.tenant_id === tenantId) {
          Object.assign(cust, {
            pending_kelurahan: data.kelurahan !== undefined ? data.kelurahan : cust.pending_kelurahan,
            pending_kecamatan: data.kecamatan !== undefined ? data.kecamatan : cust.pending_kecamatan,
            pending_kota: data.kota !== undefined ? data.kota : cust.pending_kota,
            pending_lat: CustomerService.toNumberOrNull(data.lat) ?? cust.pending_lat,
            pending_lng: CustomerService.toNumberOrNull(data.lng) ?? cust.pending_lng,
            pending_zipcode: data.zipcode !== undefined ? data.zipcode : cust.pending_zipcode,
            updated_at: new Date(),
          });
          return cust;
        }
      }
      return null;
    }
  }

  /**
   * Hapus snapshot customer dari memory fallback store (dipakai saat hard wipe /reset
   * supaya snapshot lama tidak memunculkan customer yang sudah dihapus dari DB).
   */
  public clearCustomerMemory(phone: string): void {
    memoryCustomers.delete(phone);
  }

  /**
   * Membersihkan data lokasi pending pada customer
   */
  public async clearPendingLocation(customerId: string, tenantId: string): Promise<any> {
    return this.updateCustomerPendingLocation(
      customerId,
      {
        kelurahan: null,
        kecamatan: null,
        kota: null,
        lat: null,
        lng: null,
        zipcode: null,
      },
      tenantId
    );
  }

  /**
   * Reset SELURUH lokasi customer (pending + confirmed) ke kosong.
   * Dipakai untuk reset penuh di CLI simulator / testing.
   */
  public async resetFullLocation(customerId: string, tenantId: string): Promise<any> {
    try {
      return await getCustomerRepository().update(
        customerId,
        {
          kelurahan: null,
          kecamatan: null,
          kota: null,
          lat: null,
          lng: null,
          zipcode: null,
          distance_km: null,
          ongkir: null,
          is_out_of_coverage: false,
          pending_kelurahan: null,
          pending_kecamatan: null,
          pending_kota: null,
          pending_lat: null,
          pending_lng: null,
          pending_zipcode: null,
        },
        tenantId
      );
    } catch (error) {
      // Memory fallback update
      for (const [phone, cust] of memoryCustomers.entries()) {
        if (cust.id === customerId && cust.tenant_id === tenantId) {
          Object.assign(cust, {
            kelurahan: null,
            kecamatan: null,
            kota: null,
            lat: null,
            lng: null,
            zipcode: null,
            distance_km: null,
            ongkir: null,
            is_out_of_coverage: false,
            pending_kelurahan: null,
            pending_kecamatan: null,
            pending_kota: null,
            pending_lat: null,
            pending_lng: null,
            pending_zipcode: null,
            updated_at: new Date(),
          });
          return cust;
        }
      }
      throw new Error(`Customer ${customerId} not found for tenant ${tenantId}`);
    }
  }

  /**
   * Mempromosikan data lokasi pending ke confirmed secara ATOMIC (prisma transaction)
   * serta menghitung ulang tarif ongkos kirim.
   */
  public async promotePendingLocation(
    customerId: string,
    pendingData: {
      pending_kelurahan: string;
      pending_kecamatan: string;
      pending_kota: string;
      pending_lat: number;
      pending_lng: number;
      pending_zipcode?: string | null;
    },
    deliveryCalculator: (coords: { lat: number; lng: number }) => Promise<{
      distanceKm: number;
      ongkir: number;
      isOutOfCoverage: boolean;
    }>,
    tenantId: string
  ): Promise<{ success: boolean; error?: string }> {
    try {
      // Koerce dulu: pending_lat/lng bisa string bila dibuat lewat jalur yang tidak
      // melewati normalize (mis. data lama / webhook payload string).
      const pendingLat = CustomerService.toNumberOrNull(pendingData.pending_lat);
      const pendingLng = CustomerService.toNumberOrNull(pendingData.pending_lng);
      if (pendingLat === null || pendingLng === null) {
        return { success: false, error: 'Koordinat pending tidak valid (bukan angka).' };
      }

      // Hitung rute/jarak & ongkir terlebih dahulu
      const delivery = await deliveryCalculator({
        lat: pendingLat,
        lng: pendingLng,
      });

      try {
        // Lakukan atomic transaction menggunakan Prisma
        await prisma.$transaction(async (tx) => {
          const existing = await tx.customer.findFirst({
            where: { id: customerId, tenant_id: tenantId },
          });
          if (!existing) {
            throw new Error(`Customer ${customerId} not found for tenant ${tenantId}`);
          }

          // Guard presisi: promosi pending TIDAK BOLEH mendegradasi pin GPS presisi
          // yang sudah dimiliki customer (koordinat pending berbasis teks hanyalah
          // estimasi wilayah). Bila customer sudah presisi, promosikan TEKS wilayah
          // saja â€” pertahankan lat/lng + jarak + ongkir + sumber presisi lama.
          const preservePendingGps = CustomerService.isPreciseGps(existing);

          await tx.customer.update({
            where: { id: customerId },
            data: {
              kelurahan: pendingData.pending_kelurahan,
              kecamatan: pendingData.pending_kecamatan,
              kota: pendingData.pending_kota,
              ...(preservePendingGps
                ? {}
                : {
                    lat: pendingLat,
                    lng: pendingLng,
                    zipcode: pendingData.pending_zipcode || null,
                    distance_km: delivery.distanceKm,
                    ongkir: delivery.ongkir,
                    is_out_of_coverage: delivery.isOutOfCoverage,
                  }),

              // Null-kan pending
              pending_kelurahan: null,
              pending_kecamatan: null,
              pending_kota: null,
              pending_lat: null,
              pending_lng: null,
              pending_zipcode: null,
            },
          });
        });
        return { success: true };
      } catch (dbError) {
        console.warn('[PROMOTE FALLBACK] Database transaction failed, using in-memory promotion fallback.');
        let found = false;
        for (const [phone, cust] of memoryCustomers.entries()) {
          if (cust.id === customerId && cust.tenant_id === tenantId) {
            const preservePendingGps = CustomerService.isPreciseGps(cust);
            Object.assign(cust, {
              kelurahan: pendingData.pending_kelurahan,
              kecamatan: pendingData.pending_kecamatan,
              kota: pendingData.pending_kota,
              ...(preservePendingGps
                ? {}
                : {
                    lat: pendingLat,
                    lng: pendingLng,
                    zipcode: pendingData.pending_zipcode || null,
                    distance_km: delivery.distanceKm,
                    ongkir: delivery.ongkir,
                    is_out_of_coverage: delivery.isOutOfCoverage,
                  }),

              pending_kelurahan: null,
              pending_kecamatan: null,
              pending_kota: null,
              pending_lat: null,
              pending_lng: null,
              pending_zipcode: null,
              updated_at: new Date(),
            });
            found = true;
            break;
          }
        }
        if (found) {
          return { success: true };
        }
        throw dbError;
      }
    } catch (error) {
      console.error('[PROMOTE TRANSACTION ERROR] Failed to promote pending location:', error);
      return { success: false, error: (error as Error).message };
    }
  }

  /**
   * Blokir customer secara manual / otomatis
   */
  public async blockCustomer(customerId: string, reason: string, tenantId: string): Promise<any> {
    try {
      return await getCustomerRepository().update(
        customerId,
        {
          status: 'blocked',
          block_reason: reason,
          blocked_at: new Date(),
        },
        tenantId
      );
    } catch (error) {
      // Memory fallback update
      for (const [phone, cust] of memoryCustomers.entries()) {
        if (cust.id === customerId && cust.tenant_id === tenantId) {
          cust.status = 'blocked';
          cust.block_reason = reason;
          cust.blocked_at = new Date();
          return cust;
        }
      }
      throw new Error(`Customer ${customerId} not found for tenant ${tenantId}`);
    }
  }

  /**
   * Buka blokir customer
   */
  public async unblockCustomer(customerId: string, tenantId: string): Promise<any> {
    try {
      return await getCustomerRepository().update(
        customerId,
        {
          status: 'active',
          block_reason: null,
          blocked_at: null,
        },
        tenantId
      );
    } catch (error) {
      // Memory fallback update
      for (const [phone, cust] of memoryCustomers.entries()) {
        if (cust.id === customerId && cust.tenant_id === tenantId) {
          cust.status = 'active';
          cust.block_reason = null;
          cust.blocked_at = null;
          return cust;
        }
      }
      throw new Error(`Customer ${customerId} not found for tenant ${tenantId}`);
    }
  }

  /**
   * Update nama kontak customer (misal: "Bunda Sari" / "Bunda Sari Waru")
   * 
   * PROTEKSI INTEGRITAS (Fase 1):
   * Bila `options?.force !== true` (panggilan otomatis bot/form/sync):
   * Jika nama customer di DB sudah sah (bukan generic), DILARANG ditimpa
   * demi mencegah mutasi nama saat mendaftarkan anak kedua atau sinkronisasi WAHA.
   */
  public async updateCustomerName(
    customerId: string,
    name: string,
    tenantId: string,
    options?: { force?: boolean; source?: CustomerNameSource }
  ): Promise<any> {
    const source: CustomerNameSource = options?.force ? 'admin' : (options?.source ?? 'sync');
    const current = await this.getCustomerById(customerId, tenantId);

    // 1) Otoritas lebih dulu: sumber resmi hanya divalidasi placeholder murni.
    const isAuthoritative = source === 'reservation' || source === 'admin';
    const safeName = sanitizeCustomerNameForStorage(name);
    const candidate = (safeName || '').trim();
    if (!candidate) return current; // anti data-loss
    if (!isAuthoritative && isGenericCustomerName(candidate, { strictPushnameGate: true })) {
      return current;
    }

    // 2) Provenance gate.
    const stored = (current?.name || '').trim();
    const storedRank = NAME_SOURCE_RANK[(current as any)?.name_source ?? 'unknown'] ?? 0;
    const incomingRank = NAME_SOURCE_RANK[source] ?? 0;
    const sameIdentity = stored.toLowerCase() === candidate.toLowerCase();
    const storedIsPlaceholder = !stored || isGenericCustomerName(stored);

    const allowed =
      source === 'admin' ||
      storedIsPlaceholder ||
      incomingRank > storedRank ||
      (incomingRank === storedRank && sameIdentity);

    if (!allowed) {
      console.log(
        `[CUSTOMER NAME SHIELD] tolak '${candidate}' (src=${source}) atas '${stored}' (src=${(current as any)?.name_source ?? 'unknown'}) customer=${customerId}`
      );
      return current;
    }

    const finalName = normalizeHonorificPrefix(candidate);

    try {
      const updated = await getCustomerRepository().update(
        customerId,
        {
          name: finalName,
          name_source: source,
        },
        tenantId
      );

      // Google Contacts auto-sync (best-effort, non-blocking)
      import('./google-contacts.service')
        .then(({ googleContactsService }) => {
          googleContactsService.syncCustomer(tenantId, customerId, { trigger: 'chat' }).catch((_scErr3) => logBestEffortError('customer.google_contacts', _scErr3));
        })
        .catch((_scErr2) => logBestEffortError('customer.google_contacts', _scErr2));

      return updated;
    } catch (error) {
      // Memory fallback update
      for (const [phone, cust] of memoryCustomers.entries()) {
        if (cust.id === customerId && cust.tenant_id === tenantId) {
          cust.name = finalName;
          cust.name_source = source;
          return cust;
        }
      }
      throw new Error(`Customer ${customerId} not found for tenant ${tenantId}`);
    }
  }

  /**
   * Update field dasar customer (nama, alamat, koordinat, landmark).
   * Digunakan oleh admin dashboard untuk edit profil customer.
   * Field yang didukung: name, phone, address, kelurahan, kecamatan, kota, zipcode, landmark/address_notes, lat, lng, children
   */
  public async updateCustomer(
    customerId: string,
    data: {
      name?: string;
      phone?: string;
      address?: string;
      kelurahan?: string | null;
      kecamatan?: string | null;
      kota?: string | null;
      zipcode?: string | null;
      landmark?: string | null; // alias address_notes
      lat?: number | null;
      lng?: number | null;
      /** Override eksplisit pindah rumah (tombol "Perbarui Titik Lokasi"). */
      forceUpdateGps?: boolean;
      children?: Array<{
        id?: string;
        name: string;
        ageText?: string;
        raw_age_text?: string;
        birthDate?: string | null;
      }>;
      // [ISU-1/D2] Satu-satunya kanal hapus anak: daftar id eksplisit (di-scope ke anak customer ini di service).
      removed_child_ids?: string[];
    },
    tenantId: string
  ): Promise<any> {
    // SEAM PRA-TULIS (fondasional): gerbang presisi lokasi & recalc jarak WAJIB
    // membandingkan nilai SEBELUM tulis. Membaca ulang state SETELAH
    // `prisma.customer.update` (read-after-write) membuat `coordsChanged` &
    // `kecamatanDrift` selalu false sehingga koreksi titik estimasi tidak pernah
    // dijalankan.
    const needsPriorState =
      (data.lat != null && data.lng != null) ||
      data.kecamatan !== undefined ||
      data.kelurahan !== undefined ||
      data.kota !== undefined ||
      data.address !== undefined ||
      data.landmark !== undefined;
    const priorCustomer: any = needsPriorState
      ? await this.getCustomerById(customerId, tenantId)
      : null;
    // SNAPSHOT primitif â€” WAJIB. `getCustomerById` bisa mengembalikan referensi
    // objek yang sama dengan cache memori; sinkron cache pasca-tulis
    // (`Object.assign`) akan memutasi objek itu secara retroaktif sehingga
    // pembanding drift ikut "berubah" bila kita menyimpan referensinya.
    const priorLat = CustomerService.toNumberOrNull(priorCustomer?.lat);
    const priorLng = CustomerService.toNumberOrNull(priorCustomer?.lng);
    const priorKelurahan = priorCustomer?.kelurahan ?? null;
    const priorKecamatan = priorCustomer?.kecamatan ?? null;
    const priorKota = priorCustomer?.kota ?? null;
    const priorIsPrecise = CustomerService.isPreciseGps(priorCustomer);
    const coordsProvided = data.lat != null && data.lng != null;
    const coordsChanged =
      coordsProvided &&
      (CustomerService.toNumberOrNull(data.lat) !== priorLat ||
        CustomerService.toNumberOrNull(data.lng) !== priorLng);

    const updateData: any = {};
    // Fase 165b: simpan nilai kelurahan yang tercemar untuk DIALIHKAN ke
    // preferences.address (agar info jalan/perumahan tidak hilang), bukan ditulis
    // ke kolom kelurahan.
    let redirectedAddressFromKelurahan: string | undefined;
    if (data.kelurahan !== undefined) {
      const safeKel = data.kelurahan === null ? null : sanitizeKelurahanInput(data.kelurahan);
      if (data.kelurahan !== null && safeKel === undefined) {
        redirectedAddressFromKelurahan = String(data.kelurahan).trim();
      } else {
        updateData.kelurahan = safeKel;
      }
    }
    if (data.kecamatan !== undefined) updateData.kecamatan = data.kecamatan;
    if (data.kota !== undefined) updateData.kota = data.kota;
    if (data.zipcode !== undefined) updateData.zipcode = data.zipcode;
    if (data.lat !== undefined) updateData.lat = CustomerService.toNumberOrNull(data.lat);
    if (data.lng !== undefined) updateData.lng = CustomerService.toNumberOrNull(data.lng);
    // Presisi dihormati (F-1b): sumber lokasi HANYA diturunkan bila koordinat
    // benar-benar berubah ATAU admin memaksa pindah rumah. Form yang mengirim
    // ulang koordinat lama TIDAK boleh menurunkan gps_pin â†’ manual_staff.
    if (coordsProvided) {
      const preciseLockedLocal =
        !!priorCustomer && priorIsPrecise && !coordsChanged && !data.forceUpdateGps;
      if (!preciseLockedLocal) {
        updateData.location_source = LocationSource.manual_staff;
      }
    }

    if (data.phone !== undefined && data.phone.trim()) {
      let normalizedPhone = data.phone.replace(/\D/g, '');
      if (normalizedPhone.startsWith('0')) normalizedPhone = '62' + normalizedPhone.substring(1);
      updateData.phone = normalizedPhone;
    }

    // Normalize address & landmark -> preferences
    const effectiveAddress = data.address !== undefined ? data.address : redirectedAddressFromKelurahan;
    if (effectiveAddress !== undefined || data.landmark !== undefined) {
      const currentPrefs = (priorCustomer?.preferences as any) || {};
      const newPrefs: any = { ...currentPrefs };
      if (effectiveAddress !== undefined) {
        newPrefs.address = effectiveAddress;
        newPrefs.full_address = effectiveAddress;
      }
      if (data.landmark !== undefined) {
        newPrefs.landmark = data.landmark;
        newPrefs.address_notes = data.landmark;
      }
      newPrefs.location_updated_at = new Date().toISOString();
      newPrefs.location_updated_by_staff_name = 'Admin CS';
      updateData.preferences = newPrefs;
    }

    try {
      const updated = await getCustomerRepository().update(
        customerId,
        updateData,
        tenantId
      );

      // Penulis kanonis tunggal = `prisma.customer.update` di atas (+ sinkron cache
      // memori). DILARANG menambah tulis repo kedua di sini: repo default
      // (PostgresCustomerRepository) menulis ke tabel yang sama â†’ tulis ganda.
      for (const [, cust] of memoryCustomers.entries()) {
        if (cust && cust.id === customerId && cust.tenant_id === tenantId) {
          Object.assign(cust, updateData);
        }
      }

      // Synchronize Children records if provided
      if (Array.isArray(data.children)) {
        const existingChildren = await prisma.child.findMany({
          where: { customer_id: customerId },
        });

        const incomingValidChildren = data.children.filter((c) => c.name && c.name.trim() && isValidChildName(c.name));
        const processedChildIds = new Set<string>();

        for (const childItem of incomingValidChildren) {
          const childName = childItem.name.trim();
          const nameNorm = childName.toLowerCase();
          const ageText = childItem.raw_age_text || childItem.ageText || null;
          const rawBirth: unknown = (childItem as any).birthDate; // undefined=pertahankan, null/''=kosongkan
          const matchedExisting = childItem.id ? existingChildren.find((ec) => ec.id === childItem.id) : existingChildren.find((ec) => (ec.name_norm || ec.name.toLowerCase()) === nameNorm);
          if (matchedExisting) {
            processedChildIds.add(matchedExisting.id);
            const birthUpdate = resolveChildBirthDateUpdate(matchedExisting as any, rawBirth);
            await prisma.child.update({ where: { id: matchedExisting.id }, data: { name: childName, name_norm: nameNorm, raw_age_text: ageText, ...birthUpdate } });
          } else {
            const createBirth = resolveChildBirthDateUpdate(undefined, rawBirth === undefined ? null : rawBirth);
            const createdChild = await prisma.child.create({ data: { tenant_id: tenantId, customer_id: customerId, name: childName, name_norm: nameNorm, raw_age_text: ageText, birth_date: (createBirth.birth_date as any) ?? null, birth_date_source: (createBirth.birth_date_source as any) ?? null } });
            processedChildIds.add(createdChild.id);
          }
        }
        // [ISU-1/D2] Hapus HANYA atas permintaan eksplisit (`children` = UPSERT list).
        const removedIds = Array.isArray(data.removed_child_ids) ? Array.from(new Set(data.removed_child_ids.map((v) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean))) : [];
        for (const ec of existingChildren) { if (removedIds.includes(ec.id) && !processedChildIds.has(ec.id)) await prisma.child.delete({ where: { id: ec.id } }).catch((_scErr2) => logBestEffortError('customer.child_delete', _scErr2)); }
      } else if (Array.isArray(data.removed_child_ids) && data.removed_child_ids.length > 0) {
        const existingChildren = await prisma.child.findMany({ where: { customer_id: customerId } });
        const removedIds = Array.from(new Set(data.removed_child_ids.map((v) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean)));
        for (const ec of existingChildren) { if (removedIds.includes(ec.id)) await prisma.child.delete({ where: { id: ec.id } }).catch((_scErr2) => logBestEffortError('customer.child_delete', _scErr2)); }
      }

      // Google Contacts auto-sync (best-effort, non-blocking)
      import('./google-contacts.service')
        .then(({ googleContactsService }) => {
          googleContactsService.syncCustomer(tenantId, customerId, { trigger: 'chat' }).catch((_scErr3) => logBestEffortError('customer.google_contacts', _scErr3));
        })
        .catch((_scErr2) => logBestEffortError('customer.google_contacts', _scErr2));

      if (data.name !== undefined) {
        await this.updateCustomerName(customerId, data.name, tenantId, { source: 'admin', force: true }).catch((_scErr2) => logBestEffortError('customer.customer_updateCustomerName', _scErr2));
      }
      const finalCustomer = await this.getCustomerById(customerId, tenantId);

      // Auto-recalculate distance_km & ongkir if lat/lng or address components changed.
      // Gerbang presisi: admin yang mengubah komponen TEKS (kelurahan/kecamatan/kota)
      // pada customer ber-pin GPS presisi TIDAK BOLEH memicu geocode-ulang yang menimpa
      // lat/lng + menurunkan sumber ke manual_staff. Teks tetap ter-update; koordinat
      // presisi dipertahankan. (Explicit lat/lng di form = override sah, tetap jalan.)
      // Semua pembanding di bawah memakai `priorCustomer` (state PRA-tulis).
      const explicitCoords = coordsProvided && (coordsChanged || !!data.forceUpdateGps);
      const preciseLocked =
        !!priorCustomer && priorIsPrecise && !coordsChanged && !data.forceUpdateGps;

      // Drift administratif (fondasional, berbasis data wilayah â€” bukan ambang km
      // hardcode): titik estimasi WAJIB di-geocode ulang bila kecamatan teks berubah.
      // Pindah kelurahan dalam kecamatan yang sama tidak memicu geocode sia-sia.
      const norm = (v?: string | null) => (v || '').trim().toLowerCase();
      const newKecamatan = data.kecamatan !== undefined ? data.kecamatan : priorKecamatan;
      const kecamatanDrift =
        !!priorCustomer && norm(newKecamatan) !== norm(priorKecamatan);
      const hasCoords = coordsProvided ? true : (priorLat != null && priorLng != null);
      const needsGeocode = !explicitCoords && (!hasCoords || kecamatanDrift);
      const shouldRunRecalc =
        !!priorCustomer && !preciseLocked && (explicitCoords || needsGeocode);

      if (shouldRunRecalc) {
        try {
          let recalcLat: number | null = priorLat;
          let recalcLng: number | null = priorLng;
          let geocoded = false;

          if (explicitCoords) {
            recalcLat = data.lat as number;
            recalcLng = data.lng as number;
          } else {
            // Geocode dari komponen alamat (nilai baru bila admin mengubahnya).
            const kel = data.kelurahan !== undefined ? data.kelurahan : priorKelurahan;
            const kec = data.kecamatan !== undefined ? data.kecamatan : priorKecamatan;
            const kot = data.kota !== undefined ? data.kota : priorKota;
            const query = [kel, kec, kot].filter(Boolean).join(', ');
            if (query) {
              const { geocodingService } = await import('../integrations/google-maps/geocoding');
              const geo = await geocodingService.geocodeText(query, tenantId);
              if (geo.isPrecise && geo.lat != null && geo.lng != null) {
                recalcLat = geo.lat;
                recalcLng = geo.lng;
                geocoded = true;
              }
            }
          }

          // Tulis hanya bila ada koordinat baru yang sah (eksplisit atau hasil
          // geocode presisi). Bila geocode gagal, JANGAN menulis ulang titik lama
          // (mencegah titik basi ter-persist kembali + source salah).
          if ((explicitCoords || geocoded) && recalcLat != null && recalcLng != null) {
            const { deliveryService } = await import('./delivery.service');
            const delivery = await deliveryService.calculateDelivery(
              { lat: recalcLat, lng: recalcLng },
              undefined,
              tenantId
            );
            const recalcPatch = {
              lat: recalcLat,
              lng: recalcLng,
              distance_km: delivery.distanceKm,
              ongkir: delivery.ongkir,
              is_out_of_coverage: delivery.isOutOfCoverage,
              location_source: LocationSource.manual_staff,
            };
            await getCustomerRepository().update(
              customerId,
              recalcPatch,
              tenantId
            ).catch((e: any) => {
              // Fail-visible: jarak/ongkir basi WAJIB terlihat di log, jangan ditelan diam.
              console.error(
                '[CUSTOMER UPDATE] Gagal menulis hasil recalc jarak (data bisa basi):',
                customerId,
                (e as Error)?.message
              );
            });
            for (const [, cust] of memoryCustomers.entries()) {
              if (cust && cust.id === customerId && cust.tenant_id === tenantId) {
                Object.assign(cust, recalcPatch);
              }
            }
            console.log(`[CUSTOMER UPDATE] Auto-recalculated distance for ${customerId}: ${delivery.distanceKm} km, ongkir: ${delivery.ongkir}`);
          }
        } catch (err: any) {
          console.error('[CUSTOMER UPDATE] Auto-recalculate distance failed:', customerId, err?.message);
        }
      }

      // SEAM KANONIS (fondasional): Edit Profil Admin TIDAK BOLEH jadi penulis
      // lokasi "kedua" yang lepas dari sinkronisasi (F-1). Setelah koordinat
      // tersimpan: 1) selaraskan buku alamat; 2) selaraskan jadwal aktif.
      const touchedLocation =
        data.kelurahan !== undefined || data.kecamatan !== undefined ||
        data.kota !== undefined || data.lat !== undefined || data.lng !== undefined;
      const currentCustomer = (await this.getCustomerById(customerId, tenantId)) || finalCustomer;
      if (touchedLocation && currentCustomer) {
        try {
          await this.syncSavedAddressFromLocation(currentCustomer, tenantId, {
            address: (data.address !== undefined ? data.address : (currentCustomer.preferences as any)?.address) || '',
            kelurahan: data.kelurahan !== undefined ? data.kelurahan : currentCustomer.kelurahan,
            kecamatan: data.kecamatan !== undefined ? data.kecamatan : currentCustomer.kecamatan,
            kota: data.kota !== undefined ? data.kota : currentCustomer.kota,
            lat: data.lat !== undefined ? CustomerService.toNumberOrNull(data.lat) : currentCustomer.lat,
            lng: data.lng !== undefined ? CustomerService.toNumberOrNull(data.lng) : currentCustomer.lng,
            distanceKm: currentCustomer.distance_km,
            ongkir: currentCustomer.ongkir,
            locationSource: currentCustomer.location_source,
          } as any);
        } catch (syncErr) { await this.logAddressSyncFailure('updateCustomer', tenantId, customerId, syncErr); }
        // Tanpa throw (keputusan user 2026-10-18): kegagalan relink di-log keras;
        // drift tetap tertutup test unit (S-4) dan event pengganti lokal berikutnya.
        await this.syncActiveReservationsAfterLocationChange(customerId, tenantId);
      }

      return currentCustomer || updated;
    } catch (error) {
      // Sinkronkan juga repo InMemory bila ada (test / memory fallback)
      try {
        const repo = (await import('../repositories/customer.repository')).getCustomerRepository();
        await repo.update(customerId, updateData, tenantId);
      } catch (_) { logBestEffortError('customer.best_effort', _); }

      // Memory fallback update
      for (const [phone, cust] of memoryCustomers.entries()) {
        if (cust.id === customerId && cust.tenant_id === tenantId) {
          Object.assign(cust, updateData);
          if (data.address !== undefined || data.landmark !== undefined) {
            cust.preferences = {
              ...(cust.preferences as any),
              ...(data.address !== undefined ? { address: data.address, full_address: data.address } : {}),
              ...(data.landmark !== undefined ? { landmark: data.landmark, address_notes: data.landmark } : {}),
              location_updated_at: new Date().toISOString(),
              location_updated_by_staff_name: 'Admin CS',
            };
          }
          if (Array.isArray(data.children) || (Array.isArray(data.removed_child_ids) && data.removed_child_ids.length > 0)) {
            const priorChildren: any[] = Array.isArray(cust.children) ? [...cust.children] : []; // UPSERT list; hapus hanya removed_child_ids yang tidak ikut ter-update
            const removedIdsMem = Array.isArray(data.removed_child_ids) ? Array.from(new Set(data.removed_child_ids.map((v: any) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean))) : [];
            const processedMem = new Set<string>(); const mergedChildren: any[] = priorChildren.map((p: any) => ({ ...p }));
            if (Array.isArray(data.children)) {
              (data.children as any[]).forEach((c: any, idx: number) => {
                const priorIdx = c.id ? mergedChildren.findIndex((p: any) => p.id === c.id) : mergedChildren.findIndex((p: any) => (p.name_norm || String(p.name || '').toLowerCase()) === String(c.name || '').trim().toLowerCase());
                const prior = priorIdx >= 0 ? priorChildren[priorIdx] : undefined;
                const rawB: unknown = c.birthDate; const birthUpdate = resolveChildBirthDateUpdate(prior, rawB);
                const mapped: any = { id: c.id || prior?.id || `mock-child-${idx + 1}`, customer_id: customerId, tenant_id: tenantId, name: c.name, raw_age_text: c.raw_age_text || c.ageText || null, birth_date: rawB === undefined ? (prior?.birth_date ?? null) : (birthUpdate.birth_date !== undefined ? birthUpdate.birth_date : (prior?.birth_date ?? null)), birth_date_source: rawB === undefined ? (prior?.birth_date_source ?? null) : (birthUpdate.birth_date_source !== undefined ? birthUpdate.birth_date_source : (prior?.birth_date_source ?? null)), created_at: prior?.created_at || new Date(), updated_at: new Date() };
                if (priorIdx >= 0) mergedChildren[priorIdx] = mapped; else mergedChildren.push(mapped); processedMem.add(mapped.id);
              });
            }
            cust.children = mergedChildren.filter((p: any) => !(removedIdsMem.includes(p.id) && !processedMem.has(p.id)));
          }
          if (data.name !== undefined) {
            await this.updateCustomerName(customerId, data.name, tenantId, { source: 'admin', force: true }).catch((_scErr2) => logBestEffortError('customer.customer_updateCustomerName', _scErr2));
          }
          const touchedLocationMem =
            data.kelurahan !== undefined || data.kecamatan !== undefined ||
            data.kota !== undefined || data.lat !== undefined || data.lng !== undefined;
          if (touchedLocationMem) {
            try {
              await this.syncSavedAddressFromLocation(cust, tenantId, {
                address: (data.address !== undefined ? data.address : (cust.preferences as any)?.address) || '',
                kelurahan: data.kelurahan !== undefined ? data.kelurahan : cust.kelurahan,
                kecamatan: data.kecamatan !== undefined ? data.kecamatan : cust.kecamatan,
                kota: data.kota !== undefined ? data.kota : cust.kota,
                lat: data.lat !== undefined ? CustomerService.toNumberOrNull(data.lat) : cust.lat,
                lng: data.lng !== undefined ? CustomerService.toNumberOrNull(data.lng) : cust.lng,
                distanceKm: cust.distance_km,
                ongkir: cust.ongkir,
                locationSource: cust.location_source,
              } as any);
            } catch (syncErr) { await this.logAddressSyncFailure('updateCustomer:memory', tenantId, customerId, syncErr); }
            await this.syncActiveReservationsAfterLocationChange(customerId, tenantId);
          }
          return cust;
        }
      }
      throw new Error(`Customer ${customerId} not found for tenant ${tenantId}`);
    }
  }

  /**
   * Set override AI Rollout Scope per customer (FORCE_ON / FORCE_OFF / null).
   * null = ikuti aturan tenant (scope + cutoff). Fail-over ke memory store saat DB offline.
   */
  public async setAiOverride(customerId: string, tenantId: string, aiOverride: 'FORCE_ON' | 'FORCE_OFF' | null): Promise<any> {
    try {
      return await getCustomerRepository().update(
        customerId,
        { ai_override: aiOverride },
        tenantId
      );
    } catch (error) {
      // Memory fallback update
      for (const [phone, cust] of memoryCustomers.entries()) {
        if (cust.id === customerId && cust.tenant_id === tenantId) {
          cust.ai_override = aiOverride;
          return cust;
        }
      }
      throw new Error(`Customer ${customerId} not found for tenant ${tenantId}`);
    }
  }

  /**
   * Cari customer berdasarkan id (dengan memory store fallback saat DB offline).
   */
  public async getCustomerById(customerId: string, tenantId: string = DEFAULT_TENANT_ID): Promise<any> {
    // PLAN 8 FASE 5a: baca via Repository (fail-closed di produksi).
    // Cache memori hanya dibaca bila repo mengembalikan null (bukan sebagai
    // pengganti kegagalan tulis) â€” mempertahankan perilaku baca-tahan.
    const repo = (await import('../repositories/customer.repository')).getCustomerRepository();
    try {
      const customer = await repo.findById(customerId, tenantId);
      if (customer) return customer;
    } catch (error) {
      // DB error â†’ JANGAN buat objek fiktif; lanjut ke cache baca di bawah,
      // dan kembalikan null bila tidak ada (pemanggil menangani null).
      console.warn('[Customer Service] getCustomerById DB error (fail-closed, cek cache baca):', (error as Error)?.message);
    }
    const memCust = memoryCustomers.get(customerId);
    if (memCust) {
      return tenantScopedRow(memCust, tenantId);
    }
    for (const [, cust] of memoryCustomers.entries()) {
      if (cust && cust.id === customerId && (!tenantId || cust.tenant_id === tenantId)) return cust;
    }
    return null;
  }

  /**
   * Lookup lintas tenant HANYA untuk pemegang API key root (media avatar).
   * Pemanggil wajib sudah memverifikasi otorisasi root.
   */
  public async getCustomerByIdAnyTenant(customerId: string): Promise<any> {
    if (!customerId) return null;
    try {
      return await prisma.customer.findUnique({ where: { id: customerId } });
    } catch {
      return memoryCustomers.get(customerId) || null;
    }
  }

  /**
   * Cari customer berdasarkan nomor telepon
   */
  public async getCustomerByPhone(phone: string, tenantId: string): Promise<any> {    // PLAN 8 FASE 5a: baca via Repository (fail-closed di produksi).
    const repo = (await import('../repositories/customer.repository')).getCustomerRepository();
    const cached = memoryCustomers.get(phone);
    const cachedForTenant = cached && cached.tenant_id === tenantId ? cached : null;
    try {
      const customer = await repo.findByPhone(phone, tenantId);
      return customer || cachedForTenant || null;
    } catch (error) {
      console.warn('[Customer Service] getCustomerByPhone DB error (fail-closed, cek cache baca):', (error as Error)?.message);
      return cachedForTenant;
    }
  }

  // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // BUKU ALAMAT PELANGGAN (Multi-Address Support) â€” zero-migration.
  // Disimpan sebagai JSON terstruktur di Customer.preferences.saved_addresses.
  // Logika murni (dedup/label/primary) ada di src/domain/customer-address.ts;
  // service ini hanya lapisan baca/tulis tenant-scoped + fallback memori test.
  // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  /**
   * Antrean tulis per-customer untuk operasi baca-ubah-tulis buku alamat.
   * Mencegah lost-update ketika dua request paralel (mis. admin edit reservasi
   * + sync lokasi) menulis daftar alamat berdasarkan snapshot yang sama.
   * Satu instance app produksi; multi-instance tetap dijaga oleh baris tabel
   * kanonis + rekonsiliasi baca.
   */
  private addressBookLocks = new Map<string, Promise<unknown>>();

  private async withAddressBookLock<T>(customerId: string, fn: () => Promise<T>): Promise<T> {
    const key = `address-book:${customerId}`;
    const previous = this.addressBookLocks.get(key) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(fn);
    const settled = run.catch(() => undefined);
    this.addressBookLocks.set(key, settled);
    try {
      return await run;
    } finally {
      if (this.addressBookLocks.get(key) === settled) this.addressBookLocks.delete(key);
    }
  }

  /** Normalisasi baris Prisma `customer_addresses` â†’ kontrak domain camelCase. */
  private mapCanonicalAddressRow(row: any): SavedCustomerAddress {
    return {
      id: row.id,
      label: row.label ?? 'Rumah',
      address: row.address ?? '',
      kelurahan: row.kelurahan ?? null,
      kecamatan: row.kecamatan ?? null,
      kota: row.kota ?? null,
      lat: row.lat ?? null,
      lng: row.lng ?? null,
      distanceKm: row.distance_km ?? null,
      ongkir: row.ongkir ?? null,
      landmark: row.landmark ?? null,
      locationSource: row.location_source ?? null,
      isPrimary: Boolean(row.is_primary),
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
      lastUsedAt: row.last_used_at ? new Date(row.last_used_at).toISOString() : new Date().toISOString(),
    } as SavedCustomerAddress;
  }

  /**
   * Baca baris tabel kanonis. `null` = DB tidak tersedia (caller fallback ke
   * preferences, perilaku lama test offline). Array kosong = tabel memang kosong.
   */
  private async readCanonicalAddressRows(
    customerId: string,
    tenantId: string
  ): Promise<SavedCustomerAddress[] | null> {
    try {
      if (typeof (prisma as any).customerAddress?.findMany !== 'function') return null;
      const rows = await prisma.customerAddress.findMany({
        where: { tenant_id: tenantId, customer_id: customerId },
        orderBy: [{ is_primary: 'desc' }, { last_used_at: 'desc' }],
      });
      return (rows || []).map((row: any) => this.mapCanonicalAddressRow(row));
    } catch {
      return null;
    }
  }

  /** Daftar alamat efektif: kanonis (tabel) âˆª cache (preferences), tanpa duplikat. */
  private async canonicalAddressListFor(customer: any, tenantId: string): Promise<SavedCustomerAddress[]> {
    const fromPreferences = parseSavedAddresses(customer?.preferences);
    if (!customer?.id) return fromPreferences;
    const fromTable = await this.readCanonicalAddressRows(customer.id, tenantId);
    if (!fromTable || fromTable.length === 0) return fromPreferences;
    return reconcileAddressLists(fromTable, fromPreferences);
  }

  /**
   * Baca daftar alamat tersimpan customer (tahan data kosong/kotor).
   * Sumber kebenaran = tabel `customer_addresses`; `preferences.saved_addresses`
   * hanya cache. Kartu yang hanya hidup di salah satu sisi tetap dikembalikan
   * (anti "kartu tak terlihat" seperti kasus alamat kedua 2026-11-05).
   */
  public async getSavedAddresses(customerId: string, tenantId: string): Promise<SavedCustomerAddress[]> {
    const customer = await this.getCustomerById(customerId, tenantId);
    if (!customer) return [];
    return this.canonicalAddressListFor(customer, tenantId);
  }

  /**
   * Resolusi kartu alamat yang dipilih admin dengan pagar kepemilikan.
   * `null` berarti kartu tidak ada / bukan milik customer ini / beda tenant.
   * Semua route yang menerima `customerAddressId` WAJIB memakai seam ini.
   */
  public async resolveOwnedAddressCard(
    customerId: string,
    addressId: string,
    tenantId: string
  ): Promise<SavedCustomerAddress | null> {
    const id = String(addressId ?? '').trim();
    if (!customerId || !id) return null;
    const list = await this.getSavedAddresses(customerId, tenantId);
    return list.find((card) => card.id === id) ?? null;
  }

  /** Tambah/perbarui alamat; bila hasilnya primary, root diproyeksikan (lock) lalu reservasi aktif disinkronkan. */
  public async upsertSavedAddress(customerId: string, input: UpsertSavedAddressInput, tenantId: string): Promise<SavedCustomerAddress | null> {
    let projected = false;
    let result: SavedCustomerAddress | null = null;
    await this.withAddressBookLock(customerId, async () => {
      const customer = await this.getCustomerById(customerId, tenantId);
      if (!customer) return;
      const list = await this.canonicalAddressListFor(customer, tenantId);
      const nowIso = new Date().toISOString();
      const { list: nextList, entry } = upsertAddressIntoList(list, input, nowIso);
      await this.persistSavedAddresses(customer, tenantId, nextList, nowIso, removeMatchingTombstones(parseAddressTombstones(customer.preferences), input));
      result = entry;
      const primary = nextList.find((a) => a.isPrimary) || null;
      if (primary && primary.id === entry.id) projected = await this.projectPrimaryAddressToRoot(customer, tenantId, primary);
    });
    if (projected) await this.syncActiveReservationsAfterLocationChange(customerId, tenantId);
    return result;
  }

  /**
   * Tambah alamat baru dari admin UI (S-UX.2).
   * Validasi label tidak boleh kosong, dedup via upsertSavedAddress, dan bersihkan tombstone.
   */
  public async addSavedAddress(
    customerId: string,
    input: UpsertSavedAddressInput,
    tenantId: string
  ): Promise<SavedCustomerAddress> {
    if (!input.label || !input.label.trim()) {
      throw new Error('Label alamat wajib diisi');
    }
    if (!(typeof input.lat === 'number' && Number.isFinite(input.lat) && typeof input.lng === 'number' && Number.isFinite(input.lng))) {
      const customer = await this.getCustomerById(customerId, tenantId);
      if (!customer) throw new Error('Customer tidak ditemukan');
      const rootHasCoords = typeof (customer as any).lat === 'number' && Number.isFinite((customer as any).lat) && typeof (customer as any).lng === 'number' && Number.isFinite((customer as any).lng);
      if (rootHasCoords && (input.isPrimary === true || (await this.canonicalAddressListFor(customer, tenantId)).length === 0)) {
        throw Object.assign(new Error('Kartu utama tanpa koordinat tidak boleh disimpan karena akan mengosongkan titik lokasi (GPS/ongkir) profil yang sudah ada. Isi koordinat dulu, atau simpan sebagai kartu tambahan (bukan utama).'), { statusCode: 400 });
      }
    }
    const entry = await this.upsertSavedAddress(customerId, input, tenantId);
    if (!entry) {
      throw new Error('Customer tidak ditemukan');
    }
    return entry;
  }

  /** Tetapkan alamat utama (primary) â€” pastikan tepat 1 primary. */
  public async setDefaultAddress(customerId: string, addressId: string, tenantId: string): Promise<void> {
    let projected = false;
    await this.withAddressBookLock(customerId, async () => {
      const customer = await this.getCustomerById(customerId, tenantId);
      if (!customer) return;
      const list = await this.canonicalAddressListFor(customer, tenantId);
      if (!list.some((a) => a.id === addressId)) return;
      const nowIso = new Date().toISOString();
      const next = ensureSinglePrimary(list, addressId).map((a) =>
        a.id === addressId ? { ...a, lastUsedAt: nowIso } : a
      );
      await this.persistSavedAddresses(customer, tenantId, next, nowIso);
      const primary = next.find((a) => a.id === addressId) || next.find((a) => a.isPrimary) || null;
      if (primary) {
        projected = await this.projectPrimaryAddressToRoot(customer, tenantId, primary);
      }
    });
    if (projected) {
      await this.syncActiveReservationsAfterLocationChange(customerId, tenantId);
    }
  }

  /** Resolusi alamat aktif: primary menang, fallback lastUsedAt terbaru. */
  public async resolveActiveSavedAddress(customerId: string, tenantId: string): Promise<SavedCustomerAddress | null> {
    const list = await this.getSavedAddresses(customerId, tenantId);
    return resolveActiveAddressFromList(list);
  }

  /**
   * Hapus kartu dari buku alamat. GUARD KLINIS: kartu yang dipakai jadwal
   * AKTIF DILARANG dihapus (deleted:false + activeCount) â€” FK
   * Reservation.customer_address_id = SetNull akan menghasilkan ghost-address
   * bila dihapus semena-mena. Hapus sukses membersihkan DUA sumber:
   * preferences JSON (via seam removeAddressFromList+persist) DAN baris tabel
   * customer_addresses (dual-write cleanup â€” anti split-brain). Verifikasi
   * guard fail-closed: bila DB gagal menjawab, HAPUS DIBATALKAN (dilempar ke
   * route 500), bukan dilanjutkan tanpa bukti.
   */
  public async deleteSavedAddress(
    customerId: string,
    addressId: string,
    tenantId: string
  ): Promise<{ deleted: boolean; activeCount: number }> {
    let result: { deleted: boolean; activeCount: number } = { deleted: false, activeCount: 0 };
    let projected = false;
    await this.withAddressBookLock(customerId, async () => {
      const customer = await this.getCustomerById(customerId, tenantId);
      if (!customer) { result = { deleted: false, activeCount: 0 }; return; }
      const list = await this.canonicalAddressListFor(customer, tenantId);
      const target = list.find((a) => a.id === addressId);
      if (!target) { result = { deleted: false, activeCount: 0 }; return; }

      let rows: any[] = [];
      try {
        rows = await prisma.reservation.findMany({
          where: {
            tenant_id: tenantId,
            customer_id: customerId,
            customer_address_id: addressId,
            status: { in: ACTIVE_RESERVATION_STATUSES },
          },
        });
      } catch (error) {
        if (!isTestRuntime()) {
          console.error('[CustomerService] deleteSavedAddress guard query failed (fail-closed):', (error as Error)?.message);
          throw error;
        }
        // Test offline: tanpa DB, anggap tidak ada reservasi aktif yang menghalangi.
        rows = [];
      }
      const activeCount = (rows || []).filter((r: any) => isActiveReservation(r)).length;
      if (activeCount > 0) { result = { deleted: false, activeCount }; return; }

      const nowIso = new Date().toISOString();
      const { list: nextList } = removeAddressFromList(list, addressId);

      // F-3 / S-3: Rekam tombstone agar kartu tidak auto-rebirth saat sync lokasi berikutnya
      const existingTombstones = parseAddressTombstones(customer.preferences);
      const newTombstone: AddressTombstone = {
        address: target.address ?? null,
        kelurahan: target.kelurahan ?? null,
        kecamatan: target.kecamatan ?? null,
        kota: target.kota ?? null,
        lat: target.lat ?? null,
        lng: target.lng ?? null,
        deletedAt: nowIso,
      };
      const nextTombstones = pruneAddressTombstones([...existingTombstones, newTombstone], nowIso);

      await this.persistSavedAddresses(customer, tenantId, nextList, nowIso, nextTombstones);

      // Bila kartu primary dihapus, proyeksikan primary baru ke root (jangan di-null).
      if (target.isPrimary) {
        const nextPrimary = nextList.find((a) => a.isPrimary) || resolveActiveAddressFromList(nextList);
        if (nextPrimary) {
          projected = await this.projectPrimaryAddressToRoot(customer, tenantId, nextPrimary);
        }
      }

      // Dual-write cleanup baris tabel (best-effort + event terstruktur bila gagal).
      try {
        if (typeof (prisma as any).customerAddress?.deleteMany === 'function') {
          await prisma.customerAddress.deleteMany({
            where: { id: addressId, customer_id: customerId, tenant_id: tenantId },
          });
        }
      } catch (error) {
        console.warn('[CustomerService] ADDR_BOOK_DELETE_TABLE_FAILED:', {
          customerId,
          addressId,
          message: (error as Error)?.message,
        });
      }
      result = { deleted: true, activeCount: 0 };
    });

    if (projected) {
      await this.syncActiveReservationsAfterLocationChange(customerId, tenantId);
    }
    return result;
  }

  /**
   * Patch SEBAGIAN kunci `preferences` tanpa menimpa kunci lain.
   *
   * Dipakai jalur edit reservasi yang hanya ingin memperbarui
   * `preferences.address` / `landmark`: versi lama menulis ulang SELURUH objek
   * dari snapshot awal request sehingga `saved_addresses` yang baru ditulis
   * RC-1 hilang (insiden alamat kedua 2026-11-05). Di produksi memakai merge
   * JSONB atomik (`preferences || patch`); fallback read-merge-write.
   */
  public async mergeCustomerPreferences(
    customerId: string,
    tenantId: string,
    patch: Record<string, unknown>
  ): Promise<void> {
    const clean = Object.fromEntries(
      Object.entries(patch || {}).filter(([, value]) => value !== undefined)
    );
    if (Object.keys(clean).length === 0) return;

    const rawExec = (prisma as any).$executeRawUnsafe;
    if (typeof rawExec === 'function') {
      try {
        const affected = await rawExec.call(
          prisma,
          `UPDATE customers
              SET preferences = COALESCE(preferences, '{}'::jsonb) || $2::jsonb,
                  updated_at = NOW()
            WHERE id = $1 AND tenant_id = $3`,
          customerId,
          JSON.stringify(clean),
          tenantId
        );
        // 0 baris = customer/tenant tidak cocok â†’ jangan anggap sukses.
        if (typeof affected === 'number' && affected === 0) {
          throw new Error('CUSTOMER_PREFERENCES_UPDATE_NO_ROWS');
        }
        return;
      } catch (error) {
        if (!isTestRuntime()) {
          console.warn(
            '[CustomerService] mergeCustomerPreferences atomic merge gagal, fallback read-merge-write:',
            (error as Error)?.message
          );
        }
      }
    }

    const customer = await this.getCustomerById(customerId, tenantId);
    if (!customer) return;
    const repo = (await import('../repositories/customer.repository')).getCustomerRepository();
    await repo.update(customerId, {
      preferences: { ...((customer.preferences as any) || {}), ...clean },
    } as any, tenantId);
  }

  /**
   * Tulis daftar alamat ke preferences via seam repository (Postgres produksi /
   * InMemory test). Fail-closed di produksi; fallback memori HANYA di test.
   */
  private async persistSavedAddresses(
    customer: any,
    tenantId: string,
    list: SavedCustomerAddress[],
    nowIso: string,
    tombstones?: AddressTombstone[]
  ): Promise<void> {
    const patch: Record<string, unknown> = {
      saved_addresses: list,
      saved_addresses_updated_at: nowIso,
      ...(tombstones !== undefined ? { address_tombstones: tombstones } : {}),
    };
    const newPrefs = { ...((customer?.preferences as any) || {}), ...patch };

    // Merge JSONB atomik: hanya kunci buku alamat yang diganti. Kunci lain
    // (mis. preferences.address dari edit reservasi paralel) TIDAK tersentuh â€”
    // akar masalah "kartu baru terhapus snapshot basi" 2026-11-05.
    let persistedAtomically = false;
    const rawExec = (prisma as any).$executeRawUnsafe;
    if (typeof rawExec === 'function') {
      try {
        const affected = await rawExec.call(
          prisma,
          `UPDATE customers
              SET preferences = COALESCE(preferences, '{}'::jsonb) || $2::jsonb,
                  updated_at = NOW()
            WHERE id = $1 AND tenant_id = $3`,
          customer.id,
          JSON.stringify(patch),
          tenantId
        );
        if (typeof affected === 'number' && affected === 0) {
          throw new Error('CUSTOMER_PREFERENCES_UPDATE_NO_ROWS');
        }
        persistedAtomically = true;
        customer.preferences = newPrefs;
      } catch (error) {
        if (!isTestRuntime()) {
          console.warn(
            '[CustomerService] persistSavedAddresses atomic merge gagal, fallback read-merge-write:',
            (error as Error)?.message
          );
        }
      }
    }

    if (!persistedAtomically) {
      try {
        const repo = (await import('../repositories/customer.repository')).getCustomerRepository();
        await repo.update(customer.id, { preferences: newPrefs }, tenantId);
        customer.preferences = newPrefs;
      } catch (error) {
        if (!isTestRuntime()) {
          console.error('[CustomerService] persistSavedAddresses DB failed (fail-fast):', (error as Error)?.message);
          throw error;
        }
        for (const cust of memoryCustomers.values()) {
          if (cust.id === customer.id && cust.tenant_id === tenantId) {
            cust.preferences = newPrefs;
          }
        }
        customer.preferences = newPrefs;
      }
    }

    // Dual-write ke tabel relasional customer_addresses (Fase 3C)
    try {
      if (typeof (prisma as any).customerAddress?.upsert === 'function') {
        for (const addr of list) {
          await prisma.customerAddress.upsert({
            where: { id: addr.id },
            create: {
              id: addr.id,
              tenant_id: tenantId,
              customer_id: customer.id,
              label: addr.label,
              address: addr.address || '',
              kelurahan: addr.kelurahan ?? null,
              kecamatan: addr.kecamatan ?? null,
              kota: addr.kota ?? null,
              lat: addr.lat ?? null,
              lng: addr.lng ?? null,
              distance_km: addr.distanceKm ?? null,
              ongkir: addr.ongkir != null ? Math.round(addr.ongkir) : null,
              landmark: addr.landmark ?? null,
              location_source: addr.locationSource ?? null,
              is_primary: Boolean(addr.isPrimary),
              created_at: new Date(addr.createdAt),
              last_used_at: new Date(addr.lastUsedAt),
            },
            update: {
              label: addr.label,
              address: addr.address || '',
              kelurahan: addr.kelurahan ?? null,
              kecamatan: addr.kecamatan ?? null,
              kota: addr.kota ?? null,
              lat: addr.lat ?? null,
              lng: addr.lng ?? null,
              distance_km: addr.distanceKm ?? null,
              ongkir: addr.ongkir != null ? Math.round(addr.ongkir) : null,
              landmark: addr.landmark ?? null,
              location_source: addr.locationSource ?? null,
              is_primary: Boolean(addr.isPrimary),
              last_used_at: new Date(addr.lastUsedAt),
            },
          }).catch((_scErr2) => logBestEffortError('customer.customerAddress_upsert', _scErr2));
        }
      }
    } catch (_scErr2) {
      logBestEffortError('customer.customerAddress_upsert', _scErr2);
    }
  }

  private async projectPrimaryAddressToRoot(customer: any, tenantId: string, primary: SavedCustomerAddress): Promise<boolean> {
    return projectPrimaryAddressToRootFn(customer, tenantId, primary, { memoryCustomers, isTestRuntime, mergeCustomerPreferences: (id, tid, patch) => this.mergeCustomerPreferences(id, tid, patch) });
  }
  private async syncSavedAddressFromLocation(customer: any, tenantId: string, loc: UpsertSavedAddressInput & { isPrimary?: boolean }): Promise<void> {
    return syncSavedAddressFromLocationFn(customer, tenantId, loc, { withAddressBookLock: (id, fn) => this.withAddressBookLock(id, fn), getCustomerById: (id, tid) => this.getCustomerById(id, tid), canonicalAddressListFor: (cust, tid) => this.canonicalAddressListFor(cust, tid), persistSavedAddresses: (cust, tid, list, nowIso, tombstones) => this.persistSavedAddresses(cust, tid, list, nowIso, tombstones) });
  }

  private async logAddressSyncFailure(scope: string, tenantId: string, customerId: string, err: unknown): Promise<void> {
    return logAddressSyncFailureFn(scope, tenantId, customerId, err);
  }

  /**
   * Mengambil setting MQL untuk tenant
   */
  public async getMqlSettings(tenantId: string): Promise<{ mqlThresholdBubbles: number; mqlAutoLeadEnabled: boolean }> {
    try {
      const tenant = await prisma.tenant.findFirst({ where: { id: tenantId } });
      return {
        mqlThresholdBubbles: tenant?.mql_threshold_bubbles ?? 5,
        mqlAutoLeadEnabled: tenant?.mql_auto_lead_enabled ?? true,
      };
    } catch (error) {
      return { mqlThresholdBubbles: 5, mqlAutoLeadEnabled: true };
    }
  }

  /**
   * Memperbarui setting MQL untuk tenant
   */
  public async updateMqlSettings(
    tenantId: string,
    settings: { mqlThresholdBubbles?: number; mqlAutoLeadEnabled?: boolean }
  ): Promise<{ mqlThresholdBubbles: number; mqlAutoLeadEnabled: boolean }> {
    try {
      const tenant = await prisma.tenant.findFirst({ where: { id: tenantId } });
      const targetId = tenant?.id || tenantId;

      const updated = await prisma.tenant.upsert({
        where: { id: targetId },
        create: {
          id: targetId,
          slug: targetId,
          name: `Default Clinic`,
          ...(settings.mqlThresholdBubbles !== undefined && { mql_threshold_bubbles: settings.mqlThresholdBubbles }),
          ...(settings.mqlAutoLeadEnabled !== undefined && { mql_auto_lead_enabled: settings.mqlAutoLeadEnabled }),
        },
        update: {
          ...(settings.mqlThresholdBubbles !== undefined && { mql_threshold_bubbles: settings.mqlThresholdBubbles }),
          ...(settings.mqlAutoLeadEnabled !== undefined && { mql_auto_lead_enabled: settings.mqlAutoLeadEnabled }),
        },
      });

      return {
        mqlThresholdBubbles: updated.mql_threshold_bubbles,
        mqlAutoLeadEnabled: updated.mql_auto_lead_enabled,
      };
    } catch (error) {
      return {
        mqlThresholdBubbles: settings.mqlThresholdBubbles ?? 5,
        mqlAutoLeadEnabled: settings.mqlAutoLeadEnabled ?? true,
      };
    }
  }

  /**
   * Mengiterasi jumlah pesan/bubble inbound customer, dan mengevaluasi status MQL.
   * Jika jumlah bubble mencapai/melebihi threshold MQL (default: 5) dan customer belum MQL,
   * otomatis ubah status customer menjadi MQL dan picu event 'Lead' via CAPI.
   */
  public async incrementCustomerMessageCount(customerId: string, tenantId: string): Promise<{ customer: any; newlyTriggeredMql: boolean }> {
    let newlyTriggeredMql = false;
    let updatedCustomer: any = null;

    try {
      // 1. Ambil tenant settings (threshold & auto lead)
      const settings = await this.getMqlSettings(tenantId);
      const mqlThreshold = settings.mqlThresholdBubbles;
      const mqlAutoLead = settings.mqlAutoLeadEnabled;

      // 2. Fetch customer saat ini
      const current = await prisma.customer.findUnique({
        where: { id: customerId },
        include: { labels: { include: { label: true } } },
      });
      if (!current || current.is_admin_labeled || hasBypassLabel(current)) {
        return { customer: current, newlyTriggeredMql: false };
      }

      const newCount = (current.mql_bubble_count || 0) + 1;
      const shouldQualifyMql = !current.is_mql && newCount >= mqlThreshold;

      if (shouldQualifyMql) {
        newlyTriggeredMql = true;
      }

      updatedCustomer = await getCustomerRepository().update(
        customerId,
        {
          mql_bubble_count: newCount,
          is_mql: current.is_mql || shouldQualifyMql,
          mql_triggered_at: shouldQualifyMql ? new Date() : current.mql_triggered_at,
        },
        tenantId
      );

      // Repository update tidak menyertakan relasi adClick; ambil ulang untuk CAPI Lead.
      try {
        const withAdClick = await prisma.customer.findUnique({
          where: { id: customerId },
          include: { adClick: true },
        });
        if (withAdClick) updatedCustomer = withAdClick;
      } catch (_scErr3) { logBestEffortError('customer.customer_findUnique', _scErr3); }

      // Update memory store fallback if exists
      for (const [phone, cust] of memoryCustomers.entries()) {
        if (cust.id === customerId) {
          cust.mql_bubble_count = newCount;
          cust.is_mql = updatedCustomer.is_mql;
          cust.mql_triggered_at = updatedCustomer.mql_triggered_at;
          break;
        }
      }

      // 3. Jika baru saja memenuhi MQL dan auto lead aktif, picu event CAPI 'Lead'
      if (shouldQualifyMql && mqlAutoLead) {
        try {
          const { capiService } = await import('./capi.service');
          const { auditService } = await import('./audit.service');

          const capiResult = await capiService.sendCapiEvent({
            eventName: 'Lead',
            customer: updatedCustomer,
            adClick: (updatedCustomer as any)?.adClick || undefined,
            tenantId,
            customData: {
              mql_bubble_count: newCount,
              mql_threshold: mqlThreshold,
              triggered_reason: 'MQL_BUBBLE_THRESHOLD_REACHED',
            },
          });

          if (capiResult.success) {
            console.log(`[MQL AUTOMATION] Customer ${customerId} (${updatedCustomer.phone}) reached ${newCount} bubbles (threshold: ${mqlThreshold}). Lead event sent to Meta CAPI.`);
            await auditService.logAdminAction({
              apiKey: 'SYSTEM_MQL_WORKER',
              adminIdentity: 'System (MQL Automation)',
              action: 'MQL_LEAD_EVENT_SENT',
              targetId: customerId,
              tenantId,
              payload: {
                mql_bubble_count: newCount,
                mql_threshold: mqlThreshold,
                event_id: capiResult.sentEventId,
                events_received: capiResult.eventsReceived ?? capiResult.events_received ?? 0,
                delivery_confirmed: capiResult.deliveryConfirmed ?? false,
                fbtrace_id: capiResult.fbtrace_id || null,
                hasAdClick: !!(updatedCustomer as any)?.adClick,
              },
            });
          } else {
            console.warn(`[MQL AUTOMATION] Lead event skipped or failed for customer ${customerId}: ${capiResult.message}`);
          }
        } catch (capiErr: any) {
          console.error(`[MQL AUTOMATION] Failed to send Lead CAPI event for customer ${customerId}:`, capiErr.message);
        }

        // Live Chat Hub publish for real-time dashboard UI update
        try {
          const { getLiveChatHub } = await import('./live-chat-hub.service');
          getLiveChatHub().publish({
            type: 'conversation.updated',
            tenantId,
            payload: {
              event: 'customer:mql_updated',
              customerId,
              phone: updatedCustomer.phone,
              name: updatedCustomer.name,
              isMql: true,
              mqlBubbleCount: newCount,
              mqlTriggeredAt: updatedCustomer.mql_triggered_at,
            },
          }).catch((_scErr3) => logBestEffortError('customer.livechat_hub', _scErr3));
        } catch (hubErr) {
          logBestEffortError('customer.livechat_hub', hubErr);
        }
      }

      // Auto-sync kontak ke Google Contacts saat MQL ter-trigger
      if (shouldQualifyMql) {
        import('./google-contacts.service')
          .then(({ googleContactsService }) => {
            googleContactsService.syncCustomer(tenantId, customerId, { trigger: 'chat' }).catch((_scErr3) => logBestEffortError('customer.google_contacts', _scErr3));
          })
          .catch((_scErr2) => logBestEffortError('customer.google_contacts', _scErr2));
      }

      return { customer: updatedCustomer, newlyTriggeredMql };
    } catch (error) {
      // Memory store fallback
      for (const [phone, cust] of memoryCustomers.entries()) {
        if (cust.id === customerId) {
          cust.mql_bubble_count = (cust.mql_bubble_count || 0) + 1;
          if (!cust.is_mql && cust.mql_bubble_count >= 5) {
            cust.is_mql = true;
            cust.mql_triggered_at = new Date();
            newlyTriggeredMql = true;
          }
          return { customer: cust, newlyTriggeredMql };
        }
      }
      return { customer: null, newlyTriggeredMql: false };
    }
  }

  /**
   * Mengambil daftar customer dengan perhitungan LTV dan tracking code adClick
   */
  public async listCustomersWithLtvAndAdClick(
    tenantId: string,
    options?: {
      search?: string;
      page?: number;
      pageSize?: number;
      mqlOnly?: boolean;
      segment?: 'all' | 'purchased' | 'mql' | 'prospect';
      sortBy?: string;
      sortOrder?: 'asc' | 'desc';
      includeArchived?: boolean;
    }
  ): Promise<{
    customers: Array<{
      id: string;
      phone: string;
      name: string | null;
      status: string;
      isMql: boolean;
      mqlBubbleCount: number;
      mqlTriggeredAt: Date | null;
      trackingCode: string;
      adClick: any;
      ltv: number;
      reservationCount: number;
      createdAt: Date;
      updatedAt: Date;
      aiOverride: string | null;
      isAdminLabeled: boolean;
      isHoldLabeled: boolean;
      kecamatan: string | null;
      kota: string | null;
      kelurahan: string | null;
      distanceKm: number | null;
      ongkir: number | null;
      staffOwnership?: StaffOwnershipView | null;
      children: Array<{ id: string; name: string; raw_age_text: string | null; birth_date: Date | null; birth_date_source: string | null; age_months_at_registration: number | null; current_age: string }>;
    }>;
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
    stats?: {
      totalCustomers: number;
      totalPurchasers: number;
      totalMql: number;
      totalProspects: number;
      totalRevenue: number;
    };
  }> {
    const page = Math.max(1, options?.page || 1);
    const pageSize = Math.max(1, Math.min(100, options?.pageSize || 20));
    const search = options?.search?.trim();
    const mqlOnly = options?.mqlOnly;
    const segment = options?.segment || 'all';
    const sortBy = options?.sortBy || 'created_at';
    const sortOrder: 'asc' | 'desc' = options?.sortOrder === 'asc' ? 'asc' : 'desc';
    const includeArchived = options?.includeArchived === true;

    try {
      // SEC-AUDIT-14: customer yang di-arsipkan via /reset tidak muncul di daftar (kecuali includeArchived).
      // sandbox & staf internal tetap tersembunyi (D4) walau includeArchived=true.
      const where: any = { tenant_id: tenantId, is_sandbox_test: false, is_internal_staff: false, deleted_at: includeArchived ? undefined : null };
      if (mqlOnly || segment === 'mql') {
        where.is_mql = true;
      }
      if (segment === 'purchased') {
        where.reservations = { some: { status: { notIn: ['cancelled', 'rejected'] } } };
      } else if (segment === 'prospect') {
        where.reservations = { none: { status: { notIn: ['cancelled', 'rejected'] } } };
      }
      if (search) {
        const rawSearch = String(search || '').trim();
        const tokens = tokenizeCustomerSearch(rawSearch);
        const prefIds = await resolvePreferenceMatchedIds(prisma as any, tenantId, tokens);
        const searchWhere = buildCustomerSearchWhere(rawSearch, prefIds);
        if ((searchWhere as any)?.AND) {
          where.AND = [
            ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
            ...(searchWhere as any).AND,
          ];
        }
      }

      let orderBy: any = { created_at: sortOrder };
      if (sortBy === 'name') orderBy = { name: sortOrder };
      else if (sortBy === 'phone') orderBy = { phone: sortOrder };
      else if (sortBy === 'kecamatan') orderBy = { kecamatan: sortOrder };
      else if (sortBy === 'kota') orderBy = { kota: sortOrder };
      else if (sortBy === 'mqlBubbleCount') orderBy = { mql_bubble_count: sortOrder };
      else if (sortBy === 'created_at') orderBy = { created_at: sortOrder };
      else if (sortBy === 'ltv') orderBy = { ltv_cache: sortOrder };
      else if (sortBy === 'reservations' || sortBy === 'reservationCount') {
        orderBy = { reservations: { _count: sortOrder } };
      }

      const isLtvSort = sortBy === 'ltv';

      const t0 = Date.now();
      const [rawCustomers, total] = await Promise.all([
        prisma.customer.findMany({
          where,
          include: {
            adClick: true,
            reservations: {
              where: { status: { notIn: ['cancelled', 'rejected'] } },
            },
            // [ISU-1B] Anak dibawa agar form reservasi bisa prefill deterministik.
            children: { orderBy: { created_at: 'asc' } },
          },
          orderBy: isLtvSort ? { ltv_cache: sortOrder } : orderBy,
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        prisma.customer.count({ where }),
      ]);
      const findManyMs = Date.now() - t0;

      const cacheKeyStats = `customers:stats:${tenantId}`;
      let stats = responseCacheService.get<any>(cacheKeyStats);

      if (!stats) {
        try {
          const [totalCustomersCount, totalPurchasersCount, totalMqlCount, totalRevAgg] = await Promise.all([
            prisma.customer.count({ where: { tenant_id: tenantId, is_sandbox_test: false, is_internal_staff: false } }),
            prisma.customer.count({
              where: { tenant_id: tenantId, is_sandbox_test: false, is_internal_staff: false, reservations: { some: { status: { notIn: ['cancelled', 'rejected'] } } } },
            }),
            prisma.customer.count({
              where: { tenant_id: tenantId, is_sandbox_test: false, is_internal_staff: false, is_mql: true },
            }),
            prisma.reservation.aggregate({
              where: { tenant_id: tenantId, status: { notIn: ['cancelled', 'rejected'] }, customer: { is_sandbox_test: false, is_internal_staff: false } },
              _sum: { purchase_value: true },
            }),
          ]);
          stats = {
            totalCustomers: totalCustomersCount,
            totalPurchasers: totalPurchasersCount,
            totalMql: totalMqlCount,
            totalProspects: Math.max(0, totalCustomersCount - totalPurchasersCount),
            totalRevenue: totalRevAgg?._sum?.purchase_value || 0,
            revenueBasis: {
              basis: 'all_time',
              source: 'purchase_value',
              includesDeliveryFee: false,
              discountApplied: false,
              label: 'Total Belanja Pasien (All-Time)',
            },
          };
          responseCacheService.set(cacheKeyStats, stats, 15);
        } catch {
          stats = {
            totalCustomers: total,
            totalPurchasers: 0,
            totalMql: 0,
            totalProspects: total,
            totalRevenue: 0,
            revenueBasis: {
              basis: 'all_time',
              source: 'purchase_value',
              includesDeliveryFee: false,
              discountApplied: false,
              label: 'Total Belanja Pasien (All-Time)',
            },
          };
        }
      }

      const { resolveTreatmentValue } = await import('./capi.service');

      // Phase 1.5: Batch-resolve unique treatment texts to avoid N+1 per-row awaits
      const tResolve = Date.now();
      const uniqueTexts = new Set<string>();
      for (const c of rawCustomers) {
        if (c.reservations) {
          for (const r of c.reservations) {
            if ((r.purchase_value === null || r.purchase_value === undefined || r.purchase_value === 0) && (r.treatment_detail || r.raw_text)) {
              uniqueTexts.add((r.treatment_detail || r.raw_text) as string);
            }
          }
        }
      }
      const treatmentMemoMap = new Map<string, number>();
      if (uniqueTexts.size > 0) {
        const textArr = Array.from(uniqueTexts);
        const results = await Promise.all(textArr.map(async (t) => [t, (await resolveTreatmentValue(t, tenantId)) ?? 0] as const));
        for (const [t, v] of results) treatmentMemoMap.set(t, v);
      }
      const resolveMs = Date.now() - tResolve;

      const ownershipMap = await staffOwnershipService.getByCustomerIds(
        tenantId,
        rawCustomers.map((c) => c.id)
      );

      let customers = rawCustomers.map((c) => {
          let ltv = 0;
          if (c.reservations && c.reservations.length > 0) {
            for (const r of c.reservations) {
              let val = r.purchase_value;
              if (val === null || val === undefined || val === 0) {
                if (r.status === 'hold' || (r.treatment_detail && r.treatment_detail.startsWith('[HOLD]'))) {
                  val = 0;
                } else {
                  const text = r.treatment_detail || r.raw_text;
                  if (text) {
                    val = treatmentMemoMap.get(text) ?? 0;
                  } else {
                    val = 0;
                  }
                }
              }
              ltv += val;
            }
          }

          const trackingCode = c.adClick?.trackingCode || `TC-${c.id.replace(/-/g, '').slice(0, 8).toUpperCase()}`;

          return {
            id: c.id,
            phone: c.phone,
            name: c.name || null,
            status: c.status,
            isMql: c.is_mql,
            mqlBubbleCount: c.mql_bubble_count || 0,
            mqlTriggeredAt: c.mql_triggered_at || null,
            trackingCode,
            adClick: c.adClick || null,
            ltv,
            reservationCount: c.reservations.length,
            createdAt: c.created_at,
            updatedAt: c.updated_at,
            aiOverride: c.ai_override || null,
            isAdminLabeled: !!c.is_admin_labeled,
            isHoldLabeled: !!c.is_hold_labeled,
            kecamatan: c.kecamatan || c.pending_kecamatan || null,
            kota: c.kota || c.pending_kota || null,
            kelurahan: c.kelurahan || c.pending_kelurahan || null,
            distanceKm: c.distance_km ?? null,
            ongkir: c.ongkir ?? null,
            children: mapCustomerListChildren((c as any).children),
            staffOwnership: ownershipMap.get(c.id) ?? null,
            location_source: c.location_source || null,
            effective_location_source: resolveLocationSource(c),
            location_source_label: buildLocationSourceLabel(resolveEffectiveLocationSource(c)),
          };
        });

      // Phase 4: LTV sort now handled by DB-level ltv_cache â€” no JS sort needed
      // (removed: customers.sort + slice for isLtvSort)

      // Phase 7: Observability â€” structured log per request
      const elapsed = Date.now() - t0;
      console.log(JSON.stringify({ route: 'listCustomers', elapsed, findManyMs, resolveMs, page, sortBy, total, customersReturned: customers.length }));
      if (elapsed > 500) {
        console.warn(JSON.stringify({ route: 'listCustomers', elapsed, slow: true, findManyMs, resolveMs }));
      }

      return {
        customers,
        total,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
        stats,
      };
    } catch (error) {
      let list = Array.from(memoryCustomers.values()).filter((c) => c.tenant_id === tenantId && !c.is_sandbox_test && !c.is_internal_staff);
      if (!includeArchived) {
        list = list.filter((c) => !c.deleted_at);
      }
      if (search) {
        list = list.filter((c) => matchesCustomerSearchInMemory(c, search));
      }
      if (mqlOnly) {
        list = list.filter((c) => !!c.is_mql);
      }

      if (sortBy === 'name') {
        list.sort((a, b) => (sortOrder === 'asc' ? (a.name || '').localeCompare(b.name || '') : (b.name || '').localeCompare(a.name || '')));
      } else if (sortBy === 'phone') {
        list.sort((a, b) => (sortOrder === 'asc' ? (a.phone || '').localeCompare(b.phone || '') : (b.phone || '').localeCompare(a.phone || '')));
      }

      return {
        customers: list.slice((page - 1) * pageSize, page * pageSize).map((c) => ({
          id: c.id,
          phone: c.phone,
          name: c.name || null,
          status: c.status || 'active',
          isMql: !!c.is_mql,
          mqlBubbleCount: c.mql_bubble_count || 0,
          mqlTriggeredAt: c.mql_triggered_at || null,
          trackingCode: `TC-${c.id.replace(/-/g, '').slice(0, 8).toUpperCase()}`,
          adClick: null,
          ltv: 0,
          reservationCount: 0,
          createdAt: c.created_at || new Date(),
          updatedAt: c.updated_at || new Date(),
          aiOverride: c.ai_override || null,
          isAdminLabeled: !!c.is_admin_labeled,
          isHoldLabeled: !!c.is_hold_labeled,
          kecamatan: c.kecamatan || c.pending_kecamatan || null,
          kota: c.kota || c.pending_kota || null,
          kelurahan: c.kelurahan || c.pending_kelurahan || null,
          distanceKm: c.distance_km ?? null,
          ongkir: c.ongkir ?? null,
          children: mapCustomerListChildren((c as any).children),
        })),
        total: list.length,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(list.length / pageSize)),
      };
    }
  }

  /**
   * Phase 3: Separate stats endpoint â€” cached 60s, independent from list query.
   */
  public async getCustomerStats(tenantId: string): Promise<{
    totalCustomers: number;
    totalPurchasers: number;
    totalMql: number;
    totalProspects: number;
    totalRevenue: number;
    revenueBasis?: {
      basis: string;
      source: string;
      includesDeliveryFee: boolean;
      discountApplied: boolean;
      label: string;
    };
  }> {
    const cacheKey = `customers:stats:${tenantId}`;
    let stats = responseCacheService.get<any>(cacheKey);
    if (stats) return stats;

    try {
      const [totalCustomersCount, totalPurchasersCount, totalMqlCount, totalRevAgg] = await Promise.all([
        prisma.customer.count({ where: { tenant_id: tenantId, is_sandbox_test: false, is_internal_staff: false } }),
        prisma.customer.count({
          where: { tenant_id: tenantId, is_sandbox_test: false, is_internal_staff: false, reservations: { some: { status: { notIn: ['cancelled', 'rejected'] } } } },
        }),
        prisma.customer.count({
          where: { tenant_id: tenantId, is_sandbox_test: false, is_internal_staff: false, is_mql: true },
        }),
        prisma.reservation.aggregate({
          where: { tenant_id: tenantId, status: { notIn: ['cancelled', 'rejected'] }, customer: { is_sandbox_test: false, is_internal_staff: false } },
          _sum: { purchase_value: true },
        }),
      ]);
      stats = {
        totalCustomers: totalCustomersCount,
        totalPurchasers: totalPurchasersCount,
        totalMql: totalMqlCount,
        totalProspects: Math.max(0, totalCustomersCount - totalPurchasersCount),
        totalRevenue: totalRevAgg?._sum?.purchase_value || 0,
        revenueBasis: {
          basis: 'all_time',
          source: 'purchase_value',
          includesDeliveryFee: false,
          discountApplied: false,
          label: 'Total Belanja Pasien (All-Time)',
        },
      };
      responseCacheService.set(cacheKey, stats, 60);
    } catch {
      stats = {
        totalCustomers: 0,
        totalPurchasers: 0,
        totalMql: 0,
        totalProspects: 0,
        totalRevenue: 0,
        revenueBasis: {
          basis: 'all_time',
          source: 'purchase_value',
          includesDeliveryFee: false,
          discountApplied: false,
          label: 'Total Belanja Pasien (All-Time)',
        },
      };
    }
    return stats;
  }

  /**
   * Phase 4: Recalculate and persist ltv_cache for a single customer.
   * Called after reservation create/update/cancel to keep ltv_cache in sync.
   * Konsisten dengan listCustomers: jika purchase_value NULL/0, resolve via katalog treatment.
   */
  /**
   * Rumus LTV Kanonis Tunggal:
   * Menghitung ground truth LTV pelanggan dari tabel reservations.
   * Hold = Rp 0 (sampai berstatus confirmed). Cancelled & rejected = Rp 0.
   */
  public async computeCustomerLtv(customerId: string, tenantId?: string): Promise<number> {
    return computeCustomerLtv(customerId, tenantId);
  }

  /**
   * Phase 4: Recalculate and persist ltv_cache for a single customer.
   * Single-Writer resmi untuk kolom ltv_cache.
   */
  public async recalculateCustomerLtv(customerId: string, tenantId?: string): Promise<number> {
    try {
      const ltv = await computeCustomerLtv(customerId, tenantId);
      await getCustomerRepository().update(customerId, { ltv_cache: ltv }, tenantId || DEFAULT_TENANT_ID);
      return ltv;
    } catch (err: any) {
      console.warn('[CUSTOMER] recalculateCustomerLtv failed:', err.message);
      return 0;
    }
  }

  /**
   * Phase 4: One-time backfill of ltv_cache for all customers.
   * Run via: npx tsx -e "import('./src/services/customer.service').then(s => s.customerService.backfillAllLtvCache())"
   */
  public async backfillAllLtvCache(): Promise<number> {
    const customers = await prisma.customer.findMany({ select: { id: true } });
    let count = 0;
    for (const c of customers) {
      await this.recalculateCustomerLtv(c.id);
      count++;
    }
    return count;
  }

  /**
   * Mengambil data fakta (Ground Truth) mengenai riwayat reservasi pelanggan dari database.
   */
  public async getCustomerGroundTruth(
    customerId: string,
    tenantId: string
  ): Promise<CustomerGroundTruth | null> {
    try {
      const customer = await prisma.customer.findUnique({
        where: { id: customerId },
        include: {
          reservations: {
            where: { tenant_id: tenantId },
            orderBy: { created_at: 'desc' },
          },
        },
      });

      if (!customer) return null;

      const activeServices: string[] = [];
      const historicalServicesSet = new Set<string>();
      const now = new Date();

      for (const res of customer.reservations) {
        const serviceName = res.treatment_detail || res.treatment_category;
        if (!serviceName) continue;

        const st = (res.status || '').toLowerCase();
        if (st === 'cancelled') continue;

        const isFutureOrNullDate = !res.booking_date || new Date(res.booking_date) >= now;
        if (st === 'pending' || (st === 'confirmed' && isFutureOrNullDate)) {
          activeServices.push(serviceName);
        } else if (st === 'confirmed' && res.booking_date && new Date(res.booking_date) < now) {
          historicalServicesSet.add(serviceName);
        }
      }

      return {
        name: customer.name || null,
        activeServices,
        historicalServices: Array.from(historicalServicesSet),
        preferences: (customer.preferences as Record<string, any> | null) ?? undefined,
      };
    } catch (err: any) {
      console.warn('[Customer Service] getCustomerGroundTruth failed:', err?.message || err);
      return null;
    }
  }

  /**
   * Refresh & Hitung Ulang Lokasi, Jarak & Ongkir Customer (Hierarchy of Truth)
   * Tier1 (Bidan/Staff outbound GPS) â†’ Tier2 (Customer inbound GPS) â†’ Tier3 (DB lat/lng) â†’ Tier4 (Geocoding kelurahan/kecamatan)
   */
  public async refreshCustomerLocationAndOngkir(
    customerId: string,
    tenantId: string = DEFAULT_TENANT_ID,
    performedBy?: string
  ) {
    const { refreshCustomerLocationAndOngkir: refreshCustomerLocationAndOngkirHelper } = await import('./customer-location-refresh.service');
    return refreshCustomerLocationAndOngkirHelper(
      customerId,
      tenantId,
      performedBy,
      (id, tid) => this.getCustomerById(id, tid),
      () => memoryCustomers
    );
  }

  /**
   * Sync foto profil customer dari WhatsApp Gateway secara background (non-blocking & rate-limited).
   * URL standar yang diambil dari WAHA/CDN WhatsApp disimpan ke database PostgreSQL.
   */
  public async syncProfilePictureInBackground(
    customerId: string,
    phone: string,
    tenantId: string,
    force = false
  ): Promise<void> {
    if (!phone) return;
    setImmediate(async () => {
      try {
        let shouldFetch = force;
        if (!force) {
          try {
            const customer = await prisma.customer.findUnique({
              where: { id: customerId },
              select: { profile_picture_updated_at: true, profile_picture_url: true },
            });
            if (!customer?.profile_picture_updated_at) {
              shouldFetch = true;
            } else {
              const ageMs = Date.now() - new Date(customer.profile_picture_updated_at).getTime();
              const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;
              if (ageMs > THREE_DAYS_MS) {
                shouldFetch = true;
              }
            }
          } catch {
            const mem = memoryCustomers.get(phone);
            if (!mem?.profile_picture_updated_at) {
              shouldFetch = true;
            }
          }
        }

        if (shouldFetch) {
          const { resolveGatewayForTenant } = await import('../integrations/whatsapp/factory');
          const gateway = await resolveGatewayForTenant(tenantId);
          if (gateway && typeof gateway.getProfilePicture === 'function') {
            const picUrl = await gateway.getProfilePicture(phone);
            await this.updateProfilePicture(customerId, phone, picUrl, tenantId);
          }
        }
      } catch (_scErr3) {
        logBestEffortError('customer.customer_findUnique', _scErr3);
      }
    });
  }

  /**
   * Simpan URL foto profil ke database & memory fallback.
   */
  public async updateProfilePicture(
    customerId: string,
    phone: string,
    profilePictureUrl: string | null,
    tenantId: string
  ): Promise<void> {
    const now = new Date();
    try {
      await getCustomerRepository().update(
        customerId,
        {
          profile_picture_url: profilePictureUrl || null,
          profile_picture_updated_at: now,
        },
        tenantId
      );
    } catch (_scErr2) {
      logBestEffortError('customer.best_effort', _scErr2);
    }
    const mem = memoryCustomers.get(phone);
    if (mem) {
      mem.profile_picture_url = profilePictureUrl || null;
      mem.profile_picture_updated_at = now;
    }
  }

  /**
   * KB-6: ambil referensi ongkir terakhir customer agar admin tidak perlu
   * memasukkan ulang di next treatment. Prioritas: delivery_fee snapshot
   * reservasi terakhir (bukan cancelled) â†’ estimasi chat (valid & same address)
   * â†’ kartu alamat aktif â†’ fallback Customer.ongkir resmi.
   * DB offline â†’ null (pemanggil memakai default masing-masing).
   */
  public async getLastDeliveryFee(customerId: string, tenantId?: string): Promise<number | null> {
    try {
      const last = await prisma.reservation.findFirst({
        where: {
          customer_id: customerId,
          ...(tenantId ? { tenant_id: tenantId } : {}),
          status: { not: 'cancelled' },
          delivery_fee: { not: null },
        },
        orderBy: { created_at: 'desc' },
        select: { delivery_fee: true },
      });
      const snapshot = (last as any)?.delivery_fee;
      if (typeof snapshot === 'number' && snapshot >= 0) return snapshot;
    } catch (_scErr2) { logBestEffortError('customer.reservation_findFirst', _scErr2); }
    try {
      const cust = await prisma.customer.findFirst({
        where: { id: customerId, ...(tenantId ? { tenant_id: tenantId } : {}) },
        select: {
          ongkir: true,
          preferences: true,
          lat: true,
          lng: true,
          kelurahan: true,
          kecamatan: true,
          kota: true,
        },
      });
      if (cust) {
        const prefs = (cust.preferences as any) || {};

        // 2. Estimasi chat: HANYA bila belum kedaluwarsa DAN alamatnya sama dengan alamat aktif.
        const estimate = prefs.distance_estimate;
        if (estimate && typeof estimate === 'object') {
          const expiresAtMs = estimate.expires_at ? Date.parse(String(estimate.expires_at)) : NaN;
          const notExpired = Number.isFinite(expiresAtMs) && expiresAtMs > Date.now();
          const active = resolveActiveAddressFromList(parseSavedAddresses(prefs));
          const activeKey = active
            ? buildAddressKey(active)
            : buildAddressKey({
                lat: (cust as any).lat,
                lng: (cust as any).lng,
                address: prefs.address ?? prefs.full_address,
                kelurahan: (cust as any).kelurahan,
                kecamatan: (cust as any).kecamatan,
                kota: (cust as any).kota,
              });
          const sameAddress = Boolean(estimate.address_key) && estimate.address_key === activeKey;
          const estOngkir = estimate.ongkir;
          if (notExpired && sameAddress && typeof estOngkir === 'number' && !isNaN(estOngkir) && estOngkir >= 0) {
            return estOngkir;
          }
        }

        // 3. Kartu buku alamat aktif (primary menang; fallback lastUsedAt terbaru).
        const active = resolveActiveAddressFromList(parseSavedAddresses(prefs));
        if (typeof active?.ongkir === 'number' && !isNaN(active.ongkir) && active.ongkir >= 0) {
          return active.ongkir;
        }

        // 4. Fallback legacy: Customer.ongkir resmi
        const legacy = (cust as any)?.ongkir;
        if (typeof legacy === 'number' && legacy >= 0) return legacy;
      }
    } catch (_scErr2) { logBestEffortError('customer.customer_findFirst', _scErr2); }
    return null;
  }
}

export interface CustomerGroundTruth {
  name: string | null;
  activeServices: string[];
  historicalServices: string[];
  preferences?: Record<string, any>;
}


/**
 * Rumus LTV Kanonis Tunggal:
 * - Menghitung nilai transaksi ground truth dari basis data reservasi pelanggan.
 * - Aturan Keras:
 *   1. Status 'cancelled', 'rejected', dan 'hold' = Rp 0 (slot hold belum disepakati / belum confirmed).
 *   2. Reservasi dengan purchase_value > 0 dihitung langsung.
 *   3. Reservasi confirmed/completed dengan purchase_value NULL/0 di-resolve via treatment catalog (resolveTreatmentValue).
 */
export async function computeCustomerLtv(customerId: string, tenantId?: string): Promise<number> {
  const where: any = {
    customer_id: customerId,
    status: { notIn: ['cancelled', 'rejected', 'hold'] },
  };
  if (tenantId) where.tenant_id = tenantId;

  const reservations = await prisma.reservation.findMany({
    where,
    select: { status: true, purchase_value: true, treatment_detail: true, raw_text: true },
  });

  let ltv = 0;
  let needsResolve = false;

  if (Array.isArray(reservations)) {
    for (const r of reservations) {
      if (r.purchase_value !== null && r.purchase_value !== undefined && r.purchase_value !== 0) {
        ltv += r.purchase_value;
      } else {
        needsResolve = true;
      }
    }
  }

  if (needsResolve && Array.isArray(reservations)) {
    const { resolveTreatmentValue } = await import('./capi.service');
    for (const r of reservations) {
      if (r.purchase_value === null || r.purchase_value === undefined || r.purchase_value === 0) {
        const text = r.treatment_detail || r.raw_text;
        if (text) {
          const resolved = (await resolveTreatmentValue(text, tenantId)) ?? 0;
          ltv += resolved;
        }
      }
    }
  }

  return ltv;
}

export const customerService = new CustomerService();
