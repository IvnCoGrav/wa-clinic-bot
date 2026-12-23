# Plan v2 — Bagian Tersisa (FASE 6E, 6F, 7)
Tanggal: 2026-12-23. Bagian awal (keputusan D1–D8, Fase 0–6D) sudah dieksekusi; file plan penuh hilang saat proses paralel membersihkan untracked, sehingga file ini memuat sisa fase yang belum dieksekusi.

Keputusan user final: D1 (kutipan), D2 (children upsert + removed_child_ids), D3 (tanpa backfill 57 birth_date null), D4 (includeArchived toggle), D5 (navigasi pakai pin GPS terbaru + live location snapshot), D6 (hapus pembulatan 2 desimal, pin 100% akurat), D7 (tanpa kolom DB baru), D8 (history sync ingest dengan guard). Fase 1–6D sudah selesai dan ter-commit.

---

## FASE 6E — Shareloc inti: Kebijakan navigasi kartu tugas/watchdog (D5-a) — satu resolver

**Tujuan:** kartu tugas, itinerary, dan watchdog memakai koordinat yang sama: pin GPS terverifikasi terbaru (profil) bila lebih baru & `gps_pin`, dengan penanda `address_source: 'profile_newer_pin'`; teks alamat & tagihan booking tetap A-015 (tidak relink otomatis).

**File:** baru `src/domain/task-navigation.ts`, `src/services/staff-reservation.service.ts`, `src/services/staff-departure-watchdog.service.ts`, `packages/admin-dashboard/src/pages/staff/staffTaskTypes.ts`, `StaffTodayTaskCard.tsx`, `StaffTaskDetailModal.tsx` (bila menampilkan alamat).

### Micro-tasks

**6E.1 Helper domain murni `src/domain/task-navigation.ts`** (register module + `npm run docs:modules`):
```ts
import { isActiveReservation } from './reservation-status';
import { resolveEffectiveLocationSource, type LocationSourceKind } from './location-source';

export interface TaskNavResolution {
  lat: number | null;
  lng: number | null;
  locationSource: LocationSourceKind;
  addressSource: 'card' | 'profile' | 'profile_newer_pin';
  addressUpdatedAt: string | null;
  coordOwner: 'addr' | 'customer' | 'profile_newer_pin';
}

/**
 * D5(a): tagihan/tautan booking tetap A-015; koordinat NAVIGASI memakai pin GPS
 * profil yang LEBIH BARU dari kartu walau rumah berbeda, asalkan:
 *  - reservasi aktif (bila isActive true),
 *  - sumber profil `gps_pin`,
 *  - preferences.location_updated_at > (addr.last_used_at || addr.created_at).
 * TIDAK mengubah `reservation.customer_address_id` / `delivery_fee`.
 */
export function resolveTaskNavCoords(params: {
  effectiveAddr: any;
  rawCard?: any;
  customer: any;
  isActive?: boolean;
}): TaskNavResolution { ... }
```
Aturan:
1. `profTs = Date.parse(prefs.location_updated_at || '')`, `cardTs = Date.parse(rawCard?.last_used_at || rawCard?.created_at || '')`.
2. Bila `isActive && profTs finite && cardTs finite && profTs > cardTs && resolveEffectiveLocationSource(customer) === 'gps_pin' && customer.lat/lng valid`:
   - Bila house SAMA (perilaku `buildEffectiveTaskAddress` sudah memilih profil `addressSource:'profile'`), tetap hasil lama.
   - Bila house BEDA → `{ lat: customer.lat, lng: customer.lng, locationSource: 'gps_pin', addressSource: 'profile_newer_pin', addressUpdatedAt: prefs.location_updated_at, coordOwner: 'profile_newer_pin' }` (teks alamat tetap dari `effectiveAddr`).
3. Selain itu → perilaku lama `resolveTaskLocationPrecedence`.

