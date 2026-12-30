import { describe, it, expect, vi } from 'vitest';
import { GoogleSheetsGateway, SHEET_LAYOUT_MISMATCH } from '../../src/services/sheets/sheets-client';
import { SHEET_COLUMN_COUNT } from '../../src/services/sheets/row-formatter';

function makeGatewayWithHeader(header: unknown[] | null | undefined, opts?: { tabTitle?: string }) {
  const tabTitle = opts?.tabTitle ?? 'okt';
  const gateway = new GoogleSheetsGateway();
  const valuesGet = vi.fn().mockResolvedValue({
    data: { values: header === undefined ? undefined : [header ?? []] },
  });
  const valuesClear = vi.fn().mockResolvedValue({});
  const batchUpdate = vi.fn().mockResolvedValue({});
  (gateway as any).getSheets = vi.fn().mockResolvedValue({
    spreadsheets: {
      get: vi.fn().mockResolvedValue({
        data: {
          sheets: [
            { properties: { sheetId: 10, title: '_TEMPLATE' } },
            { properties: { sheetId: 99, title: tabTitle } },
          ],
        },
      }),
      values: { get: valuesGet, clear: valuesClear },
      batchUpdate,
    },
  });
  return { gateway, valuesGet, valuesClear, batchUpdate };
}

const HEADER_17 = ['Tanggal', 'Hari', 'Customer', 'Lokasi', 'Bayi / Layanan', 'Tipe Customer', 'Layanan / Detail', 'Ongkir', 'Total', 'Diskon', 'Harga Akhir', 'Metode Bayar', 'Bukti Bayar', 'Bidan', 'Tip', 'Follow up', 'Catatan'];
const HEADER_16 = ['Tanggal', 'Hari', 'Customer', 'Lokasi', 'Bayi / Layanan', 'Tipe Customer', 'Layanan / Detail', 'Ongkir', 'Total', 'Diskon', 'Harga Akhir', 'Metode Bayar', 'Bidan', 'Tip', 'Follow up', 'Catatan'];

