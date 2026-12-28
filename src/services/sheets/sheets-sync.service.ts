import { prisma } from '../../db/client';
import { formatReservationToRow, resolveTotalCellNote, SHEET_PROTECTED_COLUMN_INDEXES } from './row-formatter';
import { resolveSheetTarget, resolveSpreadsheetIdFromConfig } from './month-resolver';
import {
  SheetsGateway,
  googleSheetsGateway,
  SHEETS_NOT_CONNECTED,
  SHEET_LAYOUT_MISMATCH,
  TEMPLATE_SHEET_NOT_FOUND,
} from './sheets-client';
import { logBestEffortError } from '../../utils/safe-catch';
import { selectTaskChildren } from '../../domain/child-display';

/**
 * sheets-sync.service.ts — orkestrasi sinkronisasi reservasi → Google Sheets.
 *
 * Alur fondasional:
 *   webhook chat → `enqueue()` (hanya tulis 1 baris outbox, non-blocking)
 *   cron worker  → `processOutbox()` → `syncReservation()` → Google API.
 *
 * Jaminan:
 * - Idempotensi: outbox unique per (tenant, reservation). Baris yang sudah pernah
 *   ditulis di-update lewat `sheets_row_index`, bukan ditambah lagi.
 * - Harga write-once: saat update, kolom H/I/J/K (ongkir, total, diskon, harga
 *   akhir) DILEWATI agar koreksi manual admin di spreadsheet tidak tertimpa.
 * - Graceful degradation: Google/DB offline → status retry/backoff; chat tetap jalan.
 *
 * Dua seam untuk uji offline:
 * - `SheetsGateway` (default menembak Google; test inject fake).
 * - `SheetsSyncStore` (default Prisma; test inject in-memory).
 */

// --- Tipe baris config & reservasi (bentuk minimal, bukan full Prisma) ---
export interface SheetsConfigRow {
  tenant_id: string;
  is_enabled: boolean;
  file_base_name: string;
  master_spreadsheet_id: string | null;
  yearly_file_ids: Record<string, string> | null;
  month_tab_names: string[];
  template_sheet_name: string;
}

export interface ReservationForSheets {
  id: string;
  tenant_id: string;
  booking_date: Date | null;
  treatment_detail: string | null;
  treatment_category: string | null;
  purchase_value: number | null;
  delivery_fee: number | null;
  discount_amount: number | null;
  payment_method: string | null;
  proof_url?: string | null;
  receipt_amount?: number | null;
  is_repeat_order: boolean;
  /** Ordinal riwayat: jumlah reservasi qualifying yang dibuat LEBIH AWAL dari
   *  reservasi ini (kanonis sama dengan Admin Dashboard/CAPI). Dihitung di
   *  `PrismaSheetsSyncStore.getReservation`; `formatReservationToRow` memakainya
   *  sebagai otoritas tunggal new-vs-repeat. */
  prior_reservations_count?: number | null;
  created_at?: Date | string | null;
  status: string;
  raw_text: string | null;
  sheets_spreadsheet_id: string | null;
  sheets_tab_name: string | null;
  sheets_row_index: number | null;
  customer: {
    name: string | null;
    kelurahan: string | null;
    kecamatan: string | null;
    kota: string | null;
    ongkir: number | null;
    adClick?: any;
    hasAds?: boolean | null;
    /** [ISU-1B] Anak profil customer — fallback bila reservasi lama belum
     *  mengaitkan anak (`reservation_id` kosong); dipilih via select customer. */
    children?: Array<{
      name: string | null;
      raw_age_text: string | null;
      age_months_at_registration: number | null;
      birth_date?: Date | string | null;
      created_at?: Date | string | null;
    }> | null;
  } | null;
  customer_address?: {
    kelurahan: string | null;
    kecamatan: string | null;
    kota: string | null;
    ongkir: number | null;
  } | null;
  children: Array<{
    name: string | null;
    raw_age_text: string | null;
    age_months_at_registration: number | null;
    birth_date?: Date | string | null;
    created_at?: Date | string | null;
  }>;
  assigned_staff: { name: string | null } | null;
}