**6E.2 Pakai di semua permukaan**
- `staff-reservation.service.ts`: `getTodayTasks` (setelah `buildEffectiveTaskAddress`) → panggil `resolveTaskNavCoords`; pakai `lat/lng/locationSource` untuk `buildMapsUrls` dan payload `address`; set `addressSource`, `addressUpdatedAt`. Loop itinerary, data watchdog `therapistTasks`, `getUpcomingSchedule`, `getCompletedTasks` (completed → isActive=false) pakai helper yang sama.
- `staff-departure-watchdog.service.ts`: select query tambah `preferences: true, location_source: true` pada `customer`; ganti `customer_address?.lat ?? customer?.lat` dengan `resolveTaskNavCoords(...)`.
- UI: `staffTaskTypes.ts` tambah `addressSource?: 'card' | 'profile' | 'profile_newer_pin' | null`; `StaffTodayTaskCard.tsx` chip kecil `Pin GPS terbaru dari chat` bila `profile_newer_pin` (reuse badge yang ada); `StaffTaskDetailModal.tsx` / `StaffLocationModal.tsx` teks kecil yang sama.
- ADR di Fase 7.

**6E.4 Test** `tests/unit/task-nav-pin-precedence.test.ts`: (a) reservasi aktif, kartu lama, profil GPS `gps_pin` lebih baru (rumah beda) → nav pakai profil, `addressSource:'profile_newer_pin'`, `locationSource:'gps_pin'`, teks alamat tetap kartu, `customer_address_id`/`delivery_fee` tidak berubah; (b) rumah sama → perilaku lama; (c) timestamp profil lebih lama → kartu; (d) reservasi completed → kartu; (e) profil `estimated_area` lebih baru → tidak dipakai; (f) tanpa timestamp → perilaku lama; (g) kartu tugas, itinerary, watchdog koordinat sama; (h) `location_updated_at` invalid → fallback kartu.

**Verifikasi & gate**
```
npx vitest run tests/unit/task-nav-pin-precedence.test.ts tests/unit/staff-task-location-precedence.test.ts tests/unit/staff-task-itinerary-children.test.ts tests/unit/staff-departure-watchdog*.test.ts
npm run typecheck
npm run build
npm run check:reuse
npm run docs:modules
npm --prefix packages/admin-dashboard run build
npm test
```
**Acceptance:** grep `customer_address?.lat ??` di watchdog & `staff-reservation.service.ts` = 0; semua jalur navigasi lewat `resolveTaskNavCoords`; test hijau.

---

## FASE 6F — Shareloc inti: Observabilitas ingest & pembersihan dead code outbound pin

**Tujuan:** skip/invalid/catch tidak lagi senyap untuk alur lokasi; dead code `isOutboundLocation` dihapus + event log.

**File:** `src/services/location-ingest.service.ts`, `src/routes/webhook.route.ts`, `src/routes/waba-webhook.route.ts`, `src/services/customer.service.ts`, `src/services/reservation-address-sync.service.ts`, `src/integrations/google-maps/geocoding.ts`, `src/services/customer-location-refresh.service.ts` (bila tersisa).

### Micro-tasks

**6F.1 Log hasil ingest selalu terlihat**
- `webhook.route.ts` choke point: ganti `if (gpsResult.status !== 'skipped') console.log(...)` → log terstruktur untuk SEMUA outcome:
```ts
console.log(JSON.stringify({
  event: 'LOCATION_INGEST_RESULT', status: gpsResult.status, reason: gpsResult.reason,
  phoneMasked: maskPhoneNumber(phone), status_ctx: 'webhook', timestamp: new Date().toISOString(),
}));
```
Samakan di `waba-webhook.route.ts` (`status_ctx: 'waba_webhook'`).
- `location-ingest.service.ts` (`invalid_coords`): sebelum return, `console.warn` event `LOCATION_INGEST_INVALID_COORDS` (phoneMasked, lat, lng, timestamp).
- `:72-74` (`not_gps_pin`): tetap tanpa warn, caller log via 6F.1.
- catch kandidat → `console.error` event `LOCATION_CANDIDATE_SAVE_FAILED`; catch audit → `console.error` event `LOCATION_INGEST_AUDIT_FAILED`.
- choke point catch (`throw` di luar `ingestGpsPin`) → `console.error` event `LOCATION_INGEST_THROWN`.

