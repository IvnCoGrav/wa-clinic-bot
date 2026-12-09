-- [AG] Migration: Loyalty Program (Customer offset, Reservation metadata, LoyaltyRedemption ledger)
ALTER TABLE "customers"
  ADD COLUMN IF NOT EXISTS "loyalty_offset" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "loyalty_notes" TEXT;

ALTER TABLE "reservations"
  ADD COLUMN IF NOT EXISTS "loyalty_discount_pct" INTEGER,
  ADD COLUMN IF NOT EXISTS "loyalty_redemption_type" TEXT;

CREATE TABLE IF NOT EXISTS "loyalty_redemptions" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL DEFAULT 'default-tenant',
  "customer_id" TEXT NOT NULL,
  "reservation_id" TEXT,
  "cycle_number" INTEGER NOT NULL,
  "treatment_number" INTEGER NOT NULL,
  "discount_pct" INTEGER NOT NULL,
  "discount_amount" INTEGER NOT NULL DEFAULT 0,
  "redemption_type" TEXT NOT NULL,
  "source" TEXT NOT NULL DEFAULT 'reservation',
  "status" TEXT NOT NULL DEFAULT 'CONFIRMED',
  "active_claim_key" TEXT,
  "policy_version" INTEGER NOT NULL DEFAULT 1,
  "child_id" TEXT,
  "voided_at" TIMESTAMP(3),
  "void_reason" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "loyalty_redemptions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "loyalty_redemptions_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "loyalty_redemptions_reservation_id_fkey"
    FOREIGN KEY ("reservation_id") REFERENCES "reservations"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "loyalty_redemptions_active_claim_key_key"
  ON "loyalty_redemptions"("active_claim_key");

CREATE INDEX IF NOT EXISTS "loyalty_redemptions_tenant_id_customer_id_cycle_number_idx"
  ON "loyalty_redemptions"("tenant_id", "customer_id", "cycle_number");

CREATE INDEX IF NOT EXISTS "loyalty_redemptions_reservation_id_idx"
  ON "loyalty_redemptions"("reservation_id");
