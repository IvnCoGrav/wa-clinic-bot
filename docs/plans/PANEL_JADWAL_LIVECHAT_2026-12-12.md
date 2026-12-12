# PLAN - Panel Jadwal Harian Bidan (LiveChat): Lebar Geser, Jam Ringkas, Kartu Padat, Filter Bidan

- **Tanggal:** 2026-12-12
- **Status:** `EXECUTED 2026-12-12 - persetujuan manusia diterima, Fase 0-4 selesai (lihat CHANGELOG 2026-12-12)`
- **Sumber:** permintaan owner (5 poin) + investigasi read-only kode.
- **Cakupan:** `packages/admin-dashboard/src/components/livechat/LiveChatRightSidebar.tsx`, `LiveChatStaffTimelineTab.tsx`, `utils/staffTimeline.ts`, `utils/patientName.ts`, `utils/customerMapUtils.ts`, `utils/reservationAddress.ts`, util baru `utils/panelResize.ts`, `scripts/module-registry.json`, test baru, dokumentasi.
- **Tidak termasuk:** backend/API, skema Prisma/migrasi, WAHA, WABA, dependency runtime baru, halaman/route baru.

**Tujuan:** panel kanan Live Chat menjadi alat kerja yang bisa disesuaikan lebar, hemat ruang, dan langsung menjawab "siapa bidan paling sibuk hari ini".

---

## 1. Temuan investigasi (bukti kode)

| # | Temuan | Bukti |
|---|---|---|
| 1 | Lebar panel dipaku `320px`; tidak ada handle drag maupun persistensi. | `LiveChatRightSidebar.tsx:119-121` (`w-[320px]`) |
| 2 | Gutter jam memakai `w-11` (44px) + label `padStart(2,'0') + '.00'` sehingga tampil `06.00`, `07.00`. | `LiveChatStaffTimelineTab.tsx:273-289` |
| 3 | Kartu menampilkan jam + nama bidan satu baris, nama customer, lalu treatment; alamat tidak pernah tampil. | `LiveChatStaffTimelineTab.tsx:352-367`; `staffTimeline.ts:301-305` |
| 4 | Filter bidan berupa chip horizontal yang meluber/terpotong; urutan mengikuti urutan API (bukan beban hari itu). | `LiveChatStaffTimelineTab.tsx:221-254` |
| 5 | Nama customer ditampilkan apa adanya (`Bunda Vo`), hanya di-trim. | `staffTimeline.ts:170,301` |
| 6 | Data alamat SUDAH tersedia di response yang dipakai: `GET /api/admin/reservations` meng-include `customer` (berisi `kelurahan/kecamatan/kota`) dan `customer_address`. Jadi **tidak perlu ubah backend**. | `src/routes/admin/reservation-crud.route.ts:336-358` |
| 7 | Belum ada modul kanonis untuk resize panel. `npm run find:module -- "resizable sidebar panel width drag"` -> "Tidak ditemukan modul kanonis". | output `find:module` 2026-12-12 |
| 8 | Sudah ada seam baca wilayah `resolveReservationRegion()` dan normalisasi kota `normalizeCity()` yang bisa dipakai ulang (hindari duplikasi logika). | `utils/reservationAddress.ts:73-101`; `utils/customerMapUtils.ts:31-55` |
| 9 | Sudah ada helper gelar pasien `stripHonorific()` (membuang total). Untuk kebutuhan ini perlu varian **singkat** `B.`/`P.`, bukan pembuangan total. | `utils/patientName.ts:14-37` |

**Akar masalah (bukan gejala):** semua keterbatasan di atas murni di lapisan presentasi timeline. Tidak ada masalah data/state machine; kontrak data reservasi sudah memuat semua field yang dibutuhkan. Karena itu perbaikan dilakukan di seam util murni + komponen panel, tanpa migrasi atau perubahan API.

---

## 2. Keputusan desain (mengunci ambiguitas)

