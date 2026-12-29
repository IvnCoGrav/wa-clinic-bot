-- Flag opt-in per tenant: sinkron label internal -> WhatsApp via WAHA (default OFF).
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "sync_labels_to_whatsapp" BOOLEAN NOT NULL DEFAULT false;

-- Pemetaan identitas label internal <-> ID label WAHA (ID, bukan nama).
ALTER TABLE "labels" ADD COLUMN IF NOT EXISTS "waha_label_id" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "labels_tenant_id_waha_label_id_key" ON "labels"("tenant_id", "waha_label_id");

-- Pemetaan LID <-> nomor HP persisten per tenant.
CREATE TABLE IF NOT EXISTS "whatsapp_lid_map" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL DEFAULT 'default-tenant',
  "lid" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "source" TEXT NOT NULL DEFAULT 'unknown',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "whatsapp_lid_map_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_lid_map_tenant_id_lid_key" ON "whatsapp_lid_map"("tenant_id", "lid");
CREATE INDEX IF NOT EXISTS "whatsapp_lid_map_tenant_id_phone_idx" ON "whatsapp_lid_map"("tenant_id", "phone");
