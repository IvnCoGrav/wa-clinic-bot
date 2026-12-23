/**
 * Pilih teks usia anak untuk tampilan/invoice.
 * [ISU-1C] Sumber kebenaran: current_age (dihitung server via computeCurrentAge) dulu,
 * lalu fallback field lama. Pure function (tanpa I/O/React).
 */
export function pickChildAgeText(b: any): string {
  return b?.current_age || b?.age || b?.ageText || b?.raw_age_text || '';
}

export function mapBabyForInvoice(b: any): { name: string; ageText: string } {
  return { name: b?.name || '', ageText: pickChildAgeText(b) };
}