| Kebutuhan owner | Keputusan eksekusi |
|---|---|
| 1. Lebar bisa digeser | Handle drag vertikal di tepi kiri panel. Rentang `280-560px`, default `320px`, dibatasi juga `55%` lebar viewport. Disimpan di `localStorage` key `liveChat:rightSidebarWidth`. Dobel-klik handle = reset 320px. Fokus keyboard + panah kiri/kanan = +/-16px (aksesibilitas). |
| 2. Jam `1,2,3,...` bukan `01.00` | Hanya **gutter jam** yang diubah menjadi angka polos `6` s.d. `21` (format 24 jam, tanpa nol depan, tanpa `:00`). Gutter menyempit `44px -> 24px`. Waktu di kartu tetap `07.30-08.30` karena menit adalah informasi janji temu (bukan hiasan). |
| 3. Isi kartu | Urutan baris: (1) jam, (2) nama, (3) terapis, (4) alamat `kecamatan, sby/sda/gsk`. Treatment **dihapus dari kartu**, tetap ada di `title` (tooltip) agar info tidak hilang. Baris 3 tampil bila tinggi kartu >= 36px, baris 4 bila >= 48px (anti terpotong). |
| 4. Dropdown bidan + urut beban | Ganti chip menjadi `<select>` native (tanpa dependency baru). Opsi: `Semua (N)` di atas, lalu bidan urut **jumlah jadwal hari itu terbanyak -> tersedikit**, seri diurutkan A-Z. Bidan aktif dengan 0 jadwal tetap muncul di bawah; bidan nonaktif tanpa jadwal disembunyikan (pola F-35). Titik warna kecil di kiri select menandai bidan terpilih. |
| 5. `Bunda X` -> `B. X`, `Pak X` -> `P. X` | Helper murni baru `abbreviatePatientHonorific()`: `Bunda/Bu -> B.`, `Pak/Bapak -> P.`, `Ibu -> I.`, `Mama/Mom(s) -> M.`, `Kak -> K.`, `Ny/Nn/Sdri/Mrs -> N.`. Nama tanpa gelar tidak berubah. Nama yang seluruhnya gelar (`Bunda`) dibiarkan apa adanya (jangan mengarang nama). |

**Definisi "banyak treatment":** jumlah reservasi pada tanggal terpilih yang tidak berstatus `cancelled`/`rejected` (satu reservasi = satu jadwal). Ini proksi beban kerja yang konsisten dengan grid.

---

## 3. Fase eksekusi (micro-task + acceptance criteria)

> Nomor baris adalah kondisi saat plan disusun. Saat eksekusi, cari berdasarkan simbol (`office`, fungsi, atau string) agar tidak salah tempat bila file bergeser.

### FASE 0 - Pra-terbang

**0.1** Jalankan `npm run find:module -- "resizable sidebar panel width drag"` (sudah: kosong) lalu daftarkan modul baru di `scripts/module-registry.json` setelah entri `gesture.swipe`:

```json
{
  "id": "ui.panel_resize",
  "title": "Geometri resize panel samping kanonis",
  "description": "Batas minimum/maksimum lebar panel kanan, pembatasan terhadap viewport, dan konversi gerak drag ke lebar panel - murni tanpa DOM.",
  "canonical": "packages/admin-dashboard/src/utils/panelResize.ts",
  "exports": [
    "RIGHT_SIDEBAR_DEFAULT_WIDTH",
    "RIGHT_SIDEBAR_MIN_WIDTH",
    "RIGHT_SIDEBAR_MAX_WIDTH",
    "clampRightSidebarWidth",
    "widthFromDrag"
  ],
  "forbiddenDeclarations": [
    "clampRightSidebarWidth",
    "widthFromDrag"
  ],
  "allowedFiles": [
    "packages/admin-dashboard/src/utils/panelResize.ts"
  ],
  "test": "tests/unit/panel-resize.test.ts"
}
```

**Acceptance:** `npm run check:reuse` tidak melaporkan modul/duplikasi baru.

---

### FASE 1 - Util murni + test (fondasi, tanpa UI)

**1.1 `utils/panelResize.ts` (baru)**

