/**
 * Backfill pemetaan LID -> nomor HP dari WAHA ke tabel whatsapp_lid_map.
 *
 * Default: --dry-run (tidak menulis DB). Pakai --apply untuk menulis.
 * Tidak dipanggil runtime/cron. Read-only terhadap WAHA.
 *
 * Contoh:
 *   npx tsx scripts/backfill-lid-map.ts --dry-run
 *   npx tsx scripts/backfill-lid-map.ts --apply
 */
import 'dotenv/config';
import axios from 'axios';
import { PrismaClient } from '@prisma/client';
import { DEFAULT_TENANT_ID } from '../src/config/tenant';

const apply = process.argv.includes('--apply');
const dryRun = !apply;

function normalizeLid(lid: string): string {
  const digits = String(lid || '').trim().replace(/@.*$/, '').replace(/:\d+$/, '').replace(/\D/g, '');
  return digits ? `${digits}@lid` : '';
}
function normalizePhone(phone: string): string {
  return String(phone || '').replace(/@.*$/, '').replace(/\D/g, '');
}

async function main() {
  const baseUrl = (process.env.WAHA_BASE_URL || 'http://localhost:3001').replace(/\/$/, '');
  const apiKey = process.env.WAHA_API_KEY || '';
  const session = (process.env.WAHA_SESSION || 'default').trim() || 'default';
  const tenantId = process.env.DEFAULT_TENANT_ID || DEFAULT_TENANT_ID;

  console.log(`[backfill-lid-map] mode=${dryRun ? 'dry-run' : 'apply'} session=${session} tenant=${tenantId} baseUrl=${baseUrl}`);

  const headers: Record<string, string> = {};
  if (apiKey) headers['X-Api-Key'] = apiKey;

  const resp = await axios.get(`${baseUrl}/api/${session}/lids`, {
    headers,
    timeout: 30000,
    params: { limit: 5000 },
  });
  const rows: any[] = Array.isArray(resp.data) ? resp.data : (resp.data?.value || resp.data?.data || []);
  console.log(`[backfill-lid-map] fetched=${rows.length}`);

  let candidates = 0;
  let written = 0;
  let skipped = 0;
  const prisma = dryRun ? null : new PrismaClient();

  try {
    for (const row of rows) {
      const lid = normalizeLid(String(row?.lid || row?.id || ''));
      const phone = normalizePhone(String(row?.pn || row?.phoneNumber || row?.number || ''));
      if (!lid || phone.length < 8) {
        skipped++;
        continue;
      }
      candidates++;
      if (dryRun) {
        console.log(`[dry-run] ${lid} -> ${phone}`);
        continue;
      }
      await prisma!.whatsappLidMap.upsert({
        where: { tenant_id_lid: { tenant_id: tenantId, lid } },
        update: { phone, source: 'backfill_waha_lids' },
        create: { tenant_id: tenantId, lid, phone, source: 'backfill_waha_lids' },
      });
      written++;
    }
  } finally {
    if (prisma) await prisma.$disconnect();
  }

  console.log(`[backfill-lid-map] summary fetched=${rows.length} candidates=${candidates} written=${written} skipped=${skipped} mode=${dryRun ? 'dry-run' : 'apply'}`);
}

main().catch((err) => {
  console.error('[backfill-lid-map] failed:', err?.message || err);
  process.exit(1);
});
