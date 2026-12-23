-- [AG][Fase 6][S-1] Partial unique index anti-race klaim loyalty aktif per slot.
-- Tujuan: cegah dua reservasi aktif (PENDING/CONFIRMED) mengklaim slot (tenant,customer,cycle,treatment_number) yang sama.
-- Scope: hanya baris dengan reservation_id NOT NULL (klaim reservasi). Klaim offline_card (reservation_id NULL) tidak ikut.
-- treatment_number adalah Int NOT NULL (schema), jadi aman tanpa guard tambahan.
-- Idempoten (IF NOT EXISTS). JANGAN jalankan migrasi ini ke DB live tanpa persetujuan eksplisit.
--
-- PRA-CEK WAJIB SEBELUM APPLY DI LIVE (harus 0 baris):
-- SELECT tenant_id, customer_id, cycle_number, treatment_number, COUNT(*) AS dup_count
-- FROM loyalty_redemptions
-- WHERE status IN ('PENDING','CONFIRMED') AND reservation_id IS NOT NULL
-- GROUP BY tenant_id, customer_id, cycle_number, treatment_number
-- HAVING COUNT(*) > 1;
-- Jika ada hasil > 0: STOP. Jalankan `npx tsx scripts/normalize-loyalty-claim-keys.ts` (dry-run) lalu resolve manual.
--
-- PASCA-APPLY DI LIVE (wajib, diverifikasi):
-- npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --script
-- Hasil harus empty / tidak ada drift tak terduga (documented).
CREATE UNIQUE INDEX IF NOT EXISTS "loyalty_redemptions_active_slot_uidx"
  ON "loyalty_redemptions" ("tenant_id", "customer_id", "cycle_number", "treatment_number")
  WHERE "status" IN ('PENDING', 'CONFIRMED') AND "reservation_id" IS NOT NULL;
