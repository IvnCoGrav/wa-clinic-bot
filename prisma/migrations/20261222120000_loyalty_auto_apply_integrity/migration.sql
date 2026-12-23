-- [AG] Fase 2 loyalty auto-apply integrity (aditif, tanpa mass-update data lama):
-- pre_loyalty_discount_amount menyimpan snapshot diskon manual sebelum loyalty otomatis menang.
-- counts_for_loyalty=false khusus baris historis/legacy agar tidak dihitung sebagai poin completed.
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS pre_loyalty_discount_amount INTEGER;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS counts_for_loyalty BOOLEAN NOT NULL DEFAULT true;
