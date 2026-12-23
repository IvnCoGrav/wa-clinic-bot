import { prisma } from '../db/client';
import { parseAgeTextToBirthDate, monthsBetween, computeCurrentAge } from '../utils/age-calculator';
import { BabyDetail, classifyPatientEntity } from '../utils/reservation-text-parser';
import { isValidChildName } from '../utils/name-sanitizer';

/**
 * ChildService — persistensi entitas anak per customer (multi-tenant).
 * Upsert berbasis (customer_id, name) sehingga repeat order TIDAK membuat duplikasi anak.
 * Usia disimpan sebagai birth_date (estimasi) + snapshot usia, dan bisa dihitung ulang
 * terhadap hari ini oleh AgeCalculator.
 */
export class ChildService {
  /**
   * Persist data bayi/anak hasil parsing reservasi ke tabel children.
   * DB offline → gagal senyap (konsisten pola in-memory fallback sistem).
   */
  public async upsertChildrenFromBabies(params: {
    customerId: string;
    reservationId?: string | null;
    tenantId: string;
    babies: BabyDetail[];
  }): Promise<void> {
    const { customerId, reservationId, tenantId, babies } = params;
    if (!babies || babies.length === 0) return;
    if (!customerId) return;

    const cleaned = babies
      .map((b) => ({ name: (b.name || '').trim(), age: (b.age || '').trim() }))
      .filter((b) => b.name && b.name !== '-')
      // Filter semantik ketat: tolak ghost error / adverbia / label form
      .filter((b) => isValidChildName(b.name))
      // Defense-in-depth: entitas Moms (hamil/nifas) DILARANG masuk tabel children.
      .filter((b) => classifyPatientEntity({ name: b.name, ageText: b.age }) !== 'MOM');

    if (cleaned.length === 0) return;

    try {
      const now = new Date();
      // [AG] Fase 3: snapshot existing SEBELUM upsert — birth_date 'confirmed'
      // (koreksi admin) tidak boleh ditimpa estimasi dari teks usia.
      const existingRows: any = await Promise.resolve((prisma as any).child.findMany({ where: { customer_id: customerId } })).catch(() => null);
      const existingByNorm = new Map<string, any>();
      if (Array.isArray(existingRows)) {
        for (const r of existingRows) {
          if (r?.name_norm) existingByNorm.set(String(r.name_norm).toLowerCase(), r);
        }
      }

      for (const baby of cleaned) {
        const birthDate = parseAgeTextToBirthDate(baby.age, now);
        const ageMonthsAtReg = birthDate ? monthsBetween(birthDate, now) : null;
        const nameNorm = baby.name.trim().toLowerCase();
        const isConfirmed = existingByNorm.get(nameNorm)?.birth_date_source === 'confirmed';

        await prisma.child.upsert({
          where: {
            customer_id_name_norm: {
              customer_id: customerId,
              name_norm: nameNorm,
            },
          },
          create: {
            tenant_id: tenantId,
            customer_id: customerId,
            reservation_id: reservationId ?? null,
            first_reservation_id: reservationId ?? null,
            last_reservation_id: reservationId ?? null,
            name: baby.name,
            name_norm: nameNorm,
            birth_date: birthDate,
            birth_date_source: birthDate ? 'estimated' : null,
            age_months_at_registration: ageMonthsAtReg,
            raw_age_text: baby.age || null,
          },
          update: isConfirmed
            ? {
                // [AG] Fase 3: confirmed — hanya raw_age_text & last_reservation_id boleh berubah.
                // [ISU-1B] reservation_id (pointer reservasi aktif) ikut pindah ke reservasi
                // terbaru agar relasi `reservation.children` tidak lepas; first_reservation_id abadi.
                reservation_id: reservationId ?? undefined,
                last_reservation_id: reservationId ?? undefined,
                raw_age_text: baby.age || undefined,
              }
            : {
                reservation_id: reservationId ?? undefined,
                last_reservation_id: reservationId ?? undefined,
                birth_date: birthDate ?? undefined,
                ...(birthDate ? { birth_date_source: 'estimated' } : {}),
                age_months_at_registration: ageMonthsAtReg ?? undefined,
                raw_age_text: baby.age || undefined,
                // name_norm & first_reservation_id TIDAK diubah -> riwayat pertama aman abadi
              },
        });
      }
    } catch (err: any) {
      console.warn('[CHILD SERVICE] Failed to persist children (DB offline?):', err.message);
    }
  }

  /**
   * Ambil daftar anak customer dengan usia real-time terhadap hari ini.
   * DB offline → [] (senyap).
   */
  public async getChildrenWithCurrentAge(
    customerId: string,
    today: Date = new Date()
  ): Promise<Array<{ id: string; name: string; birth_date: Date | null; birth_date_source: string | null; raw_age_text: string | null; age_months_at_registration: number | null; current_age: string }>> {
    if (!customerId) return [];
    try {
      const children = await prisma.child.findMany({
        where: { customer_id: customerId },
        orderBy: { created_at: 'asc' },
      });

      return children.map((c: any) => ({
        id: c.id,
        name: c.name,
        birth_date: c.birth_date,
        birth_date_source: c.birth_date_source ?? null,
        raw_age_text: c.raw_age_text,
        age_months_at_registration: c.age_months_at_registration,
        current_age: computeCurrentAge({
          birthDate: c.birth_date,
          ageMonthsAtRegistration: c.age_months_at_registration,
          registeredAt: c.created_at,
          rawAgeText: c.raw_age_text,
        }, today),
      }));
    } catch (err: any) {
      console.warn('[CHILD SERVICE] Failed to load children (DB offline?):', err.message);
      return [];
    }
  }
}

export const childService = new ChildService();
