import { describe, it, expect, beforeEach, vi } from 'vitest';
import { prisma } from '../../src/db/client';
import { customerService } from '../../src/services/customer.service';
import {
  parseSavedAddresses,
  upsertAddressIntoList,
  ensureSinglePrimary,
  resolveActiveAddress,
  buildAutoLabel,
  addressesMatch,
  normalizeAddressLabel,
  MAX_ADDRESS_LABEL_LENGTH,
  type SavedCustomerAddress,
} from '../../src/domain/customer-address';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';

/**
 * Buku Alamat Pelanggan (Multi-Address Support) — pengujian adversarial
 * multi-varian, OFFLINE (memory fallback). Bukan hafalan satu kalimat.
 */
const TENANT = DEFAULT_TENANT_ID;

let phoneSeq = 0;
const nextPhone = (): string => `6287${Date.now().toString().slice(-6)}${(phoneSeq++).toString().padStart(2, '0')}`;

async function seedCustomer(overrides: Record<string, any> = {}): Promise<any> {
  const c: any = await customerService.getOrCreateCustomer(nextPhone(), 'Bunda Multi', TENANT);
  Object.assign(c, overrides);
  const mem = customerService.getMemoryCustomers();
  mem.set(c.phone, c);
  mem.set(c.id, c);
  return c;
}

function mkAddr(over: Partial<SavedCustomerAddress>): SavedCustomerAddress {
  const now = new Date().toISOString();
  return {
    id: over.id || `addr-${Math.random().toString(36).slice(2)}`,
    label: over.label || 'Rumah',
    address: over.address || '',
    kelurahan: over.kelurahan ?? null,
    kecamatan: over.kecamatan ?? null,
    kota: over.kota ?? null,
    lat: over.lat ?? null,
    lng: over.lng ?? null,
    distanceKm: over.distanceKm ?? null,
    ongkir: over.ongkir ?? null,
    landmark: over.landmark ?? null,
    locationSource: over.locationSource ?? 'estimated_area',
    isPrimary: over.isPrimary ?? false,
    createdAt: over.createdAt || now,
    lastUsedAt: over.lastUsedAt || now,
  } as SavedCustomerAddress;
}

describe('Domain buku alamat — upsert & dedup', () => {
  it('tambah alamat kedua TIDAK menghapus alamat pertama', () => {
    const now = new Date().toISOString();
    const a = mkAddr({ id: 'a1', address: 'Jl. Rungkut Kidul No.1', kelurahan: 'Rungkut Kidul', kecamatan: 'Rungkut', kota: 'Surabaya', isPrimary: true, lat: -7.32, lng: 112.77 });
    const { list } = upsertAddressIntoList([a], {
      address: 'Jl. Kenanga No.5', kelurahan: 'Waru', kecamatan: 'Waru', kota: 'Sidoarjo', lat: -7.35, lng: 112.72,
    }, now);
    expect(list.length).toBe(2);
    expect(list.find((x) => x.id === 'a1')).toBeTruthy();
    expect(list.filter((x) => x.isPrimary).length).toBe(1);
  });

  it('dedup KETAT: beda jalan dalam kecamatan SAMA tetap 2 entri', () => {
    const now = new Date().toISOString();
    const a = mkAddr({ id: 'a1', address: 'Jl. Melati No.1', kelurahan: 'Waru', kecamatan: 'Waru', kota: 'Sidoarjo', isPrimary: true });
    const { list } = upsertAddressIntoList([a], {
      address: 'Jl. Anggrek No.9', kelurahan: 'Waru', kecamatan: 'Waru', kota: 'Sidoarjo',
    }, now);
    expect(list.length).toBe(2);
  });

  it('dedup: alamat jalan+kelurahan+kecamatan identik → UPDATE (bukan duplikat)', () => {
    const now = new Date().toISOString();
    const a = mkAddr({ id: 'a1', address: 'Jl. Melati No.1', kelurahan: 'Waru', kecamatan: 'Waru', kota: 'Sidoarjo', isPrimary: true, ongkir: 10000 });
    const { list, entry } = upsertAddressIntoList([a], {
      address: 'jl. melati no.1', kelurahan: 'waru', kecamatan: 'waru', kota: 'sidoarjo', ongkir: 12000,
    }, now);
    expect(list.length).toBe(1);
    expect(entry.id).toBe('a1');
    expect(entry.ongkir).toBe(12000);
  });

  it('dedup: titik <150 m dianggap rumah sama walau teks beda tipis', () => {
    const a = mkAddr({ lat: -7.35, lng: 112.72, address: 'A', kelurahan: 'Waru', kecamatan: 'Waru' });
    const b = mkAddr({ lat: -7.3501, lng: 112.7201, address: 'B', kelurahan: 'Waru', kecamatan: 'Waru' });
    expect(addressesMatch(a, b)).toBe(true);
  });
});