export interface OutboxRow {
  id: string;
  tenant_id: string;
  reservation_id: string;
  attempts: number;
}

export interface SheetsSyncStore {
  getConfig(tenantId: string): Promise<SheetsConfigRow | null>;
  getReservation(reservationId: string, tenantId: string): Promise<ReservationForSheets | null>;
  saveRowRef(
    reservationId: string,
    tenantId: string,
    ref: { spreadsheetId: string; tabName: string; rowIndex: number }
  ): Promise<void>;
  upsertOutbox(tenantId: string, reservationId: string): Promise<void>;
  listPending(tenantId: string, now: Date, limit: number): Promise<OutboxRow[]>;
  markDone(id: string): Promise<void>;
  markFailed(id: string, error: string): Promise<void>;
  reschedule(id: string, nextRetryAt: Date, error: string): Promise<void>;
  incrementAttempt(id: string, nextRetryAt: Date, error: string): Promise<void>;
}

export const SHEETS_CONFIG_DISABLED = 'SHEETS_CONFIG_DISABLED';
export const SHEETS_YEAR_NOT_CONFIGURED = 'SHEETS_YEAR_NOT_CONFIGURED';
export const SHEETS_SKIP_NON_COMPLETED = 'SHEETS_SKIP_NON_COMPLETED';

/** Hasil siklus pemrosesan outbox (untuk observability/log). */
export interface ProcessOutboxResult {
  processed: number;
  succeeded: number;
  skipped: number;
  deferred: number;
  failed: number;
}

const MAX_ATTEMPTS = 10;
/** Backoff (menit) per percobaan: 1, 5, 15, lalu 60. */
function backoffMinutes(attempts: number): number {
  if (attempts <= 1) return 1;
  if (attempts === 2) return 5;
  if (attempts === 3) return 15;
  return 60;
}

/** Error lingkungan/koneksi yang menandakan "tunda tanpa menghabiskan kuota attempts". */
function isEnvNotReadyError(err: unknown): boolean {
  const msg = (err as Error)?.message || '';
  return msg === SHEETS_NOT_CONNECTED || msg === SHEETS_CONFIG_DISABLED;
}

/** Error data reservasi yang perlu ditunda dengan batasan attempts (anti infinite-defer). */
function isDataNotReadyError(err: unknown): boolean {
  const msg = (err as Error)?.message || '';
  return msg === 'INVALID_BOOKING_DATE' || msg === SHEETS_YEAR_NOT_CONFIGURED || msg.startsWith(SHEET_LAYOUT_MISMATCH);
}

export class SheetsSyncService {
  private gateway: SheetsGateway = googleSheetsGateway;
  private store: SheetsSyncStore = new PrismaSheetsSyncStore();

  /** Injeksi seam untuk pengujian (gateway Google & store DB). */
  public setGateway(gateway: SheetsGateway): void {
    this.gateway = gateway;
  }
  public setStore(store: SheetsSyncStore): void {
    this.store = store;
  }

  /**
   * Tandai reservasi perlu disinkronkan. Dipanggil dari hook lifecycle (setelah
   * commit) dan dari update admin. Best-effort: tidak pernah throw ke pemanggil.
   */
  public async enqueue(reservationId: string, tenantId: string): Promise<void> {
    if (!reservationId || !tenantId) return;
    try {
      const config = await this.store.getConfig(tenantId);
      if (!config || !config.is_enabled) return; // hemat: tak menumpuk saat nonaktif
      await this.store.upsertOutbox(tenantId, reservationId);
    } catch (err: any) {
      console.warn('[SHEETS] enqueue gagal (best-effort):', err?.message);
    }
  }