```ts
export const RIGHT_SIDEBAR_DEFAULT_WIDTH = 320;
export const RIGHT_SIDEBAR_MIN_WIDTH = 280;
export const RIGHT_SIDEBAR_MAX_WIDTH = 560;
const VIEWPORT_MAX_RATIO = 0.55;

export function clampRightSidebarWidth(width: number, viewportWidth = 0): number {
  if (!Number.isFinite(width)) return RIGHT_SIDEBAR_DEFAULT_WIDTH;
  const viewportCap =
    viewportWidth > 0 ? Math.round(viewportWidth * VIEWPORT_MAX_RATIO) : RIGHT_SIDEBAR_MAX_WIDTH;
  const max = Math.max(RIGHT_SIDEBAR_MIN_WIDTH, Math.min(RIGHT_SIDEBAR_MAX_WIDTH, viewportCap));
  return Math.round(Math.min(max, Math.max(RIGHT_SIDEBAR_MIN_WIDTH, width)));
}

export function widthFromDrag(
  startWidth: number,
  startX: number,
  currentX: number,
  viewportWidth = 0
): number {
  return clampRightSidebarWidth(startWidth + (startX - currentX), viewportWidth);
}
```

**1.2 `utils/patientName.ts`** - tambahkan setelah `stripHonorific` (baris 37):

```ts
const HONORIFIC_ABBREVIATIONS: Array<[RegExp, string]> = [
  [/^(?:bunda|bun|bu)\s+/i, 'B. '],
  [/^(?:pak|bapak)\s+/i, 'P. '],
  [/^(?:ibu)\s+/i, 'I. '],
  [/^(?:mama|moms?|mom)\s+/i, 'M. '],
  [/^(?:kak|kakak)\s+/i, 'K. '],
  [/^(?:mrs\.?|ny\.?|nn\.?|sdri\.?)\s+/i, 'N. '],
];

/**
 * Nama pasien versi hemat ruang untuk kartu jadwal: gelar disingkat 1 huruf.
 * "Bunda Agnessa" -> "B. Agnessa", "Pak Budi" -> "P. Budi".
 * Nama tanpa gelar / seluruhnya gelar dikembalikan apa adanya.
 */
export function abbreviatePatientHonorific(name?: string | null): string {
  if (typeof name !== 'string') return '';
  const raw = name.replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  for (const [pattern, abbr] of HONORIFIC_ABBREVIATIONS) {
    if (pattern.test(raw)) return raw.replace(pattern, abbr);
  }
  return raw;
}
```

**1.3 `utils/customerMapUtils.ts`** - tambahkan setelah `normalizeCity` (baris 55):

```ts
const CITY_ABBREVIATIONS: Record<string, string> = {
  surabaya: 'sby',
  sidoarjo: 'sda',
  gresik: 'gsk',
};

/**
 * Singkatan kota untuk kartu sempit. Hanya 3 wilayah layanan yang disingkat;
 * kota lain dikembalikan dalam nama kanonik agar tidak salah tafsir.
 */
export function abbreviateCity(raw?: string | null): string {
  const canonical = normalizeCity(raw);
  if (!canonical) return '';
  return CITY_ABBREVIATIONS[canonical.toLowerCase()] || canonical;
}
```

**1.4 `utils/reservationAddress.ts`** - import `abbreviateCity` dan tambahkan setelah `formatReservationKelurahan` (baris 215):

```ts
/**
 * Label wilayah paling padat untuk kartu timeline LiveChat:
 * "Kecamatan, sby" - kecamatan saja (fallback kelurahan bila kecamatan kosong)
 * + singkatan kota. Duplikasi wilayah dilebur.
 */
export function formatReservationAreaShort(
  reservation: ReservationAreaSource | null | undefined
): string {
  const region = resolveReservationRegion(reservation);
  const area = region.kecamatan || region.kelurahan;
  const city = abbreviateCity(region.kota);
  if (area && city && !isSamePart(area, city)) return `${area}, ${city}`;
  return area || city;
}
```

