import { Prisma } from '@prisma/client';

/**
 * customer-search.ts �?" seam kanonis pencarian customer (Database Customer & LiveChat).
 *
 * Murni (tanpa I/O) untuk builder/predikat; resolvePreferenceMatchedIds adalah
 * helper SQL parameterized (satu seam) agar tidak ada duplikasi query antar service.
 * Tanpa migrasi/kolom baru (D7): alamat JSON preferences dicari via $queryRaw
 * parameterized + ESCAPE '!' (anti wildcard injection).
 */

export function tokenizeCustomerSearch(query: string): string[] {
  return String(query || '')
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
}

export function phoneSearchVariants(token: string): string[] {
  const digits = String(token || '').replace(/[^0-9]/g, '');
  if (!digits) return [];
  const out = new Set<string>();
  out.add(digits);
  if (digits.startsWith('0')) out.add('62' + digits.slice(1));
  else if (digits.startsWith('8')) out.add('62' + digits);
  else if (digits.startsWith('62')) {
    out.add('0' + digits.slice(2));
  }
  return Array.from(out).filter((v) => v.length >= 2);
}

/** Escape wildcard LIKE dengan delimiter '!' (Postgres LIKE ... ESCAPE '!'). Murni & anti-injection (nilai tetap di-bind). */
export function escapeLikePattern(raw: string): string {
  return String(raw).replace(/!/g, '!!').replace(/%/g, '!%').replace(/_/g, '!_');
}

function likePattern(token: string): string {
  return `%${escapeLikePattern(token.toLowerCase())}%`;
}

export function buildTokenFieldClauses(token: string, opts?: { prefMatchedIds?: string[] }): any[] {
  const pattern = { contains: token, mode: 'insensitive' as const };
  const clauses: any[] = [
    { name: pattern },
    { whatsapp_push_name: pattern },
    { kelurahan: pattern },
    { kecamatan: pattern },
    { kota: pattern },
    { pending_kelurahan: pattern },
    { pending_kecamatan: pattern },
    { pending_kota: pattern },
    { children: { some: { name: pattern } } },
    {
      addresses: {
        some: {
          OR: [
            { address: pattern },
            { kelurahan: pattern },
            { kecamatan: pattern },
            { kota: pattern },
            { landmark: pattern },
          ],
        },
      },
    },
    { adClick: { trackingCode: pattern } },
  ];

  for (const v of phoneSearchVariants(token)) {
    clauses.push({ phone: { contains: v } });
  }

  const prefIds = opts?.prefMatchedIds || [];
  if (prefIds.length > 0) {
    clauses.push({ id: { in: prefIds } });
  }

  return clauses;
}

export function buildCustomerSearchWhere(query: string, prefMatchedIdsByToken?: Map<string, string[]>): any | null {
  const tokens = tokenizeCustomerSearch(query);
  if (tokens.length === 0) return null;
  return {
    AND: tokens.map((t) => ({
      OR: buildTokenFieldClauses(t, { prefMatchedIds: prefMatchedIdsByToken?.get(t) || [] }),
    })),
  };
}

function norm(s: unknown): string {
  return String(s || '').toLowerCase();
}

function includesToken(haystack: unknown, token: string): boolean {
  return norm(haystack).includes(token);
}

export function matchesCustomerSearchInMemory(customer: any, query: string): boolean {
  const tokens = tokenizeCustomerSearch(query);
  if (tokens.length === 0) return true;
  return tokens.every((token) => {
    const phoneVars = phoneSearchVariants(token);
    const phone = norm(customer?.phone);
    const phoneMatch = includesToken(customer?.phone, token) || phoneVars.some((v) => phone.includes(v.toLowerCase()));

    const pref = (customer?.preferences && typeof customer.preferences === 'object') ? customer.preferences : {};
    const children = Array.isArray(customer?.children) ? customer.children : [];
    const addresses = Array.isArray(customer?.addresses) ? customer.addresses : [];

    return (
      includesToken(customer?.name, token) ||
      phoneMatch ||
      includesToken(customer?.whatsapp_push_name, token) ||
      includesToken(customer?.kelurahan, token) ||
      includesToken(customer?.kecamatan, token) ||
      includesToken(customer?.kota, token) ||
      includesToken(customer?.pending_kelurahan, token) ||
      includesToken(customer?.pending_kecamatan, token) ||
      includesToken(customer?.pending_kota, token) ||
      includesToken((pref as any).address, token) ||
      includesToken((pref as any).full_address, token) ||
      includesToken((pref as any).landmark, token) ||
      includesToken((pref as any).address_notes, token) ||
      children.some((ch: any) => includesToken(ch?.name, token)) ||
      addresses.some((a: any) =>
        includesToken(a?.address, token) ||
        includesToken(a?.kelurahan, token) ||
        includesToken(a?.kecamatan, token) ||
        includesToken(a?.kota, token) ||
        includesToken(a?.landmark, token),
      ) ||
      includesToken(customer?.adClick?.trackingCode, token)
    );
  });
}

export function buildCustomerSearchWhereForConversation(
  query: string,
  prefMatchedIdsByToken?: Map<string, string[]>,
): any[] {
  const tokens = tokenizeCustomerSearch(query);
  if (tokens.length === 0) return [];
  return tokens.map((tok) => ({
    OR: [
      { customer: { is: { OR: buildTokenFieldClauses(tok, { prefMatchedIds: prefMatchedIdsByToken?.get(tok) || [] }) } } },
      { messages: { some: { content: { contains: tok, mode: 'insensitive' } } } },
    ],
  }));
}

/**
 * Resolusi ID customer yang alamat JSON preferences-nya cocok token (case-insensitive).
 * Satu seam SQL parameterized (D7): Prisma JsonFilterBase tidak dukung mode insensitive.
 * Fail-soft: kembalikan Map kosong agar search tetap jalan tanpa klausa pref id.
 */
export async function resolvePreferenceMatchedIds(
  db: { $queryRaw: (...args: any[]) => Promise<any> },
  tenantId: string,
  tokens: string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const uniq = Array.from(new Set((tokens || []).map((t) => String(t || '').toLowerCase().trim()).filter((t) => t.length >= 2)));
  if (uniq.length === 0) return out;
  for (const token of uniq) {
    try {
      const pattern = `%${escapeLikePattern(token)}%`;
      const rows = await db.$queryRaw(Prisma.sql`
  SELECT id FROM customers
  WHERE tenant_id = ${tenantId}
    AND (
      lower(coalesce(preferences->>'address','')) LIKE ${pattern} ESCAPE '!'
      OR lower(coalesce(preferences->>'full_address','')) LIKE ${pattern} ESCAPE '!'
      OR lower(coalesce(preferences->>'landmark','')) LIKE ${pattern} ESCAPE '!'
      OR lower(coalesce(preferences->>'address_notes','')) LIKE ${pattern} ESCAPE '!'
    )
  LIMIT 2000
`) as Array<{ id: string }>;
      const ids = Array.isArray(rows) ? rows.map((r: any) => String(r?.id || '')).filter(Boolean) : [];
      out.set(token, ids);
    } catch (err) {
      console.warn(JSON.stringify({ event: 'CUSTOMER_SEARCH_PREF_JSON_DEGRADED', token, error: err instanceof Error ? err.message : String(err) }));
      out.set(token, []);
    }
  }
  return out;
}

