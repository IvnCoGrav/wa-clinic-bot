-- Phase 2 plan followup-outbound-pause-backoff: state retry per FollowUp +
-- tabel kesehatan provider WhatsApp per tenant. SQL dihasilkan dari drift
-- check `--from-url`/`--to-schema-datamodel` karena shadow replay
-- `migrate dev` rusak oleh urutan enum FollowUpStatus (lihat AGENTS.md).
-- Aditif saja: tanpa ALTER TYPE / DROP / perubahan trigger.

-- AlterTable
ALTER TABLE "follow_ups" ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "last_attempt_at" TIMESTAMP(3),
ADD COLUMN     "last_error_class" TEXT,
ADD COLUMN     "last_error_code" TEXT,
ADD COLUMN     "next_retry_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "whatsapp_provider_health" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL DEFAULT 'default-tenant',
    "provider" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'HEALTHY',
    "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
    "suspended_at" TIMESTAMP(3),
    "suspend_reason" TEXT,
    "last_error_code" TEXT,
    "last_error_at" TIMESTAMP(3),
    "probe_allowed_at" TIMESTAMP(3),
    "cooldown_minutes" INTEGER NOT NULL DEFAULT 30,
    "probe_claimed_at" TIMESTAMP(3),
    "last_alerted_at" TIMESTAMP(3),
    "last_recovery_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "whatsapp_provider_health_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "whatsapp_provider_health_tenant_id_provider_key" ON "whatsapp_provider_health"("tenant_id", "provider");

-- CreateIndex
CREATE INDEX "follow_ups_tenant_id_status_next_retry_at_idx" ON "follow_ups"("tenant_id", "status", "next_retry_at");
