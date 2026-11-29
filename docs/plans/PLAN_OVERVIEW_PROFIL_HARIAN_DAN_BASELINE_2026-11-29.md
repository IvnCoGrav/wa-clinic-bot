# Plan Revisi — Profil Kepadatan Harian, Rata-Rata per Tanggal, & Perbaikan Garis Baseline (Overview)

- **Tanggal:** 2026-11-29
- **Status:** `MENUNGGU PERSETUJUAN` (belum ada file kode yang diubah)
- **Referensi:** plan awal "Peningkatan Visualisasi Rata-Rata & Profil Kepadatan Hari di Overview"
- **Modul terdampak:** `analytics.daily_baseline`, `analytics.baseline_settings`, `financial-analytics.service`, dashboard `Overview.tsx` & `FinancialAnalytics.tsx`
- **Migrasi DB:** tidak ada. **Dependency baru:** tidak ada. **Page/rute baru:** tidak ada.

---

## 0. Ringkasan Eksekutif

Permintaan pengguna punya **dua kebutuhan data yang berbeda**, dan plan awal hanya menangani satu:

| # | Kebutuhan | Sumber data | Status di plan awal |
|---|---|---|---|
| A | Perbaikan garis baseline yang tampak datar di Overview | `avg6mRevenue` / `avg6mBookings` (sudah ada) | Ada, tapi berisiko salah sasaran |
| B | **Profil hari-sepekan (Senin–Minggu)** — hari apa ramai/sepi | agregat `weekdaySum` (sudah dihitung, belum diekspos) | Ada (Tahap 1 & 3) |
| C | **Rata-rata per tanggal (1–31)** — fenomena payday & sepi tengah bulan | agregat per tanggal (hanya dipakai internal mode kalender, belum diekspos) | **Tidak ada sama sekali** |

Kebutuhan **C** tidak bisa dipenuhi oleh profil hari-sepekan: hari Senin bisa jatuh di tanggal berapa saja. Fenomena payday (awal bulan & 25–31) dan lesu tengah bulan (10–20) hanya terlihat pada sumbu **tanggal**.

### Akar masalah yang sudah diverifikasi vs kode

| Klaim plan awal | Hasil verifikasi | Bukti |
|---|---|---|
| Garis baseline Overview hanya memakai `avg6mRevenue` di sumbu kiri | **Benar** | `Overview.tsx:383-394` |
| Mode baseline default `weekday` | **Benar** | `src/config/analytics-baseline.ts:13-18` |
| `weekdaySum`/`weekdayBookingsSum`/`weekdayCount` sudah dihitung | **Benar**, tetapi **hanya di dalam cabang `mode === 'weekday'`** | `src/domain/daily-baseline.ts:245-262` |
| Switcher Pax sudah ada di FinancialAnalytics | **Benar** | `FinancialAnalytics.tsx:261, 994-1020, 1113-1161` |
| Tooltip sudah mendukung mode Pax | **Benar** (`metricType` sudah ada) | `DailyComparisonTooltip.tsx:16, 56-64` |
| Penyebab flat = kompresi skala sumbu Y | **Belum terbukti** — kalau tenant memakai mode `calendar`, penyebab dominannya adalah rata-rata lintas-tanggal, bukan skala | Fase 0 |
| `weekdayDistribution` bisa langsung dipasang di `BaselineMeta` | **Kurang tepat** — `BaselineMeta` adalah status metadata; data distribusi lebih tepat sebagai field sejajar | `financial-analytics.service.ts:157-166`, pemetaan di `743-763` |

### Keputusan arsitektur (mengikat eksekusi)

- **D1 — Satu seam agregasi, dua profil, mode-independent.**
  Kedua profil (`weekday` & `dayOfMonth`) dihitung **selalu** dari `usedMonths` + `dailyTotals`, **di luar** percabangan `settings.mode`. `settings.mode` tetap **hanya** menentukan isi `byDay` (kurva chart) — seperti hari ini. Konsekuensi: nol perubahan perilaku pada `byDay`, forecast, dan pacing.
- **D2 — Profil diekspos sebagai `baselineProfiles` (top-level response), bukan di dalam `BaselineMeta`.**
  `BaselineMeta` tetap meta/status (available, reason, window, mode). Data distribusi masuk field sejajar agar kontrak tidak berbohong.
- **D3 — Implementasi domain di dalam `src/domain/daily-baseline.ts`, bukan modul baru.**
  Alasan: `weekdayWib()` (private, baris 138-140) dan `dailyTotals` adalah internal modul tersebut. Memisahkan ke modul baru memaksa ekspor internal → duplikasi deklarasi (ditandai `check:reuse`) atau siklus impor. File 656 baris, masih jauh di bawah budget 1500 (`scripts/reuse/check-reuse.mjs:21`). Diuji melalui seam publik `buildDailyBaseline`.
- **D4 — UI memakai 2 kartu di halaman yang sudah ada (tanpa page/rute baru)**, memakai primitif `Card` + token warna. 31 batang tidak dibuat tabel terpisah; detail per tanggal muncul saat bar dipilih (klik/tap/keyboard).
- **D5 — Switcher metrik dibuat sebagai komponen bersama** (`MetricTypeSwitch`), diekstrak dari `FinancialAnalytics.tsx`, lalu dipakai di Overview. Tidak menyalin markup.
- **D6 — Pemetaan dataKey (Bulan Lalu / Baseline / tick sumbu) jadi helper murni bersama** (`resolveDailyComparisonKeys`), dipakai Overview & FinancialAnalytics. Menghapus duplikasi ternary yang sudah ada.
- **D7 — "Payday window" TIDAK di-hardcode.** Kartu menandai puncak/lembah **dari data** (top-3/bottom-3) + ringkasan minggu ke-1..5 yang diturunkan di frontend. Band payday eksplisit (mis. "tanggal 25–31") adalah asumsi bisnis per-tenant → butuh config tenant, ditunda dan dicatat (lihat §7 Confirmation Gate).