  /**
   * Proses antrean outbox tenant. Dipanggil worker cron. Best-effort per item.
   */
  public async processOutbox(tenantId: string, limit = 10): Promise<ProcessOutboxResult> {
    const result: ProcessOutboxResult = { processed: 0, succeeded: 0, skipped: 0, deferred: 0, failed: 0 };
    let pending: OutboxRow[] = [];
    try {
      pending = await this.store.listPending(tenantId, new Date(), limit);
    } catch (err: any) {
      console.warn('[SHEETS] listPending gagal:', err?.message);
      return result;
    }

    for (const item of pending) {
      result.processed++;
      try {
        await this.syncReservation(item.reservation_id, tenantId);
        await this.store.markDone(item.id);
        result.succeeded++;
      } catch (err: any) {
        const message = err?.message || String(err);
        const attempts = item.attempts + 1;
        if (message === SHEETS_SKIP_NON_COMPLETED) {
          // Reservasi bukan completed (misal outbox lama atau transisi dibatalkan) -> selesai tanpa aksi
          await this.store.markDone(item.id);
          result.skipped++;
          console.info(`[SHEETS] sync ${item.reservation_id} dilewati (status bukan completed)`);
        } else if (isEnvNotReadyError(err)) {
          // Belum siap di level env (belum connect / config nonaktif):
          // tunda lama tanpa menghabiskan kuota percobaan.
          await this.store.reschedule(item.id, new Date(Date.now() + 15 * 60 * 1000), message);
          result.deferred++;
        } else if (isDataNotReadyError(err)) {
          // Tanggal kosong / tahun belum dipetakan: tunda dengan batas percobaan agar tidak infinite defer.
          if (attempts >= MAX_ATTEMPTS) {
            await this.store.markFailed(item.id, `EXCEEDED_MAX_DEFERRALS: ${message}`);
            await this.alertTerminalFailure(item, `EXCEEDED_MAX_DEFERRALS: ${message}`);
            result.failed++;
          } else {
            await this.store.incrementAttempt(item.id, new Date(Date.now() + 15 * 60 * 1000), message);
            result.deferred++;
          }
        } else if (attempts >= MAX_ATTEMPTS) {
          await this.store.markFailed(item.id, message);
          await this.alertTerminalFailure(item, message);
          result.failed++;
        } else {
          await this.store.incrementAttempt(item.id, new Date(Date.now() + backoffMinutes(attempts) * 60 * 1000), message);
          result.failed++;
        }
        if (message !== SHEETS_SKIP_NON_COMPLETED) {
          console.warn(`[SHEETS] sync ${item.reservation_id} gagal (attempt ${attempts}):`, message);
        }
      }
    }
    return result;
  }

