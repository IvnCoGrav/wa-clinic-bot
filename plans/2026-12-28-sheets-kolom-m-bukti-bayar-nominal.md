# Plan — Kolom M "Bukti Bayar" (nominal dari bukti bayar) pada Sinkronisasi Spreadsheet

Tanggal: 2026-12-28
Status: MENUNGGU PERSETUJUAN USER + JAWABAN Q1–Q7

## 1. Temuan investigasi (bukti `path:baris`)

- Header kolom TIDAK ditulis kode. Tab bulan baru = duplikasi sheet `_TEMPLATE` (`src/services/sheets/sheets-client.ts:138-159`), nama template dari DB `TenantSheetsConfig.template_sheet_name` (`prisma/schema.prisma:1390-1391`). Kontrak posisi kolom di kode: `src/services/sheets/row-formatter.ts:11-20`.
- Formatter 16 kolom A–P: `SHEET_COLUMN_COUNT = 16` (`row-formatter.ts:20`), array baris `row-formatter.ts:280-297` (… L Metode Bayar, M Bidan, N Tip, O Follow up, P Catatan); guard panjang `row-formatter.ts:299-301`.
- Range clear hardcode 16 kolom: `${tabName}!A2:P1000` (`sheets-client.ts:173`). `appendRow` range dinamis `columnLetter(row.length)` (`sheets-client.ts:204-212`); `updateCells` per nomor kolom (`sheets-client.ts:217-248`).
- Nominal bukti bayar sudah ada di DB: `Reservation.receipt_amount Int?` (`prisma/schema.prisma:353`), diisi dari ekstraksi vision (`ReceiptSchema.amount`, `src/services/payment-receipt-vision.service.ts:15-22,42`) via `attachCustomerPaymentProof` (`src/services/customer-payment-proof.service.ts:287-333`) lalu `enqueue` Sheets (`customer-payment-proof.service.ts:368-371`). Sudah dibawa `SheetRowReservation.receipt_amount` (`row-formatter.ts:32`) dan `ReservationForSheets` (`sheets-sync.service.ts:53-54`); `PrismaSheetsSyncStore.getReservation` spread `...r` (`sheets-sync.service.ts:487-518,568-574`).
- `receipt_amount` saat ini hanya dipakai cell note Kolom I (`resolveTotalCellNote` `row-formatter.ts:240-256`; `sheets-sync.service.ts:282-283,324-334,344-354`). Kolom I (colIndex 9) tidak bergeser oleh insert M.
- GAP DATA:
  - `verifyReservationPayment` (admin `POST /verify-payment`) tidak menulis `receipt_amount` (`src/services/reservation-payment-verification.service.ts:123-133`) dan tidak enqueue Sheets (route `src/routes/admin/reservation-dispatch-payment-proof.subroute.ts:137-177`).
  - `recordPayment` (staf): cabang mismatch hanya `proof_url,payment_method` (`src/services/staff-reservation.service.ts:1820-1828`); cabang lunas tanpa `receipt_amount` (`staff-reservation.service.ts:1897-1937`). Enqueue hanya saat completed (`staff-reservation.service.ts:1976-1979`).
  - `PUT /api/admin/reservation/:id/proof` menulis `proof_url` saja, tanpa enqueue (`reservation-dispatch-payment-proof.subroute.ts:75-90`).
- Dampak pergeseran kolom (M–P → N–Q): set lama `PROTECTED = new Set([10,13,14,15])` (`sheets-sync.service.ts:308`; `docs/KNOWN_ISSUES.md:3833`). Jika dibiarkan: N (index 13) = Bidan ikut terkunci dan Q (index 16) = Catatan admin tidak terlindungi.
- Test yang mengunci 16 kolom/indeks:
  - `tests/unit/sheets-rekapan-formatter.test.ts:77,104,107-125,162-191,205-217` (L=11 tetap valid; Kolom L test 374-460; Kolom I test 462-521).
  - `tests/unit/sheets-sync.service.test.ts:180` (`toHaveLength(16)`), `:195-210` (proteksi `[11,14,15,16]`).
  - `tests/unit/sheets-proof-hyperlink.test.ts`, `tests/unit/reservation-child-fallback.test.ts` → tidak bergeser (regression tetap).
  - Tidak ada test untuk range `A2:P1000`; tidak ada indeks kolom di `packages/admin-dashboard`; tidak ada di `.agents/`.
