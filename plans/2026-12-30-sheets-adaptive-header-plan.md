# Plan — Validasi Header Google Sheets Adaptif (kontrak posisi A–Q, tahan rename admin)

Tanggal: 2026-12-30
Status: MENUNGGU PERSETUJUAN USER (belum ada kode/data yang diubah)
Repo lokal acuan: `C:\Users\User\Documents\chatbot AG` (HEAD `2e1b88bc`)
Commit live acuan: `7590f4a65bfd3889f020b4efac741af4ad2a4925` (`origin/live/deploy-396-20261221`)

---

## 1. Apa yang terjadi / bukti investigasi

1. **Kode live berbeda dari lokal.** `origin/live/deploy-396-20261221` = `7590f4a6` = merge `origin/master` (`2e1b88bc`) ke `tmp/live-merge-417`. `2e1b88bc` adalah ancestor dari `7590f4a6`. Selisih hanya 3 file (+105/−7):
   - `src/services/sheets/row-formatter.ts:32-47` (live) menambah `export const SHEET_HEADER_LABELS` + invariant panjang 17.
   - `src/services/sheets/sheets-client.ts:3, 116-124, 146-171` (live) menambah `normalizeHeaderLabel` dan validasi **teks nama header** A–Q (`SHEET_HEADER_LABELS`) di `assertHeaderLayout`.
   - `tests/unit/sheets-column-layout.test.ts` (live) menambah 4 test nama header + mengubah test kontrak.
   - `sheets-sync.service.ts` identik di kedua commit (`isDataNotReadyError` baris 154-157 mencakup `SHEET_LAYOUT_MISMATCH`; `requeueFailed` baris 449-460; `MAX_ATTEMPTS = 10` baris 138).
   - Sumber: verifikasi read-only `git diff 2e1b88bc..7590f4a6`, `git log --oneline 2e1b88bc..7590f4a6` (commit `9535b607`, `b588de9e`, `316184ca`, `7590f4a6`), dan `git show 7590f4a6:...`.
2. **Validasi live yang memblokir (bukti log live):** `SHEET_LAYOUT_MISMATCH:Des:header:P:Column 19`. Format error berasal dari live `sheets-client.ts:163-169`: loop `i=0..16`, membandingkan `normalizeHeaderLabel(actual)` dengan `normalizeHeaderLabel(SHEET_HEADER_LABELS[i])`, melempar `${SHEET_LAYOUT_MISMATCH}:${tab}:header:${columnLetter(i+1)}:${actual}`.
3. **Header tab `Des` (A1:Q1) saat ini:** `Tanggal, Hari, Customer, Lokasi, Bayi/Layanan, Tipe Customer, Layanan Detail, Ongkir, Total, Diskon, Harga akhir, Metode Bayar, bukti bayar, Bidan, Tip, Column 19, Nominal Catatan ` — A–O cocok kontrak; P dan Q di-rename admin (`Column 19`, `Nominal Catatan `). `_TEMPLATE` masih 17 kolom kanonis. Admin menyatakan spreadsheet agile → header TIDAK akan dikembalikan; kode yang menyesuaikan.
4. **Dampak:** outbox `sheets_sync_outbox` = 456 done, 10 pending, 3 failed (`EXCEEDED_MAX_DEFERRALS: SHEET_LAYOUT_MISMATCH:Des:header:P:Column 19`). 13 reservasi completed belum punya `sheets_row_index`/`sheets_synced_at`: 5 tgl 28/12 (Fierda 08:00, Rina 11:00, Gita 13:30, Devi 13:30, Nina 15:00) dan 8 tgl 29/12 (ifa 08:00, Rizka 09:00 [pending], lutfiah 09:30 [failed], achmad iqbal mubarrok 10:00, Bela 10:30, Devi 11:00 [failed], Marisa 13:00, ixora 13:30 [failed]). Worker/cron sehat; Google connected.
5. **Alur sinkron:** `reservation-lifecycle.service.ts:532-539` enqueue → `sheets_sync_outbox` → worker cron (`cron.service.ts:135-156` → `runSheetsSyncWorker`, `SEPARATE_WORKER=true` di container `wa-clinic-bot-worker-1`) → `processOutbox` (`sheets-sync.service.ts:189-242`) → `syncReservation` (`248-355`) → `ensureMonthlyTab` (validasi header) → `formatReservationToRow` (17 kolom A–Q, `row-formatter.ts:286-328`, proteksi K/O/P/Q) → `appendRow`/`updateCells` (`sheets-client.ts:228-295` live). Endpoint requeue: `POST /api/admin/integrations/google/sheets/outbox/requeue` (`src/routes/admin/google-integration.subroute.ts:374-399`).
6. **Catatan:** 2 baris tanggal 28/12 sudah ada di tab `Des` padahal 13 reservasi di atas `sheets_row_index=NULL` → wajib diagnostic read-only di Fase 0 sebelum pemulihan; jangan asumsikan duplikat/ bukan duplikat.

## 2. Akar masalah & desain solusi fondasional

**Akar masalah sistemik (lintas lapisan):**
- **Kontrak data dicampur dengan label presentasi.** Kontrak sebenarnya adalah **posisi 17 kolom A–Q** (`row-formatter.ts:11-36` — kolom mana ditulis ke index mana; `appendRow`/`updateCells` menulis berdasarkan posisi/nomor kolom). Sebaliknya, teks header baris 1 adalah **milik admin** (boleh di-rename kapan pun — "spreadsheet agile").
- **Commit live `b588de9e` menjadikan label header sebagai kontrak keras** (`SHEET_HEADER_LABELS` + perbandingan teks di `assertHeaderLayout`). Satu rename kosmetik (P/Q) membuat `ensureMonthlyTab` throw untuk seluruh tab bulan itu.
- **Klasifikasi error memperparah:** `SHEET_LAYOUT_MISMATCH` masuk `isDataNotReadyError` (`sheets-sync.service.ts:154-157`), sehingga outbox di-defer berulang (15 menit × 10 percobaan) lalu dead-letter (`failed`) + alert. Semua reservasi completed bulan itu berhenti masuk sheet.
- **Tidak ada jalur "label drift non-fatal":** sistem tidak membedakan "tab salah/rusak struktur" dari "label di-rename".