  /**
   * Sinkronkan satu reservasi (append baris pertama atau update baris yang ada).
   * @throws saat belum siap (config nonaktif / belum connect / tanggal kosong) atau status !== 'completed'.
   */
  public async syncReservation(reservationId: string, tenantId: string): Promise<void> {
    const config = await this.store.getConfig(tenantId);
    if (!config || !config.is_enabled) throw new Error(SHEETS_CONFIG_DISABLED);

    const reservation = await this.store.getReservation(reservationId, tenantId);
    if (!reservation) throw new Error('RESERVATION_NOT_FOUND');

    const statusNorm = String(reservation.status || '').trim().toLowerCase();
    if (statusNorm !== 'completed') {
      throw new Error(SHEETS_SKIP_NON_COMPLETED);
    }

    const target = resolveSheetTarget(reservation.booking_date, config.month_tab_names); // throw INVALID_BOOKING_DATE
    const spreadsheetId = this.resolveSpreadsheetId(config, target.year);

    const tab = await this.gateway.ensureMonthlyTab({
      tenantId,
      spreadsheetId,
      tabName: target.tabName,
      templateSheetName: config.template_sheet_name,
    });

    // [ISU-1B] Anak reservasi = kebenaran; reservasi lama tanpa tautan anak
    // jatuh ke anak profil customer (seam kanonis yang sama dengan kartu tugas).
    const child = selectTaskChildren(reservation.children, (reservation.customer as any)?.children)[0] ?? null;
    const row = formatReservationToRow({
      reservation,
      customer: reservation.customer,
      customerAddress: reservation.customer_address ?? null,
      child,
      assignedStaffName: reservation.assigned_staff?.name ?? null,
      monthTabNames: config.month_tab_names,
      publicBaseUrl: process.env.PUBLIC_BASE_URL || null,
    });

    const total = typeof row[8] === 'number' ? row[8] : 0;
    const totalNote = resolveTotalCellNote(reservation, total);

    const existingRow = reservation.sheets_row_index;
    const samePlace =
      existingRow != null &&
      reservation.sheets_tab_name === tab.tabName &&
      reservation.sheets_spreadsheet_id === spreadsheetId;

    if (samePlace && existingRow != null && existingRow >= 2) {
      // Dynamic Row Reconciliation Guard:
      // Sebelum menulis ke existingRow, verifikasi apakah baris bergeser (misal admin menyisipkan/menghapus baris manual di Google Sheets).
      let targetRowIndex = existingRow;
      if (typeof this.gateway.reconcileRowIndex === 'function' && reservation.customer?.name) {
        targetRowIndex = await this.gateway.reconcileRowIndex({
          tenantId,
          spreadsheetId,
          tabName: tab.tabName,
          expectedRowIndex: existingRow,
          customerName: reservation.customer.name,
          bookingDate: reservation.booking_date,
        });
      }

      // Update: TULIS ULANG semua kolom KECUALI K (harga akhir, rumus sheet) dan
      // O/P/Q (Tip/Follow up/Catatan manual admin klinik) agar tidak tertimpa.
      const cells = row
        .map((value, idx) => ({ col: idx + 1, value }))
        .filter((c) => !SHEET_PROTECTED_COLUMN_INDEXES.has(c.col - 1));
      await this.gateway.updateCells({
        tenantId,
        spreadsheetId,
        tabName: tab.tabName,
        rowIndex: targetRowIndex,
        cells,
      });
      await this.store.saveRowRef(reservationId, tenantId, {
        spreadsheetId,
        tabName: tab.tabName,
        rowIndex: targetRowIndex,
      });
      if (typeof this.gateway.setCellNote === 'function') {
        await this.gateway.setCellNote({
          tenantId,
          spreadsheetId,
          sheetId: tab.sheetId,
          tabName: tab.tabName,
          rowIndex: existingRow,
          colIndex: 9, // Kolom I (Total)
          note: totalNote,
        }).catch((err: any) => console.warn('[SHEETS] Gagal update cell note Kolom I:', err?.message));
      }
      return;
    }

    const appended = await this.gateway.appendRow({ tenantId, spreadsheetId, tabName: tab.tabName, row });
    await this.store.saveRowRef(reservationId, tenantId, {
      spreadsheetId,
      tabName: tab.tabName,
      rowIndex: appended.rowIndex,
    });
    if (typeof this.gateway.setCellNote === 'function') {
      await this.gateway.setCellNote({
        tenantId,
        spreadsheetId,
        sheetId: tab.sheetId,
        tabName: tab.tabName,
        rowIndex: appended.rowIndex,
        colIndex: 9, // Kolom I (Total)
        note: totalNote,
      }).catch((err: any) => console.warn('[SHEETS] Gagal update cell note Kolom I:', err?.message));
    }
  }

  /** Resolusi ID file untuk tahun target (peta tahun dari DB, bukan tebakan). */
  private resolveSpreadsheetId(config: SheetsConfigRow, year: number): string {
    return resolveSpreadsheetIdFromConfig(config, year);
  }

  /**
   * Baca konfigurasi untuk UI (aman: token/kredensial Google tidak pernah ikut).
   * DB offline → null (UI menampilkan status tidak tersedia).
   */
  public async getPublicConfig(tenantId: string): Promise<SheetsConfigRow | null> {
    try {
      return await this.store.getConfig(tenantId);
    } catch (err: any) {
      console.warn('[SHEETS] getPublicConfig gagal:', err?.message);
      return null;
    }
  }

