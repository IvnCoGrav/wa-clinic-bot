-- Default ON untuk sinkronisasi Pin & Favorites ke WhatsApp (permintaan user 2026-12-30).
-- Additive & idempoten: ubah default kolom + backfill tenant yang masih false.
-- `sync_labels_to_whatsapp` sengaja TIDAK diubah (tetap default OFF).
ALTER TABLE "tenants" ALTER COLUMN "sync_pin_to_whatsapp" SET DEFAULT true;
ALTER TABLE "tenants" ALTER COLUMN "sync_favorites_to_whatsapp" SET DEFAULT true;
UPDATE "tenants" SET "sync_pin_to_whatsapp" = true WHERE "sync_pin_to_whatsapp" = false;
UPDATE "tenants" SET "sync_favorites_to_whatsapp" = true WHERE "sync_favorites_to_whatsapp" = false;