**Desain solusi yang dipilih (fondasional, posisional):**
1. **Kontrak tulis = posisi A–Q (17 kolom)**, sudah menjadi sumber kebenaran di `row-formatter.ts` (`SHEET_COLUMN_COUNT = 17`). Penulisan tetap posisional (`appendRow` range `A..columnLetter(row.length)`, `updateCells` nomor kolom) — tidak ada perubahan mapping data.
2. **Hapus total kontrak keras teks header:** hapus `SHEET_HEADER_LABELS` (live `row-formatter.ts:32-47`) dan validasi nama header + `normalizeHeaderLabel` (live `sheets-client.ts:116-124, 160-170`). Jangan menambahkan daftar nama baru/alias (dilarang solusi per-kasus "Column 19"/"Nominal Catatan").
3. **Gerbang struktural minimal dipertahankan (tidak bergantung teks label):** `assertHeaderLayout` tetap membaca `tab!1:1`, lalu hanya menolak bila **jumlah sel header tak kosong pada 17 kolom pertama (A–Q) ≠ 17** (`SHEET_LAYOUT_MISMATCH:<tab>:<count>`). Ini:
   - lolos untuk rename teks bebas apa pun (termasuk `Column 19`, `Nominal Catatan `, huruf kecil/besar, spasi, emoji) karena teks tidak dibandingkan;
   - tetap menolak tab layout lama 16 kolom (`:16`) dan tab tanpa baris header (`:0`) — mencegah tulis bergeser ke tab era lama;
   - kolom manual admin di kanan Q (R+) tetap diabaikan.
4. **Trade-off jujur (risiko residual):** bila admin **menyisipkan/menghapus/menukar urutan kolom** (bukan sekadar rename), penulisan posisional bisa salah kolom dan kode tidak bisa mendeteksinya tanpa kembali mengikat diri ke teks header. Mitigasi: (a) dokumentasikan kontrak posisi A–Q ke admin (perubahan struktur kolom harus dikoordinasikan); (b) `reconcileRowIndex` tetap memverifikasi nama customer di kolom C sebelum update baris existing; (c) gerbang struktural menolak tab dengan <17 kolom header; (d) dicatat di `docs/KNOWN_ISSUES.md` #418 sebagai batas yang diterima. Tidak ada perubahan pada nilai sel data: `formatReservationToRow` tetap 17 sel; K/O/P/Q tetap protected; `appendRow`/`updateCells` positional tetap.
5. **Tidak ada dependency baru, tidak ada migrasi DB, tidak ada endpoint/UI baru.** Semua modul yang dipakai sudah ada (`src/services/sheets/sheets-client.ts`, `row-formatter.ts`, `sheets-sync.service.ts`, test `tests/unit/sheets-column-layout.test.ts`).

## 3. Fase-fase pelaksanaan (staged, micro-tasks)

Semua perintah dari root repo (`C:\Users\User\Documents\chatbot AG`). Tiap fase berhenti di regression gate sebelum lanjut. Fase 0–3 = repo lokal + push branch (setelah approval plan). Fase 4 = live = **MENUNGGU APPROVAL EKSPLISIT TERPISAH**.

### FASE 0 — Verifikasi kode live vs lokal, penyelarasan branch, baseline, diagnostik data (READ-ONLY; tanpa edit)

**Tujuan:** pastikan markas perubahan = kode live `7590f4a6` (bukan lokal `2e1b88bc`), kumpulkan bukti data untuk pemulihan.

**Langkah:**
- 0.1 Refresh ref & verifikasi topologi (read-only):
  - `git fetch origin`
  - `git rev-parse origin/live/deploy-396-20261221` → harus `7590f4a65bfd3889f020b4efac741af4ad2a4925`
  - `git log --oneline 2e1b88bc..7590f4a6` → harus memuat `b588de9e fix(sheets): validasi nama header A-Q...`
  - `git diff --stat 2e1b88bc..7590f4a6` → hanya 3 file (`row-formatter.ts`, `sheets-client.ts`, `tests/unit/sheets-column-layout.test.ts`).
  - Bila berbeda (remote bergerak / commit beda) → **STOP**, laporkan & revisi plan.
- 0.2 Verifikasi live server read-only (SSH):
  - `ssh klinik-server-baru "cd /opt/wa-clinic-bot && git log -1 --format='%H %s' && git rev-parse --abbrev-ref HEAD && git status --porcelain && git status --porcelain -- src/services/sheets tests/unit/sheets-column-layout.test.ts && git rev-parse HEAD:src/services/sheets/sheets-client.ts HEAD:src/services/sheets/row-formatter.ts && grep -n 'SHEET_HEADER_LABELS\|normalizeHeaderLabel\|header:' src/services/sheets/sheets-client.ts src/services/sheets/row-formatter.ts"`
  - Bandingkan blob hash live dengan lokal: `git rev-parse origin/live/deploy-396-20261221:src/services/sheets/sheets-client.ts` dan `git rev-parse origin/live/deploy-396-20261221:src/services/sheets/row-formatter.ts`.
  - Ekspektasi: live HEAD `7590f4a6...`, status sheets/tests bersih (hanya `M docker-compose.yml` di luar scope), blob hash cocok, grep menemukan `SHEET_HEADER_LABELS`/`normalizeHeaderLabel`.
