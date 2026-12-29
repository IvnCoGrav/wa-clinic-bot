-- Opt-in per tenant: outbound Favorites (full-list) ke WhatsApp via WAHA overlay.
-- Default OFF: mutasi App State full-list berisiko; aktifkan eksplisit per tenant.
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "sync_favorites_to_whatsapp" BOOLEAN NOT NULL DEFAULT false;