- Tab lama vs baru: tab baru duplikat `_TEMPLATE`; bila `_TEMPLATE` belum disunting, tab bulan depan 16 kolom → tulis 17 kolom bergeser. Tab bulan lain yang tidak disunting user juga tetap 16 kolom.

## 2. Akar masalah & desain fondasional

1. Kontrak kolom tersebar sebagai angka hafalan (`16`, `{10,13,14,15}`, `A2:P1000`) di 3 file → satu sumber kebenaran urutan kolom (`SHEET_COLUMNS`) di `row-formatter.ts`; count, indeks terlindungi, range clear diturunkan darinya.
2. Belum ada resolver murni Kolom M: `resolveReceiptAmountCell(reservation)` → angka `receipt_amount` bila bukti ada (`proof_url`) & nominal > 0; selain itu `''` (konsisten Kolom J/K, aman SUM/AVERAGE, bukan `'-'`).
3. `receipt_amount` bocor di jalur verifikasi manual → isi di seam kanonis + enqueue Sheets agar Kolom M/L ter-refresh saat bukti masuk belakangan.
4. Tidak ada gerbang layout → verifikasi jumlah kolom header baris 1 di `ensureMonthlyTab`, tolak tulis (`SHEET_LAYOUT_MISMATCH`) bila tab belum 17 kolom.
5. Tanpa DB schema baru, tanpa dependency baru, tanpa hardcode data bisnis.

## 3. Pertanyaan gate WAJIB ke user (sebelum eksekusi)

- Q1: Benar kolom M disisipkan → L Metode Bayar | M Bukti Bayar | N Bidan | O Tip | P Follow up | Q Catatan (17 kolom A–Q)? (Plan mengasumsikan YA.)
- Q2: Apakah `_TEMPLATE` dan semua tab bulan sudah 17 kolom? Bila belum: (a) lengkapi manual dulu (disarankan), atau (b) Fase 3 gerbang header wajib aktif.
- Q3: Format M = angka murni (mis. `250000`), kosong = `''`? (Alternatif teks "Rp …")
- Q4: Definisi "ada bukti": `proof_url` terisi dan `receipt_amount > 0` (default). Bukti dihapus → M `''`.
- Q5: Setuju Fase 2 (mengisi `receipt_amount` di `verifyReservationPayment`, `recordPayment` termasuk mismatch, dan enqueue di route upload bukti)?
- Q6: Teks header persis `"bukti bayar"` atau `"Bukti Bayar"`? (Hanya dokumentasi; gerbang cek jumlah kolom.)
- Q7: Perlu backfill baris completed lama yang sudah punya bukti (Fase 4B)?

## 4. Fase pelaksanaan (micro-tasks)

Semua perintah dari root repo; test offline; JANGAN `prisma generate --no-engine`.

### FASE 0 — Prasyarat & diagnostik (tanpa kode)
- Jalankan `npm run find:module -- "formatter kolom spreadsheet"`.
- Minta jawaban Q1–Q7.
- Diagnostik read-only (butuh DB/Google):
  - `SELECT tenant_id, is_enabled, template_sheet_name, yearly_file_ids, month_tab_names FROM tenant_sheets_configs;`
  - `SELECT COUNT(*) FILTER (WHERE proof_url IS NOT NULL AND proof_url <> '') AS ber_bukti, COUNT(*) FILTER (WHERE proof_url IS NOT NULL AND proof_url <> '' AND (receipt_amount IS NULL OR receipt_amount <= 0)) AS ber_bukti_tanpa_nominal, COUNT(*) FILTER (WHERE receipt_amount IS NOT NULL AND receipt_amount > 0) AS ber_nominal FROM reservations WHERE tenant_id='default-tenant' AND status='completed' AND booking_date >= date_trunc('month', now());`
  - Cek header baris 1 `_TEMPLATE` + tab bulan berjalan.
- Acceptance: Q1–Q7 tercatat; Q1/Q2 tidak sesuai asumsi → STOP revisi plan. Rollback: nihil.