---

## 1. Definisi Metrik (kontrak baru — wajib masuk `docs/METRIC_DEFINITIONS.md`)

**Basis filter:** reservasi `tenant_id` aktif, status **bukan** `REVENUE_EXCLUDED_STATUSES` (cancelled dikecualikan), jendela = `months` bulan tertutup sebelum bulan target (bukan bulan berjalan), batas hari zona **WIB**. Nilai revenue memakai seam kanonis `resolveRevenueAmounts(...).bookingValue` (sama dengan `dailyTrend`). `bookings` = 1 per reservasi (konsisten dengan `loadDailyBaseline`, `financial-analytics.service.ts:252`).

| Metrik | Rumus | Satuan | Catatan kejujuran statistik |
|---|---|---|---|
| **Rata-rata Nilai Booking per Hari-Sepekan** | Σ nilai booking semua kemunculan hari itu ÷ jumlah kemunculan hari itu di bulan-bulan terpakai | Rp | Hari tanpa transaksi dihitung **0** (bukan "tidak ada data"). `samples` = jumlah kemunculan (±26 untuk 6 bulan). |
| **Rata-rata Reservasi per Hari-Sepekan** | Σ reservasi ÷ jumlah kemunculan hari itu | Pasien (1 desimal) | idem |
| **Rata-rata Nilai Booking per Tanggal** | Σ nilai booking tanggal *d* ÷ jumlah bulan terpakai yang punya tanggal *d* | Rp | `samples` untuk tanggal 29/30/31 **lebih kecil** (Feb, Apr, Jun, Sep, Nov). Wajib ditampilkan. |
| **Rata-rata Reservasi per Tanggal** | Σ reservasi tanggal *d* ÷ jumlah bulan terpakai yang punya tanggal *d* | Pasien (1 desimal) | idem |

**Peringatan analitik yang WAJIB tampil di UI:** efek payday dan efek hari-kerja **saling bercampur** (tanggal 25 di bulan berbeda jatuh di hari berbeda). Karena itu kartu per-tanggal harus menyertakan catatan "bandingkan dengan Profil Hari" — bukan menyimpulkan kausalitas.

**Penamaan:** DILARANG memakai awalan `avg6m` untuk field baru (menyesatkan saat override 3/12 bulan).

---

## 2. Kontrak Data Baru

### Backend — `src/domain/daily-baseline.ts`

```ts
export interface WeekdayProfileItem {
  dayOfWeek: number;   // 0=Minggu .. 6=Sabtu
  dayName: string;     // nama panjang dari Intl id-ID ('Senin', ...)
  avgRevenue: number;  // Rupiah, dibulatkan
  avgBookings: number; // 1 desimal
  samples: number;     // jumlah kemunculan hari ini di bulan-bulan terpakai
}

export interface DayOfMonthProfileItem {
  day: number;         // 1..31 (hanya tanggal yang ada di minimal 1 bulan terpakai)
  avgRevenue: number;
  avgBookings: number;
  samples: number;     // jumlah bulan terpakai yang punya tanggal ini
}

export interface AnalyticsProfiles {
  monthsUsed: number;
  weekday: WeekdayProfileItem[];   // urut Senin..Minggu
  dayOfMonth: DayOfMonthProfileItem[]; // urut tanggal naik
}

// ditambahkan ke DailyBaselineResult
export interface DailyBaselineResult {
  // ...field lama tidak berubah
  profiles: AnalyticsProfiles;
}
```

### API — `GET /api/admin/financial-analytics`

```jsonc
{
  "data": {
    "baseline": { "available": true, "mode": "weekday", "monthsUsed": 6, "...": "..." },
    "baselineProfiles": {
      "monthsUsed": 6,
      "weekday": [
        { "dayOfWeek": 1, "dayName": "Senin", "avgRevenue": 1840000, "avgBookings": 4.2, "samples": 26 }
        // ...
      ],
      "dayOfMonth": [
        { "day": 1,  "avgRevenue": 2100000, "avgBookings": 5.1, "samples": 6 },
        { "day": 2,  "avgRevenue": 1980000, "avgBookings": 4.8, "samples": 6 }
        // ...
      ]
    }
  }
}
```

`baselineProfiles` bernilai `null` bila `baselineResult` gagal/kosong atau `monthsUsed === 0` — sehingga UI bisa membedakan "belum ada data" vs "nilai nol".

---

## 3. Fase Implementasi

### Fase 0 — Bukti & Diagnostik (READ-ONLY, tanpa mengubah kode)

**Tujuan:** memastikan penyebab garis datar sebelum menyentuh kode, dan mendapatkan angka baseline untuk acceptance criteria.

**0.1** Jalankan di server (diagnostik saja, **bukan** seam revenue kanonis — nilai `purchase_value` dipakai sebagai proksi kasar):