describe('Domain buku alamat — label unik', () => {
  it('label otomatis unik saat dua rumah di kecamatan sama', () => {
    const a = mkAddr({ label: 'Rumah Waru', kecamatan: 'Waru' });
    expect(buildAutoLabel([a], 'Waru', null)).toBe('Rumah Waru 2');
    expect(buildAutoLabel([a], 'Waru', null)).not.toBe('Rumah Waru');
  });

  it('label request eksplisit dipakai bila belum ada', () => {
    expect(buildAutoLabel([], 'Waru', 'Rumah Nenek')).toBe('Rumah Nenek');
  });

  it('label dipotong ke batas maksimum (anti label kepanjangan)', () => {
    const long = 'R'.repeat(120);
    expect(normalizeAddressLabel(long)?.length).toBe(MAX_ADDRESS_LABEL_LENGTH);
    const { entry } = upsertAddressIntoList([], { label: long, address: 'Jl. Panjang' }, '2026-10-18T00:00:00Z');
    expect(entry.label.length).toBe(MAX_ADDRESS_LABEL_LENGTH);
    // Label auto (tanpa label eksplisit) juga dibatasi.
    expect(buildAutoLabel([], 'W'.repeat(200), null).length).toBeLessThanOrEqual(MAX_ADDRESS_LABEL_LENGTH);
  });
});

describe('Domain buku alamat — primary & resolusi', () => {
  it('resolveActiveAddress: primary menang', () => {
    const older = mkAddr({ id: 'p', isPrimary: true, lastUsedAt: '2026-01-01T00:00:00Z' });
    const newer = mkAddr({ id: 'n', isPrimary: false, lastUsedAt: '2026-10-01T00:00:00Z' });
    expect(resolveActiveAddress([older, newer])?.id).toBe('p');
  });

  it('resolveActiveAddress tanpa primary → lastUsedAt terbaru', () => {
    const older = mkAddr({ id: 'o', lastUsedAt: '2026-01-01T00:00:00Z' });
    const newer = mkAddr({ id: 'n', lastUsedAt: '2026-10-01T00:00:00Z' });
    expect(resolveActiveAddress([older, newer])?.id).toBe('n');
  });

  it('ensureSinglePrimary memaksa tepat 1 primary', () => {
    const a = mkAddr({ id: 'a', isPrimary: true });
    const b = mkAddr({ id: 'b', isPrimary: true });
    const out = ensureSinglePrimary([a, b], 'b');
    expect(out.filter((x) => x.isPrimary).length).toBe(1);
    expect(out.find((x) => x.isPrimary)?.id).toBe('b');
  });
});

describe('Domain buku alamat — backward-compat', () => {
  it('preferences lama tanpa saved_addresses → daftar kosong (tidak melempar)', () => {
    expect(parseSavedAddresses({ address: 'Jl. Lama No.1' })).toEqual([]);
    expect(parseSavedAddresses(undefined)).toEqual([]);
    expect(parseSavedAddresses(null)).toEqual([]);
  });

  it('entri kotor/invalid dibuang tanpa merusak entri valid', () => {
    const valid = mkAddr({ id: 'ok', label: 'Rumah' });
    const out = parseSavedAddresses({ saved_addresses: [valid, { junk: true }, null] });
    expect(out.length).toBe(1);
    expect(out[0].id).toBe('ok');
  });
});

