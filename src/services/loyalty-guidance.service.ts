import { type GuidanceArticleSource } from '../domain/loyalty-guidance';

const CACHE_TTL_MS = 15 * 60 * 1000;
const FETCH_TIMEOUT_MS = 2500;

interface CacheEntry {
  articles: GuidanceArticleSource[];
  expiresAt: number;
}

const articleCache = new Map<string, CacheEntry>();

function resolveCmsBaseUrl(override?: string | null): string | null {
  const raw = (override?.trim() || process.env.KALAWEB_CMS_INTERNAL_URL || '').trim();
  return raw ? raw.replace(/\/+$/, '') : null;
}

function resolvePublicBaseUrl(override?: string | null): string | null {
  const raw = (override?.trim() || process.env.KALAWEB_PUBLIC_BASE_URL || '').trim();
  return raw ? raw.replace(/\/+$/, '') : null;
}

function resolveHeroImageUrl(heroImage: any, publicBaseUrl: string | null): string | null {
  if (!heroImage) return null;
  if (typeof heroImage === 'string') {
    if (heroImage.startsWith('http')) return heroImage;
    if (!publicBaseUrl) return null;
    return `${publicBaseUrl}${heroImage.startsWith('/') ? '' : '/'}${heroImage}`;
  }
  const rawUrl = heroImage?.url;
  if (typeof rawUrl === 'string' && rawUrl.trim()) {
    if (rawUrl.startsWith('http')) return rawUrl;
    if (!publicBaseUrl) return null;
    return `${publicBaseUrl}${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
  }
  return null;
}

/**
 * [AG] Mengambil daftar artikel panduan yang di-opt-in (`showInLoyaltyGuidance=true`)
 * dari KalaWeb Payload CMS melalui jaringan internal Docker dengan cache 15 menit.
 * Fail-safe: mengembalikan `[]` (atau cache basi) bila CMS tidak terjangkau.
 * Tanpa konfigurasi CMS/public base tenant/env, mengembalikan `[]` tanpa fetch (anti-hardcode).
 */
export async function fetchPublishedGuidanceArticles(opts?: {
  cmsBaseUrl?: string | null;
  publicBaseUrl?: string | null;
}): Promise<GuidanceArticleSource[]> {
  const cmsUrl = resolveCmsBaseUrl(opts?.cmsBaseUrl);
  const publicBase = resolvePublicBaseUrl(opts?.publicBaseUrl);
  if (!cmsUrl || !publicBase) {
    return [];
  }
  const now = Date.now();
  const cached = articleCache.get(cmsUrl);
  if (cached && cached.expiresAt > now) {
    return cached.articles;
  }

  try {
    const endpoint = `${cmsUrl}/api/articles?where[_status][equals]=published&where[showInLoyaltyGuidance][equals]=true&depth=1&limit=50`;
    const res = await fetch(endpoint, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      return cached?.articles ?? [];
    }
    const json: any = await res.json();
    const docs = Array.isArray(json?.docs) ? json.docs : [];
    const articles: GuidanceArticleSource[] = docs.map((d: any) => ({
      id: d.id,
      title: String(d.title || '').trim(),
      description: typeof d.description === 'string' ? d.description.trim() : null,
      slug: String(d.slug || '').trim(),
      fullSlug: typeof d.fullSlug === 'string' ? d.fullSlug.trim() : null,
      category: typeof d.category === 'string' ? d.category : null,
      imageUrl: resolveHeroImageUrl(d.heroImage, publicBase),
      showInLoyaltyGuidance: Boolean(d.showInLoyaltyGuidance),
      minAgeMonths: typeof d.minAgeMonths === 'number' ? d.minAgeMonths : d.minAgeMonths != null ? Number(d.minAgeMonths) : null,
      maxAgeMonths: typeof d.maxAgeMonths === 'number' ? d.maxAgeMonths : d.maxAgeMonths != null ? Number(d.maxAgeMonths) : null,
      targetMomStage: typeof d.targetMomStage === 'string' ? d.targetMomStage : null,
    }));

    articleCache.set(cmsUrl, { articles, expiresAt: now + CACHE_TTL_MS });
    return articles;
  } catch {
    return cached?.articles ?? [];
  }
}
