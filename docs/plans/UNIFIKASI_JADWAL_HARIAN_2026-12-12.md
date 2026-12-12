# PLAN - Unifikasi "Jadwal Harian" LiveChat: Sidebar Kanan vs Modal (Hapus Duplikasi Layout, Data, Kartu)

- **Tanggal:** 2026-12-12
- **Status:** `EXECUTED 2026-12-12 - persetujuan manusia diterima ("jalankan dan eksekusi plannya, langsung push ke git dan deploy"); Fase 0-4 + 6 selesai, Fase 5 DITUNDA ke KNOWN_ISSUES #386; §8.1-8.3 disetujui. Deviasi tercatat: (1) DoD "satu fetch reservations?startDate" — fetch di CreateReservationModal dipertahankan (cek bentrok slot, tujuan berbeda); (2) WeekScheduleGrid ikut disamakan konstanta jamnya agar DoD literal length:16 bersih.`
- **Sumber:** pertanyaan owner "jadwal harian di kanan sama yang modal itu tidak satu code ya? kenapa membuat code yang redundan, kenapa tidak reuse yang ada?" + audit read-only kode.
- **Cakupan (frontend saja):** `packages/admin-dashboard/src/utils/staffTimeline.ts`, `utils/calendarHourLabel.ts`, `hooks/useDaySchedule.ts` (baru), `components/calendar/DayEventCard.tsx` (baru), `components/calendar/DayScheduleGrid.tsx`, `components/calendar/DailyScheduleModal.tsx`, `components/livechat/LiveChatStaffTimelineTab.tsx`, `ui-registry.json`, test, dokumentasi.
- **Tidak termasuk:** backend/API, skema Prisma/migrasi, WAHA/WABA, dependency runtime **maupun** dev baru, halaman/route baru, perubahan desain visual yang tidak disebut di §2.

**Tujuan:** satu mesin layout, satu sumber data harian, satu komponen kartu (dua varian), satu util label jam — tanpa mengubah dua tampilan yang memang berbeda peran (sidebar padat vs modal penuh).

---

## 0. Jawaban singkat

**Ya, benar: ada tiga lapis kode yang ditulis dua kali.** Bukan seluruhnya — lapis bawah (API reservasi, warna bidan, durasi, alamat, garis "sekarang") sudah dipakai bersama. Yang terduplikasi justru lapis paling mahal: **mesin clustering/lane**, **fetch + navigasi tanggal + filter bidan**, dan **markup kartu**.

Penyatuan yang benar bukan "buang salah satu tampilan", melainkan **melapisi**: logika jadi satu, tampilan tetap dua varian.

---

## 1. Bukti duplikasi (file:line terverifikasi)

### 1.1 Mesin layout (clustering + pembagian kolom) — DUPLIKAT PENUH

| Aspek | Sidebar | Modal/Grid | Status |
|---|---|---|---|
| Entry point | `utils/staffTimeline.ts:272-380` `buildDayGridEvents` | `DayScheduleGrid.tsx:159-236` inline (`eventsWithTiming`, `processCluster`) | **dua implementasi** |
| Cluster tumpang-tindih | `staffTimeline.ts:344-377` (`flushCluster`, `clusterMaxEnd`) | `DayScheduleGrid.tsx:223-236` (`currentCluster`, `clusterEnd`) | algoritma identik, nama beda |
| Pembagian lane | `staffTimeline.ts:349-368` (`laneEnds`, `laneIndex`) | `DayScheduleGrid.tsx:184-221` (`columns`, `colIndex`) | algoritma identik (`end <= start` mencari kolom bebas) |
| Hasil | `laneIndex`/`laneCount` (persen) | `colIndex`/`totalCols` (persen) | **nama field beda untuk konsep sama** |
| Urutan tie-break | `staffTimeline.ts:342` → `startMin asc, endMin asc` | `DayScheduleGrid.tsx:168` → `startMinutes asc, duration desc` | **divergen** |
| Klamp jendela grid | `staffTimeline.ts:306-308` (buang event di luar 06–22, min 15 mnt) | *tidak ada* (event 05:00 digambar di `top=0`) | **divergen** |
| Px top/height | `LiveChatStaffTimelineTab.tsx:338-343` | `DayScheduleGrid.tsx:208-209` | rumus mirip, konstanta beda (26/52 vs `minCardHeight` 36/52, inset 2 vs 4) |

### 1.2 Data harian (fetch + tanggal + filter bidan) — DUPLIKAT