**1.5 `utils/staffTimeline.ts`**

a. Import di atas:
```ts
import { abbreviatePatientHonorific } from './patientName';
import { formatReservationAreaShort } from './reservationAddress';
```

b. `TimelineStaffInput` (baris 13-16): tambah `active?: boolean | null;`.

c. `TimelineReservationInput` (baris 18-30): tambahkan field berikut (tidak mengubah field lama):
```ts
  customer?: {
    name?: string | null;
    kecamatan?: string | null;
    kelurahan?: string | null;
    kota?: string | null;
  } | null;
  customer_address?: {
    kecamatan?: string | null;
    kelurahan?: string | null;
    kota?: string | null;
  } | null;
```

d. `DayGridEvent` (baris 237-251): tambah `customerLabel: string;` dan `areaLabel: string;`.

e. Di `buildDayGridEvents` (baris 301-319), ganti bagian push:
```ts
    const rawCustomerName = res.customer?.name || res.customer_name || 'Pasien';
    const fullCustomerName = rawCustomerName.replace(/\s+/g, ' ').trim();
    const customerLabel = abbreviatePatientHonorific(fullCustomerName) || fullCustomerName;
    const areaLabel = formatReservationAreaShort(res);
    ...
    rawEvents.push({
      id: res.id,
      staffId,
      staffName,
      customerName: fullCustomerName,
      customerLabel,
      areaLabel,
      treatmentLabel,
      ...
    });
```

f. Tambahkan helper filter opsi bidan di akhir file:
```ts
export interface StaffFilterOption {
  id: string;
  name: string;
  count: number;
  isActive: boolean;
}

/**
 * Opsi dropdown bidan: gabungkan daftar staff + bidan yang hanya muncul di
 * reservasi hari itu, hitung beban, urutkan terbanyak -> tersedikit.
 * Bidan nonaktif tanpa jadwal disembunyikan.
 */
export function buildStaffFilterOptions(params: {
  staffList: TimelineStaffInput[];
  events: DayGridEvent[];
}): StaffFilterOption[] {
  const byId = new Map<string, StaffFilterOption>();
  for (const s of params.staffList) {
    if (!s?.id) continue;
    byId.set(s.id, {
      id: s.id,
      name: s.name || 'Bidan',
      count: 0,
      isActive: s.active !== false,
    });
  }
  for (const ev of params.events) {
    if (!ev.staffId) continue;
    const found = byId.get(ev.staffId);
    if (found) {
      found.count += 1;
    } else {
      byId.set(ev.staffId, {
        id: ev.staffId,
        name: ev.staffName || 'Bidan',
        count: 1,
        isActive: true,
      });
    }
  }
  return [...byId.values()]
    .filter((opt) => opt.count > 0 || opt.isActive)
    .sort(
      (a, b) =>
        b.count - a.count ||
        a.name.localeCompare(b.name, 'id') ||
        a.id.localeCompare(b.id)
    );
}
```

**1.6 Test baru `tests/unit/panel-resize.test.ts`**
- `clampRightSidebarWidth(NaN)` -> 320; `< min` -> 280; `> max` -> 560.
- `clampRightSidebarWidth(600, 1000)` -> 550 (55% viewport).
- `widthFromDrag(320, 800, 750)` -> 370 (geser ke kiri = melebar).
- `widthFromDrag(320, 800, 900)` -> 280 (mentok minimum).