  /**
   * Perbarui konfigurasi dari admin (partial). Hanya field yang diizinkan.
   * DB offline → throw (UI menampilkan pesan jujur, bukan diam-diam sukses).
   */
  public async updateConfig(
    tenantId: string,
    patch: {
      is_enabled?: boolean;
      file_base_name?: string;
      master_spreadsheet_id?: string | null;
      template_sheet_name?: string;
      month_tab_names?: string[];
      yearly_file_ids?: Record<string, string>;
    }
  ): Promise<void> {
    const data: any = {};
    if (patch.is_enabled !== undefined) data.is_enabled = patch.is_enabled;
    if (patch.file_base_name !== undefined) data.file_base_name = patch.file_base_name.trim() || 'Rekapan Pasien';
    if (patch.master_spreadsheet_id !== undefined) data.master_spreadsheet_id = patch.master_spreadsheet_id || null;
    if (patch.template_sheet_name !== undefined) data.template_sheet_name = patch.template_sheet_name.trim() || '_TEMPLATE';
    if (Array.isArray(patch.month_tab_names) && patch.month_tab_names.length === 12) {
      data.month_tab_names = patch.month_tab_names.map((s) => String(s).trim());
    }
    if (patch.yearly_file_ids && typeof patch.yearly_file_ids === 'object') {
      data.yearly_file_ids = patch.yearly_file_ids;
    }
    const existing = await prisma.tenantSheetsConfig.findUnique({ where: { tenant_id: tenantId } });
    if (!existing) {
      await prisma.tenantSheetsConfig.create({ data: { tenant_id: tenantId, ...data } });
    } else {
      await prisma.tenantSheetsConfig.update({ where: { tenant_id: tenantId }, data });
    }
  }

  /**
   * Uji koneksi tulis: pastikan tab bulan berjalan ada (duplikat template bila
   * perlu). TIDAK menulis baris data — hanya memverifikasi izin & template.
   * @throws SHEETS_NOT_CONNECTED / TEMPLATE_SHEET_NOT_FOUND / SHEETS_YEAR_NOT_CONFIGURED
   */
  public async testConnection(tenantId: string): Promise<{ year: number; tabName: string; created: boolean }> {
    const config = await this.store.getConfig(tenantId);
    if (!config) throw new Error(SHEETS_CONFIG_DISABLED);
    const target = resolveSheetTarget(new Date(), config.month_tab_names);
    const spreadsheetId = this.resolveSpreadsheetId(config, target.year);
    const result = await this.gateway.ensureMonthlyTab({
      tenantId,
      spreadsheetId,
      tabName: target.tabName,
      templateSheetName: config.template_sheet_name,
    });
    return { year: target.year, tabName: result.tabName, created: result.created };
  }

  private async alertTerminalFailure(
    item: { reservation_id: string },
    message: string
  ): Promise<void> {
    try {
      const { alertService, AlertType, AlertSeverity } = await import('../alert.service');
      await alertService.notifyAlert({
        type: AlertType.THIRD_PARTY_OUTAGE,
        severity: AlertSeverity.CRITICAL,
        message: `[SHEETS DEAD-LETTER] Sinkronisasi reservasi ${item.reservation_id} gagal permanen: ${message}`,
        metadata: { reservationId: item.reservation_id, source: 'sheets_outbox' },
      });
    } catch (_scErr2) {
      logBestEffortError('sheets_sync.alert_notify', _scErr2);
    }
  }

  /**
   * Kembalikan baris outbox berstatus `failed` ke antrean (dead-letter requeue).
   * Tanpa ini, reservasi completed yang gagal permanen hilang dari rekapan.
   */
  public async requeueFailed(tenantId: string): Promise<number> {
    const result = await prisma.sheetsSyncOutbox.updateMany({
      where: { tenant_id: tenantId, status: 'failed' },
      data: {
        status: 'pending',
        attempts: 0,
        next_retry_at: new Date(),
        last_error: null,
      },
    });
    return result.count;
  }
}

/**
 * Implementasi store default (Prisma). Semua akses DB dibungkus sehingga DB
 * offline tidak menjatuhkan pemanggil; error dipropagasi agar outbox menghitung
 * percobaan dengan benar.
 */
export class PrismaSheetsSyncStore implements SheetsSyncStore {
  async getConfig(tenantId: string): Promise<SheetsConfigRow | null> {
    const cfg = await prisma.tenantSheetsConfig.findUnique({ where: { tenant_id: tenantId } });
    if (!cfg) return null;
    return {
      tenant_id: cfg.tenant_id,
      is_enabled: cfg.is_enabled,
      file_base_name: cfg.file_base_name,
      master_spreadsheet_id: cfg.master_spreadsheet_id,
      yearly_file_ids: (cfg.yearly_file_ids as Record<string, string> | null) ?? null,
      month_tab_names: cfg.month_tab_names || [],
      template_sheet_name: cfg.template_sheet_name,
    };
  }