| Aspek | Sidebar | Modal | Status |
|---|---|---|---|
| Fetch reservasi | `LiveChatStaffTimelineTab.tsx:99-121` | `DailyScheduleModal.tsx:64-86` | **dua salinan**, URL sama (`:105` vs `:69`) |
| Guard abort / silent refresh | `AbortController` + `prevDateRef` (`:123-132`) | flag `cancelled` (`:66,83-85`) | perilaku beda |
| Geser tanggal | `shiftWibDateKey` (`:40-45`) | `shiftDate` (`:92-97`) | **fungsi sama, dua salinan** |
| Daftar staf | props dari `LiveChatMonitor` | fetch sendiri `/api/admin/staff` (`:52-62`) | **dua jalur** |
| Filter bidan | `:154-160` + opsi dari events (`:162-165`) + reset seleksi basi (`:167-173`) | `:99-102` filter mentah, opsi = daftar staf | **logika beda**: modal tidak kenal bidan yang hanya muncul di reservasi, dan tidak urut beban |
| Jam operasional | load tenant settings `:82-97` | — (grid hardcode, lihat 1.4) | **dua sumber kebenaran** |

### 1.3 Markup kartu — DUPLIKAT

| Varian | Lokasi | Isi |
|---|---|---|
| Padat (rail) | `LiveChatStaffTimelineTab.tsx:349-381` | jam kiri + nama bidan kanan, nama pasien, area (≥36px) |
| Penuh (grid) | `DayScheduleGrid.tsx:433-530` | LOD compact (`:449-475`) vs standard (`:476-528`): ikon kategori, badge sesi, ikon status+bayar, area + jarak, bidan baris bawah, gaya HOLD |
| Nama pasien | `abbreviatePatientHonorific` via builder (`staffTimeline.ts:318`) | `stripHonorific` (`DayScheduleGrid.tsx:413`) | **divergen (disengaja)** |
| Area | `formatReservationAreaShort` (`staffTimeline.ts:319`) → `Wonokromo, sby` | `formatReservationKelurahan` + jarak (`:415-417`) | **divergen (disengaja)** |
| Warna/interaksi | `getStaffColor` + `<button>` (`:346,350-364`) | `getStaffColor` + `<div data-event-card>` (`:403,434-440`) | konsep sama, markup beda |

### 1.4 Label jam & jendela grid — DUPLIKAT KONSTANTA + HARDCODE BISNIS

| Temuan | Bukti |
|---|---|
| Label jam sidebar `6..21` (tanpa nol) | `LiveChatStaffTimelineTab.tsx:298` (`{h}`) |
| Label jam grid `06, 13` + tooltip `13:00` | `utils/calendarHourLabel.ts` (`formatHourLabel`, `formatHourLabelLong`) dipakai `DayScheduleGrid.tsx:349` |
| Daftar jam grid ditulis manual `6..21` | `DayScheduleGrid.tsx:38` (`Array.from({ length: 16 }, (_, i) => i + 6)`) — menduplikasi `GRID_START_HOUR`/`GRID_END_HOUR` di `utils/calendarTimePosition.ts` yang sudah dipakai sidebar (`LiveChatStaffTimelineTab.tsx:12-15`) |
| Jam operasional grid **hardcode** `8..17 && !==12` | `DayScheduleGrid.tsx:342` dan `:359` → melanggar Mandat Non-Hardcode (aturan bisnis di kode, tidak bisa diatur admin) |
| Tick "sekarang" + auto-scroll ditulis dua kali | `DayScheduleGrid.tsx:64-68,131-152` vs `LiveChatStaffTimelineTab.tsx:70-74,134-140` |

**Akar masalah:** tab sidebar dibuat 2026-12-08 (`a231fe52`) dengan menyalin pola grid 2026-08-15 (`2583dfa5`) lalu "dipadatkan". Yang diubah hanya presentasi; mesin di bawahnya ikut tersalin. Tidak ada seam bersama di antara keduanya, sehingga setiap perbaikan harus dikerjakan dua kali (dan mulai menyimpang: tie-break, klamp, filter, jam operasional).

**Catatan reuse yang sudah benar (jangan diutak-atik):** API `/api/admin/reservations`, `getStaffColor`, `staffShortName`/`staffDisplayName`, `resolveReservationDuration`, `cleanTreatmentDetailForDisplay`, `formatReservationAreaShort`/`formatReservationKelurahan`, `computeNowTopPx`, `calendarCardLod`, `abbreviatePatientHonorific`/`stripHonorific`.

---

## 2. Keputusan desain (mengunci ambiguitas)