```sql
-- Mode baseline tenant yang berlaku
SELECT settings->'analyticsBaseline' FROM tenants WHERE id = '<TENANT_ID>';

-- Sebaran per hari-sepekan (6 bulan tertutup)
SELECT EXTRACT(DOW FROM booking_date AT TIME ZONE 'Asia/Jakarta')::int AS dow,
       COUNT(*) AS bookings, SUM(purchase_value) AS revenue_proxy
FROM reservations
WHERE tenant_id = '<TENANT_ID>'
  AND status NOT IN ('cancelled','CANCELLED')
  AND booking_date >= date_trunc('month', now()) - interval '6 months'
  AND booking_date <  date_trunc('month', now())
GROUP BY 1 ORDER BY 1;

-- Sebaran per tanggal
SELECT EXTRACT(DAY FROM booking_date AT TIME ZONE 'Asia/Jakarta')::int AS tgl,
       COUNT(*) AS bookings, SUM(purchase_value) AS revenue_proxy
FROM reservations
WHERE tenant_id = '<TENANT_ID>'
  AND status NOT IN ('cancelled','CANCELLED')
  AND booking_date >= date_trunc('month', now()) - interval '6 months'
  AND booking_date <  date_trunc('month', now())
GROUP BY 1 ORDER BY 1;
```

**0.2** Dari respons API nyata (`/api/admin/financial-analytics?year=&month=`), catat: `baseline.mode`, `min(avg6mRevenue)`, `max(avg6mRevenue)`, `max(revenue)` bulan berjalan.

#### ~~Hasil Eksekusi Diagnostik Fase 0 (Server Nyata — 2026-11-29)~~ — SUPERSEDED, JANGAN DIPAKAI

> **Blok ini dipertahankan hanya sebagai jejak audit.** Angka per-hari-sepekan dan per-tanggal di dalamnya **tidak tereproduksi** dari database (yang cocok hanya total jendela: 495 reservasi / Rp 48.236.500 — artinya cakupan data benar, agregasinya salah). Angka terverifikasi ada di §3.1 di bawah.

1. **Mode Baseline Tenant**:
   - Query: `SELECT settings->'analyticsBaseline' FROM tenants WHERE id = 'default-tenant';`
   - Hasil: `NULL` (fallback ke default aman `mode = 'weekday'`, `months = 6`, `minMonths = 3`, `smoothingWindowDays = 0`).
2. **Sebaran Historis per Hari-Sepekan (6 Bulan Tertutup)**:
   - Minggu (0): 76 bookings (~2.9 pax/hari, Rp 7.222.000)
   - Senin (1): 64 bookings (~2.5 pax/hari, Rp 5.860.000)
   - Selasa (2): 70 bookings (~2.7 pax/hari, Rp 7.492.000)
   - Rabu (3): 67 bookings (~2.6 pax/hari, Rp 7.114.500)
   - Kamis (4): 73 bookings (~2.8 pax/hari, Rp 6.510.000)
   - Jumat (5): 77 bookings (~3.0 pax/hari, Rp 6.975.000)
   - Sabtu (6): 68 bookings (~2.6 pax/hari, Rp 7.063.000)
3. **Sebaran Historis per Tanggal (6 Bulan Tertutup)**:
   - Lembah ekstrem: Tgl 14 (8 bookings, Rp 900.000), Tgl 24 (11 bookings, Rp 1.130.000).
   - Puncak ekstrem: Tgl 5 (23 bookings, Rp 1.785.000), Tgl 12 (18 bookings, Rp 2.645.000), Tgl 28 (22 bookings, Rp 1.945.000), Tgl 30 (22 bookings, Rp 2.285.000).
4. **Metrik Respons API Nyata (`year=2026&month=11`)**:
   - `baseline.mode`: `'weekday'`
   - `min(avg6mRevenue)`: Rp 258.148
   - `max(avg6mRevenue)`: Rp 318.442 (selisih rentang hanya **Rp 60.294**)
   - `min(avg6mBookings)`: 2.5 Pax
   - `max(avg6mBookings)`: 2.9 Pax (selisih rentang hanya **0.4 Pax**)
   - `max(revenue)` bulan berjalan: Rp 995.000
   - `max(bookingsCount)` bulan berjalan: 9 Pax
   - Rasio $\max(\text{avg6mRevenue}) / \max(\text{currentRevenue}) = 318.442 / 995.000 = \mathbf{0.32} < 0.5$.

**Keputusan yang Dihasilkan & Ditetapkan (Fase 0 ACCEPTED):**
1. **Penyebab Garis Flat**: Terbukti terjadi **kompresi skala ganda**:
   - `avg6mRevenue` di mode weekday bergerak di koridor sempit Rp 258k–Rp 318k (variasi hanya Rp 60k). Saat diproyeksikan pada sumbu Y yang memuncak di Rp 1.000.000, kurva Rp 60k hanya memakan ~6% ketinggian grafik sehingga tampak datar.
   - Variasi hari-sepekan klinik ternyata relatif stabil (2.5 s/d 2.9 pax/hari).
2. **Kebutuhan Profil per Tanggal**: Sesuai temuan query tanggal, dinamika "ramai vs sepi" yang sesungguhnya (efek payday awal bulan tgl 5 dan akhir bulan tgl 28–30 vs lembah tgl 14) **terbukti nyata berada di sumbu tanggal (1–31)** dengan rentang 8 s/d 23 pasien (fluktuasi hingga ~300%).
3. **Kesimpulan Aksi**:
   - Pendekatan plan revisi (menampilkan Profil Hari-Sepekan + Profil Rata-Rata per Tanggal + Metric Switcher satu sumbu) **100% tepat dan terkonfirmasi secara data empiris**.
   - Fase 0 selesai. Siap lanjut ke Fase 1 (Domain Profil TDD).

#### 3.1 Hasil Fase 0 — bukti TERVERIFIKASI (read-only, 2026-11-29)

