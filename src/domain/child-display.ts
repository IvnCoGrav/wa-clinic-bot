import { computeCurrentAge } from '../utils/age-calculator';
import { formatWibDateYYYYMMDD } from '../utils/wib-time';

/**
 * child-display.ts — seam kanonis pemilihan anak untuk tampilan tugas/laporan.
 *
 * Dipindah dari `staff-reservation.service.ts` (Fase 3 ISU-1B) agar pemakai
 * lintas service (staff reservation, Sheets sync, dispatch trip) tidak saling
 * mengimpor service besar dan tidak membentuk siklus import. Ekspor lama dari
 * `staff-reservation.service.ts` dipertahankan (re-export) agar pemanggil
 * lama tidak putus.
 */

export interface StaffTaskChild {
  name: string;
  rawAgeText: string | null;
  birthDate: string | null;
  currentAge?: string;
}

export type SelectableChild = {
  name?: string | null;
  raw_age_text?: string | null;
  birth_date?: Date | string | null;
  age_months_at_registration?: number | null;
  created_at?: Date | string | null;
};

/**
 * Fase 1.1: Sumber anak untuk kartu tugas terapis.
 *
 * `r.children` (relasi via `reservation_id`) = anak yang BENAR-BENAR didaftarkan
 * pada reservasi ini → sumber kebenaran. `cust.children` = SEMUA anak pada profil
 * customer → dipakai HANYA sebagai fallback untuk reservasi lama yang belum
 * mengaitkan anak (relasi reservasi kosong). Tanpa gating ini, kartu 1 booking
 * menampilkan seluruh anak customer (mis. Budi 2th & Ani 6bln padahal booking Ani).
 *
 * Dedupe dinormalkan (trim + collapse spasi + lowercase) karena nama sama bisa
 * datang dari dua relasi; anak kembar bernama identik tetap digabung sesuai
 * constraint DB `@@unique([customer_id, name])`.
 */
export function selectTaskChildren(
  reservationChildren: SelectableChild[] | null | undefined,
  customerChildren: SelectableChild[] | null | undefined
): StaffTaskChild[] {
  // Nama whitespace-only dianggap tidak ada agar fallback profil tetap bekerja.
  const reservationList = (reservationChildren || []).filter((c) => !!c?.name?.trim());
  const source = reservationList.length > 0 ? reservationList : customerChildren || [];

  const map = new Map<string, StaffTaskChild>();
  for (const ch of source) {
    const name = String(ch?.name || '').trim();
    if (!name) continue;
    const key = name.toLowerCase().replace(/\s+/g, ' ');
    if (map.has(key)) continue;
    const bd = ch?.birth_date;
    const birthDate = bd ? (bd instanceof Date ? bd.toISOString() : new Date(bd).toISOString()) : null;
    map.set(key, {
      name,
      rawAgeText: ch?.raw_age_text || null,
      birthDate,
      currentAge: computeCurrentAge({
        birthDate: bd ? (bd instanceof Date ? bd : new Date(bd)) : null,
        ageMonthsAtRegistration: ch?.age_months_at_registration ?? null,
        registeredAt: (ch as any)?.created_at ?? null,
        rawAgeText: ch?.raw_age_text || null,
      }),
    });
  }
  return Array.from(map.values());
}

/**
 * [ISU-1B] DTO anak untuk daftar customer: field mentah + `current_age`
 * dihitung dari tanggal lahir/snapshot/raw_age_text terhadap `today`
 * (satu seam `computeCurrentAge`, agar usia data lama tanpa birth_date
 * tetap bertambah). Tanpa anak -> `[]`.
 */
export function mapCustomerListChildren(children: any[] | null | undefined, today: Date = new Date()) {
  return (Array.isArray(children) ? children : []).map((c: any) => ({
    id: c.id,
    name: c.name,
    raw_age_text: c.raw_age_text ?? null,
    birth_date: c.birth_date ?? null,
    birth_date_source: c.birth_date_source ?? null,
    age_months_at_registration: c.age_months_at_registration ?? null,
    current_age: computeCurrentAge({ birthDate: c.birth_date ?? null, ageMonthsAtRegistration: c.age_months_at_registration ?? null, registeredAt: c.created_at ?? null, rawAgeText: c.raw_age_text ?? null }, today),
  }));
}

export type BirthDateUpdate = { birth_date?: Date | null; birth_date_source?: string | null };

/**
 * [Fase 6][S-2] Resolusi update birth_date yang konsisten (DB + memory).
 * - undefined  => tidak diubah (field tidak disentuh)
 * - null / '' / whitespace-only => kosongkan eksplisit (clear, konsisten)
 * - string tanggal valid => set confirmed HANYA bila tanggal WIB (YYYY-MM-DD) berbeda
 *   dari existing; bila sama, pertahankan birth_date_source existing (anti-downgrade estimated).
 * - string tidak valid => tidak diubah (jangan rusak data).
 */
export function resolveChildBirthDateUpdate(
  existing: { birth_date?: Date | string | null; birth_date_source?: string | null } | undefined,
  rawBirth: unknown
): BirthDateUpdate {
  if (rawBirth === undefined) return {};
  if (rawBirth === null) return { birth_date: null, birth_date_source: null };
  if (typeof rawBirth === 'string') {
    const trimmed = rawBirth.trim();
    if (!trimmed) return { birth_date: null, birth_date_source: null };
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) return {};
    const existingDate = existing?.birth_date ? new Date(existing.birth_date as any) : null;
    const existingValid = existingDate instanceof Date && !Number.isNaN(existingDate.getTime());
    const sameDate = existingValid && formatWibDateYYYYMMDD(existingDate as Date) === formatWibDateYYYYMMDD(parsed);
    if (sameDate) return {};
    return { birth_date: parsed, birth_date_source: 'confirmed' };
  }
  if (rawBirth instanceof Date) {
    if (Number.isNaN(rawBirth.getTime())) return {};
    const existingDate = existing?.birth_date ? new Date(existing.birth_date as any) : null;
    const existingValid = existingDate instanceof Date && !Number.isNaN(existingDate.getTime());
    const sameDate = existingValid && formatWibDateYYYYMMDD(existingDate as Date) === formatWibDateYYYYMMDD(rawBirth);
    if (sameDate) return {};
    return { birth_date: rawBirth, birth_date_source: 'confirmed' };
  }
  return {};
}