| # | Keputusan | Alasan |
|---|---|---|
| K1 | **Satu mesin layout**: `buildDayGridEvents` di `staffTimeline.ts` jadi satu-satunya cluster+lane. Grid inline (`:159-236`) dihapus. | Menghilangkan ~80 baris duplikat; lane jadi bisa diuji murni. |
| K2 | **Satu konversi px**: fungsi murni `toDayGridRect()` di modul yang sama (bukan komponen) menerima `{startMin, endMin}` + `{hourHeight, minHeightPx, insetBottomPx}`. | Grid butuh zoom-dependent height, sidebar butuh padat; bedanya parameter, bukan algoritma. |
| K3 | **Tie-break kanonik**: `startMin asc → endMin desc → id asc` (deterministik). | Mengikuti grid (durasi panjang dulu = penempatan lane lebih baik) + `id` agar stabil antar render. |
| K4 | **Klamp jendela grid dipertahankan** (06:00–22:00, min 15 menit) untuk kedua tampilan. | Sidebar sudah begitu; grid belum. Efek: event 05:00 tidak lagi "menempel di atas" — lihat §8.3. |
| K5 | **Satu hook data** `useDaySchedule` (bukan memperluas `useLiveChatReservations`). | `useLiveChatReservations` ber-scope customer/chat (dispatch, detail customer), tanggung jawab berbeda — dipakai bersama akan jadi God hook. |
| K6 | **Satu komponen kartu** `DayEventCard` dengan `variant: 'rail' | 'grid'`; isi tiap varian tetap berbeda (itu kebutuhan UX), tetapi hidup di **satu file** + satu kontrak data. | Mencegah markup menyimpang lagi, tanpa memaksa sidebar menampilkan ikon/jarak yang tidak muat di 280px. |
| K7 | **Label jam tetap beda gaya, satu sumber**: tambah `formatHourLabelPlain()` di `calendarHourLabel.ts`; sidebar pakai `plain`, grid pakai `formatHourLabel` (nol depan) + tooltip `formatHourLabelLong`. | Permintaan owner `6 7 8 ... 21` hanya untuk sidebar; mengubah grid = mengubah halaman Reservations juga. |
| K8 | **Chrome panel tetap terpisah** (header tanggal sidebar vs modal; dropdown vs chip). Yang dibagi hanya **logika** (state tanggal, opsi filter). | Beda peran nyata: sidebar alat kerja cepat, modal konteks penuh. Menyeragamkan UI di sini = regresi UX. |
| K9 | **Tanpa dependency baru** (termasuk `@testing-library`/`jsdom`). Logika wajib murni agar bisa diuji di environment `node`. | `vitest.config.ts` → `environment: 'node'`; Mandat Zero New Dependencies. |

### Perubahan perilaku yang WAJIB disetujui (lihat §8)
1. Filter bidan di modal ikut memakai `buildStaffFilterOptions` (urut beban, bidan nonaktif tanpa jadwal disembunyikan).
2. Tie-break lane kanonik (kasus seri saja).
3. Event di luar 06:00–22:00 tidak lagi digambar di modal/Reservations.

---

## 3. Arsitektur target

```
            ┌──────────────────────────── pure & teruji ────────────────────────────┐
            │ staffTimeline.ts : buildDayGridEvents (cluster+lane, satu-satunya)   │
            │                    toDayGridRect (menit → px, parameter zoom)        │
            │                    buildStaffFilterOptions, shiftDateKey,            │
            │                    filterEventsByStaff                                │
            │ calendarHourLabel.ts : formatHourLabel / Plain / Long                 │
            │ calendarTimePosition.ts : GRID_START_HOUR / GRID_END_HOUR             │
            └───────────────────────────────────┬──────────────────────────────────┘
                                                │
                        ┌───────────────────────┴────────────────────────┐
                        │ useDaySchedule (fetch+abort+silent+ops hours)  │
                        └───────────┬────────────────────────┬───────────┘
                                    │                        │
              LiveChatStaffTimelineTab          DailyScheduleModal / DayScheduleGrid
                    (variant rail)                    (variant grid)
                                    └────────┬───────────────┘
                                     DayEventCard (satu file, dua varian)
```

---

## 4. Fase eksekusi (micro-task, urut dependency)

> Setiap fase ditutup **regression gate** (§5). Dilarang lanjut fase berikutnya bila gate merah.

### FASE 0 — Baseline & gerbang awal (read-only, ±15 menit)

