# Implementation Plan Fondasional — Bug “SUDAH LUNAS: JANGAN TAGIH” di Layar Terapis

Status: **PLAN SAJA — belum ada eksekusi, migrasi, deploy, atau mutasi data.**

## 0. Hasil Validasi Live (koreksi hipotesis)

- Server live `klinik-server-baru`, commit `b588de9e`, read-only.
- Kasus Bunda Lutfiah (customer `3b4f0cdb-fb5d-42ad-b823-fcb0fbbcae8c`, phone `6285168615559`, tenant `default-tenant`), reservasi `3546e9f4-8909-47c9-a43e-29987640fca1`, status `confirmed`, booking `2026-12-29 02:30 UTC`, `Kala Baby – Pijat Ceria Newborn [Total 60m]`, `purchase_value=60000`, `discount=5000` (net Rp 55.000), `purchase_occurred_at=2026-12-27 12:45:06.199` (= created_at), `purchase_review_status=approved`, `purchase_event_sent_at=2026-12-28 00:00:47.109`, `payment_method=NULL`, `proof_url=NULL`, `receipt_amount=NULL`.
- Audit log: `CREATE_RESERVATION_MANUAL` (Bidan Yusi F, 2026-12-27 12:45:09) → `APPROVE_PURCHASE_EVENT` (admin@kalamomsspa.com, 2026-12-28 00:00:47, payload `purchase_occurred_at=created_at`, `delivery_confirmed:true`) → `UPDATE_RESERVATION_DETAIL`. Tidak ada `STAFF_RECORD_PAYMENT` / `ADMIN_VERIFY_PAYMENT` / `AUTO_PAYMENT_PROOF_ATTACHED`.
- Pesan "Payment" yang ada hanya OUTBOUND ADMIN (12:46:38), bukan inbound pemicu heuristik.
- Agregat produksi: `purchase_occurred_at IS NOT NULL` → approved=492 (322 tanpa proof & method), ignored_outlier=80 (25 tanpa proof&method), confirmed=1; tidak ada pending yang punya purchase_occurred_at.
- Kode live: `buildStaffTaskPricing` `isLunas = Boolean(purchase_occurred_at)`; `approve-purchase` menulis `purchase_occurred_at: occurredDate` (= existing || created_at) tanpa method/proof; `maybeFirePurchaseEvent` masih aktif di webhook/waba.
- Kesimpulan: hipotesis "heuristik chat" TIDAK terbukti sebagai penyebab kasus Lutfiah. Akar masalah terkonfirmasi = **approve-purchase CAPI menulis `purchase_occurred_at` (created_at) sehingga reservasi belum dibayar tampil LUNAS di seluruh sistem**. Heuristik chat & auto-proof tetap pencemar lain (masih aktif di kode).

---

## 1. Apa yang Terjadi — Bukti Investigasi dari Kode Aktual

