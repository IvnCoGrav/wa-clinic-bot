-- [AG] Fase 3 child birth_date_source (aditif, tanpa backfill massal):
-- 'estimated' = diturunkan dari teks usia; 'confirmed' = koreksi admin.
-- Baris lama tetap NULL dan diperlakukan sebagai estimasi di kode.
ALTER TABLE "children" ADD COLUMN IF NOT EXISTS "birth_date_source" TEXT;