| ID | Aksi | Acceptance |
|---|---|---|
| 0.1 | `npm --prefix packages/admin-dashboard run build` | build hijau, catat nama chunk `LiveChatMonitor-*.js` |
| 0.2 | `npx vitest run tests/unit/staff-timeline-slots.test.ts tests/unit/timeline-card-labels.test.ts tests/unit/calendar-card-lod.test.ts tests/unit/calendar-hour-label.test.ts tests/unit/calendar-time-position.test.ts` | semua hijau; catat jumlah test |
| 0.3 | `npm run find:module -- "jadwal harian grid cluster lane kartu reuse"` | catat output (buktikan belum ada modul kanonis) |
| 0.4 | Ambil baseline visual: (a) sidebar 320px, (b) sidebar 560px, (c) modal jadwal, (d) halaman Reservations view harian | 4 screenshot disimpan di `audit/evidence/unifikasi-jadwal/` (tidak di-commit) |

**Gate 0:** baseline hijau + 4 screenshot tersedia.

---

### FASE 1 — Satu mesin layout (pure util) — *fondasi, tanpa ubah UI*

**File:** `packages/admin-dashboard/src/utils/staffTimeline.ts`, `tests/unit/staff-timeline-slots.test.ts`, baru `tests/unit/day-grid-layout.test.ts`

| ID | Micro-task |
|---|---|
| 1.1 | Tambah field opsional ke `TimelineReservationInput` (`:21-43`) yang dibutuhkan kartu varian grid: `treatment_category?`, `session_number?`, `total_sessions?`, `purchase_occurred_at?`. **Typing saja**, tidak ada perubahan runtime. |
| 1.2 | Tambah field ke `DayGridEvent` (`:250-266`): `staffNameFull: string`, `areaDetailLabel: string` (kelurahan), `distanceKm: number | null`, `detailLabel: string`, `isPaid?: boolean`. **Pertahankan** `areaLabel` (nama field lama, sudah diuji di `tests/unit/timeline-card-labels.test.ts:92`) agar tidak ada churn test tanpa manfaat. |
| 1.3 | Isi field baru di loop builder (`:295-340`) memakai util yang sudah ada: `staffDisplayName(resolveStaffName(...))`, `formatReservationKelurahan(res)`, `resolveReservationAddress(res).distanceKm`, `cleanTreatmentDetailForDisplay(...)`, `Boolean(res.purchase_occurred_at) ? true : undefined`. |
| 1.4 | Ubah sort (`:342`) menjadi `startMin asc → endMin desc → id asc` (K3). |
| 1.5 | Tambah `export function toDayGridRect(ev: Pick<DayGridEvent,'startMin'|'endMin'>, opts: { hourHeight: number; gridStartHour?: number; minHeightPx?: number; insetBottomPx?: number }): { topPx: number; heightPx: number }`. Rumus: `topPx = max(0, round(((startMin - gridStartHour*60)/60) * hourHeight))`, `heightPx = max(minHeightPx, round(((endMin-startMin)/60) * hourHeight - insetBottomPx))`. Guard: `hourHeight <= 0` → `{topPx:0, heightPx:minHeightPx}`. |
| 1.6 | Tambah `export function shiftDateKey(dateKey: string, deltaDays: number): string` (pindahan `shiftWibDateKey` sidebar `:40-45`) dan `export function filterEventsByStaff(events, staffId: string | 'all')`. |
| 1.7 | Perluas `tests/unit/staff-timeline-slots.test.ts` (describe `buildDayGridEvents` di `:163`) dengan kasus adversarial: 3 event bertumpuk penuh → `laneCount=3` dan lane unik; event bersambung tepat di batas (`end == start`) → lane sama; seri `startMin` → urutan `endMin desc`; event 05:00 & 22:30 → dibuang; `cancelled`/`rejected` → dibuang; `assigned_staff` kosong → `staffId=null`. |
| 1.8 | Baru `tests/unit/day-grid-layout.test.ts`: `toDayGridRect` untuk `hourHeight` 52/90/150, event 1 menit (tetap `minHeightPx`), event melewati 22:00 (height tidak negatif), `hourHeight=0` (guard), dan invarian `topPx` monoton naik terhadap `startMin`. |

**Gate 1:** `npx vitest run tests/unit/staff-timeline-slots.test.ts tests/unit/day-grid-layout.test.ts tests/unit/timeline-card-labels.test.ts` hijau; **belum ada file komponen yang disentuh** (UI identik).

---

### FASE 2 — Satu hook data harian

**File baru:** `packages/admin-dashboard/src/hooks/useDaySchedule.ts`
**Diubah:** `DailyScheduleModal.tsx`, `LiveChatStaffTimelineTab.tsx`