- 0.3 Buat branch kerja di atas commit live:
  - `git switch -c fix/sheets-adaptive-header-20261230 7590f4a6`
  - `git rev-parse HEAD` → `7590f4a6...`; `git status --short` → catat file untracked debug (`_tmp_patch.py`, `tmp-dbg*.mjs`, `tests/unit/_dbg.test.ts`) — JANGAN dihapus/di-commit.
- 0.4 Baseline test (sebelum perubahan):
  - `npm run typecheck`
  - `npx vitest run tests/unit/sheets-column-layout.test.ts tests/unit/sheets-sync.service.test.ts tests/unit/sheets-rekapan-formatter.test.ts tests/unit/sheets-seam-lifecycle.test.ts tests/integration/admin-proof-upload-sheets-enqueue.test.ts`
  - `npm test > logs/baseline-sheets-adaptive-20261230.txt 2>&1` — catat nama test yang gagal agar bisa dibandingkan (revert-and-rerun rule).
- 0.5 Diagnostik DB live (READ-ONLY) — daftar 13 reservasi + status outbox:
  - `ssh klinik-server-baru "cd /opt/wa-clinic-bot && docker compose exec -T postgres psql -U postgres -d wa_clinic_db -c \"SELECT o.reservation_id, c.name, r.booking_date, o.status, o.attempts, o.next_retry_at, o.last_error, r.sheets_tab_name, r.sheets_row_index FROM sheets_sync_outbox o JOIN reservations r ON r.id=o.reservation_id LEFT JOIN customers c ON c.id=r.customer_id WHERE o.tenant_id='default-tenant' AND o.status IN ('pending','failed','processing') ORDER BY r.booking_date, r.created_at;\""`
  - `ssh klinik-server-baru "cd /opt/wa-clinic-bot && docker compose exec -T postgres psql -U postgres -d wa_clinic_db -c \"SELECT status, count(*) FROM sheets_sync_outbox WHERE tenant_id='default-tenant' GROUP BY status ORDER BY status;\""`
- 0.6 Baca tab `Des` read-only (baris 1 + baris tanggal 28–29 Des) untuk memetakan 2 baris existing:
  - Jalankan via container app (Node 20 fetch/googleapis sudah ada):
    `ssh klinik-server-baru 'cd /opt/wa-clinic-bot && docker compose exec -T app node -e "const {prisma}=require(''./dist/db/client'');const {googleSheetsGateway}=require(''./dist/services/sheets/sheets-client'');(async()=>{const cfg=await prisma.tenantSheetsConfig.findUnique({where:{tenant_id:''default-tenant''}});const id=cfg.yearly_file_ids[''2026''];const s=await googleSheetsGateway.getSheets(''default-tenant'');const res=await s.spreadsheets.values.get({spreadsheetId:id,range:''Des!A1:Q300'',valueRenderOption:''FORMATTED_VALUE''});const rows=res.data.values||[];rows.forEach((r,i)=>{const d=String(r[0]||'''');if(i===0||/2026-12-2[89]|2[89][\/-]12[\/-]2026/.test(d))console.log((i+1)+'' ''+JSON.stringify(r));});process.exit(0);})().catch(e=>{console.error(e);process.exit(1);});"'`
  - (Bila quoting PowerShell berbeda, tulis JS ke `node -e` satu baris; jangan menulis file baru.) JANGAN mencetak ID spreadsheet lengkap ke laporan.
  - Output dipakai untuk menentukan: apakah 2 baris 28/12 cocok dengan salah satu dari 13 reservasi (nama+tanggal), atau baris lain; catat row index-nya.
- 0.7 Rekam `git rev-parse HEAD` live (untuk rollback) dan status container (`docker ps`).

**Acceptance Fase 0:**
- [ ] Live HEAD = `7590f4a6...`; blob hash `sheets-client.ts`/`row-formatter.ts` live = local ref; tidak ada modifikasi live pada file sheets/tests.
- [ ] Branch kerja dibuat dari `7590f4a6`; baseline test tercatat.
- [ ] Daftar 13 reservasi + 3 failed + 10 pending + pemetaan 2 baris existing di `Des` terdokumentasi (row index + nama).
- [ ] Tidak ada perubahan file/DB.
**Rollback:** nihil (read-only). Bila verifikasi gagal → STOP & revisi plan.

### FASE 1 — Patch validasi header adaptif (source + test di commit yang sama; live = `7590f4a6`)

**Tujuan:** hapus kontrak keras teks header, sisakan gerbang struktural 17 kolom; tahan rename admin.

**File:**
- `src/services/sheets/row-formatter.ts`
- `src/services/sheets/sheets-client.ts`
- `tests/unit/sheets-column-layout.test.ts`

**Micro-tasks:**

**1A. `src/services/sheets/row-formatter.ts`** — hapus blok live baris 32–47 (JSDoc + `SHEET_HEADER_LABELS` + `if (SHEET_HEADER_LABELS.length !== SHEET_COLUMN_COUNT) throw`). Hasil akhir bagian atas:
```ts
const SHEET_COLUMNS: readonly SheetColumnKey[] = [
  'tanggal', 'hari', 'customer', 'lokasi', 'bayi_layanan', 'tipe_customer',
  'layanan_detail', 'ongkir', 'total', 'diskon', 'harga_akhir', 'metode_bayar',
  'bukti_bayar', 'bidan', 'tip', 'follow_up', 'catatan',
];
export const SHEET_COLUMN_COUNT = SHEET_COLUMNS.length; // 17

const PROTECTED_COLUMN_KEYS: readonly SheetColumnKey[] = ['harga_akhir', 'tip', 'follow_up', 'catatan'];
```
(Tidak ada simbol `SHEET_HEADER_LABELS` tersisa; `SHEET_COLUMN_COUNT` tetap 17.)

