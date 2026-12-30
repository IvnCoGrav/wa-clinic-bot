import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * P0 Audit Pin Percakapan (2026-12-14) — kontrak DDL.
 *
 * Empat kolom `Conversation` dipakai di runtime tetapi tidak pernah masuk
 * migrasi (hanya ada di `schema.prisma`). Di environment yang dibangun lewat
 * `prisma migrate deploy` (bukan `db push`), query yang menyentuh kolom ini
 * gagal `P2022` lalu diam-diam jatuh ke memory fallback: daftar chat kosong,
 * pin/unread tidak tersimpan, dan `last_customer_message_at` tidak pernah
 * ter-update.
 *
 * Migrasi tidak bisa dijalankan di unit test (DB offline), jadi yang dikunci:
 * 1. Schema memang mendeklarasikan kolom-kolom tersebut.
 * 2. File migrasi memuat DDL idempoten yang sama.
 * 3. Nama index mengikuti default Prisma (agar `migrate diff` tidak menambah
 *    drift baru).
 * 4. Urutan folder migrasi monoton (deploy memakai urutan nama folder).
 */

const root = process.cwd();
const schema = fs.readFileSync(path.join(root, 'prisma/schema.prisma'), 'utf8');
const conversationModel = schema.match(/model Conversation \{[\s\S]*?\n\}/)?.[0] ?? '';

const MIGRATION_DIR_NAME = '20261214100000_add_conversation_pin_columns';
const migrationPath = path.join(root, 'prisma/migrations', MIGRATION_DIR_NAME, 'migration.sql');
const migration = fs.existsSync(migrationPath) ? fs.readFileSync(migrationPath, 'utf8') : '';

// TRIPWIRE urutan deploy: setiap migrasi baru WAJIB memperbarui konstanta ini
// beserta assertion DDL-nya. Tujuannya menangkap migrasi yang disisipkan dengan
// timestamp lebih lama dari yang sudah ter-deploy (Prisma akan melewatinya di
// environment yang sudah jalan).
// Diperbarui Phase 8 (#388): migrasi outage follow-up (Phase 2) terlewat
// didaftarkan di tripwire ini; assertion DDL-nya ditambahkan di describe bawah.
const OUTAGE_MIGRATION_DIR_NAME = '20261214131912_add_followup_provider_outage_control';
const latestMigrationPath = path.join(root, 'prisma/migrations', OUTAGE_MIGRATION_DIR_NAME, 'migration.sql');
const latestMigration = fs.existsSync(latestMigrationPath)
  ? fs.readFileSync(latestMigrationPath, 'utf8')
  : '';
// Diperbarui Fase 1 pin-reverse-sync (2026-12-15): migrasi CAS pin_state_changed_at.
const LATEST_MIGRATION_DIR_NAME = '20261215120000_add_conversation_pin_state_changed_at';
const pinStateChangedMigrationPath = path.join(root, 'prisma/migrations', LATEST_MIGRATION_DIR_NAME, 'migration.sql');
const pinStateChangedMigration = fs.existsSync(pinStateChangedMigrationPath)
  ? fs.readFileSync(pinStateChangedMigrationPath, 'utf8')
  : '';

// Diperbarui Fase 2 loyalty auto-apply (2026-12-22): migrasi integritas ledger terbaru.
const LOYALTY_INTEGRITY_MIGRATION_DIR_NAME = '20261222120000_loyalty_auto_apply_integrity';
// Diperbarui Fase 3 (2026-12-22): migrasi birth_date_source anak.
const CHILD_BIRTH_DATE_SOURCE_MIGRATION_DIR_NAME = '20261222121000_child_birth_date_source';
const childBirthDateSourceMigrationPath = path.join(root, 'prisma/migrations', CHILD_BIRTH_DATE_SOURCE_MIGRATION_DIR_NAME, 'migration.sql');
const childBirthDateSourceMigration = fs.existsSync(childBirthDateSourceMigrationPath)
  ? fs.readFileSync(childBirthDateSourceMigrationPath, 'utf8')
  : '';
const loyaltyIntegrityMigrationPath = path.join(root, 'prisma/migrations', LOYALTY_INTEGRITY_MIGRATION_DIR_NAME, 'migration.sql');
const loyaltyIntegrityMigration = fs.existsSync(loyaltyIntegrityMigrationPath)
  ? fs.readFileSync(loyaltyIntegrityMigrationPath, 'utf8')
  : '';

