/**
 * Cleanup baris customer_labels yatim untuk label status Hold/Admin.
 *
 * Yatim = ada baris customer_labels untuk label Hold/Admin, tetapi boolean pasangan
 * di customers sudah false (is_hold_labeled/is_admin_labeled === false).
 *
 * Default: dry-run (tidak menulis DB). Pakai --apply untuk menghapus baris yatim.
 * Opsional: --tenant=<tenantId> untuk membatasi scope tenant.
 *
 * TIDAK menyentuh tabel `labels` dan TIDAK menyentuh label non-Hold/Admin (mis. Favorites).
 *
 * Contoh:
 *   npx tsx scripts/cleanup-orphan-customer-labels.ts
 *   npx tsx scripts/cleanup-orphan-customer-labels.ts --apply
 *   npx tsx scripts/cleanup-orphan-customer-labels.ts --tenant=default-tenant --apply
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { DEFAULT_TENANT_ID } from '../src/config/tenant';
import { classifyInternalLabelFlags } from '../src/domain/label-flags';

export type CleanupOrphanCustomerLabelsOptions = {
  apply?: boolean;
  tenantId?: string;
  prismaClient?: any;
};

export type OrphanSample = {
  customer_id: string;
  label_id: string;
  label_name: string;
  kind: 'hold' | 'admin';
  phone: string | null;
};

export type CleanupOrphanCustomerLabelsResult = {
  mode: 'dry-run' | 'apply';
  tenantId: string | null;
  statusLabels: number;
  scannedRows: number;
  orphanRows: number;
  deletedRows: number;
  samples: OrphanSample[];
};

type StatusKind = 'hold' | 'admin';

type LabelRow = { id: string; name: string; tenant_id?: string };

type CustomerLabelRow = {
  customer_id: string;
  label_id: string;
  customer?: {
    id?: string;
    tenant_id?: string;
    phone?: string | null;
    is_hold_labeled?: boolean | null;
    is_admin_labeled?: boolean | null;
  } | null;
  label?: { id?: string; name?: string | null } | null;
};

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function parseTenantArg(argv: string[]): string | undefined {
  for (const arg of argv) {
    if (arg.startsWith('--tenant=')) {
      const value = arg.slice('--tenant='.length).trim();
      return value || undefined;
    }
  }
  const idx = argv.indexOf('--tenant');
  if (idx >= 0) {
    const value = String(argv[idx + 1] || '').trim();
    return value || undefined;
  }
  return undefined;
}

export async function cleanupOrphanCustomerLabels(
  opts: CleanupOrphanCustomerLabelsOptions = {},
): Promise<CleanupOrphanCustomerLabelsResult> {
  const apply = opts.apply === true;
  const tenantId = opts.tenantId?.trim() || null;
  const prisma = opts.prismaClient ?? new PrismaClient();
  const ownPrisma = !opts.prismaClient;

  try {
    const labels: LabelRow[] = await prisma.label.findMany({
      where: tenantId ? { tenant_id: tenantId } : undefined,
      select: { id: true, name: true, tenant_id: true },
    });

    const kindByLabelId = new Map<string, StatusKind>();
    for (const label of labels) {
      const flags = classifyInternalLabelFlags(String(label.name || ''));
      if (flags.isHold) {
        kindByLabelId.set(label.id, 'hold');
      } else if (flags.isAdmin) {
        kindByLabelId.set(label.id, 'admin');
      }
      // Non-Hold/Admin (mis. Favorites, Pending Payment) sengaja diabaikan.
    }

    const statusLabelIds = Array.from(kindByLabelId.keys());
    const baseResult: CleanupOrphanCustomerLabelsResult = {
      mode: apply ? 'apply' : 'dry-run',
      tenantId,
      statusLabels: statusLabelIds.length,
      scannedRows: 0,
      orphanRows: 0,
      deletedRows: 0,
      samples: [],
    };

    if (statusLabelIds.length === 0) {
      return baseResult;
    }

    const rows: CustomerLabelRow[] = await prisma.customerLabel.findMany({
      where: {
        label_id: { in: statusLabelIds },
        ...(tenantId ? { customer: { tenant_id: tenantId } } : {}),
      },
      select: {
        customer_id: true,
        label_id: true,
        customer: {
          select: {
            id: true,
            tenant_id: true,
            phone: true,
            is_hold_labeled: true,
            is_admin_labeled: true,
          },
        },
        label: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    const orphans: OrphanSample[] = [];
    for (const row of rows) {
      const kind = kindByLabelId.get(row.label_id);
      if (!kind) continue;

      const customer = row.customer;
      const isOrphan = kind === 'hold'
        ? customer?.is_hold_labeled === false
        : customer?.is_admin_labeled === false;

      // Hanya === false yang dianggap orphan. null/undefined tidak dianggap false.
      if (!isOrphan) continue;

      orphans.push({
        customer_id: row.customer_id,
        label_id: row.label_id,
        label_name: String(row.label?.name || ''),
        kind,
        phone: customer?.phone ?? null,
      });
    }

    let deletedRows = 0;
    if (apply && orphans.length > 0) {
      for (const batch of chunkArray(orphans, 200)) {
        const res = await prisma.customerLabel.deleteMany({
          where: {
            OR: batch.map((o) => ({ customer_id: o.customer_id, label_id: o.label_id })),
          },
        });
        deletedRows += Number(res?.count ?? 0);
      }
    }

    return {
      mode: apply ? 'apply' : 'dry-run',
      tenantId,
      statusLabels: statusLabelIds.length,
      scannedRows: rows.length,
      orphanRows: orphans.length,
      deletedRows,
      samples: orphans.slice(0, 20),
    };
  } finally {
    if (ownPrisma && prisma && typeof prisma.$disconnect === 'function') {
      await prisma.$disconnect();
    }
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const tenantArg = parseTenantArg(argv);
  const tenantId = tenantArg || process.env.DEFAULT_TENANT_ID || DEFAULT_TENANT_ID;

  console.log(`[cleanup-orphan-customer-labels] mode=${apply ? 'apply' : 'dry-run'} tenant=${tenantId}`);

  const result = await cleanupOrphanCustomerLabels({
    apply,
    tenantId,
  });

  console.log(JSON.stringify(result, null, 2));
  console.log(
    `[cleanup-orphan-customer-labels] summary statusLabels=${result.statusLabels} scannedRows=${result.scannedRows} orphanRows=${result.orphanRows} deletedRows=${result.deletedRows} mode=${result.mode}`,
  );
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[cleanup-orphan-customer-labels] failed:', err?.message || err);
    process.exit(1);
  });
}