describe('CustomerService — buku alamat (offline memory fallback)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.customer.findFirst).mockRejectedValue(new Error('Database offline'));
    vi.mocked(prisma.customer.update).mockRejectedValue(new Error('Database offline'));
  });

  it('upsertSavedAddress lalu getSavedAddresses mengembalikan 2 rumah', async () => {
    const c = await seedCustomer({ preferences: {} });
    const first = await customerService.upsertSavedAddress(c.id, {
      address: 'Jl. Rungkut Kidul No.1', kelurahan: 'Rungkut Kidul', kecamatan: 'Rungkut', kota: 'Surabaya', isPrimary: true,
    }, TENANT);
    expect(first).toBeTruthy();
    const second = await customerService.upsertSavedAddress(c.id, {
      address: 'Jl. Kenanga No.5', kelurahan: 'Waru', kecamatan: 'Waru', kota: 'Sidoarjo',
    }, TENANT);
    expect(second).toBeTruthy();
    expect(second!.id).not.toBe(first!.id);
    const list = await customerService.getSavedAddresses(c.id, TENANT);
    expect(list.length).toBe(2);
    expect(list.filter((a) => a.isPrimary).length).toBe(1);
  });

  it('setDefaultAddress memindah primary', async () => {
    const c = await seedCustomer({ preferences: {} });
    const a = await customerService.upsertSavedAddress(c.id, { address: 'Jl. A', kelurahan: 'Waru', kecamatan: 'Waru', kota: 'Sidoarjo', isPrimary: true }, TENANT);
    const b = await customerService.upsertSavedAddress(c.id, { address: 'Jl. B', kelurahan: 'Rungkut', kecamatan: 'Rungkut', kota: 'Surabaya' }, TENANT);
    await customerService.setDefaultAddress(c.id, b!.id, TENANT);
    const list = await customerService.getSavedAddresses(c.id, TENANT);
    expect(list.find((x) => x.isPrimary)?.id).toBe(b!.id);
    expect(list.find((x) => x.id === a!.id)?.isPrimary).toBe(false);
  });
});

