import { describe, it, expect } from 'vitest';
import {
  resolveSheetTarget,
  resolveYearlyFileName,
  DEFAULT_MONTH_TAB_NAMES,
} from '../../src/services/sheets/month-resolver';
import {
  formatReservationToRow,
  resolveCustomerType,
  resolvePaymentMethodCell,
  resolveTotalCellNote,
  resolveReceiptAmountCell,
  EMPTY_CELL,
  SHEET_COLUMN_COUNT,
  SHEET_PROTECTED_COLUMN_INDEXES,
} from '../../src/services/sheets/row-formatter';

describe('month-resolver — pemetaan tanggal WIB ke tab bulan', () => {
  it('1 Okt 2026 10:00 WIB → tab okt, hari Kamis, tahun 2026', () => {
    const t = resolveSheetTarget(new Date('2026-10-01T03:00:00Z'));
    expect(t.tabName).toBe('okt');
    expect(t.dayName).toBe('Kamis');
    expect(t.year).toBe(2026);
    expect(t.monthIndex).toBe(9);
    expect(t.isoDate).toBe('2026-10-01');
  });

  it('15 Nov 2026 10:00 WIB → tab Nov, hari Minggu', () => {
    const t = resolveSheetTarget(new Date('2026-11-15T03:00:00Z'));
    expect(t.tabName).toBe('Nov');
    expect(t.dayName).toBe('Minggu');
    expect(t.monthIndex).toBe(10);
  });

  it('ganti tahun: 2 Jan 2027 10:00 WIB → tahun 2027, tab Jan, hari Sabtu', () => {
    const t = resolveSheetTarget(new Date('2027-01-02T03:00:00Z'));
    expect(t.tabName).toBe('Jan');
    expect(t.year).toBe(2027);
    expect(t.dayName).toBe('Sabtu');
    expect(resolveYearlyFileName(t.year)).toBe('Rekapan Pasien 2027');
  });

  it('EDGE akhir bulan: 31 Okt 23:59 WIB (16:59Z) tetap masuk tab okt', () => {
    const t = resolveSheetTarget(new Date('2026-10-31T16:59:00Z'));
    expect(t.tabName).toBe('okt');
    expect(t.isoDate).toBe('2026-10-31');
  });

  it('EDGE awal bulan: 1 Nov 00:01 WIB (17:01Z tanggal 31 Okt UTC) → tab Nov', () => {
    // Bukti anti-bug zona waktu: UTC masih 31 Okt, WIB sudah 1 Nov.
    const t = resolveSheetTarget(new Date('2026-10-31T17:01:00Z'));
    expect(t.tabName).toBe('Nov');
    expect(t.isoDate).toBe('2026-11-01');
  });

  it('menghormati nama tab kustom dari DB, bukan daftar hafalan', () => {
    const custom = ['Januari', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    const t = resolveSheetTarget(new Date('2026-10-01T03:00:00Z'), custom);
    expect(t.tabName).toBe('Okt');
  });

  it('fallback ke nama default bila config tenant tidak 12 elemen', () => {
    const t = resolveSheetTarget(new Date('2026-05-10T03:00:00Z'), ['X', 'Y'] as any);
    expect(t.tabName).toBe(DEFAULT_MONTH_TAB_NAMES[4]);
  });

  it('ADVERSARIAL: tanggal null/invalid → throw INVALID_BOOKING_DATE (tidak diam-diam salah tab)', () => {
    expect(() => resolveSheetTarget(null)).toThrow('INVALID_BOOKING_DATE');
    expect(() => resolveSheetTarget(new Date('bukan-tanggal'))).toThrow('INVALID_BOOKING_DATE');
  });

  it('prefix nama file tetap untuk tahun apa pun', () => {
    expect(resolveYearlyFileName(2026, 'Rekapan Pasien')).toBe('Rekapan Pasien 2026');
    expect(resolveYearlyFileName(2027, '  Rekap Klinik  ')).toBe('Rekap Klinik 2027');
    expect(resolveYearlyFileName(2028, '')).toBe('Rekapan Pasien 2028');
  });
});

describe('row-formatter — 17 kolom A–Q', () => {
  const base = {
    reservation: {
      booking_date: new Date('2026-10-01T03:00:00Z'),
      treatment_detail: 'Kala Baby – Pijat Pulih Ceria',
      treatment_category: 'BABY',
      purchase_value: 135000,
      delivery_fee: 15000,
      discount_amount: 0,
      payment_method: 'Transfer',
      is_repeat_order: false,
      status: 'confirmed',
      raw_text: '[RESERVATION:BOT] Pijat | 2026-10-01 | Ny. Tere\nCatatan: Batuk pilek 3 hari',
    },
    customer: {
      name: 'Bunda Tere',
      kelurahan: 'tenggilis',
      kecamatan: 'tenggilis',
      kota: 'surabaya',
      ongkir: 15000,
    },
    child: { name: 'An. Keysha', raw_age_text: '10 bulan' },
    assignedStaffName: 'Bidan Siti',
  };

  it('menghasilkan tepat 17 sel', () => {
    const row = formatReservationToRow(base);
    expect(row).toHaveLength(SHEET_COLUMN_COUNT);
    expect(row).toHaveLength(17);
  });

  it('memetakan kolom A–Q sesuai spesifikasi', () => {
    const row = formatReservationToRow(base);
    expect(row[0]).toBe('2026-10-01');       // A Tanggal
    expect(row[1]).toBe('Kamis');            // B Hari
    expect(row[2]).toBe('Bunda Tere');       // C Customer
    expect(row[3]).toBe('tenggilis');        // D Lokasi (kelurahan saja)
    expect(row[4]).toBe('An. Keysha');       // E Bayi (nama saja)
    expect(row[5]).toBe('New');              // F Tipe Customer (New organik)
    expect(row[6]).toBe('Kala Baby – Pijat Pulih Ceria'); // G Layanan
    expect(row[7]).toBe(15000);              // H Ongkir
    expect(row[8]).toBe(150000);             // I Total (135000 layanan + 15000 ongkir)
    expect(row[9]).toBe('');                 // J Diskon (kosong bila 0)
    expect(row[10]).toBe('');                // K Harga akhir (selalu kosong, rumus sheet)
    expect(row[11]).toBe('Transfer');        // L Metode Bayar
    expect(row[12]).toBe('');                // M Bukti Bayar (tanpa proof)
    expect(row[13]).toBe('Siti');            // N Bidan (tanpa kata "Bidan")
    expect(row[14]).toBe('');                // O Tip (kosong / tulisan manual di sheet)
    expect(row[15]).toBe('');                // P Follow up (selalu kosong, tulisan manual di sheet)
    expect(row[16]).toBe('');                // Q Catatan (kosong)
  });

  it('New customer dari traffic ads → kolom F "New Ads"', () => {
    const row = formatReservationToRow({
      ...base,
      customer: {
        ...base.customer,
        hasAds: true,
      },
    });
    expect(row[5]).toBe('New Ads');
  });

  it('Repeat customer → kolom F "Repeat", diskon nominal di kolom J, kolom K tetap kosong', () => {
    const row = formatReservationToRow({
      ...base,
      reservation: {
        ...base.reservation,
        is_repeat_order: true,
        discount_amount: 30000,
      },
    });
    expect(row[5]).toBe('Repeat');
    expect(row[8]).toBe(150000);             // I Total (135000 + 15000)
    expect(row[9]).toBe(30000);              // J Diskon nominal bila > 0
    expect(row[10]).toBe('');                // K Harga akhir tetap kosong
  });

  it('ongkir fallback ke Customer.ongkir bila delivery_fee null', () => {
    const row = formatReservationToRow({
      ...base,
      reservation: { ...base.reservation, delivery_fee: null },
    });
    expect(row[7]).toBe(15000);
    expect(row[10]).toBe('');
  });

  it('EDGE data kosong: nama anak/alamat/metode/bidan kosong → "-", susunan tetap 17', () => {
    const row = formatReservationToRow({
      reservation: {
        booking_date: new Date('2026-11-15T03:00:00Z'),
        treatment_detail: null,
        purchase_value: null,
        delivery_fee: null,
        payment_method: null,
        is_repeat_order: false,
        raw_text: null,
      },
      customer: { name: null },
      child: null,
      assignedStaffName: null,
    });
    expect(row).toHaveLength(17);
    expect(row[2]).toBe(EMPTY_CELL);   // Customer
    expect(row[3]).toBe(EMPTY_CELL);   // Lokasi
    expect(row[4]).toBe(EMPTY_CELL);   // Bayi
    expect(row[6]).toBe(EMPTY_CELL);   // Layanan
    expect(row[11]).toBe(EMPTY_CELL);  // Metode bayar
    expect(row[12]).toBe('');          // Bukti bayar (tanpa proof)
    expect(row[13]).toBe(EMPTY_CELL);  // Bidan
    expect(row[14]).toBe('');          // Tip (kosong)
    expect(row[15]).toBe('');          // Follow up (kosong)
    expect(row[16]).toBe('');          // Catatan (kosong)
    expect(row[7]).toBe(0);
    expect(row[8]).toBe(0);
    expect(row[9]).toBe('');
    expect(row[10]).toBe('');
  });

  it('membersihkan tag internal dari Layanan Detail', () => {
    const row = formatReservationToRow({
      ...base,
      reservation: {
        ...base.reservation,
        treatment_detail: '[SAME_DAY_REQUEST] Kala Baby – Cukur Rambut',
      },
    });
    expect(row[6]).toBe('Kala Baby – Cukur Rambut');
    expect(String(row[6])).not.toContain('[SAME_DAY_REQUEST]');
  });

  it('kolom P (Follow up) dan Q (Catatan) selalu kosong ("") terlepas dari status (diisi manual admin di sheet)', () => {
    const rowCompleted = formatReservationToRow({
      ...base,
      reservation: { ...base.reservation, status: 'completed' },
    });
    expect(rowCompleted[15]).toBe('');
    expect(rowCompleted[16]).toBe('');

    const rowConfirmed = formatReservationToRow({
      ...base,
      reservation: { ...base.reservation, status: 'confirmed' },
    });
    expect(rowConfirmed[15]).toBe('');
    expect(rowConfirmed[16]).toBe('');
  });

  it('diskon invalid (negatif, 0, NaN, null) menghasilkan string kosong ""', () => {
    for (const invalidDiscount of [0, -5000, NaN, null as any, undefined as any]) {
      const row = formatReservationToRow({
        ...base,
        reservation: { ...base.reservation, discount_amount: invalidDiscount },
      });
      expect(row[9]).toBe('');
    }
  });

  it('ADVERSARIAL: booking_date null → throw, bukan menulis baris salah tab', () => {
    expect(() =>
      formatReservationToRow({
        ...base,
        reservation: { ...base.reservation, booking_date: null },
      })
    ).toThrow('INVALID_BOOKING_DATE');
  });
});

/**
 * ADVERSARIAL: kontaminasi historis `is_repeat_order` DB (bug follow-up lama).
 * Otoritas TUNGGAL new-vs-repeat = ordinal riwayat nyata `prior_reservations_count`.
 * Order #1 (priorCount=0) TIDAK PERNAH 'Repeat' walau flag DB bohong; order #2+
 * SELALU 'Repeat' walau flag DB stale `false` — termasuk bila punya adClick.
 */
describe('row-formatter — otoritas ordinal atas flag DB terkontaminasi', () => {
  const base = {
    reservation: {
      booking_date: new Date('2026-10-01T03:00:00Z'),
      treatment_detail: 'Pijat Bayi',
      purchase_value: 135000,
      delivery_fee: 0,
      discount_amount: 0,
      payment_method: null,
      is_repeat_order: false,
      status: 'confirmed',
      raw_text: null,
    },
    customer: { name: 'Bunda X' },
  };

  it('KASUS 1: order #1 flag DB terkontaminasi true + adClick → "New Ads"', () => {
    const row = formatReservationToRow({
      ...base,
      reservation: { ...base.reservation, is_repeat_order: true, prior_reservations_count: 0 },
      customer: { ...base.customer, adClick: { id: 'ad-1', fbclid: 'x' } },
    });
    expect(row[5]).toBe('New Ads');
  });

  it('KASUS 2: order #1 flag DB terkontaminasi true tanpa adClick → "New"', () => {
    const row = formatReservationToRow({
      ...base,
      reservation: { ...base.reservation, is_repeat_order: true, prior_reservations_count: 0 },
      customer: { ...base.customer, adClick: null },
    });
    expect(row[5]).toBe('New');
  });

  it('KASUS 3: order #2+ flag DB stale false → "Repeat"', () => {
    const row = formatReservationToRow({
      ...base,
      reservation: { ...base.reservation, is_repeat_order: false, prior_reservations_count: 2 },
      customer: { ...base.customer, adClick: null },
    });
    expect(row[5]).toBe('Repeat');
  });

  it('KASUS 4: order #2+ dengan adClick → tetap "Repeat" (ordinal menang atas ads)', () => {
    const row = formatReservationToRow({
      ...base,
      reservation: { ...base.reservation, is_repeat_order: false, prior_reservations_count: 1 },
      customer: { ...base.customer, adClick: { id: 'ad-2', fbclid: 'y' } },
    });
    expect(row[5]).toBe('Repeat');
  });

  it('KONTRAK resolveCustomerType: priorCount angka MENANG atas flag; flag hanya fallback', () => {
    // Ordinal tersedia → flag diabaikan.
    expect(resolveCustomerType(true, { adClick: { id: 'a' } }, 0)).toBe('New Ads');
    expect(resolveCustomerType(false, null, 3)).toBe('Repeat');
    // Ordinal tidak tersedia (undefined/null) → fallback ke flag DB (kompatibilitas store non-Prisma).
    expect(resolveCustomerType(true, null, null)).toBe('Repeat');
    expect(resolveCustomerType(false, { adClick: { id: 'a' } }, undefined)).toBe('New Ads');
  });

  describe('Multi-Address / Rumah Kedua — Kolom D & Ongkir', () => {
    it('Kolom D: customerAddress (Rumah 2 di Buduran) MENANG atas customer.kelurahan (Rumah 1 di Grogol)', () => {
      const row = formatReservationToRow({
        ...base,
        customer: {
          ...base.customer,
          kelurahan: 'grogol',
          kecamatan: 'tulangan',
          kota: 'sidoarjo',
        },
        customerAddress: {
          kelurahan: 'buduran',
          kecamatan: 'buduran',
          kota: 'sidoarjo',
        },
      });
      // Kolom D wajib 'buduran' (Rumah 2), bukan 'grogol' (Rumah 1)!
      expect(row[3]).toBe('buduran');
    });

    it('Kolom D: fallback ke customerAddress.kecamatan bila kelurahan customerAddress kosong', () => {
      const row = formatReservationToRow({
        ...base,
        customer: {
          ...base.customer,
          kelurahan: 'grogol',
        },
        customerAddress: {
          kelurahan: '',
          kecamatan: 'candi',
          kota: 'sidoarjo',
        },
      });
      expect(row[3]).toBe('candi');
    });

    it('Kolom D: fallback ke customer.kelurahan bila customerAddress null (backward-compatible)', () => {
      const row = formatReservationToRow({
        ...base,
        customer: {
          ...base.customer,
          kelurahan: 'grogol',
        },
        customerAddress: null,
      });
      expect(row[3]).toBe('grogol');
    });

    it('Kolom H: customerAddress.ongkir digunakan bila reservation.delivery_fee null', () => {
      const row = formatReservationToRow({
        ...base,
        reservation: {
          ...base.reservation,
          delivery_fee: null,
        },
        customer: {
          ...base.customer,
          ongkir: 10000,
        },
        customerAddress: {
          kelurahan: 'buduran',
          ongkir: 25000,
        },
      });
      expect(row[7]).toBe(25000);
    });
  });

  describe('Kolom L: Hyperlink Bukti Bayar (=HYPERLINK)', () => {
    it('ada proof_url & payment_method → format formula =HYPERLINK dengan domain publik', () => {
      const row = formatReservationToRow({
        ...base,
        reservation: {
          ...base.reservation,
          id: 'res-uuid-12345',
          payment_method: 'Transfer BCA',
          proof_url: '/media/outbound/default-tenant/bukti123.jpg',
        },
      });

      // Kolom L adalah index 11 (A=0, B=1, ... L=11)
      expect(row[11]).toBe('=HYPERLINK("https://app.kalababyspa.online/proof/res-uuid-12345"; "Transfer BCA")');
      expect(row.length).toBe(SHEET_COLUMN_COUNT);
    });

    it('ada proof_url tetapi payment_method kosong → fallback label "Bukti Bayar"', () => {
      const row = formatReservationToRow({
        ...base,
        reservation: {
          ...base.reservation,
          id: 'res-uuid-67890',
          payment_method: null,
          proof_url: '/media/inbound/default-tenant/receipt.jpg',
        },
      });

      expect(row[11]).toBe('=HYPERLINK("https://app.kalababyspa.online/proof/res-uuid-67890"; "Bukti Bayar")');
    });

    it('tidak ada proof_url → teks biasa tanpa formula', () => {
      const row = formatReservationToRow({
        ...base,
        reservation: {
          ...base.reservation,
          id: 'res-uuid-no-proof',
          payment_method: 'QRIS',
          proof_url: null,
        },
      });

      expect(row[11]).toBe('QRIS');
    });

    it('tidak ada proof_url dan payment_method kosong → EMPTY_CELL ("-")', () => {
      const row = formatReservationToRow({
        ...base,
        reservation: {
          ...base.reservation,
          id: 'res-uuid-no-proof-no-method',
          payment_method: null,
          proof_url: null,
        },
      });

      expect(row[11]).toBe(EMPTY_CELL);
    });

    it('sanitasi tanda kutip ganda pada label payment_method agar formula Sheets tidak korup', () => {
      const row = formatReservationToRow({
        ...base,
        reservation: {
          ...base.reservation,
          id: 'res-uuid-quote',
          payment_method: 'Transfer "BCA"',
          proof_url: '/media/outbound/default-tenant/quote.jpg',
        },
      });

      expect(row[11]).toBe('=HYPERLINK("https://app.kalababyspa.online/proof/res-uuid-quote"; "Transfer ""BCA""")');
    });

    it('menghormati custom publicBaseUrl jika disuntikkan', () => {
      const val = resolvePaymentMethodCell(
        {
          id: 'res-custom-base',
          payment_method: 'QRIS',
          proof_url: '/media/inbound/default-tenant/qris.jpg',
          booking_date: new Date(),
        },
        'https://custom.kalababyspa.online'
      );

      expect(val).toBe('=HYPERLINK("https://custom.kalababyspa.online/proof/res-custom-base"; "QRIS")');
    });
  });

  describe('Kolom M: nominal bukti bayar (state-driven, bukan hafalan teks)', () => {
    it('proof ada + receipt_amount 250000 → 250000', () => {
      const row = formatReservationToRow({
        ...base,
        reservation: {
          ...base.reservation,
          id: 'res-proof-amount',
          proof_url: '/media/outbound/default-tenant/bukti.jpg',
          receipt_amount: 250000,
        },
      });
      expect(row[12]).toBe(250000);
    });

    it('proof null walau receipt ada → "" (tanpa bukti, nominal tidak ditampilkan)', () => {
      expect(resolveReceiptAmountCell({
        booking_date: new Date(),
        proof_url: null,
        receipt_amount: 250000,
      } as any)).toBe('');
    });

    it('proof ada + receipt null/0/-50000/NaN/undefined → ""', () => {
      const cases = [null, 0, -50000, NaN, undefined];
      for (const receipt_amount of cases) {
        expect(resolveReceiptAmountCell({
          booking_date: new Date(),
          proof_url: '/media/outbound/default-tenant/bukti.jpg',
          receipt_amount,
        } as any)).toBe('');
      }
    });

    it('proof ada + payment_method "Transfer BCA" + receipt null → M "" & L tetap HYPERLINK', () => {
      const row = formatReservationToRow({
        ...base,
        reservation: {
          ...base.reservation,
          id: 'res-proof-no-amount',
          payment_method: 'Transfer BCA',
          proof_url: '/media/outbound/default-tenant/bukti.jpg',
          receipt_amount: null,
        },
      });
      expect(row[11]).toBe('=HYPERLINK("https://app.kalababyspa.online/proof/res-proof-no-amount"; "Transfer BCA")');
      expect(row[12]).toBe('');
    });

    it('desimal 250000.6 → dibulatkan 250001', () => {
      expect(resolveReceiptAmountCell({
        booking_date: new Date(),
        proof_url: '/media/outbound/default-tenant/bukti.jpg',
        receipt_amount: 250000.6,
      } as any)).toBe(250001);
    });

    it('proof whitespace saja → ""', () => {
      expect(resolveReceiptAmountCell({
        booking_date: new Date(),
        proof_url: '   ',
        receipt_amount: 250000,
      } as any)).toBe('');
    });

    it('kontrak: SHEET_COLUMN_COUNT===17, protected [10,14,15,16], M(12)/N(13) tidak protected', () => {
      expect(SHEET_COLUMN_COUNT).toBe(17);
      expect([...SHEET_PROTECTED_COLUMN_INDEXES].sort((a, b) => a - b)).toEqual([10, 14, 15, 16]);
      expect(SHEET_PROTECTED_COLUMN_INDEXES.has(12)).toBe(false); // M Bukti Bayar
      expect(SHEET_PROTECTED_COLUMN_INDEXES.has(13)).toBe(false); // N Bidan
      expect(SHEET_PROTECTED_COLUMN_INDEXES.has(10)).toBe(true);  // K Harga akhir
      expect(SHEET_PROTECTED_COLUMN_INDEXES.has(14)).toBe(true);  // O Tip
      expect(SHEET_PROTECTED_COLUMN_INDEXES.has(15)).toBe(true);  // P Follow up
      expect(SHEET_PROTECTED_COLUMN_INDEXES.has(16)).toBe(true);  // Q Catatan
    });
  });

  describe('Kolom I: Cell Note Mismatch Total vs Nominal Transfer', () => {
    it('transfer kurang dari total yang diharapkan → menghasilkan note peringatan kurang', () => {
      const note = resolveTotalCellNote(
        {
          booking_date: new Date(),
          receipt_amount: 65000,
        },
        85000
      );
      expect(note).toBe('⚠️ Nominal transfer: Rp 65.000 (Kurang Rp 20.000)');
    });

    it('transfer lebih dari total yang diharapkan → menghasilkan note peringatan lebih', () => {
      const note = resolveTotalCellNote(
        {
          booking_date: new Date(),
          receipt_amount: 90000,
        },
        85000
      );
      expect(note).toBe('Nominal transfer: Rp 90.000 (Lebih Rp 5.000)');
    });

    it('transfer tepat sama dengan total yang diharapkan → string kosong (tidak perlu note)', () => {
      const note = resolveTotalCellNote(
        {
          booking_date: new Date(),
          receipt_amount: 85000,
        },
        85000
      );
      expect(note).toBe('');
    });

    it('tidak ada receipt_amount atau 0 / negatif → string kosong', () => {
      expect(resolveTotalCellNote({ booking_date: new Date() }, 85000)).toBe('');
      expect(resolveTotalCellNote({ booking_date: new Date(), receipt_amount: null }, 85000)).toBe('');
      expect(resolveTotalCellNote({ booking_date: new Date(), receipt_amount: 0 }, 85000)).toBe('');
      expect(resolveTotalCellNote({ booking_date: new Date(), receipt_amount: -10000 }, 85000)).toBe('');
    });

    it('expectedTotal <= 0 → string kosong', () => {
      expect(resolveTotalCellNote({ booking_date: new Date(), receipt_amount: 50000 }, 0)).toBe('');
      expect(resolveTotalCellNote({ booking_date: new Date(), receipt_amount: 50000 }, -1000)).toBe('');
    });

    it('nilai sel Kolom I tetap angka numerik utuh (tidak dirusak oleh note)', () => {
      const row = formatReservationToRow({
        reservation: {
          booking_date: new Date('2026-10-01T03:00:00Z'),
          purchase_value: 75000,
          delivery_fee: 10000,
          receipt_amount: 65000, // mismatch
        },
      });
      // Kolom I adalah index 8
      expect(row[8]).toBe(85000);
      expect(typeof row[8]).toBe('number');
    });
  });
});