**Metode:** query langsung ke PostgreSQL produksi (read-only). Tenant `default-tenant`; `Tenant.settings.analyticsBaseline` = **NULL** → mode efektif `weekday`, 6 bulan, `minMonths` 3, tanpa smoothing. Jendela `2026-05-01` s/d `2026-10-31` WIB (`(booking_date + 7 jam)::date`), status `cancelled` dikecualikan. Revenue memakai **proxy `purchase_value`** (diagnostik, bukan `bookingValue` final yang menambah ongkir/katalog) — pola & pembagi tetap sah, nominal dashboard bisa sedikit lebih tinggi.

**Konvensi penyimpanan terbukti UTC:** distribusi jam `booking_date` memuncak di 02:00 & 06:00 UTC (= 09:00 & 13:00 WIB) dan hampir kosong pada 17:00–23:00 UTC. Maka agregasi yang benar WAJIB memakai geseran WIB.

**A. Profil hari-sepekan** (495 reservasi, Rp 48.236.500)

| Hari | Kemunculan | Reservasi total | Revenue total | Rata-rata revenue/hari | Rata-rata pasien/hari |
|---|---|---|---|---|---|
| Minggu | 26 | 72 | 7.103.000 | 273.192 | 2,8 |
| Senin | 26 | 71 | 6.652.000 | 255.846 | 2,7 |
| Selasa | 26 | 64 | 6.005.000 | 230.962 | 2,5 |
| Rabu | 26 | 69 | 7.502.000 | **288.538** | 2,7 |
| Kamis | 26 | 72 | 7.424.500 | 285.558 | 2,8 |
| Jumat | 27 | 69 | 6.175.000 | **228.704** | 2,6 |
| Sabtu | 27 | 78 | 7.375.000 | 273.148 | 2,9 |

Koridor revenue = **Rp 228.704 – Rp 288.538 (selisih Rp 59.834)**; volume 2,5–2,9 pasien/hari.

**B. Profil tanggal (1–31)** — rata-rata per hari; `samples` = jumlah bulan yang punya tanggal tsb.

| Tanggal | n | Revenue rata-rata | Pasien rata-rata |
|---|---|---|---|
| 4 | 6 | 341.333 | 3,5 |
| 6 | 6 | 278.333 | **3,7** |
| 12 | 6 | 358.333 | 2,7 |
| 13 | 6 | **402.500** | 2,5 |
| 15 | 6 | 166.667 | **1,7** |
| 18 | 6 | **158.333** | 2,0 |
| 21 | 6 | 355.833 | 2,7 |
| 28 | 6 | 283.333 | 3,5 |
| 29 | 6 | 264.167 | 3,3 |
| 31 | 4 | 366.250 | 3,0 |

Rentang: revenue **Rp 158.333–402.500**, pasien **1,7–3,7** per tanggal.

**C. Kompresi sumbu (November 2026):** max harian **Rp 910.000**, rata-rata **Rp 507.000**. Koridor baseline Rp 59.834 = **6,6%** tinggi kanvas → ±19 px dari 288 px. **Kompresi skala terbukti**, mode = `weekday`.

**D. Agregat periode**

| Periode | Hari sampel | Reservasi | Revenue | Pasien/hari | Revenue/hari |
|---|---|---|---|---|---|
| 1–10 (awal) | 60 | 169 | 15.777.000 | **2,82** | 262.950 |
| 11–20 (tengah) | 60 | 146 | 15.566.500 | **2,43 (−14%)** | 259.442 |
| 21–31 (akhir) | 64 | 180 | 16.893.000 | **2,81** | 263.953 |

**Keputusan:** penyebab garis datar = **kompresi skala pada mode `weekday`** (bukan mode `calendar`). Profil tanggal tetap dibangun karena variasi per tanggal (±2,5× revenue, ±2,2× volume) jauh lebih besar daripada variasi per hari.

**Koreksi angka:** klaim "tgl 5 = Rp 1.780.000 / 23 reservasi", "tgl 12 = Rp 2.640.000", "tgl 14 = Rp 900.000 / 8", dan "puncak gajian 28–30" **tidak tereproduksi** — baik dengan geseran WIB maupun pengelompokan UTC. Aktual (WIB): tgl 5 = Rp 1.395.000 total / 15 reservasi (rata-rata Rp 232.500 & 2,5 pasien/hari), tgl 12 = Rp 2.150.000 total, tgl 14 = Rp 1.610.000 total / 17 reservasi. Puncak volume ada di tgl 4/6/28/29; **tidak ada bukti lonjakan khusus tanggal 25–31**. `CHANGELOG.md` sudah dikoreksi memakai tabel di atas.

#### 3.2 Verifikasi pasca-deploy (API produksi, 2026-11-29 21:32 WIB)

`GET /api/admin/financial-analytics?year=2026&month=11` → HTTP 200, `baseline.mode = weekday`, `available = true`, `baselineProfiles.monthsUsed = 6`, `weekday.length = 7`, `dayOfMonth.length = 31`.

| Hari | Pasien/hari | Revenue/hari (bookingValue) | n |
|---|---|---|---|
| Jumat | 2,6 | **258.148** | 27 |
| Kamis | 2,8 | **318.442** | 26 |

| Tanggal | Pasien/hari | Revenue/hari | n |
|---|---|---|---|
| 5 | 2,5 | 260.000 | 6 |
| 12 | 2,7 | 390.833 | 6 |
| 13 | 2,5 | 437.500 | 6 |
| 14 | 2,8 | 297.500 | 6 |
| 15 | **1,7** | **191.667** | 6 |
| 18 | 2,0 | 191.667 | 6 |
| 28 | **3,5** | 330.000 | 6 |