Kontrak hook (dikunci):

```ts
interface UseDayScheduleOptions {
  dateKey: string;                 // dimiliki pemanggil (modal: default besok; sidebar: hari ini)
  enabled: boolean;                // modal: isOpen; sidebar: isActive
  refreshKey?: number;             // sidebar: SSE/lokal; modal: 0
  staffList?: TimelineStaffInput[];
  silentOnSameDate?: boolean;      // true = refresh tanpa spinner bila tanggal sama & data ada
}
interface UseDayScheduleResult {
  reservations: TimelineReservationInput[];
  events: DayGridEvent[];          // buildDayGridEvents, sudah difilter staffId
  allEvents: DayGridEvent[];
  staffOptions: StaffFilterOption[];
  operationalHours: { startHourWib: number; endHourWib: number };
  loading: boolean;
  error: string | null;
  reload: (opts?: { silent?: boolean }) => Promise<void>;
}
```

| ID | Micro-task |
|---|---|
| 2.1 | Tulis hook: salin **perilaku sidebar** (paling matang) — `AbortController` per tanggal, `prevDateRef` untuk `silentOnSameDate`, `loadOperationalHours` sekali (cache lokal hook, key `hasLoadedSettings`), `buildStaffFilterOptions`, reset seleksi basi **tidak** di hook (state seleksi tetap milik pemanggil). |
| 2.2 | Hook menerima `staffList` dari pemanggil; **modal** meng-oper `staffList` hasil fetch `/api/admin/staff` miliknya sendiri (dipertahankan; memindahkannya ke hook akan menambah tanggung jawab + memicu fetch ganda di LiveChat yang sudah punya daftar). |
| 2.3 | Migrasi `LiveChatStaffTimelineTab.tsx`: hapus state `reservations/operationalHours/loading/error/hasLoadedSettings` (`:56-66`), `loadOperationalHours` (`:82-97`), `loadReservations` (`:99-121`), efek fetch (`:123-132`); ganti dengan `useDaySchedule`. `allEvents`/`events`/`staffOptions` (`:142-165`) diganti hasil hook. `shiftWibDateKey` (`:40-45`) → `shiftDateKey` dari util. Tombol refresh (`:226`) → `reload()`. |
| 2.4 | Migrasi `DailyScheduleModal.tsx`: hapus fetch reservasi (`:64-86`) dan `shiftDate` (`:92-97`); `selectedDateStr` tetap state modal (default besok `:30-39`, `:45-50`). Filter (`:99-102`) → `filterEventsByStaff`. Chip staf (`:153-171`) **tetap chip**, tetapi opsinya dari `staffOptions` (K8) → konsekuensi §8.1. |
| 2.5 | Hapus `staffShortName` import di sidebar bila tidak lagi dipakai setelah FASE 3 (cek `grep`, jangan tinggalkan import mati). |
| 2.6 | Verifikasi tidak ada fetch ganda: tambahkan `console.count` sementara **hanya saat manual test**, lalu hapus (jangan commit). | 

**Gate 2:** `npm run typecheck` hijau; `npm --prefix packages/admin-dashboard run build` hijau; checklist manual: buka modal → pindah tanggal 3x → tutup; buka tab sidebar → pindah tanggal 3x → refresh; **tidak ada** request berulang untuk tanggal yang sama (cek DevTools Network).

---

### FASE 3 — Satu komponen kartu (dua varian)

**File baru:** `packages/admin-dashboard/src/components/calendar/DayEventCard.tsx`
**Diubah:** `DayScheduleGrid.tsx`, `LiveChatStaffTimelineTab.tsx`, `ui-registry.json`

Kontrak komponen (dikunci):

```ts
interface DayEventCardProps {
  event: DayGridEvent;
  variant: 'rail' | 'grid';
  position: { topPx: number; heightPx: number; left: string; width: string };
  staffList: TimelineStaffInput[];
  onSelect: (raw: TimelineReservationInput) => void;
  /** grid: LOD dari tinggi kartu; rail: abaikan */
  lod?: DayCardLod;
  /** grid: styling HOLD & pending; rail: dashed bila pending */
  isPending?: boolean;
}
```

