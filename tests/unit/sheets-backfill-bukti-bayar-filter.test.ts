import { describe, expect, it } from 'vitest';
import { wibMonthBoundsUtc } from '../../src/utils/wib-time';
import {
  BACKFILL_TARGET_TENANT,
  getDecember2026WibBounds,
  getBackfillSheetRefMismatchReason,
  isBackfillSheetBuktiBayarCandidate,
} from '../../src/scripts/backfill-sheet-bukti-bayar';

function baseCandidate(overrides: Record<string, unknown> = {}) {
  const bounds = getDecember2026WibBounds();
  return {
    tenant_id: BACKFILL_TARGET_TENANT,
    status: 'completed',
    proof_url: 'https://example.com/bukti.jpg',
    receipt_amount: 150000,
    sheets_row_index: 12,
    // Tengah Desember 2026 WIB (aman dalam rentang)
    booking_date: new Date(bounds.start.getTime() + 3 * 24 * 60 * 60 * 1000),
    ...overrides,
  };
}

describe('getDecember2026WibBounds', () => {
  it('mengembalikan rentang WIB Desember 2026 (kanon wibMonthBoundsUtc)', () => {
    const bounds = getDecember2026WibBounds();
    const expected = wibMonthBoundsUtc(2026, 12);
    expect(expected).not.toBeNull();
    expect(bounds.start.toISOString()).toBe(expected!.start.toISOString());
    expect(bounds.end.toISOString()).toBe(expected!.end.toISOString());
    // Sanity: awal Desember 2026 WIB = 2026-11-30T17:00:00.000Z
    expect(bounds.start.toISOString()).toBe('2026-11-30T17:00:00.000Z');
    // Akhir Desember 2026 WIB = 2026-12-31T16:59:59.999Z
    expect(bounds.end.toISOString()).toBe('2026-12-31T16:59:59.999Z');
  });
});

describe('isBackfillSheetBuktiBayarCandidate (Desember 2026)', () => {
  it('lolos untuk kandidat valid Desember 2026', () => {
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate())).toBe(true);
  });

  it('lolos saat status Completed (case-insensitive) dan proof ada spasi pinggir', () => {
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({
      status: 'Completed',
      proof_url: '  https://example.com/bukti.jpg  ',
    }))).toBe(true);
  });

  it('lolos di batas awal dan batas akhir rentang WIB', () => {
    const bounds = getDecember2026WibBounds();
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ booking_date: new Date(bounds.start) }))).toBe(true);
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ booking_date: new Date(bounds.end) }))).toBe(true);
  });

  it('menolak booking_date di luar Desember 2026 (November 2026 / Januari 2027)', () => {
    const bounds = getDecember2026WibBounds();
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ booking_date: new Date(bounds.start.getTime() - 1) }))).toBe(false);
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ booking_date: new Date(bounds.end.getTime() + 1) }))).toBe(false);
    // Pertengahan Januari 2027
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ booking_date: new Date('2027-01-15T03:00:00.000Z') }))).toBe(false);
  });

  it('menolak proof kosong / whitespace / null', () => {
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ proof_url: '' }))).toBe(false);
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ proof_url: '   ' }))).toBe(false);
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ proof_url: null }))).toBe(false);
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ proof_url: undefined }))).toBe(false);
  });

  it('menolak receipt_amount 0 / null / undefined / negatif / NaN / bukan number', () => {
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ receipt_amount: 0 }))).toBe(false);
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ receipt_amount: null }))).toBe(false);
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ receipt_amount: undefined }))).toBe(false);
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ receipt_amount: -50000 }))).toBe(false);
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ receipt_amount: Number.NaN }))).toBe(false);
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ receipt_amount: '150000' }))).toBe(false);
  });

  it('menolak sheets_row_index null / undefined / baris header / non-integer', () => {
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ sheets_row_index: null }))).toBe(false);
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ sheets_row_index: undefined }))).toBe(false);
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ sheets_row_index: 1 }))).toBe(false);
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ sheets_row_index: 0 }))).toBe(false);
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ sheets_row_index: 2.5 }))).toBe(false);
  });

  it('menolak status bukan completed', () => {
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ status: 'confirmed' }))).toBe(false);
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ status: 'pending' }))).toBe(false);
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ status: 'cancelled' }))).toBe(false);
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ status: null }))).toBe(false);
  });

  it('menolak tenant lain (hanya default-tenant)', () => {
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ tenant_id: 'tenant-lain' }))).toBe(false);
  });

  it('menolak booking_date null / invalid', () => {
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ booking_date: null }))).toBe(false);
    expect(isBackfillSheetBuktiBayarCandidate(baseCandidate({ booking_date: new Date('invalid') }))).toBe(false);
  });
});

