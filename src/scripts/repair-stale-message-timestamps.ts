import { prisma } from '../db/client';
import { DEFAULT_TENANT_ID } from '../config/tenant';
import { parseProviderTimestamp } from '../services/ingress/inbound-guard.service';

/**
 * Skrip Backfill Timestamp Pesan Catch-Up & Drift `last_message_at` — IDEMPOTEN.
 *
 * Memulihkan `messages.created_at` yang bergeser ke waktu server saat reconnect/catch-up
 * dengan mengekstrak timestamp kirim asli WhatsApp dari `messages.payload_raw`,
 * memperbaiki `read_at` yang ikut terisi otomatis oleh `isHistorical: true` bila
 * memang belum dibalas, serta menyelaraskan `conversations.last_message_at` ke
 * `MAX(messages.created_at)` dan `last_customer_message_at` ke `MAX(inbound.created_at)`.
 *
 * Penggunaan (lokal / container produksi):
 *   npx tsx scripts/repair-stale-message-timestamps.ts [--tenant=<id>] [--since-hours=<n>|--all] [--threshold-sec=<n>] [--apply]
 *   node dist/scripts/repair-stale-message-timestamps.js [--tenant=<id>] [--since-hours=<n>|--all] [--threshold-sec=<n>] [--apply]
 *
 * Default tanpa `--apply` adalah `--dry-run` (read-only, tanpa tulisan DB).
 */

const MIN_VALID_DATE_MS = Date.UTC(2020, 0, 1);
const AUTO_READ_EQUALITY_TOLERANCE_MS = 5000;
const UNREAD_WINDOW_MS = 24 * 60 * 60 * 1000;

function parseArg(name: string, fallback: string): string {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length).trim() || fallback : fallback;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

/**
 * Ekstrak timestamp asli provider (WAHA/WABA) dari `payload_raw` secara murni.
 */
export function extractProviderTimestampFromPayloadRaw(payloadRaw: unknown): Date | undefined {
  if (!payloadRaw || typeof payloadRaw !== 'object') return undefined;
  const p = payloadRaw as Record<string, any>;
  const candidates = [
    p.timestamp,
    p.t,
    p._data?.t,
    p._data?.timestamp,
    p.messageTimestamp,
    p.entry?.[0]?.changes?.[0]?.value?.messages?.[0]?.timestamp,
  ];
  for (const cand of candidates) {
    const parsed = parseProviderTimestamp(cand);
    if (parsed && parsed.getTime() >= MIN_VALID_DATE_MS && parsed.getTime() <= Date.now() + 5 * 60_000) {
      return parsed;
    }
  }
  return undefined;
}

function fmtWib(d: Date): string {
  return new Date(d.getTime() + 7 * 3600_000).toISOString().replace('T', ' ').slice(0, 19) + ' WIB';
}

export interface TimestampRepairCandidate {
  id: string;
  conversationId: string;
  direction: string;
  oldCreatedAt: Date;
  newCreatedAt: Date;
  oldReadAt: Date | null;
  newReadAt: Date | null | undefined;
  contentPreview: string;
  diffSeconds: number;
}

