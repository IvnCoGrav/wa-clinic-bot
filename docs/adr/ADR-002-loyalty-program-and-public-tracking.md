# ADR-002 [AG]: Loyalty Program (Milestone + Diskon Ulang Tahun) & Halaman Tracking Publik

- **Status**: Accepted
- **Tanggal**: 2026-12-09
- **Kode Fitur**: `[AG]`

## Konteks

Klinik memiliki program loyalty offline (kartu stempel) dengan aturan:
1. Treatment ke-4, ke-8, dan ke-12 mendapat diskon 10%, 20%, dan 30%.
2. Diskon ulang tahun anak sebesar 30% dapat diklaim mulai treatment ke-4 dalam siklus berjalan selama bulan ulang tahun anak (WIB). **(DIREVISI - lihat bagian Revisi 2026-12-22.)** Perilaku historis awal: jika 30% sudah terambil saat ulang tahun, sisa jatah diskon dalam siklus (`10%` dan `20%`) bergeser urut naik ke milestone berikutnya. Keputusan final menggantinya dengan pola tukar tempat (poin Revisi #3).
3. Customer membutuhkan URL tracking yang mudah diakses dari ponsel (*mobile-first*) selain kartu fisik.

## Keputusan Arsitektur

1. **Definisi 1 Treatment**: 1x `Reservation` berstatus `completed` = 1 poin treatment, terlepas dari jumlah `ReservationItem` di dalamnya.
2. **Semantik Indeks & Append-Only Ledger**:
   - `currentPosition = Math.max(0, completedCount + customer.loyalty_offset)`
   - `cycleNumber = Math.floor(currentPosition / cycleLength) + 1`
   - `nextTreatmentNumber = (currentPosition % cycleLength) + 1`
   - Klaim voucher disimpan di tabel `loyalty_redemptions` (`LoyaltyRedemption`) dengan status `PENDING | CONFIRMED | VOIDED | LAPSED` dan kunci unik `active_claim_key` per slot (`${tenantId}:${customerId}:${cycleNumber}:${treatmentNumber}` saat aktif, `NULL` saat `VOIDED`; `lapse:*` untuk jejak milestone terlewat) untuk mencegah *race-condition* over-redemption.
   - Pembatalan reservasi men-void klaim secara append-only (`status = 'VOIDED'`) tanpa menghapus baris audit; FK `reservation_id` memakai `onDelete: SetNull` agar kompatibel dengan `reservation-archive.service.ts`.
3. **Sumber Kebenaran Tunggal Diskon**:
   - Nominal potongan uang tetap disimpan dan dihitung lewat `Reservation.discount_amount` dan `resolveReservationBilling` (hanya memotong subtotal treatment, tidak memotong ongkir).
   - `Reservation.loyalty_discount_pct` dan `Reservation.loyalty_redemption_type` hanya berupa metadata audit/tampilan.
   - Harga promo di pricelist adalah harga katalog; diskon loyalty dihitung dari subtotal treatment tersebut.
4. **Halaman Tracking Publik (`/loyalty/:phone`) & Pencatatan Risiko A-001**:
   - Untuk fase awal sesuai arahan pemilik bisnis, URL tracking menggunakan nomor HP (`/loyalty/:phone` dan `/loyalty/:tenantSlug/:phone` untuk isolasi multi-tenant).
   - Mitigasi dasar yang wajib dipasang: rate limit per IP, `Cache-Control: no-store`, `X-Robots-Tag: noindex`, redaksi nomor HP di log, CSP nonce, dan minimisasi PII (hanya nama sapaan, roadmap, riwayat tanggal/nama layanan; nol alamat/GPS/catatan admin; `Child.birth_date` null ditampilkan `"-"`).
   - Risiko enumerasi nomor HP (temuan A-001) dicatat eksplisit di `docs/KNOWN_ISSUES.md` untuk peningkatan ke token/OTP di fase berikutnya.
5. **Pengiriman Link via Invoice Manual**:
   - Link tracking disisipkan ke teks invoice manual (`paymentInvoiceFormatter.ts`), bukan dikirim otomatis pasca-treatment lewat WA/WABA HSM.
6. **Konfigurasi Tenant-Aware (Opt-In)**:
   - Seluruh parameter loyalty disimpan di `Tenant.settings.loyalty` (`src/config/tenant-settings.config.ts`) dengan default `enabled: false`.

## Revisi 2026-12-22 (Fase 2 [AG] - belum deploy ke live)

Keputusan owner / perubahan fondasional (tanpa menghapus keputusan Fase 1 di atas; bagian ini menambah/menyempurnakan):

1. **Klaim otomatis semua jalur booking.** Klaim loyalty diterapkan otomatis oleh `applyAutoLoyaltyForReservation` (bukan manual banner). Banner UI menjadi **read-only** informatif. Berlaku untuk semua jalur create/edit/import yang masuk seam kanonis.
2. **Acuan bulan ulang tahun = `booking_date`.** Kelayakan diskon ultah dinilai dari tanggal booking/jadwal treatment (WIB), bukan waktu input admin.
3. **Pola "TUKAR TEMPAT" ultah (keputusan owner).** Saat treatment ke-4 jatuh di bulan ultah booking: pakai 30% ultah di ke-4; milestone 10% dipindahkan ke treatment ke-12; ke-8 tetap 20%. (Menggantikan deskripsi "sisa pool bergeser urut naik ke milestone berikutnya" untuk kasus ini.)
4. **Max(manual,loyalty) tanpa dobel diskon.** Diskon manual dan loyalty tidak dijumlahkan. Pilih nominal potongan terbesar; bila tie/nominal sama, **manual menang** (loyalty tidak diklaim). Voucher loyalty hanya terpakai (ledger CONFIRMED) bila loyalty yang menang.
5. **Milestone terlewat dicatat `LAPSED` (tanpa kredit retroaktif).** Jika milestone lewat tanpa klaim (mis. booking lebih dulu sebelum fitur aktif / kondisi tidak memenuhi), sistem mencatat ledger `LAPSED` untuk audit; tidak ada kredit retroaktif.
6. **Import/historis `counts_for_loyalty=false`.** Data historis/import tidak otomatis mengklaim loyalty; treatment yang dihitung loyalty harus eksplisit/kanonis.
7. **Baseline korektif kartu offline = diff append-only.** Penyesuaian baseline kartu fisik memakai ledger/event korektif append-only (sumber `offline_card`; penghapusan sinkronisasi memakai void append-only dengan `void_reason='baseline_sync_removed'`), bukan overwrite mutlak buta.
8. **`birth_date_source` (`estimated`/`confirmed`).** Sumber tanggal lahir anak dicatat agar diskon ultah bisa diaudit; `estimated` dari inferensi (usia/teks), `confirmed` hanya dari bukti eksplisit.
9. **Arsip/delete/restore.** Arsip me-void klaim loyalty sebelum delete; restore me-relink klaim voided (idempoten) agar ledger tetap konsisten.
10. **Keputusan owner GA/GB/GC/GD (Fase 4C):** GA auto-apply (diterapkan); GB soft-delete LiveChat tetap audit by-design (teks asli tetap, hanya `is_revoked`) - bukan hard-redact; GC fail-closed DB-error untuk guard staf internal tetap (dengan catatan opt-out klasifikasi `getOrCreateCustomer` agar tidak meracuni `is_internal_staff` saat outage DB) - accepted risk keputusan owner; GD URL publik loyalty berbasis nomor HP tetap accepted risk Fase 1 (#392).
11. **Panduan KalaWeb (M3, 2026-12-23).** Hardcode default URL KalaWeb dihapus dari kode. Artikel panduan tampil hanya bila tenant mengisi `guidancePublicBaseUrl`/`guidanceCmsUrl` atau env `KALAWEB_PUBLIC_BASE_URL`/`KALAWEB_CMS_INTERNAL_URL`; tanpa konfigurasi -> `[]` (tanpa fetch, tanpa URL karangan). Fail-safe CMS tetap `[]`.

**Status implementasi:** kode + test lokal hijau sampai gate Fase 7 (remediasi S-1..S-6 + hardening route/merge legacy); migrasi dibuat; **belum deploy ke live**. Data historis repeat-order (#395) menunggu approval owner untuk --dry-run/--apply.
