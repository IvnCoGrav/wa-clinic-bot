import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeChildAgeMonths,
  selectGuidanceArticles,
  type GuidanceArticleSource,
} from '../../src/domain/loyalty-guidance';
import { fetchPublishedGuidanceArticles } from '../../src/services/loyalty-guidance.service';

const PUBLIC_BASE = 'https://kalababyspa.com';
const CMS_BASE = 'http://kala-cms-app:3000';

const SAMPLE_ARTICLES: GuidanceArticleSource[] = [
  {
    id: 3,
    title: 'Panduan Memilih Jasa Pijat Bayi Homecare',
    description: 'Artikel akuisisi calon pelanggan baru.',
    slug: 'panduan-memilih-pijat-bayi-homecare-surabaya',
    category: 'layanan',
    showInLoyaltyGuidance: false, // marketing: tidak opt-in
    minAgeMonths: 0,
    maxAgeMonths: 12,
  },
  {
    id: 1,
    title: 'Cara Mengatasi Bayi Kolik Malam Hari',
    description: 'Panduan bidan tenangkan tangisan si kecil.',
    slug: 'bayi-kolik-malam-hari',
    category: 'bayi',
    showInLoyaltyGuidance: true,
    minAgeMonths: 0,
    maxAgeMonths: 4,
  },
  {
    id: 2,
    title: 'Manfaat Pijat Oksitosin untuk Ibu Menyusui',
    description: 'Rahasia ASI lancar bebas cemas.',
    slug: 'manfaat-pijat-oksitosin-ibu-menyusui',
    category: 'ibu-menyusui',
    showInLoyaltyGuidance: true,
    targetMomStage: 'lactating',
  },
];

describe('[AG] loyalty-guidance (Strict Relevance Gate & anti-spam)', () => {
  const originalCmsEnv = process.env.KALAWEB_CMS_INTERNAL_URL;
  const originalPublicEnv = process.env.KALAWEB_PUBLIC_BASE_URL;

  afterEach(() => {
    if (originalCmsEnv === undefined) delete process.env.KALAWEB_CMS_INTERNAL_URL;
    else process.env.KALAWEB_CMS_INTERNAL_URL = originalCmsEnv;
    if (originalPublicEnv === undefined) delete process.env.KALAWEB_PUBLIC_BASE_URL;
    else process.env.KALAWEB_PUBLIC_BASE_URL = originalPublicEnv;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('artikel marketing (showInLoyaltyGuidance = false) tidak pernah lolos', () => {
    const res = selectGuidanceArticles({
      articles: [SAMPLE_ARTICLES[0]],
      children: [{ name: 'Adek', birthDate: new Date('2026-10-01T00:00:00Z') }],
      today: new Date('2026-12-09T00:00:00Z'),
      publicBaseUrl: PUBLIC_BASE,
    });
    expect(res).toEqual([]);
  });

  it('bayi usia 2 bulan mendapat artikel kolik (0-4 bln) dengan alasan personal', () => {
    const res = selectGuidanceArticles({
      articles: SAMPLE_ARTICLES,
      children: [{ name: 'Adek', ageLabel: '2 bulan', birthDate: new Date('2026-10-09T00:00:00Z') }],
      today: new Date('2026-12-09T00:00:00Z'),
      publicBaseUrl: PUBLIC_BASE,
    });
    expect(res).toHaveLength(1);
    expect(res[0].url).toBe('https://kalababyspa.com/blog/bayi-kolik-malam-hari');
    expect(res[0].reasonLabel).toContain('Adek');
    expect(res[0].imageUrl).toBeNull();
  });

  it('anak usia 4 tahun (48 bulan) tidak mendapat artikel kolik bayi dan mengembalikan [] bila tidak ada yang cocok', () => {
    const res = selectGuidanceArticles({
      articles: SAMPLE_ARTICLES,
      children: [{ name: 'Kakak', birthDate: new Date('2022-12-01T00:00:00Z') }],
      today: new Date('2026-12-09T00:00:00Z'),
      publicBaseUrl: PUBLIC_BASE,
    });
    expect(res).toEqual([]);
  });

  it('pasien Moms (LACTATING) tanpa data anak tetap mendapat artikel laktasi', () => {
    const res = selectGuidanceArticles({
      articles: SAMPLE_ARTICLES,
      children: [],
      momStage: 'LACTATING',
      publicBaseUrl: PUBLIC_BASE,
    });
    expect(res).toHaveLength(1);
    expect(res[0].url).toBe('https://kalababyspa.com/blog/manfaat-pijat-oksitosin-ibu-menyusui');
    expect(res[0].reasonLabel).toContain('menyusui');
  });

  it('tanpa publicBaseUrl (tenant belum setting/env kosong) tidak membentuk URL karangan dan mengembalikan []', () => {
    const res = selectGuidanceArticles({
      articles: SAMPLE_ARTICLES,
      children: [{ name: 'Adek', birthDate: new Date('2026-10-09T00:00:00Z') }],
      today: new Date('2026-12-09T00:00:00Z'),
      publicBaseUrl: undefined,
    });
    expect(res).toEqual([]);
  });

  it('tanpa base URL CMS/public -> fetchPublishedGuidanceArticles return [] tanpa fetch (anti-hardcode)', async () => {
    delete process.env.KALAWEB_CMS_INTERNAL_URL;
    delete process.env.KALAWEB_PUBLIC_BASE_URL;
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const res = await fetchPublishedGuidanceArticles({ cmsBaseUrl: null, publicBaseUrl: null });

    expect(res).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('dengan base URL eksplisit -> fetchPublishedGuidanceArticles memanggil CMS dan memetakan artikel opt-in', async () => {
    delete process.env.KALAWEB_CMS_INTERNAL_URL;
    delete process.env.KALAWEB_PUBLIC_BASE_URL;
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        docs: [
          {
            id: 1,
            title: 'A',
            description: 'D',
            slug: 'bayi-kolik-malam-hari',
            category: 'bayi',
            showInLoyaltyGuidance: true,
            minAgeMonths: 0,
            maxAgeMonths: 4,
            heroImage: { url: '/media/hero.jpg' },
          },
        ],
      }),
    });
    vi.stubGlobal('fetch', fetchSpy);

    const res = await fetchPublishedGuidanceArticles({ cmsBaseUrl: CMS_BASE, publicBaseUrl: PUBLIC_BASE });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0][0])).toContain('http://kala-cms-app:3000/api/articles?');
    expect(res).toHaveLength(1);
    expect(res[0].imageUrl).toBe('https://kalababyspa.com/media/hero.jpg');
    expect(res[0].showInLoyaltyGuidance).toBe(true);
  });

  it('computeChildAgeMonths menghitung dari ageMonthsAtRegistration + elapsed months', () => {
    const m = computeChildAgeMonths(
      {
        name: 'Bayi',
        ageMonthsAtRegistration: 2,
        registeredAt: new Date('2026-10-09T00:00:00Z'),
      },
      new Date('2026-12-09T00:00:00Z')
    );
    expect(m).toBe(4);
  });
});