**1B. `src/services/sheets/sheets-client.ts`**
- Baris 3 (live): `import { SHEET_COLUMN_COUNT, SHEET_HEADER_LABELS } from './row-formatter';` → `import { SHEET_COLUMN_COUNT } from './row-formatter';`
- Hapus blok `normalizeHeaderLabel` live baris 116–124 (beserta komentar JSDoc-nya).
- Ganti seluruh `assertHeaderLayout` (live baris 146–171) dengan:
```ts
    const assertHeaderLayout = async (resolvedTabName: string): Promise<void> => {
      const res = await sheets.spreadsheets.values.get({
        spreadsheetId,
        range: `${resolvedTabName}!1:1`,
        valueRenderOption: 'FORMATTED_VALUE',
      });
      const header = ((res?.data?.values?.[0] || []) as unknown[]).map((v) => String(v ?? '').trim());
      // Kontrak data = POSISI kolom A-Q (SHEET_COLUMN_COUNT). Teks label header milik
      // admin (spreadsheet agile) dan boleh di-rename kapan pun -> teks TIDAK divalidasi.
      // Gerbang struktural minimal: 17 kolom pertama (A-Q) wajib punya sel header tak kosong
      // (menolak tab layout lama <17 kolom / baris header kosong). Kolom manual admin di
      // kanan Q (R+) diabaikan.
      const first17 = header.slice(0, SHEET_COLUMN_COUNT);
      const count = first17.filter((v) => v !== '').length;
      if (count !== SHEET_COLUMN_COUNT) {
        throw new Error(`${SHEET_LAYOUT_MISMATCH}:${resolvedTabName}:${count}`);
      }
    };
```
- Error string tidak berubah untuk kasus struktural (`SHEET_LAYOUT_MISMATCH:<tab>:<count>`), sehingga `isDataNotReadyError` (`sheets-sync.service.ts:154-157`) tetap men-defer error struktural (bounded 10 attempts → alert dead-letter) — perilaku untuk tab lama/rusak tidak berubah.

**1C. Integritas referensi (anti dangling)** — sebelum & sesudah edit jalankan:
- `git grep -n "SHEET_HEADER_LABELS\|normalizeHeaderLabel\|:header:" -- src tests packages scripts` → sebelum edit hanya 3 file (row-formatter, sheets-client, test); setelah edit HARUS 0 hasil.

**1D. `tests/unit/sheets-column-layout.test.ts`**
- Baris 3 (live): `import { SHEET_COLUMN_COUNT, SHEET_HEADER_LABELS } from '../../src/services/sheets/row-formatter';` → `import { SHEET_COLUMN_COUNT } from '../../src/services/sheets/row-formatter';`
- Hapus blok test live-only mulai baris 230 (`it('header benar dengan "bukti bayar" huruf kecil...')`) sampai akhir file (baris 292) dan ganti dengan blok berikut:
```ts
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
```
- Test lama yang WAJIB tetap ada & hijau: header 17 lolos; header 16 → `SHEET_LAYOUT_MISMATCH:okt:16`; trailing sel kosong lolos; values kosong/undefined → `:0`; 18 kolom/kolom admin R+ lolos; spasi padding lolos; hole header → `:16`; tab A–P + Q kosong → `:16`; new tab & race path cek header setelah clear.

**Acceptance Fase 1:**
- [ ] `git grep -n "SHEET_HEADER_LABELS\|normalizeHeaderLabel\|:header:" -- src tests packages scripts` = 0 hasil.
- [ ] `npm run typecheck` PASS (tidak ada import/export dangling).
- [ ] `npx vitest run tests/unit/sheets-column-layout.test.ts` PASS (semua test termasuk 5 test baru).
**Rollback Fase 1:** `git restore src/services/sheets/row-formatter.ts src/services/sheets/sheets-client.ts tests/unit/sheets-column-layout.test.ts` (kembali ke `7590f4a6`).

### FASE 2 — Verifikasi adversarial tambahan + regression gate penuh

**Tujuan:** bukti bahwa rename tidak lagi memblokir, struktur lama tetap ditolak, tidak ada regresi di suite lain.

**Langkah:**
- 2.1 Tambah 2 edge-case adversarial di `tests/unit/sheets-column-layout.test.ts` (setelah test `:0` yang ada atau di blok akhir):
```ts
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
```
- 2.2 Jalankan gate (PowerShell, dari root):
  - `npm run typecheck`
  - `npm run build`
  - `npm run check:reuse`
  - `npm run check:architecture`
  - `npm run check:silent-catch`
  - `npx vitest run tests/unit/sheets-column-layout.test.ts tests/unit/sheets-sync.service.test.ts tests/unit/sheets-rekapan-formatter.test.ts tests/unit/sheets-proof-hyperlink.test.ts tests/unit/sheets-seam-lifecycle.test.ts tests/unit/sheets-backfill-bukti-bayar-filter.test.ts tests/integration/admin-proof-upload-sheets-enqueue.test.ts`
  - `npm test > logs/after-sheets-adaptive-20261230.txt 2>&1`
- 2.3 Bandingkan daftar failure `npm test` dengan baseline Fase 0. Untuk setiap failure baru: buktikan pre-existing via revert-and-rerun (restore 3 file ke `7590f4a6`, jalankan test yang sama, harus tetap gagal; lalu pasang kembali patch). Jangan klaim pre-existing tanpa bukti.
- 2.4 Ukur ulang: pastikan `npm run build` menghasilkan `dist/services/sheets/sheets-client.js` tanpa `SHEET_HEADER_LABELS` (boleh cek `Select-String -Path dist/services/sheets/sheets-client.js -Pattern "SHEET_HEADER_LABELS"` → 0).