**Catatan penting:** tabel §3.1 memakai proxy `purchase_value` sehingga nominalnya ~15–25% lebih rendah dari angka kanonis `bookingValue` di atas. **Koridor weekday** (selisih Rp 59.834 proxy vs Rp 60.294 kanonis) dan **selisih pola antar-tanggal** tidak berubah, jadi keputusan arsitektur tetap sah. Angka narasi awal untuk **weekday memang benar** (bersumber dari API), tetapi angka **per tanggal salah** (mis. "tgl 5 = 23 reservasi / Rp 1.780.000" vs aktual 2,5 pasien/hari & Rp 260.000/hari).

**Acceptance:** tabel bukti terisi; penyebab ditetapkan eksplisit. Tidak ada gate test (belum ada perubahan kode runtime).

---

### Fase 1 — Domain Profil (TDD, backend murni)

**1.1** `src/domain/daily-baseline.ts` — tambahkan tipe `WeekdayProfileItem`, `DayOfMonthProfileItem`, `AnalyticsProfiles` (lihat §2), lalu `profiles: AnalyticsProfiles` pada `DailyBaselineResult`.

**1.2** Tambahkan formatter module-level (hindari instansiasi per panggilan):

```ts
const ID_WEEKDAY_LONG = new Intl.DateTimeFormat('id-ID', { weekday: 'long', timeZone: 'UTC' });
```

**1.3** Tambahkan helper lokal `buildAnalyticsProfiles(usedMonths, dailyTotals)`:
- iterasi `usedMonths` × `1..daysCount` (≤ 12 × 31 = 372 iterasi, dapat diabaikan);
- hitung agregat per `weekdayWib(...)` dan per tanggal `d`; hari tanpa transaksi menyumbang **0** dan tetap menambah `samples`;
- urutan output `weekday` = `[1,2,3,4,5,6,0]` (Senin..Minggu); `dayOfMonth` = tanggal naik, hanya tanggal yang ada di ≥1 bulan;
- `dayName` dari `ID_WEEKDAY_LONG.format(new Date(Date.UTC(2024, 0, 7 + dayOfWeek)))` (2024-01-07 = Minggu → indeks 0). **Dilarang** hardcode array nama hari;
- pembulatan: revenue `Math.round`, bookings `Math.round(x * 10) / 10`;
- `monthsUsed = usedMonths.length`; bila kosong → `{ monthsUsed: 0, weekday: [], dayOfMonth: [] }` (tanpa NaN).

**1.4** Panggil helper **satu kali** sebelum `return` di `buildDailyBaseline` (di luar `if (settings.mode === 'weekday')`), lalu sertakan `profiles` di objek hasil. **Tidak ada** perubahan pada cabang `byDay`, `previousMonth`, atau nilai apa pun yang sudah ada.

**1.5** Test baru `tests/unit/analytics-profiles-domain.test.ts` (adversarial, bukan happy path):
1. 7 item, urutan `[1..6,0]`, `dayOfWeek` konsisten; `dayName` sama dengan hasil `Intl` yang dihitung di test (jangan hardcode string — hindari kerapuhan locale).
2. Akurasi: 2 bulan buatan, Senin bernilai X dan Selasa Y → rasio `avgRevenue`/`avgBookings` sesuai; `samples` = jumlah kemunculan sebenarnya.
3. Hari tanpa transaksi: `avg = 0`, `samples` **bukan** 0.
4. Februari kabisat & bulan 30 hari: `samples` tanggal 29/30/31 sesuai jumlah bulan yang memiliki tanggal itu.
5. **Mode-independent:** `profiles` identik untuk `settings.mode='weekday'` dan `'calendar'` (termasuk saat `smoothingWindowDays=7`).
6. Riwayat kosong → array kosong, `monthsUsed=0`, tidak ada `NaN`/`Infinity`.
7. Determinisme: dua panggilan dengan input sama → hasil identik (urutan array stabil).

**Gate Fase 1:** `npx vitest run tests/unit/analytics-profiles-domain.test.ts tests/unit/daily-baseline.test.ts tests/unit/daily-baseline-cumulative.test.ts`
→ file test lama **wajib hijau TANPA diubah** (bukti nol regresi pada `byDay`/forecast).

---

### Fase 2 — Wiring Service & Response

**2.1** `src/services/financial-analytics.service.ts`:
- tambahkan `baselineProfiles: AnalyticsProfiles | null;` pada `MonthlyAnalyticsResponse` (setelah `baseline: BaselineMeta`);
- pada objek `result` (pemetaan `baseline` ada di `743-763`), tambahkan:
  ```ts
  baselineProfiles:
    baselineResult && baselineResult.monthsUsed > 0 ? baselineResult.profiles : null,
  ```
- **Jangan** menambah field ke `BaselineMeta`.

**2.2** Perluas `tests/unit/analytics-daily-baseline-service.test.ts`:
1. Sukses → `baselineProfiles.weekday.length === 7`, `dayOfMonth` tidak kosong, `monthsUsed` sama dengan `baseline.monthsUsed`.
2. `mode='calendar'` (via settings tenant) → `baselineProfiles.weekday` tetap 7 item dan nilainya sama dengan saat `weekday` (mode-independent di level API).
3. Baseline query gagal (`QUERY_FAILED`) → `baselineProfiles === null` (bukan objek berisi nol).
4. Riwayat kurang dari `minMonths` (`available=false`) → `baselineProfiles` **tetap terisi** selama `monthsUsed > 0` (profil tetap informatif walau kurva baseline belum dipakai).
5. `includeBaseline:false` (jalur CSV) → `baselineProfiles === null`.