| ID | Micro-task |
|---|---|
| 3.1 | Buat `DayEventCard`: satu elemen interaktif luar (`button` untuk `rail`, `div[data-event-card]` + `onClick` stopPropagation untuk `grid` — **pertahankan** `data-event-card` agar guard drag `DayScheduleGrid.tsx:76` tetap bekerja). Resolusi warna di dalam: `getStaffColor(event.staffId, staffList)`; HOLD → kelas warning (pindahan `:428-431`). `title` & `aria-label` dibangun sekali di sini. |
| 3.2 | Cabang `rail`: markup `LiveChatStaffTimelineTab.tsx:366-379` dipindah apa adanya (jam+nama bidan sebaris, nama pasien, area ≥36px). **Jangan** tambah ikon/badge. |
| 3.3 | Cabang `grid`: markup `DayScheduleGrid.tsx:449-528` dipindah apa adanya (compact LOD vs standard LOD, `ReservationStatusIcon`, `getTreatmentCategoryMeta`, `session_number`, jarak). Sumber data dari `event` (`staffNameFull`, `areaDetailLabel`, `distanceKm`, `detailLabel`, `isPaid`), bukan dari `raw` — kecuali `session_number`/`total_sessions` yang tetap dibaca dari `event.raw`. |
| 3.4 | Ganti markup kartu di `LiveChatStaffTimelineTab.tsx:349-381` → `<DayEventCard variant="rail" .../>`; posisi dari `toDayGridRect`. |
| 3.5 | Ganti markup kartu di `DayScheduleGrid.tsx:399-531` → `<DayEventCard variant="grid" .../>`; hapus blok inline `:159-236` (diganti `buildDayGridEvents`) dan `dayReservations`/`minCardHeight` (`:154-157`) bila tak terpakai. |
| 3.6 | Daftarkan komponen di `packages/admin-dashboard/src/ui-registry.json` (`name: "DayEventCard"`, `layer: "domain"`, `path: "src/components/calendar/DayEventCard.tsx"`, `states: ["default","pending","hold","selected"]`). |
| 3.7 | Baru `tests/unit/day-event-card-model.test.ts`: uji **pemilihan label per varian** lewat helper murni (jangan render DOM): `rail` → `customerLabel` (B./P.) + `areaLabel`; `grid` → `stripHonorific(customerName)` + `areaDetailLabel` + `distanceKm`. Bila perlu, ekstrak `selectCardLabels(event, variant)` ke `staffTimeline.ts`. |

**Gate 3:** `npm run check:ui-reuse` → 0 pelanggaran baru; `npm run build` hijau; bandingkan 4 screenshot baseline (§0.4): sidebar **identik** (kecuali §8.2), modal **identik** (kecuali §8.1/8.3), Reservations view harian **identik**.

---

### FASE 4 — Satu util label jam & jendela grid

**File:** `utils/calendarHourLabel.ts`, `components/calendar/DayScheduleGrid.tsx`, `components/livechat/LiveChatStaffTimelineTab.tsx`, `tests/unit/calendar-hour-label.test.ts`

| ID | Micro-task |
|---|---|
| 4.1 | Tambah `export function formatHourLabelPlain(hour: number): string` → `String(Math.trunc(hour))` tanpa nol depan, guard non-finite → `'0'`. |
| 4.2 | Sidebar (`:298`) ganti `{h}` → `{formatHourLabelPlain(h)}`; tooltip `title` opsional `formatHourLabelLong(h)`. |
| 4.3 | `DayScheduleGrid.tsx:38` ganti `HOURS` manual → `Array.from({length: GRID_END_HOUR - GRID_START_HOUR}, (_, i) => i + GRID_START_HOUR)` dari `utils/calendarTimePosition`. |
| 4.4 | Perluas `tests/unit/calendar-hour-label.test.ts`: `plain` untuk 6→`6`, 9→`9`, 10→`10`, 21→`21`, input rusak (`NaN`, `null as any`) → `'0'`; pastikan `formatHourLabel` lama tidak berubah (`06`, `13`). |

**Gate 4:** test label hijau; grep memastikan tidak ada lagi literal `length: 16` / `i + 6` yang menduplikasi konstanta grid.

---

### FASE 5 — OPSIONAL & GATED: jam operasional grid dari tenant (bukan hardcode)

> **Butuh persetujuan terpisah.** Ini menyentuh halaman Reservations dan mengubah warna blok jam. Bila owner menolak, catat sebagai `KNOWN_ISSUES` (bukan dibiarkan tanpa jejak).