describe('CustomerService — pin presisi tidak jadi data hibrida', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.customer.findFirst).mockRejectedValue(new Error('Database offline'));
    vi.mocked(prisma.customer.update).mockRejectedValue(new Error('Database offline'));
  });

  it('teks area rumah-2 pada customer pin presisi: root TETAP, TIDAK melahirkan kartu hantu', async () => {
    const c = await seedCustomer({
      lat: -7.32, lng: 112.77, distance_km: 10, ongkir: 15000,
      location_source: 'gps_pin', share_location_sent: true,
      preferences: {
        address: 'Jl. Rungkut Kidul No.1',
        saved_addresses: [mkAddr({ id: 'home1', label: 'Rumah Rungkut', address: 'Jl. Rungkut Kidul No.1', kelurahan: 'Rungkut Kidul', kecamatan: 'Rungkut', kota: 'Surabaya', lat: -7.32, lng: 112.77, locationSource: 'gps_pin', isPrimary: true })],
      },
    });

    const out: any = await customerService.updateCustomerLocation(
      c.id,
      { kelurahan: 'Waru', kecamatan: 'Waru', kota: 'Sidoarjo', lat: -7.35, lng: 112.72, distanceKm: 18, ongkir: 25000 },
      TENANT,
    );

    // root tetap pin + wilayah rumah-1 (bukan hibrida koordinat A + teks B)
    expect(out.lat).toBeCloseTo(-7.32, 4);
    expect(out.lng).toBeCloseTo(112.77, 4);
    // Root tidak diisi teks area baru; kartu tetap memegang alamat rumah-1.
    expect(out.kelurahan).toBeNull();
    expect(out.kecamatan).toBeNull();
    // Area-only tanpa teks jalan DILARANG melahirkan kartu hantu.
    const list = await customerService.getSavedAddresses(c.id, TENANT);
    expect(list).toHaveLength(1);
    expect(list[0].kecamatan).toBe('Rungkut');
    expect(list[0].locationSource).toBe('gps_pin');
  });

  it('pindah rumah eksplisit via savedAddressId: koordinat root BERPINDAH', async () => {
    const home1 = mkAddr({ id: 'home1', label: 'Rumah Rungkut', address: 'Jl. Rungkut Kidul No.1', kelurahan: 'Rungkut Kidul', kecamatan: 'Rungkut', kota: 'Surabaya', lat: -7.32, lng: 112.77, locationSource: 'gps_pin', isPrimary: true });
    const home2 = mkAddr({ id: 'home2', label: 'Rumah Waru', address: 'Jl. Kenanga No.5', kelurahan: 'Waru', kecamatan: 'Waru', kota: 'Sidoarjo', lat: -7.35, lng: 112.72, locationSource: 'gps_pin' });
    const c = await seedCustomer({
      lat: -7.32, lng: 112.77, distance_km: 10, ongkir: 15000,
      location_source: 'gps_pin', share_location_sent: true,
      preferences: { address: 'Jl. Rungkut Kidul No.1', saved_addresses: [home1, home2] },
    });

    const out: any = await customerService.updateCustomerLocation(
      c.id,
      { savedAddressId: 'home2' } as any,
      TENANT,
    );

    expect(out.lat).toBeCloseTo(-7.35, 4);
    expect(out.lng).toBeCloseTo(112.72, 4);
    const list = await customerService.getSavedAddresses(c.id, TENANT);
    expect(list.find((a) => a.isPrimary)?.id).toBe('home2');
  });

  it('updateCustomer (edit jalan via profil) → sync ke tabel customer_addresses (kunci anti-split-brain REVISI-1 2.1b)', async () => {
    const c = await seedCustomer();
    // Simulasikan DB online agar jalur produksi (bukan fallback memori) tereksekusi:
    // prisma.customer.update resolve, sisanya tetap mock offline bawaan setup.ts.
    const updateSpy = vi.spyOn((prisma as any).customer, 'update').mockImplementation(async (args: any) => ({
      ...(c as any), ...(args?.data || {}),
    }));
    const upsertSpy = vi.spyOn((prisma as any).customerAddress, 'upsert').mockResolvedValue({ id: 'addr-x' } as any);
    try {
      await customerService.updateCustomer(
        (c as any).id,
        { address: 'Jl. Mawar No. 9', kelurahan: 'Waru', kecamatan: 'Waru', kota: 'Sidoarjo', lat: -7.36, lng: 112.73 },
        TENANT
      );
      expect(upsertSpy).toHaveBeenCalled();
      const writes = upsertSpy.mock.calls.map((cl) => (cl?.[0] as any)?.create);
      expect(writes.some((w) => w?.address === 'Jl. Mawar No. 9')).toBe(true);
    } finally {
      upsertSpy.mockRestore();
      updateSpy.mockRestore();
    }
  });
});