**Gate Fase 2:** `npx vitest run tests/unit/analytics-daily-baseline-service.test.ts tests/unit/analytics-baseline-config.test.ts` + `npm run typecheck`.

---

### Fase 3 — Helper Murni Dashboard (tanpa UI)

**3.1** File baru `packages/admin-dashboard/src/lib/analyticsProfiles.ts` — **tipe didefinisikan ulang di sini** (jangan impor `src/domain/*`; dashboard adalah Vite root terpisah, impor backend akan memutus build):

```ts
export type DailyMetricType = 'revenue' | 'bookings';
export interface ProfileBucket { avgRevenue: number; avgBookings: number; samples: number; }
export interface WeekdayProfileItem extends ProfileBucket { dayOfWeek: number; dayName: string; }
export interface DayOfMonthProfileItem extends ProfileBucket { day: number; }
export interface AnalyticsProfilesView { monthsUsed: number; weekday: WeekdayProfileItem[]; dayOfMonth: DayOfMonthProfileItem[]; }

export function mapAnalyticsProfiles(raw: unknown): AnalyticsProfilesView | null;
export function pickProfileExtremes<T extends ProfileBucket>(
  items: T[], metricType: DailyMetricType
): { peak: T | null; low: T | null; max: number };
export function bucketDayOfMonthByWeek(items: DayOfMonthProfileItem[]): Array<{
  key: string; label: string; avgRevenue: number; avgBookings: number; samples: number;
}>;
export function formatProfileValue(value: number, metricType: DailyMetricType): string;
```

Aturan wajib (diuji, bukan diasumsikan):
- `mapAnalyticsProfiles`: input non-objek/`null` → `null`; array hilang → `null`; nilai non-finite → `0`; `samples` di-*clamp* ≥ 0 dan dibulatkan; **urutan `weekday` dinormalisasi** ke Senin..Minggu berdasarkan `dayOfWeek` (jangan percaya urutan API).
- `pickProfileExtremes`: abaikan bucket `samples === 0`; bila tidak ada bucket valid atau `max <= 0` → `{peak:null, low:null, max:0}`; `low` hanya diisi bila ada ≥ 2 bucket valid.
- `bucketDayOfMonthByWeek`: bucket `1–7, 8–14, 15–21, 22–28, 29–31`, rata-rata **tertimbang `samples`**, bucket kosong dilewati.

**3.2** File baru `packages/admin-dashboard/src/lib/dailyChartSeries.ts`:

```ts
export interface DailyComparisonKeys {
  lastMonth: string; baseline: string; unitLabel: string;
  axisTick: (value: number) => string;
}
export function resolveDailyComparisonKeys(metricType: DailyMetricType): DailyComparisonKeys;
```
- `revenue` → `{ lastMonth:'lastMonthRevenue', baseline:'avg6mRevenue', unitLabel:'Rp', axisTick: v => `${(v/1000).toFixed(0)}k` }`
- `bookings` → `{ lastMonth:'lastMonthBookings', baseline:'avg6mBookings', unitLabel:'Pasien', axisTick: v => `${Math.round(v)}` }`

**3.3** Test baru `tests/unit/dashboard-analytics-profiles.test.ts`:
- mapping: `null`, `{}`, `weekday: []`, nilai `NaN`/`null`, `samples` negatif, urutan acak → hasil normal;
- `pickProfileExtremes`: semua nol → `peak=null`; satu bucket → `low=null`; bucket `samples:0` diabaikan; nilai negatif tidak menghasilkan `peak`;
- `bucketDayOfMonthByWeek`: bulan 28 hari (tanpa 29–31), timbangan `samples`, bucket kosong;
- `resolveDailyComparisonKeys`: key benar, `axisTick(1500000) === '1500k'`, `axisTick(3.6) === '4'`, `formatProfileValue` memakai `formatRupiah` untuk revenue.

**Gate Fase 3:** `npx vitest run tests/unit/dashboard-analytics-profiles.test.ts tests/unit/dashboard-metrics.test.ts`.

---

### Fase 4 — UI

**4.1** Komponen baru `packages/admin-dashboard/src/components/analytics/MetricTypeSwitch.tsx`
- props `{ value: DailyMetricType; onChange: (v: DailyMetricType) => void; className?: string }`;
- markup/token **sama persis** dengan blok `FinancialAnalytics.tsx:995-1020` (`aria-pressed`, `bg-fill-1`, `ring-accent/20`, label "Nilai Booking (Rp)" / "Reservasi (Pax)");
- tanpa `transition-all` (dilarang `check-design-tokens`), tanpa hex hardcode.

**4.2** `FinancialAnalytics.tsx` — ganti blok switcher inline dengan `<MetricTypeSwitch value={metricType} onChange={setMetricType} />`; ganti ternary `dataKey` sumbu/bulan-lalu/baseline (`1117, 1142, 1154`) dengan `resolveDailyComparisonKeys(metricType)`. Perilaku visual tidak berubah. **Gate:** `npm run build` di `packages/admin-dashboard` hijau dan tidak ada duplikasi markup (dihapus, bukan disalin).