**Acceptance Fase 2:**
- [ ] Semua perintah gate di 2.2 selesai; `typecheck`, `build`, targeted suite, `check:reuse`, `check:architecture`, `check:silent-catch` PASS (0 pelanggaran baru; bila ada failure pre-existing, ada bukti revert-and-rerun).
- [ ] Full `npm test` tanpa failure baru dibanding baseline.
- [ ] Test rename `Des` + variasi rename + struktur 16/0/hole tetap sesuai.
**Rollback Fase 2:** `git restore tests/unit/sheets-column-layout.test.ts` lalu ulangi 1D (atau restore seluruh 3 file ke `7590f4a6`).

### FASE 3 — Dokumentasi + commit + push branch (repo saja; belum deploy)

**File:**
- `CHANGELOG.md` (tambah entri di bawah `## [Unreleased]`, paling atas)
- `docs/KNOWN_ISSUES.md` (tambah `## 418.` setelah baris header sebelum `## 417.`)
- `docs/FEATURE_INVENTORY.md` (update deskripsi Google Sheets Sync baris 285 + tambah baris tabel §12)
- `plans/2026-12-30-sheets-adaptive-header-plan.md` (file plan ini)

**Micro-tasks:**
- 3.1 `CHANGELOG.md` — sisipkan sebelum entri `#### 2026-12-29 - Live Chat...`:
```md
#### 2026-12-30 - Google Sheets Sync: Validasi header adaptif — tahan rename label admin (#418, LOKAL — siap deploy)

- **Konteks:** Live `7590f4a6` (commit `b588de9e`) memvalidasi **teks nama header A-Q** (`SHEET_HEADER_LABELS`) di `assertHeaderLayout` (`src/services/sheets/sheets-client.ts`). Admin me-rename header tab `Des` (P="Column 19", Q="Nominal Catatan ") → `SHEET_LAYOUT_MISMATCH:Des:header:P:Column 19` → outbox defer 10x → dead-letter (10 pending, 3 failed; 13 reservasi completed belum masuk sheet). Admin menegaskan spreadsheet agile: header tidak dikembalikan. Plan: `plans/2026-12-30-sheets-adaptive-header-plan.md`. Known Issue: #418.
- **Perubahan:** `src/services/sheets/row-formatter.ts` hapus `SHEET_HEADER_LABELS`; `src/services/sheets/sheets-client.ts` hapus `normalizeHeaderLabel` + loop perbandingan nama header. `assertHeaderLayout` kini hanya gerbang struktural: 17 kolom pertama (A-Q) wajib punya sel header tak kosong (`SHEET_LAYOUT_MISMATCH:<tab>:<count>`); teks label bebas di-rename admin. Kontrak data tetap posisi 17 kolom A-Q (`SHEET_COLUMN_COUNT=17`, proteksi K/O/P/Q) — tidak ada perubahan format baris/penulisan. `isDataNotReadyError` tetap men-defer mismatch struktural (bounded).
- **Test:** `tests/unit/sheets-column-layout.test.ts` — regresi tab `Des` ter-rename lolos, 17 header bebas, kolom A rename, variasi kapitalisasi/spasi/slash, whitespace-only ditolak, Q spasi ditolak; test 16 kolom/kosong/hole/kolom ekstra tetap. Gate: `npm run typecheck` + `npm run build` + `npm run check:reuse` + `npm run check:architecture` + `npm run check:silent-catch` + targeted suite + full `npm test` (lihat log `logs/after-sheets-adaptive-20261230.txt`).
- **Status deploy:** BELUM DEPLOY. Butuh approval eksplisit user + deploy app & worker (`--no-deps`, tanpa menyentuh WAHA) + pemulihan outbox (10 pending auto-retry; 3 failed requeue via endpoint) + verifikasi 13 baris.
```
- 3.2 `docs/KNOWN_ISSUES.md` — sisipkan sebelum `## 417.`:
```md
## 418. [Sheets Sync] Validasi nama header keras memblokir sinkronisasi saat admin rename kolom (2026-12-30, FIXED IN SOURCE — lokal, siap deploy)

- **Status:** FIXED IN SOURCE (lokal, branch di atas live `7590f4a6`; belum deploy). Data 13 reservasi belum dipulihkan (menunggu deploy + approval).
- **Gejala:** Outbox `sheets_sync_outbox` 10 pending + 3 failed `EXCEEDED_MAX_DEFERRALS: SHEET_LAYOUT_MISMATCH:Des:header:P:Column 19`; 13 reservasi completed (5 tgl 28/12, 8 tgl 29/12) tidak masuk tab `Des` (`sheets_row_index` NULL). Worker/cron/Google sehat.
- **Akar masalah (terbukti kode live):** commit `b588de9e` (di `7590f4a6` live, tidak ada di lokal `2e1b88bc`) menambah `SHEET_HEADER_LABELS` (`row-formatter.ts:32-47`) dan membandingkan teks header A-Q di `assertHeaderLayout` (`sheets-client.ts:160-170`). Admin me-rename P/Q tab `Des` → mismatch → `SHEET_LAYOUT_MISMATCH` masuk `isDataNotReadyError` → defer 10x → dead-letter. Label header (presentasi milik admin) dijadikan kontrak keras, padahal kontrak data sebenarnya adalah posisi kolom A-Q.
- **Perbaikan:** hapus `SHEET_HEADER_LABELS` + `normalizeHeaderLabel` + loop nama header; `assertHeaderLayout` hanya gerbang struktural (17 sel header tak kosong di A-Q). Test regresi tab `Des` ter-rename + variasi rename + edge case.
- **Batas diterima / sisa risiko:** rename teks apa pun aman; bila admin menyisipkan/menghapus/menukar urutan kolom (bukan rename), penulisan posisional bisa salah kolom dan tidak terdeteksi kode (tanpa mengikat ulang ke teks header). Koordinasikan perubahan struktur kolom; `reconcileRowIndex` tetap cek nama customer kolom C. Sel header tidak boleh dikosongkan (count 17 wajib).
- **Pemulihan data (menunggu approval):** deploy app+worker → 10 pending auto-retry; 3 failed via `POST /api/admin/integrations/google/sheets/outbox/requeue`; untuk baris yang sudah ada di sheet (2 baris 28/12) set `sheets_row_index/tab/spreadsheet_id` terkontrol sebelum retry agar update (bukan append duplikat); verifikasi 13 reservasi punya row index & tidak duplikat.
- **Rujukan:** Plan `plans/2026-12-30-sheets-adaptive-header-plan.md`; commit live `7590f4a6` (`b588de9e`); file `src/services/sheets/row-formatter.ts`, `src/services/sheets/sheets-client.ts`, `tests/unit/sheets-column-layout.test.ts`.
```
- 3.3 `docs/FEATURE_INVENTORY.md`:
  - Ganti deskripsi sel Google Sheets Sync (baris 285) bagian akhir `Gerbang layout SHEET_LAYOUT_MISMATCH ... (anti tulis bergeser).` menjadi: `Gerbang layout struktural SHEET_LAYOUT_MISMATCH (sheets-client.ts/ensureMonthlyTab): hanya menolak bila 17 kolom pertama (A-Q) tidak semuanya punya sel header tak kosong (tab <17 kolom/baris header kosong); teks nama header tidak divalidasi sehingga admin bebas rename kolom (spreadsheet agile). Kontrak data = posisi A-Q.`
  - Tambah baris baru di tabel §12 (paling atas, sebelum baris `**2026-12-29**` pertama): `| **2026-12-30** | Google Sheets Sync — Validasi header adaptif (tahan rename admin) (#418) | Hapus validasi teks header `SHEET_HEADER_LABELS`; `assertHeaderLayout` jadi gerbang struktural 17 kolom A-Q (sel header tak kosong); teks label bebas di-rename admin; test regresi tab `Des` + adversarial rename; tanpa perubahan format baris/proteksi K,O,P,Q/dependency/migrasi. Belum deploy; pemulihan 13 reservasi menunggu approval. | Plan `plans/2026-12-30-sheets-adaptive-header-plan.md` (#418) |`
