# ADR-002 [AG]: Loyalty Program (Milestone + Diskon Ulang Tahun) & Halaman Tracking Publik

- **Status**: Accepted
- **Tanggal**: 2026-12-09
- **Kode Fitur**: `[AG]`

## Konteks

Klinik memiliki program loyalty offline (kartu stempel) dengan aturan:
1. Treatment ke-4, ke-8, dan ke-12 mendapat diskon 10%, 20%, dan 30%.
2. Diskon ulang tahun anak sebesar 30% dapat diklaim mulai treatment ke-4 dalam siklus berjalan selama bulan ulang tahun anak (WIB). Jika 30% sudah terambil saat ulang tahun, sisa jatah diskon dalam siklus (`10%` dan `20%`) bergeser urut naik ke milestone berikutnya.
3. Customer membutuhkan URL tracking yang mudah diakses dari ponsel (*mobile-first*) selain kartu fisik.

## Keputusan Arsitektur

1. **Definisi 1 Treatment**: 1x `Reservation` berstatus `completed` = 1 poin treatment, terlepas dari jumlah `ReservationItem` di dalamnya.
2. **Semantik Indeks & Append-Only Ledger**:
   - `currentPosition = Math.max(0, completedCount + customer.loyalty_offset)`
   - `cycleNumber = Math.floor(currentPosition / cycleLength) + 1`
   - `nextTreatmentNumber = (currentPosition % cycleLength) + 1`
   - Klaim voucher disimpan di tabel `loyalty_redemptions` (`LoyaltyRedemption`) dengan status `PENDING | CONFIRMED | VOIDED` dan kunci unik `active_claim_key` (`${tenantId}:${customerId}:${cycleNumber}:${discountPct}` saat aktif, `NULL` saat `VOIDED`) untuk mencegah *race-condition* over-redemption.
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