### FASE 1 — Kontrak kolom tunggal 17 kolom (A–Q) + Kolom M nominal + sinkronisasi indeks

File: `src/services/sheets/row-formatter.ts`, `src/services/sheets/sheets-sync.service.ts`, `src/services/sheets/sheets-client.ts`, `tests/unit/sheets-rekapan-formatter.test.ts`, `tests/unit/sheets-sync.service.test.ts`.

1A. `row-formatter.ts` — ganti blok baris 5–20 dengan kontrak:

```ts
export const EMPTY_CELL = '-';

export type SheetColumnKey =
  | 'tanggal' | 'hari' | 'customer' | 'lokasi' | 'bayi_layanan' | 'tipe_customer'
  | 'layanan_detail' | 'ongkir' | 'total' | 'diskon' | 'harga_akhir' | 'metode_bayar'
  | 'bukti_bayar' | 'bidan' | 'tip' | 'follow_up' | 'catatan';

const SHEET_COLUMNS: readonly SheetColumnKey[] = [
  'tanggal', 'hari', 'customer', 'lokasi', 'bayi_layanan', 'tipe_customer',
  'layanan_detail', 'ongkir', 'total', 'diskon', 'harga_akhir', 'metode_bayar',
  'bukti_bayar', 'bidan', 'tip', 'follow_up', 'catatan',
];
export const SHEET_COLUMN_COUNT = SHEET_COLUMNS.length; // 17

const PROTECTED_COLUMN_KEYS: readonly SheetColumnKey[] = ['harga_akhir', 'tip', 'follow_up', 'catatan'];
/** Indeks 0-based: K(10), O(14), P(15), Q(16). */
export const SHEET_PROTECTED_COLUMN_INDEXES: ReadonlySet<number> = new Set(
  PROTECTED_COLUMN_KEYS.map((key) => SHEET_COLUMNS.indexOf(key))
);
```

Setelah `resolvePaymentMethodCell` (setelah baris 222) tambahkan:

```ts
export function resolveReceiptAmountCell(reservation: SheetRowReservation): number | '' {
  const hasProof = Boolean(reservation.proof_url && reservation.proof_url.trim());
  if (!hasProof) return '';
  const amount = reservation.receipt_amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) return '';
  return Math.round(amount);
}
```

Ganti array baris (baris 292–297):

```ts
    resolvePaymentMethodCell(reservation, input.publicBaseUrl), // L Metode Bayar
    resolveReceiptAmountCell(reservation),                      // M Bukti Bayar (nominal bukti bayar; '' bila tidak ada)
    sanitizeStaffName(assignedStaffName),                       // N Bidan
    '',                                                         // O Tip
    '',                                                         // P Follow up
    '',                                                         // Q Catatan
```

Update komentar header mapping A–Q dan komentar fungsi format (baris 258–261) ke 17 kolom. Guard `row.length !== SHEET_COLUMN_COUNT` (299–301) tetap.

1B. `sheets-sync.service.ts` — import `SHEET_PROTECTED_COLUMN_INDEXES` di baris 2; ganti baris 306–311:

```ts
      const cells = row
        .map((value, idx) => ({ col: idx + 1, value }))
        .filter((c) => !SHEET_PROTECTED_COLUMN_INDEXES.has(c.col - 1));
```

Biarkan `colIndex: 9` note Kolom I (baris 331, 351).

1C. `sheets-client.ts` — import `SHEET_COLUMN_COUNT` dari `./row-formatter`; ganti baris 171–174:

```ts
    await sheets.spreadsheets.values.clear({
      spreadsheetId,
      range: `${tabName}!A2:${columnLetter(SHEET_COLUMN_COUNT)}1000`,
    });
```

Perbarui komentar baris 102 (`17 → Q`).

