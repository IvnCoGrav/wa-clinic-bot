import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  APPLY_CONFIRM_TOKEN,
  assertApplyArgs,
  buildAllowlistRowHash,
  classifyRow,
  hasProofEvidence,
  isTargetRow,
  loadAllowlist,
  main,
  parseArgs,
} from '../../scripts/audit-legacy-payment-anomalies.mjs';

function baseRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'res-1',
    tenant_id: 'default-tenant',
    created_at: '2026-12-27T12:45:06.199Z',
    booking_date: '2026-12-29T02:30:00.000Z',
    status: 'confirmed',
    purchase_occurred_at: '2026-12-27T12:45:06.199Z',
    payment_verified_at: null,
    payment_method: null,
    proof_url: null,
    receipt_reference: null,
    receipt_amount: null,
    purchase_review_status: 'approved',
    purchase_event_sent_at: '2026-12-28T00:00:47.109Z',
    ...overrides,
  };
}

function makePrisma(opts: {
  rows?: any[];
  auditLogs?: any[];
  updateManyCount?: number;
}) {
  const rows = opts.rows ?? [baseRow()];
  const auditLogs = opts.auditLogs ?? [];
  const calls = {
    updateMany: [] as any[],
    auditCreate: [] as any[],
    reservationFindMany: 0,
    auditFindMany: 0,
  };
  const prisma: any = {
    reservation: {
      findMany: vi.fn(async () => {
        calls.reservationFindMany += 1;
        return rows;
      }),
      updateMany: vi.fn(async (args: any) => {
        calls.updateMany.push(args);
        return { count: opts.updateManyCount ?? 1 };
      }),
    },
    auditLog: {
      findMany: vi.fn(async () => {
        calls.auditFindMany += 1;
        return auditLogs;
      }),
      create: vi.fn(async (args: any) => {
        calls.auditCreate.push(args);
        return { id: 'al-1' };
      }),
    },
    $transaction: vi.fn(async (fn: any) => fn(prisma)),
    $disconnect: vi.fn(async () => {}),
  };
  return { prisma, calls };
}

