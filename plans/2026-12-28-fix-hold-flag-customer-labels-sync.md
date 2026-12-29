# Plan: Sinkronisasi Generik Label WAHA Terpetakan + Perbaikan Dua Sumber Kebenaran Hold/Admin (Termasuk Favorites)

Tanggal: 2026-12-28 · Repo: `C:\Users\User\Documents\chatbot AG` · Scope: **LOKAL saja** (deploy live di luar scope) · Working tree berisi perubahan Plan label 2026-12-24 (#412) uncommitted.

## 1. Apa yang terjadi / bukti investigasi

### 1.1 Gejala
- Customer uji `6288235780925` (ivan Noor, id `a4deafa7-9341-4c24-be3f-2115924079d3`): pasang Hold di HP OK; cabut Hold → event `label.chat.deleted` OK, `customers.is_hold_labeled=false`, WAHA label chat `[]`, **badge merah "Hold" di Live Chat LOKAL masih tampil**.
- Bukti DB: `customer_labels` masih punya baris untuk customer ivan, label_id `61939969-b412-41a7-bf9e-a9d917426995` = "Hold", `assigned_at` 2026-12-24 04:28:43.584; sementara `customers.is_hold_labeled=false` (`updated_at` 2026-12-28 01:45:52.168Z). Label internal "Hold" satu-satunya dengan `waha_label_id="7"`. Wajib dicek ulang lewat query Fase 0 sebelum cleanup.
- **Permintaan tambahan user:** label WhatsApp **Favorites** (WAHA label id `2`, name "Favorites" mengandung LRM, type 3) juga harus tersinkron ke dashboard. Label internal "Favorites" belum ada di DB dan belum ada di `DEFAULT_SYSTEM_LABELS`.

### 1.2 Bukti kode (terverifikasi)
| Fakta | Bukti `file:line` |
|---|---|
| Badge Live Chat dibaca dari `customer.labels` (`customer_labels`) | `src/services/live-chat.serializer.ts:262`, `src/services/live-chat.service.ts:96`, `src/routes/admin/customers.subroute.ts:100,163,246` |
| UI membaca `customerLabels`/`labels` | `LiveChatThreadList.tsx:711-720`, `CustomerDetailPanel.tsx:132-150`, `useLiveChatReservations.ts:206-225`, `useLiveChatBotAndLabels.ts:139-192` |
| Handler inbound hanya menulis boolean via `setLabelFlags` | `src/services/ingress/label-event.service.ts:75-90`; early-return `:73` membuang label non-hold/admin |
| `setLabelFlags` hanya update kolom boolean + `labels_synced_at` | `src/services/customer.service.ts:269-301` |
| Toggle admin hanya boolean + seam outbound WAHA | `src/routes/admin/customers.subroute.ts:526-595` |
| Hanya endpoint assign/replace label internal yang menulis `customer_labels` | `src/routes/admin/labels.subroute.ts:402-476`, `:512-531` |
| Takeover Live Chat set `is_hold_labeled=true` tanpa menambah baris Hold | `src/routes/admin/livechat.subroute.ts:1136-1149` |
| Manual release menulis boolean false + delete Hold row sendiri | `src/routes/admin/livechat.subroute.ts:995-1024` |
| Single assign/remove set boolean hanya status label yang diubah (bug parsial) | `src/routes/admin/labels.subroute.ts:533-565` |
| Reconciliation update `is_hold_labeled` langsung tanpa `customer_labels` | `src/services/label-reconciliation.service.ts:89-125` |
| `getConversationDetail` hidrasi hanya `children` + `reservations`, tidak `labels` | `src/services/live-chat.service.ts:224-269` |
| PK komposit `CustomerLabel(customer_id,label_id)` | `prisma/schema.prisma:1198-1209` (`@@id` `:1205`) |
| `Label` unik `(tenant_id,name)` dan `(tenant_id,waha_label_id)` | `prisma/schema.prisma:1179-1196` |
| Klasifikasi label internal -> flag existing | `src/services/label-identity.service.ts:91-95`; `src/utils/contact-policy.ts:27-34` |
| Pola lock per-customer existing | `src/services/customer.service.ts:1798-1811` |
| Mock Prisma offline belum punya delegate `customerLabel` | `tests/setup.ts:40-49`, `:119-131`, `:544-563` |
| Seam outbound WAHA + cap 25 + guard test tidak boleh rusak | `src/services/label-sync.service.ts:18-146`; `src/services/label-reconciliation.service.ts:21-55`; `tests/unit/v3/waha-label-ban-invariant.test.ts:51-155` |
| Pola seed label / script dry-run | `src/routes/admin/labels.subroute.ts:30-39`; `scripts/seed-labels.ts:7-23`; `scripts/backfill-lid-map.ts:1-10,16-17,49-75` |

## 2. Akar masalah (lintas lapisan)
1. **Data/DB — dua sumber status**: kolom boolean `customers.is_hold_labeled`/`is_admin_labeled` (dibaca bot) vs baris `customer_labels` + `labels` (dibaca badge dashboard). Tidak ada invariant sinkronisasi.
2. **Mutasi terbelah dua arah**:
   - Boolean-authoritative: inbound WAHA (`label-event.service.ts:79-90`), toggle admin (`customers.subroute.ts:553-560`), eskalasi/release (`conversation.service.ts:690,803,1019`), webhook fallback (`webhook.route.ts:1471,1478`), reconciliation (`label-reconciliation.service.ts:99,118`), takeover (`livechat.subroute.ts:1143`).
   - Row-authoritative: `labels.subroute.ts:402-476,512-531`, `reservation-lifecycle.service.ts:603-642` (tulis `customer_labels` dan hitung boolean sendiri; bug turunan `:540-544`).
3. **Inbound hanya peduli Hold/Admin** (`label-event.service.ts:73` early-return) → Favorites (id 2) dan label terpetakan lain tidak pernah tercatat di `customer_labels`.
4. Tidak ada cleanup row yatim; tidak ada test sinkronisasi dua arah/generik/idempoten.

**Keputusan desain fondasional (satu seam, dua arah eksplisit + generik by `waha_label_id`):**
- Modul domain `src/domain/label-flags.ts`: klasifikasi nama label internal → flag, derive boolean dari daftar label, resolusi target label kanonis Hold/Admin.
- Service kanonis `src/services/customer-label-state.service.ts`: lock per-customer (`runExclusive`), `applyLabelAssociationRowChange` (upsert/delete generik), `syncFlagsToRows` (boolean→baris Hold/Admin).
- **Inbound generik**: label internal hasil mapping `waha_label_id` (Hold, Admin, Favorites, kustom) → upsert/delete `customer_labels`; hanya jika Hold/Admin, boolean diturunkan ulang dari baris yang tersisa; `labels_synced_at` diperbarui untuk semua event terpetakan. Legacy name fallback tetap `setLabelFlags`.
- **Favorites: TIDAK menambah boolean baru** — cukup `labels.waha_label_id="2"` + `customer_labels` (UI sudah membaca `customerLabels`).
- **Boolean-authoritative** (`setLabelFlags`): diperluas memanggil `syncFlagsToRows` (Hold/Admin kanonis) — semua jalur boolean otomatis sinkron.
- **Row-authoritative** (`labels.subroute.ts`): boolean diturunkan dari seluruh label terpasang via `customerService.syncFlagsFromAssignedLabels`.
- Penulis boolean langsung lain dirutekan ke `setLabelFlags`; `getConversationDetail` hidrasi `labels`.
- Script `scripts/cleanup-orphan-customer-labels.ts` (dry-run default, `--apply`) hanya menghapus baris yatim Hold/Admin (boolean pasangannya `false`); tidak menghapus definisi `labels`; tidak menyentuh Favorites; tidak backfill massal dari WAHA.

---

## FASE 0 — Verifikasi read-only, provisioning Favorites, backup DB, baseline (blast radius: 0)

- 0.1 `git rev-parse HEAD; git status --short` — catat perubahan #412 uncommitted, jangan revert.
- 0.2 Query read-only DB lokal:
  - `SELECT id, tenant_id, phone, name, is_hold_labeled, is_admin_labeled, labels_synced_at FROM customers WHERE phone='6288235780925';`
  - `SELECT cl.customer_id, cl.label_id, l.name, l.tenant_id, l.waha_label_id, cl.assigned_at FROM customer_labels cl JOIN labels l ON l.id=cl.label_id JOIN customers c ON c.id=cl.customer_id WHERE c.phone='6288235780925';`
  - `SELECT id, tenant_id, name, waha_label_id FROM labels ORDER BY tenant_id, name;`
  - hitung orphan: `SELECT l.name, COUNT(*) FROM customer_labels cl JOIN labels l ON l.id=cl.label_id JOIN customers c ON c.id=cl.customer_id WHERE (lower(l.name)='hold' AND c.is_hold_labeled=false) OR ((lower(l.name) LIKE '%admin%' OR lower(l.name) LIKE '%skip%') AND c.is_admin_labeled=false) GROUP BY l.name;`
  - cek konflik `waha_label_id='2'` / nama Favorites: `SELECT ... WHERE waha_label_id='2' OR lower(name) LIKE '%favorite%';`
  Acceptance: orphan ivan/Hold terkonfirmasi; total orphan dicatat; tidak ada border conflict label `waha_label_id='2'` (bila ada → STOP).
- 0.3 Provision label internal Favorites (data-driven via API admin lokal; jangan tambah ke `DEFAULT_SYSTEM_LABELS`):
  - GET `/api/admin/labels` (header x-api-key ADMIN_API_KEY) → cek apakah sudah ada
  - POST `/api/admin/labels` body `{"name":"Favorites","color":"#eab308","description":"Label Favorit WhatsApp (badge dashboard)"}`
  - PATCH `/api/admin/labels/<ID>` body `{"waha_label_id":"2"}`
  - Verifikasi GET menampilkan `Favorites` + `waha_label_id:"2"`, tidak ada label lain yang `waha_label_id:"2"`.
- 0.4 HIPOTESIS H-FAV (wajib dibuktikan saat E2E M5): event `label.chat.added/deleted` WAHA untuk Favorites (id 2, predefined type 3) benar-benar dikirim ke webhook. Bila WAHA tidak mengirim event untuk label type 3 → STOP, laporkan blocker (jangan polling/fallback tebakan).
- 0.5 Backup DB lokal sebelum cleanup: `docker exec clinic-postgres pg_dump -U postgres wa_clinic_db | Out-File -Encoding utf8 C:\Users\User\Documents\waha-pin\backups\wa_clinic_db-pre-hold-label-sync-<ts>.sql` (pastikan >0 byte; catat path).
- 0.6 Baseline test: `npm run typecheck` + `npx vitest run tests/unit/label-outbound-sync.test.ts tests/unit/label-identity-lid.test.ts tests/unit/v3/waha-label-ban-invariant.test.ts tests/integration/label-events.test.ts tests/integration/admin-customer-label.test.ts tests/integration/labels-admin.test.ts tests/unit/label-reconciliation-cap.test.ts tests/unit/f8-label-lid-identity.test.ts` → semua PASS.

Rollback Fase 0: tidak ada perubahan kode; label Favorites bisa dihapus via API bila disepakati; backup tersedia.

---

## FASE 1 — Fondasi domain classifier + seam state kanonis + mock test

### 1.1 Baru: `src/domain/label-flags.ts`
- `classifyInternalLabelFlags(name)` (dipindah dari labelIdentityService): norm lowercase/alnum; `isHold: norm === 'hold'`, `isAdmin: isBypassLabelName(name) || norm.includes('admin')`.
- `deriveLabelFlagsFromNames(names)`: agregasi OR.
- `resolveSystemFlagTargets(labels, opts?)`: `holdLabelIds`, `adminLabelIds`, `holdTargetId` (prefer exact 'hold'), `adminTargetId` (rank: 'admin cs' > 'admin' > contains admin > lain).

### 1.2 Baru: `src/services/customer-label-state.service.ts`
- `runExclusive(key, fn)` serialisasi per customer (pola lock existing).
- `applyLabelAssociationRowChange({customerId,labelId,added})`: upsert PK komposit `customer_id_label_id` (update `{}`), atau `deleteMany`; error dilempar (untuk retry).
- `syncFlagsToRows({tenantId,customerId,isHoldLabeled?,isAdminLabeled?,holdLabelId?,adminLabelId?})`: baca `prisma.label.findMany` tenant → `resolveSystemFlagTargets` → upsert (true) / deleteMany seluruh id kategori (false) best-effort `logBestEffortError`; warning bila label Hold/Admin belum ada.

### 1.3 `src/services/label-identity.service.ts:91-95` — delegasi classifier ke domain.

### 1.4 `tests/setup.ts` — tambah delegate mock `customerLabel` (findUnique/findFirst/findMany/create/createMany/update/updateMany/upsert/delete/deleteMany reject "Database offline").

### 1.5 Test baru `tests/unit/label-flag-domain.test.ts`: klasifikasi Hold/Admin/Favorites/Skip/Pending/Admin CS; derive; target ranking; opts adminLabelId; tenant tanpa label → null; adversarial 'Holding'/'Pre-Hold'/'Administrasi'.

Verifikasi Fase 1: `npm run typecheck`; `npx vitest run tests/unit/label-flag-domain.test.ts tests/unit/label-identity-lid.test.ts tests/integration/label-events.test.ts`; `npm run check:silent-catch`.

---

## FASE 2 — Integrasi inbound generik by `waha_label_id` + jalur boolean-authoritative

### 2.1 `src/services/customer.service.ts`
- `setLabelFlags(phone, flags, tenantId, opts?)`: lookup customer id → lock `label-state:tenant:customerId` → update boolean + memory → `syncFlagsToRows` (Hold/Admin). Logika followup skip tetap.
- Method baru `applyCustomerLabelAssociation({tenantId, phone, labelId, labelName, added})`: resolve customer by phone (bila belum ada → warn & return); lock; `applyLabelAssociationRowChange`; jika Hold/Admin → baca `prisma.customerLabel.findMany` include label → `deriveLabelFlagsFromNames` → update boolean + `labels_synced_at` + memory + skip followup bila admin true; selain itu hanya update `labels_synced_at` (+ memory). Error DB dilempar untuk retry.
- Method baru `syncFlagsFromAssignedLabels(customerId, tenantId, assignedLabels?)`: nama dari argumen atau `customerLabel.findMany`; `deriveLabelFlagsFromNames`; lock; update boolean + `labels_synced_at` + memory; followup skip bila admin. Mengembalikan derived.

### 2.2 `src/services/ingress/label-event.service.ts` — inbound generik
- Capture `mappedLabel = { id: res.label.id, name: res.label.name }` pada cabang found.
- Early-return `if (!flags.isHold && !flags.isAdmin)` **hanya** untuk jalur legacy name (mappedLabel null).
- Di loop retry: mappedLabel → `customerService.applyCustomerLabelAssociation({tenantId, phone, labelId: mappedLabel.id, labelName: mappedLabel.name, added: isAdded})`; legacy → `setLabelFlags` seperti sekarang.
- Log sukses tambah `labelInternal=${mappedLabel?.name ?? labelName ?? '-'}`.

### 2.3 `src/routes/webhook.route.ts` — fallback objek label: capture hold/admin label id dari hasil resolve → panggil `setLabelFlags` dengan opts ids (legacy name & safety-net tetap).

### 2.4 `src/routes/admin/livechat.subroute.ts`
- Release (`:995-1024`): ganti update boolean + delete customerLabel langsung dengan `customerService.setLabelFlags(customer.phone, { isHoldLabeled: false }, tenantId)`; tetap panggil seam WAHA remove Hold.
- Takeover (`:1136-1149`): ganti update boolean dengan `customerService.setLabelFlags(customer.phone, { isHoldLabeled: true }, tenantId)`.

### 2.5 `src/services/label-reconciliation.service.ts` — ganti `prisma.customer.update` is_hold_labeled di `:99`/`:118` dengan `customerService.setLabelFlags(phone, {isHoldLabeled}, tenantId)`; cap 25 tidak diubah.

### 2.6 Test baru `tests/unit/customer-label-flag-sync.test.ts` (minimal 14 kasus):
1. Favorites added (mapped id 2) → upsert `customerLabel` row; boolean tetap false; `labels_synced_at` diperbarui; tanpa deleteMany.
2. Favorites deleted → deleteMany row; boolean tetap.
3. Label internal lain terpetakan (Pending Payment) add/delete → upsert/delete; boolean tetap.
4. Label tak terpetakan (99) → IGNORED, tanpa upsert/delete/update.
5. Hold added/deleted → row + derive boolean true→false; followup skip saat admin.
6. Admin added/deleted → row Admin; saat masih ada Skip, hapus Admin (CS) → boolean admin tetap true.
7. Idempoten: 2x added/deleted aman.
8. Legacy fallback kapitalisasi ('HoLd') → setLabelFlags; 'Favorites' tanpa ID → diabaikan.
9. Label Hold tidak ada di tenant → boolean true, tanpa upsert, warning.
10. DB error sync → tidak melempar; boolean memory tetap.
11. Paralel setLabelFlags(true/false) → tidak reject, lock bekerja.
12. Toggle admin via app.inject → row Hold/Admin sync; wahaSync disabled.
13. Takeover/release route → boolean + row sync.
14. Reconciliation drifter → customerLabel.upsert Hold.

Verifikasi Fase 2: typecheck; vitest file baru + `label-outbound-sync`, `label-identity-lid`, `waha-label-ban-invariant`, `label-events`, `admin-customer-label`, `label-reconciliation-cap`; `check:silent-catch`.

---

## FASE 3 — Jalur row-authoritative (`labels.subroute.ts`) + detail Live Chat

### 3.1 `src/routes/admin/labels.subroute.ts`
- Import `customerService`; hapus import `isBypassLabelName` bila tak terpakai.
- Branch replace `labelIds` (`:402-476`): ganti blok hitung flag manual `:430-450` dengan `await customerService.syncFlagsFromAssignedLabels(resolvedCustomerId, tenantId, validLabels)` (best-effort logged); transaksi deleteMany/createMany, seam WAHA, respons tetap.
- Branch single `labelId` (`:512-584`): setelah delete/upsert customerLabel, baca `activeLabels` (findMany include label), `syncFlagsFromAssignedLabels`, seam WAHA; hapus blok flag manual `:533-565`; respons `{ success, data: activeLabels.map(cl=>cl.label), wahaSync }`. Fallback in-memory tidak diubah.

### 3.2 `src/services/live-chat.service.ts` — `getConversationDetail`: tambah `labels: { include: { label: true } }` di include `customer.findUnique`.

### 3.3 Test baru `tests/integration/customer-label-rows-to-flags.test.ts` (8 kasus):
1. `syncFlagsFromAssignedLabels([{name:'Hold'}])` → hold true admin false, labels_synced_at terisi, tanpa tulis customerLabel.
2. `[Admin (CS), Skip]` → admin true.
3. `[Favorites, Pending Payment]` → kedua false.
4. `Skip` lalu `Hold` → hold/admin true; final `[Hold]` → hold true admin false.
5. Route replace `[lbl-fav]`/`[lbl-hold]` → boolean sesuai; tanpa upsert kanonis tambahan.
6. Route single add Favorites lalu remove → row berubah, boolean tidak; add Skip+remove Skip saat Admin (CS) ada → admin tetap true.
7. `getConversationDetail` include.labels ada.
8. `labels-admin.test.ts` tetap PASS tanpa pelemahan.

Verifikasi Fase 3: typecheck; vitest (file baru + labels-admin, admin-customer-label, label-events, label-outbound-sync, waha-label-ban-invariant); build; check:reuse; check:architecture; check:silent-catch. Baseline update hanya via jalur resmi dengan alasan.

---

## FASE 4 — Script cleanup baris `customer_labels` yatim Hold/Admin

**Keputusan Favorites:** tidak ada backfill massal dari WAHA (risiko App State). Favorites sinkron forward dari event; script tidak menghapus baris Favorites (tidak ada boolean pembanding). Row Favorites sisa QA dihapus via API label remove.

### 4.1 Baru: `scripts/cleanup-orphan-customer-labels.ts`
- Pola CLI `scripts/backfill-lid-map.ts` (default dry-run; `--apply`; opsional `--tenant=`).
- Ambil label Hold/Admin via `classifyInternalLabelFlags`; ambil `customerLabel.findMany` where label_id in status ids (include customer & label); orphan = hold & `is_hold_labeled === false` atau admin & `is_admin_labeled === false`; samples max 20; bila apply: `deleteMany` chunk 200 via OR pasangan (customer_id,label_id); `deletedRows` akumulatif; JANGAN sentuh `labels`.
- Ekspor `cleanupOrphanCustomerLabels(opts)` untuk test + CLI `main()`.

### 4.2 Test baru `tests/unit/cleanup-orphan-customer-labels.test.ts` (6 kasus): dry-run hitungan (orphan Hold/Admin 2; Favorites & valid tidak dihitung; tanpa deleteMany); apply deleteMany OR benar; `--tenant` filter; tanpa label Hold/Admin → 0 tanpa query customerLabel; adversarial ('Holding'/'Pending Payment'/'Favorites'/boolean null bukan false/'Skip' admin orphan); chunk >200 deleteMany >1.

### 4.3 Eksekusi lokal (setelah backup 0.5 & gate Fase 2-3 hijau):
`npx tsx scripts/cleanup-orphan-customer-labels.ts` → `--apply` → dry-run lagi (harus `orphanRows=0`) → SELECT row ivan & jumlah definisi `labels` utuh. Catat `deletedRows`.

Rollback Fase 4: restore dump Fase 0.5; script tidak menyentuh `labels`.

---

## FASE 5 — Uji E2E manual lokal + regresi penuh

### 5.1 Matriks M1–M11 (nomor internal `6288235780925` / chat `65154721022180@lid`)
| # | Skenario | Acceptance |
|---|---|---|
| M1 | HP pasang Hold | log `OK ... wahaLabelId=7 added=true`; boolean true; row Hold ada; badge Hold tampil |
| M2 | HP cabut Hold | log `OK ... added=false`; boolean false; row Hold hilang; badge hilang |
| M3 | Toggle sistem Hold | PATCH label hold true/false → 200 `wahaSync:"disabled"`; boolean & row sinkron; badge ikut |
| M4 | Toggle admin | PATCH admin true/false → boolean + row Admin (CS) muncul/hilang; row Hold tidak berubah |
| M5 | **Favorites HP (H-FAV)** | WAHA kirim event id 2; log `OK ... wahaLabelId=2 ... flagSource=id_map labelInternal=Favorites`; row `customer_labels` Favorites bertambah; boolean tidak berubah; badge Favorites tampil. Bila tidak ada event → STOP & lapor blocker |
| M6 | Favorites lepas | log `wahaLabelId=2 added=false`; row Favorites hilang; badge hilang; boolean tetap |
| M7 | Assign/remove Favorites dari sistem | POST `/api/admin/customers/<id>/labels` add/remove → row bertambah/hilang; boolean tidak; idempoten |
| M8 | Takeover/release | takeover boolean true + row Hold; release false + row hilang; badge sesuai |
| M9 | Detail percakapan | `GET /api/admin/live-chat/conversations/<convId>` → `customerLabels` mencerminkan `customer_labels` |
| M10 | Cleanup idempoten | dry-run 2x → `orphanRows=0`; row Favorites test dibersihkan via API remove |
| M11 | WAHA aman | 0 `device_removed|stream:error|invalid wire|Failed to decode`; sesi WORKING |

### 5.2 Regresi penuh
`npm run typecheck`; `npm run build`; `npm run check:reuse`; `npm run check:architecture`; `npm run check:silent-catch`; vitest target (semua file label + 4 file test baru); `npm test`. Simpan output `waha-pin\logs\hold-label-sync-final-*.txt`.

---

## FASE 6 — Dokumentasi & penutupan
- `docs/KNOWN_ISSUES.md` — tambah bullet update di #412 (`:6-16`): gejala, akar masalah dua sumber, perbaikan generik + Favorites, hasil cleanup (angka), H-FAV, hasil test, status lokal belum deploy.
- `docs/FEATURE_INVENTORY.md` — update baris Sinkronisasi Label WAHA (`:56`) + kronologi 2026-12-28 (`:334`).
- `CHANGELOG.md` — entri 2026-12-28.
- Regression gate Fase 6: `npm run typecheck`; vitest `waha-label-ban-invariant`, `label-flag-domain`, `customer-label-flag-sync`; `check:architecture`.

---

## 4. Risks & rollback (ringkas)
| Risiko | Dampak | Mitigasi / rollback |
|---|---|---|
| R1 `isAdminLabeled=false` menghapus semua baris kategori admin (termasuk `Skip`) | Label Skip lepas | Konsekuensi invariant; diuji; open question bila Skip perlu independen |
| R2 Endpoint label memanggil syncFlagsToRows → label kanonis palsu | Badge ganda | Endpoint hanya `syncFlagsFromAssignedLabels`; test Fase 3 |
| R3 Race paralel | Boolean & baris beda sementara | Lock per-customer + upsert PK komposit |
| R4 Label internal Hold/Admin/Favorites belum ada | Boolean berubah tanpa baris / Favorites IGNORED | Fase 0 provisioning Favorites; warning `[LABEL STATE]` |
| R5 H-FAV tidak ada event untuk type 3 | Favorites tak tercatat | Wajib M5; STOP bila tidak ada event |
| R6 Test offline rusak (mock customerLabel) | TypeError | Tambah delegate di `tests/setup.ts` |
| R7 check:reuse/architecture gagal | Gate merah | Update baseline jalur resmi dengan alasan |
| R8 Cleanup salah hapus | Label hilang | Dry-run default; filter Hold/Admin + `=== false`; Favorites tidak disentuh; backup |
| R9 Regresi outbound WAHA/LID/guard | Sinkronisasi HP rusak | Tidak ubah label-sync/client/overlay/flag/cap; suite tiap fase |
| R10 Cache respons Live Chat 5 dtk | Badge telat | Refresh |
| R11 `scripts/backfill-customer-labels.ts:61-64` panggil `setLabelFlags` tanpa tenantId | Argumen kurang bila dijalankan | Di luar scope; catat tech debt #412 |

**Rollback total (lokal):** `git checkout -- <file per fase>` + hapus file baru; restore dump `wa_clinic_db-pre-hold-label-sync-<ts>.sql` bila perlu; Favorites internal bisa dihapus/unmap via API; tidak ada perubahan flag tenant/overlay/deploy.

## 5. Pertanyaan terbuka
1. **Cakupan kategori admin**: `is_admin_labeled` existing mencakup `Admin (CS)`/`Admin` dan `Skip`/bypass. Plan menyinkronkan seluruh kategori (false menghapus semuanya). Apakah `Skip` memang ikut kategori admin, atau perlu flag terpisah?
2. **Favorites state**: setuju rekomendasi **tanpa** kolom boolean baru (`is_favorite_labeled`) — cukup `labels.waha_label_id="2"` + `customer_labels`? (Rekomendasi: ya.)
3. **Provisioning Favorites tenant**: buat label internal Favorites untuk `default-tenant` via API lokal; tenant lain nanti seed sendiri atau dianggap label default tenant?
4. **Cleanup Favorites**: tanpa backfill massal dari WAHA (risiko App State) — sinkron forward dari event + teardown QA via API remove?
5. **Reconciliation periodik**: perlu diperluas memindai drift `customer_labels` semua label, atau cukup seam semua jalur tulis + cleanup manual?