- 3.4 (Opsional) `npm run docs:modules` hanya bila `check:reuse`/arsitektur meminta regenerasi; jangan commit perubahan generated yang tidak terkait.
- 3.5 Commit & push branch (hanya setelah approval plan):
  - `git add src/services/sheets/row-formatter.ts src/services/sheets/sheets-client.ts tests/unit/sheets-column-layout.test.ts CHANGELOG.md docs/KNOWN_ISSUES.md docs/FEATURE_INVENTORY.md plans/2026-12-30-sheets-adaptive-header-plan.md`
  - `git diff --cached --stat` (pastikan hanya file di atas; JANGAN commit file untracked debug/_dbg)
  - `git commit -m "fix(sheets): validasi header adaptif — kontrak posisi A-Q, tahan rename admin (#418)"`
  - `git push -u origin fix/sheets-adaptive-header-20261230`

**Acceptance Fase 3:**
- [ ] 4 file dokumentasi/plan terupdate sesuai blok di atas; `git diff 7590f4a6..HEAD --stat` hanya 7 file (3 kode/test + 4 dokumen/plan).
- [ ] Commit di atas `7590f4a6`; branch ter-push; tidak ada file debug ikut ter-commit.
**Rollback Fase 3:** `git restore CHANGELOG.md docs/KNOWN_ISSUES.md docs/FEATURE_INVENTORY.md` sebelum commit; setelah push, `git revert <sha>` (JANGAN force-push).

### FASE 4 — Deploy live + pemulihan 13 reservasi + verifikasi sheet (⚠️ MENUNGGU APPROVAL EKSPLISIT USER — jangan jalankan tanpa approval tertulis)

**Tujuan:** deploy kode adaptif ke app+worker live, pulihkan 13 reservasi tanpa duplikat, verifikasi.

**Preconditions:**
- [ ] User memberi approval eksplisit tertulis (Confirmation Gate AGENTS). Plan ini tidak mengeksekusi apa pun.
- [ ] Deploy ini TIDAK menyentuh WAHA (hanya `app` + `worker` dengan `--no-deps`); tetap ikuti `docs/LIVE_SERVER_DEPLOY.md` (jangan `docker compose down`, jangan recreate waha, jangan sentuh `M docker-compose.yml`). Tidak ada migrasi DB (tanpa perubahan schema).
- [ ] Fase 0–3 selesai & gate hijau; commit fix sudah di origin.

**Micro-tasks:**

**4A. Pra-deploy: amankan baris existing (WAJIB SEBELUM kode baru naik)**
- Tujuan: mencegah 10 pending auto-retry meng-append duplikat untuk reservasi yang barisnya sudah ada di `Des` (2 baris 28/12 dari Fase 0.6).
- Dari hasil 0.6 + 0.5, buat tabel keputusan:
  - Bila 2 baris existing cocok (tanggal+nama) dengan reservasi target → catat `<ID>` dan `<ROW_INDEX>`.
  - Bila ambiguous (2 baris cocok nama sama) / tidak jelas → **STOP**, minta keputusan user.