describe('audit-legacy-payment-anomalies.mjs (script guard)', () => {
  it('mode default dry-run: tidak ada mutasi DB', async () => {
    const { prisma, calls } = makePrisma({ rows: [baseRow()] });
    const logger = { log: vi.fn(), error: vi.fn() };

    const result = await main(['--tenant=default-tenant'], { prisma, logger });

    expect((result as any).payload.mode).toBe('dry-run');
    expect(calls.reservationFindMany).toBe(1);
    expect(calls.updateMany.length).toBe(0);
    expect(calls.auditCreate.length).toBe(0);
  });

  it('tolak --apply tanpa confirm/backup-ref/allow-file', () => {
    expect(() => assertApplyArgs({ confirm: 'SALAH', backupRef: 'x.json', allowFile: 'a.json' })).toThrow(/REFUSED/);
    expect(() => assertApplyArgs({ confirm: APPLY_CONFIRM_TOKEN, backupRef: '', allowFile: 'a.json' })).toThrow(/backup-ref/);
    expect(() => assertApplyArgs({ confirm: APPLY_CONFIRM_TOKEN, backupRef: 'x.json', allowFile: '' })).toThrow(/allow-file/);
  });

  it('parseArgs membaca flag penting', () => {
    const args = parseArgs(['--apply', '--tenant=t1', '--confirm=TOKEN', '--backup-ref=b.json', '--allow-file=a.json', '--out=docs/audit']);
    expect(args.apply).toBe(true);
    expect(args.tenant).toBe('t1');
    expect(args.confirm).toBe('TOKEN');
    expect(args.backupRef).toBe('b.json');
    expect(args.allowFile).toBe('a.json');
    expect(args.out).toBe('docs/audit');
  });

  it('validasi allowlist: tenant mismatch dan row invalid ditolak', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'legacy-allow-'));
    try {
      const bad = path.join(dir, 'bad.json');
      await writeFile(bad, JSON.stringify({ tenantId: 't1', rows: [{ reservationId: 'r1', decision: 'VERIFIED' }] }));
      await expect(loadAllowlist(bad)).rejects.toThrow(/paymentMethod/);

      const mismatch = path.join(dir, 'mismatch.json');
      await writeFile(mismatch, JSON.stringify({ tenantId: 'tenant-lain', rows: [{ reservationId: 'r1', decision: 'UNPAID' }] }));
      const { prisma } = makePrisma({ rows: [baseRow({ id: 'r1' })] });
      await expect(
        main(['--apply', '--tenant=default-tenant', `--confirm=${APPLY_CONFIRM_TOKEN}`, '--backup-ref=' + path.join(dir, 'backup.json'), '--allow-file=' + mismatch], { prisma, logger: { log: vi.fn(), error: vi.fn() } }),
      ).rejects.toThrow(/tenant allowlist/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('apply VERIFIED butuh paymentMethod dan UNPAID ditolak bila proof/bukti kasir', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'legacy-apply-'));
    try {
      const allowVerified = path.join(dir, 'allow-verified.json');
      await writeFile(allowVerified, JSON.stringify({ tenantId: 'default-tenant', rows: [{ reservationId: 'res-1', decision: 'VERIFIED', paymentMethod: 'CASH', paidAt: '2026-12-29T05:00:00.000Z' }] }));
      const backup1 = path.join(dir, 'backup1.json');
      const { prisma: p1, calls: c1 } = makePrisma({ rows: [baseRow()], auditLogs: [{ target_id: 'res-1', action: 'STAFF_RECORD_PAYMENT', payload: { payment_method: 'CASH' } }] });
      const res1: any = await main(['--apply', '--tenant=default-tenant', `--confirm=${APPLY_CONFIRM_TOKEN}`, `--backup-ref=${backup1}`, `--allow-file=${allowVerified}`], { prisma: p1, logger: { log: vi.fn(), error: vi.fn() } });
      expect(res1.results[0].status).toBe('APPLIED');
      expect(res1.results.filter((r: any) => r.status === 'APPLIED').length).toBe(1);
      expect(c1.updateMany[0].data.payment_verified_at).toBeInstanceOf(Date);
      expect(c1.updateMany[0].data.payment_method).toBe('CASH');
      expect(c1.updateMany[0].where.payment_verified_at).toBeNull();

      const allowUnpaid = path.join(dir, 'allow-unpaid.json');
      await writeFile(allowUnpaid, JSON.stringify({ tenantId: 'default-tenant', rows: [{ reservationId: 'res-2', decision: 'UNPAID' }] }));
      const backup2 = path.join(dir, 'backup2.json');
      const { prisma: p2, calls: c2 } = makePrisma({ rows: [baseRow({ id: 'res-2', proof_url: 'https://example.com/bukti.jpg' })], auditLogs: [] });
      const res2: any = await main(['--apply', '--tenant=default-tenant', `--confirm=${APPLY_CONFIRM_TOKEN}`, `--backup-ref=${backup2}`, `--allow-file=${allowUnpaid}`], { prisma: p2, logger: { log: vi.fn(), error: vi.fn() } });
      expect(res2.summary.rejected).toBe(1);
      expect(res2.results[0].reason).toMatch(/bukti pembayaran/);
      expect(c2.updateMany.length).toBe(0);

      const allowUnpaid2 = path.join(dir, 'allow-unpaid2.json');
      await writeFile(allowUnpaid2, JSON.stringify({ tenantId: 'default-tenant', rows: [{ reservationId: 'res-3', decision: 'UNPAID' }] }));
      const backup3 = path.join(dir, 'backup3.json');
      const { prisma: p3, calls: c3 } = makePrisma({ rows: [baseRow({ id: 'res-3' })], auditLogs: [{ target_id: 'res-3', action: 'ADMIN_VERIFY_PAYMENT', payload: { method: 'TRANSFER' } }] });
      const res3: any = await main(['--apply', '--tenant=default-tenant', `--confirm=${APPLY_CONFIRM_TOKEN}`, `--backup-ref=${backup3}`, `--allow-file=${allowUnpaid2}`], { prisma: p3, logger: { log: vi.fn(), error: vi.fn() } });
      expect(res3.summary.rejected).toBe(1);
      expect(res3.results[0].reason).toMatch(/bukti kasir/);
      expect(c3.updateMany.length).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('idempoten: baris sudah verified (tidak di target) menghasilkan REJECTED aman tanpa mutasi', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'legacy-idem-'));
    try {
      const allow = path.join(dir, 'allow.json');
      await writeFile(allow, JSON.stringify({ tenantId: 'default-tenant', rows: [{ reservationId: 'res-v', decision: 'VERIFIED', paymentMethod: 'CASH' }] }));
      const backup = path.join(dir, 'backup.json');
      const { prisma, calls } = makePrisma({ rows: [], auditLogs: [] });
      const res: any = await main(['--apply', '--tenant=default-tenant', `--confirm=${APPLY_CONFIRM_TOKEN}`, `--backup-ref=${backup}`, `--allow-file=${allow}`], { prisma, logger: { log: vi.fn(), error: vi.fn() } });
      expect(res.summary.applied).toBe(0);
      expect(res.results[0].status).toBe('REJECTED');
      expect(calls.updateMany.length).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rollback butuh konfirmasi & memulihkan nilai dari backup', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'legacy-rb-'));
    try {
      const backup = path.join(dir, 'backup.json');
      await writeFile(backup, JSON.stringify({
        kind: 'legacy-payment-audit-backup',
        tenantId: 'default-tenant',
        rows: [{ id: 'res-1', purchase_occurred_at: '2026-12-27T12:45:06.199Z', payment_verified_at: null, payment_method: null }],
      }));

      const { prisma: pNo, calls: cNo } = makePrisma({});
      await expect(main(['--rollback-from=' + backup, '--confirm=SALAH'], { prisma: pNo, logger: { log: vi.fn(), error: vi.fn() } })).rejects.toThrow(/confirm/);
      expect(cNo.updateMany.length).toBe(0);

      const { prisma, calls } = makePrisma({});
      const res: any = await main(['--rollback-from=' + backup, `--confirm=${APPLY_CONFIRM_TOKEN}`], { prisma, logger: { log: vi.fn(), error: vi.fn() } });
      expect(res.summary.applied).toBe(1);
      expect(calls.updateMany.length).toBe(1);
      expect(calls.updateMany[0].where).toEqual({ id: 'res-1', tenant_id: 'default-tenant' });
      expect(calls.updateMany[0].data.purchase_occurred_at.toISOString()).toBe('2026-12-27T12:45:06.199Z');
      expect(calls.updateMany[0].data.payment_verified_at).toBeNull();
      expect(calls.auditCreate[0].data.action).toBe('LEGACY_PAYMENT_ROLLBACK');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('helper hasProofEvidence mengenali receipt_reference/receipt_amount', () => {
    expect(hasProofEvidence({ proof_url: null, receipt_reference: 'REF1', receipt_amount: null })).toBe(true);
    expect(hasProofEvidence({ proof_url: null, receipt_reference: null, receipt_amount: 50000 })).toBe(true);
    expect(hasProofEvidence({ proof_url: null, receipt_reference: null, receipt_amount: 0 })).toBe(false);
  });

  it('isTargetRow/classifyRow tetap konsisten (bukti tanpa purchase_occurred_at tetap target)', () => {
    const r = baseRow({ purchase_occurred_at: null, proof_url: 'https://x/y.jpg' });
    expect(isTargetRow(r)).toBe(true);
    const c = classifyRow(r, []);
    expect(c.classification).toBe('PROOF_PENDING_REVIEW');
  });
});
