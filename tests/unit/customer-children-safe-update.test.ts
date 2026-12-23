import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { prisma } from '../../src/db/client';
import { customerService } from '../../src/services/customer.service';
import { auditService } from '../../src/services/audit.service';
import { getCustomerRepository } from '../../src/repositories/customer.repository';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';

const TENANT = DEFAULT_TENANT_ID;

let phoneSeq = 9100;
const nextPhone = (): string => `62877${(phoneSeq++).toString().padStart(6, '0')}`;

function makeChild(id: string, name: string, overrides: Record<string, any> = {}): any {
  return {
    id,
    name,
    name_norm: name.toLowerCase(),
    raw_age_text: null,
    birth_date: new Date('2024-01-15T00:00:00Z'),
    birth_date_source: 'confirmed',
    created_at: new Date('2024-02-01T00:00:00Z'),
    updated_at: new Date('2024-02-01T00:00:00Z'),
    ...overrides,
  };
}

/** Jalur DB: repo update sukses (pola drift test) + prisma.child berisi double yang merekam panggilan. */
function mockDbPath(existingChildren: any[]) {
  vi.spyOn(getCustomerRepository(), 'update').mockImplementation((async (id: string, patch: any) => {
    const mem = customerService.getMemoryCustomers().get(id);
    return { ...(mem || {}), ...(patch || {}) };
  }) as any);

  const deleted: string[] = [];
  const updated: any[] = [];
  const created: any[] = [];
  (prisma as any).child = {
    findMany: vi.fn(async () => existingChildren),
    update: vi.fn(async (args: any) => { updated.push(args); return args; }),
    create: vi.fn(async (args: any) => {
      created.push(args);
      const row = { id: `new-child-${created.length}`, ...args.data };
      return row;
    }),
    delete: vi.fn(async (args: any) => { deleted.push(args.where.id); return {}; }),
  };
  return { deleted, updated, created };
}

async function seedCustomer(): Promise<any> {
  return customerService.getOrCreateCustomer(nextPhone(), 'Bunda Anak Aman', TENANT);
}