**1.7 Test baru `tests/unit/timeline-card-labels.test.ts`**
- `abbreviatePatientHonorific`: `Bunda Agnessa -> B. Agnessa`, `Pak Budi -> P. Budi`, `Ibu Sari -> I. Sari`, `Rina -> Rina`, `Bunda -> Bunda`, `Bundaku -> Bundaku`, `Ani Bunda -> Ani Bunda`, spasi ganda, `null -> ''`.
- `abbreviateCity`: `Kota Surabaya -> sby`, `Sidoarjo -> sda`, `Gresik Regency -> gsk`, `sby -> sby`, `Lamongan -> Lamongan`, kosong -> `''`.
- `formatReservationAreaShort`: kartu alamat menang atas profil; `Wonokromo + Surabaya -> "Wonokromo, sby"`; kecamatan kosong -> fallback kelurahan; semua kosong -> `''`.
- `buildDayGridEvents`: `customerLabel`, `areaLabel` benar; `customerName` penuh (untuk tooltip); `treatmentLabel` tetap ada.
- `buildStaffFilterOptions`: count mengecualikan `cancelled`/`rejected` dan tanggal lain; urutan `count` turun lalu A-Z; bidan aktif 0 jadwal tetap ada di bawah; bidan yang hanya muncul di reservasi tetap masuk opsi; `staffId: null` tidak menjadi opsi.

**Acceptance Fase 1:**
`npx vitest run tests/unit/panel-resize.test.ts tests/unit/timeline-card-labels.test.ts tests/unit/staff-timeline-slots.test.ts` hijau; `npm run typecheck` hijau.

---

### FASE 2 - UI timeline (gutter, dropdown, kartu)

**2.1 `LiveChatStaffTimelineTab.tsx` - state turunan**

a. Hapus memo `filteredReservations` (baris 141-146) dan ganti blok memo `events` (baris 148-158) menjadi:
```tsx
  const allEvents = useMemo(
    () =>
      buildDayGridEvents({
        reservations,
        staffList,
        dateKey,
        gridStartHour: GRID_START_HOUR,
        gridEndHour: GRID_END_HOUR,
      }),
    [reservations, staffList, dateKey]
  );

  const events = useMemo(
    () =>
      selectedStaffId === 'all'
        ? allEvents
        : allEvents.filter((ev) => ev.staffId === selectedStaffId),
    [allEvents, selectedStaffId]
  );

  const staffOptions = useMemo(
    () => buildStaffFilterOptions({ staffList, events: allEvents }),
    [staffList, allEvents]
  );
```

b. Import `buildStaffFilterOptions` dan `ChevronDown` (lucide) di header file.

c. Tambahkan guard seleksi basi (adversarial: bidan resign / tanggal berganti):
```tsx
  useEffect(() => {
    if (selectedStaffId === 'all') return;
    if (!staffOptions.some((opt) => opt.id === selectedStaffId)) {
      setSelectedStaffId('all');
    }
  }, [staffOptions, selectedStaffId]);
```

**2.2 Ganti chip filter (baris 221-254) dengan dropdown**

```tsx
        {staffOptions.length > 0 && (
          <div className="flex items-center gap-1.5">
            <span className="text-[10px] font-semibold text-ink-3 shrink-0">Bidan</span>
            <div className="relative flex-1 min-w-0">
              <span
                className={`absolute left-2 top-1/2 -translate-y-1/2 w-1.5 h-1.5 rounded-full pointer-events-none ${
                  selectedStaffId === 'all'
                    ? 'bg-accent'
                    : getStaffColor(selectedStaffId, staffForColors).dot
                }`}
              />
              <select
                value={selectedStaffId}
                onChange={(e) => setSelectedStaffId(e.target.value)}
                className="w-full appearance-none pl-5 pr-6 py-1.5 rounded-lg bg-surface-2 border border-divider text-[11px] font-bold text-ink cursor-pointer"
                aria-label="Filter bidan berdasarkan beban jadwal hari ini"
              >
                <option value="all">Semua ({allEvents.length})</option>
                {staffOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {staffShortName(opt.name) || opt.name} ({opt.count})
                  </option>
                ))}
              </select>
              <ChevronDown
                size={12}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-3 pointer-events-none"
              />
            </div>
          </div>
        )}
```

**2.3 Gutter jam (baris 273-289)**

