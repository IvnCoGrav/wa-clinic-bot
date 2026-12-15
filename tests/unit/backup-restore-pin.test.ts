import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backupService } from '../../src/services/backup.service';
import { prisma } from '../../src/db/client';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';

/**
 * Audit Pin Percakapan (2026-12-14) — Fase 3.
 *
 * Restore backup menyimpan `pinned_at` hanya di cabang `create`. Saat baris
 * percakapan sudah ada (kasus normal: restore ke DB yang hidup), cabang
 * `update` tidak pernah menulis `pinned_at` sehingga:
 *   - pin lama yang sudah di-unpin di backup tetap tampak "disematkan" dengan
 *     timestamp basi, dan
 *   - urutan "terakhir disematkan" memakai waktu yang salah.
 *
 * Tes ini tidak butuh DB: dump JSON dibaca langsung dari file, seluruh upsert
 * di-mock.
 */
describe('Restore backup — status sematan percakapan', () => {
  const tempFiles: string[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    for (const f of tempFiles) {
      if (fs.existsSync(f)) {
        try { fs.unlinkSync(f); } catch {}
      }
    }
    tempFiles.length = 0;
  });

  const writeDump = (conversation: Record<string, any>) => {
    const file = path.join(
      os.tmpdir(),
      `backup-pin-${Date.now()}-${Math.random().toString(36).slice(2)}.json`
    );
    fs.writeFileSync(
      file,
      JSON.stringify({
        meta: { format: 'JSON_GZIP_ENCRYPTED_V2', schemaVersion: '2.1', tenantId: DEFAULT_TENANT_ID },
        tables: { conversations: [conversation] },
      }),
      'utf8'
    );
    tempFiles.push(file);
    return file;
  };

  const baseConversation = {
    id: 'conv-restore-1',
    tenant_id: DEFAULT_TENANT_ID,
    customer_id: 'cust-restore-1',
    current_state: 'INITIAL',
    last_message_at: '2026-12-14T01:00:00.000Z',
  };

  it('baris percakapan yang sudah ada ikut menyimpan pinned_at dari backup', async () => {
    const pinnedAt = '2026-12-13T09:30:00.000Z';
    const file = writeDump({ ...baseConversation, is_pinned: true, pinned_at: pinnedAt });

    const upsert = vi.fn().mockResolvedValue({ id: baseConversation.id });
    (prisma.conversation as any).upsert = upsert;
    vi.mocked(prisma.auditLog.create).mockRejectedValue(new Error('Database offline'));

    const result = await backupService.restoreDatabaseFromDump(file, DEFAULT_TENANT_ID, { force: true });

    expect(result.success).toBe(true);
    expect(upsert).toHaveBeenCalledTimes(1);
    const args = upsert.mock.calls[0][0] as any;
    expect(args.update.is_pinned).toBe(true);
    expect(args.update.pinned_at).toBeInstanceOf(Date);
    expect(args.update.pinned_at.toISOString()).toBe(pinnedAt);
  });

  it('ADVERSARIAL: unpin di backup (pinned_at null) memadamkan timestamp lama di DB', async () => {
    const file = writeDump({ ...baseConversation, is_pinned: false, pinned_at: null });

    const upsert = vi.fn().mockResolvedValue({ id: baseConversation.id });
    (prisma.conversation as any).upsert = upsert;
    vi.mocked(prisma.auditLog.create).mockRejectedValue(new Error('Database offline'));

    await backupService.restoreDatabaseFromDump(file, DEFAULT_TENANT_ID, { force: true });

    const args = upsert.mock.calls[0][0] as any;
    expect(args.update.is_pinned).toBe(false);
    // Wajib `null` eksplisit — `undefined` membuat Prisma tidak menyentuh kolom,
    // sehingga timestamp pin lama tetap hidup setelah restore.
    expect(args.update.pinned_at).toBeNull();
  });
});
