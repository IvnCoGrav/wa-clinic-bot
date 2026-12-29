# Plan: Perbaikan UI Live Chat + Favorites/Pending (2026-12-29, LOKAL saja)

Sumber: laporan uji lokal user (5 poin). Semua bukti diverifikasi ulang read-only pada working tree
`C:\Users\User\Documents\chatbot AG` (working tree kotor dari Fase 0–6A Favorites — **jangan revert file**).
Lingkup: LOKAL saja. DILARANG menyentuh server live 43.173.11.79, `.env`, container, WAHA live, DB live.
DILARANG menambah dependency, DILARANG `prisma generate --no-engine` / `db push` / `migrate` apa pun.
Semua perubahan UI wajib `cd packages/admin-dashboard; npm run build` lalu user hard-refresh Ctrl+F5.
Jangan mengubah state DB/flag favorites (biarkan flag ON, ivan favorite+pinned).

---

## 1. Apa yang terjadi / bukti investigasi (dibaca ulang dari kode nyata)

### 1.1 Heart redundan di header chat (user poin 1)
- `packages/admin-dashboard/src/components/livechat/LiveChatMessagePane.tsx:455-477` — baris aksi atas
  sudah punya tombol Pin (`:457-466`) dan tombol Favorit/Heart (`:467-477`).
- `LiveChatMessagePane.tsx:614-638` — baris chips label (di bawah divider) merender ulang
  `isFavoritesLabelName(lbl.name)` sebagai `<Heart>` merah (`:616-628`).
- `isFavoritesLabelName` di `packages/admin-dashboard/src/components/livechat/labelUtils.ts:1-12`.
- `LiveChatThreadList.tsx:713-728` — daftar thread menampilkan Favorites sebagai ikon Heart (satu-satunya
  indikator favorit di daftar chat; sebelumnya memang diminta user).
- `CustomerDetailPanel.tsx:127-156` — bagian **"Label Pasien"** menampilkan Favorites sebagai ikon Heart (`:139-151`).
- **Kesimpulan**: redundansi nyata ada di baris chips header chat (`:614-638`) dan di daftar "Label Pasien"
  (`CustomerDetailPanel`). Heart di ThreadList tetap dipertahankan (bukan header chat, satu-satunya indikator).

### 1.2 Header tumpang tindih saat layar kecil (user poin 2)
- `LiveChatMessagePane.tsx:456` — container aksi `flex items-center gap-1 sm:gap-1.5 flex-wrap justify-end`
  (semua ikon Pin, Heart, Radar OTW `:478-488`, Minta Shareloc `:489-513`, Cari `:514-525`,
  Ambil/Alih Bot `:526-547`, tombol `+` label `:549-609`) → `flex-wrap` bikin baris pecah/tumpang tindih
  saat pane sempit.
- Layout induk: `LiveChatMonitor.tsx:1044` `flex-col lg:flex-row`; ThreadList lebar `lg:w-[320px] xl:w-[360px]`
  (`LiveChatThreadList.tsx:178`); right sidebar rail 44px + panel (`LiveChatRightSidebar.tsx:306-310`).
  Artinya di 1024–1440px pane bisa < 600px → 7 tombol inline (≥44px) + nama customer tidak muat.
- Belum ada primitif dropdown/menu di `packages/admin-dashboard/src/components/ui/` (hanya Button, Card,
  Fields, FormErrorSummary, KpiCard, Modal, PageHeader, StateViews, StatusChip, Table, Tag).
  `check-ui-reuse` (`packages/admin-dashboard/scripts/check-ui-reuse.mjs`) mewajibkan semua file di
  `src/components/ui` dan `src/components/common` terdaftar di `src/ui-registry.json`, dan melarang
  `window.confirm`/`window.alert`.
- **Keputusan desain**: tidak membuat komponen baru (anti-bloat). Implementasi overflow menu lokal di
  `LiveChatMessagePane.tsx` dengan pola popover yang sudah ada di file itu (`labelPopoverOpen` + ref +
  outside-click dari `useLiveChatBotAndLabels.ts:101-117`), plus dukungan keyboard/Esc/aria.

### 1.3 Kartu PENDING & BUKTI TRANSFER untuk reservasi lama (user poin 3)
Bukti diagnostik: `C:\Users\User\Documents\waha-pin\logs\favtwoway-f6b-pending-transfer-evidence.txt`
(reservasi ivan `fff49bbc-56b0-40db-9ebc-e96edb0cc18b`, booking 2026-08-30 14:30 WIB, status `pending`,
`proof_url` ada, `created_at` 2026-08-30).
- Backend serializer `src/services/live-chat.serializer.ts:143-149` (badge) dan `:223-233`
  (`activePending` memakai `isTreatmentWithinActiveWindow(r.booking_date)`).
- Domain `src/domain/reservation-status.ts:68-76`: `isTreatmentWithinActiveWindow` = true bila
  booking_date null/NaN atau `>= now - 2 jam`; `isHoldActive` `:116-124`; `isActiveReservation` `:102-113`.
- Frontend `packages/admin-dashboard/src/utils/reservationOwnership.ts:40-61`:
  - `activeHold`: hold + `booking_date >= now - 2 jam` (`:43-47`).
  - `activeConfirmed`: confirmed-family + `booking_date >= startOfToday` (`:48-52`) — **beda** dari backend (2 jam).
  - `activePending`: `owned.find(r => r?.status === 'pending')` **tanpa filter jendela waktu** (`:53`).
- **Tambahan keputusan user (2026-12-29): pending tanpa `booking_date` tidak boleh aktif selamanya.** Saat ini
  `isTreatmentWithinActiveWindow` backend (`reservation-status.ts:68-76`) menganggap `booking_date` null/NaN
  = aktif tanpa batas umur → 2 pending lama ivan (dibuat 2026-08-22, `booking_date` NULL) tetap aktif.
  Aturan baru (satu kontrak kanonis backend+frontend): pending dengan `booking_date` NULL/NaN hanya aktif
  bila `created_at >= now - PENDING_UNSCHEDULED_TTL_MS` (default usulan **7 hari**; konstanta domain, bukan
  hardcode tersebar). Pending ber-jadwal tetap pakai jendela 2 jam seperti sekarang. Detail perubahan ada di
  FASE 2 (termasuk backend `src/domain/reservation-status.ts` + pemakai serializer agar paritas).
- Pemakai: `packages/admin-dashboard/src/hooks/useLiveChatReservations.ts:402-426` (`ownedActive`
  memakai `customerDetailData.reservations` bila detail sudah termuat, selain itu payload chat),
  `:566-569` `currentActiveReservation = activeConfirmed || activePending || activeHold`.
- Banner: `LiveChatMessagePane.tsx:751-840` (BUKTI TRANSFER, syarat `currentActiveReservation?.proof_url`)
  dan `:922-969` (PENDING, syarat `activePendingReservation`).
- **Akar masalah**: ada DUA kontrak pemilihan reservasi aktif (backend vs frontend). Saat detail customer
  dimuat, frontend memilih ulang dari array penuh dan pending lama lolos → banner muncul.
  Data `fff49bbc` memang SAH lama (bukan dibuat hari ini); yang salah adalah filter waktu.
- Catatan: pending dengan `booking_date = NULL` (2 baris lain ivan, 2026-08-22) tetap dianggap aktif oleh
  backend (`reservation-status.ts:72` true) → setelah perbaikan mereka masih muncul banner PENDING
  (tanpa proof_url). Ini paritas disengaja; lihat Keputusan #4.

### 1.4 Mekanisme Favorite "belum 100% berhasil" (user poin 4)
Bukti: `C:\Users\User\Documents\waha-pin\logs\favtwoway-favlog-evidence.txt`.
State akhir SINKRON (WAHA = DB = customer_labels = API live-chat). Temuan kode terverifikasi:
- Stale guard strict `<`: `src/services/whatsapp-favorites.service.ts:204-218` — `eventTs < last_event_at`
  (timestamp sama lolos). Bukti log `:49,55,59` (echo webhook stale).
- `eventTimestamp null` bypass guard: `:156`, `:209-218`; `reconcileFromWaha` `:514-572` selalu
  `eventTimestamp: null` → tidak ada guard apa pun; dipanggil saat boot `src/app.ts:416-439`.
  Bukti flicker: log `:62-63` (02:59:37.451 boot `empty_clear stored=0` lalu 02:59:37.944 webhook
  `applied stored=1`; respons GET WAHA 2004ms `:39`).