// Diperbarui Fase 6 (2026-12-23): partial unique index slot loyalty (anti race klaim ganda).
const LOYALTY_SLOT_MIGRATION_DIR_NAME = '20261223120000_loyalty_slot_unique_index';
const loyaltySlotMigrationPath = path.join(root, 'prisma/migrations', LOYALTY_SLOT_MIGRATION_DIR_NAME, 'migration.sql');
const loyaltySlotMigration = fs.existsSync(loyaltySlotMigrationPath)
  ? fs.readFileSync(loyaltySlotMigrationPath, 'utf8')
  : '';

// Diperbarui Fase 1 label-sync LID-aware (2026-12-24): flag opt-in sync label WA + peta LID.
const LABEL_SYNC_LID_AWARE_MIGRATION_DIR_NAME = '20261224120000_label_sync_lid_aware';
const labelSyncLidAwareMigrationPath = path.join(root, 'prisma/migrations', LABEL_SYNC_LID_AWARE_MIGRATION_DIR_NAME, 'migration.sql');
const labelSyncLidAwareMigration = fs.existsSync(labelSyncLidAwareMigrationPath)
  ? fs.readFileSync(labelSyncLidAwareMigrationPath, 'utf8')
  : '';

// Diperbarui Fase 1 payment_verified_at (2026-12-29): SSOT verifikasi kasir reservasi (additive).
const NEW_LATEST_MIGRATION_DIR_NAME = '20261229090000_add_payment_verified_at';
const paymentVerifiedAtMigrationPath = path.join(root, 'prisma/migrations', NEW_LATEST_MIGRATION_DIR_NAME, 'migration.sql');
const paymentVerifiedAtMigration = fs.existsSync(paymentVerifiedAtMigrationPath)
  ? fs.readFileSync(paymentVerifiedAtMigrationPath, 'utf8')
  : '';

// Diperbarui 2026-12-30: default ON sinkronisasi Pin & Favorites (permintaan user).
const DEFAULT_SYNC_FLAGS_MIGRATION_DIR_NAME = '20261230120000_default_sync_pin_favorites_on';
const defaultSyncFlagsMigrationPath = path.join(root, 'prisma/migrations', DEFAULT_SYNC_FLAGS_MIGRATION_DIR_NAME, 'migration.sql');
const defaultSyncFlagsMigration = fs.existsSync(defaultSyncFlagsMigrationPath)
  ? fs.readFileSync(defaultSyncFlagsMigrationPath, 'utf8')
  : '';

const PIN_SYNC_MIGRATION_DIR_NAME = '20261214110000_add_tenant_sync_pin_whatsapp';
const pinSyncMigrationPath = path.join(root, 'prisma/migrations', PIN_SYNC_MIGRATION_DIR_NAME, 'migration.sql');
const pinSyncMigration = fs.existsSync(pinSyncMigrationPath)
  ? fs.readFileSync(pinSyncMigrationPath, 'utf8')
  : '';

const REQUIRED_COLUMNS = [
  'is_pinned',
  'pinned_at',
  'is_manual_unread',
  'last_customer_message_at',
];

