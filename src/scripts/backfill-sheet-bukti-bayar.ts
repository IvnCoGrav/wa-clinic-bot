/**
 * src/scripts/backfill-sheet-bukti-bayar.ts
 *
 * Backfill sinkronisasi kolom M "Bukti Bayar" (nominal bukti bayar) ke Google Sheets
 * untuk reservasi Desember 2026 yang sudah completed + punya bukti + nominal + sudah
 * punya baris Sheets (sheets_row_index terisi).
 *
 * Prinsip:
 * - Default DRY-RUN (read-only): hanya SELECT & laporkan kandidat, tidak menulis DB
 *   dan tidak memanggil Google Sheets.
 * - --apply WAJIB dengan token konfirmasi eksplisit.
 * - Apply memanggil seam kanonis `sheetsSyncService.syncReservation` per id sehingga
 *   hanya UPDATE baris existing (bukan append baris baru). Kolom manual terlindungi
 *   O/P/Q tetap aman oleh proteksi di seam sync.
 * - Jika TenantSheetsConfig.is_enabled=false: script TIDAK memaksa sync nyata;
 *   status config dilaporkan dengan jelas. Script tidak mengubah flag config DB.
 * - Tidak ada hardcode data bisnis; rentang bulan memakai util WIB kanonis.
 *
 * Penggunaan:
 *   Dry-run (default):
 *     npx tsx src/scripts/backfill-sheet-bukti-bayar.ts
 *
 *   Apply (butuh konfirmasi eksplisit):
 *     npx tsx src/scripts/backfill-sheet-bukti-bayar.ts --apply --confirm=BACKFILL_SHEET_BUKTI_BAYAR_CONFIRMED
 */

import { prisma } from '../db/client';
import { DEFAULT_TENANT_ID } from '../config/tenant';
import { wibMonthBoundsUtc } from '../utils/wib-time';
import { resolveSheetTarget, resolveSpreadsheetIdFromConfig } from '../services/sheets/month-resolver';

export const BACKFILL_CONFIRM_TOKEN = 'BACKFILL_SHEET_BUKTI_BAYAR_CONFIRMED';
export const BACKFILL_TARGET_TENANT = DEFAULT_TENANT_ID;
export const BACKFILL_TARGET_YEAR = 2026;
export const BACKFILL_TARGET_MONTH = 12; // Desember (1-indexed)

export interface BackfillCandidateShape {
  tenant_id: string;
  status: string | null | undefined;
  proof_url: string | null | undefined;
  receipt_amount: number | null | undefined;
  sheets_row_index: number | null | undefined;
  booking_date: Date | null | undefined;
}

export function getDecember2026WibBounds(): { start: Date; end: Date } {
  const bounds = wibMonthBoundsUtc(BACKFILL_TARGET_YEAR, BACKFILL_TARGET_MONTH);
  if (!bounds) {
    throw new Error('INVALID_BACKFILL_MONTH_BOUNDS');
  }
  return { start: bounds.start, end: bounds.end };
}

export function isBackfillSheetBuktiBayarCandidate(
  row: BackfillCandidateShape,
  bounds: { start: Date; end: Date } = getDecember2026WibBounds(),
  tenantId: string = BACKFILL_TARGET_TENANT,
): boolean {
  if (row.tenant_id !== tenantId) return false;

  const statusNorm = String(row.status || '').trim().toLowerCase();
  if (statusNorm !== 'completed') return false;

  const proof = String(row.proof_url || '').trim();
  if (!proof) return false;

  const amount = row.receipt_amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) return false;

  const rowIndex = row.sheets_row_index;
  // Baris 1 = header; syncReservation juga mensyaratkan >= 2.
  if (typeof rowIndex !== 'number' || !Number.isInteger(rowIndex) || rowIndex < 2) return false;

  const booking = row.booking_date;
  if (!(booking instanceof Date) || isNaN(booking.getTime())) return false;
  if (booking.getTime() < bounds.start.getTime() || booking.getTime() > bounds.end.getTime()) return false;

  return true;
}

export interface BackfillSheetRefConfig {
  month_tab_names: string[];
  yearly_file_ids: Record<string, string> | null;
}

export interface BackfillSheetRefRow {
  booking_date: Date | null | undefined;
  sheets_tab_name: string | null | undefined;
  sheets_spreadsheet_id: string | null | undefined;
}

/**
 * Kembalikan alasan mismatch ref Sheets vs target aktual (logika sama dengan syncReservation).
 * null = ref cocok (aman untuk jalur update samePlace, bukan append baris baru).
 */