| ID | Micro-task |
|---|---|
| 5.1 | Terima `operationalHours` sebagai prop `DayScheduleGrid` (sudah tersedia dari hook untuk konsumen LiveChat; `Reservations.tsx` meneruskan dari settings yang sudah dimuatnya bila ada, atau default 8–17). |
| 5.2 | Ganti `hour >= 8 && hour <= 17 && hour !== 12` (`:342`, `:359`) → `isOperationalHour(hour, operationalHours)`; util murni baru + test (termasuk perilaku jam istirahat: bila tenant butuh, tambahkan `breakHour` di settings — **tidak** di-hardcode). |
| 5.3 | Verifikasi visual Reservations view harian sebelum/sesudah; catat perbedaan di CHANGELOG. |

**Gate 5:** test util hijau + screenshot Reservations disetujui owner.

---

### FASE 6 — Dokumentasi & penutupan

| ID | Aksi |
|---|---|
| 6.1 | `CHANGELOG.md`: entri `Refactor [AG]` (format Keep a Changelog) — masalah, perubahan, verifikasi, plus daftar §8. |
| 6.2 | `node scripts/make-changelog-index.mjs --write` |
| 6.3 | `docs/FEATURE_INVENTORY.md`: perbarui baris "Sidebar Kanan Desktop Bertab" + baris kalender harian → sebut `DayEventCard`, `useDaySchedule`, `buildDayGridEvents` sebagai satu-satunya mesin. |
| 6.4 | `docs/MODULE_INDEX.md` + `scripts/module-registry.json`: daftarkan `staffTimeline.ts` (`buildDayGridEvents`, `toDayGridRect`, `buildStaffFilterOptions`, `shiftDateKey`, `filterEventsByStaff`) dan `useDaySchedule` sebagai seam kanonis; `forbiddenDeclarations` untuk nama fungsi duplikat. |
| 6.5 | `docs/KNOWN_ISSUES.md`: bila FASE 5 ditunda → catat hardcode jam operasional grid + rujukan baris. |
| 6.6 | Update status plan ini → `EXECUTED <tanggal>` + ringkasan hasil gate. |

---

## 5. Regression gate (dijalankan di akhir setiap fase)

```bash
npm run typecheck
npm --prefix packages/admin-dashboard run build
npm run check:reuse
npm run check:ui-reuse
npx vitest run tests/unit/staff-timeline-slots.test.ts \
  tests/unit/day-grid-layout.test.ts \
  tests/unit/timeline-card-labels.test.ts \
  tests/unit/day-event-card-model.test.ts \
  tests/unit/calendar-hour-label.test.ts \
  tests/unit/calendar-card-lod.test.ts \
  tests/unit/calendar-time-position.test.ts \
  tests/unit/panel-resize.test.ts
```

**Definition of Done (global):**
1. `grep -rn "processCluster\|currentCluster\|colIndex" packages/admin-dashboard/src/components/calendar/DayScheduleGrid.tsx` → kosong.
2. `grep -rn "api/admin/reservations?startDate" packages/admin-dashboard/src` → **hanya satu** hasil (di hook).
3. `grep -rn "shiftWibDateKey" packages/admin-dashboard/src` → kosong (sudah jadi `shiftDateKey`).
4. `grep -rn "length: 16" packages/admin-dashboard/src/components/calendar` → kosong.
5. Tidak ada `@testing-library`/`jsdom` baru di `package.json`.
6. 4 screenshot baseline vs sesudah: perbedaan hanya pada §8.

**Known pre-existing failures (bukan regresi, jangan "diperbaiki" di PR ini):** `report-reuse.test.ts` (parse error), `reuse-gate.test.ts` (durasi >60s), `architecture-gate.test.ts` (2 pelanggaran budget Prisma di `reservation-crud.route.ts`), `check:design` pada analytics/loyalty.

---

## 6. Risiko & mitigasi

| Risiko | Dampak | Mitigasi |
|---|---|---|
| Lane berubah karena tie-break kanonik | Kartu bergeser pada kasus seri | FASE 1 mengunci dengan test; screenshot diff hanya pada kasus seri |
| Event di luar 06–22 hilang di modal | Jadwal 05:00 tidak terlihat | §8.3 butuh persetujuan; alternatif: `gridStartHour` prop (tetap 6 default) |
| Hook baru memicu fetch ganda saat modal dibuka berulang | Beban API + data flicker | `silentOnSameDate` + abort; verifikasi Network di Gate 2 |
| Kartu varian grid kehilangan detail (jarak/status) | Info operasional hilang | FASE 3.3 pindah markup apa adanya; screenshot diff wajib |
| `data-event-card` hilang → drag-scroll menelan klik kartu | Klik reservasi tidak jalan | FASE 3.1 eksplisit mempertahankan atribut; test manual klik kartu di Reservations |
| Registri UI tidak diperbarui | `check:ui-reuse` merah | FASE 3.6 sebelum gate |