1D. Test:
- `tests/unit/sheets-rekapan-formatter.test.ts`: import `SHEET_PROTECTED_COLUMN_INDEXES`, `resolveReceiptAmountCell`; judul baris 77 → `17 kolom A–Q`; pemetaan 107–125: `row[12]=''` (M), `row[13]='Siti'` (N Bidan), `row[14]=''`, `row[15]=''`, `row[16]=''`; edge 162–191 → length 17, `row[12]=''`, `row[13]=EMPTY_CELL`, `row[14..16]=''`; baris 205–217 → cek `row[15]` & `row[16]` untuk status completed/confirmed. Tambah describe `Kolom M` dengan kasus: proof+receipt 250000 → `250000`; proof null walau receipt ada → `''`; proof ada + receipt null/0/-50000/NaN/undefined → `''`; proof ada + payment_method 'Transfer BCA' + receipt null → M `''` & L HYPERLINK; desimal 250000.6 → 250001; proof `'   '` → `''`; kontrak `SHEET_COLUMN_COUNT===17`, protected `[10,14,15,16]`, M(12)/N(13) tidak protected.
- `tests/unit/sheets-sync.service.test.ts`: import `SHEET_COLUMN_COUNT`; baris 180 → `toHaveLength(SHEET_COLUMN_COUNT)`; test 195–210 → assert tidak ditulis `[11,15,16,17]` (K,O,P,Q 1-based), ditulis `[8,9,12,13,14]` (H,I,L,M,N); tambah 3 test: (i) bukti masuk belakangan pada baris existing → `updated[0].cells` col 13 = `150000`; (ii) tanpa bukti → col 13 = `''`; (iii) proof ada receipt null → M `''`.

Gate Fase 1:
```
npx vitest run tests/unit/sheets-rekapan-formatter.test.ts tests/unit/sheets-sync.service.test.ts tests/unit/sheets-proof-hyperlink.test.ts tests/unit/reservation-child-fallback.test.ts
npm run typecheck && npm run build && npm run check:reuse && npm test
```
Acceptance: 4 suite hijau; build/typecheck/check:reuse PASS; tanpa failure baru di `npm test`; grep anti-sisa `16 kolom|A–P|A2:P1000|Set\(\[10, 13, 14, 15\]\)` di `src tests` = 0.
Rollback: `git checkout --` 5 file di atas.

### FASE 2 — Lengkapi `receipt_amount` & enqueue Sheets (verifikasi manual) — wajib Q5=YA

File: `src/services/reservation-payment-verification.service.ts`, `src/services/staff-reservation.service.ts`, `src/routes/admin/reservation-dispatch-payment-proof.subroute.ts`, `tests/unit/staff-payment-validation.test.ts`, `tests/integration/admin-verify-payment.test.ts`, `tests/integration/admin-proof-upload-sheets-enqueue.test.ts` (baru).

2A. `reservation-payment-verification.service.ts` — baris 122–133: tambah `const receiptAmount = Math.round(billing.totalFee);` dan `receipt_amount: receiptAmount,` di data update. Setelah update (sebelum blok LTV baris 135):

```ts
  try {
    const { sheetsSyncService } = await import('./sheets/sheets-sync.service');
    await sheetsSyncService.enqueue(reservationId, tenantId);
  } catch (enqErr: any) {
    console.warn('[ADMIN VERIFY PAYMENT] sheets enqueue failed:', enqErr?.message);
  }
```

2B. `staff-reservation.service.ts`
- Mismatch (1822–1828): tambah `receipt_amount: receivedAmount,`.
- Sebelum return mismatch (1850): bila `(reservation as any).status === 'completed'` → dynamic import + `enqueue(reservationId, tenantId)` best-effort (pola `reservation-dispatch-crud.subroute.ts:798-802`).
- Setelah `const totalPaid = totalCollected;` (1874): `const receiptAmount = Math.max(0, Math.round(totalPaid));`
- Tambah `receipt_amount: receiptAmount,` di `extraData` (1900–1907), fallback update (1914–1921), dan else update (1929–1936).

2C. Route `PUT /api/admin/reservation/:id/proof` — setelah `auditService.logAdminAction` (80–88) sebelum return (90):

```ts
        if ((updated as any).status === 'completed') {
          import('../../services/sheets/sheets-sync.service')
            .then(({ sheetsSyncService }) => sheetsSyncService.enqueue(id, tenantId))
            .catch((err: any) => console.warn('[Admin API] sheets enqueue on proof change failed:', err?.message));
        }
```