describe('[ISU-1/D2] Kontrak update anak aman — jalur DB', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('1. PUT tanpa field children -> anak utuh (tidak ada delete/update anak)', async () => {
    const cust = await seedCustomer();
    const { deleted, updated } = mockDbPath([makeChild('ch1', 'Kenzo'), makeChild('ch2', 'Kirana')]);

    await customerService.updateCustomer(cust.id, { name: 'Bunda Anak Aman' }, TENANT);

    expect(deleted).toEqual([]);
    expect(updated).toEqual([]);
    expect((prisma as any).child.findMany).not.toHaveBeenCalled();
  });

  it('2. REGRESI INSIDEN: PUT children: [] tanpa removed_child_ids -> TIDAK ada delete', async () => {
    const cust = await seedCustomer();
    const { deleted, updated, created } = mockDbPath([makeChild('ch1', 'Kenzo'), makeChild('ch2', 'Kirana')]);

    await customerService.updateCustomer(cust.id, { children: [] }, TENANT);

    expect(deleted).toEqual([]);
    expect(updated).toEqual([]);
    expect(created).toEqual([]);
  });

  it('3. Form parsial: children berisi 1 dari 2 anak tanpa removed_child_ids -> tidak ada delete, anak disebut ter-update', async () => {
    const cust = await seedCustomer();
    const { deleted, updated } = mockDbPath([makeChild('ch1', 'Kenzo'), makeChild('ch2', 'Kirana')]);

    await customerService.updateCustomer(
      cust.id,
      { children: [{ id: 'ch1', name: 'Kenzo Diperbarui', ageText: '2 tahun' }] },
      TENANT
    );

    expect(deleted).toEqual([]);
    expect(updated).toHaveLength(1);
    expect(updated[0].where.id).toBe('ch1');
    expect(updated[0].data.name).toBe('Kenzo Diperbarui');
  });

  it('4a. removed_child_ids eksplisit bersama children -> hanya id itu terhapus', async () => {
    const cust = await seedCustomer();
    const { deleted, updated } = mockDbPath([makeChild('ch1', 'Kenzo'), makeChild('ch2', 'Kirana')]);

    await customerService.updateCustomer(
      cust.id,
      {
        children: [{ id: 'ch2', name: 'Kirana', ageText: '1 tahun' }],
        removed_child_ids: ['ch1'],
      },
      TENANT
    );

    expect(deleted).toEqual(['ch1']);
    expect(updated.map((u: any) => u.where.id)).toEqual(['ch2']);
  });

  it('4b. removed_child_ids tanpa children -> cabang else-if menghapus hanya id itu', async () => {
    const cust = await seedCustomer();
    const { deleted, updated } = mockDbPath([makeChild('ch1', 'Kenzo'), makeChild('ch2', 'Kirana')]);

    await customerService.updateCustomer(cust.id, { removed_child_ids: ['ch2'] }, TENANT);

    expect(deleted).toEqual(['ch2']);
    expect(updated).toEqual([]);
  });

  it('5. removed_child_ids berisi id anak customer lain -> tidak terhapus (scoping customer_id)', async () => {
    const cust = await seedCustomer();
    // findMany service selalu where customer_id = customer ini; id orang lain tidak ada di daftar existing.
    const { deleted } = mockDbPath([makeChild('ch1', 'Kenzo')]);

    await customerService.updateCustomer(
      cust.id,
      { children: [], removed_child_ids: ['ch-milik-customer-lain'] },
      TENANT
    );

    expect(deleted).toEqual([]);
  });

  it('6a. Update anak tanpa key birthDate -> birth_date lama bertahan (tidak ikut di data update)', async () => {
    const cust = await seedCustomer();
    const { updated } = mockDbPath([makeChild('ch1', 'Kenzo')]);

    const payloadChild: any = { id: 'ch1', name: 'Kenzo', ageText: '2 tahun' };
    expect('birthDate' in payloadChild).toBe(false);
    await customerService.updateCustomer(cust.id, { children: [payloadChild] }, TENANT);

    expect(updated).toHaveLength(1);
    expect(updated[0].data).not.toHaveProperty('birth_date');
    expect(updated[0].data).not.toHaveProperty('birth_date_source');
  });

  it('6b. birthDate: null -> dikosongkan (birth_date null + birth_date_source null)', async () => {
    const cust = await seedCustomer();
    const { updated } = mockDbPath([makeChild('ch1', 'Kenzo')]);

    await customerService.updateCustomer(
      cust.id,
      { children: [{ id: 'ch1', name: 'Kenzo', birthDate: null } as any] },
      TENANT
    );

    expect(updated).toHaveLength(1);
    expect(updated[0].data.birth_date).toBeNull();
    expect(updated[0].data.birth_date_source).toBeNull();
  });

  it('6c. birthDate string valid berbeda -> birth_date baru + birth_date_source confirmed', async () => {
    const cust = await seedCustomer();
    const { updated } = mockDbPath([makeChild('ch1', 'Kenzo')]);

    await customerService.updateCustomer(
      cust.id,
      { children: [{ id: 'ch1', name: 'Kenzo', birthDate: '2023-05-20' }] },
      TENANT
    );

    expect(updated).toHaveLength(1);
    expect(updated[0].data.birth_date).toBeInstanceOf(Date);
    expect(updated[0].data.birth_date.toISOString().slice(0, 10)).toBe('2023-05-20');
    expect(updated[0].data.birth_date_source).toBe('confirmed');
  });

  it('6d. birthDate string kosong/spasi -> clear eksplisit (S-2, DB path)', async () => {
    const cust = await seedCustomer();
    const { updated: u1 } = mockDbPath([makeChild('ch1', 'Kenzo')]);
    await customerService.updateCustomer(cust.id, { children: [{ id: 'ch1', name: 'Kenzo', birthDate: '' } as any] }, TENANT);
    expect(u1).toHaveLength(1);
    expect(u1[0].data.birth_date).toBeNull();
    expect(u1[0].data.birth_date_source).toBeNull();

    const cust2 = await seedCustomer();
    const { updated: u2 } = mockDbPath([makeChild('ch2', 'Kirana')]);
    await customerService.updateCustomer(cust2.id, { children: [{ id: 'ch2', name: 'Kirana', birthDate: '   ' } as any] }, TENANT);
    expect(u2).toHaveLength(1);
    expect(u2[0].data.birth_date).toBeNull();
    expect(u2[0].data.birth_date_source).toBeNull();
  });

  it('6e. birthDate sama lintas batas WIB -> pertahankan estimated (S-2, anti-downgrade)', async () => {
    const cust = await seedCustomer();
    const existing = { ...makeChild('ch1', 'Kenzo'), birth_date: new Date('2024-01-01T17:00:00Z'), birth_date_source: 'estimated' };
    const { updated } = mockDbPath([existing]);

    await customerService.updateCustomer(
      cust.id,
      { children: [{ id: 'ch1', name: 'Kenzo', birthDate: '2024-01-02' }] },
      TENANT
    );

    // Tanggal kalender WIB sama => tidak ada update birth_date/source.
    expect(updated).toHaveLength(1);
    expect(updated[0].data).not.toHaveProperty('birth_date');
    expect(updated[0].data).not.toHaveProperty('birth_date_source');
  });

  it('6f. birthDate beda tanggal WIB -> confirmed (S-2, DB path)', async () => {
    const cust = await seedCustomer();
    const existing = { ...makeChild('ch1', 'Kenzo'), birth_date: new Date('2024-01-01T17:00:00Z'), birth_date_source: 'estimated' };
    const { updated } = mockDbPath([existing]);

    await customerService.updateCustomer(
      cust.id,
      { children: [{ id: 'ch1', name: 'Kenzo', birthDate: '2024-01-03' }] },
      TENANT
    );

    expect(updated).toHaveLength(1);
    expect(updated[0].data.birth_date).toBeInstanceOf(Date);
    expect(updated[0].data.birth_date.toISOString().slice(0, 10)).toBe('2024-01-03');
    expect(updated[0].data.birth_date_source).toBe('confirmed');
  });

  it('7. removed_child_ids + children id sama -> anak ter-update menang (processedChildIds), tidak dihapus', async () => {
    const cust = await seedCustomer();
    const { deleted, updated } = mockDbPath([makeChild('ch1', 'Kenzo'), makeChild('ch2', 'Kirana')]);

    await customerService.updateCustomer(
      cust.id,
      {
        children: [{ id: 'ch1', name: 'Kenzo Tetap Ada' }],
        removed_child_ids: ['ch1'],
      },
      TENANT
    );

    expect(deleted).toEqual([]);
    expect(updated.map((u: any) => u.where.id)).toEqual(['ch1']);
  });

  it('8. Nama invalid (isValidChildName false) tidak memicu delete maupun update', async () => {
    const cust = await seedCustomer();
    const { deleted, updated } = mockDbPath([makeChild('ch1', 'Kenzo')]);

    await customerService.updateCustomer(
      cust.id,
      { children: [{ id: 'ch1', name: 'si kecil' }] },
      TENANT
    );

    expect(deleted).toEqual([]);
    expect(updated).toEqual([]);
  });

  it('9. Duplikat id di removed_child_ids (dengan spasi) -> tepat 1 delete', async () => {
    const cust = await seedCustomer();
    const { deleted } = mockDbPath([makeChild('ch1', 'Kenzo'), makeChild('ch2', 'Kirana')]);

    await customerService.updateCustomer(
      cust.id,
      { removed_child_ids: ['ch1', 'ch1', '  ch1  '] },
      TENANT
    );

    expect(deleted).toEqual(['ch1']);
  });
});