---

## 7. Ringkasan file

**Baru:**
- `packages/admin-dashboard/src/hooks/useDaySchedule.ts`
- `packages/admin-dashboard/src/components/calendar/DayEventCard.tsx`
- `tests/unit/day-grid-layout.test.ts`
- `tests/unit/day-event-card-model.test.ts`
- `docs/plans/UNIFIKASI_JADWAL_HARIAN_2026-12-12.md` (dokumen ini)

**Diubah:**
- `packages/admin-dashboard/src/utils/staffTimeline.ts` (+field, +`toDayGridRect`, +`shiftDateKey`, +`filterEventsByStaff`, sort kanonik)
- `packages/admin-dashboard/src/utils/calendarHourLabel.ts` (+`formatHourLabelPlain`)
- `packages/admin-dashboard/src/components/calendar/DayScheduleGrid.tsx` (−layout inline, pakai `buildDayGridEvents` + `DayEventCard`)
- `packages/admin-dashboard/src/components/calendar/DailyScheduleModal.tsx` (−fetch, −shiftDate, pakai hook)
- `packages/admin-dashboard/src/components/livechat/LiveChatStaffTimelineTab.tsx` (−fetch, −layout, pakai hook + `DayEventCard`)
- `packages/admin-dashboard/src/ui-registry.json`
- `tests/unit/staff-timeline-slots.test.ts`, `tests/unit/calendar-hour-label.test.ts`
- `CHANGELOG.md`, `docs/changelog/INDEX.md`, `docs/FEATURE_INVENTORY.md`, `docs/MODULE_INDEX.md`, `scripts/module-registry.json`, `docs/KNOWN_ISSUES.md` (bila FASE 5 ditunda)

**Tidak disentuh:** backend (`src/**`), Prisma, WAHA/WABA, `useLiveChatReservations.ts`, `LiveChatRightSidebar.tsx`, `LiveChatComposer.tsx`.

---

## 8. Perubahan perilaku yang butuh persetujuan eksplisit

| # | Perubahan | Default rekomendasi |
|---|---|---|
| 8.1 | Chip filter bidan di **modal** menjadi urut beban (terbanyak → tersedikit), memuat juga bidan yang hanya muncul di reservasi hari itu, dan menyembunyikan bidan nonaktif tanpa jadwal. | **Setujui** (konsisten dengan sidebar; mencegah modal menampilkan bidan tanpa jadwal) |
| 8.2 | Tie-break lane kanonik (`endMin desc`). | **Setujui** (hanya kasus seri; deterministik) |
| 8.3 | Event di luar jendela 06:00–22:00 tidak digambar di modal/Reservations (sebelumnya menempel di tepi). | **Setujui** (sesuai kenyataan grid; event tetap ada di DB & tetap tampil di list) |
| 8.4 | FASE 5 (jam operasional grid dari tenant, hapus hardcode `8..17 && !==12`). | **Tunda** ke plan terpisah; catat di `KNOWN_ISSUES` |

---

## 9. Gerbang persetujuan (STOP)

Plan ini **belum dieksekusi**. Saya berhenti di sini.

Balasan yang saya tunggu (pilih salah satu):
1. **"Eksekusi Fase 0-4"** — saya kerjakan tanpa FASE 5, dengan §8.1–8.3 disetujui.
2. **"Eksekusi semua termasuk Fase 5"** — termasuk perubahan jam operasional grid.
3. **"Revisi: ..."** — mis. tolak §8.1 (chip modal tetap tidak urut beban) atau minta sidebar tetap punya markup kartu sendiri.

Tanpa salah satu balasan di atas, tidak ada file kode yang saya ubah.

---

### Catatan eksekusi (2026-12-12)

- Persetujuan diterima: eksekusi Fase 0–4 + 6; Fase 5 ditunda (#386 KNOWN_ISSUES).
- Gate: typecheck root+dashboard hijau; build dashboard hijau; test terkait 68/68 + kalender/registry 35/35; `check:reuse` 0 baru; `check:ui-reuse` 0 pelanggaran; `check:a11y` tanpa pelanggaran baru dari file yang diubah.
- Temuan saat eksekusi: builder lama mengklamp event pra-06:00 ke tepi grid — diperbaiki sesuai §8.3 (event yang berakhir sebelum jendela dibuang); `stripHonorific` kanonis memang tidak membuang "Pak" (perilaku lama grid dipertahankan, dikunci test).