```tsx
            <div className="w-6 shrink-0 border-r border-divider bg-surface select-none">
              {HOURS.map((h) => {
                const isOp =
                  h >= operationalHours.startHourWib && h < operationalHours.endHourWib;
                return (
                  <div
                    key={h}
                    style={{ height: `${HOUR_HEIGHT}px` }}
                    className={`pr-1 pt-0.5 text-right text-[10px] font-mono border-b border-divider/60 ${
                      isOp ? 'text-ink-2 font-semibold' : 'text-ink-3/60 bg-fill-1/40'
                    }`}
                  >
                    {h}
                  </div>
                );
              })}
            </div>
```

**2.4 Kartu (baris 337-369)** - ganti isi `<button>`:

```tsx
                    title={`${ev.startLabel}-${ev.endLabel} • ${ev.customerName} (${ev.staffName}) • ${ev.treatmentLabel}`}
                    aria-label={`${ev.startLabel} ${ev.customerName}, terapis ${ev.staffName}${ev.areaLabel ? `, ${ev.areaLabel}` : ''}`}
                    className={`absolute z-10 rounded-lg px-1.5 py-0.5 text-left overflow-hidden shadow-2xs cursor-pointer transition ${color.card} ${
                      isPending ? 'opacity-80 border-dashed' : ''
                    }`}
                  >
                    <div className="flex flex-col gap-px leading-none">
                      <span className="text-[9px] font-mono font-bold truncate">
                        {ev.startLabel}-{ev.endLabel}
                      </span>
                      <span className="text-[10px] font-bold truncate">{ev.customerLabel}</span>
                      {heightPx >= 36 && (
                        <span className="text-[9px] truncate opacity-90">
                          {staffShortName(ev.staffName) || ev.staffName || 'Belum Assign'}
                        </span>
                      )}
                      {heightPx >= 48 && ev.areaLabel && (
                        <span className="text-[9px] truncate text-ink-3">{ev.areaLabel}</span>
                      )}
                    </div>
                  </button>
```

**Acceptance Fase 2 (manual + otomatis):**
- Lebar 320px: kartu 60 menit menampilkan 4 baris tanpa terpotong; kartu 30 menit menampilkan jam + nama saja.
- Gutter hanya berisi `6 7 8 ... 21`; tidak ada `06.00`.
- Treatment tidak tampil di kartu, tetapi muncul saat hover (tooltip).
- Dropdown menampilkan `Semua (N)` lalu bidan urut beban; memilih bidan menyaring grid dan `Semua` mengembalikan.
- Ganti tanggal lalu bidan terpilih tidak ada di hari itu -> otomatis balik ke `Semua`.
- `npm --prefix packages/admin-dashboard run build` hijau.

---

### FASE 3 - Panel kanan dapat digeser

**3.1 `LiveChatRightSidebar.tsx`**

a. Import util resize + `useRef`:
```tsx
import { useEffect, useRef, useState } from 'react';
import {
  clampRightSidebarWidth,
  RIGHT_SIDEBAR_DEFAULT_WIDTH,
  RIGHT_SIDEBAR_MAX_WIDTH,
  RIGHT_SIDEBAR_MIN_WIDTH,
  widthFromDrag,
} from '../../utils/panelResize';
```

b. State + persistensi + drag handler (letakkan setelah state `hasOpenedTimeline`):
```tsx
  const RIGHT_SIDEBAR_WIDTH_KEY = 'liveChat:rightSidebarWidth';
  const [paneWidth, setPaneWidth] = useState<number>(() => {
    try {
      return clampRightSidebarWidth(Number(localStorage.getItem(RIGHT_SIDEBAR_WIDTH_KEY)));
    } catch {
      return RIGHT_SIDEBAR_DEFAULT_WIDTH;
    }
  });
  const [isResizing, setIsResizing] = useState(false);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(RIGHT_SIDEBAR_WIDTH_KEY, String(paneWidth));
    } catch {
      // localStorage bisa diblokir (mode privasi) - lebar tetap berfungsi di sesi ini.
    }
  }, [paneWidth]);

  useEffect(() => {
    const onViewportResize = () =>
      setPaneWidth((w) => clampRightSidebarWidth(w, window.innerWidth));
    window.addEventListener('resize', onViewportResize);
    return () => window.removeEventListener('resize', onViewportResize);
  }, []);

  const handleResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragRef.current = { startX: e.clientX, startWidth: paneWidth };
    setIsResizing(true);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const handleResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    setPaneWidth(widthFromDrag(drag.startWidth, drag.startX, e.clientX, window.innerWidth));
  };
  const handleResizeEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    setIsResizing(false);
    e.currentTarget.releasePointerCapture?.(e.pointerId);
  };
  const handleResizeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setPaneWidth((w) =>
        clampRightSidebarWidth(w + 16, typeof window === 'undefined' ? 0 : window.innerWidth)
      );
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setPaneWidth((w) =>
        clampRightSidebarWidth(w - 16, typeof window === 'undefined' ? 0 : window.innerWidth)
      );
    } else if (e.key === 'Home') {
      e.preventDefault();
      setPaneWidth(RIGHT_SIDEBAR_DEFAULT_WIDTH);
    }
  };
```

