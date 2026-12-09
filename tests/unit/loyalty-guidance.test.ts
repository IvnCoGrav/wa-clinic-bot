import { describe, expect, it } from 'vitest';
import {
  computeChildAgeMonths,
  selectGuidanceArticles,
  type GuidanceArticleSource,
} from '../../src/domain/loyalty-guidance';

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
  it('artikel marketing (showInLoyaltyGuidance = false) tidak pernah lolos', () => {
    const res = selectGuidanceArticles({
      articles: [SAMPLE_ARTICLES[0]],
      children: [{ name: 'Adek', birthDate: new Date('2026-10-01T00:00:00Z') }],
      today: new Date('2026-12-09T00:00:00Z'),
    });
    expect(res).toEqual([]);
  });

  it('bayi usia 2 bulan mendapat artikel kolik (0-4 bln) dengan alasan personal', () => {
    const res = selectGuidanceArticles({
      articles: SAMPLE_ARTICLES,
      children: [{ name: 'Adek', ageLabel: '2 bulan', birthDate: new Date('2026-10-09T00:00:00Z') }],
      today: new Date('2026-12-09T00:00:00Z'),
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
    });
    expect(res).toEqual([]);
  });

  it('pasien Moms (LACTATING) tanpa data anak tetap mendapat artikel laktasi', () => {
    const res = selectGuidanceArticles({
      articles: SAMPLE_ARTICLES,
      children: [],
      momStage: 'LACTATING',
    });
    expect(res).toHaveLength(1);
    expect(res[0].url).toBe('https://kalababyspa.com/blog/manfaat-pijat-oksitosin-ibu-menyusui');
    expect(res[0].reasonLabel).toContain('menyusui');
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
