/**
 * Prefill & pemilihan data anak dari profil customer (KNOWN #340).
 *
 * Anak tersimpan di tabel `children` (kunci `customer_id + name_norm`) dan
 * payload detail customer menghidrasi `current_age`. Form reservasi memakai
 * daftar itu agar staf tidak mengetik ulang setiap booking.
 */

export interface BabyInput {
  name: string;
  ageText: string;
}

export interface SavedChildLike {
  name?: string | null;
  current_age?: string | null;
  raw_age_text?: string | null;
  birth_date?: string | Date | null;
  [key: string]: any;
}

const norm = (v?: string | null) => String(v ?? '').trim().toLowerCase();

/** Ubah baris `children` menjadi input form (nama + usia). */
export function mapChildrenToBabyInputs(children: SavedChildLike[] | null | undefined): BabyInput[] {
  if (!Array.isArray(children)) return [];
  return children
    .filter((c) => c && typeof c.name === 'string' && c.name.trim().length > 0)
    .map((c) => ({
      name: String(c.name).trim(),
      // Urutan: usia terhitung server → teks mentah DB → bentuk input form (ageText/age).
      ageText: String(c.current_age ?? c.raw_age_text ?? (c as any).ageText ?? (c as any).age ?? '').trim(),
    }));
}

/**
 * [ISU-1B] Keputusan deterministik saat customer dipilih dari daftar:
 * anak dari payload daftar didahulukan; bila kosong, prefill awal
 * (initialBabies dari chat/edit) dipakai. Keduanya menandai `touched`
 * agar hidrasi detail sesudahnya tidak menimpa pilihan ini. Bila tidak
 * ada keduanya → null (efek hidrasi detail yang mengisi).
 */
export function resolveBabiesOnCustomerSelect(
  customerChildren: SavedChildLike[] | null | undefined,
  initialBabies: Array<{ name?: string | null; ageText?: string | null }> | null | undefined
): { babies: BabyInput[]; touched: boolean } | null {
  const fromCustomer = mapChildrenToBabyInputs(customerChildren);
  if (fromCustomer.length > 0) return { babies: fromCustomer, touched: true };
  const fromInitial = mapChildrenToBabyInputs(initialBabies as any);
  if (fromInitial.length > 0) return { babies: fromInitial, touched: true };
  return null;
}

/**
 * [ISU-1B] Hidrasi detail hanya diterapkan bila user belum menyentuh
 * daftar anak (edit/tambah/pilih) dan hasil mapping tidak kosong.
 * Menggantikan guard lama `prev.length === 0` yang membuat hidrasi
 * gagal-permanen dan menimpa pilihan user yang sudah dikosongkan.
 */
export function shouldApplyHydratedBabies(babiesTouched: boolean, mapped: BabyInput[]): boolean {
  return !babiesTouched && Array.isArray(mapped) && mapped.length > 0;
}

/**
 * [ISU-1B] Guard fetch-detail sekali per customer atas objek ref
 * (`{ current }`): klaim pertama menang; `release` hanya melepas klaim
 * milik customer yang sama sehingga kegagalan fetch boleh dicoba ulang
 * tanpa menghapus klaim customer berikutnya yang terpilih.
 */
export function claimCustomerDetailFetch(ref: { current: string | null }, customerId: string): boolean {
  if (!customerId || ref.current === customerId) return false;
  ref.current = customerId;
  return true;
}

export function releaseCustomerDetailFetch(ref: { current: string | null }, customerId: string): void {
  if (ref.current === customerId) ref.current = null;
}

/** True bila anak sudah ada di daftar input (bandingkan nama ternormalisasi). */
export function isChildSelected(babies: BabyInput[], child: SavedChildLike): boolean {
  const target = norm(child?.name);
  if (!target) return false;
  return (babies || []).some((b) => norm(b?.name) === target);
}

/** Toggle anak tersimpan: sudah dipilih → hapus, belum → tambah. */
export function toggleChildSelection(babies: BabyInput[], child: SavedChildLike): BabyInput[] {
  const target = norm(child?.name);
  if (!target) return babies || [];
  if (isChildSelected(babies, child)) {
    return (babies || []).filter((b) => norm(b?.name) !== target);
  }
  const mapped = mapChildrenToBabyInputs([child])[0];
  return mapped ? [...(babies || []), mapped] : (babies || []);
}
