import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import crypto from 'crypto';
import { prisma } from '../../src/db/client';
import { backupService } from '../../src/services/backup.service';
import { getBackupEncryptionKey, encryptBufferWithKey, decryptBufferWithKey } from '../../src/utils/encryption';

/**
 * Regresi format dump backup (insiden worker OOM 2026-12-01).
 * - V2 kompak: checksum dihitung ulang dengan serialisasi kompak + hash inkremental.
 * - V1 pretty-print: file lama WAJIB tetap bisa direstore (backward compatibility).
 * - Setiap perubahan 1 karakter pada payload WAJIB ditolak.
 */

const createdFiles: string[] = [];

function mockReadTables() {
  vi.spyOn(prisma.customer, 'findMany').mockResolvedValue([
    { id: 'c1', tenant_id: 'tenant-fmt', phone: '628111', name: 'Bunda Format' },
  ] as any);
  // Restore menulis lewat upsert; default mock DB offline akan membuat hasil
  // "Restore sebagian". Untuk menguji round-trip penuh, upsert harus sukses.
  vi.spyOn(prisma.customer, 'upsert').mockResolvedValue({ id: 'c1' } as any);
  vi.spyOn(prisma.child, 'upsert').mockResolvedValue({ id: 'ch1' } as any);
  vi.spyOn(prisma.clinicService, 'upsert').mockResolvedValue({ id: 'srv1' } as any);
  for (const model of [
    'child',
    'reservation',
    'reservationArchive',
    'clinicService',
    'deliveryTier',
    'staff',
    'tenantPersona',
    'tenantAiConfig',
    'knowledgeChunk',
    'conversation',
    'message',
  ] as const) {
    vi.spyOn((prisma as any)[model], 'findMany').mockResolvedValue([] as any);
  }
}

describe('Backup format V2 (kompak) & kompatibilitas V1', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockReadTables();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const file of createdFiles.splice(0)) {
      try {
        if (fs.existsSync(file)) fs.unlinkSync(file);
      } catch {}
    }
  });

  it('dump baru memakai format V2 kompak dan bisa dipulihkan (round-trip)', async () => {
    const dump = await backupService.createDatabaseDump('tenant-fmt');
    createdFiles.push(dump.filePath);

    const raw = fs.readFileSync(dump.filePath);
    const json = zlib.gunzipSync(decryptBufferWithKey(raw, getBackupEncryptionKey())).toString('utf-8');
    const parsed = JSON.parse(json);

    expect(parsed.meta.schemaVersion).toBe('2.1');
    expect(parsed.meta.format).toBe('JSON_GZIP_ENCRYPTED_V2');
    expect(parsed.meta.compactJson).toBe(true);
    expect(parsed.meta.tableCounts.customers).toBe(1);
    // Kompak: tidak ada indentasi pretty-print.
    expect(json).not.toContain('\n  "');

    const counts = backupService.getBackupFileCounts(dump.filePath);
    expect(counts?.customers).toBe(1);

    const restore = await backupService.restoreDatabaseFromDump(dump.filePath, 'tenant-fmt', {
      force: true,
    });
    expect(restore.success).toBe(true);
    expect(restore.tablesRestored).toBeGreaterThanOrEqual(1);
  });

  it('V2 yang dimodifikasi 1 karakter ditolak (checksum ketat)', async () => {
    const dump = await backupService.createDatabaseDump('tenant-fmt');
    createdFiles.push(dump.filePath);

    const raw = fs.readFileSync(dump.filePath);
    const key = getBackupEncryptionKey();
    const json = zlib.gunzipSync(decryptBufferWithKey(raw, key)).toString('utf-8');
    const tampered = json.replace('Bunda Format', 'Bunda FormatX');
    expect(tampered).not.toBe(json);

    const tamperedPath = path.join(os.tmpdir(), `backup_tampered_v2_${Date.now()}.json.gz`);
    createdFiles.push(tamperedPath);
    fs.writeFileSync(
      tamperedPath,
      encryptBufferWithKey(zlib.gzipSync(Buffer.from(tampered, 'utf-8')), key)
    );

    await expect(
      backupService.restoreDatabaseFromDump(tamperedPath, 'tenant-fmt', { force: true })
    ).rejects.toThrow(/checksum SHA-256 tidak cocok/);
  });

  it('file V1 (pretty-print) lama tetap lolos verifikasi & restore', async () => {
    const key = getBackupEncryptionKey();
    const metaBase: any = {
      schemaVersion: '2.0',
      exportedAt: new Date().toISOString(),
      tenantId: 'tenant-fmt',
      scope: 'tenant',
      tableCounts: { customers: 1 },
      format: 'JSON_GZIP_ENCRYPTED_V1',
    };
    const tables = {
      customers: [{ id: 'c-legacy', tenant_id: 'tenant-fmt', phone: '628222', name: 'Bunda Legacy' }],
    };

    // V1: checksum dihitung atas JSON pretty-print TANPA sha256, lalu sha256
    // ditambahkan paling akhir (urutan key ini yang direplikasi saat restore).
    const checksum = crypto
      .createHash('sha256')
      .update(JSON.stringify({ meta: metaBase, tables }, null, 2), 'utf8')
      .digest('hex');
    metaBase.sha256 = checksum;

    const legacyJson = JSON.stringify({ meta: metaBase, tables }, null, 2);
    const legacyPath = path.join(os.tmpdir(), `backup_legacy_v1_${Date.now()}.json.gz`);
    createdFiles.push(legacyPath);
    fs.writeFileSync(legacyPath, encryptBufferWithKey(zlib.gzipSync(Buffer.from(legacyJson, 'utf-8')), key));

    const counts = backupService.getBackupFileCounts(legacyPath);
    expect(counts?.customers).toBe(1);

    const restore = await backupService.restoreDatabaseFromDump(legacyPath, 'tenant-fmt', { force: true });
    expect(restore.success).toBe(true);
    expect(restore.tablesRestored).toBeGreaterThanOrEqual(1);
  });
});