| Klaim | Bukti aktual | Status |
|---|---|---|
| Kartu terapis memakai `LUNAS` dari `purchase_occurred_at` | `StaffTodayTaskCard.tsx:91` `isLunas = task.pricing.paymentStatus === 'LUNAS'`; teks `SUDAH LUNAS: JANGAN TAGIH` di `:464`; klik tanpa bukti membuka modal bayar `:454-459` | Terkonfirmasi |
| Modal detail terapis hanya punya 2 cabang | `StaffTaskDetailModal.tsx:230-240` hanya `LUNAS` vs `TAGIH DI TEMPAT`; `PERLU_VERIFIKASI` jatuh ke tampilan tagih | Terkonfirmasi |
| Server pricing menganggap lunas dari `purchase_occurred_at` | `src/services/staff-reservation.service.ts:140` `Boolean(row?.purchase_occurred_at)`; status `:144-148`; label `:149-159`; dipakai today `:787`, upcoming `:1101`, completed `:1280` | Terkonfirmasi |
| Domain “Lunas” hanya membaca `purchase_occurred_at` | `src/domain/reservation-payment.ts:6-8`; `getPaymentDisplayStatus` `:22-42` | Terkonfirmasi |
| Gate `completeTask` meloloskan semua yang punya `purchase_occurred_at` | `staff-reservation.service.ts:2510` `isPaid = !!reservation.purchase_occurred_at`; pengecualian bukti pending `:2511-2513`; endpoint `routes/staff/today.subroute.ts:977-1033` | Terkonfirmasi |
| `approve-purchase` menulis `purchase_occurred_at = created_at` | `routes/admin/reservation-dispatch-payment-proof.subroute.ts:329` `occurredDate = existing.purchase_occurred_at || existing.created_at || new Date()`; `:515` `purchase_occurred_at: occurredDate`; `:523` `purchase_review_status:'approved'`; tanpa menulis `payment_method`/`proof_url` | **Terkonfirmasi — akar masalah utama** |
| Heuristik chat menulis `purchase_occurred_at` | `src/services/purchase-detection.service.ts:217-221` `updateData = { purchase_occurred_at: new Date(), purchase_review_status:'pending', purchase_value }`; dipanggil `webhook.route.ts:721,1327`, `waba-webhook.route.ts:577` | Terkonfirmasi; writer pencemar |
| Auto-proof menulis `purchase_occurred_at` walau minta verifikasi | `customer-payment-proof.service.ts:314-329`: `shouldVerify` dihitung lalu `:325` tetap menulis `purchase_occurred_at`, `:327` menulis `needs_staff_verification` | Terkonfirmasi; writer pencemar ketiga |
| `recordPayment` jalur sah | `staff-reservation.service.ts:1709-2043`; mismatch tidak menulis `purchase_occurred_at` (`:1821-1862`); sukses menulis `purchase_occurred_at` + method/proof (`:1899-1937`) | Terkonfirmasi sah |
| Verifikasi admin sah | `reservation-payment-verification.service.ts:52-184`; menulis `purchase_occurred_at` `:128`, method/proof `:131-133`; juga menulis `needs_staff_verification:false` `:134` | Terkonfirmasi; `:134` mencampur makna |
| Reset saat create/reaktivasi | `reservation-core.service.ts:1037` reaktivasi null; `:1299-1308` create null | Terkonfirmasi |
| Skrip masih bisa mencemari ulang | `scripts/backfill-purchase-occurred-at.mjs:107-110` memilih baris `purchase_occurred_at:null` yang approved/sent; `:153-157` menulis `purchase_occurred_at` tanpa method | **Risiko nyata — harus dinonaktifkan/dikunci** |
| Konsumen lain | `customer-payment-proof.service.ts:186` query kandidat `purchase_occurred_at:null`, `:243` skip `ALREADY_PAID`; `financial-analytics.service.ts:557-560` pakai `rev.isPaid`; `revenue-analytics.service.ts:19` pakai `isReservationPaid`; `ReservationDetailModal.tsx` ada di `components/modals/ReservationDetailModal.tsx:825-857`; `WeekScheduleGrid.tsx:657`; `packages/admin-dashboard/src/utils/staffTimeline.ts:296,474`; `cron.service.ts:441-447`; `reservation-dispatch-payment-proof.subroute.ts:986`; `MetaCapiQueue.tsx:251,347,594,951,1136` | Terkonfirmasi, dengan koreksi path |
| Test yang mengunci perilaku lama | `capi-queue-first-workflow.test.ts:238-239` mengharapkan `purchase_occurred_at` Date; `purchase-detection.test.ts:85,153,312`; `reservation-payment-display.test.ts:17-65`; `staff-auth-and-reservation.test.ts:190-225,448`; `staff-payment-validation.test.ts:47,74,129`; `admin-verify-payment.test.ts:102,202`; `customer-payment-proof.test.ts:192,221`; `customer-payment-proof-mismatch.test.ts:88,129,170`; `payment-proof-candidate-selection.test.ts:105` | Terkonfirmasi |
| Tidak ada test yang mengunci teks UI | Grep `SUDAH LUNAS: JANGAN TAGIH` hanya di `StaffTodayTaskCard.tsx:464` | Terkonfirmasi |
| Dokumen bertentangan dengan kode | `docs/KNOWN_ISSUES.md:3092-3103` (#258) mengklaim `approve-purchase` tidak menulis `purchase_occurred_at`; kode `:515` masih menulis. `KNOWN_ISSUES.md:3495` (#240) menyebut “atau approve CAPI” sebagai cara mencatat pembayaran. `FEATURE_INVENTORY.md:233` menyebut “penjaminan `purchase_occurred_at` terisi” | **Klaim dokumen keliru; wajib dikoreksi** |

### Koreksi terhadap daftar bukti yang diberikan
1. Path `ReservationDetailModal.tsx` yang benar: `packages/admin-dashboard/src/components/modals/ReservationDetailModal.tsx`.
2. Path `staffTimeline.ts` yang benar: `packages/admin-dashboard/src/utils/staffTimeline.ts`.
3. `needs_staff_verification` menurut schema (`prisma/schema.prisma:319-322`) adalah flag **verifikasi slot reservasi staf**, bukan verifikasi bukti bayar. Namun `customer-payment-proof.service.ts:327` dan `reservation-payment-verification.service.ts:134` memakainya sebagai sinyal bukti bayar. Overload kedua yang harus dipisahkan.
4. `recordPayment` pada reservasi yang sudah punya `purchase_occurred_at` langsung return no-op `alreadyPaid` (`staff-reservation.service.ts:1766-1781`). Artinya:
   - baris lama hasil `approve-purchase` tidak bisa diperbaiki dengan `recordPayment`,
   - tombol “Unggah Bukti Susulan” pada kartu `LUNAS` tanpa bukti saat ini memanggil modal bayar → backend no-op → bukti tidak tersimpan (bug tambahan).
5. `staff-reservation.service.ts:1278` menulis komentar “LUNAS murni dari `purchase_occurred_at`” — komentar dan kontrak harus diganti.
6. `scripts/reconcile-payment-proof-rows.ts:382-410` punya jalur `evidenceOnly` yang bergantung pada `already_paid` untuk menambal bukti baris lama; setelah kontrak baru, logika `already_paid` di `verifyReservationPayment` berubah menjadi `payment_verified_at`, jadi jalur ini perlu tes regresi khusus.

---

## 2. Akar Masalah

Satu kolom `reservations.purchase_occurred_at` dipakai untuk **tiga makna sekaligus**:

1. **Kasir riil** — tanggal uang diterima/verifikasi (`recordPayment`, `verifyReservationPayment`).
2. **Moderasi iklan Meta CAPI** — `approve-purchase` menulis `created_at` ke kolom kasir (`reservation-dispatch-payment-proof.subroute.ts:515`).
3. **Sinyal chat/heuristik** — `maybeFirePurchaseEvent` menulis `new Date()` saat pesan berisi keyword + nominal (`purchase-detection.service.ts:218`).

Akibatnya:
- Kasus Bunda Lutfiah persis cocok dengan jalur `approve-purchase`: `purchase_occurred_at == created_at`, `payment_method/proof_url NULL`, ada audit `APPROVE_PURCHASE_EVENT` dengan payload `purchase_occurred_at`, tidak ada audit `STAFF_RECORD_PAYMENT`/`ADMIN_VERIFY_PAYMENT`/`AUTO_PAYMENT_PROOF_ATTACHED`. Pesan chat “Payment” yang ada adalah outbound admin, bukan inbound pemicu heuristik.
- Seluruh pembaca (`buildStaffTaskPricing`, `completeTask`, analytics, kalender, modal admin, CAPI queue) mewarisi arti palsu itu.
- Auto-proof yang seharusnya menunggu verifikasi (`shouldVerify=true`) tetap menulis `purchase_occurred_at` (`customer-payment-proof.service.ts:325`), menciptakan pencemaran kedua meski ada `proof_url` + `payment_method`.
- UI terapis hanya punya 2 tampilan (`LUNAS` vs `TAGIH`), sehingga `PERLU_VERIFIKASI` menyamar jadi tagih, sementara `LUNAS` tanpa bukti membuka modal bayar yang backend-nya no-op.
- Tidak ada state eksplisit “uang sudah diverifikasi kasir”. Memakai `purchase_occurred_at` + `payment_method` saja tidak cukup untuk membedakan data lama yang dipalsukan `approve-purchase` dari data lama auto-proof yang sudah punya method+proof tapi belum diverifikasi.

---

## 3. Keputusan Desain yang Direkomendasikan

### 3.1 Pemisahan state — kolom baru `payment_verified_at`

Tambahkan satu kolom nullable `payment_verified_at DateTime?` pada `Reservation`.

Makna:
- `payment_verified_at != NULL` → **kasir/admin sudah memverifikasi uang benar diterima** → `LUNAS TERVERIFIKASI`.
- `payment_verified_at == NULL` dan ada `purchase_occurred_at` / `proof_url` / `receipt_reference` / `receipt_amount > 0` → **PERLU VERIFIKASI** (bukti pending atau anomali data lama).
- Selain itu → **BELUM BAYAR / TAGIH DI TEMPAT**.

Catatan penting:
- `purchase_occurred_at` tetap ada sebagai **tanggal kejadian/pencatatan pembayaran** untuk CAPI event time dan kompatibilitas laporan, tetapi **bukan lagi satu-satunya penentu LUNAS**.
- `payment_method` saja **bukan bukti** karena `reservation-series.service.ts:408` bisa mengisi `payment_method` saat membuat paket sebelum dibayar.
- `purchase_review_status` (`pending/approved/ignored_outlier/not_applicable`) murni **moderasi iklan Meta CAPI**, tidak pernah mengubah state kasir.
- `needs_staff_verification` dikembalikan ke makna aslinya: **verifikasi slot/jadwal reservasi**, bukan bukti bayar. Auto-proof dan verify-payment tidak lagi menulis/menghapus field ini.

### 3.2 Matriks penulis (writer contract) setelah perbaikan

| Jalur | `purchase_occurred_at` | `payment_verified_at` | `payment_method` / proof | Catatan |
|---|---|---|---|---|
| `recordPayment` cocok nominal | diisi `now` | diisi `now` | diisi | Sah — kasir terverifikasi |
| `recordPayment` mismatch | tidak diisi | tidak diisi | disimpan | Status `AWAITING_VERIFICATION` |
| `verifyReservationPayment` admin | diisi `existing ?? now` | diisi `now` | diisi | Sah — admin verifikasi |
| Auto-proof `shouldVerify=false` (rekening resmi + nominal cocok + tidak suspicious) | diisi tanggal transfer | diisi `now` | diisi | Kebijakan lama dipertahankan (CG-2) |
| Auto-proof `shouldVerify=true` | **tidak diisi** | **tidak diisi** | disimpan | Masuk `PERLU_VERIFIKASI` |
| `approve-purchase` | **tidak diisi** | tidak diisi | tidak diisi | Hanya `purchase_review_status` + `purchase_event_*` |
| `maybeFirePurchaseEvent` | **tidak diisi** | tidak diisi | tidak diisi | Hanya antrean pending + update `purchase_value` |
| `unmark-legacy-payment` admin | dihapus (null) | tetap null | syarat proof null | Hanya untuk anomali lama yang diputuskan belum bayar |
| `staff upload payment proof` | tidak diisi | tidak diisi | `proof_url` diisi | Hanya melampirkan bukti, tidak mengubah status kasir |
| `create` / reaktivasi | null | null | — | Reset bersih |
| `backfill-purchase-occurred-at.mjs` | **dikunci/di-retire** | — | — | Tidak boleh menulis lagi |

### 3.3 Kontrak status untuk UI

Nilai wire `paymentStatus` tetap 3 nilai agar blast radius kecil: `'LUNAS' | 'PERLU_VERIFIKASI' | 'TAGIH_DI_TEMPAT'`, tetapi arti dan label diperjelas. Tambah field opsional `paymentStateReason?: 'PROOF_PENDING' | 'LEGACY_ANOMALY' | null`.

| State internal | Wire `paymentStatus` | Label server | Aksi UI terapis |
|---|---|---|---|
| `LUNAS_TERVERIFIKASI` | `LUNAS` | `Lunas Terverifikasi` | Lihat Bukti (jika ada) / Unggah Bukti Susulan (mode bukti saja, bukan bayar). Tidak ada tombol QRIS/Bayar. |
| `PERLU_VERIFIKASI` + bukti ada | `PERLU_VERIFIKASI` | `Menunggu Verifikasi Bukti` | Lihat Bukti / Perbaiki Bukti. Tidak ada tombol Bayar. |
| `PERLU_VERIFIKASI` + data lama tanpa bukti | `PERLU_VERIFIKASI` | `Perlu Verifikasi Admin` | Lihat/Unggah Bukti; arahkan ke admin. Tidak ada tombol Bayar. |
| `TAGIH_DI_TEMPAT` | `TAGIH_DI_TEMPAT` | `Belum Bayar — Tagih di Tempat` (context completed: `Belum Bayar`) | QRIS + Bayar seperti sekarang. |

---

## 4. Confirmation Gate — Wajib Dijawab User Sebelum Eksekusi

| Gate | Pertanyaan | Opsi | Pros | Cons | Rekomendasi |
|---|---|---|---|---|---|
| **CG-1** | Desain data state kasir | **A. Tambah kolom nullable `payment_verified_at`** | Pemisahan tegas; data lama non-destruktif; data kotor tidak tampil LUNAS; audit gampang | Perlu 1 migrasi additive + memperbarui query/test | **A (Rekomendasi)** |
| | | B. Tanpa migrasi: pakai `purchase_occurred_at && payment_method` | Tidak ada migrasi | Auto-proof lama yang sudah punya method+proof tapi belum diverifikasi tetap dianggap LUNAS; sulit membedakan tanpa audit | Tidak disarankan |
| **CG-2** | Auto-proof `shouldVerify=false` (bank resmi, nominal pas, tidak suspicious) | **A. Tetap otomatis LUNAS** | Perilaku bisnis lama tidak berubah; admin tidak kebanjiran review | Uang masuk tanpa verifikasi manusia | **A** |
| | | B. Semua bukti wajib verifikasi admin | Lebih ketat | Beban admin naik; mengubah perilaku bisnis | Butuh persetujuan eksplisit bila dipilih |
| **CG-3** | Penanganan data lama `purchase_occurred_at` tercemar (322+ approved tanpa proof/method dan auto-proof lama) | **A. Backfill `payment_verified_at` hanya untuk baris dengan bukti audit kuat; sisanya dibiarkan `PERLU_VERIFIKASI` dan diputuskan per-baris via CSV/operator; sediakan aksi admin “Tandai Belum Bayar” untuk baris tanpa bukti** | Tidak ada reset massal; reversible; keputusan manusia per baris | Butuh waktu operator untuk review | **A** |
| | | B. Reset massal `purchase_occurred_at = NULL` untuk semua `approved` tanpa proof/method | Cepat bersih | Menghapus jejak tanggal; berisiko salah untuk kasus tunai lama yang sah; melanggar semangat “jangan asal reset massal” | Dilarang tanpa bukti audit per baris |
| **CG-4** | Pemisahan `needs_staff_verification` dari bukti bayar | **A. Pisahkan** (auto-proof & verify-payment tidak lagi menulis field ini) | Makna field kembali sesuai schema; tidak ada false invariant | Perilaku beberapa alert/filter booking berubah | **A** |
| | | B. Biarkan campur | Kompatibilitas maksimal | Overload berlanjut; bug bisa muncul lagi | Tidak disarankan |
| **CG-5** | Eksekusi migrasi & apply data produksi | **A. Setujui setelah backup + dry-run** | Terkendali | Butuh jendela deploy & operator | **A**, tapi hanya setelah dry-run dilampirkan |

---

## 5. Fase-Fase Pelaksanaan

### FASE 0 — Baseline & Gerbang Keputusan (tanpa edit kode)
1. Simpan baseline: `git status --short`, `git rev-parse --short HEAD`, `npm run typecheck`, `npm run build`, `npm run check:reuse`, `npm test`, `npm --prefix packages/admin-dashboard run build`.
2. Catat test gagal pre-existing.
3. Minta jawaban eksplisit manusia CG-1..CG-5.
- Acceptance: baseline tersimpan; CG dijawab eksplisit. Rollback: tidak ada perubahan.

### FASE 1 — Migrasi Kolom `payment_verified_at` + Domain State Baru (aditif)
File: `prisma/schema.prisma`, migrasi `prisma/migrations/20261229090000_add_payment_verified_at/migration.sql`, `src/domain/reservation-payment.ts`, mirror `packages/admin-dashboard/src/utils/reservationPayment.ts`, `packages/admin-dashboard/src/types/index.ts`, `scripts/module-registry.json`, test baru.
Micro-task: tambah kolom nullable; migrasi `ALTER TABLE "reservations" ADD COLUMN "payment_verified_at" TIMESTAMP(3);`; `prisma validate/generate/migrate`, drift check `-- This is an empty migration.`; fungsi domain `isPaymentVerified`, `hasSubmittedProofEvidence`, `isLegacyUnverifiedPayment`, `getReservationPaymentState` (+ mirror FE); test adversarial + parity; daftar modul.
Verifikasi: `npx prisma validate`, `npx prisma generate`, `npm run typecheck`, vitest file baru + `reservation-payment-display.test.ts`, `npm run check:reuse`, `npm test`.
Acceptance: migrasi additive nullable, drift kosong, test baru hijau, full suite tanpa failure baru. Rollback: revert commit; drop kolom opsional.

### FASE 2 — Kontrak Penulis Backend, Gate `completeTask`, Endpoint Pendukung
File: `src/routes/admin/reservation-dispatch-payment-proof.subroute.ts`, `src/services/purchase-detection.service.ts`, `src/services/customer-payment-proof.service.ts`, `src/domain/select-payment-proof-candidate.ts`, `src/services/reservation-payment-verification.service.ts`, `src/services/staff-reservation.service.ts`, `src/services/reservation-core.service.ts`, `src/services/reservation-archive.service.ts`, `src/routes/staff/today.subroute.ts`, `src/services/cron.service.ts`, `scripts/backfill-purchase-occurred-at.mjs`, test.
Micro-tasks:
1. `approve-purchase`: hapus tulis `purchase_occurred_at` & recalc LTV; audit payload pakai `event_occurred_at`/`event_time_source`.
2. `purchase-detection.service.ts`: tidak menulis `purchase_occurred_at` (pending berbasis `purchase_review_status === 'pending'`).
3. Auto-proof: filter kandidat/skip pakai `payment_verified_at`; `shouldVerify` termasuk legacy anomaly; updateData hanya isi `purchase_occurred_at`/`payment_verified_at` bila `!shouldVerify`; hapus tulis `needs_staff_verification`.
4. `select-payment-proof-candidate.ts`: skip bila `payment_verified_at` ada.
5. `verifyReservationPayment`: idempoten via `isPaymentVerified`; set `payment_verified_at=now`, `purchase_occurred_at: existing ?? now`; hapus `needs_staff_verification:false`.
6. `recordPayment`: idempoten via `isPaymentVerified`; guard tolak legacy anomaly/pending proof; set `payment_verified_at: now` di jalur sukses; response `paymentVerifiedAt`.
7. `completeTask`: gate pakai `getReservationPaymentState`; verified lolos; proofPending lolos (kebijakan lama); unpaid ditolak; legacy anomaly butuh `forceUnpaid` + audit (`legacyPaymentAnomaly`).
8. `reservation-core` reset `payment_verified_at:null` create/reaktivasi; `reservation-archive` ikut snapshot/restore.
9. Endpoint baru `POST /api/staff/reservations/:id/payment-proof` (attach bukti saja, anti-IDOR, audit `STAFF_UPLOAD_PAYMENT_PROOF`).
10. Endpoint admin `POST /api/admin/reservation/:id/unmark-legacy-payment` (reason wajib, tolak bila verified/proof ada, kosongkan `purchase_occurred_at`, audit `ADMIN_UNMARK_LEGACY_PAYMENT`).
11. Cron alert pending pakai `created_at < cutoff`.
12. Kunci `backfill-purchase-occurred-at.mjs` dengan guard `--legacy-d2-acknowledged`.
13. Revisi/tambah test (purchase-detection, capi-queue-first-workflow, customer-payment-proof*, payment-proof-candidate-selection, staff-*, admin-verify-payment, completeTask gate, endpoint baru, backfill guard).
Verifikasi: typecheck, build, vitest daftar file, check:reuse, npm test.
Acceptance: tidak ada jalur non-kasir menulis kolom kasir; gate benar; semua test hijau. Rollback: revert commit; kolom tetap; data verified baru dibersihkan via backup bila perlu.

### FASE 3 — Selaraskan Semua Reader & Definisi Kanonis `LUNAS`
File: `src/domain/reservation-payment.ts` (`isReservationPaid = isPaymentVerified`), `financial-analytics.service.ts` (select kolom), `reservation-dispatch-payment-proof.subroute.ts` (DTO `event_occurred_at`), `MetaCapiQueue.tsx`, `ReservationDetailModal.tsx`, `WeekScheduleGrid.tsx`, `ReservationStatusIcon.tsx`, `staffTimeline.ts`, `TodayTreatmentCard.tsx`, `TodayTreatmentDetailModal.tsx`, `live-chat.serializer.ts` + types, `daily-invariant-monitor.service.ts` (opsional), test.
Micro-task: ubah definisi kanonis; update select/query; DTO queue + label UI "Waktu Event (bukan status lunas)"; modal admin (verified vs verify vs tandai belum bayar); kalender/timeline pakai `isPaymentVerified`; TodayTreatment tampilkan `PERLU_VERIFIKASI`; serializer tambah `payment_verified_at`/`paymentState`; invariant monitor `LEGACY_PAYMENT_ANOMALY`; test terkait.
Verifikasi: typecheck, build, vitest daftar, dashboard build, check:reuse, npm test.
Acceptance: semua pembaca LUNAS memakai `payment_verified_at`; CAPI queue tidak menyesatkan; dashboard hijau. Rollback: revert commit.

### FASE 4 — UI Layar Terapis: State Jelas + Unggah Bukti Susulan
File: `packages/admin-dashboard/src/utils/staffPaymentPresentation.ts` (baru), `staffTaskTypes.ts`, `StaffTodayTaskCard.tsx`, `StaffTaskDetailModal.tsx`, `StaffPaymentModal.tsx`, `StaffChatHeader.tsx`, `StaffToday.tsx`, `todayTreatmentsTypes.ts`, test presentasi.
Micro-task: tipe `paymentStateReason`; helper `resolveStaffPaymentPresentation` (badge/aksi/helper text per state; tanpa aksi record-payment untuk LUNAS/PERLU); kartu terapis 3 state, hapus teks `SUDAH LUNAS: JANGAN TAGIH`; modal detail 3 state; modal `mode: 'record' | 'proofOnly'`; `StaffToday` router aksi + `handleSubmitProof` + `handleCompleteVisit` per state; `StaffChatHeader` tooltip per state; test presentasi.
Verifikasi: typecheck, dashboard build, `check:design`, `check:ui-reuse`, vitest presentasi + staff-auth, check:reuse, npm test.
Acceptance: tidak ada teks `SUDAH LUNAS: JANGAN TAGIH`; PERLU_VERIFIKASI jelas; LUNAS tanpa bukti hanya unggah bukti. Rollback: revert commit + rebuild dashboard.

### FASE 5 — Rencana Data Produksi: Audit Read-Only + Backfill Terkendali
File: `scripts/audit-legacy-payment-anomalies.mjs` (baru, default dry-run), `src/domain/legacy-payment-audit.ts`, test `legacy-payment-audit.test.ts`.
Klasifikasi deterministik: `VERIFIED_EVIDENCE` (ada audit STAFF_RECORD_PAYMENT / ADMIN_VERIFY_PAYMENT / AUTO_PAYMENT_PROOF_ATTACHED needsVerification=false), `PROOF_PENDING_REVIEW`, `UNVERIFIED_LEGACY` (hanya APPROVE_PURCHASE_EVENT / BACKFILL / tanpa bukti), `CONFLICT` (STAFF_PAYMENT_MISMATCH).
CLI dry-run `--out`, apply butuh `--apply --confirm=RESOLVE_LEGACY_PAYMENT_CONFIRMED --backup-ref --allow-file`, rollback `--rollback-from`. Audit `LEGACY_PAYMENT_RESOLVED`. Test matriks klasifikasi + idempotensi + guard.
Acceptance: dry-run JSON/CSV lengkap; angka diverifikasi ulang (jangan andalkan 492/322 tanpa dry-run), apply hanya setelah CG-3/CG-5 + backup + allowlist. Rollback: `--rollback-from` / restore snapshot.

### FASE 6 — Pembaruan Dokumen Wajib
Update `docs/KNOWN_ISSUES.md` (entri baru + koreksi #258 dan #240), `docs/FEATURE_INVENTORY.md` (baris 132-135, 174, 233 + entri 2026-12-29), `CHANGELOG.md`, daftar modul `scripts/module-registry.json` + `npm run docs:modules`.
Acceptance: dokumen tidak lagi bertentangan dengan kode; registry sinkron. Rollback: revert.

### FASE 7 — Regression Gate Akhir & Runbook Deploy
Verifikasi penuh: `npm run typecheck`, `npm run build`, `npm run check:reuse`, `npm run check:architecture`, `npm run check:silent-catch`, `npm --prefix packages/admin-dashboard run build`, `npm --prefix packages/admin-dashboard run check:design`, `npm run check:ui-reuse`, `npm test`.
Urutan deploy (setelah approval terpisah): backup DB → `npx prisma migrate deploy` + drift check → deploy backend + dashboard → smoke read-only (reservasi 3546e9f4 harus tampil `PERLU_VERIFIKASI`/LEGACY_ANOMALY, approve-purchase tidak menulis kasir, chat "Payment" tidak menulis kasir, auto-proof non-resmi tidak verified) → dry-run audit data lama → lampirkan output → minta keputusan CG-3/5 → apply allowlist dengan backup + audit → monitor `LEGACY_PAYMENT_ANOMALY`.
Rollback: revert kode; kolom boleh tertinggal (kode lama mengabaikan); drop kolom hanya dengan approval eksplisit; data hasil allowlist via rollback/backup.

---

## 6. Ringkasan Daftar Test

Direvisi: `purchase-detection.test.ts`, `capi-queue-first-workflow.test.ts`, `reservation-payment-display.test.ts`, `reservation-overhaul-p0.test.ts`, `domain-logic-hygiene.test.ts`, `customer-payment-proof.test.ts`, `customer-payment-proof-mismatch.test.ts`, `payment-proof-candidate-selection.test.ts`, `staff-auth-and-reservation.test.ts`, `staff-payment-validation.test.ts`, `staff-payment-contract.test.ts`, `reservation-silent-failure-audit.test.ts`, `reservation-status-transition.test.ts`, `admin-verify-payment.test.ts`, `financial-analytics-kpi-contract.test.ts`, `revenue-analytics-service.test.ts`, `copilot-unpaid-reservations.test.ts`, `copilot-tools-revenue.test.ts`, `staff-timeline-slots.test.ts`, `meta-attribution-fix.test.ts`, `backfill-purchase-occurred-at.test.ts`.

Baru: `reservation-payment-state.test.ts`, `reservation-payment-parity.test.ts`, `complete-task-payment-gate.test.ts`, `staff-payment-proof-upload.test.ts`, `admin-unmark-legacy-payment.test.ts`, `cron-pending-moderation-alert.test.ts`, `staff-payment-presentation.test.ts`, `legacy-payment-audit.test.ts`.

Skenario adversarial wajib: data persis Bunda Lutfiah (purchase_occurred_at==created_at, approved, method/proof null, tanpa audit kasir) → tidak pernah LUNAS; auto-proof bank asing/kurang/lebih/tanggal mencurigakan → tersimpan tapi `payment_verified_at` kosong, staff `MENUNGGU VERIFIKASI BUKTI`; auto-proof resmi+cocok+tidak suspicious → LUNAS (CG-2); paket seri dengan method preset → BELUM BAYAR; `needs_staff_verification=true` tidak membuat status bayar palsu; variasi parafrase chat "Payment ..." tidak menulis kolom kasir; approve-purchase force/resend tidak menulis kolom kasir; recordPayment pada legacy anomaly ditolak; verify admin pada legacy anomaly berhasil dan mempertahankan `purchase_occurred_at`; completeTask verified lolos, proof pending lolos, unpaid ditolak, legacy anomaly butuh forceUnpaid + audit.

---

## 7. Edge Cases, Risiko Regresi & Future Implications
1. Fixture sweep trap: banyak test memakai `purchase_occurred_at` untuk CAPI event time — jangan otomatis tambah `payment_verified_at`; hanya untuk test status kasir.
2. Penurunan angka revenue historis sementara sebelum backfill (492 baris lama jadi pending) — disengaja/jujur, perlu komunikasi dan segera diikuti dry-run/allowlist.
3. Beban operator awal untuk `UNVERIFIED_LEGACY` — dibantu dry-run CSV + endpoint `unmark-legacy-payment`.
4. Perubahan arti `needs_staff_verification` — perlu update pemahaman operator.
5. Meta CAPI: approve tetap mengirim event dengan event_time = purchase_occurred_at || created_at; event_id tidak berubah; backfill tidak memicu kirim ulang.
6. Auto-proof `shouldVerify=false` tetap auto-LUNAS (risiko bisnis diterima lewat CG-2).
7. `purchase_value` ganda (billing vs nilai CAPI) — dicatat di KNOWN_ISSUES, di luar scope.
8. `payment_status` fallback di `getPaymentDisplayStatus` — dipertahankan untuk kompatibilitas, dicatat tech debt.
9. Archive/restore ikut menyalin `payment_verified_at`.
10. Multi-tenant: semua query/script filter `tenant_id`.

---

## 8. Ringkasan Risiko & Rollback per Fase

| Fase | Blast radius | Rollback |
|---|---|---|
| 0 Baseline | Nol | — |
| 1 Schema + domain aditif | DB schema additive, test domain | Revert commit; drop kolom bila yakin |
| 2 Writer + gate + endpoint | Backend transaksi pembayaran, completeTask, staff API | Revert commit; kolom tetap; data verified baru dibersihkan via backup sebelum rollback penuh |
| 3 Reader global + UI admin | Analytics, copilot, kalender, modal, CAPI queue | Revert commit; domain lama kembali membaca purchase_occurred_at |
| 4 UI staff | Dashboard staff | Revert commit + rebuild dashboard |
| 5 Data remediation | Data produksi | `--rollback-from` backup JSON / restore snapshot |
| 6 Docs | Dokumentasi | Revert commit |

**Jangan dieksekusi sebelum:** CG-1..CG-5 dijawab eksplisit oleh manusia, backup DB tersedia, dan dry-run data produksi dilampirkan.