- Backup + set ref (contoh; jalankan via `docker compose exec -T postgres psql -U postgres -d wa_clinic_db`, butuh approval DB):
```sql
BEGIN;
CREATE TABLE IF NOT EXISTS sheet_ref_backup_20261230 AS
SELECT id, sheets_spreadsheet_id, sheets_tab_name, sheets_row_index, sheets_synced_at, sheets_sync_status
FROM reservations WHERE id IN ('<ID1>', '<ID2>');
UPDATE reservations r
SET sheets_spreadsheet_id = (SELECT yearly_file_ids->>'2026' FROM tenant_sheets_configs WHERE tenant_id='default-tenant'),
    sheets_tab_name = 'Des',
    sheets_row_index = <ROW_INDEX_1>
WHERE r.id = '<ID1>';
-- ulangi untuk <ID2> dst
COMMIT;
```
- (Bila outbox reservasi tsb ternyata sudah `done` sementara `sheets_row_index` NULL:) setelah deploy gunakan `sheetsSyncService.enqueue('<ID>','default-tenant')` via container:
  `ssh klinik-server-baru "cd /opt/wa-clinic-bot && docker compose exec -T app node -e \"require('./dist/services/sheets/sheets-sync.service').sheetsSyncService.enqueue('<ID>','default-tenant').then(()=>{console.log('enqueued');process.exit(0)})\""` — lakukan SETELAH ref di-set agar path update.

**4B. Deploy kode (app + worker)**
- 4B.1 Cek pre-deploy:
  `ssh klinik-server-baru "cd /opt/wa-clinic-bot && git log -1 --oneline && git status --porcelain && docker ps --format '{{.Names}} {{.Status}}'"`
  → HEAD `7590f4a6`, hanya `M docker-compose.yml`, `waha` Up, `app`/`worker`/`postgres`/`redis` healthy.
- 4B.2 Tarik commit fix (ff-only; tidak menyentuh docker-compose.yml):
  `ssh klinik-server-baru "cd /opt/wa-clinic-bot && git fetch origin fix/sheets-adaptive-header-20261230 && git merge --ff-only FETCH_HEAD && git log -1 --oneline && git status --porcelain"`
  → HEAD = commit fix; `M docker-compose.yml` tetap ada; bila gagal → STOP (jangan stash/checkout/reset).
- 4B.3 Rebuild & up HANYA app + worker:
  `ssh klinik-server-baru "cd /opt/wa-clinic-bot && docker compose build app worker && docker compose up -d --no-deps app worker"`
  (Catatan: worker juga wajib rebuild karena cron Sheets berjalan di `wa-clinic-bot-worker-1`; `--no-deps` memastikan postgres/waha/caddy tidak disentuh.)
- 4B.4 Verifikasi boot:
  `ssh klinik-server-baru "cd /opt/wa-clinic-bot && docker compose ps && docker logs --tail 40 wa-clinic-bot-app-1 && docker logs --tail 40 wa-clinic-bot-worker-1"`
  → app healthy, worker up, tidak ada error boot; `wa-clinic-bot-waha-1` masih `Up` dengan durasi lama (tidak restart).
- 4B.5 Smoke test koneksi tab:
  via container app: `POST http://localhost:3000/api/admin/integrations/google/sheets-test`? (endpoint ini menulis cek tab bulan berjalan; tidak menulis baris). Bisa juga panggil:
  `ssh klinik-server-baru "cd /opt/wa-clinic-bot && docker compose exec -T app node -e \"fetch('http://localhost:3000/api/admin/integrations/google/sheets-test',{method:'POST',headers:{'x-api-key':process.env.ADMIN_API_KEY,'content-type':'application/json'},body:JSON.stringify({})}).then(async r=>console.log(r.status,await r.text()))\""`
  → 200 `success:true` (tab Des lolos tanpa `SHEET_LAYOUT_MISMATCH`).

**4C. Tunggu outbox pending (10) diproses otomatis**
- Worker interval default 3 menit (`SHEETS_SYNC_INTERVAL_MINUTES`, `background-crons.ts:321-325`); item pending dengan `next_retry_at` di masa depan menunggu jadwal (maks +15 menit dari defer terakhir).
- Cek log: `ssh klinik-server-baru "cd /opt/wa-clinic-bot && docker logs --since 15m wa-clinic-bot-worker-1 2>&1 | grep -E 'Sheets sync|SHEETS|SHEET_LAYOUT' | tail -40"`
- Cek DB: `... psql -c "SELECT status, count(*) FROM sheets_sync_outbox WHERE tenant_id='default-tenant' GROUP BY status ORDER BY status;"` → target: tidak ada `SHEET_LAYOUT_MISMATCH` baru; count pending turun; failed hanya 3 (sampai requeue).

**4D. Requeue 3 failed (setelah 4C mengonfirmasi fix bekerja)**
- Pastikan `failed` hanya 3 (sesuai Fase 0). Bila ada failed lain yang tidak terduga → STOP & tanya user.
- Panggil endpoint via container app (auth `x-api-key` = `ADMIN_API_KEY` dari env container; header API key dikecualikan dari CSRF guard `admin.route.ts:199-210`):
  `ssh klinik-server-baru "cd /opt/wa-clinic-bot && docker compose exec -T app node -e \"fetch('http://localhost:3000/api/admin/integrations/google/sheets/outbox/requeue',{method:'POST',headers:{'x-api-key':process.env.ADMIN_API_KEY}}).then(async r=>console.log(r.status,await r.text()))\""`
  → 200 `{"success":true,"requeued":3}` (catat angka; audit log `SHEETS_OUTBOX_REQUEUE`).