describe('[ISU-1/D2] Paritas fallback memori (DB offline)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    // Paksa jalur catch -> memori: repo update reject, prisma.child reject (default offline).
    vi.spyOn(getCustomerRepository(), 'update').mockRejectedValue(new Error('Database offline'));
    (prisma as any).child = {
      findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
      update: vi.fn().mockRejectedValue(new Error('Database offline')),
      create: vi.fn().mockRejectedValue(new Error('Database offline')),
      delete: vi.fn().mockRejectedValue(new Error('Database offline')),
    };
  });

  async function seedWithChildren(): Promise<any> {
    const cust = await seedCustomer();
    cust.children = [
      makeChild('ch1', 'Kenzo'),
      makeChild('ch2', 'Kirana'),
    ];
    const mem = customerService.getMemoryCustomers();
    mem.set(cust.phone, cust);
    mem.set(cust.id, cust);
    return cust;
  }

  it('children: [] di jalur memori -> anak tetap utuh (bukan replace-all)', async () => {
    const cust = await seedWithChildren();

    await customerService.updateCustomer(cust.id, { children: [] }, TENANT);

    const check = await customerService.getCustomerById(cust.id, TENANT);
    expect((check.children || []).map((c: any) => c.id)).toEqual(['ch1', 'ch2']);
  });

  it('removed_child_ids di jalur memori -> hanya id itu hilang; tanpa birthDate -> tanggal lama bertahan', async () => {
    const cust = await seedWithChildren();

    await customerService.updateCustomer(
      cust.id,
      {
        children: [{ id: 'ch2', name: 'Kirana' } as any],
        removed_child_ids: ['ch1'],
      },
      TENANT
    );

    const check = await customerService.getCustomerById(cust.id, TENANT);
    const remaining = check.children || [];
    expect(remaining.map((c: any) => c.id)).toEqual(['ch2']);
    expect(remaining[0].birth_date).toEqual(new Date('2024-01-15T00:00:00Z'));
    expect(remaining[0].birth_date_source).toBe('confirmed');
  });
});

