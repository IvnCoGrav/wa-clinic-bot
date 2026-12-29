-- Full-list Favorites WhatsApp (source of truth) + metadata sinkron per tenant.
CREATE TABLE IF NOT EXISTS "whatsapp_favorites" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL DEFAULT 'default-tenant',
  "jid" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "whatsapp_favorites_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_favorites_tenant_id_jid_key" ON "whatsapp_favorites"("tenant_id", "jid");
CREATE INDEX IF NOT EXISTS "whatsapp_favorites_tenant_id_position_idx" ON "whatsapp_favorites"("tenant_id", "position");

CREATE TABLE IF NOT EXISTS "whatsapp_favorites_sync" (
  "tenant_id" TEXT NOT NULL,
  "last_event_at" TIMESTAMP(3),
  "last_event_id" TEXT,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "whatsapp_favorites_sync_pkey" PRIMARY KEY ("tenant_id")
);