2D. Test: `staff-payment-validation.test.ts` assert `receipt_amount` = 110000 (match), 120000 (mismatch), dan kasus `amount undefined` → 120000; `admin-verify-payment.test.ts` tambah test `receipt_amount===80000` (purchase 70000, diskon 10000, ongkir 20000) + `enqueueSpy` dipanggil `('res-verify-1','default-tenant')`; test baru `admin-proof-upload-sheets-enqueue.test.ts` (mock `mediaService.savePaymentProof`, `prisma.reservation.findFirst/update`, spy enqueue): status completed → enqueue terpanggil; status confirmed → tidak.

Gate Fase 2:
```
npx vitest run tests/unit/staff-payment-validation.test.ts tests/integration/admin-verify-payment.test.ts tests/integration/admin-proof-upload-sheets-enqueue.test.ts tests/unit/sheets-rekapan-formatter.test.ts tests/unit/sheets-sync.service.test.ts tests/unit/sheets-seam-lifecycle.test.ts tests/unit/customer-payment-proof-mismatch.test.ts
npm run typecheck && npm run build && npm run check:reuse && npm test
```
Acceptance: semua hijau; `receipt_amount` terisi; enqueue terpanggil untuk completed; tanpa failure baru. Rollback: `git checkout --` 3 file src + 2 file test + hapus test baru.

### FASE 3 — Gerbang deteksi layout header tab (anti tulis bergeser)

File: `src/services/sheets/sheets-client.ts`, `src/services/sheets/sheets-sync.service.ts`, `tests/unit/sheets-column-layout.test.ts` (baru).

3A. `sheets-client.ts` — `export const SHEET_LAYOUT_MISMATCH = 'SHEET_LAYOUT_MISMATCH';` setelah baris 88. Di `ensureMonthlyTab` (mulai 121) tambah helper:

```ts
    const assertHeaderLayout = async (resolvedTabName: string): Promise<void> => {
      const res = await sheets.spreadsheets.values.get({
        spreadsheetId,
        range: `${resolvedTabName}!1:1`,
        valueRenderOption: 'FORMATTED_VALUE',
      });
      const header = ((res?.data?.values?.[0] || []) as unknown[]).map((v) => String(v ?? '').trim());
      let lastNonEmpty = header.length - 1;
      while (lastNonEmpty >= 0 && header[lastNonEmpty] === '') lastNonEmpty--;
      const count = header.slice(0, lastNonEmpty + 1).filter((v) => v !== '').length;
      if (count !== SHEET_COLUMN_COUNT) {
        throw new Error(`${SHEET_LAYOUT_MISMATCH}:${resolvedTabName}:${count}`);
      }
    };
```

Panggil di 3 jalur: `found` (sebelum return baris 136), race-path `after` (164–165), dan setelah clear pada tab baru (setelah 171–174 sebelum 176).

3B. `sheets-sync.service.ts` — import `SHEET_LAYOUT_MISMATCH`; tambahkan ke `isDataNotReadyError` (153–156) `|| msg.startsWith(SHEET_LAYOUT_MISMATCH)` (bounded 10 percobaan → `EXCEEDED_MAX_DEFERRALS` + alert).

3C. Test baru `sheets-column-layout.test.ts`: mock `getSheets` (`spreadsheets.get` + `values.get`), kasus header 17 → lolos; header 16 → throw `SHEET_LAYOUT_MISMATCH:okt:16`; trailing sel kosong `['', '', '']` → lolos; values kosong → throw `SHEET_LAYOUT_MISMATCH:okt:0`.

Gate Fase 3:
```
npx vitest run tests/unit/sheets-column-layout.test.ts tests/unit/sheets-proof-hyperlink.test.ts tests/unit/sheets-sync.service.test.ts tests/unit/sheets-seam-lifecycle.test.ts
npm run typecheck && npm run build && npm run check:reuse && npm test
```
Acceptance: 17 lolos, 16/kosong throw; `npm test` tanpa failure baru. Rollback: `git checkout --` 2 file src + hapus test baru.

### FASE 4A — Dokumentasi (wajib)