describe('Migrasi kolom pin percakapan (P0)', () => {
  it('schema mendeklarasikan seluruh kolom yang dipakai runtime', () => {
    for (const col of REQUIRED_COLUMNS) {
      expect(conversationModel, `schema.prisma kehilangan kolom ${col}`).toMatch(
        new RegExp(`\\b${col}\\b`)
      );
    }
    expect(conversationModel).toContain('@@index([tenant_id, is_pinned, last_message_at])');
  });

  it('migrasi menambah empat kolom secara idempoten (ADD COLUMN IF NOT EXISTS)', () => {
    expect(migration, `migrasi belum ada: ${MIGRATION_DIR_NAME}`).not.toBe('');
    for (const col of REQUIRED_COLUMNS) {
      expect(migration).toMatch(
        new RegExp(`ADD COLUMN IF NOT EXISTS "${col}"`, 'i')
      );
    }
  });

  it('migrasi membuat index pin dengan nama default Prisma', () => {
    expect(migration).toMatch(
      /CREATE INDEX IF NOT EXISTS "conversations_tenant_id_is_pinned_last_message_at_idx"\s+ON "conversations"\("tenant_id", "is_pinned", "last_message_at"\)/i
    );
  });

  it('folder migrasi terbaru terdaftar di tripwire (urutan deploy monoton)', () => {
    const migrationRoot = path.join(root, 'prisma/migrations');
    const dirs = fs
      .readdirSync(migrationRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    const last = dirs[dirs.length - 1];

    expect(
      last,
      `Migrasi baru "${last}" ditemukan. Perbarui konstanta migrasi terbaru di test ini ` +
        `dan tambahkan assertion DDL-nya — jangan hanya menghapus assertion.`
    ).toBe(DEFAULT_SYNC_FLAGS_MIGRATION_DIR_NAME);

    // Migrasi pin kolom percakapan tetap ada dan mendahului migrasi terbaru.
    expect(dirs).toContain(MIGRATION_DIR_NAME);
    expect(MIGRATION_DIR_NAME < DEFAULT_SYNC_FLAGS_MIGRATION_DIR_NAME).toBe(true);
    // Migrasi loyalty slot juga harus mendahului migrasi terbaru.
    expect(dirs).toContain(LOYALTY_SLOT_MIGRATION_DIR_NAME);
    expect(LOYALTY_SLOT_MIGRATION_DIR_NAME < DEFAULT_SYNC_FLAGS_MIGRATION_DIR_NAME).toBe(true);
    // Migrasi payment_verified_at tetap terdaftar dan mendahului migrasi terbaru.
    expect(dirs).toContain(NEW_LATEST_MIGRATION_DIR_NAME);
    expect(NEW_LATEST_MIGRATION_DIR_NAME < DEFAULT_SYNC_FLAGS_MIGRATION_DIR_NAME).toBe(true);
  });
});

describe('Migrasi flag sinkronisasi pin WhatsApp (tenant, #387)', () => {
  it('menambah kolom boolean default false secara idempoten', () => {
    expect(pinSyncMigration, `migrasi belum ada: ${PIN_SYNC_MIGRATION_DIR_NAME}`).not.toBe('');
    expect(pinSyncMigration).toMatch(
      /ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "sync_pin_to_whatsapp" BOOLEAN NOT NULL DEFAULT false/i
    );
  });

  it('schema.prisma mendeklarasikan flag tersebut dengan default true (default ON 2026-12-30)', () => {
    expect(schema).toMatch(/sync_pin_to_whatsapp\s+Boolean\s+@default\(true\)/);
  });
});

describe('Migrasi kontrol outage follow-up (#388, Phase 2)', () => {
  it('menambah kolom retry follow_ups', () => {
    expect(latestMigration, `migrasi belum ada: ${OUTAGE_MIGRATION_DIR_NAME}`).not.toBe('');
    for (const col of ['attempts', 'last_attempt_at', 'last_error_class', 'last_error_code', 'next_retry_at']) {
      expect(latestMigration, `migrasi kehilangan kolom follow_ups ${col}`).toMatch(new RegExp(`ADD COLUMN\\s+"${col}"`, 'i'));
    }
    expect(latestMigration).toMatch(
      /CREATE INDEX "follow_ups_tenant_id_status_next_retry_at_idx"\s+ON "follow_ups"\("tenant_id", "status", "next_retry_at"\)/i
    );
  });

  it('membuat tabel whatsapp_provider_health dengan dedupe alert dan unique tenant+provider', () => {
    expect(latestMigration).toMatch(/CREATE TABLE "whatsapp_provider_health"/i);
    expect(latestMigration).toMatch(/"last_alerted_at" TIMESTAMP\(3\)/i);
    expect(latestMigration).toMatch(
      /CREATE UNIQUE INDEX "whatsapp_provider_health_tenant_id_provider_key"\s+ON "whatsapp_provider_health"\("tenant_id", "provider"\)/i
    );
    expect(schema).toMatch(/model WhatsappProviderHealth \{[\s\S]*?last_alerted_at\s+DateTime\?/);
  });
});

describe('Migrasi integritas loyalty auto-apply (Fase 2, 2026-12-22)', () => {
  it('menambah kolom pre_loyalty_discount_amount + counts_for_loyalty secara aditif', () => {
    expect(loyaltyIntegrityMigration, `migrasi belum ada: ${LOYALTY_INTEGRITY_MIGRATION_DIR_NAME}`).not.toBe('');
    expect(loyaltyIntegrityMigration).toMatch(
      /ALTER TABLE reservations ADD COLUMN IF NOT EXISTS pre_loyalty_discount_amount INTEGER/i
    );
    expect(loyaltyIntegrityMigration).toMatch(
      /ALTER TABLE reservations ADD COLUMN IF NOT EXISTS counts_for_loyalty BOOLEAN NOT NULL DEFAULT true/i
    );
  });

  it('schema.prisma mendeklarasikan kedua kolom pada model Reservation', () => {
    const reservationModel = schema.match(/model Reservation \{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(reservationModel).toMatch(/\bpre_loyalty_discount_amount\s+Int\?/);
    expect(reservationModel).toMatch(/\bcounts_for_loyalty\s+Boolean\s+@default\(true\)/);
  });
});

describe('Migrasi birth_date_source anak (Fase 3, 2026-12-22)', () => {
  it('menambah kolom birth_date_source TEXT secara idempoten (tanpa backfill)', () => {
    expect(childBirthDateSourceMigration, `migrasi belum ada: ${CHILD_BIRTH_DATE_SOURCE_MIGRATION_DIR_NAME}`).not.toBe('');
    expect(childBirthDateSourceMigration).toMatch(
      /ALTER TABLE "children" ADD COLUMN IF NOT EXISTS "birth_date_source" TEXT/i
    );
    expect(childBirthDateSourceMigration).not.toMatch(/UPDATE\s+"?children/i);
  });

  it('schema.prisma mendeklarasikan birth_date_source pada model Child', () => {
    const childModel = schema.match(/model Child \{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(childModel).toMatch(/\bbirth_date_source\s+String\?/);
  });
});

describe('Migrasi pin_state_changed_at percakapan (pin-reverse-sync Fase 1)', () => {
  it('menambah kolom pin_state_changed_at secara idempoten dan terdaftar di schema', () => {
    expect(pinStateChangedMigration, `migrasi belum ada: ${LATEST_MIGRATION_DIR_NAME}`).not.toBe('');
    expect(pinStateChangedMigration).toMatch(
      /ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "pin_state_changed_at" TIMESTAMP\(3\)/i
    );
    expect(conversationModel).toMatch(/\bpin_state_changed_at\s+DateTime\?/);
  });
});

describe('Migrasi partial unique index slot loyalty (Fase 6, 2026-12-23)', () => {
  it('membuat partial unique index slot aktif (PENDING/CONFIRMED, reservation_id NOT NULL) secara idempoten', () => {
    expect(loyaltySlotMigration, `migrasi belum ada: ${LOYALTY_SLOT_MIGRATION_DIR_NAME}`).not.toBe('');
    expect(loyaltySlotMigration).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS\s+"?loyalty_redemptions_active_slot_uidx"?/i);
    expect(loyaltySlotMigration).toMatch(/ON\s+"?loyalty_redemptions"?\s*\(\s*"?tenant_id"?\s*,\s*"?customer_id"?\s*,\s*"?cycle_number"?\s*,\s*"?treatment_number"?\s*\)/i);
    expect(loyaltySlotMigration).toMatch(/WHERE\s+"?status"?\s+IN\s*\(\s*'PENDING'\s*,\s*'CONFIRMED'\s*\)\s+AND\s+"?reservation_id"?\s+IS\s+NOT\s+NULL/i);
  });
});

describe('Migrasi label-sync LID-aware (Fase 1, 2026-12-24)', () => {
  it('menambah flag opt-in tenant sync_labels_to_whatsapp (default false, aditif) secara idempoten', () => {
    expect(labelSyncLidAwareMigration, `migrasi belum ada: ${LABEL_SYNC_LID_AWARE_MIGRATION_DIR_NAME}`).not.toBe('');
    expect(labelSyncLidAwareMigration).toMatch(
      /ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "sync_labels_to_whatsapp" BOOLEAN NOT NULL DEFAULT false/i
    );
  });

  it('menambah pemetaan waha_label_id pada labels + unique index per tenant', () => {
    expect(labelSyncLidAwareMigration).toMatch(
      /ALTER TABLE "labels" ADD COLUMN IF NOT EXISTS "waha_label_id" TEXT/i
    );
    expect(labelSyncLidAwareMigration).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS "labels_tenant_id_waha_label_id_key"\s+ON "labels"\("tenant_id", "waha_label_id"\)/i
    );
  });

  it('membuat tabel whatsapp_lid_map dengan unique (tenant_id,lid) dan index (tenant_id,phone)', () => {
    expect(labelSyncLidAwareMigration).toMatch(/CREATE TABLE IF NOT EXISTS "whatsapp_lid_map"/i);
    expect(labelSyncLidAwareMigration).toMatch(/"lid" TEXT NOT NULL/i);
    expect(labelSyncLidAwareMigration).toMatch(/"phone" TEXT NOT NULL/i);
    expect(labelSyncLidAwareMigration).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_lid_map_tenant_id_lid_key"\s+ON "whatsapp_lid_map"\("tenant_id", "lid"\)/i
    );
    expect(labelSyncLidAwareMigration).toMatch(
      /CREATE INDEX IF NOT EXISTS "whatsapp_lid_map_tenant_id_phone_idx"\s+ON "whatsapp_lid_map"\("tenant_id", "phone"\)/i
    );
  });

  it('schema.prisma mendeklarasikan kolom/ tabel label-sync LID-aware', () => {
    expect(schema).toMatch(/sync_labels_to_whatsapp\s+Boolean\s+@default\(false\)/);
    const labelModel = schema.match(/model Label \{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(labelModel).toMatch(/\bwaha_label_id\s+String\?/);
    expect(schema).toMatch(/model WhatsappLidMap \{[\s\S]*?\n\}/);
  });
});

describe('Migrasi default ON sinkronisasi Pin & Favorites (2026-12-30)', () => {
  it('mengubah default kolom pin & favorites menjadi true secara idempoten', () => {
    expect(defaultSyncFlagsMigration, `migrasi belum ada: ${DEFAULT_SYNC_FLAGS_MIGRATION_DIR_NAME}`).not.toBe('');
    expect(defaultSyncFlagsMigration).toMatch(
      /ALTER TABLE "tenants" ALTER COLUMN "sync_pin_to_whatsapp" SET DEFAULT true/i
    );
    expect(defaultSyncFlagsMigration).toMatch(
      /ALTER TABLE "tenants" ALTER COLUMN "sync_favorites_to_whatsapp" SET DEFAULT true/i
    );
  });

  it('mem-backfill tenant yang masih false menjadi true (idempoten), tanpa menyentuh sync_labels_to_whatsapp', () => {
    expect(defaultSyncFlagsMigration).toMatch(
      /UPDATE "tenants" SET "sync_pin_to_whatsapp" = true WHERE "sync_pin_to_whatsapp" = false/i
    );
    expect(defaultSyncFlagsMigration).toMatch(
      /UPDATE "tenants" SET "sync_favorites_to_whatsapp" = true WHERE "sync_favorites_to_whatsapp" = false/i
    );
    expect(defaultSyncFlagsMigration).not.toMatch(/(ALTER|UPDATE)[^\n]*sync_labels_to_whatsapp/i);
    // Migrasi awal tetap menyimpan default false (historis).
    expect(pinSyncMigration).toMatch(/"sync_pin_to_whatsapp" BOOLEAN NOT NULL DEFAULT false/i);
  });

  it('schema.prisma mendeklarasikan default true untuk pin & favorites, label sync tetap false', () => {
    expect(schema).toMatch(/sync_pin_to_whatsapp\s+Boolean\s+@default\(true\)/);
    expect(schema).toMatch(/sync_favorites_to_whatsapp\s+Boolean\s+@default\(true\)/);
    expect(schema).toMatch(/sync_labels_to_whatsapp\s+Boolean\s+@default\(false\)/);
  });
});

describe('Migrasi payment_verified_at reservasi (Fase 1, 2026-12-29)', () => {
  it('menambah kolom payment_verified_at nullable secara aditif', () => {
    expect(paymentVerifiedAtMigration, `migrasi belum ada: ${NEW_LATEST_MIGRATION_DIR_NAME}`).not.toBe('');
    expect(paymentVerifiedAtMigration).toMatch(
      /ALTER TABLE "reservations"\s+ADD COLUMN "payment_verified_at" TIMESTAMP\(3\);/i
    );
  });

  it('schema.prisma mendeklarasikan payment_verified_at nullable di Reservation', () => {
    const reservationModel = schema.match(/model Reservation \{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(reservationModel).toMatch(/\bpayment_verified_at\s+DateTime\?/);
  });
});