describe('[ISU-1/D2] Route PUT/PATCH customer meneruskan removed_child_ids + audit', () => {
  const ADMIN_KEY = 'test-admin-api-key';
  let buildApp: typeof import('../../src/app').buildApp;

  beforeAll(async () => {
    vi.setConfig({ testTimeout: 20000, hookTimeout: 30000 });
    ({ buildApp } = await import('../../src/app'));
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('10. removed_child_ids disanitasi (trim+dedupe) diteruskan ke service; audit memuat removedChildIdsCount; hanya-field-itu tetap 200', async () => {
    const updateSpy = vi.spyOn(customerService, 'updateCustomer').mockResolvedValue({ id: 'cust-route-1' } as any);
    vi.spyOn(customerService, 'getCustomerById').mockResolvedValue({ id: 'cust-route-1' } as any);
    const auditSpy = vi.spyOn(auditService, 'logAdminAction').mockResolvedValue(undefined as any);

    const app = buildApp();
    const res = await app.inject({
      method: 'PUT',
      url: '/api/admin/customers/cust-route-1',
      headers: { 'x-api-key': ADMIN_KEY, 'x-tenant-id': TENANT },
      payload: { removed_child_ids: [' ch1 ', 'ch1', 'ch2'] },
    });

    expect(res.statusCode).toBe(200);
    expect(updateSpy).toHaveBeenCalledWith(
      'cust-route-1',
      expect.objectContaining({ removed_child_ids: ['ch1', 'ch2'] }),
      TENANT
    );
    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'UPDATE_CUSTOMER_PROFILE',
        payload: expect.objectContaining({ removedChildIdsCount: 2 }),
      })
    );
  });

  it('10b. Body tanpa field apa pun selain removed_child_ids kosong -> tetap 400 minimal-satu-field', async () => {
    vi.spyOn(customerService, 'getCustomerById').mockResolvedValue({ id: 'cust-route-1' } as any);
    const app = buildApp();
    const res = await app.inject({
      method: 'PUT',
      url: '/api/admin/customers/cust-route-1',
      headers: { 'x-api-key': ADMIN_KEY, 'x-tenant-id': TENANT },
      payload: { removed_child_ids: [] },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('[ISU-1/D2] Form edit frontend (kontrak payload)', () => {
  const formPath = join(process.cwd(), 'packages/admin-dashboard/src/components/modals/CustomerEditForm.tsx');

  it('11. removedChildIds default [] (detail belum termuat = tidak mengirim hapus); hapus baris ber-id mengisi daftar itu via confirm useUiFeedback; tanpa window.alert/confirm', () => {
    const src = readFileSync(formPath, 'utf8');

    expect(src).toContain('useState<string[]>([])');
    expect(src).toContain('setRemovedChildIds([])');
    expect(src).toContain('removed_child_ids: removedChildIds');
    expect(src).toContain('setRemovedChildIds((prev) => (prev.includes(removedId) ? prev : [...prev, removedId]))');
    expect(src).toContain('await confirm({');
    expect(src).not.toContain('window.confirm');
    expect(src).not.toContain('window.alert');
  });

  it('Payload anak existing tanpa sentuhan tanggal lahir tidak mengirim key birthDate; yang disentuh mengirimnya', () => {
    const src = readFileSync(formPath, 'utf8');

    expect(src).toContain('birthDateTouched');
    expect(src).toContain("field === 'birthDate' ? { birthDateTouched: true } : {}");
    expect(src).toContain('c.birthDateTouched ? { birthDate: c.birthDate || null } : {}');
    // Input tanggal lahir ter-wire ke handleChildChange (bukan state mati).
    expect(src).toContain("handleChildChange(idx, 'birthDate', e.target.value)");
  });

  it('Service tidak lagi punya blok hapus-by-omission', () => {
    const svc = readFileSync(join(process.cwd(), 'src/services/customer.service.ts'), 'utf8');
    expect(svc).not.toContain('// Remove deleted children');
    expect(svc).toContain('removed_child_ids');
  });
});