- `docs/FEATURE_INVENTORY.md:284` update deskripsi Google Sheets Sync (17 kolom A–Q, Kolom M Bukti Bayar nominal `receipt_amount`, kontrak `SHEET_COLUMNS`/`SHEET_PROTECTED_COLUMN_INDEXES`, gerbang `SHEET_LAYOUT_MISMATCH`) + tambah 1 baris di tabel §12 (mulai baris 330) tanggal `2026-12-28`.
- `docs/KNOWN_ISSUES.md`: entri baru #413 setelah baris 4 (sebelum `## 412`): status FIXED IN SOURCE (lokal, belum deploy), gejala/akar (pergeseran M–P→N–Q, proteksi hafalan, clear range hardcode, jalur manual tanpa `receipt_amount`/enqueue), perbaikan+test, sisa risiko (tab lama/`_TEMPLATE` di luar kendali kode, backfill, upload manual tanpa nominal), dan catatan tech debt pre-existing `setCellNote` memakai `rowIndex: existingRow` padahal target `targetRowIndex` (`sheets-sync.service.ts:324-334`, di luar scope).
- `CHANGELOG.md`: entri baru di bawah `## [Unreleased]` (baris 7).
- `docs/MODULE_INDEX.md`: tidak diubah (tidak ada modul kanonis baru; reuse `row-formatter.ts`).

### FASE 4B — KONDISIONAL (hanya Q7=YA) Backfill baris lama

Script tipis `src/scripts/backfill-sheet-bukti-bayar.ts` (pola `src/scripts/reconcile-payment-proof-rows.ts`): default dry-run query `reservation` completed + `proof_url not null` + `receipt_amount > 0` + `sheets_row_index not null`; `--apply --confirm=BACKFILL_SHEET_BUKTI_BAYAR_CONFIRMED` memanggil `sheetsSyncService.syncReservation` per id. Dry-run dulu, konfirmasi user, baru apply. Acceptance: tidak append baris baru; kolom O/P/Q manual utuh.

### Gate akhir
```
npm run typecheck && npm run build && npm run check:reuse
npx vitest run tests/unit/sheets-rekapan-formatter.test.ts tests/unit/sheets-sync.service.test.ts tests/unit/sheets-proof-hyperlink.test.ts tests/unit/sheets-column-layout.test.ts tests/unit/sheets-seam-lifecycle.test.ts tests/unit/reservation-child-fallback.test.ts tests/unit/staff-payment-validation.test.ts tests/integration/admin-verify-payment.test.ts
npm test
```

## 5. Risks & rollback

- Risiko tertinggi — tab lama 16 kolom: tanpa Fase 3 penulisan bergeser; dengan Fase 3 sinkron ditolak (outbox bounded-defer → failed + alert) sampai tab disunting. Mitigasi: user lengkapi `_TEMPLATE` + semua tab aktif (Q2).
- Edge cases wajib diuji: tanpa bukti (receipt tetap ada) → `''`; bukti ada nominal null/0/negatif/NaN/undefined → `''`; `proof_url` spasi saja; desimal dibulatkan; bukti masuk belakangan (update path M terisi, O/P/Q manual aman, N Bidan ter-update); bukti ada metode kosong → L `=HYPERLINK(…,"Bukti Bayar")` + M nominal; tab 16/header kosong → `SHEET_LAYOUT_MISMATCH`.
- Perubahan data keuangan di Fase 2 (Q5): `receipt_amount` = nominal riil/total terverifikasi; `purchase_value` gross & CAPI tidak berubah.
- Tidak ada perubahan endpoint/dashboard/schema DB/`TenantSheetsConfig`.
- Temuan sampingan pre-existing `setCellNote` (`sheets-sync.service.ts:324-334`) dicatat di KNOWN_ISSUES, tidak diubah di plan ini.
- Rollback total: `git checkout --` semua file src/test/docs yang disentuh + hapus test baru & script backfill (bila dibuat).

## 6. Status / BLOCKED

- BLOCKED-1: isi header baris 1 tiap tab (`_TEMPLATE` + semua tab bulan) tidak bisa diverifikasi tanpa Google Sheets/DB live.
- BLOCKED-2: distribusi `receipt_amount` reservasi completed bulan berjalan (SQL Fase 0).
- BLOCKED-3: uji tulis end-to-end ke spreadsheet asli (butuh OAuth tenant + `is_enabled=true`).
- BLOCKED-4: file plan ditulis oleh orchestrator (planner read-only penuh).
- Eksekusi kode menunggu approval eksplisit user + jawaban Q1–Q7.
