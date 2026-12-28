import { google } from 'googleapis';
import { googleOAuthClientManager } from '../../integrations/google-contacts/google-oauth.client';
import { SHEET_COLUMN_COUNT, SHEET_HEADER_LABELS } from './row-formatter';

/**
 * sheets-client.ts — Adaptor tipis di atas Google Sheets API v4 memakai token
 * OAuth per-tenant yang SUDAH tersimpan (bukan Service Account terpisah, bukan
 * `WahaClient`). Semua detail googleapis disembunyikan di balik interface
 * `SheetsGateway` agar service sinkronisasi dapat diuji offline (inject fake).
 *
 * Prinsip fondasional:
 * - Least-privilege: cukup scope `spreadsheets` (tanpa `drive`) untuk Fase 2.
 * - Race-safe: pembuatan tab menangkap error "sudah ada" dari Google lalu
 *   re-fetch → bukan meledak.
 * - Write-once harga: `updateCells` menulis HANYA kolom yang diberikan, sehingga
 *   koreksi manual admin pada kolom harga (I/J/K) tidak pernah tertimpa.
 * - Tanpa dependency baru (`googleapis` sudah ada).
 */

export interface EnsureMonthlyTabParams {
  tenantId: string;
  spreadsheetId: string;
  tabName: string;
  templateSheetName: string;
}

export interface EnsureMonthlyTabResult {
  /** Nama tab sebenarnya di file (case dari file, bukan dari config). */
  tabName: string;
  created: boolean;
  /** ID numerik sheet di Google Sheets (untuk batchUpdate / cell note). */
  sheetId?: number;
}

export interface AppendRowParams {
  tenantId: string;
  spreadsheetId: string;
  tabName: string;
  row: (string | number)[];
}

export interface AppendRowResult {
  /** Nomor baris 1-based setelah append (untuk disimpan di DB). */
  rowIndex: number;
}

export interface UpdateCellsParams {
  tenantId: string;
  spreadsheetId: string;
  tabName: string;
  /** Baris 1-based di sheet (header = 1). */
  rowIndex: number;
  /** Sel yang ditulis: { col: nomor kolom 1-based, value }. */
  cells: Array<{ col: number; value: string | number }>;
}

export interface ReconcileRowParams {
  tenantId: string;
  spreadsheetId: string;
  tabName: string;
  expectedRowIndex: number;
  customerName: string;
  bookingDate?: Date | null;
}

export interface SetCellNoteParams {
  tenantId: string;
  spreadsheetId: string;
  sheetId?: number;
  tabName: string;
  /** Baris 1-based di sheet (header = 1). */
  rowIndex: number;
  /** Nomor kolom 1-based (A=1...I=9). */
  colIndex: number;
  /** Teks catatan. String kosong ("") akan menghapus catatan yang ada. */
  note: string;
}

/** Seam uji: implementasi default menembak Google; test memakai fake. */
export interface SheetsGateway {
  ensureMonthlyTab(params: EnsureMonthlyTabParams): Promise<EnsureMonthlyTabResult>;
  appendRow(params: AppendRowParams): Promise<AppendRowResult>;
  updateCells(params: UpdateCellsParams): Promise<void>;
  reconcileRowIndex?(params: ReconcileRowParams): Promise<number>;
  setCellNote(params: SetCellNoteParams): Promise<void>;
}

export const SHEETS_NOT_CONNECTED = 'SHEETS_NOT_CONNECTED';
export const TEMPLATE_SHEET_NOT_FOUND = 'TEMPLATE_SHEET_NOT_FOUND';
export const SHEET_LAYOUT_MISMATCH = 'SHEET_LAYOUT_MISMATCH';

/**
 * Ambil nomor baris dari `updatedRange` Google, mis. "okt!A5:P5" → 5.
 * Murni & defensif: format tak dikenal → lempar agar tidak menyimpan nomor salah.
 */
export function parseRowIndexFromRange(updatedRange: string | null | undefined): number {
  const m = String(updatedRange || '').match(/![A-Z]+(\d+)/);
  if (!m) throw new Error('UNPARSEABLE_UPDATED_RANGE');
  const n = parseInt(m[1], 10);
  if (!Number.isFinite(n) || n < 1) throw new Error('UNPARSEABLE_UPDATED_RANGE');
  return n;
}