export function getBackfillSheetRefMismatchReason(
  row: BackfillSheetRefRow,
  config: BackfillSheetRefConfig,
): string | null {
  let target;
  try {
    target = resolveSheetTarget(row.booking_date, config.month_tab_names);
  } catch (err: any) {
    return `booking_date tidak valid untuk resolve target: ${(err as Error)?.message || err}`;
  }

  let expectedSpreadsheetId: string;
  try {
    expectedSpreadsheetId = resolveSpreadsheetIdFromConfig(config, target.year);
  } catch (err: any) {
    return `spreadsheet tahun ${target.year} tidak terpetakan di yearly_file_ids: ${(err as Error)?.message || err}`;
  }

  const actualTab = row.sheets_tab_name ?? null;
  const actualSpreadsheet = row.sheets_spreadsheet_id ?? null;
  const reasons: string[] = [];
  if (actualTab !== target.tabName) {
    reasons.push(`tab mismatch (DB=${actualTab ?? 'null'}, target=${target.tabName})`);
  }
  if (actualSpreadsheet !== expectedSpreadsheetId) {
    reasons.push(`spreadsheet mismatch (DB=${actualSpreadsheet ?? 'null'}, target=${expectedSpreadsheetId})`);
  }
  if (reasons.length > 0) {
    return `Ref Sheets tidak cocok dengan target aktual; risiko append/duplikat dicegah. ${reasons.join('; ')}`;
  }
  return null;
}

interface CliOptions {
  apply: boolean;
  confirm: string;
}

function parseArgs(argv: string[]): CliOptions {
  const apply = argv.includes('--apply');
  const confirmArg = argv.find((a) => a.startsWith('--confirm='));
  const confirm = confirmArg ? confirmArg.split('=').slice(1).join('=').trim() : '';
  return { apply, confirm };
}