**6F.2 Catch kosong material**
- `customer.service.ts` catch `syncSavedAddressFromLocation` → `console.error` event `CUSTOMER_ADDRESS_SYNC_FAILED` + audit best-effort.
- `reservation-address-sync.service.ts` `catch { return { synced: 0 } }` → `console.warn` event `ADDR_SYNC_RESERVATIONS_FETCH_FAILED`.
- `geocoding.ts` catch kosong gazetteer (`safe-catch-ok`) → `logBestEffortError('geocoding.gazetteer_gate', e)`; Google gagal → turun sentroid + `console.warn` event `GEOCODING_GOOGLE_FAILED_CENTROID_FALLBACK`.
- `customer-location-refresh.service.ts` catch kosong tersisa → `logBestEffortError('customer_location_refresh.extract_text', e)`.
- Error ingest lokasi kritis tidak boleh melalui `logBestEffortError` (tersuppresi).

**6F.3 Outbound pin dead code**
- `webhook.route.ts`: hapus `const isOutboundLocation = ...` (variabel mati).
- Di cabang outbound: event log `OUTBOUND_LOCATION_NOT_INGESTED` bila `outCanonical.type === 'location' || outCanonical.type === 'live_location'`; pastikan tidak ada ingest di cabang outbound.

**6F.4 Test**
- `tests/unit/location-ingest-observability.test.ts`: skip `invalid_coords` → event `LOCATION_INGEST_INVALID_COORDS`; choke point log `LOCATION_INGEST_RESULT` untuk `skipped` & `saved`; catch kandidat → `LOCATION_CANDIDATE_SAVE_FAILED`.
- `tests/unit/outbound-location-not-ingested.test.ts` (atau extend test webhook): outbound location/live → event `OUTBOUND_LOCATION_NOT_INGESTED`, `ingestGpsPin` tidak dipanggil.
- extend `tests/unit/reservation-address-sync.test.ts`: findMany reject → log event + `{synced:0}`.
- `tests/unit/customer-address-sync-failure.test.ts`: sync gagal → event + audit, updateCustomer tidak throw.

**Verifikasi & gate**
```
npx vitest run tests/unit/location-ingest-observability.test.ts tests/unit/outbound-location-not-ingested.test.ts tests/unit/reservation-address-sync.test.ts tests/unit/customer-address-sync-failure.test.ts tests/unit/location-ingest.test.ts
npm run typecheck
npm run build
npm run check:reuse
npm test
```
**Acceptance:** grep `isOutboundLocation` = 0; tidak ada catch kosong di lokasi tsb; test hijau.

---

## FASE 7 — Dokumen, indeks modul, ADR, dan gerbang penutup