describe('CustomerService — proyeksi root saat promosi/hapus alamat (DOM-02 Fase 2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.customer.findFirst).mockRejectedValue(new Error('Database offline'));
    vi.mocked(prisma.customer.update).mockRejectedValue(new Error('Database offline'));
  });

  it('setDefaultAddress mempromosikan root + preferences ke kartu kedua', async () => {
    const c = await seedCustomer({
      kelurahan: 'Rungkut Kidul',
      kecamatan: 'Rungkut',
      kota: 'Surabaya',
      lat: -7.32,
      lng: 112.77,
      distance_km: 10,
      ongkir: 15000,
      location_source: 'estimated_area',
      preferences: {
        address: 'Jl. Rungkut Kidul No.1',
        saved_addresses: [
          mkAddr({ id: 'a1', label: 'Rumah Rungkut', address: 'Jl. Rungkut Kidul No.1', kelurahan: 'Rungkut Kidul', kecamatan: 'Rungkut', kota: 'Surabaya', lat: -7.32, lng: 112.77, distanceKm: 10, ongkir: 15000, locationSource: 'estimated_area', isPrimary: true }),
          mkAddr({ id: 'a2', label: 'Rumah Waru', address: 'Jl. Kenanga No.5', kelurahan: 'Waru', kecamatan: 'Waru', kota: 'Sidoarjo', lat: -7.35, lng: 112.72, distanceKm: 18, ongkir: 25000, landmark: 'Dekat masjid', locationSource: 'gps_pin', isPrimary: false }),
        ],
      },
    });

    await customerService.setDefaultAddress(c.id, 'a2', TENANT);
    const after: any = await customerService.getCustomerById(c.id, TENANT);

    expect(after.kecamatan).toBe('Waru');
    expect(after.kota).toBe('Sidoarjo');
    expect(after.lat).toBeCloseTo(-7.35, 5);
    expect(after.lng).toBeCloseTo(112.72, 5);
    expect(after.distance_km).toBe(18);
    expect(after.ongkir).toBe(25000);
    expect(after.location_source).toBe('gps_pin');
    expect(after.preferences?.address).toBe('Jl. Kenanga No.5');
    expect(after.preferences?.landmark).toBe('Dekat masjid');

    const list = await customerService.getSavedAddresses(c.id, TENANT);
    expect(list).toHaveLength(2);
    expect(list.find((x) => x.isPrimary)?.id).toBe('a2');
  });

  it('promosi kartu tanpa koordinat membuat root lat/lng null (anti-hibrida)', async () => {
    const c = await seedCustomer({
      kelurahan: 'Rungkut Kidul',
      kecamatan: 'Rungkut',
      kota: 'Surabaya',
      lat: -7.32,
      lng: 112.77,
      distance_km: 10,
      ongkir: 15000,
      location_source: 'gps_pin',
      preferences: {
        address: 'Jl. Rungkut Kidul No.1',
        saved_addresses: [
          mkAddr({ id: 'a1', label: 'Rumah Rungkut', address: 'Jl. Rungkut Kidul No.1', kelurahan: 'Rungkut Kidul', kecamatan: 'Rungkut', kota: 'Surabaya', lat: -7.32, lng: 112.77, isPrimary: true, locationSource: 'gps_pin' }),
          mkAddr({ id: 'a2', label: 'Rumah Waru', address: 'Jl. Kenanga No.5', kelurahan: 'Waru', kecamatan: 'Waru', kota: 'Sidoarjo', lat: null, lng: null, distanceKm: null, ongkir: null, locationSource: 'estimated_area', isPrimary: false }),
        ],
      },
    });

    await customerService.setDefaultAddress(c.id, 'a2', TENANT);
    const after: any = await customerService.getCustomerById(c.id, TENANT);

    expect(after.kecamatan).toBe('Waru');
    expect(after.kota).toBe('Sidoarjo');
    expect(after.lat).toBeNull();
    expect(after.lng).toBeNull();
    expect(after.distance_km).toBeNull();
    expect(after.ongkir).toBeNull();
    expect(after.location_source).toBe('estimated_area');
  });

  it('idempoten: setDefaultAddress dua kali menghasilkan root sama', async () => {
    const c = await seedCustomer({
      kecamatan: 'Rungkut', kota: 'Surabaya', lat: -7.32, lng: 112.77,
      preferences: {
        address: 'Jl. Lama',
        saved_addresses: [
          mkAddr({ id: 'a1', address: 'Jl. A', kecamatan: 'Rungkut', kota: 'Surabaya', lat: -7.32, lng: 112.77, isPrimary: true, locationSource: 'estimated_area' }),
          mkAddr({ id: 'a2', address: 'Jl. B', kecamatan: 'Waru', kota: 'Sidoarjo', lat: -7.35, lng: 112.72, distanceKm: 18, ongkir: 25000, isPrimary: false, locationSource: 'gps_pin' }),
        ],
      },
    });

    await customerService.setDefaultAddress(c.id, 'a2', TENANT);
    const once: any = await customerService.getCustomerById(c.id, TENANT);
    const snap = { kecamatan: once.kecamatan, kota: once.kota, lat: once.lat, lng: once.lng, distance_km: once.distance_km, ongkir: once.ongkir, location_source: once.location_source, address: once.preferences?.address };

    await customerService.setDefaultAddress(c.id, 'a2', TENANT);
    const twice: any = await customerService.getCustomerById(c.id, TENANT);
    expect({ kecamatan: twice.kecamatan, kota: twice.kota, lat: twice.lat, lng: twice.lng, distance_km: twice.distance_km, ongkir: twice.ongkir, location_source: twice.location_source, address: twice.preferences?.address }).toEqual(snap);
  });

  it('deleteSavedAddress kartu primary memindah primary + root ikut; non-primary tidak mengubah root', async () => {
    const c = await seedCustomer({
      kecamatan: 'Rungkut', kota: 'Surabaya', lat: -7.32, lng: 112.77, distance_km: 10, ongkir: 15000, location_source: 'estimated_area',
      preferences: {
        address: 'Jl. Rungkut',
        saved_addresses: [
          mkAddr({ id: 'a1', address: 'Jl. Rungkut', kecamatan: 'Rungkut', kota: 'Surabaya', lat: -7.32, lng: 112.77, distanceKm: 10, ongkir: 15000, isPrimary: true, locationSource: 'estimated_area' }),
          mkAddr({ id: 'a2', address: 'Jl. Waru', kecamatan: 'Waru', kota: 'Sidoarjo', lat: -7.35, lng: 112.72, distanceKm: 18, ongkir: 25000, isPrimary: false, locationSource: 'gps_pin' }),
          mkAddr({ id: 'a3', address: 'Jl. Tambahan', kecamatan: 'Sedati', kota: 'Sidoarjo', lat: -7.40, lng: 112.75, distanceKm: 20, ongkir: 30000, isPrimary: false, locationSource: 'estimated_area' }),
        ],
      },
    });

    // hapus non-primary: root tetap Rungkut (a1 masih primary)
    const resNonPrimary = await customerService.deleteSavedAddress(c.id, 'a3', TENANT);
    expect(resNonPrimary.deleted).toBe(true);
    const afterNonPrimary: any = await customerService.getCustomerById(c.id, TENANT);
    expect(afterNonPrimary.kecamatan).toBe('Rungkut');
    expect(afterNonPrimary.lat).toBeCloseTo(-7.32, 5);

    // hapus primary: root ikut pindah ke primary baru (a2)
    const resPrimary = await customerService.deleteSavedAddress(c.id, 'a1', TENANT);
    expect(resPrimary.deleted).toBe(true);
    const afterPrimary: any = await customerService.getCustomerById(c.id, TENANT);
    expect(afterPrimary.kecamatan).toBe('Waru');
    expect(afterPrimary.lat).toBeCloseTo(-7.35, 5);
    expect(afterPrimary.ongkir).toBe(25000);
    const list = await customerService.getSavedAddresses(c.id, TENANT);
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe('a2');
    expect(list[0].isPrimary).toBe(true);
  });

  it('hapus kartu terakhir: root tidak di-null', async () => {
    const c = await seedCustomer({
      kecamatan: 'Rungkut', kota: 'Surabaya', lat: -7.32, lng: 112.77, distance_km: 10, ongkir: 15000, location_source: 'estimated_area',
      preferences: {
        address: 'Jl. Satu-satunya',
        saved_addresses: [
          mkAddr({ id: 'only1', address: 'Jl. Satu-satunya', kecamatan: 'Rungkut', kota: 'Surabaya', lat: -7.32, lng: 112.77, distanceKm: 10, ongkir: 15000, isPrimary: true, locationSource: 'estimated_area' }),
        ],
      },
    });

    const res = await customerService.deleteSavedAddress(c.id, 'only1', TENANT);
    expect(res.deleted).toBe(true);
    const after: any = await customerService.getCustomerById(c.id, TENANT);
    expect(after.kecamatan).toBe('Rungkut');
    expect(after.lat).toBeCloseTo(-7.32, 5);
    expect(after.ongkir).toBe(15000);
  });

  it('isolasi tenant: promosi satu tenant tidak mengubah tenant lain dengan nomor sama', async () => {
    const phone = nextPhone();
    const cA: any = await customerService.getOrCreateCustomer(phone, 'Bunda A', 'tenant-a');
    const cB: any = await customerService.getOrCreateCustomer(phone, 'Bunda B', 'tenant-b');
    // seed kedua customer
    Object.assign(cA, {
      kecamatan: 'Rungkut', kota: 'Surabaya', lat: -7.32, lng: 112.77, location_source: 'estimated_area',
      preferences: {
        address: 'Jl. A',
        saved_addresses: [
          mkAddr({ id: 'ta1', address: 'Jl. A', kecamatan: 'Rungkut', kota: 'Surabaya', lat: -7.32, lng: 112.77, isPrimary: true, locationSource: 'estimated_area' }),
          mkAddr({ id: 'ta2', address: 'Jl. B', kecamatan: 'Waru', kota: 'Sidoarjo', lat: -7.35, lng: 112.72, isPrimary: false, locationSource: 'gps_pin' }),
        ],
      },
    });
    Object.assign(cB, {
      kecamatan: 'Sedati', kota: 'Sidoarjo', lat: -7.40, lng: 112.75, location_source: 'estimated_area',
      preferences: {
        address: 'Jl. C',
        saved_addresses: [
          mkAddr({ id: 'tb1', address: 'Jl. C', kecamatan: 'Sedati', kota: 'Sidoarjo', lat: -7.40, lng: 112.75, isPrimary: true, locationSource: 'estimated_area' }),
        ],
      },
    });
    const mem = customerService.getMemoryCustomers();
    mem.set(cA.phone + '::tenant-a', cA); mem.set(cA.id, cA);
    mem.set(cB.phone + '::tenant-b', cB); mem.set(cB.id, cB);

    await customerService.setDefaultAddress(cA.id, 'ta2', 'tenant-a');

    const afterA: any = await customerService.getCustomerById(cA.id, 'tenant-a');
    const afterB: any = await customerService.getCustomerById(cB.id, 'tenant-b');
    expect(afterA.kecamatan).toBe('Waru');
    expect(afterB.kecamatan).toBe('Sedati');
    expect(afterB.lat).toBeCloseTo(-7.40, 5);
  });

  it('flag primary ganda pada input dinormalisasi menjadi 1 primary', async () => {
    const c = await seedCustomer({
      kecamatan: 'Rungkut', kota: 'Surabaya', lat: -7.32, lng: 112.77,
      preferences: {
        address: 'Jl. A',
        saved_addresses: [
          mkAddr({ id: 'a1', address: 'Jl. A', kecamatan: 'Rungkut', kota: 'Surabaya', lat: -7.32, lng: 112.77, isPrimary: true, locationSource: 'estimated_area' }),
          mkAddr({ id: 'a2', address: 'Jl. B', kecamatan: 'Waru', kota: 'Sidoarjo', lat: -7.35, lng: 112.72, isPrimary: true, locationSource: 'gps_pin' }),
        ],
      },
    });

    await customerService.setDefaultAddress(c.id, 'a2', TENANT);
    const list = await customerService.getSavedAddresses(c.id, TENANT);
    expect(list.filter((x) => x.isPrimary)).toHaveLength(1);
    expect(list.find((x) => x.isPrimary)?.id).toBe('a2');
  });
});