- No-op tetap menulis cursor + log applied: path "already" `:412-431` memanggil `applyFavoritesList`
  (`:413-419`, `:423-429`) yang selalu `persistFavoritesSnapshot` (`:122-131` menulis
  `last_event_at = now`) dan log `status=applied/empty_clear` (`:336-340`).
- Audit toggle tetap dicatat untuk `already`: `src/routes/admin/favorites.subroute.ts:61-95`
  (publish SSE `:71-80` dan audit `:82-94` jalan untuk semua hasil non-error).
- Proyeksi `customer_labels` di luar transaksi snapshot: `:284-347` (snapshot transaksi `:284-292`,
  loop proyeksi `:306-334` di luar tx, error ditelan jadi log, `projected` dihitung hanya sukses,
  status `partial` hanya untuk `label_not_found` `:343-347`).
- Flag `sync_favorites_to_whatsapp`: hanya dicek di `setFavoriteForConversation` (`:367-378`).
  `reconcileFromWaha` (`:514-533`) dan `applyFavoritesList` (`:135-353`) dan
  `src/services/ingress/favorites-event.service.ts:11-47` TIDAK mengecek flag.
  **Verifikasi semantik flag di plan lama**: `plans/2026-12-28-favorites-two-way-ui-plan.md:733,841`
  dan `plans/2026-12-28-favorites-sync-via-overlay-plan.md:729,788` → flag = **gate OUTBOUND**
  (sistem→HP, default OFF, fail-closed); **INBOUND (HP→sistem) selalu-on untuk tenant WAHA**
  (mengikuti preseden label inbound); teks Settings (`Settings.tsx:569-570`,
  `WhatsAppProviderPanel.tsx:290-292`) juga menyatakan "Perubahan favorit dari HP tetap masuk ke sistem".
  → **Jangan** mengubah inbound jadi tergantung flag tanpa keputusan user. Lihat Keputusan #1.

### 1.5 Label Favorites di daftar label pasien (user poin 5)
Tempat Favorites tampil sebagai label pasien/opsi:
- `LiveChatMessagePane.tsx:614-638` chips label header chat (ikon Heart).
- `CustomerDetailPanel.tsx:127-156` bagian "Label Pasien" (ikon Heart).
- Picker label:
  - `LiveChatMessagePane.tsx:561-608` (popover `+`, loop `allLabels` `:582`).
  - `LiveChatMessageContextMenu.tsx:158-206` (mobile, loop `allLabels` `:177`) dan `:309-360`
    (desktop, loop `allLabels` `:328`).
  - Sumber `allLabels`: `packages/admin-dashboard/src/hooks/useLiveChatBotAndLabels.ts:128-136`
    (fetch `/api/admin/labels` tanpa filter) → satu seam kanonis untuk semua picker.
- Daftar thread `LiveChatThreadList.tsx:713-728` → **tetap** Heart (dipertahankan).
- `packages/admin-dashboard/src/components/common/CustomerProfilePanel.tsx:52-54,86-94` — merender
  `customer.labels` sebagai teks nama (komponen ini terdaftar di registry; tidak ditemukan pemakai
  lain saat grep — filter tetap dilakukan agar konsisten bila dipakai).
- Halaman manajemen label `src/pages/tenant/CustomerLabels.tsx:247-305` menampilkan semua label dari
  `/api/admin/labels` (termasuk Favorites; `is_system` Favorites bernilai false karena
  `SYSTEM_LABEL_NAMES` di `src/utils/customer-bypass.ts:7-18` tidak memuat `favorites`).
  → Keputusan #3: halaman manajemen TIDAK diubah di plan ini (bukan "label pasien"), kecuali user minta.
- Backend `GET /api/admin/labels` mengembalikan semua label (`src/routes/admin/labels.subroute.ts:68-111`)
  → tidak diubah (filter presentasi di dashboard; jangan sembunyikan data dari API).

---

## 2. Akar masalah (ringkas, multi-layer)

| # | Gejala | Akar masalah | Lapisan |
|---|--------|--------------|---------|
| 1 | Heart dobel di header chat | Dua sumber tampilan Favorites (aksi header + chips label) | Presentasi UI |
| 2 | Header tumpang tindih | Baris aksi `flex-wrap` tanpa mode ringkas/overflow | Presentasi UI |
| 3 | Pending lama tampil | Dua kontrak berbeda pemilihan reservasi aktif; frontend tidak pakai jendela aktif | Kontrak data frontend |
| 4a | Flicker kosong 0,5 dtk | Boot reconcile (snapshot GET, ts null) bisa menimpa state yang lebih baru | State machine/cursor |
| 4b | Echo/duplikat lolos | Guard timestamp strict `<` | State machine |
| 4c | Log/audit membingungkan + cursor maju | No-op tidak dibedakan; path `already` menulis cursor & audit | Kontrak service + route |
| 4d | Proyeksi bisa partial tanpa status jelas | Proyeksi di luar tx + error ditelan tanpa hitungan gagal | State machine/proyeksi |
| 4e | Flag semantik kabur | Flag outbound tidak dicek pada inbound (sesuai desain lama, belum terdokumentasi di kode) | Kontrak + dokumentasi |
| 5 | Label Favorites di daftar label pasien | Picker & daftar label tidak memfilter label terkelola sistem (Favorites) | Presentasi UI |

---

## 3. Fase-fase pelaksanaan

**Aturan rollback umum (WAJIB dibaca):** working tree berisi perubahan Fase 0–6A yang belum di-commit.
DILARANG memakai `git checkout -- <file>` / `git restore` untuk rollback karena akan menghapus pekerjaan
sebelumnya. Sebelum tiap fase, executor menyimpan patch backup lalu rollback = reverse patch fase itu saja:
```powershell
$ts = Get-Date -Format "yyyyMMdd-HHmmss"
git diff -- <file-fase> > "C:\Users\User\AppData\Local\Temp\opencode\pre-faseX-$ts.patch"
# rollback fase (hanya hunk fase ini):
# buat patch balik manual dari langkah fase, atau: git apply -R --recount <patch-fase-saja>
```
Simpan output backup di folder temp yang diizinkan, jangan di repo.

**Baseline gate pre-existing (catat sebelum mulai, Fase 0):** dari
`C:\Users\User\Documents\waha-pin\logs\favtwoway-ui-tweaks-verify.txt`:
- `check:reuse` FAIL: 2 pelanggaran baru (di luar scope, pre-existing).
- `check:architecture` FAIL: `PRISMA_BUDGET_EXCEEDED src/routes/admin/reservation-dispatch-payment-proof.subroute.ts 18>16` (pre-existing).
- dashboard `check:design` FAIL: hex hardcode 303 vs baseline 275 (pre-existing).
- `check:ui-reuse` PASS (0 pelanggaran), `check:silent-catch` PASS, `typecheck` PASS, `build` PASS.

### FASE 0 — Rekam baseline (read-only, tanpa edit)

Tujuan: punya pembanding otomatis agar tidak salah klaim regresi.
Langkah:
1. Simpan bukti baseline (tidak menulis ke repo):
```powershell
$out = "C:\Users\User\AppData\Local\Temp\opencode\baseline-2026-12-29.txt"
"== typecheck ==" | Out-File $out
npm run typecheck *>> $out 2>&1; "EXIT=$LASTEXITCODE" | Out-File $out -Append
"== check:reuse ==" | Out-File $out -Append
npm run check:reuse *>> $out 2>&1; "EXIT=$LASTEXITCODE" | Out-File $out -Append
"== check:architecture ==" | Out-File $out -Append
npm run check:architecture *>> $out 2>&1; "EXIT=$LASTEXITCODE" | Out-File $out -Append
"== check:silent-catch ==" | Out-File $out -Append
npm run check:silent-catch *>> $out 2>&1; "EXIT=$LASTEXITCODE" | Out-File $out -Append
"== dashboard build ==" | Out-File $out -Append
Push-Location packages/admin-dashboard; npm run build *>> $out 2>&1; "EXIT=$LASTEXITCODE" | Out-File $out -Append
npm run check:ui-reuse *>> $out 2>&1; "EXIT=$LASTEXITCODE" | Out-File $out -Append
npm run check:design *>> $out 2>&1; "EXIT=$LASTEXITCODE" | Out-File $out -Append
Pop-Location
```
2. Catat isi ringkas (`check:reuse` 2 pelanggaran, `check:architecture` 1, `check:design` 303/275) di laporan akhir executor.
Acceptance: file baseline ada; tidak ada file repo berubah (`git status --short` sama seperti sebelum).
Rollback: tidak perlu (tidak ada edit).