  async getReservation(reservationId: string, tenantId: string): Promise<ReservationForSheets | null> {
    const r: any = await prisma.reservation.findFirst({
      where: { id: reservationId, tenant_id: tenantId },
      include: {
        customer: {
          select: {
            name: true,
            kelurahan: true,
            kecamatan: true,
            kota: true,
            ongkir: true,
            adClick: {
              select: { id: true, utmSource: true, utmCampaign: true, fbclid: true, ctwa_clid: true },
            },
            // [ISU-1B] Fallback baca anak profil untuk reservasi tanpa tautan anak.
            // birth_date+created_at dipakai selectTaskChildren untuk hitung current_age deterministik.
            children: { select: { name: true, raw_age_text: true, age_months_at_registration: true, birth_date: true, created_at: true } },
          },
        },
        customer_address: {
          select: {
            kelurahan: true,
            kecamatan: true,
            kota: true,
            ongkir: true,
          },
        },
        children: {
          select: { name: true, raw_age_text: true, age_months_at_registration: true, birth_date: true, created_at: true },
        },
        assigned_staff: { select: { name: true } },
      },
    });
    if (!r) return null;

    // Ordinal riwayat KANONIS berbasis Unit Komersial:
    // - Bila bagian dari Paket Berseri (series_id != null): Setiap Paket Berseri dihitung 1 unit komersial.
    //   Sesi 2..N dari paket yang sama DILARANG menaikkan ordinal menjadi repeat order palsu.
    // - Bila reservasi tunggal (series_id null): hitung reservasi qualifying dibuat LEBIH AWAL.
    // Fail-safe DB offline → priorCount = 0 (New), selaras reservasi-core.
    let priorCount = 0;
    try {
      if ((r as any).series_id) {
        const { unitKeyOf, assignUnitOrdinals } = await import('../reservation-unit');
        const allCustomerRows = await prisma.reservation.findMany({
          where: {
            customer_id: r.customer_id,
            tenant_id: tenantId,
            status: { in: ['confirmed', 'en_route', 'completed'] },
          },
          select: { id: true, customer_id: true, created_at: true, series_id: true, session_number: true },
        });
        const currentEntry = {
          id: r.id,
          customer_id: r.customer_id,
          created_at: r.created_at,
          series_id: (r as any).series_id,
          session_number: (r as any).session_number,
        };
        const merged = [
          ...allCustomerRows.filter((p) => p.id !== r.id),
          currentEntry,
        ];
        const ordinals = assignUnitOrdinals(merged as any);
        const myKey = unitKeyOf(currentEntry);
        const myOrdinal = ordinals.get(myKey) ?? 1;
        priorCount = Math.max(0, myOrdinal - 1);
      } else {
      priorCount = await prisma.reservation.count({
        where: {
          customer_id: r.customer_id,
          tenant_id: tenantId,
          status: { in: ['confirmed', 'en_route', 'completed'] },
          created_at: { lt: r.created_at },
        },
      });
      }
    } catch (err: any) {
      console.warn('[SHEETS] hitung prior_reservations_count gagal (anggap 0):', err?.message);
      priorCount = 0;
    }

    return {
      ...r,
      prior_reservations_count: priorCount,
      // Turunkan ulang flag dari ordinal agar konsisten bila ada kode lain
      // membaca `is_repeat_order` dari objek ini.
      is_repeat_order: priorCount > 0,
    } as ReservationForSheets;
  }

  async saveRowRef(
    reservationId: string,
    tenantId: string,
    ref: { spreadsheetId: string; tabName: string; rowIndex: number }
  ): Promise<void> {
    await prisma.reservation.update({
      where: { id: reservationId },
      data: {
        sheets_spreadsheet_id: ref.spreadsheetId,
        sheets_tab_name: ref.tabName,
        sheets_row_index: ref.rowIndex,
        sheets_synced_at: new Date(),
        sheets_sync_status: 'done',
      },
    });
  }