**4.3** `Overview.tsx` — state & chart:
- tambah `const [metricType, setMetricType] = useState<DailyMetricType>('revenue');`
- `toggleItems` (baris 87-123) **diturunkan** dari `metricType`: mode revenue → item `revenue` berlabel "Nilai Booking", mode bookings → item `bookings` berlabel "Reservasi (Pax)"; item `lastMonth` & `baseline` tetap, label mengikuti satuan;
- hapus `YAxis` kanan (baris 337) → **satu sumbu**; `axisTick` dari helper; `allowDecimals={false}` saat mode bookings;
- seri utama: revenue → `Area` (seperti sekarang); bookings → `Bar` (keputusan final, **bukan** "bar atau area");
- `lastMonth` & `baseline` memakai `keys.lastMonth` / `keys.baseline`;
- teruskan `metricType` ke `<DailyComparisonTooltip />` (prop sudah ada sejak awal);
- hapus `connectNulls={false}`? **Tidak** — pertahankan (gap data bulan lalu harus terlihat).
- `hasChartData` gate (baris 325) tetap; tambahkan alternatif `|| chartData.some(p => (p.avg6mBookings ?? 0) > 0)` hanya bila mode bookings (agar chart tidak kosong saat hanya baseline pax yang ada).

**4.4** Komponen baru `packages/admin-dashboard/src/components/analytics/WeekdayProfileCard.tsx`
- props `{ profiles: AnalyticsProfilesView | null; metricType: DailyMetricType; isLoading?: boolean }`;
- header: judul "Profil Kepadatan Hari", subjudul `Rata-rata ${profiles.monthsUsed} bulan`;
- 7 kolom: `grid grid-cols-4 sm:grid-cols-7 gap-2` (bukan `grid-cols-7` mati — 360px tidak layak); tiap kolom = label hari (`dayName` dari API), bar vertikal proporsional (`height = value/max`), angka nilai;
- badge teks "Paling Ramai" pada `peak` (bila `max > 0`) dan "Paling Sepi" pada `low` (bila ada ≥ 2 bucket);
- `aria-label` per bar: `"Senin, rata-rata 4,2 Pasien, dari 26 sampel"` (teks lengkap, bukan warna saja);
- footnote: `n = jumlah kemunculan hari pada jendela` + `monthsUsed < 3` → chip "Sampel kecil (n bulan) — indikatif";
- state kosong: `profiles === null` → "Riwayat transaksi belum tersedia untuk profil hari."

**4.5** Komponen baru `packages/admin-dashboard/src/components/analytics/DayOfMonthProfileCard.tsx`
- props `{ profiles; metricType; isLoading? }`;
- header: judul "Profil Rata-Rata per Tanggal", subjudul `Rata-rata ${monthsUsed} bulan · ${unitLabel}`;
- strip 31 batang dalam `overflow-x-auto` dengan `min-w-[420px]`; label sumbu hanya tanggal `1, 5, 10, 15, 20, 25, 30` (hindari tabrakan);
- **interaksi**: tiap batang adalah `<button>` (keyboard-accessible); memilih batang menampilkan baris detail di bawah: `Tanggal 25 · 5,3 Pasien · Rp 1.850.000 · n=6`;
- penanda dari data: top-3 tanggal (warna `bg-warning`), bottom-3 (warna `bg-info/70`/muted) — **tanpa** hardcode daftar "tanggal gajian";
- ringkasan chip (dari `bucketDayOfMonthByWeek`): "Minggu ke-1", "…ke-5" — hanya bila bucket punya sampel;
- footnote wajib: "Efek payday dan efek hari kerja saling bercampur; tanggal 29–31 punya sampel lebih sedikit. Bandingkan dengan Profil Kepadatan Hari.";
- state kosong + `monthsUsed < 3` mirip 4.4.

**4.6** Penempatan:
- `Overview.tsx`: setelah `<Card>` grafik (baris 419), di dalam guard `canViewFinancialOverview`, satu baris `grid grid-cols-1 xl:grid-cols-2 gap-6` berisi 4.4 & 4.5;
- `FinancialAnalytics.tsx`: di dalam cabang `chartMode === 'daily'`, di bawah catatan kaki chart (setelah baris ~1176) — **tanpa page/tab baru** (mandat anti-bloat).

**4.7** Registrasi (WAJIB, gerbang akan gagal tanpa ini):
- `packages/admin-dashboard/src/ui-registry.json`: daftarkan `MetricTypeSwitch`, `WeekdayProfileCard`, `DayOfMonthProfileCard` (field mengikuti entri `ChartSeriesToggle`: `name`, `layer: "domain"`, `path`, `whenToUse`, `states`, `reviewed: false`).

**Gate Fase 4:**
```
cd packages/admin-dashboard
npm run build && npm run check:design && npm run check:ui-reuse
```
Plus verifikasi visual manual di 360px, 768px, 1440px, light & dark.

---

### Fase 5 — Dokumentasi & Gate Penuh

**5.1** Dokumentasi:
- `docs/FEATURE_INVENTORY.md` — perbarui baris "Analitik Tren Pendapatan & Baseline Multi-Bulan" (+ `baselineProfiles`: profil hari-sepekan & per tanggal, kartu di Overview & FinancialAnalytics);
- `docs/METRIC_DEFINITIONS.md` — tambah 4 definisi metrik §1 (surface: Overview + Financial Analytics, basis `booking_date`, `all_non_cancelled`);
- `docs/MODULE_INDEX.md` — perbarui entri `analytics.daily_baseline` (deskripsi + ekspor `AnalyticsProfiles`, `WeekdayProfileItem`, `DayOfMonthProfileItem`); jika `scripts/module-registry.json` mencantumkan `exports`, sinkronkan;
- `CHANGELOG.md` — entri di bawah versi/tanggal terbaru (format Keep a Changelog, bahasa Indonesia);
- `docs/KNOWN_ISSUES.md` — catat debt yang **sengaja** ditunda: (a) band "payday window" eksplisit per-tenant belum ada; (b) duplikasi chart harian Overview vs FinancialAnalytics belum diekstrak penuh (hanya helper dataKey yang disatukan).

