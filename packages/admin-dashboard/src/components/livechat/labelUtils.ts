/** Cocokkan nama label internal Favorites (case-insensitive, toleran mark tak terlihat). */
export function isFavoritesLabelName(name: unknown): boolean {
  const normalized = String(name ?? '')
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim()
    .toLowerCase();
  return normalized === 'favorites';
}

function getLabelName(label: unknown): unknown {
  if (!label || typeof label !== 'object') return undefined;
  const record = label as { name?: unknown; label?: { name?: unknown } | null };
  if (record.name !== undefined && record.name !== null && String(record.name).trim() !== '') {
    return record.name;
  }
  return record.label?.name;
}

/** Label yang dikelola sistem lewat ikon Favorit — jangan tampil di daftar/pilihan label pasien. */
export function isSystemManagedFavoriteLabel(label: unknown): boolean {
  return isFavoritesLabelName(getLabelName(label));
}

/** Filter daftar label pasien/picker: buang label Favorites (dan entri null). Mendukung bentuk flat {name} dan wrapper {label:{name}}. */
export function filterPatientLabels<T>(labels: T[] | null | undefined): T[] {
  if (!Array.isArray(labels)) return [];
  return labels.filter((l) => !!l && !isSystemManagedFavoriteLabel(l));
}