  async upsertOutbox(tenantId: string, reservationId: string): Promise<void> {
    // Jangan reset bila sedang diproses worker (hindari tulis ganda); selain itu
    // reset ke pending agar update admin memicu sinkron ulang.
    const existing = await prisma.sheetsSyncOutbox.findUnique({
      where: { tenant_id_reservation_id: { tenant_id: tenantId, reservation_id: reservationId } },
    });
    if (existing) {
      if (existing.status !== 'processing') {
        await prisma.sheetsSyncOutbox.update({
          where: { id: existing.id },
          data: { status: 'pending', next_retry_at: null },
        });
      }
      return;
    }
    await prisma.sheetsSyncOutbox.create({
      data: { tenant_id: tenantId, reservation_id: reservationId, status: 'pending' },
    });
  }

  async listPending(tenantId: string, now: Date, limit: number): Promise<OutboxRow[]> {
    const candidates = await prisma.sheetsSyncOutbox.findMany({
      where: {
        tenant_id: tenantId,
        OR: [
          { status: 'pending' },
          { status: 'processing', next_retry_at: { lte: now } },
        ],
        AND: [{ OR: [{ next_retry_at: null }, { next_retry_at: { lte: now } }] }],
      },
      orderBy: { created_at: 'asc' },
      take: limit,
      select: { id: true, tenant_id: true, reservation_id: true, attempts: true, status: true },
    });

    const claimed: OutboxRow[] = [];
    const leaseExpiry = new Date(now.getTime() + 5 * 60 * 1000); // 5 menit lease

    for (const c of candidates) {
      // Atomic claim: update status='processing' dan next_retry_at=leaseExpiry
      // HANYA bila status masih sesuai dengan kandidat (mencegah double-claim oleh worker paralel)
      const res = await prisma.sheetsSyncOutbox.updateMany({
        where: {
          id: c.id,
          status: c.status,
        },
        data: {
          status: 'processing',
          next_retry_at: leaseExpiry,
        },
      });

      if (res.count > 0) {
        claimed.push({
          id: c.id,
          tenant_id: c.tenant_id,
          reservation_id: c.reservation_id,
          attempts: c.attempts,
        });
      }
    }

    return claimed;
  }

  async markDone(id: string): Promise<void> {
    await prisma.sheetsSyncOutbox.update({ where: { id }, data: { status: 'done' } });
  }

  async markFailed(id: string, error: string): Promise<void> {
    await prisma.sheetsSyncOutbox.update({
      where: { id },
      data: { status: 'failed', last_error: error.slice(0, 500) },
    });
  }

  async reschedule(id: string, nextRetryAt: Date, error: string): Promise<void> {
    await prisma.sheetsSyncOutbox.update({
      where: { id },
      data: { status: 'pending', next_retry_at: nextRetryAt, last_error: error.slice(0, 500) },
    });
  }

  async incrementAttempt(id: string, nextRetryAt: Date, error: string): Promise<void> {
    await prisma.sheetsSyncOutbox.update({
      where: { id },
      data: {
        status: 'pending',
        next_retry_at: nextRetryAt,
        last_error: error.slice(0, 500),
        attempts: { increment: 1 },
      },
    });
  }
}

export const sheetsSyncService = new SheetsSyncService();

/**
 * Nominal bukti bayar untuk disimpan ke reservation.receipt_amount.
 * Murni: membulatkan total terverifikasi ke integer >= 0.
 */
export function resolveReceiptAmountForStorage(totalPaid: number): number {
  return Math.max(0, Math.round(totalPaid));
}

/**
 * Enqueue sinkronisasi Sheets secara best-effort.
 * Tidak melempar error agar tidak mengganggu alur utama (pembayaran/verifikasi).
 */
export async function enqueueSheetsSyncBestEffort(
  reservationId: string,
  tenantId: string,
  logPrefix = '[SHEETS]',
): Promise<void> {
  try {
    await sheetsSyncService.enqueue(reservationId, tenantId);
  } catch (err: any) {
    console.warn(`${logPrefix} sheets enqueue failed:`, err?.message);
  }
}