---

### FASE 1 — Backend: state machine Favorites (guard timestamp, race boot, no-op, proyeksi, audit/SSE)

Blast radius: `src/services/whatsapp-favorites.service.ts`, `src/routes/admin/favorites.subroute.ts`,
`tests/unit/whatsapp-favorites-service.test.ts`, `tests/integration/favorites-admin.test.ts`,
`tests/integration/webhook-favorites.test.ts`. Tidak menyentuh webhook ingress (lihat Keputusan #1).

#### 1.1 Guard timestamp + `observedAt` (anti-race snapshot)
File: `src/services/whatsapp-favorites.service.ts`.

(a) Tipe hasil `:17-23` — tambah status `noop` + field gagal proyeksi:
```ts
export type ApplyFavoritesListResult = {
  status: 'applied' | 'ignored' | 'stale' | 'partial' | 'empty_clear' | 'conflict' | 'noop';
  stored: number;
  projected: number;
  unresolved: number;
  projectionFailed?: number;
  reason?: string;
};
```
(b) Signature publik `applyFavoritesList` `:135-142` — tambah `observedAt?: Date | null;`
dan teruskan ke `applyFavoritesListLocked` (`:160-170`), serta ke arg objek locked `:173-182`
(`observedAt: args.observedAt ?? null`).

(c) Ganti blok stale guard `:204-218` menjadi:
```ts
const syncRow = await (prisma as any).whatsappFavoriteSync.findUnique({
  where: { tenant_id: tenantId },
  select: { last_event_at: true },
});
const lastEventMs = syncRow?.last_event_at ? new Date(syncRow.last_event_at).getTime() : null;
if (lastEventMs !== null) {
  if (eventTs) {
    // Webhook/event: timestamp sama atau lebih lama = duplikat/echo -> tolak.
    if (eventTs.getTime() <= lastEventMs) {
      console.warn(`[FAVORITES SYNC] stale event tenant=${tenantId} source=${source} eventTs=${eventTs.toISOString()} last=${new Date(lastEventMs).toISOString()} reason=event_not_newer`);
      return { status: 'stale', stored: 0, projected: 0, unresolved: 0, reason: 'event_not_newer' };
    }
  } else {
    // Snapshot (boot / waha_api) atau ack admin: pakai observedAt (saat pembacaan dimulai).
    const effectiveObservedMs = args.observedAt ? new Date(args.observedAt).getTime() : now.getTime();
    if (effectiveObservedMs < lastEventMs) {
      console.warn(`[FAVORITES SYNC] superseded snapshot tenant=${tenantId} source=${source} observedAt=${new Date(effectiveObservedMs).toISOString()} last=${new Date(lastEventMs).toISOString()} reason=superseded_by_newer_write`);
      return { status: 'stale', stored: 0, projected: 0, unresolved: 0, reason: 'superseded_by_newer_write' };
    }
  }
}
```
Catatan: pembanding snapshot memakai `<` (bukan `<=`) agar tulisan admin beruntun dalam ms yang sama tidak
saling menolak; pembanding event memakai `<=` sesuai requirement.

(d) `reconcileFromWaha` `:514-572` — tangkap `observedAt` **sebelum** panggilan WAHA yang lambat (2004ms):
```ts
const observedAt = new Date(); // WAJIB sebelum menjalankan GET WAHA
const res = await fn.call(client);
```
dan di `applyFavoritesList` (`:550-556`) tambahkan `observedAt,`. Pada penanganan hasil `:558-566`,
perlakukan `stale` karena superseded sebagai sukses informatif (state lokal sudah lebih baru):
```ts
if (applyRes.status === 'stale' && applyRes.reason === 'superseded_by_newer_write') {
  return { status: 'ok', count: applyRes.stored, reason: 'superseded_by_newer_write' };
}
```
(Eksisting `stale`/`ignored` lain tetap `unavailable`.)

#### 1.2 Status `noop` + tidak memajukan cursor + hitungan gagal proyeksi
File: `src/services/whatsapp-favorites.service.ts`.

(a) Tambah parameter opsional `touchCursor?: boolean` pada `persistFavoritesSnapshot` `:99-132`;
bila `touchCursor === false`, lewati `tx.whatsappFavoriteSync.upsert` (`:122-131`).

(b) Di `applyFavoritesListLocked`, setelah guard (c) dan setelah `resolveTargets`/label lookup,
baca ID tersimpan (letakkan sebelum blok `// Simpan source of truth atomik` `:283`):
```ts
const storedRows = await (prisma as any).whatsappFavorite.findMany({
  where: { tenant_id: tenantId },
  orderBy: { position: 'asc' },
  select: { jid: true },
}) || [];
const storedIds = (storedRows as any[])
  .map((r) => normalizeFavoriteJid(r?.jid))
  .filter((v): v is string => typeof v === 'string' && v.length > 0);
const sameSource =
  storedIds.length === normalizedIds.length &&
  storedIds.every((jid, i) => jid === normalizedIds[i]);
```
Setelah `toAdd`/`toRemove` dihitung (`:297-304`), sebelum transaksi:
```ts
if (sameSource && toAdd.length === 0 && toRemove.length === 0) {
  console.log(
    `[FAVORITES SYNC] tenant=${tenantId} source=${source} status=noop stored=${normalizedIds.length} projected=+0/-0 unresolved=${unresolved} rejected=${args.rejected}`
  );
  return { status: 'noop', stored: normalizedIds.length, projected: 0, unresolved };
}
```
Dan transaksi snapshot hanya dijalankan bila `!sameSource`:
```ts
if (!sameSource) {
  await prisma.$transaction(async (tx) => {
    await persistFavoritesSnapshot(tx as unknown as FavoritesSnapshotTx, {
      tenantId, normalizedIds, eventTs, eventId, now, touchCursor: true,
    });
  });
}
```
(Ketika `sameSource` tapi ada drift proyeksi: proyeksi tetap diperbaiki di bawah, `last_event_at` TIDAK disentuh → cursor tidak maju untuk no-op.)

(c) Hitungan gagal proyeksi: tambah `let projectionFailed = 0;` sebelum loop `:306`; di kedua `catch`
(`:316-318` dan `:331-333`) tambahkan `projectionFailed += 1;`. Sebelum return sukses `:336-340`:
```ts
if (projectionFailed > 0) {
  console.warn(`[FAVORITES SYNC] tenant=${tenantId} source=${source} status=partial stored=${normalizedIds.length} projected=${projected} projectionFailed=${projectionFailed} reason=projection_partial`);
  return { status: 'partial', stored: normalizedIds.length, projected: projected, unresolved, projectionFailed, reason: 'projection_partial' };
}
```
(Log status normal juga tambahkan `projectionFailed=0` opsional; jangan ubah format kunci yang di-grep test lama.)

#### 1.3 Path `already` tidak memajukan cursor & tidak memicu audit/SSE
File: `src/routes/admin/favorites.subroute.ts`.
- Bungkus publish SSE (`:71-80`) dan audit (`:82-94`) dengan syarat hasil bukan no-op:
```ts
const isNoop = result.status === 'already';
if (!isNoop) {
  try { /* publish SSE favorites.updated seperti existing :71-80 */ } catch (err) { logBestEffortError(...); }
  try { /* audit FAVORITES_TOGGLE seperti existing :82-94 */ } catch (err) { logBestEffortError(...); }
}
```
- Response `:96-101` tetap sama (200 + `wahaSync:'already'`), FE sudah menampilkan toast info.

#### 1.4 Test adversarial (WAJIB, bukan happy path)
File `tests/unit/whatsapp-favorites-service.test.ts` — tambah kasus (ikuti pola mock existing `:1-91`;
ingat `findMany` tambahan di 1.2(b) → selalu beri fallback `|| []` di kode dan gunakan `mockResolvedValue`):
1. `eventTs === last_event_at` → `status:'stale'`, `reason:'event_not_newer'`, transaksi tidak dipanggil.
2. `eventTs < last_event_at` → tetap stale (regresi).
3. `eventTs > last_event_at` → applied (kontrol positif).
4. Boot reconcile race: `last_event_at = 02:59:37.9`, `observedAt = 02:59:35.4`, rawList `[]` →
   `status:'stale'`, `reason:'superseded_by_newer_write'`, `$transaction` tidak dipanggil, `createMany` tidak dipanggil (state tidak dikosongkan).
5. Reconcile dengan `observedAt > last_event_at` → applied normal.
6. `reconcileFromWaha` meneruskan `observedAt` yang diambil sebelum `getFavoriteChatIds` selesai
   (mock `getFavoriteChatIds` = promise tertunda; set `last_event_at` di tengah; resolve kosong → hasil `ok` dengan `reason:'superseded_by_newer_write'` dan tidak ada write).
7. No-op identik: stored = desired, proyeksi sudah sama → `status:'noop'`, `txFavDeleteMany`/`createMany`/
   `txSyncUpsert` tidak dipanggil, `applyLabelAssociationRowChange` tidak dipanggil.
8. No-op sumber sama tapi drift proyeksi (mis. customer c1 seharusnya punya Favorites belum ada) →
   proyeksi diperbaiki (`applyLabelAssociationRowChange` dipanggil), `txSyncUpsert` **tidak** dipanggil.
9. Proyeksi gagal (satu `applyLabelAssociationRowChange` reject) → `status:'partial'`,
   `projectionFailed: 1`, `reason:'projection_partial'`, snapshot tetap tersimpan.
10. Flag OFF (tenant mock `sync_favorites_to_whatsapp:false`) + webhook apply list → tetap `applied`
    (inbound tidak tergantung flag); tidak ada panggilan `tenant.findUnique` di jalur apply.
11. `setFavoriteForConversation` already → `status:'already'`; tambahkan assert `txSyncUpsert` tidak dipanggil
    pada kasus tanpa drift (modifikasi kasus `:627-644` agar eksplisit).

File `tests/integration/favorites-admin.test.ts`:
- Ubah kasus `:158-184` ("already") menjadi: `auditSpy` **tidak** dipanggil dan SSE **tidak** dipublish
  (ganti ekspektasi lama `favPublish.length === 1` → `0`, tambah spy audit belum dipanggil).
- Pastikan kasus `ok` `:121-156` tetap lulus (audit + SSE tetap ada).

File `tests/integration/webhook-favorites.test.ts`:
- Tambah kasus `applyFavoritesList` mengembalikan `noop` → SSE tidak dipublish (service status `noop`).

Verifikasi fase 1:
```powershell
npm run typecheck
npx vitest run tests/unit/whatsapp-favorites-service.test.ts tests/integration/webhook-favorites.test.ts tests/integration/favorites-admin.test.ts tests/unit/favorites-list.test.ts tests/unit/waha-favorites-client.test.ts
npm run build
npm run check:reuse
npm run check:architecture
npm run check:silent-catch
```
Acceptance:
- Semua test di atas lulus; tidak ada failure baru.
- `typecheck`/`build`/`check:silent-catch` exit 0.
- `check:reuse` tetap **persis 2** pelanggaran pre-existing (nama file sama dengan baseline; bila bertambah → perbaiki kode fase ini, jangan sentuh file luar scope).
- `check:architecture` tetap hanya 1 pelanggaran pre-existing `reservation-dispatch-payment-proof.subroute.ts`.
- Bila ada failure yang diklaim pre-existing: buktikan via revert hunk fase ini (ke patch backup) lalu jalankan test yang sama; catat.

Rollback fase 1: reverse hunk 1.1–1.4 (patch backup diambil sebelum fase). Tidak ada migrasi/DB schema.

---

### FASE 2 — Kontrak kanonis pemilihan reservasi aktif (poin 3)

Tujuan: satu kontrak domain yang paritas antara backend (`src/domain/reservation-status.ts`) dan
dashboard (`reservationStatus.ts`), termasuk aturan baru keputusan user: pending `booking_date` NULL/NaN
kedaluwarsa setelah `PENDING_UNSCHEDULED_TTL_MS = 7 hari` sejak `created_at`.
Blast radius: `src/domain/reservation-status.ts`, `src/services/live-chat.serializer.ts`,
`tests/unit/reservation-status*.test.ts` (cari nama test existing domain), 
`packages/admin-dashboard/src/utils/reservationStatus.ts`,
`packages/admin-dashboard/src/utils/reservationOwnership.ts`, `tests/unit/reservation-ownership.test.ts`.

#### 2.0 Backend domain: TTL pending tanpa `booking_date`
File: `src/domain/reservation-status.ts`.
- Tambah konstanta `PENDING_UNSCHEDULED_TTL_MS = 7 * 24 * 60 * 60 * 1000;` (7 hari; terdokumentasi
  sebagai keputusan user 2026-12-29, ganti angka hanya lewat keputusan baru).
- Extend/overload `isTreatmentWithinActiveWindow` (atau tambah helper `isPendingWithinActiveWindow`)
  agar menerima `createdAt` opsional:
  - booking_date null/NaN → aktif hanya bila `createdAt` ada valid dan `createdAt >= now - PENDING_UNSCHEDULED_TTL_MS`;
  - bila `createdAt` juga null/NaN → anggap TIDAK aktif untuk pending tak berjadwal (fail-safe: data
    tanpa waktu sama sekali tidak ditampilkan sebagai pending aktif);
  - booking_date valid → tetap jendela 2 jam seperti sekarang.
- Perbarui pemakai backend (verifikasi semua dengan grep): `src/services/live-chat.serializer.ts`
  `:143-149` & `:223-233` — teruskan `r.created_at` ke helper; cek pemakai lain `isTreatmentWithinActiveWindow`
  di grep agar tidak ada kontrak ganda/kompilasi rusak.
- Tambah unit test backend (file test domain existing) untuk: pending null booking_date created 8 hari
  lalu → tidak aktif; dibuat 1 hari lalu → aktif; created_at null → tidak aktif; pending ber-jadwal
  lampau >2 jam → tidak aktif (regresi); hold/confirmed tidak berubah.

#### 2.1 Tambah fungsi domain di `packages/admin-dashboard/src/utils/reservationStatus.ts`
Setelah `:28` tambahkan:
```ts
/** Jendela aktif treatment (ms) — paritas dengan src/domain/reservation-status.ts ACTIVE_TREATMENT_WINDOW_MS. */
export const ACTIVE_TREATMENT_WINDOW_MS = 2 * 60 * 60 * 1000;
export const ACTIVE_HOLD_WINDOW_MS = ACTIVE_TREATMENT_WINDOW_MS;
export const PENDING_UNSCHEDULED_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Paritas `isTreatmentWithinActiveWindow` backend:
 * - booking_date valid → aktif bila >= now - 2 jam;
 * - booking_date null/NaN → (pending tak berjadwal) aktif hanya bila created_at >= now - 7 hari;
 *   created_at null/NaN → tidak aktif (fail-safe).
 */
export function isTreatmentWithinActiveWindow(
  bookingDate: Date | string | number | null | undefined,
  nowMs: number = Date.now(),
  createdAt?: Date | string | number | null
): boolean {
  if (bookingDate === null || bookingDate === undefined) {
    return isUnscheduledPendingFresh(createdAt, nowMs);
  }
  const t = new Date(bookingDate).getTime();
  if (Number.isNaN(t)) return isUnscheduledPendingFresh(createdAt, nowMs);
  return t >= nowMs - ACTIVE_TREATMENT_WINDOW_MS;
}

export function isUnscheduledPendingFresh(
  createdAt: Date | string | number | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (createdAt === null || createdAt === undefined) return false;
  const t = new Date(createdAt).getTime();
  if (Number.isNaN(t)) return false;
  return t >= nowMs - PENDING_UNSCHEDULED_TTL_MS;
}

/** Paritas `isHoldActive` backend. */
export function isHoldActive(
  bookingDate: Date | string | number | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!bookingDate) return false;
  const t = new Date(bookingDate).getTime();
  if (Number.isNaN(t)) return false;
  return t >= nowMs - ACTIVE_HOLD_WINDOW_MS;
}
```

#### 2.2 `packages/admin-dashboard/src/utils/reservationOwnership.ts`
- Import `isConfirmedFamilyStatus, isTreatmentWithinActiveWindow, isHoldActive` dari `./reservationStatus`
  (ganti import baris `:5`); hapus konstanta lokal `HOLD_STALE_TOLERANCE_MS` `:7` dan variabel
  `startOfToday` `:40-41` (tidak dipakai lagi).
- Ganti blok `:43-53` menjadi:
```ts
const activeHold = owned.find((r) => {
  if (!r || r.status !== 'hold') return false;
  return isHoldActive(r.booking_date, nowMs);
}) || null;
const activeConfirmed = owned.find((r) => {
  if (!r || !isConfirmedFamilyStatus(r.status)) return false;
  return isTreatmentWithinActiveWindow(r.booking_date, nowMs);
}) || null;
const activePending = owned.find((r) => {
  if (!r || r.status !== 'pending') return false;
  return isTreatmentWithinActiveWindow(r.booking_date, nowMs, r.created_at);
}) || null;
```
Catatan urutan: array `reservations` backend orderBy `created_at desc`; `find` mengambil yang pertama
dalam jendela aktif (bukan yang pertama asal pending). Pending basi (booking_date lewat > 2 jam) gugur →
kartu PENDING/BUKTI TRANSFER untuk `fff49bbc` (2026-08-30) hilang. Pending `booking_date: null` tetap aktif
(paritas backend; lihat Keputusan #4).

#### 2.3 `useLiveChatReservations.ts` (komentar/konsistensi saja)
File `packages/admin-dashboard/src/hooks/useLiveChatReservations.ts`:
- `:566-569` tidak perlu ubah perilaku; perbaiki komentar `:571` agar sesuai urutan nyata
  (`confirmed || pending || hold`) atau biarkan — usulan: ubah komentar saja agar tidak menyesatkan.
- Tidak ada perubahan lain (fallback payload chat sudah difilter backend).

#### 2.4 Test adversarial (frontend pure util diuji di root vitest, offline)
File `tests/unit/reservation-ownership.test.ts` — tambah `describe` baru (pakai `NOW = 2026-11-18T03:00:00Z`):
1. Pending lampau (booking_date `2026-08-30T07:30:00Z`) → `activePending === null`, `hasPendingBooking === false`.
   *Ini reproduksi langsung kasus ivan.*
2. Pending `booking_date: null` + `created_at` ≤7 hari → `activePending` terisi; `created_at` >7 hari (mis. 2026-08-22) → gugur; `created_at` null → gugur (fail-safe).
3. Pending 1 jam lalu (`NOW - 1h`) → aktif; pending 3 jam lalu (`NOW - 3h`) → gugur.
4. Pending masa depan (`now + 2 hari`) → aktif.
5. Confirmed hari ini 3 jam lalu → gugur (paritas backend 2 jam); confirmed 1 jam lalu → aktif.
6. Hold `booking_date: null` → tidak aktif (`isHoldActive` false).
7. Regresi: semua test existing `:14-126` tetap lulus tanpa diubah.
8. Pastikan tidak ada ketergantungan zona waktu: booking_date string dengan offset `+07:00` dan `Z`
   menghasilkan keputusan sama pada `NOW` yang sama (uji paritas WIB/UTC).

Verifikasi fase 2:
```powershell
npm run typecheck
npx vitest run tests/unit/reservation-ownership.test.ts tests/unit/livechat-payload-completeness.test.ts tests/unit/live-chat-enroute-status.test.ts
Push-Location packages/admin-dashboard; npm run build; Pop-Location
```
Acceptance: test baru + lama lulus; dashboard build exit 0; tidak ada `any` baru di util; `check:reuse`
tidak menambah pelanggaran (verified via `npm run check:reuse`).

Rollback fase 2: reverse hunk 2.1–2.4 (patch backup).

---

### FASE 3 — UI: hilangkan heart redundan + sembunyikan Favorites dari label pasien (poin 1 & 5)

Tujuan: satu helper presentasi kanonis di `labelUtils.ts`; Favorites tidak dirender sebagai label pasien
(chip/picker/daftar), tetapi tetap tersedia sebagai ikon hati aksi di header + ikon di ThreadList.
Blast radius: `packages/admin-dashboard/src/components/livechat/labelUtils.ts`,
`.../hooks/useLiveChatBotAndLabels.ts`, `.../LiveChatMessagePane.tsx` (baris label saja),
`.../CustomerDetailPanel.tsx`, `.../components/common/CustomerProfilePanel.tsx`,
`.../pages/tenant/CustomerLabels.tsx` (keputusan user #3: tidak boleh ada tampilan label Favorites yang
redundan dengan ikon hati, termasuk halaman manajemen label), test baru `tests/unit/favorites-label-presentation.test.ts`.

#### 3.1 Helper presentasi di `packages/admin-dashboard/src/components/livechat/labelUtils.ts`
Setelah `:12` tambahkan:
```ts
/** Label yang dikelola sistem lewat ikon Favorit — jangan tampil di daftar/pilihan label pasien. */
export function isSystemManagedFavoriteLabel(label: { name?: unknown } | null | undefined): boolean {
  return isFavoritesLabelName(label?.name);
}

/** Filter daftar label pasien/picker: buang label Favorites (dan entri null). */
export function filterPatientLabels<T extends { name?: unknown }>(labels: T[] | null | undefined): T[] {
  if (!Array.isArray(labels)) return [];
  return labels.filter((l) => !!l && !isSystemManagedFavoriteLabel(l));
}
```
(Catatan: `labelUtils.ts` adalah modul daun tanpa import; aman dipakai di test root vitest.)

#### 3.2 Saring sekali di sumber daftar picker
File `packages/admin-dashboard/src/hooks/useLiveChatBotAndLabels.ts`:
- Import `filterPatientLabels` dari `../components/livechat/labelUtils`.
- Baris `:128-136`: setelah respons sukses, ganti `setAllLabels(res.data)` / `setAllLabels(res)` menjadi
  `setAllLabels(filterPatientLabels(res.data))` / `setAllLabels(filterPatientLabels(res))`.
  → otomatis menyaring `LiveChatMessagePane` popover `+` dan kedua picker `LiveChatMessageContextMenu`
  (`:177`, `:328`) tanpa mengubah file context menu.
- Pastikan impor tidak melanggar cycle (labelUtils tidak impor apa pun).

#### 3.3 `LiveChatMessagePane.tsx` — hapus Heart dari baris chips label header chat (poin 1)
- Import `filterPatientLabels` (tambahkan pada baris `:50`: `import { filterPatientLabels, isFavoritesLabelName } from './labelUtils';`; jika `isFavoritesLabelName` tidak lagi dipakai di file ini, hapus dari import).
- Ganti blok `:614-638` menjadi (label lain tetap, chips tetap aksesibel):
```tsx
{(() => {
  const visibleLabels = filterPatientLabels(selectedChat.customerLabels || []);
  if (visibleLabels.length === 0) return null;
  return (
    <div className="flex items-center gap-1.5 flex-wrap pt-2 min-h-[28px]" aria-label="Label percakapan">
      {visibleLabels.map((lbl) => (
        <span
          key={lbl.id}
          className="w-2.5 h-2.5 rounded-full inline-block shrink-0 shadow-2xs cursor-help ring-1 ring-white"
          style={{ backgroundColor: lbl.color || 'rgb(var(--c-accent))' }}
          title={`Label: ${lbl.name}${lbl.description ? ` (${lbl.description})` : ''}`}
        />
      ))}
    </div>
  );
})()}
```
- Pastikan divider `:613` tetap.

#### 3.4 `CustomerDetailPanel.tsx` — sembunyikan Favorites dari bagian "Label Pasien" (poin 5)
- Import `filterPatientLabels` dari `./labelUtils` (ganti import `:24` bila `isFavoritesLabelName` tidak dipakai lagi di file ini; cek sisa pemakaian).
- Ganti blok `:134-155` menjadi:
```tsx
{(() => {
  const visibleLabels = filterPatientLabels(customerDetailData?.labels || []);
  if (visibleLabels.length === 0) {
    return <p className="text-ink-3 italic">Belum ada label kustom.</p>;
  }
  return visibleLabels.map((cl: any) => {
    const lbl = cl.label || cl;
    return (
      <span
        key={lbl.id}
        className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-bold text-white shadow-2xs"
        style={{ backgroundColor: lbl.color || 'rgb(var(--c-accent))' }}
        title={lbl.description ? `${lbl.name}: ${lbl.description}` : lbl.name}
      >
        {lbl.name}
      </span>
    );
  });
})()}
```
- Hapus `Heart` dari import bila sudah tidak dipakai di file (cek seluruh file sebelum hapus).

#### 3.5 `CustomerProfilePanel.tsx` — konsistensi
File `packages/admin-dashboard/src/components/common/CustomerProfilePanel.tsx`:
- Import `filterPatientLabels` dari `../livechat/labelUtils`; pada `:52` bungkus hasil map dengan filter:
```ts
const labels = filterPatientLabels((customer.labels || []).map((l: any) =>
  typeof l === 'string' ? { name: l } : { name: l.name, color: l.color }
));
```
- Teks label lain tetap tampil.

#### 3.6 ThreadList TIDAK diubah
`LiveChatThreadList.tsx:713-728` tetap menampilkan Heart untuk Favorites (satu-satunya indikator favorit di
daftar chat; user sebelumnya meminta label Favorites = ikon love merah di daftar).

#### 3.7 Test adversarial helper (root vitest, offline)
File baru `tests/unit/favorites-label-presentation.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { filterPatientLabels, isFavoritesLabelName } from '../../packages/admin-dashboard/src/components/livechat/labelUtils';
```
Kasus:
1. Nama `'Favorites'`, `'favorites'`, `'  FAVORITES  '`, `'\u200eFavorites\u200f'` → tersaring.
2. `'Favorit'`, `'Favorites 2'`, `'My Favorites'` → tidak tersaring (tidak over-match; label kustom user aman).
3. Label lain `Hold`, `Admin (CS)`, `Pending Payment`, `Repeat Order`, `New Customer` → dipertahankan urutan & objek aslinya.
4. Input `null`, `undefined`, `[]`, campuran entri `null` → hasil array aman tanpa throw.
5. `filterPatientLabels` tidak memutasi array input (assert panjang asli tidak berubah).
6. Label dengan property tambahan (`id`, `color`, `description`) utuh setelah filter (referensi objek sama).

#### 3.8 Halaman manajemen label (`CustomerLabels.tsx`) — sembunyikan Favorites
Keputusan user #3: "intinya saya tidak ingin ada redundan" → label Favorites tidak ditampilkan sebagai
baris label yang bisa dikelola manual di halaman manajemen label (`src/pages/tenant/CustomerLabels.tsx`
~:247-305). Filter daftar label yang dirender dengan `filterPatientLabels` (jangan ubah API backend,
jangan hapus label internal dari DB). Pastikan state/edit/hapus tidak error bila label Favorites
tersembunyi; bila ada penghitung jumlah label, hitung dari daftar yang sudah difilter. Verifikasi tidak
ada referensi `Favorites` tersisa yang dirender di komponen ini.

Verifikasi fase 3:
```powershell
npm run typecheck
npx vitest run tests/unit/favorites-label-presentation.test.ts
Push-Location packages/admin-dashboard
npm run build
npm run check:ui-reuse
npm run check:design
Pop-Location
```
Acceptance: test lulus; build dashboard exit 0; `check:ui-reuse` 0 pelanggaran; `check:design` tidak
menambah hex hardcode (tetap 303/275, tidak ada violation baru); tidak ada `window.confirm/alert` baru.

Rollback fase 3: reverse hunk 3.1–3.7 (patch backup). ThreadList tidak disentuh.

---

### FASE 4 — UI: header aksi → hamburger overflow (poin 2)

Tujuan: tombol aksi header inline hanya di layar cukup lebar; di bawah itu semua aksi pindah ke menu
hamburger yang rapi (tanpa `flex-wrap` tumpang tindih), tap target ≥44px, bisa dioperasikan keyboard.
Blast radius: `packages/admin-dashboard/src/components/livechat/LiveChatMessagePane.tsx` saja.

#### 4.1 Keputusan breakpoint
Pakai breakpoint Tailwind **`2xl` (≥1536px)** untuk mode inline (`hidden 2xl:flex`), hamburger `2xl:hidden`.
Alasan terverifikasi: ThreadList 320–360px (`LiveChatThreadList.tsx:178`) + rail sidebar 44px + panel
sidebar kanan + padding → di bawah 1536px pane bisa < 600px sehingga tombol inline (7 tombol ≥44px)
tetap berisiko bertabrakan. Lihat Keputusan #2 (bisa diubah user ke `xl` bila mau lebih sering inline).

#### 4.2 State + tutup menu (di dalam komponen `LiveChatMessagePane`)
- Import ikon `Menu` dari `lucide-react` (tambahkan di daftar import `:3-39`, ikon sudah ada di library).
- Saat ini file hanya `import React, { useState, useRef } from 'react';` (`:1`) → ubah jadi
  `import React, { useEffect, useRef, useState } from 'react';`.
- Setelah state `isBannerCollapsed` (`:325`) tambahkan:
```tsx
const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
const headerMenuRef = useRef<HTMLDivElement>(null);
const headerMenuBtnRef = useRef<HTMLButtonElement>(null);
const headerMenuPanelRef = useRef<HTMLDivElement>(null);

useEffect(() => {
  if (!headerMenuOpen) return;
  const onDocMouseDown = (e: MouseEvent) => {
    if (headerMenuRef.current && !headerMenuRef.current.contains(e.target as Node)) {
      setHeaderMenuOpen(false);
    }
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      setHeaderMenuOpen(false);
      headerMenuBtnRef.current?.focus();
    }
  };
  document.addEventListener('mousedown', onDocMouseDown);
  document.addEventListener('keydown', onKeyDown);
  setTimeout(() => {
    const first = headerMenuPanelRef.current?.querySelector<HTMLElement>('[role="menuitem"]');
    first?.focus();
  }, 0);
  return () => {
    document.removeEventListener('mousedown', onDocMouseDown);
    document.removeEventListener('keydown', onKeyDown);
  };
}, [headerMenuOpen]);
```
- Tutup menu saat chat terpilih berganti: tambahkan `useEffect(() => { setHeaderMenuOpen(false); }, [selectedChat?.conversationId]);`.

#### 4.3 Pecah render aksi menjadi fungsi render bersama (hindari duplikasi JSX)
Di dalam komponen, sebelum `return`, buat helper yang mengembalikan array aksi yang sama untuk inline &
menu. Karena tombol inline dan item menu punya style berbeda, buat dua renderer tipis yang mem-parent
handler yang sama:
```tsx
const headerActions = (itemClass: string) => (/* fragmen tombol */);
```
Lebih sederhana & aman untuk executor (tanpa refactor besar): definisikan objek aksi:
```tsx
const isSharelocNeeded = getSharelocCardStatus(selectedChat).needed;   // sebelum return
const sharelocStatus = getSharelocCardStatus(selectedChat);           // pakai nilai yang sudah ada
const showRadarBtn = !!dispatchTrip && !dispatchTrip.arrivedAt &&
  !['completed','cancelled','rejected'].includes(String(dispatchTrip.status || ''));
```
Lalu render daftar item menu memakai handler yang sudah ada:
- Pin: `onClick={() => { handleTogglePin(selectedChat); setHeaderMenuOpen(false); }}`, label
  `selectedChat.isPinned ? 'Lepas Sematan' : 'Sematkan'`, `aria-pressed={!!selectedChat.isPinned}`.
- Favorit: `onClick={() => { handleToggleFavorite(selectedChat); setHeaderMenuOpen(false); }}`,
  `disabled={favoritePendingId === selectedChat.conversationId}`, label `selectedChat.isFavorite ? 'Hapus Favorit' : 'Favoritkan'`.
- Radar OTW (bila `showRadarBtn`): `onClick={() => { setDispatchDrawerOpen(true); setHeaderMenuOpen(false); }}`.
- Minta Shareloc (bila `sharelocStatus.needed`): handler identik dengan blok `:493-505` (pindahkan handler
  ke variabel `handleRequestShareloc` agar tidak duplikat kode; tombol inline & menu memanggil variabel sama).
- Cari dalam chat: handler identik `:516-520` (pindahkan ke `toggleInChatSearch`); item menu jangan menutup
  otomatis? tutup menu lalu buka search: `setHeaderMenuOpen(false); toggleInChatSearch();`.
- Ambil Alih / Kembalikan ke Bot: handler sama dengan `:527-547` (`handleRelease` / `handleTakeover`), label
  sesuai `selectedChat.isHumanHandling`.
- Label pasien: **tidak** memakai popover `labelPopoverRef` di dalam menu; render daftar `allLabels`
  secara inline di dalam panel menu memakai handler `handleToggleLabel(selectedChat.customerId, lbl)`
  (sama seperti `:582-603`). Ekstrak daftar label ke variabel `renderLabelOptions()` (dipakai di popover
  desktop `:561-608` dan di menu) agar tidak copy-paste (Mandat Anti-Spaghetti).

#### 4.4 Markup header (ganti `:455-610`)
- Container `:456` ganti `flex-wrap` → `flex-nowrap`:
```tsx
<div className="shrink min-w-0 flex items-center gap-1 sm:gap-1.5 flex-nowrap justify-end">
```
- Bungkus semua tombol aksi existing (`:457-609`) dalam wrapper inline:
```tsx
<div className="hidden 2xl:flex items-center gap-1 sm:gap-1.5">
  {/* tombol Pin, Favorit, Radar, Shareloc, Cari, Takeover, Label popover yang sudah ada */}
</div>
```
  (Label popover `relative ... ref={labelPopoverRef}` tetap di dalam wrapper inline.)
- Tambahkan hamburger setelah wrapper inline (di dalam container `:456`):
```tsx
<div className="relative 2xl:hidden" ref={headerMenuRef}>
  <button
    ref={headerMenuBtnRef}
    type="button"
    onClick={() => setHeaderMenuOpen((v) => !v)}
    aria-haspopup="menu"
    aria-expanded={headerMenuOpen}
    aria-controls="livechat-header-menu"
    aria-label="Aksi percakapan"
    title="Aksi percakapan"
    className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-xl border bg-white dark:bg-fill-2 border-divider dark:border-strong text-ink-2 hover:text-ink hover:bg-fill-1 dark:hover:bg-strong transition shadow-2xs active:scale-95 cursor-pointer"
  >
    <Menu size={18} />
  </button>
  {headerMenuOpen && (
    <div
      id="livechat-header-menu"
      ref={headerMenuPanelRef}
      role="menu"
      aria-label="Aksi percakapan"
      className="absolute right-0 top-full mt-1 z-40 w-64 max-w-[calc(100vw-1.5rem)] bg-surface border border-divider rounded-xl shadow-lg p-1.5 space-y-0.5 max-h-[70dvh] overflow-y-auto overscroll-contain"
    >
      {/* item role="menuitem" type="button" min-h-[44px] w-full text-left px-2.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 hover:bg-fill-1 focus:bg-fill-1 focus:outline-none */}
      {/* urutan: Pin, Favorit, [Radar OTW], [Minta Shareloc], Cari dalam chat, Ambil Alih/Kembalikan ke Bot, lalu divider + heading "LABEL PASIEN" + renderLabelOptions() */}
    </div>
  )}
</div>
```
- Semua item menu: `type="button" role="menuitem" className="w-full min-h-[44px] text-left px-2.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 hover:bg-fill-1 focus:bg-fill-1 focus:outline-none disabled:opacity-50"`.
- Jangan memakai hex baru: hanya kelas/token yang sudah ada (`bg-surface`, `border-divider`, `text-ink-2`, `fill-1`, dst).
- Jangan memakai `window.confirm`/`alert` (semua konfirmasi sudah lewat `useUiFeedback`).

#### 4.5 Verifikasi manual (user, setelah build + hard refresh)
1. Buka `/admin/livechat`, pilih chat ivan.
2. Lebar ≥1536px: ikon Pin/Favorit/Search/Takeover/+ tampil inline seperti sebelumnya.
3. Perkecil ≤1280px dan ≤1024px (dan lebar terkecil ±320px): yang tampil hanya tombol hamburger (44px);
   header nama customer tetap ter-truncate; tidak ada tombol tumpang tindih (cek visual).
4. Buka hamburger: semua aksi yang sebelumnya ada tersedia, termasuk daftar label (Favorites TIDAK muncul
   di daftar label), tap target ≥44px.
5. Keyboard: Tab ke hamburger → Enter/Space buka → fokus masuk item pertama → Esc tutup & fokus kembali
   ke tombol hamburger.
6. Klik di luar menu → menu tertutup.

Verifikasi otomatis fase 4:
```powershell
npm run typecheck
Push-Location packages/admin-dashboard
npm run build
npm run check:ui-reuse
npm run check:design
Pop-Location
npm run check:silent-catch
```
Acceptance: build & typecheck exit 0; `check:ui-reuse` 0 pelanggaran (tidak ada komponen/file baru di
`components/ui|common`); `check:design` hex hardcode tetap 303/275 tanpa violation baru; `check:silent-catch`
0 baru; `LiveChatMessagePane.tsx` tidak memakai `window.confirm/alert`.

Rollback fase 4: reverse hunk 4.1–4.4 (patch backup). Karena bertumpuk dengan Fase 3 di file yang sama,
backup Fase 4 diambil setelah Fase 3 selesai & terverifikasi.

---

### FASE 5 — Dokumentasi + gate akhir

File:
- `docs/KNOWN_ISSUES.md` — entri baru (di atas #414, ikuti format existing):
  - UI LiveChat header: Favorites tidak lagi tampil sebagai chip/label pasien (dikelola via ikon hati);
    header aksi pakai hamburger `< 2xl`; hazard: breakpoint viewport (bukan container query) → catat.
  - Reservasi aktif: frontend `reservationOwnership.ts` kini paritas penuh dengan
    `src/domain/reservation-status.ts` (pending & confirmed pakai jendela 2 jam; pending tanpa
    booking_date tetap aktif); data pending lama dari DB tidak dihapus/diubah (keputusan operasional CS).
  - Favorites sync: guard `<=` event, `observedAt` anti-race snapshot, status `noop` (cursor tidak maju,
    tanpa audit/SSE), projection failure → `partial` + `projectionFailed`; open item: flag inbound vs
    outbound (lihat keputusan), proyeksi masih di luar transaksi snapshot (didokumentasikan), UI belum
    menampilkan resolusi JID tak terpetakan.
- `docs/FEATURE_INVENTORY.md` — perbarui baris fitur Favorites/UI LiveChat (komponen existing
  diperluas: `LiveChatMessagePane`, `useLiveChatBotAndLabels`, `CustomerDetailPanel`, `labelUtils`,
  `reservationOwnership`; tidak ada endpoint/halaman baru) + kronologi 2026-12-29.
- `CHANGELOG.md` — entri `[Unreleased]` 2026-12-29: 5 perbaikan + hasil test, status lokal belum deploy.
- Jangan mengubah plan lama; cukup tambah catatan silang bila perlu.

Perintah gate akhir:
```powershell
npm run typecheck
npm run build
npx vitest run tests/unit/whatsapp-favorites-service.test.ts tests/integration/webhook-favorites.test.ts tests/integration/favorites-admin.test.ts tests/unit/reservation-ownership.test.ts tests/unit/favorites-label-presentation.test.ts tests/unit/livechat-payload-completeness.test.ts tests/unit/live-chat-enroute-status.test.ts tests/unit/favorites-list.test.ts tests/unit/waha-favorites-client.test.ts
npm run check:reuse
npm run check:architecture
npm run check:silent-catch
Push-Location packages/admin-dashboard
npm run build
npm run check:ui-reuse
npm run check:design
Pop-Location
```
Acceptance akhir:
- Semua perintah target exit 0, KECUALI tiga gate pre-existing: `check:reuse` (2 pelanggaran lama),
  `check:architecture` (1 pelanggaran lama `reservation-dispatch-payment-proof.subroute.ts`),
  `check:design` (hex 303/275). Wajib dibuktikan TIDAK bertambah dibanding baseline Fase 0 (diff daftar
  pelanggaran harus kosong; bila ada file baru muncul → itu regresi, perbaiki).
- Working tree tidak berisi file di luar daftar "File yang disentuh".
- `.env` tidak berubah; tidak ada dependency baru di `package.json`/`packages/admin-dashboard/package.json`.
- Laporkan ke user: perlu hard-refresh Ctrl+F5 karena `packages/admin-dashboard/dist` di-rebuild.

Rollback fase 5: revert hunk dokumen (tidak memengaruhi kode).

---

## 4. Daftar file yang disentuh (semua fase)

Backend:
- `src/services/whatsapp-favorites.service.ts`
- `src/routes/admin/favorites.subroute.ts`
- `tests/unit/whatsapp-favorites-service.test.ts`
- `tests/integration/favorites-admin.test.ts`
- `tests/integration/webhook-favorites.test.ts`

Dashboard:
- `packages/admin-dashboard/src/utils/reservationStatus.ts`
- `packages/admin-dashboard/src/utils/reservationOwnership.ts`
- `packages/admin-dashboard/src/hooks/useLiveChatReservations.ts` (komentar saja, opsional)
- `packages/admin-dashboard/src/components/livechat/labelUtils.ts`
- `packages/admin-dashboard/src/hooks/useLiveChatBotAndLabels.ts`
- `packages/admin-dashboard/src/components/livechat/LiveChatMessagePane.tsx`
- `packages/admin-dashboard/src/components/livechat/CustomerDetailPanel.tsx`
- `packages/admin-dashboard/src/components/common/CustomerProfilePanel.tsx`

Test baru:
- `tests/unit/favorites-label-presentation.test.ts`
- (perluasan) `tests/unit/reservation-ownership.test.ts`

Dokumen:
- `docs/KNOWN_ISSUES.md`, `docs/FEATURE_INVENTORY.md`, `CHANGELOG.md`

Tidak disentuh: `src/services/ingress/favorites-event.service.ts` (kecuali hasil Keputusan #1 berbeda),
`src/app.ts` (boot reconcile sudah memanggil `reconcileFromWaha`; perbaikan race di service),
`LiveChatThreadList.tsx`, `LiveChatMessageContextMenu.tsx` (tersaring otomatis via `allLabels`),
`CustomerLabels.tsx`, `prisma/schema.prisma`, `.env`, file `reservation-dispatch-payment-proof.subroute.ts`
(pre-existing fail, di luar scope).

---

## 5. Risks & rollback

| Risiko | Mitigasi |
|--------|----------|
| Working tree kotor, rollback `git checkout` menghapus kerja Fase 0–6A | Wajib backup patch per fase; rollback hanya reverse patch fase; dilarang `git checkout --` |
| Guard `<=` event menolak event sah di ms yang sama | Event webhook WAHA punya timestamp unik per event; duplikat ms sama = echo/idempoten; snapshot pakai `<` agar tulis admin beruntun tidak tertolak |
| `observedAt` terlalu dini/terlambat | Diambil tepat sebelum HTTP WAHA; bila event masuk setelah snapshot dibaca, event menang (last_event_at > observedAt) — benar secara kausal |
| No-op detection dengan `findMany` tambahan merusak test mock berurutan | Kode pakai `|| []`; test yang memakai `mockResolvedValueOnce` berurutan perlu ditambah `mockResolvedValue` fallback (audit semua test di Fase 1.4) |
| `noop` tidak dipublikasikan SSE → UI tidak refresh | No-op berarti state tidak berubah; UI sudah punya state (isFavorite) yang sama; tidak perlu refresh |
| Pending `booking_date: null` lama tetap tampil (2 baris 2026-08-22) | Paritas backend disengaja; didokumentasikan + Keputusan #4 |
| Breakpoint `2xl` membuat hamburger muncul di laptop 1366–1440px | Sesuai permintaan "pindah ke hamburger saat bertabrakan"; Keputusan #2 bisa ubah ke `xl` |
| Proyeksi `customer_labels` masih di luar tx snapshot | Dibatasi: kegagalan kini terdeteksi (`projectionFailed`), status `partial`, log; retry via sync/manual; tidak ada migrasi |
| Test lama `favorites-admin` mengharapkan SSE untuk `already` | Test diubah secara sengaja (perilaku baru); catat di laporan |
| Hex hardcode baru di UI | Hanya kelas/token existing; verifikasi `npm run check:design` tidak menambah violation |
| `check:reuse`/`check:architecture` pre-existing FAIL disangka regresi | Baseline Fase 0 + diff daftar pelanggaran; revert-and-rerun hanya untuk file yang kita sentuh |

Rollback total: reverse patch Fase 5 → 4 → 3 → 2 → 1 (urutan terbalik), rebuild dashboard, hard refresh.
Tidak ada perubahan DB/schema sehingga tidak ada rollback data.

---

## 6. Keputusan yang Diminta (butuh jawaban user sebelum/ketika eksekusi)

1. **Semantik flag `sync_favorites_to_whatsapp` (inbound vs outbound)** — kode sekarang: flag hanya
   menggerbang outbound (`setFavoriteForConversation`, `:367-378`), inbound (webhook `favorites-event.service.ts`,
   boot reconcile, `applyFavoritesList`) selalu berjalan untuk tenant WAHA. Plan lama
   (`plans/2026-12-28-favorites-two-way-ui-plan.md:733,841`; `...-sync-via-overlay-plan.md:729,788`) dan teks
   Settings menetapkan inbound always-on, flag = outbound fail-closed. **Rekomendasi (default): pertahankan desain ini**
   (tidak ada perubahan kode; hanya tambah komentar + test regresi yang mengunci perilaku).
   Alternatif bila user mau: tambah flag baru `favorite_inbound_sync_enabled` (default ON agar kompatibel) —
   butuh migrasi, jadi TIDAK dilakukan tanpa persetujuan eksplisit.
2. **Breakpoint hamburger header chat** — rekomendasi `2xl` (≥1536px inline, <1536px hamburger) agar dijamin
   tidak tumpang tindih dengan ThreadList 320–360px + sidebar kanan. Alternatif: `xl` (≥1280px) bila user
   lebih sering ingin tombol inline dan menerima risiko sempit saat sidebar kanan terbuka.
3. **Halaman manajemen label (`/admin/customers?tab=labels`)** — **KEPUTUSAN USER 2026-12-29: tidak ingin ada
   redundan** → Favorites juga disembunyikan dari halaman manajemen label (lihat FASE 3.8); label internal
   tetap di DB/API.
4. **Pending dengan `booking_date = NULL`** — **KEPUTUSAN USER 2026-12-29: pending ada masa berlaku** → TTL 7 hari
   berbasis `created_at` (lihat FASE 2.0 + 7). Pending `booking_date` NULL lama (2 data ivan 2026-08-22)
   menjadi tidak aktif.
5. **Heart di daftar ThreadList** — **KEPUTUSAN USER 2026-12-29: tetap** (satu-satunya indikator favorit di daftar chat).

---

## 7. Keputusan user (2026-12-29) — sudah dijawab

1. Flag `sync_favorites_to_whatsapp`: **tetap hanya gate outbound**; inbound selalu-on (rekomendasi disetujui).
2. Breakpoint hamburger: **`2xl`** (<1536px hamburger) — disetujui.
3. Tampilan label Favorites: **tidak boleh redundan di mana pun** → sesuaikan FASE 3: sembunyikan Favorites
   dari label pasien, semua picker label, dan halaman manajemen label (`CustomerLabels.tsx`); label internal
   tetap di DB/API. Heart di ThreadList dipertahankan.
4. Pending: user menegaskan pending ada masa berlaku → FASE 2 ditambah aturan TTL 7 hari untuk pending tanpa
   `booking_date` berbasis `created_at` (berlaku di backend domain + frontend paritas). Angka 7 hari adalah
   usulan default (bisa diubah user).
5. Bukti transfer (`proof_url` reservasi `fff49bbc`, dibuat 2026-08-30): bukti lama era endpoint admin upload
   bukti pre-`0f55a4ec` (path outbound); file fisik sudah tidak ada di disk (terhapus retensi media outbound),
   tidak ada kolom/audit pengunggah. Rekomendasi (di luar scope eksekusi ini, butuh persetujuan eksplisit):
   bersihkan `proof_url` yatim pada row lokal itu; tanpa itu kartu BUKTI TRANSFER tetap muncul hanya bila
   reservasi lolos filter aktif (setelah FASE 2, pending basi tidak tampil sehingga kartu hilang dari UI).