c. Ganti pane (baris 119-121) menjadi:
```tsx
      {isOpen && (
        <div
          className="relative flex flex-col h-full min-h-0 overflow-hidden"
          style={{ width: `${paneWidth}px`, userSelect: isResizing ? 'none' : undefined }}
        >
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Atur lebar panel"
            aria-valuemin={RIGHT_SIDEBAR_MIN_WIDTH}
            aria-valuemax={RIGHT_SIDEBAR_MAX_WIDTH}
            aria-valuenow={paneWidth}
            tabIndex={0}
            title="Geser untuk mengatur lebar panel. Dobel klik untuk reset."
            onPointerDown={handleResizeStart}
            onPointerMove={handleResizeMove}
            onPointerUp={handleResizeEnd}
            onPointerCancel={handleResizeEnd}
            onDoubleClick={() => setPaneWidth(RIGHT_SIDEBAR_DEFAULT_WIDTH)}
            onKeyDown={handleResizeKeyDown}
            className={`absolute left-0 top-0 bottom-0 z-40 w-2 cursor-col-resize touch-none outline-none transition-colors ${
              isResizing ? 'bg-accent/60' : 'bg-transparent hover:bg-accent/30 focus-visible:bg-accent/40'
            }`}
          />
          {/* header judul tool ... (tidak berubah) */}
```

**Acceptance Fase 3:**
- Drag ke kiri memperlebar, ke kanan menyempit; berhenti di 280/560 dan di 55% viewport.
- Lepas mouse -> reload halaman -> lebar tersimpan.
- Dobel-klik -> 320; panah kiri/kanan saat handle fokus -> +/-16px; `Home` -> 320.
- Panel collapse/expand tetap bekerja; isi tidak terpotong; grid tetap scroll.
- Tidak ada `window.confirm/alert` baru.

---

### FASE 4 - Dokumentasi + gerbang regresi

**4.1 `docs/FEATURE_INVENTORY.md`** (baris 196) - perbarui deskripsi sidebar kanan:
- panel konten `280-560px` **dapat digeser** (handle + `localStorage liveChat:rightSidebarWidth`),
- filter bidan **dropdown** terurut beban jadwal hari itu,
- kartu berisi jam -> nama (`B.`/`P.`) -> terapis -> kecamatan + kota singkat (`sby/sda/gsk`), treatment hanya di tooltip,
- gutter jam ringkas `6..21`.

**4.2 `docs/KNOWN_ISSUES.md`** - entri baru nomor **385** (limitation yang disengaja):
- peta singkatan kota hanya Surabaya/Sidoarjo/Gresik; kota lain tampil nama kanonik,
- opsi "Belum Assign" belum ada di dropdown filter (jadwal tanpa bidan tetap tampil di grid),
- alamat bergantung pada `kecamatan`/`kota` terisi; customer lama tanpa wilayah akan kehilangan baris alamat (bukan bug baru).