describe('GoogleSheetsGateway.ensureMonthlyTab — gerbang layout header (anti tulis bergeser)', () => {
  it('header 17 kolom (A-Q) -> lolos dan mengembalikan tab found', async () => {
    const { gateway, valuesGet } = makeGatewayWithHeader(HEADER_17);
    const res = await gateway.ensureMonthlyTab({
      tenantId: 'default-tenant',
      spreadsheetId: 'sheet-1',
      tabName: 'okt',
      templateSheetName: '_TEMPLATE',
    });
    expect(res).toEqual({ tabName: 'okt', created: false, sheetId: 99 });
    expect(valuesGet).toHaveBeenCalledWith(expect.objectContaining({
      spreadsheetId: 'sheet-1',
      range: 'okt!1:1',
      valueRenderOption: 'FORMATTED_VALUE',
    }));
  });

  it('header 16 kolom (layout lama) -> throw SHEET_LAYOUT_MISMATCH:<tab>:16', async () => {
    const { gateway } = makeGatewayWithHeader(HEADER_16);
    await expect(gateway.ensureMonthlyTab({
      tenantId: 'default-tenant',
      spreadsheetId: 'sheet-1',
      tabName: 'okt',
      templateSheetName: '_TEMPLATE',
    })).rejects.toThrow(`${SHEET_LAYOUT_MISMATCH}:okt:16`);
  });

  it('trailing sel kosong setelah header 17 → tetap lolos (trim trailing)', async () => {
    const { gateway } = makeGatewayWithHeader([...HEADER_17, '', '', '   ']);
    const res = await gateway.ensureMonthlyTab({
      tenantId: 'default-tenant',
      spreadsheetId: 'sheet-1',
      tabName: 'okt',
      templateSheetName: '_TEMPLATE',
    });
    expect(res.created).toBe(false);
    expect(res.tabName).toBe('okt');
  });

  it('values kosong (header row tidak ada) -> throw SHEET_LAYOUT_MISMATCH:<tab>:0', async () => {
    const { gateway } = makeGatewayWithHeader([]);
    await expect(gateway.ensureMonthlyTab({
      tenantId: 'default-tenant',
      spreadsheetId: 'sheet-1',
      tabName: 'okt',
      templateSheetName: '_TEMPLATE',
    })).rejects.toThrow(`${SHEET_LAYOUT_MISMATCH}:okt:0`);
  });

  it('ADVERSARIAL: values undefined dari API -> throw SHEET_LAYOUT_MISMATCH:<tab>:0', async () => {
    const { gateway } = makeGatewayWithHeader(undefined);
    await expect(gateway.ensureMonthlyTab({
      tenantId: 'default-tenant',
      spreadsheetId: 'sheet-1',
      tabName: 'okt',
      templateSheetName: '_TEMPLATE',
    })).rejects.toThrow(`${SHEET_LAYOUT_MISMATCH}:okt:0`);
  });

  it('18 kolom (A-Q lengkap + 1 kolom ekstra R) → LOLOS (kolom ekstra kanan Q diabaikan)', async () => {
    const { gateway, valuesGet } = makeGatewayWithHeader([...HEADER_17, 'Kolom Ekstra']);
    const res = await gateway.ensureMonthlyTab({
      tenantId: 'default-tenant',
      spreadsheetId: 'sheet-1',
      tabName: 'okt',
      templateSheetName: '_TEMPLATE',
    });
    expect(res).toEqual({ tabName: 'okt', created: false, sheetId: 99 });
    expect(valuesGet).toHaveBeenCalled();
  });

  it('header 17 kolom + kolom admin tambahan R-AC non-kosong → LOLOS (skenario tab Des nyata)', async () => {
    const adminExtraCols = [
      'Column 17', 'Pengeluaran', 'Total Income', 'Keterangan', 'Sisa',
      'Column 22', 'Column 23', 'Column 24', 'Column 25', 'Column 26', 'Column 27', 'Column 28',
    ]; // R sampai AC (12 kolom ekstra, total 29)
    const { gateway } = makeGatewayWithHeader([...HEADER_17, ...adminExtraCols], { tabTitle: 'Des' });
    const res = await gateway.ensureMonthlyTab({
      tenantId: 'default-tenant',
      spreadsheetId: 'sheet-1',
      tabName: 'Des',
      templateSheetName: '_TEMPLATE',
    });
    expect(res.tabName).toBe('Des');
    expect(res.created).toBe(false);
  });

  it('ADVERSARIAL: header dengan spasi/padding tetap terhitung 17 kolom', async () => {
    const padded = HEADER_17.map((h) => `  ${h}  `);
    const { gateway } = makeGatewayWithHeader(padded);
    const res = await gateway.ensureMonthlyTab({
      tenantId: 'default-tenant',
      spreadsheetId: 'sheet-1',
      tabName: 'okt',
      templateSheetName: '_TEMPLATE',
    });
    expect(res.tabName).toBe('okt');
  });

  it('ADVERSARIAL: sel kosong di tengah header (data bolong) → count jadi < 17 dan ditolak', async () => {
    const hole = [...HEADER_17];
    hole[5] = ''; // bolong di tengah
    const { gateway } = makeGatewayWithHeader(hole);
    await expect(gateway.ensureMonthlyTab({
      tenantId: 'default-tenant',
      spreadsheetId: 'sheet-1',
      tabName: 'okt',
      templateSheetName: '_TEMPLATE',
    })).rejects.toThrow(`${SHEET_LAYOUT_MISMATCH}:okt:16`);
  });

  it('tab lama 16 kolom (A-P terisi, Q kosong) → tetap ditolak ...:16', async () => {
    const oldWithEmptyQ = [...HEADER_16, '']; // 17 slot tapi Q kosong
    const { gateway } = makeGatewayWithHeader(oldWithEmptyQ, { tabTitle: 'Des' });
    await expect(gateway.ensureMonthlyTab({
      tenantId: 'default-tenant',
      spreadsheetId: 'sheet-1',
      tabName: 'Des',
      templateSheetName: '_TEMPLATE',
    })).rejects.toThrow(`${SHEET_LAYOUT_MISMATCH}:Des:16`);
  });

  it('tab baru hasil duplikasi template: cek header SETELAH clear, lalu return created', async () => {
    const tabTitle = 'nov';
    const gateway = new GoogleSheetsGateway();
    const valuesGet = vi.fn().mockResolvedValue({ data: { values: [HEADER_17] } });
    const valuesClear = vi.fn().mockResolvedValue({});
    const batchUpdate = vi.fn().mockResolvedValue({});
    const get = vi.fn()
      // 1) readSheets awal: belum ada tab nov
      .mockResolvedValueOnce({
        data: { sheets: [{ properties: { sheetId: 10, title: '_TEMPLATE' } }] },
      })
      // 2) readSheets setelah clear: tab nov sudah ada
      .mockResolvedValueOnce({
        data: {
          sheets: [
            { properties: { sheetId: 10, title: '_TEMPLATE' } },
            { properties: { sheetId: 77, title: tabTitle } },
          ],
        },
      });
    (gateway as any).getSheets = vi.fn().mockResolvedValue({
      spreadsheets: { get, values: { get: valuesGet, clear: valuesClear }, batchUpdate },
    });

    const res = await gateway.ensureMonthlyTab({
      tenantId: 'default-tenant',
      spreadsheetId: 'sheet-1',
      tabName: 'nov',
      templateSheetName: '_TEMPLATE',
    });

    expect(res).toEqual({ tabName: 'nov', created: true, sheetId: 77 });
    expect(batchUpdate).toHaveBeenCalledTimes(1);
    expect(valuesClear).toHaveBeenCalledTimes(1);
    // header dicek setelah clear (clear dipanggil sebelum values.get header)
    const clearOrder = valuesClear.mock.invocationCallOrder[0];
    const headerGetOrder = valuesGet.mock.invocationCallOrder[0];
    expect(clearOrder).toBeLessThan(headerGetOrder);
    expect(valuesGet).toHaveBeenCalledWith(expect.objectContaining({ range: 'nov!1:1' }));
  });

  it('race-path (duplikat ditolak, tab sudah ada): cek header lalu return created:false', async () => {
    const tabTitle = 'des';
    const gateway = new GoogleSheetsGateway();
    const valuesGet = vi.fn().mockResolvedValue({ data: { values: [HEADER_17] } });
    const get = vi.fn()
      // 1) readSheets awal: belum ada
      .mockResolvedValueOnce({
        data: { sheets: [{ properties: { sheetId: 10, title: '_TEMPLATE' } }] },
      })
      // 2) readSheets setelah batchUpdate gagal: tab sudah dibuat worker lain
      .mockResolvedValueOnce({
        data: {
          sheets: [
            { properties: { sheetId: 10, title: '_TEMPLATE' } },
            { properties: { sheetId: 88, title: tabTitle } },
          ],
        },
      });
    const batchUpdate = vi.fn().mockRejectedValue(new Error('already exists'));
    (gateway as any).getSheets = vi.fn().mockResolvedValue({
      spreadsheets: { get, values: { get: valuesGet, clear: vi.fn() }, batchUpdate },
    });

    const res = await gateway.ensureMonthlyTab({
      tenantId: 'default-tenant',
      spreadsheetId: 'sheet-1',
      tabName: 'des',
      templateSheetName: '_TEMPLATE',
    });

    expect(res).toEqual({ tabName: 'des', created: false, sheetId: 88 });
    expect(valuesGet).toHaveBeenCalledWith(expect.objectContaining({ range: 'des!1:1' }));
  });

  it('REGRESI INSIDEN: tab Des dengan header di-rename admin (P="Column 19", Q="Nominal Catatan ") -> lolos', async () => {
    const renamedDes = [
      'Tanggal', 'Hari', 'Customer', 'Lokasi', 'Bayi/Layanan', 'Tipe Customer',
      'Layanan Detail', 'Ongkir', 'Total', 'Diskon', 'Harga akhir', 'Metode Bayar',
      'bukti bayar', 'Bidan', 'Tip', 'Column 19', 'Nominal Catatan ',
    ];
    const { gateway } = makeGatewayWithHeader(renamedDes, { tabTitle: 'Des' });
    const res = await gateway.ensureMonthlyTab({
      tenantId: 'default-tenant',
      spreadsheetId: 'sheet-1',
      tabName: 'Des',
      templateSheetName: '_TEMPLATE',
    });
    expect(res).toEqual({ tabName: 'Des', created: false, sheetId: 99 });
  });

  it('ADVERSARIAL: semua 17 header di-rename bebas admin -> lolos (kontrak posisi A-Q, bukan teks)', async () => {
    const arbitrary = Array.from({ length: 17 }, (_, i) => `Judul Admin ${i + 1}`);
    const { gateway } = makeGatewayWithHeader(arbitrary);
    const res = await gateway.ensureMonthlyTab({
      tenantId: 'default-tenant', spreadsheetId: 'sheet-1', tabName: 'okt', templateSheetName: '_TEMPLATE',
    });
    expect(res.tabName).toBe('okt');
  });

  it('ADVERSARIAL: kolom A di-rename "Date" -> lolos (posisional)', async () => {
    const bad = [...HEADER_17];
    bad[0] = 'Date';
    const { gateway } = makeGatewayWithHeader(bad);
    const res = await gateway.ensureMonthlyTab({
      tenantId: 'default-tenant', spreadsheetId: 'sheet-1', tabName: 'okt', templateSheetName: '_TEMPLATE',
    });
    expect(res.tabName).toBe('okt');
  });

  it('ADVERSARIAL: header dengan kapitalisasi/spasi/slash/emoji beda tetap lolos', async () => {
    const variant = [
      'TANGGAL', ' hari ', 'CUSTOMER', 'lokasi', 'Bayi/Layanan', 'tipe customer',
      'Layanan Detail', 'ONGKIR', 'total', 'DISKON', 'HARGA AKHIR', 'metode bayar',
      'BUKTI BAYAR', 'bidan', 'TIP', 'FOLLOW UP (admin)', 'catatan',
    ];
    const { gateway } = makeGatewayWithHeader(variant);
    const res = await gateway.ensureMonthlyTab({
      tenantId: 'default-tenant', spreadsheetId: 'sheet-1', tabName: 'okt', templateSheetName: '_TEMPLATE',
    });
    expect(res.tabName).toBe('okt');
  });

  it('BATAS DITERIMA (trade-off): 17 sel header non-kosong urutan lama (M="Bidan") lolos; pergeseran kolom struktural harus dikoordinasikan admin', async () => {
    const oldOrdering17 = [
      'Tanggal', 'Hari', 'Customer', 'Lokasi', 'Bayi / Layanan', 'Tipe Customer',
      'Layanan / Detail', 'Ongkir', 'Total', 'Diskon', 'Harga Akhir', 'Metode Bayar',
      'Bidan', 'Tip', 'Follow up', 'Catatan', 'Catatan Ekstra',
    ];
    const { gateway } = makeGatewayWithHeader(oldOrdering17, { tabTitle: 'feb' });
    const res = await gateway.ensureMonthlyTab({
      tenantId: 'default-tenant', spreadsheetId: 'sheet-1', tabName: 'feb', templateSheetName: '_TEMPLATE',
    });
    expect(res.tabName).toBe('feb');
  });

  it('kontrak: SHEET_COLUMN_COUNT adalah 17 (sumber kebenaran tunggal)', () => {
    expect(SHEET_COLUMN_COUNT).toBe(17);
  });

  it('ADVERSARIAL: header hanya sel whitespace -> dianggap kosong dan ditolak :0', async () => {
    const { gateway } = makeGatewayWithHeader(['   ', '', '  ']);
    await expect(gateway.ensureMonthlyTab({
      tenantId: 'default-tenant', spreadsheetId: 'sheet-1', tabName: 'okt', templateSheetName: '_TEMPLATE',
    })).rejects.toThrow(`${SHEET_LAYOUT_MISMATCH}:okt:0`);
  });

  it('ADVERSARIAL: 17 header dengan Q hanya spasi -> count 16 dan ditolak', async () => {
    const withBlankQ = [...HEADER_16, '   '];
    const { gateway } = makeGatewayWithHeader(withBlankQ, { tabTitle: 'Des' });
    await expect(gateway.ensureMonthlyTab({
      tenantId: 'default-tenant', spreadsheetId: 'sheet-1', tabName: 'Des', templateSheetName: '_TEMPLATE',
    })).rejects.toThrow(`${SHEET_LAYOUT_MISMATCH}:Des:16`);
  });
});