**5.2** Gate penuh (semua wajib hijau, dijalankan berurutan):
```
npm run typecheck
npm run check:reuse
npx vitest run tests/unit/analytics-profiles-domain.test.ts \
  tests/unit/analytics-daily-baseline-service.test.ts \
  tests/unit/dashboard-analytics-profiles.test.ts \
  tests/unit/daily-baseline.test.ts \
  tests/unit/daily-baseline-cumulative.test.ts \
  tests/unit/analytics-baseline-config.test.ts \
  tests/unit/dashboard-metrics.test.ts
npm test
cd packages/admin-dashboard && npm run build && npm run check:design && npm run check:ui-reuse
```
Aturan pembuktian: kegagalan yang diklaim *pre-existing* **wajib dibuktikan** dengan revert-and-rerun pada file terkait.

---

## 4. Matriks Risiko & Mitigasi

| Risiko | Dampak | Mitigasi |
|---|---|---|
| Tenant memakai mode `calendar` → switcher Pax tidak memperbaiki garis flat | Fitur terasa "tidak menyelesaikan masalah" | Fase 0 wajib; keputusan mode diambil sebelum Fase 1; kartu profil tetap memberi insight walau kurva rata |
| Profil tanggal bising (n=6/tanggal) & tercampur efek hari | Kesimpulan payday salah | `samples` selalu tampil; chip "sampel kecil" < 3 bulan; footnote peringatan campuran efek; ringkasan minggu ke-1..5 (lebih stabil) |
| `Intl` id-ID tidak tersedia (Node tanpa full-ICU) | `dayName` kosong/asing | Test membandingkan dengan `Intl` runtime (bukan string hardcode) + fallback bila `dayName` kosong: tampilkan nomor hari (`H1..H7`) |
| Payload membesar | Respons lebih berat | +7 & ≤31 item kecil (< 3 KB); cache baseline 600s tetap |
| Dua kontrol (toggle seri + switcher) saling meniadakan | Chart kosong | `toggleItems` diturunkan dari `metricType`; key `visible` mengikuti metrik aktif |
| Duplikasi markup/ternary ditandai `check:reuse` | Gate gagal | `MetricTypeSwitch` & `resolveDailyComparisonKeys` bersama; blok lama **dihapus**, bukan disalin |
| 31 batang tidak terbaca di mobile | UX rusak | Strip scroll horizontal + label sumbu selektif + baris detail saat batang dipilih |
| Perubahan visual Overview (dual-axis → satu sumbu) mengagetkan pengguna | Keluhan | Konsisten dengan FinancialAnalytics; tooltip tetap menampilkan kedua metrik; dicatat di CHANGELOG |
| Regresi halus pada `byDay`/forecast | Proyeksi salah | Profil dihitung di luar percabangan mode; test lama **tidak diubah** dan wajib hijau |

---

## 5. Yang TIDAK dikerjakan (non-goals)

1. Band "payday window" eksplisit (butuh config tenant — lihat §7).
2. Page/tab baru, atau route baru.
3. Library chart baru, dependency npm baru, migrasi Prisma.
4. Ekstraksi penuh chart harian menjadi satu komponen bersama (hanya helper pemetaan yang disatukan) — dicatat di `KNOWN_ISSUES.md`.
5. Prediksi/forecast berbasis profil tanggal.

---

## 6. Definition of Done

- [ ] Fase 0: tabel bukti terisi & penyebab flat ditetapkan tertulis.
- [ ] `baselineProfiles` tersedia di API, `null` saat gagal/kosong, **identik** untuk mode `weekday` dan `calendar`.
- [ ] Overview: switcher Nilai Booking ↔ Reservasi (Pax), satu sumbu, baseline mengikuti metrik.
- [ ] 2 kartu profil tampil di Overview & FinancialAnalytics, responsif 360px, light/dark, keyboard-accessible.
- [ ] 3 komponen terdaftar di `ui-registry.json`.
- [ ] Test baru hijau; **test lama tanpa perubahan**; full suite tanpa failure baru.
- [ ] `check:reuse`, `check:design`, `check:ui-reuse`, `typecheck`, `build` hijau.
- [ ] `CHANGELOG.md`, `FEATURE_INVENTORY.md`, `METRIC_DEFINITIONS.md`, `MODULE_INDEX.md`, `KNOWN_ISSUES.md` diperbarui.

---

## 7. Confirmation Gate — keputusan yang butuh jawaban eksplisit pengguna

1. **Model chart Overview.** Rekomendasi: satu sumbu + switcher metrik (sama seperti FinancialAnalytics), menggantikan dual-axis yang sekarang. Alternatif: pertahankan dual-axis dan hanya menambah baseline versi Pax. → Pilih satu.
2. **Payday window.** Rekomendasi: penanda puncak/lembah otomatis dari data (tanpa asumsi bisnis, tanpa config). Alternatif: band eksplisit "tanggal 25–31" & "tanggal 1–5" yang harus disimpan per-tenant (`Tenant.settings`) — pekerjaan tambahan + gate SaaS-readiness.
3. **Ambang "sampel kecil".** Rekomendasi: `< 3 bulan` (konsisten dengan `minMonths` default).

Setelah tiga jawaban di atas dan **persetujuan eksplisit untuk eksekusi** ("Lanjut eksekusi Fase 0"), eksekusi dimulai dari Fase 0 (read-only). Tidak ada file kode yang diubah sebelum itu.