**4.3 `CHANGELOG.md`** - entri baru di bawah header (tanggal 2026-12-12), format Keep a Changelog:
`#### 2026-12-12 - Feat [AG]: Panel Jadwal Harian Bidan - Lebar Geser, Jam Ringkas, Kartu Padat, Filter Bidan Terurut Beban`
Isi: konteks, 5 perubahan, file yang disentuh, hasil verifikasi. Lalu:
`node scripts/make-changelog-index.mjs --write`

**4.4 Gerbang regresi (wajib sebelum lapor selesai):**

```bash
npx vitest run tests/unit/panel-resize.test.ts tests/unit/timeline-card-labels.test.ts tests/unit/staff-timeline-slots.test.ts
npm run typecheck
npm --prefix packages/admin-dashboard run build
npm --prefix packages/admin-dashboard run check:design
npm run check:reuse
npm run check:ui-reuse
npm test
```

Acceptance: semua hijau, **tanpa failure baru**. Bila ada failure yang diklaim pre-existing, buktikan dengan revert-and-rerun (kembalikan file ke HEAD, jalankan test yang sama, tetap gagal) sebelum menyebutnya bukan regresi.

**4.5 Deploy lokal:** rebuild `packages/admin-dashboard` sudah tercakup di 4.4; restart bot agar `dist/` baru tersaji di `/admin/*`. Tidak perlu deploy server untuk persetujuan plan ini.

---

## 4. Risiko & mitigasi

| Risiko | Mitigasi |
|---|---|
| 4 baris terpotong di kartu 60 menit | `gap-px` + `leading-none`; threshold 36/48px; verifikasi visual di 280px & 320px; bila masih terpotong, naikkan `HOUR_HEIGHT` 52 -> 56 (satu konstanta). |
| Lebar panel membuat chat thread sempit di layar 1280px | Batas `55%` viewport + max 560px + tombol collapse tetap ada. |
| Seleksi bidan basi setelah ganti tanggal | Guard effect reset ke `Semua`. |
| Data alamat kosong pada customer lama | Baris alamat otomatis tidak dirender; tercatat di KNOWN_ISSUES #385. |
| Drag menyeleksi teks di dalam panel | `userSelect: none` saat resize + `touch-none` pada handle. |
| Dua sumber logika gelar pasien (`stripHonorific` vs `abbreviate...`) | Keduanya di `patientName.ts`, didokumentasikan: `stripHonorific` untuk kartu kalender besar, `abbreviate...` untuk kartu sempit. Tidak ada duplikasi regex di komponen. |
| Regresi warna bidan | `staffForColors` tetap memakai daftar staff PENUH (indeks warna stabil), dropdown hanya menyaring tampilan. |

---

## 5. Ringkasan file yang berubah

| File | Perubahan |
|---|---|
| `packages/admin-dashboard/src/utils/panelResize.ts` (baru) | clamp + drag geometry |
| `packages/admin-dashboard/src/utils/patientName.ts` | `abbreviatePatientHonorific` |
| `packages/admin-dashboard/src/utils/customerMapUtils.ts` | `abbreviateCity` |
| `packages/admin-dashboard/src/utils/reservationAddress.ts` | `formatReservationAreaShort` |
| `packages/admin-dashboard/src/utils/staffTimeline.ts` | field label kartu + `buildStaffFilterOptions` |
| `packages/admin-dashboard/src/components/livechat/LiveChatRightSidebar.tsx` | resize handle + persistensi |
| `packages/admin-dashboard/src/components/livechat/LiveChatStaffTimelineTab.tsx` | gutter, dropdown, kartu |
| `scripts/module-registry.json` | registrasi `ui.panel_resize` |
| `tests/unit/panel-resize.test.ts` (baru) | test geometri resize |
| `tests/unit/timeline-card-labels.test.ts` (baru) | test label kartu + urutan bidan |
| `docs/FEATURE_INVENTORY.md`, `docs/KNOWN_ISSUES.md`, `CHANGELOG.md`, `docs/changelog/INDEX.md` | dokumentasi |

Estimasi diff: ~+260/-110 baris, tanpa dependency baru, tanpa migrasi, tanpa perubahan backend.
