import { isGestationalText, monthsBetween, parseAgeTextEstimate } from '../utils/age-calculator';

export type GuidanceMomStage = 'PREGNANT' | 'POSTPARTUM' | 'LACTATING' | 'GENERAL' | string | null | undefined;

export interface GuidanceArticleSource {
  id: string | number;
  title: string;
  description?: string | null;
  slug: string;
  fullSlug?: string | null;
  category?: string | null;
  imageUrl?: string | null;
  showInLoyaltyGuidance?: boolean;
  minAgeMonths?: number | null;
  maxAgeMonths?: number | null;
  targetMomStage?: string | null;
}

export interface GuidanceChildAgeInput {
  name: string;
  ageLabel?: string | null;
  birthDate?: Date | null;
  ageMonthsAtRegistration?: number | null;
  rawAgeText?: string | null;
  registeredAt?: Date | null;
}

export interface SelectedGuidanceArticle {
  id: string;
  title: string;
  description: string;
  url: string;
  imageUrl: string | null;
  category: string;
  reasonLabel: string;
}

/**
 * [AG] Hitung usia anak dalam bulan (integer >= 0) secara deterministik.
 * Menggunakan kembali `monthsBetween` dan `parseAgeTextEstimate` dari `age-calculator.ts`.
 */
export function computeChildAgeMonths(
  input: GuidanceChildAgeInput,
  today: Date = new Date()
): number | null {
  if (input.birthDate instanceof Date && !Number.isNaN(input.birthDate.getTime())) {
    return Math.max(0, monthsBetween(input.birthDate, today));
  }
  if (
    typeof input.ageMonthsAtRegistration === 'number' &&
    Number.isFinite(input.ageMonthsAtRegistration) &&
    input.ageMonthsAtRegistration >= 0
  ) {
    const elapsed = input.registeredAt ? Math.max(0, monthsBetween(input.registeredAt, today)) : 0;
    return Math.max(0, Math.round(input.ageMonthsAtRegistration + elapsed));
  }
  if (input.rawAgeText && !isGestationalText(input.rawAgeText)) {
    const anchor = input.registeredAt || today;
    const est = parseAgeTextEstimate(input.rawAgeText, anchor);
    if (est.birthDate) {
      return Math.max(0, monthsBetween(est.birthDate, today));
    }
  }
  return null;
}

function normalizeMomStage(stage: GuidanceMomStage): string | null {
  if (!stage || typeof stage !== 'string') return null;
  const upper = stage.trim().toUpperCase();
  if (upper === 'PREGNANT' || upper === 'HAMIL') return 'pregnant';
  if (upper === 'POSTPARTUM' || upper === 'NIFAS') return 'postpartum';
  if (upper === 'LACTATING' || upper === 'BREASTFEEDING' || upper === 'MENYUSUI') return 'lactating';
  return null;
}

function formatMomStageLabel(stage: string): string {
  if (stage === 'pregnant') return 'Bunda hamil';
  if (stage === 'postpartum') return 'Bunda nifas';
  if (stage === 'lactating') return 'Bunda menyusui';
  return 'Bunda';
}

/**
 * [AG] Pemilih artikel panduan KalaWeb berbasis usia anak & tahap ibu (Strict Relevance Gate).
 * - Hanya memilih artikel dengan `showInLoyaltyGuidance === true` (opt-in anti-spam).
 * - Tidak memaksakan artikel bila tidak ada kecocokan usia/tahap ibu (mengembalikan `[]`).
 */
export function selectGuidanceArticles(params: {
  articles: GuidanceArticleSource[];
  children: GuidanceChildAgeInput[];
  momStage?: GuidanceMomStage;
  maxArticles?: number;
  publicBaseUrl?: string;
  today?: Date;
}): SelectedGuidanceArticle[] {
  const maxArticles = Math.min(3, Math.max(1, Math.round(params.maxArticles ?? 2)));
  const baseUrl = (params.publicBaseUrl || '').trim().replace(/\/+$/, '');
  if (!baseUrl) return [];
  const today = params.today ?? new Date();

  const optedIn = (params.articles ?? []).filter(
    (a) => a.showInLoyaltyGuidance === true && Boolean(a.slug || a.fullSlug)
  );
  if (optedIn.length === 0) return [];

  const childAges = (params.children ?? [])
    .map((c) => ({
      name: (c.name || '').trim() || 'si kecil',
      ageLabel: (c.ageLabel || '').trim(),
      ageMonths: computeChildAgeMonths(c, today),
    }))
    .filter((c): c is { name: string; ageLabel: string; ageMonths: number } => c.ageMonths !== null);

  const normalizedMomStage = normalizeMomStage(params.momStage);

  const selected: SelectedGuidanceArticle[] = [];
  const usedKeys = new Set<string>();

  const pushArticle = (art: GuidanceArticleSource, reasonLabel: string) => {
    const pathSlug = (art.fullSlug || art.slug).replace(/^\/+/, '');
    if (!pathSlug || usedKeys.has(pathSlug)) return false;
    usedKeys.add(pathSlug);
    selected.push({
      id: String(art.id),
      title: art.title.trim(),
      description: (art.description || '').trim(),
      url: `${baseUrl}/blog/${pathSlug.split('/').map(encodeURIComponent).join('/')}`,
      imageUrl: art.imageUrl ? String(art.imageUrl).trim() : null,
      category: art.category || 'edukasi',
      reasonLabel,
    });
    return true;
  };

  // Prioritas 1: Cocokkan berdasarkan rentang usia masing-masing anak (minAgeMonths..maxAgeMonths)
  for (const child of childAges) {
    if (selected.length >= maxArticles) break;
    const match = optedIn.find((art) => {
      const pathSlug = (art.fullSlug || art.slug).replace(/^\/+/, '');
      if (usedKeys.has(pathSlug)) return false;
      const hasMin = typeof art.minAgeMonths === 'number' && Number.isFinite(art.minAgeMonths);
      const hasMax = typeof art.maxAgeMonths === 'number' && Number.isFinite(art.maxAgeMonths);
      if (!hasMin && !hasMax) return false;
      if (hasMin && child.ageMonths < art.minAgeMonths!) return false;
      if (hasMax && child.ageMonths > art.maxAgeMonths!) return false;
      return true;
    });
    if (match) {
      const ageHint = child.ageLabel && child.ageLabel !== '-' ? ` (${child.ageLabel})` : '';
      pushArticle(match, `Panduan untuk ${child.name}${ageHint}`);
    }
  }

  // Prioritas 2: Cocokkan tahap ibu (mom_stage) bila masih ada slot
  if (selected.length < maxArticles && normalizedMomStage) {
    for (const art of optedIn) {
      if (selected.length >= maxArticles) break;
      const target = typeof art.targetMomStage === 'string' ? art.targetMomStage.trim().toLowerCase() : '';
      if (!target) continue;
      if (target === normalizedMomStage || target === 'any') {
        pushArticle(art, `Panduan untuk ${formatMomStageLabel(normalizedMomStage)}`);
      }
    }
  }

  return selected.slice(0, maxArticles);
}