async function main(): Promise<number> {
  const opts = parseArgs(process.argv.slice(2));
  const isDryRun = !opts.apply;
  const bounds = getDecember2026WibBounds();

  console.log('============================================================');
  console.log('[BACKFILL SHEET BUKTI BAYAR] Kolom M nominal bukti bayar (Desember 2026)');
  console.log(`[BACKFILL] Mode   : ${isDryRun ? 'DRY-RUN (read-only, tanpa tulis/enqueue/sync)' : 'APPLY (memanggil syncReservation per kandidat)'}`);
  console.log(`[BACKFILL] Tenant : ${BACKFILL_TARGET_TENANT}`);
  console.log(`[BACKFILL] Rentang WIB Desember 2026: ${bounds.start.toISOString()} s/d ${bounds.end.toISOString()}`);
  console.log('============================================================');

  if (opts.apply && opts.confirm !== BACKFILL_CONFIRM_TOKEN) {
    console.error(`\n[FATAL GUARD] Mode --apply wajib: --confirm=${BACKFILL_CONFIRM_TOKEN}`);
    console.error('Eksekusi dibatalkan untuk melindungi integritas data.\n');
    return 1;
  }

  const config = await prisma.tenantSheetsConfig.findUnique({
    where: { tenant_id: BACKFILL_TARGET_TENANT },
    select: { tenant_id: true, is_enabled: true, template_sheet_name: true, month_tab_names: true, yearly_file_ids: true },
  });

  console.log('[CONFIG] TenantSheetsConfig:', config ? {
    tenant_id: config.tenant_id,
    is_enabled: config.is_enabled,
    template_sheet_name: config.template_sheet_name,
    month_tab_names: config.month_tab_names,
    yearly_file_ids: config.yearly_file_ids,
  } : null);

  if (!config) {
    console.error('[STOP] TenantSheetsConfig tidak ditemukan. Tidak ada yang di-sync.');
    return 1;
  }

  if (config.is_enabled === false) {
    console.log('[INFO] TenantSheetsConfig.is_enabled=false. Script TIDAK memaksa sync nyata dan TIDAK mengubah flag config DB.');
    if (!isDryRun) {
      console.error('[STOP] Apply dibatalkan karena is_enabled=false. Aktifkan/konfirmasi config secara eksplisit lewat alur admin sebelum apply.');
      return 1;
    }
    console.log('[INFO] Dry-run tetap melanjutkan SELECT read-only untuk pelaporan kandidat.');
  }

  const candidates = await prisma.reservation.findMany({
    where: {
      tenant_id: BACKFILL_TARGET_TENANT,
      status: 'completed',
      proof_url: { not: null },
      receipt_amount: { gt: 0 },
      sheets_row_index: { not: null },
      booking_date: { gte: bounds.start, lte: bounds.end },
    },
    select: {
      id: true,
      tenant_id: true,
      status: true,
      booking_date: true,
      proof_url: true,
      receipt_amount: true,
      sheets_row_index: true,
      sheets_tab_name: true,
      sheets_spreadsheet_id: true,
      payment_method: true,
    },
    orderBy: [{ booking_date: 'asc' }, { created_at: 'asc' }],
  });

  // Guard ekstra di sisi aplikasi (deterministik, mudah diuji) untuk memastikan
  // hanya kandidat Desember 2026 WIB yang lolos.
  const filtered = candidates.filter((r) => isBackfillSheetBuktiBayarCandidate({
    tenant_id: r.tenant_id,
    status: r.status,
    proof_url: r.proof_url,
    receipt_amount: r.receipt_amount,
    sheets_row_index: r.sheets_row_index,
    booking_date: r.booking_date,
  }, bounds, BACKFILL_TARGET_TENANT));

  console.log(`\n[KANDIDAT] Jumlah hasil query DB : ${candidates.length}`);
  console.log(`[KANDIDAT] Jumlah lolos filter  : ${filtered.length}`);

  if (filtered.length === 0) {
    console.log('[HASIL] Tidak ada kandidat yang perlu di-backfill untuk Desember 2026.');
    return 0;
  }

  const refConfig: BackfillSheetRefConfig = {
    month_tab_names: Array.isArray(config.month_tab_names) ? config.month_tab_names : [],
    yearly_file_ids: (config.yearly_file_ids as Record<string, string> | null) ?? null,
  };

  const eligible: typeof filtered = [];
  const skippedRefMismatch: Array<{ id: string; reason: string }> = [];

  console.log('\n[DAFTAR KANDIDAT]');
  for (const r of filtered) {
    const mismatchReason = getBackfillSheetRefMismatchReason({
      booking_date: r.booking_date,
      sheets_tab_name: r.sheets_tab_name,
      sheets_spreadsheet_id: r.sheets_spreadsheet_id,
    }, refConfig);
    const refStatus = mismatchReason ? `SKIP_REF_MISMATCH (${mismatchReason})` : 'REF_OK';
    console.log(`- ${r.id} | booking_date=${r.booking_date ? r.booking_date.toISOString() : 'null'} | receipt_amount=${r.receipt_amount} | sheets_row_index=${r.sheets_row_index} | tab=${r.sheets_tab_name || '-'} | sheet=${r.sheets_spreadsheet_id || '-'} | proof_url=${r.proof_url ? 'ADA' : 'KOSONG'} | ${refStatus}`);
    if (mismatchReason) {
      skippedRefMismatch.push({ id: r.id, reason: mismatchReason });
    } else {
      eligible.push(r);
    }
  }

  console.log(`\n[REF CHECK] Cocok (aman update samePlace): ${eligible.length}`);
  console.log(`[REF CHECK] Skip mismatch (cegah append/duplikat): ${skippedRefMismatch.length}`);
  for (const s of skippedRefMismatch) {
    console.log(`  - [SKIP] ${s.id}: ${s.reason}`);
  }

  if (isDryRun) {
    console.log('\n[DRY-RUN SELESAI] Tidak ada perubahan data/sync. Tidak ada enqueue, tidak ada panggilan Google Sheets.');
    console.log('[NEXT] Jika ingin apply, jalankan ulang dengan: --apply --confirm=BACKFILL_SHEET_BUKTI_BAYAR_CONFIRMED (setelah konfirmasi user).');
    return 0;
  }

  // Apply mode: config harus enabled (sudah dicek di atas), tapi pastikan lagi.
  if (!config.is_enabled) {
    console.error('[STOP] is_enabled=false; apply tidak dijalankan.');
    return 1;
  }

  if (eligible.length === 0) {
    console.log('\n[APPLY] Tidak ada kandidat yang ref-nya cocok. Tidak ada sync dijalankan (aman dari append/duplikat).');
    return skippedRefMismatch.length > 0 ? 1 : 0;
  }

  console.log('\n[APPLY] Mulai syncReservation per kandidat yang ref-nya cocok (update baris existing, bukan append)...');
  const { sheetsSyncService } = await import('../services/sheets/sheets-sync.service');

  let ok = 0;
  let failed = 0;
  for (const r of eligible) {
    // Guard defensif: ref Sheets harus lengkap agar jalur update samePlace bisa dipakai.
    // (Seharusnya sudah tertangkap oleh ref mismatch check di atas.)
    if (!r.sheets_spreadsheet_id || !r.sheets_tab_name || typeof r.sheets_row_index !== 'number') {
      failed++;
      console.error(`[SKIP] ${r.id}: ref Sheets tidak lengkap (spreadsheet/tab/row). Tidak di-sync untuk menghindari append baris baru.`);
      continue;
    }

    try {
      await sheetsSyncService.syncReservation(r.id, r.tenant_id);
      ok++;
      console.log(`[OK] ${r.id} (row ${r.sheets_row_index})`);
    } catch (err: any) {
      failed++;
      console.error(`[FAIL] ${r.id}: ${err?.message || err}`);
    }
  }

  console.log(`\n[SELESAI] Total lolos filter: ${filtered.length}, Ref cocok: ${eligible.length}, Skip mismatch: ${skippedRefMismatch.length}, Berhasil: ${ok}, Gagal: ${failed}`);
  return (failed > 0 || skippedRefMismatch.length > 0) ? 1 : 0;
}

if (process.argv[1] && process.argv[1].includes('backfill-sheet-bukti-bayar')) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: any) => {
      const message = String(err?.message || err);
      if (message.includes("Can't reach database server") || err?.name === 'PrismaClientInitializationError') {
        console.error('[BACKFILL] Database tidak dapat diakses. Jalankan di environment dengan DATABASE_URL aktif.');
        process.exitCode = 2;
        return;
      }
      console.error('[FATAL ERROR]', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect().catch(() => {});
    });
}
