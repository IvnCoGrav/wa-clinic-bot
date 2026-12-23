import { describe, it, expect, beforeEach, vi } from 'vitest';
import { prisma } from '../../src/db/client';
import { customerService } from '../../src/services/customer.service';
import { conversationService } from '../../src/services/conversation.service';
import {
  tokenizeCustomerSearch,
  escapeLikePattern,
  phoneSearchVariants,
  buildTokenFieldClauses,
  buildCustomerSearchWhere,
  matchesCustomerSearchInMemory,
  buildCustomerSearchWhereForConversation,
} from '../../src/domain/customer-search';

describe('customer-search contract (ISU-3 / Fase 5)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('tokenisasi: normalisasi spasi/case, buang token <2 char, pisah angka', () => {
    expect(tokenizeCustomerSearch('Sari Wonokromo')).toEqual(['sari', 'wonokromo']);
    expect(tokenizeCustomerSearch('  sari   wonokromo ')).toEqual(['sari', 'wonokromo']);
    expect(tokenizeCustomerSearch('SARI')).toEqual(['sari']);
    expect(tokenizeCustomerSearch('s')).toEqual([]);
    expect(tokenizeCustomerSearch('0821 1234')).toEqual(['0821', '1234']);
    expect(tokenizeCustomerSearch('anak bima')).toEqual(['anak', 'bima']);
  });

  it('escapeLikePattern: netralkan wildcard LIKE dan delimiter !', () => {
    expect(escapeLikePattern('100%')).toBe('100!%');
    expect(escapeLikePattern('a_b')).toBe('a!_b');
    expect(escapeLikePattern('!!')).toBe('!!!!');
    const escaped = escapeLikePattern('100%');
    expect(escaped).not.toBe('100%');
    expect(escaped).toContain('!%');
  });

  it('builder: mencakup field kontrak + varian HP + id pref JSON bila ada', () => {
    expect(phoneSearchVariants('0812')).toEqual(expect.arrayContaining(['0812', '62812']));
    expect(phoneSearchVariants('812')).toEqual(expect.arrayContaining(['812', '62812']));
    expect(phoneSearchVariants('62812')).toEqual(expect.arrayContaining(['62812', '0812']));
    const clauses = buildTokenFieldClauses('0812', { prefMatchedIds: ['c1', 'c2'] });
    const serialized = JSON.stringify(clauses);
    expect(serialized).toContain('whatsapp_push_name');
    expect(serialized).toContain('pending_kelurahan');
    expect(serialized).toContain('pending_kecamatan');
    expect(serialized).toContain('pending_kota');
    expect(serialized).toContain('children');
    expect(serialized).toContain('addresses');
    expect(serialized).toContain('landmark');
    expect(serialized).toContain('trackingCode');
    expect(serialized).toContain('62812');
    expect(serialized).toContain('"in":["c1","c2"]');

    const noPref = JSON.stringify(buildTokenFieldClauses('sari'));
    expect(noPref).not.toContain('"in":');

    const short = JSON.stringify(buildTokenFieldClauses('812'));
    expect(short).toContain('62812');
  });

  it('multi-kata lintas field: token1 nama, token2 alamat JSON (pref id) => AND 2 OR', () => {
    const where = buildCustomerSearchWhere('sari wonokromo', new Map([['wonokromo', ['c-pref']]]));
    expect(where).toBeTruthy();
    expect(Array.isArray((where as any).AND)).toBe(true);
    expect((where as any).AND).toHaveLength(2);

    const and0 = JSON.stringify((where as any).AND[0]);
    const and1 = JSON.stringify((where as any).AND[1]);
    expect(and0.toLowerCase()).toContain('sari');
    expect(and1.toLowerCase()).toContain('wonokromo');
    expect(and1).toContain('c-pref');
  });

  it('matchesCustomerSearchInMemory: case-insensitive, multi-kata, lintas field', () => {
    const c = {
      name: 'Sari Dewi',
      phone: '6281212345678',
      whatsapp_push_name: 'Sari WA',
      kecamatan: 'Wonokromo',
      kota: 'Surabaya',
      preferences: { address: 'Jl. Wonokromo No 10', landmark: 'Dekat Masjid' },
      children: [{ name: 'Bima' }],
      addresses: [{ address: 'Jl. Melati 1', kelurahan: 'Jagir', kecamatan: 'Wonokromo', kota: 'Surabaya', landmark: 'Gerbang hijau' }],
      adClick: { trackingCode: 'TC-ABC' },
    };

    expect(matchesCustomerSearchInMemory(c, 'sari')).toBe(true);
    expect(matchesCustomerSearchInMemory(c, 'Sari')).toBe(true);
    expect(matchesCustomerSearchInMemory(c, 'SARI')).toBe(true);
    expect(matchesCustomerSearchInMemory(c, 'sari wonokromo')).toBe(true);
    expect(matchesCustomerSearchInMemory(c, 'wonokromo sari')).toBe(true);
    expect(matchesCustomerSearchInMemory(c, 'sari bima')).toBe(true); // multi-kata lintas field: nama + nama anak
    expect(matchesCustomerSearchInMemory(c, 'jl. melati')).toBe(true);
    expect(matchesCustomerSearchInMemory(c, '0812')).toBe(true);
    expect(matchesCustomerSearchInMemory({ ...c, phone: '081212345678' }, '62812')).toBe(true);
    expect(matchesCustomerSearchInMemory(c, 'tidak ada')).toBe(false);
  });

  it('listCustomersWithLtvAndAdClick: where memuat AND token, includeArchived & sandbox/staf', async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ id: 'c1' }] as any);
    vi.mocked(prisma.customer.findMany).mockResolvedValue([] as any);
    vi.mocked(prisma.customer.count).mockResolvedValue(0 as any);

    await customerService.listCustomersWithLtvAndAdClick('tenant-a', { search: 'sari wonokromo', page: 1, pageSize: 10 });

    const findManyArg = vi.mocked(prisma.customer.findMany).mock.calls[0][0] as any;
    expect(findManyArg.where.tenant_id).toBe('tenant-a');
    expect(findManyArg.where.is_sandbox_test).toBe(false);
    expect(findManyArg.where.is_internal_staff).toBe(false);
    expect(findManyArg.where.deleted_at).toBeNull();
    expect(Array.isArray(findManyArg.where.AND)).toBe(true);
    expect(findManyArg.where.AND.length).toBe(2);
    const all = JSON.stringify(findManyArg.where.AND);
    expect(all).toContain('c1');

    vi.mocked(prisma.$queryRaw).mockResolvedValue([] as any);
    vi.mocked(prisma.customer.findMany).mockResolvedValue([] as any);
    vi.mocked(prisma.customer.count).mockResolvedValue(0 as any);
    await customerService.listCustomersWithLtvAndAdClick('tenant-a', { search: 'sari', includeArchived: true });
    const findManyArg2 = vi.mocked(prisma.customer.findMany).mock.calls.at(-1)?.[0] as any;
    expect(findManyArg2.where.deleted_at).toBeUndefined();
    expect(findManyArg2.where.is_sandbox_test).toBe(false);
    expect(findManyArg2.where.is_internal_staff).toBe(false);

    vi.mocked(prisma.customer.findMany).mockResolvedValue([] as any);
    vi.mocked(prisma.customer.count).mockResolvedValue(0 as any);
    await customerService.listCustomersWithLtvAndAdClick('tenant-a', { page: 1, pageSize: 10 });
    const findManyArg3 = vi.mocked(prisma.customer.findMany).mock.calls.at(-1)?.[0] as any;
    expect(findManyArg3.where.deleted_at).toBeNull();
  });

  it('$queryRaw reject: search tetap jalan tanpa klausa pref id + log CUSTOMER_SEARCH_PREF_JSON_DEGRADED', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(prisma.$queryRaw).mockRejectedValue(new Error('db down'));
    vi.mocked(prisma.customer.findMany).mockResolvedValue([] as any);
    vi.mocked(prisma.customer.count).mockResolvedValue(0 as any);

    await expect(
      customerService.listCustomersWithLtvAndAdClick('tenant-a', { search: 'wonokromo', page: 1, pageSize: 10 }),
    ).resolves.toBeTruthy();

    const findManyArg = vi.mocked(prisma.customer.findMany).mock.calls.at(-1)?.[0] as any;
    expect(Array.isArray(findManyArg.where.AND)).toBe(true);
    expect(JSON.stringify(findManyArg.where.AND).toLowerCase()).toContain('wonokromo');
    expect(JSON.stringify(findManyArg.where.AND)).not.toContain('"in"');

    const warnPayloads = warnSpy.mock.calls.map((c) => String(c[0]));
    expect(warnPayloads.some((p) => p.includes('CUSTOMER_SEARCH_PREF_JSON_DEGRADED'))).toBe(true);
  });

  it('conversation.service.listConversations memakai builder token+pref (capture where)', async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ id: 'cust-pref' }] as any);
    vi.mocked(prisma.conversation.count).mockResolvedValue(0 as any);
    vi.mocked(prisma.conversation.findMany).mockResolvedValue([] as any);

    await conversationService.listConversations('tenant-a', 50, 0, 'all', 'sari wonokromo');

    const findManyArg = vi.mocked(prisma.conversation.findMany).mock.calls.at(-1)?.[0] as any;
    const and = findManyArg?.where?.AND;
    expect(Array.isArray(and)).toBe(true);
    const searchClauses = and.filter((c: any) => c?.OR && JSON.stringify(c).includes('messages'));
    expect(searchClauses.length).toBe(2);
    const all = JSON.stringify(searchClauses);
    expect(all).toContain('cust-pref');
    expect(all.toLowerCase()).toContain('sari');
    expect(all.toLowerCase()).toContain('wonokromo');
  });

  it('listCustomersWithLtvAndAdClick fallback memori: sandbox & staf internal tersembunyi, arsip mengikuti includeArchived', async () => {
    vi.mocked(prisma.$queryRaw).mockRejectedValue(new Error('db down'));
    vi.mocked(prisma.customer.findMany).mockRejectedValue(new Error('db down'));
    vi.mocked(prisma.customer.count).mockRejectedValue(new Error('db down'));

    const tenant = 'tenant-mem-fallback';
    const mem = customerService.getMemoryCustomers();
    const base = { tenant_id: tenant, status: 'active', created_at: new Date(), updated_at: new Date() };
    const seeded = [
      { ...base, id: 'mem-regular', phone: '628111111111', name: 'Pasien Biasa' },
      { ...base, id: 'mem-sandbox', phone: '628122222222', name: 'Sandbox Test', is_sandbox_test: true },
      { ...base, id: 'mem-staff', phone: '628133333333', name: 'Staf Internal', is_internal_staff: true },
      { ...base, id: 'mem-archived', phone: '628144444444', name: 'Pasien Arsip', deleted_at: new Date() },
    ];
    for (const c of seeded) mem.set(c.id, c);

    try {
      const res = await customerService.listCustomersWithLtvAndAdClick(tenant, { page: 1, pageSize: 100 });
      const ids = res.customers.map((c: any) => c.id);
      expect(ids).toContain('mem-regular');
      expect(ids).not.toContain('mem-sandbox');
      expect(ids).not.toContain('mem-staff');
      expect(ids).not.toContain('mem-archived');

      const resArchived = await customerService.listCustomersWithLtvAndAdClick(tenant, {
        page: 1,
        pageSize: 100,
        includeArchived: true,
      });
      const idsArchived = resArchived.customers.map((c: any) => c.id);
      expect(idsArchived).toContain('mem-regular');
      expect(idsArchived).toContain('mem-archived');
      expect(idsArchived).not.toContain('mem-sandbox');
      expect(idsArchived).not.toContain('mem-staff');
    } finally {
      for (const c of seeded) mem.delete(c.id);
    }
  });
});