### Micro-tasks
- **7.1 `docs/KNOWN_ISSUES.md`** — cek ulang nomor tertinggi (terakhir diketahui 397; verifikasi) lalu tambah entri:
  - 398 [Customer/Anak] Anak hilang saat edit profil — hapus by-omission (D2; FIXED + bukti test)
  - 399 [Customer/Anak] Pointer reservation_id, fallback baca anak, payload daftar anak
  - 400 [Customer/Pencarian] Kontrak pencarian customer kanonis tanpa kolom baru (D7) + toggle arsip (D4) — trade-off `$queryRaw` JSON & LIMIT 2000
  - 401 [Lokasi] History sync ingest GPS (D8), live location (D5), precedence navigasi kartu tugas (A-015 tetap)
  - 402 [LiveChat] Klik kutipan WAHA tidak melompat (D1) — FIXED
  - 403 [Lokasi/Privasi] Kebijakan D6: koordinat tidak dibulatkan; maskAddress teks alamat masih disensor — OPEN (kebijakan terpisah)
  - 404 [Lokasi] EXIF gambar, vCard ADR/GEO, plus-code telanjang tidak diekstrak — OPEN by design
  - 405 [Lokasi] Link shareloc whatsapp.com / s.whatsapp.net belum didukung sampai format terverifikasi data nyata — OPEN
  - 406 [Customer/Anak] Data anak tanpa birth_date historis tidak di-backfill (D3) — jumlah dari Fase 0
  - 407 [Lokasi] buildAddressKey tetap 5 desimal (~1,1 m) sebagai kunci identitas (bukan navigasi); plus-code 7 desimal tidak material
  - 408 [Lokasi] Outbound pin dari HP staf tidak di-ingest otomatis (hanya refresh manual) — observabilitas event
  - 409 [Lokasi] Kebijakan log: error ingest lokasi wajib audit/console.error, bukan logBestEffortError tersuppresi
  - Perbarui entri `#340` (payload daftar customer) dengan catatan celah ditutup di Fase 3.
- **7.2 `docs/FEATURE_INVENTORY.md`** — perbarui baris relevan + tambah baris fitur:
  - Kontrak Update Anak Eksplisit (`removed_child_ids`)
  - Kontrak Pencarian Customer Kanonis (`src/domain/customer-search.ts`, `GET /api/admin/customers?includeArchived=`, `GET /api/admin/live-chat/conversations`)
  - Seam Bukti Lokasi (`location-evidence`) + dukungan `geo:` URI
  - Persistensi Pin GPS dari `calculate_delivery` V3 + provenance `location_pin_source`
  - Ingest GPS History Sync + penanganan Live Location
  - Resolver Navigasi Tugas Tunggal (`resolveTaskNavCoords`, `profile_newer_pin`)
  - Kebijakan Presisi Koordinat 100% (D6)
  - Tambah entri changelog di bagian 12.
- **7.3 `docs/MODULE_INDEX.md`** — hanya via `scripts/module-registry.json` + `npm run docs:modules` (daftarkan modul baru yang belum: `task-navigation` bila dibuat; modul lain sudah terdaftar di Fase 3/5/6B).
- **7.4 ADR** (ikuti gaya existing; cek nomor yang belum terpakai):
  - `children-explicit-removal-and-quoted-jump` — D1, D2, D3
  - `customer-search-contract-without-schema-column` — D4, D7 (kenapa `$queryRaw` berparameter; trade-off)
  - `location-precision-privacy-and-navigation-precedence` — D5(a) navigasi & A-015, D6 (hapus pembulatan — perubahan kebijakan privasi), D8 (history sync guard), seam bukti lokasi tunggal, kebijakan live location, outbound pin, EXIF/vCard/plus-code tidak diimplementasi, `buildAddressKey` 5 desimal.
- **7.5 `docs/METRIC_DEFINITIONS.md`** — bila relevan tambahkan istilah: `location_pin_source`, `profile_newer_pin`, `geo_coords`/`pin_coords` → `gps_pin`; bila tidak relevan catat "tidak diubah".
- **7.6 Gerbang akhir**
```
npm run typecheck
npm run build
npm run check:reuse
npm run docs:modules
npm --prefix packages/admin-dashboard run build
npm test
grep -rn "window.confirm\|window.alert" packages/admin-dashboard/src | head
```

**Acceptance:** full suite hijau tanpa failure baru (yang diklaim pre-existing wajib dibuktikan revert-and-rerun / re-run terisolasi); `git status` hanya memuat file fase-fase ini; `docs/MODULE_INDEX.md` sinkron; tidak ada dependency baru; tidak ada perubahan label WAHA; tidak ada file migrasi baru.
