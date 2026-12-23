import { describe, it, expect, beforeEach, vi } from 'vitest';
import { customerService } from '../../src/services/customer.service';
import { mapCustomerListChildren } from '../../src/domain/child-display';
import { prisma } from '../../src/db/client';

/**
 * [ISU-1B] Daftar customer membawa `children` (urut created_at) dengan
 * `current_age` terhitung dari tanggal injeksi `today` pada mapper murni,
 * dan DTO service yang sama bentuknya. Tanpa anak → `[]` (bukan undefined).
 */

const TENANT = 'default-tenant';

describe('[ISU-1B] mapCustomerListChildren — current_age deterministik (today diinjeksi)', () => {
  it('birth_date null + raw_age_text "2 tahun" + registered 6 bulan lalu → usia bertambah 6 bulan', () => {
    const out = mapCustomerListChildren(
      [{
        id: 'ch-1',
        name: 'Budi',
        raw_age_text: '2 tahun',
        birth_date: null,
        birth_date_source: null,
        age_months_at_registration: null,
        created_at: new Date('2026-01-15T00:00:00.000Z'),
      }],
      new Date('2026-07-15T00:00:00.000Z')
    );
    expect(out).toHaveLength(1);
    expect(out[0].current_age).toBe('2 tahun 6 bulan');
    expect(out[0].raw_age_text).toBe('2 tahun');
    expect(out[0].birth_date).toBeNull();
  });

  it('birth_date terisi → current_age dihitung dari birth_date (prioritas tertinggi)', () => {
    const out = mapCustomerListChildren(
      [{
        id: 'ch-2',
        name: 'Rara',
        raw_age_text: '99 tahun',
        birth_date: new Date('2026-02-02T00:00:00.000Z'),
        birth_date_source: 'estimated',
        age_months_at_registration: 6,
        created_at: new Date('2026-02-02T00:00:00.000Z'),
      }],
      new Date('2026-08-02T00:00:00.000Z')
    );
    expect(out[0].current_age).toBe('6 bulan');
    expect(out[0].birth_date_source).toBe('estimated');
  });

  it('tanpa anak / input bukan array → []', () => {
    expect(mapCustomerListChildren(undefined)).toEqual([]);
    expect(mapCustomerListChildren(null)).toEqual([]);
    expect(mapCustomerListChildren([])).toEqual([]);
  });
});

describe('[ISU-1B] listCustomersWithLtvAndAdClick — DTO membawa children', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  function baseCustomer(over: Record<string, any> = {}) {
    return {
      id: 'cust-list-1',
      tenant_id: TENANT,
      phone: '6281234567890',
      name: 'Bunda Rini',
      status: 'active',
      is_mql: false,
      mql_bubble_count: 0,
      mql_triggered_at: null,
      created_at: new Date('2026-01-15T00:00:00.000Z'),
      updated_at: new Date('2026-01-15T00:00:00.000Z'),
      adClick: null,
      reservations: [{ purchase_value: 100000, status: 'completed', treatment_detail: 'Pijat', raw_text: 'Pijat' }],
      ...over,
    };
  }

  it('query memuat children terurut created_at asc dan DTO children[].current_age terisi', async () => {
    const childRow = {
      id: 'ch-1',
      name: 'Budi',
      raw_age_text: '2 tahun',
      birth_date: null,
      birth_date_source: null,
      age_months_at_registration: null,
      created_at: new Date('2026-01-15T00:00:00.000Z'),
    };
    vi.mocked(prisma.customer.findMany).mockResolvedValueOnce([
      baseCustomer({ children: [childRow] }),
    ] as any);
    vi.mocked(prisma.customer.count).mockResolvedValueOnce(1);

    const result = await customerService.listCustomersWithLtvAndAdClick(TENANT, { page: 1, pageSize: 10 });

    const arg = (prisma.customer.findMany as any).mock.calls[0][0];
    expect(arg.include.children).toEqual({ orderBy: { created_at: 'asc' } });

    expect(result.customers).toHaveLength(1);
    const dto = result.customers[0] as any;
    expect(Array.isArray(dto.children)).toBe(true);
    expect(dto.children).toHaveLength(1);
    expect(dto.children[0].name).toBe('Budi');
    expect(dto.children[0].raw_age_text).toBe('2 tahun');
    // current_age memakai today bawaan mapper; bandingkan dengan mapper yang sama.
    expect(dto.children[0].current_age).toBe(mapCustomerListChildren([childRow])[0].current_age);
    expect(dto.children[0].current_age).not.toBe('');
  });

  it('customer tanpa anak → children [] (bukan undefined)', async () => {
    vi.mocked(prisma.customer.findMany).mockResolvedValueOnce([
      baseCustomer({ id: 'cust-list-2', children: [] }),
    ] as any);
    vi.mocked(prisma.customer.count).mockResolvedValueOnce(1);

    const result = await customerService.listCustomersWithLtvAndAdClick(TENANT, { page: 1, pageSize: 10 });
    expect((result.customers[0] as any).children).toEqual([]);
  });

  it('baris lama tanpa field children sama sekali → children []', async () => {
    vi.mocked(prisma.customer.findMany).mockResolvedValueOnce([
      baseCustomer({ id: 'cust-list-3' }),
    ] as any);
    vi.mocked(prisma.customer.count).mockResolvedValueOnce(1);

    const result = await customerService.listCustomersWithLtvAndAdClick(TENANT, { page: 1, pageSize: 10 });
    expect((result.customers[0] as any).children).toEqual([]);
  });
});