export async function runRepairStaleMessageTimestampsCli(): Promise<void> {
  const tenantId = parseArg('tenant', process.env.DEFAULT_TENANT_ID || DEFAULT_TENANT_ID);
  const apply = hasFlag('apply');
  const scanAll = hasFlag('all');
  const sinceHours = Math.max(1, parseInt(parseArg('since-hours', '168'), 10) || 168);
  const thresholdSec = Math.max(5, parseInt(parseArg('threshold-sec', '60'), 10) || 60);
  const thresholdMs = thresholdSec * 1000;

  const sinceDate = scanAll ? undefined : new Date(Date.now() - sinceHours * 3600_000);
  console.log(
    `🔍 [REPAIR STALE TIMESTAMPS] Tenant=${tenantId} | mode=${apply ? 'APPLY' : 'DRY-RUN'} | window=${scanAll ? 'ALL' : `${sinceHours}h`} | threshold=${thresholdSec}s`
  );

  let rows: Array<{
    id: string;
    conversation_id: string;
    direction: string;
    content: string;
    created_at: Date;
    read_at: Date | null;
    payload_raw: any;
  }> = [];

  try {
    rows = await prisma.message.findMany({
      where: {
        tenant_id: tenantId,
        ...(sinceDate ? { created_at: { gte: sinceDate } } : {}),
        payload_raw: { not: null as any },
      },
      select: {
        id: true,
        conversation_id: true,
        direction: true,
        content: true,
        created_at: true,
        read_at: true,
        payload_raw: true,
      },
      orderBy: { created_at: 'desc' },
    });
  } catch (err: any) {
    console.error(`❌ Database offline/tidak terjangkau: ${err?.message || err}`);
    process.exit(2);
  }

  const candidates: TimestampRepairCandidate[] = [];
  const touchedConvIds = new Set<string>();

  for (const row of rows) {
    const actualDate = extractProviderTimestampFromPayloadRaw(row.payload_raw);
    if (!actualDate) continue;

    const oldCreatedAt = new Date(row.created_at);
    const diffMs = oldCreatedAt.getTime() - actualDate.getTime();
    if (Math.abs(diffMs) <= thresholdMs) continue;
    if (actualDate.getTime() > Date.now() + 60_000) continue;

    touchedConvIds.add(row.conversation_id);
    candidates.push({
      id: row.id,
      conversationId: row.conversation_id,
      direction: String(row.direction),
      oldCreatedAt,
      newCreatedAt: actualDate,
      oldReadAt: row.read_at ? new Date(row.read_at) : null,
      newReadAt: undefined,
      contentPreview: (row.content || '').replace(/\s+/g, ' ').slice(0, 48),
      diffSeconds: Math.round(diffMs / 1000),
    });
  }

  if (candidates.length > 0) {
    const convIds = Array.from(touchedConvIds);
    const outboundByConv = new Map<string, Date[]>();
    const outRows = await prisma.message.findMany({
      where: {
        tenant_id: tenantId,
        conversation_id: { in: convIds },
        direction: 'OUTBOUND',
      },
      select: { conversation_id: true, created_at: true },
    });
    for (const o of outRows) {
      const arr = outboundByConv.get(o.conversation_id) || [];
      arr.push(new Date(o.created_at));
      outboundByConv.set(o.conversation_id, arr);
    }

    const nowMs = Date.now();
    for (const c of candidates) {
      if (c.direction !== 'INBOUND' || !c.oldReadAt) continue;
      const wasAutoReadAtFakeTime =
        Math.abs(c.oldReadAt.getTime() - c.oldCreatedAt.getTime()) <= AUTO_READ_EQUALITY_TOLERANCE_MS;
      if (!wasAutoReadAtFakeTime) continue;

      if (nowMs - c.newCreatedAt.getTime() > UNREAD_WINDOW_MS) {
        c.newReadAt = c.newCreatedAt;
      } else {
        const outDates = outboundByConv.get(c.conversationId) || [];
        const hasNewerOutbound = outDates.some((od) => od.getTime() >= c.newCreatedAt.getTime());
        c.newReadAt = hasNewerOutbound ? c.newCreatedAt : null;
      }
    }
  }

  const driftRows = (await prisma.$queryRaw`
    SELECT COUNT(*) AS count
    FROM conversations c
    JOIN (
      SELECT conversation_id, MAX(created_at) AS latest
      FROM messages
      GROUP BY conversation_id
    ) sub ON sub.conversation_id = c.id
    WHERE c.tenant_id = ${tenantId}
      AND (c.last_message_at IS NULL OR c.last_message_at != sub.latest)
  `) as Array<{ count: bigint }>;
  const currentDrifts = Number(driftRows?.[0]?.count ?? 0);

  console.log(`📊 Pesan terindeks window : ${rows.length}`);
  console.log(`⚠️  Pesan bergeser         : ${candidates.length} (pada ${touchedConvIds.size} percakapan)`);
  console.log(`⚠️  Drift last_message_at  : ${currentDrifts} percakapan`);

  if (candidates.length > 0) {
    console.log('\nContoh pesan bergeser (maks 20):');
    for (const c of candidates.slice(0, 20)) {
      console.log(
        `  - [${c.direction}] conv=${c.conversationId.slice(0, 8)}.. | DB=${fmtWib(c.oldCreatedAt)} -> WA=${fmtWib(c.newCreatedAt)} (${c.diffSeconds}s) | "${c.contentPreview}"`
      );
    }
  }

  if (!apply) {
    console.log('\nℹ️  Mode dry-run selesai (tanpa perubahan DB). Jalankan dengan --apply untuk eksekusi.');
    process.exit(candidates.length > 0 || currentDrifts > 0 ? 1 : 0);
  }

  if (candidates.length === 0 && currentDrifts === 0) {
    console.log('\n✅ Semua timestamp dan last_message_at sudah sinkron (idempoten).');
    process.exit(0);
  }

  await prisma.$transaction(async (tx) => {
    for (const c of candidates) {
      await tx.message.updateMany({
        where: { id: c.id, tenant_id: tenantId },
        data: {
          created_at: c.newCreatedAt,
          ...(c.newReadAt !== undefined ? { read_at: c.newReadAt } : {}),
        },
      });
    }

    await tx.$executeRaw`
      UPDATE conversations c
      SET last_message_at = sub.latest_created
      FROM (
        SELECT conversation_id, MAX(created_at) AS latest_created
        FROM messages
        WHERE tenant_id = ${tenantId}
        GROUP BY conversation_id
      ) sub
      WHERE c.id = sub.conversation_id
        AND c.tenant_id = ${tenantId}
        AND (c.last_message_at IS NULL OR c.last_message_at != sub.latest_created)
    `;

    await tx.$executeRaw`
      UPDATE conversations c
      SET last_customer_message_at = sub.latest_inbound
      FROM (
        SELECT conversation_id, MAX(created_at) AS latest_inbound
        FROM messages
        WHERE tenant_id = ${tenantId} AND direction = 'INBOUND'
        GROUP BY conversation_id
      ) sub
      WHERE c.id = sub.conversation_id
        AND c.tenant_id = ${tenantId}
        AND (c.last_customer_message_at IS NULL OR c.last_customer_message_at != sub.latest_inbound)
    `;
  });

  console.log(`\n✅ Backfill selesai: ${candidates.length} pesan diperbarui, last_message_at & last_customer_message_at diselaraskan.`);
  process.exit(0);
}

const argv1Norm = (process.argv[1] || '').replace(/\\/g, '/');
const isDirectRun =
  argv1Norm.endsWith('dist/scripts/repair-stale-message-timestamps.js') ||
  argv1Norm.endsWith('src/scripts/repair-stale-message-timestamps.ts');
if (isDirectRun) {
  runRepairStaleMessageTimestampsCli()
    .catch((e) => {
      console.error('Error repair-stale-message-timestamps:', e);
      process.exit(2);
    })
    .finally(() => prisma.$disconnect());
}