- Tunggu ≥1 siklus worker (3 menit) lalu cek log & DB (ulangi perintah 4C).

**4E. Verifikasi akhir sheet & DB**
- Query target 13 (pakai ID dari Fase 0):
```sql
SELECT o.reservation_id, c.name, r.booking_date, o.status, o.attempts, o.last_error,
       r.sheets_tab_name, r.sheets_row_index, r.sheets_synced_at
FROM sheets_sync_outbox o
JOIN reservations r ON r.id = o.reservation_id
LEFT JOIN customers c ON c.id = r.customer_id
WHERE o.reservation_id IN ('<ID_1>', ..., '<ID_13>')
ORDER BY r.booking_date, r.created_at;
```
- Acceptance DB: 13/13 `o.status='done'`, `r.sheets_tab_name='Des'`, `r.sheets_row_index IS NOT NULL`, `r.sheets_synced_at IS NOT NULL`, dan `sheets_row_index` unik di antara 13 (tidak ada baris ganda).
- Verifikasi sheet read-only (ulangi skrip 0.6): baris tgl 28/12 (5 customer: Fierda, Rina, Gita, Devi, Nina) dan 29/12 (8: ifa, Rizka, lutfiah, achmad iqbal mubarrok, Bela, Devi, Marisa, ixora) masing-masing muncul **tepat 1 baris** di `Des` dengan tanggal+nama cocok; 2 baris existing tadi ter-update (bukan duplikat); kolom manual K/O/P/Q tidak tertimpa (update path memang memfilter `SHEET_PROTECTED_COLUMN_INDEXES`).
- Cek log: tidak ada `SHEET_LAYOUT_MISMATCH:Des:header` lagi; `[Cron Service] Sheets sync worker: N baris tersinkron.` tercatat.

**Acceptance Fase 4:**
- [ ] Deploy hanya menyentuh `app` + `worker`; WAHA uptime tidak reset; tidak ada migrasi/down.
- [ ] `sheets-test` 200; log worker tidak ada `SHEET_LAYOUT_MISMATCH`.
- [ ] 13 reservasi: outbox done, row_index/tab/synced_at terisi, unik; sheet `Des` berisi tepat 13 baris untuk 13 reservasi (5 + 8), tanpa duplikat; data kolom A–J/L/M/N sesuai DB.
- [ ] Audit log requeue tercatat; tidak ada failed/pending tersisa untuk 13 reservasi.
**Rollback Fase 4:**
- Kode: `git revert <FIX_SHA>` di branch → push → live `git fetch && git merge --ff-only FETCH_HEAD` → `docker compose build app worker && docker compose up -d --no-deps app worker`. JANGAN `git reset --hard` di live (merusak `M docker-compose.yml`).
- Data ref (4A): `UPDATE reservations r SET sheets_spreadsheet_id=b.sheets_spreadsheet_id, sheets_tab_name=b.sheets_tab_name, sheets_row_index=b.sheets_row_index, sheets_synced_at=b.sheets_synced_at, sheets_sync_status=b.sheets_sync_status FROM sheet_ref_backup_20261230 b WHERE r.id=b.id;` (hanya jika perlu; catatan: rollback kode membuat label check kembali memblokir — jangan rollback kode tanpa alasan kuat).
- Bila baris duplikat terlanjur tercipta: STOP, laporkan; hapus manual di sheet hanya setelah approval user (data DB tidak dihapus).

## 4. Risks & rollback (ringkas)

- **Risiko utama solusi:** perubahan struktur kolom (insert/delete/reorder) tidak terdeteksi → penulisan posisional salah kolom. Diterima sebagai trade-off (kebalikan dari label keras yang memblokir); mitigasi: kontrak A–Q didokumentasikan, `reconcileRowIndex` cek nama kolom C, gerbang struktural 17 kolom.
- **Risiko data pemulihan:** 2 baris 28/12 existing + 10 pending auto-retry bisa menghasilkan duplikat bila ref tidak di-set sebelum deploy → ditangani 4A (pre-deploy) + verifikasi 4E.
- **Risiko deploy:** worker juga harus di-rebuild (kalau hanya app, worker lama tetap gagal); `--no-deps` + tanpa `docker compose down` melindungi WAHA; `M docker-compose.yml` live jangan di-reset/stash.
- **Risiko operasional requeue:** endpoint requeue mereset SEMUA outbox `failed` tenant → pastikan hanya 3 sesuai Fase 0 sebelum panggil.
- **Pre-existing gates:** failure full-suite yang sudah ada sebelum patch wajib dibuktikan pre-existing via revert-and-rerun; jangan klaim tanpa bukti.

## 5. Ringkasan file yang disentuh

| File | Aksi |
|---|---|
| `src/services/sheets/row-formatter.ts` | hapus `SHEET_HEADER_LABELS` + invariant (live baris 32–47) |
| `src/services/sheets/sheets-client.ts` | hapus import `SHEET_HEADER_LABELS`, `normalizeHeaderLabel` (116–124), loop nama header (160–170); ganti `assertHeaderLayout` |
| `tests/unit/sheets-column-layout.test.ts` | update import, ganti blok test live-only (230–292), tambah edge test whitespace |
| `CHANGELOG.md` | entri 2026-12-30 #418 |
| `docs/KNOWN_ISSUES.md` | entri #418 |
| `docs/FEATURE_INVENTORY.md` | update deskripsi Google Sheets Sync + baris tabel §12 |
| `plans/2026-12-30-sheets-adaptive-header-plan.md` | plan ini |

Tidak ada dependency baru, tidak ada migrasi Prisma, tidak ada endpoint/UI baru, tidak ada perubahan pada `row-formatter` format 17 kolom/proteksi K/O/P/Q.