/** Angka kolom 1-based → huruf (1 → A, 17 → Q). */
export function columnLetter(count: number): string {
  let n = count;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** Normalisasi label header untuk perbandingan toleran (case/trim/spasi/slash). */
function normalizeHeaderLabel(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\//g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export class GoogleSheetsGateway implements SheetsGateway {
  private async getSheets(tenantId: string): Promise<any> {
    const auth = await googleOAuthClientManager.getAuthenticatedClient(tenantId);
    if (!auth) throw new Error(SHEETS_NOT_CONNECTED);
    return google.sheets({ version: 'v4', auth });
  }

  public async ensureMonthlyTab(params: EnsureMonthlyTabParams): Promise<EnsureMonthlyTabResult> {
    const { tenantId, spreadsheetId, tabName, templateSheetName } = params;
    const sheets = await this.getSheets(tenantId);
    const wanted = tabName.trim().toLowerCase();

    const readSheets = async (): Promise<any[]> => {
      const meta = await sheets.spreadsheets.get({
        spreadsheetId,
        fields: 'sheets(properties(sheetId,title))',
      });
      return meta.data.sheets || [];
    };

    const assertHeaderLayout = async (resolvedTabName: string): Promise<void> => {
      const res = await sheets.spreadsheets.values.get({
        spreadsheetId,
        range: `${resolvedTabName}!1:1`,
        valueRenderOption: 'FORMATTED_VALUE',
      });
      const header = ((res?.data?.values?.[0] || []) as unknown[]).map((v) => String(v ?? '').trim());
      // Validasi HANYA 17 kolom pertama (A-Q). Kolom manual admin di kanan Q (R+)
      // diabaikan agar tidak memicu SHEET_LAYOUT_MISMATCH palsu.
      const first17 = header.slice(0, SHEET_COLUMN_COUNT);
      const count = first17.filter((v) => v !== '').length;
      if (count !== SHEET_COLUMN_COUNT) {
        throw new Error(`${SHEET_LAYOUT_MISMATCH}:${resolvedTabName}:${count}`);
      }
      // Validasi NAMA header A-Q (case-insensitive, trim, toleran spasi/slash).
      // Mencegah tab bulan baru hasil duplikasi template lama (M="Bidan") dipakai
      // sehingga data baru (M=nominal) bergeser ke kolom yang salah.
      for (let i = 0; i < SHEET_COLUMN_COUNT; i++) {
        const actual = String(header[i] ?? '').trim();
        const expected = SHEET_HEADER_LABELS[i];
        if (normalizeHeaderLabel(actual) !== normalizeHeaderLabel(expected)) {
          const col = columnLetter(i + 1);
          throw new Error(`${SHEET_LAYOUT_MISMATCH}:${resolvedTabName}:header:${col}:${actual}`);
        }
      }
    };

    let list = await readSheets();
    const found = list.find((s: any) => (s.properties?.title || '').trim().toLowerCase() === wanted);
    if (found) {
      await assertHeaderLayout(found.properties.title);
      return { tabName: found.properties.title, created: false, sheetId: found.properties.sheetId };
    }

    const template = list.find(
      (s: any) => (s.properties?.title || '').trim().toLowerCase() === templateSheetName.trim().toLowerCase()
    );
    if (template?.properties?.sheetId == null) {
      throw new Error(TEMPLATE_SHEET_NOT_FOUND);
    }

    try {
      await sheets.spreadsheets.batchUpdate({
        spreadsheetId,
        requestBody: {
          requests: [
            {
              duplicateSheet: {
                sourceSheetId: template.properties.sheetId,
                newSheetName: tabName,
                insertSheetIndex: list.length,
              },
            },
          ],
        },
      });
    } catch (err: any) {
      // Balapan (dua worker buat tab bareng): Google menolak nama duplikat.
      // Re-fetch; bila sudah ada → anggap sukses (idempoten), bukan gagal.
      list = await readSheets();
      const after = list.find((s: any) => (s.properties?.title || '').trim().toLowerCase() === wanted);
      if (after) {
        await assertHeaderLayout(after.properties.title);
        return { tabName: after.properties.title, created: false, sheetId: after.properties.sheetId };
      }
      throw err;
    }

    // Bersihkan baris data lama, pertahankan header (baris 1), warna, rumus,
    // dan dropdown Bidan pada tab hasil duplikasi template.
    await sheets.spreadsheets.values.clear({
      spreadsheetId,
      range: `${tabName}!A2:${columnLetter(SHEET_COLUMN_COUNT)}1000`,
    });

    await assertHeaderLayout(tabName);

    list = await readSheets();
    const createdSheet = list.find((s: any) => (s.properties?.title || '').trim().toLowerCase() === wanted);
    return { tabName, created: true, sheetId: createdSheet?.properties?.sheetId };
  }

  public async appendRow(params: AppendRowParams): Promise<AppendRowResult> {
    const { tenantId, spreadsheetId, tabName, row } = params;
    const sheets = await this.getSheets(tenantId);

    // 1. Pindai kolom A (Tanggal) untuk menemukan baris kosong pertama nyata (mulai baris 2).
    // Ini kebal terhadap sisa metadata formatting/border pada sheet hasil duplikasi template
    // yang sering menipu algoritma bawaan spreadsheets.values.append sehingga melompat ke baris 97+.
    const colRes = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${tabName}!A:A`,
      valueRenderOption: 'FORMATTED_VALUE',
    });
    const colA: any[][] = colRes?.data?.values || [];

    let targetRow = 2;
    while (targetRow <= colA.length) {
      const cellVal = colA[targetRow - 1]?.[0];
      if (cellVal == null || String(cellVal).trim() === '') {
        break;
      }
      targetRow++;
    }

    // 2. Tulis data langsung ke baris target menggunakan values.update
    const endCol = columnLetter(row.length);
    const range = `${tabName}!A${targetRow}:${endCol}${targetRow}`;
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range,
      valueInputOption: 'USER_ENTERED',
      requestBody: { values: [row] },
    });

    return { rowIndex: targetRow };
  }

  public async updateCells(params: UpdateCellsParams): Promise<void> {
    const { tenantId, spreadsheetId, tabName, rowIndex, cells } = params;
    if (!cells || cells.length === 0) return;
    const sheets = await this.getSheets(tenantId);
    // Kelompokkan kolom berurutan menjadi range agar hemat panggilan API.
    const sorted = [...cells].sort((a, b) => a.col - b.col);
    let start = sorted[0].col;
    let prev = sorted[0].col;
    let group: (string | number)[] = [sorted[0].value];
    const flush = async (): Promise<void> => {
      const range = `${tabName}!${columnLetter(start)}${rowIndex}:${columnLetter(prev)}${rowIndex}`;
      await sheets.spreadsheets.values.update({
        spreadsheetId,
        range,
        valueInputOption: 'USER_ENTERED',
        requestBody: { values: [group] },
      });
    };
    for (let i = 1; i < sorted.length; i++) {
      const c = sorted[i];
      if (c.col === prev + 1) {
        group.push(c.value);
        prev = c.col;
      } else {
        await flush();
        start = c.col;
        prev = c.col;
        group = [c.value];
      }
    }
    await flush();
  }

/**
   * Rekonsiliasi nomor baris dinamis sebelum menulis sel.
   * Melindungi dari pergeseran baris akibat admin menyisipkan/menghapus baris secara manual di Google Sheets.
   * Membaca jendela baris (±15 baris) di sekitar expectedRowIndex dan mencocokkan nama customer di kolom C.
   */
  public async reconcileRowIndex(params: ReconcileRowParams): Promise<number> {
    const { tenantId, spreadsheetId, tabName, expectedRowIndex, customerName } = params;
    if (!expectedRowIndex || expectedRowIndex < 2 || !customerName) {
      return expectedRowIndex;
    }

    try {
      const sheets = await this.getSheets(tenantId);
      const startRow = Math.max(2, expectedRowIndex - 15);
      const endRow = expectedRowIndex + 15;
      const range = `${tabName}!A${startRow}:C${endRow}`;

      const res = await sheets.spreadsheets.values.get({
        spreadsheetId,
        range,
        valueRenderOption: 'FORMATTED_VALUE',
      });

      const rows: any[][] = res?.data?.values || [];
      if (rows.length === 0) return expectedRowIndex;

      const { isCustomerMatch } = await import('./row-formatter');

      // 1. Cek dulu apakah baris expected masih cocok
      const expectedOffset = expectedRowIndex - startRow;
      if (expectedOffset >= 0 && expectedOffset < rows.length) {
        const expectedCustomerInSheet = rows[expectedOffset]?.[2];
        if (isCustomerMatch(expectedCustomerInSheet, customerName)) {
          return expectedRowIndex;
        }
      }

      // 2. Jika tidak cocok, scan jendela untuk mencari baris customer yang cocok
      let matchedIndex: number | null = null;
      let minDistance = Infinity;

      for (let i = 0; i < rows.length; i++) {
        const rowCustName = rows[i]?.[2];
        if (isCustomerMatch(rowCustName, customerName)) {
          const actualRow = startRow + i;
          const dist = Math.abs(actualRow - expectedRowIndex);
          if (dist < minDistance) {
            minDistance = dist;
            matchedIndex = actualRow;
          }
        }
      }

      if (matchedIndex != null) {
        console.info(`[SHEETS] Dynamic Row Reconciliation: baris customer "${customerName}" bergeser dari ${expectedRowIndex} -> ${matchedIndex}`);
        return matchedIndex;
      }

      return expectedRowIndex;
    } catch (err: any) {
      console.warn('[SHEETS] reconcileRowIndex gagal (fallback ke expectedRowIndex):', err?.message);
      return expectedRowIndex;
    }
  }

  public async setCellNote(params: SetCellNoteParams): Promise<void> {
    const { tenantId, spreadsheetId, tabName, rowIndex, colIndex, note } = params;
    const sheets = await this.getSheets(tenantId);
    let sheetId = params.sheetId;
    if (sheetId == null) {
      const meta = await sheets.spreadsheets.get({
        spreadsheetId,
        fields: 'sheets(properties(sheetId,title))',
      });
      const sheet = (meta.data.sheets || []).find(
        (s: any) => (s.properties?.title || '').trim().toLowerCase() === tabName.trim().toLowerCase()
      );
      if (sheet?.properties?.sheetId != null) {
        sheetId = sheet.properties.sheetId;
      }
    }
    if (sheetId == null) return;

    await sheets.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: {
        requests: [
          {
            updateCells: {
              range: {
                sheetId,
                startRowIndex: rowIndex - 1,
                endRowIndex: rowIndex,
                startColumnIndex: colIndex - 1,
                endColumnIndex: colIndex,
              },
              rows: [
                {
                  values: [
                    {
                      note: note || '',
                    },
                  ],
                },
              ],
              fields: 'note',
            },
          },
        ],
      },
    });
  }
}

export const googleSheetsGateway = new GoogleSheetsGateway();
