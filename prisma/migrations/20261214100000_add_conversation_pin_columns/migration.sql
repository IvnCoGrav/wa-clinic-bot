-- P0 Audit Pin Percakapan (2026-12-14)
--
-- Empat kolom model `Conversation` dipakai runtime tetapi tidak pernah masuk
-- migrasi (hanya hidup di schema.prisma). Environment yang dibangun lewat
-- `prisma migrate deploy` tidak memiliki kolom ini sehingga:
--   * `listConversations` (orderBy is_pinned) gagal P2022 → daftar chat jatuh
--     ke memory fallback (kosong setelah restart),
--   * pin/unread tidak pernah tersimpan,
--   * `updateLastCustomerMessageAt` gagal diam-diam.
--
-- Idempoten: DB live yang sudah memiliki kolom lewat `prisma db push` historis
-- tidak terpengaruh.

ALTER TABLE "conversations"
  ADD COLUMN IF NOT EXISTS "last_customer_message_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "is_pinned" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "pinned_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "is_manual_unread" BOOLEAN NOT NULL DEFAULT false;

-- Nama index mengikuti default Prisma untuk @@index([tenant_id, is_pinned, last_message_at])
-- agar `prisma migrate diff` tidak menghasilkan drift baru.
CREATE INDEX IF NOT EXISTS "conversations_tenant_id_is_pinned_last_message_at_idx"
  ON "conversations"("tenant_id", "is_pinned", "last_message_at");