describe('getBackfillSheetRefMismatchReason (guard anti append/duplikat)', () => {
  const config = {
    month_tab_names: ['Jan', 'Feb', 'Mar', 'April', 'Mei', 'Juni', 'Juli', 'Aug', 'Sept', 'okt', 'Nov', 'Des'],
    yearly_file_ids: { '2026': 'spreadsheet-2026' } as Record<string, string>,
  };

  it('mengembalikan null saat tab dan spreadsheet cocok dengan target aktual (samePlace aman)', () => {
    // 2026-12-15 WIB = 2026-12-14T17:00:00Z -> target Des 2026, tab "Des"
    const reason = getBackfillSheetRefMismatchReason({
      booking_date: new Date('2026-12-14T17:00:00.000Z'),
      sheets_tab_name: 'Des',
      sheets_spreadsheet_id: 'spreadsheet-2026',
    }, config);
    expect(reason).toBeNull();
  });

  it('mendeteksi mismatch tab (ref menunjuk bulan lain) -> cegah append', () => {
    const reason = getBackfillSheetRefMismatchReason({
      booking_date: new Date('2026-12-14T17:00:00.000Z'),
      sheets_tab_name: 'Nov',
      sheets_spreadsheet_id: 'spreadsheet-2026',
    }, config);
    expect(reason).toContain('tab mismatch');
    expect(reason).toContain('DB=Nov');
    expect(reason).toContain('target=Des');
  });

  it('mendeteksi mismatch spreadsheet (ref menunjuk file tahun lain) -> cegah append', () => {
    const reason = getBackfillSheetRefMismatchReason({
      booking_date: new Date('2026-12-14T17:00:00.000Z'),
      sheets_tab_name: 'Des',
      sheets_spreadsheet_id: 'spreadsheet-2025',
    }, config);
    expect(reason).toContain('spreadsheet mismatch');
    expect(reason).toContain('DB=spreadsheet-2025');
    expect(reason).toContain('target=spreadsheet-2026');
  });

  it('mendeteksi mismatch tab dan spreadsheet sekaligus', () => {
    const reason = getBackfillSheetRefMismatchReason({
      booking_date: new Date('2026-12-14T17:00:00.000Z'),
      sheets_tab_name: 'Jan',
      sheets_spreadsheet_id: 'spreadsheet-lain',
    }, config);
    expect(reason).toContain('tab mismatch');
    expect(reason).toContain('spreadsheet mismatch');
  });

  it('mendeteksi ref null/tidak lengkap sebagai mismatch (adversarial)', () => {
    const reason = getBackfillSheetRefMismatchReason({
      booking_date: new Date('2026-12-14T17:00:00.000Z'),
      sheets_tab_name: null,
      sheets_spreadsheet_id: null,
    }, config);
    expect(reason).toContain('tab mismatch');
    expect(reason).toContain('spreadsheet mismatch');
    expect(reason).toContain('DB=null');
  });

  it('menolak saat booking_date invalid (tidak bisa resolve target)', () => {
    const reason = getBackfillSheetRefMismatchReason({
      booking_date: new Date('invalid'),
      sheets_tab_name: 'Des',
      sheets_spreadsheet_id: 'spreadsheet-2026',
    }, config);
    expect(reason).toContain('booking_date tidak valid');
  });

  it('menolak saat yearly_file_ids tidak punya mapping tahun target (adversarial config drift)', () => {
    const reason = getBackfillSheetRefMismatchReason({
      booking_date: new Date('2026-12-14T17:00:00.000Z'),
      sheets_tab_name: 'Des',
      sheets_spreadsheet_id: 'spreadsheet-2026',
    }, { month_tab_names: config.month_tab_names, yearly_file_ids: { '2025': 'spreadsheet-2025' } });
    expect(reason).toContain('SHEETS_YEAR_NOT_CONFIGURED');
    expect(reason).toContain('2026');
  });

  it('case-sensitive: tab beda kapital dianggap mismatch (konsisten dengan samePlace ===)', () => {
    const reason = getBackfillSheetRefMismatchReason({
      booking_date: new Date('2026-12-14T17:00:00.000Z'),
      sheets_tab_name: 'des',
      sheets_spreadsheet_id: 'spreadsheet-2026',
    }, config);
    expect(reason).toContain('tab mismatch');
  });
});
