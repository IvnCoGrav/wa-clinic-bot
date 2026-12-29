# Plan: Favorites Dua Arah (HP ↔ Sistem) + UI/UX Pin/Favorite Live Chat (LOKAL)

Tanggal: 2026-12-28
Status: **DRAFT PLAN — belum dieksekusi; menunggu approval eksplisit user**.
Scope: **LOKAL saja** (deploy live di luar scope). Repo app: `C:\Users\User\Documents\chatbot AG`. Overlay WAHA: `C:\Users\User\Documents\waha-pin\overlay-2026.11.1`.
Catatan planner: planner tidak dapat menjalankan shell/docker (permission denied). Semua klaim runtime (docker/env/DB aktif) adalah **HIPOTESIS** yang wajib diverifikasi executor di Fase 0; semua klaim kode di bawah sudah dibaca dari file dan ditandai `path:baris`.

## 1. Apa yang terjadi / bukti investigasi

### 1.1 Kondisi yang sudah terbukti (inbound HP → sistem)
- Overlay WAHA aktif (`waha-pin:2026.11.1-lid-label-fav` / turunannya) sudah men-decode `favoritesAction` App State field 56 dan memancarkan `favorites.update`. Bukti:
  - `waha-pin\overlay-2026.11.1\node_modules\@adiwajshing\baileys\lib\Utils\chat-utils.js:859-867` (`action?.favoritesAction` → `ev.emit('favorites.update', { ids, initialSync })`).
  - `waha-pin\overlay-2026.11.1\core\engines\noweb\session.noweb.core.js:2199-2227` (`listenFavoritesUpdate()` eager, simpan ke store, log `favorites.update: count=...`, dorong ke Subject `favoritesUpdateSubject`).
  - `waha-pin\overlay-2026.11.1\core\engines\noweb\session.noweb.core.js:1357-1369` (`getFavorites()` baca store/fallback).
  - `waha-pin\overlay-2026.11.1\api\chats.controller.js:44-47,155-165` (`GET /api/:session/chats/favorites`).
- App sudah punya: tabel `whatsapp_favorites` + `whatsapp_favorites_sync` (`prisma/schema.prisma:1227-1249`, migrasi `prisma/migrations/20261228120000_add_whatsapp_favorites/migration.sql`), domain `src/domain/favorites-list.ts`, service `src/services/whatsapp-favorites.service.ts`, ingress `src/services/ingress/favorites-event.service.ts`, cabang webhook `src/routes/webhook.route.ts:155-157`, event default `src/services/whatsapp-provider.service.ts:280` dan `src/integrations/waha/client.ts:1600`, client baca `getFavoriteChatIds` (`client.ts:1104-1121`), boot reconcile (`src/app.ts:416-443`), API admin GET `/api/admin/favorites` + POST `/api/admin/favorites/sync` (`src/routes/admin/favorites.subroute.ts:7-36`, register `src/routes/admin.route.ts:38,345`), dan proyeksi label internal `Favorites` ke `customer_labels`.
- Bukti lokal sebelumnya: E2E F1/F3/F4 (add/unfavorite/clear) sudah sukses di lokal. Ini **tidak** membuktikan outbound (sistem → HP) karena outbound belum ada.

### 1.2 Pin/unpin sebagai acuan UX/arsitektur (terverifikasi kode)
- Route pin: `src/routes/admin/livechat-pin.route.ts:28-171` — `PATCH /api/admin/live-chat/conversations/:id/pin` (wajib `isPinned: boolean`; alias `:id/pin`), pre-check read-only, update lokal+SSE, lalu `syncPinToWhatsAppForConversation` jika flag aktif; hasil `wahaSync:'ok'|'failed'|'disabled'|'already'`; error sinkron tidak membatalkan pin internal.
- Seam tenant flag pin: `src/services/whatsapp-provider.service.ts:435-471` (query `sync_pin_to_whatsapp`, `whatsapp_provider`; WABA → `disabled`; `getWahaClientForTenant`; `client.pinChat`). Flag schema: `prisma/schema.prisma:919-922`; migrasi `prisma/migrations/20261214110000_add_tenant_sync_pin_whatsapp/migration.sql:4`; API flag `src/routes/admin/waba.subroute.ts:84-85,300-336,376-389`; UI toggle `packages/admin-dashboard/src/components/settings/WhatsAppProviderPanel.tsx:243-272`, `packages/admin-dashboard/src/pages/tenant/Settings.tsx:123-125,522,534-560,942-956`.
- Pin sinkron targeted & service: `src/services/pin-sync.service.ts` (precheck/refresh; flag gate `:152-163`; tidak pernah melempar).
- UI pin existing: `packages/admin-dashboard/src/hooks/useLiveChatThreads.ts:250-288` (`handleTogglePin`, toast via `useUiFeedback` dari halaman), `:485-521` return hook; `packages/admin-dashboard/src/components/livechat/LiveChatThreadList.tsx:684-688` badge pin; `packages/admin-dashboard/src/pages/tenant/LiveChatMonitor.tsx:164-165,1102-...` wiring.

### 1.3 UI Live Chat existing (menu konteks & long-press SUDAH ADA)
- Klik kanan desktop + long-press mobile pada item chat **sudah terpasang** di `packages/admin-dashboard/src/components/livechat/LiveChatThreadList.tsx:584-607` (right-click → `setContextMenu({x,y,chat})`; `onTouchStart` timer 450 ms; batalkan bila gerak > 10px di `:619-637`; `onClick` menelan klik setelah long-press di `:559-563`). **Tidak perlu membuat gestur baru.**
- Menu konteks merangkap mobile bottom-sheet + desktop popover: `packages/admin-dashboard/src/components/livechat/LiveChatMessageContextMenu.tsx:42-334`; aksi Pin di mobile `:75-82`, di desktop `:217-224`; label sistem `:142-190`, `:283-331`.
- Daftar item chat di `LiveChatThreadList.tsx:555-...`; label/badge `:684-688` (pin), `:711-...` (`customerLabels`).
- Header Live Chat mobile: `packages/admin-dashboard/src/components/livechat/LiveChatMessagePane.tsx:386-397` tombol Back mobile; baris header utama `:386-590`; area aksi kanan `:517-589` (search, takeover/release). Belum ada ikon Pin/Favorite percakapan di header; yang ada adalah pin *pesan* (`:1042-1058`, `MessagePinBanner`).
- Props/wiring UI: `LiveChatMessagePane.tsx:84-200` (interface props), `:202-...` (destructure); `LiveChatModals.tsx:81-92` props context menu, `:458-469` render `LiveChatMessageContextMenu`; `LiveChatMonitor.tsx:149-185` hook `useLiveChatThreads`, `:1102-...` pass ke `LiveChatMessagePane`, `:1366-1375` pass ke `LiveChatModals`.
- SSE Live Chat: `src/services/live-chat-hub.service.ts:8-23` tipe event (belum ada event favorites); `packages/admin-dashboard/src/hooks/useLiveChatSse.ts:88-130` `onEvent`, `:248-294` `conversation.updated`.
- Badge label Live Chat dari `customer_labels`: `src/services/live-chat.serializer.ts:238-281` (`customerLabels` di `:262`, `isPinned` di `:266`); tipe DTO `src/services/live-chat.types.ts:36-41`; belum ada field `isFavorite`.

### 1.4 Celah yang menyebabkan fitur belum lengkap (terverifikasi)
1. **Protokol outbound belum ada**: `chatModificationToAppPatch` tidak punya cabang `'favorites' in mod` (`overlay...\chat-utils.js:384-663`; cabang pin di `:487-499`). Guard v5 justru melarang `favoritesAction` di blok encode (`verify-favorites-contract.js:116-135`, `verify-image-protocol.ps1:127-144`).
2. **API WAHA outbound belum ada**: `chats.controller.js` hanya `GET favorites` (`:155-165`); belum ada `PUT /api/:session/chats/favorites`; `session.abc.js:418-421` hanya `getFavorites`; `session.noweb.core.js` hanya `getFavorites` (`:1357-1369`), belum ada `chatsSetFavorites`.
3. **Flag tenant outbound belum ada**: `Tenant` hanya punya `sync_pin_to_whatsapp` dan `sync_labels_to_whatsapp` (`prisma/schema.prisma:917-925`); belum ada `sync_favorites_to_whatsapp`.
4. **Seam app outbound belum ada**: `whatsappFavoritesService` hanya `applyFavoritesList`, `reconcileFromWaha`, `getStoredFavorites` (`:121-375`); belum ada method toggle/set favorite, belum ada `setFavorites` di `WahaClient` (`client.ts:105-149`, `:1104-1121`), belum ada resolusi LID dari nomor customer untuk target favorite (yang ada hanya `resolvePhoneForLid` di `label-identity.service.ts:38-70`; belum ada `resolveLidForPhone`).
5. **API admin toggle favorite belum ada**: `favorites.subroute.ts:7-36` hanya GET list + POST sync.
6. **UI belum punya aksi Favorite dan ikon header mobile**: menu konteks hanya Pin/Read/Takeover/Label (`LiveChatMessageContextMenu.tsx:75-127,217-241`); `LiveChatItem`/serializer belum punya `isFavorite`; header mobile belum punya ikon Pin/Favorite.
7. **Inbound ke UI belum real-time**: `applyFavoritesList` hanya menulis DB; tidak ada event SSE `favorites.updated`; `useLiveChatSse` hanya memproses `conversation.updated`/message. Akibatnya favorite dari HP tidak langsung mengubah badge/state UI sampai reload/refresh manual (di luar `refreshChatItem` yang belum dipanggil untuk favorites).
8. **Konflik & batas belum ada**: upstream Baileys `setFavorites` memakai full-list, max 100, konflik 409 (referensi eksternal via pencarian web; bukan file repo). Old fork belum punya; perlu guard optimistik `expectedIds` di overlay + fail-closed di app.

### 1.5 Koreksi tegas atas asumsi lama
- **SALAH bila menganggap Favorite = toggle internal seperti Pin tanpa WA**: `whatsapp_favorites` adalah mirror **full-list** (semua perubahan menimpa seluruh daftar; list kosong = clear) milik WhatsApp. Karena itu:
  - Toggle UI **tidak boleh** mengubah DB lokal bila flag OFF atau WAHA gagal (fail-closed), berbeda dari pin yang state utamanya lokal. Bila flag OFF, UI menampilkan toast bahwa sinkronisasi favorite belum aktif dan state tidak berubah.
  - Outbound wajib mengirim **full-list** hasil hitung `current ± target`, disertai `expectedIds` untuk mendeteksi perubahan dari perangkat lain (409), dan **DILARANG memakai `OP.REMOVE`** (pelajaran insiden pin `device_removed`, lihat `docs/KNOWN_ISSUES.md` #387).
- **SALAH bila menganggap `GET favorites` cukup untuk outbound**: butuh patch encode Baileys lama + endpoint WAHA + guard v6; pencarian upstream menunjukkan `setFavorites` memakai `appPatch` langsung dengan `index:['favorites']`, `type:'regular_high'`, `apiVersion:1`, `operation: SyncdMutation.SyncdOperation.SET`, `syncAction.favoritesAction.favorites = [{id}]` (referensi eksternal, wajib diverifikasi terhadap proto image di Fase 0).
- **SALAH bila menganggap UI perlu gestur baru**: klik kanan/long-press sudah ada dan tinggal ditambah item menu; header mobile perlu penambahan tombol di `LiveChatMessagePane` (bukan halaman baru).

### 1.6 HIPOTESIS yang WAJIB diverifikasi Fase 0 (jangan dianggap fakta)
- **H1 (encode proto)**: `@adiwajshing/baileys` image aktif punya `proto.SyncActionValue.favoritesAction` yang dapat di-encode (decode sudah terbukti). Verifikasi: baca file image / jalankan node one-liner `require(...WAProto).proto.SyncActionValue.encode({favoritesAction:{favorites:[{id:'65154721022180@lid'}]}})`.
- **H2 (chatModify)**: `sock.chatModify({ favorites: ids }, jid)` di old fork memanggil `chatModificationToAppPatch` lalu `appPatch` tanpa memvalidasi isi `favorites` atau menolak jid dummy. Verifikasi baca `/app/node_modules/@adiwajshing/baileys/lib/Socket/chats.js` (cari `chatModify`, `appPatch`, `chatModificationToAppPatch`). Bila tidak bisa, rencanakan patch `Socket/chats.js` (copy ke overlay, tambah fungsi `setFavorites` yang memanggil `appPatch(patch)` langsung) — jangan menebak.
- **H3 (server menerima)**: server WhatsApp menerima patch `regular_high` index `['favorites']` `apiVersion:1` dari old fork dan menerapkannya ke HP. Verifikasi hanya di Fase 6 dengan nomor/chat internal setelah approval; bila gagal, STOP outbound, catat di KNOWN_ISSUES, jangan bikin fallback polling.
- **H4 (format JID target)**: favorite dari event WA nyata berformat `@lid` (contoh `65154721022180@lid`); PN fallback `@s.whatsapp.net` diterima atau tidak oleh akun LID-migrated. Wajib uji internal; bila PN fallback tidak diterima, target wajib LID dan customer tanpa mapping → error `no_lid` (fail-closed, jangan kirim PN buta).
- **H5 (store/route)**: `this.sock.chatModify` sukses → simpan `saveFavorites(resolved)` ke SQLite dan endpoint `PUT` mengembalikan `{ids,count}`; `GET` berikutnya konsisten. Verifikasi setelah swap.
- **H6 (flag/DB)**: di DB lokal belum ada kolom `sync_favorites_to_whatsapp`; migrasi `20261228120000_add_whatsapp_favorites` sudah terpasang. Verifikasi via psql.
- **H7 (label internal)**: label internal `Favorites` ada (`name` case-insensitive) dan `waha_label_id` sudah NULL. Verifikasi via psql; jangan hardcode UUID.
- **H8 (UI wiring)**: `LiveChatMonitor`/`LiveChatMessagePane`/`LiveChatModals` tidak punya handler favorite; `handleTogglePin` sudah tersedia di halaman tetapi belum diteruskan ke `LiveChatMessagePane`. Verifikasi ulang baris.

---

## 2. Akar masalah (lintas lapisan)
1. **Protokol App State (WAHA/Baileys lama)**: encoder `chatModificationToAppPatch` belum punya cabang favorites; bridge `PUT /api/:session/chats/favorites` belum ada; store belum menulis balik hasil outbound.
2. **Kontrak data/state app**: `whatsapp_favorites` masih read-only mirror; belum ada operasi outbound full-list yang atomik + guard konflik; belum ada flag tenant opt-in.
3. **Identitas LID**: belum ada resolusi `phone → LID` untuk target favorite; favorite nyata tersimpan sebagai `@lid`, sehingga toggle berdasarkan nomor customer bisa salah JID/duplikat bila tidak di-resolve.
4. **Kontrak UI/API**: belum ada endpoint toggle favorite; `LiveChatItem` belum membawa `isFavorite`; menu konteks belum punya aksi Favorite; header mobile belum punya ikon Pin/Favorite.
5. **Real-time consistency**: tidak ada SSE event untuk perubahan favorites; inbound HP→UI tidak real-time; tidak ada mekanisme show error fail-closed + refresh truth.
6. **Guard & dokumentasi**: guard v5 justru melarang encode favorites; perlu guard v6 yang mengunci encode aman (OP.SET, tanpa OP.REMOVE), endpoint PUT, dan menyimpan kontrak inbound; dokumentasi/feature inventory belum mencakup outbound & UI.

---

## 3. Fase-fase pelaksanaan

> Prinsip wajib: **Zero new runtime dependency**; tidak menjalankan `prisma generate --no-engine`, `db push`, `migrate dev`, `migrate resolve`, `migrate diff --from-migrations`; tidak melemahkan guard `waha-label-ban-invariant`, guard pin/label/favorites; tidak menguji ke chat pelanggan (hanya nomor/chat internal); flag `sync_favorites_to_whatsapp` default OFF sampai E2E; **tidak membuat halaman/komponen baru** — reuse `LiveChatMessageContextMenu`, `LiveChatMessagePane`, `useLiveChatThreads`, `favorites.subroute.ts`. Tidak ada hardcode data bisnis; nama sistem `Favorites` hanya konstanta yang sudah ada (`domain/favorites-list.ts:1`).

### FASE 0 — Investigasi read-only, backup, baseline (blast radius: 0)

**Tujuan:** membuktikan H1–H8, mencatat bukti, backup DB/volume/env, baseline guard/test; tidak mengubah kode/DB/container.

**Micro-tasks:**
- 0.1 Snapshot repo/container/anchor:
  ```powershell
  Set-Location "C:\Users\User\Documents\chatbot AG"
  git rev-parse HEAD | Out-File -Encoding utf8 "C:\Users\User\Documents\waha-pin\logs\fav2-f0-git-head.txt"
  git status --short | Out-File -Encoding utf8 "C:\Users\User\Documents\waha-pin\logs\fav2-f0-git-status.txt"
  docker ps -a --format "{{.Names}} | {{.Image}} | {{.Status}}" | Select-String clinic-waha
  docker images | Select-String "waha-pin"
  ```
  Acceptance: catat HEAD/working tree (jangan revert perubahan existing), image & anchor aktif. Harapkan image aktif `waha-pin:2026.11.1-lid-label-fav` (atau varian `-fav-v2`/`-fav-diag`); anchor minimal satu container Exited. Jika tidak ada anchor → STOP, minta izin user.
- 0.2 Backup segar (jangan echo secret):
  ```powershell
  $ts = Get-Date -Format 'yyyyMMddTHHmmssZ'
  docker exec clinic-postgres pg_dump -U postgres wa_clinic_db | Out-File -Encoding utf8 "C:\Users\User\Documents\waha-pin\backups\wa_clinic_db-pre-favtwo-$ts.sql"
  docker run --rm -v waha_sessions:/data -v C:\Users\User\Documents\waha-pin\backups:/backup alpine tar czf "/backup/waha_sessions-pre-favtwo-$ts.tar.gz" -C /data .
  docker inspect clinic-waha --format '{{json .Config.Env}}' > "C:\Users\User\Documents\waha-pin\backups\clinic-waha-env-pre-favtwo-$ts.json"
  ```
  Acceptance: dump >0 byte, tar >0 byte, env file ada; catat `$ts` di `waha-pin\logs\fav2-f0-evidence.md`.
- 0.3 Verifikasi DB lokal read-only:
  ```powershell
  docker exec clinic-postgres psql -U postgres -d wa_clinic_db -c "SELECT column_name FROM information_schema.columns WHERE table_name='tenants' AND column_name LIKE 'sync_%';"
  docker exec clinic-postgres psql -U postgres -d wa_clinic_db -c "SELECT id,name,waha_label_id FROM labels WHERE tenant_id='default-tenant' AND lower(name) LIKE '%favorite%';"
  docker exec clinic-postgres psql -U postgres -d wa_clinic_db -c "SELECT COUNT(*) AS fav_rows FROM whatsapp_favorites; SELECT COUNT(*) AS sync_rows FROM whatsapp_favorites_sync;"
  docker exec clinic-postgres psql -U postgres -d wa_clinic_db -c "SELECT lid, phone, source FROM whatsapp_lid_map ORDER BY updated_at DESC LIMIT 10;"
  ```
  Acceptance: catat apakah `sync_favorites_to_whatsapp` sudah ada (HIPOTESIS H6: belum), id/nama label Favorites & `waha_label_id` (H7), jumlah rows favorite existing, mapping LID customer uji internal. Jangan cetak data pelanggan lain ke laporan publik.
- 0.4 Verifikasi H1/H2/H4 (Baileys lama) — **read-only, ekstrak dari image**:
  ```powershell
  $dest = "C:\Users\User\Documents\waha-pin\logs\fav2-f0"; New-Item -ItemType Directory -Force -Path $dest | Out-Null
  $cid = docker create waha-pin:2026.11.1-lid-label-fav
  docker cp ${cid}:/app/node_modules/@adiwajshing/baileys/lib/Socket/chats.js "$dest\chats.js"
  docker cp ${cid}:/app/node_modules/@adiwajshing/baileys/lib/Utils/chat-utils.js "$dest\chat-utils.js"
  docker cp ${cid}:/app/node_modules/@adiwajshing/baileys/WAProto/index.js "$dest\WAProto-index.js" 2>$null
  docker rm $cid
  Select-String -Path "$dest\chats.js" -Pattern "chatModify|appModify|appPatch|chatModificationToAppPatch" -Context 0,25
  Select-String -Path "$dest\chat-utils.js" -Pattern "chatModificationToAppPatch|favoritesAction|'pin' in mod" -Context 0,12
  docker run --rm --entrypoint node waha-pin:2026.11.1-lid-label-fav -e "const {proto}=require('/app/node_modules/@adiwajshing/baileys/WAProto'); const b=proto.SyncActionValue.encode({favoritesAction:{favorites:[{id:'65154721022180@lid'}]}}).finish(); console.log('ENCODE_OK', b.length); console.log(JSON.stringify(proto.SyncActionValue.toObject(proto.SyncActionValue.decode(b))));"
  ```
  Acceptance: catat isi `chatModify` (apakah jid divalidasi/dipakai, apakah ada `appPatch` lokal), apakah proto encode `favoritesAction` berhasil; catat bentuk patch yang dihasilkan jika mungkin. Jika encode gagal atau `chatModify` menolak `{favorites}`/jid dummy → aktifkan Plan B di 1.6 (patch `Socket/chats.js`) dan sesuaikan patch; **jangan lanjut Fase 1 tanpa jawaban H1/H2**.
- 0.5 Verifikasi overlay & guard saat ini:
  ```powershell
  Get-Content "C:\Users\User\Documents\waha-pin\verify-image-protocol.ps1" | Select-Object -First 160
  Get-Content "C:\Users\User\Documents\waha-pin\verify-favorites-contract.js" | Select-Object -First 220
  powershell -ExecutionPolicy Bypass -File "C:\Users\User\Documents\waha-pin\verify-image-protocol.ps1" -Image "waha-pin:2026.11.1-lid-label-fav"
  docker run --rm --entrypoint node -v "C:\Users\User\Documents\waha-pin\verify-pin-lid-contract.js:/tmp/verify-pin-lid-contract.js:ro" waha-pin:2026.11.1-lid-label-fav /tmp/verify-pin-lid-contract.js
  docker run --rm --entrypoint node -v "C:\Users\User\Documents\waha-pin\verify-label-lid-contract.js:/tmp/verify-label-lid-contract.js:ro" waha-pin:2026.11.1-lid-label-fav /tmp/verify-label-lid-contract.js
  ```
  Acceptance: guard v5 PASS, pin-lid & label-lid PASS; simpan output ke `waha-pin\logs\fav2-f0-guards.txt`.
- 0.6 Baseline app:
  ```powershell
  Set-Location "C:\Users\User\Documents\chatbot AG"
  npm run typecheck
  npx vitest run tests/unit/favorites-list.test.ts tests/unit/whatsapp-favorites-service.test.ts tests/unit/waha-favorites-client.test.ts tests/integration/webhook-favorites.test.ts tests/integration/favorites-admin.test.ts tests/unit/v3/waha-label-ban-invariant.test.ts tests/unit/whatsapp-pin-sync.test.ts tests/unit/livechat-pin-whatsapp-sync.test.ts
  ```
  Acceptance: typecheck exit 0; seluruh test baseline PASS (catat jika ada kegagalan pre-existing; buktikan pre-existing dengan revert-and-rerun sebelum lanjut).
- 0.7 Verifikasi UI existing:
  - `Select-String -Path "C:\Users\User\Documents\chatbot AG\packages\admin-dashboard\src\components\livechat\LiveChatThreadList.tsx" -Pattern "onContextMenu|onTouchStart|setContextMenu" -Context 2,12`
  - `Select-String -Path "C:\Users\User\Documents\chatbot AG\packages\admin-dashboard\src\components\livechat\LiveChatMessagePane.tsx" -Pattern "Header actions|Mobile Back Button|handleToggleReadStatus" -Context 2,4`
  - `Select-String -Path "C:\Users\User\Documents\chatbot AG\packages\admin-dashboard\src\pages\tenant\LiveChatMonitor.tsx" -Pattern "handleTogglePin|LiveChatMessagePane|LiveChatModals" -Context 1,3`
  Acceptance: catat baris aktual; pastikan tidak ada handler favorite existing.
- 0.8 Tulis ringkasan H1–H8 + keputusan GO/STOP di `waha-pin\logs\fav2-f0-evidence.md`.

**Verifikasi fase:** 0.1–0.8 lengkap; H1/H2/H6/H7 terjawab. Bila H1/H2 gagal → STOP, revisi Fase 1 (Plan B).
**Regression gate:** baseline test+guard PASS; tidak ada mutasi DB/container/repo.
**Rollback:** tidak ada perubahan; backup tersimpan.

---

### FASE 1 — Overlay outbound: encode `favoritesAction`, `PUT /chats/favorites`, guard v6, build image (blast radius: image baru belum dipakai)

**Tujuan:** image lokal baru `waha-pin:2026.11.1-lid-label-fav-out` yang bisa menulis full-list favorites (OP.SET, max 100, LID-resolve, optimistic `expectedIds`) + simpan store + endpoint `PUT /api/:session/chats/favorites`, tanpa merusak inbound/pin/label.

**File disentuh (overlay `C:\Users\User\Documents\waha-pin\overlay-2026.11.1\`):**
- `node_modules/@adiwajshing/baileys/lib/Utils/chat-utils.js` — tambah cabang encode `'favorites' in mod` (marker `WAHA-FAVORITES PATCH (outbound)`).
- `core/engines/noweb/session.noweb.core.js` — tambah `chatsSetFavorites(request)`.
- `core/abc/session.abc.js` — tambah abstract `chatsSetFavorites(request)` setelah `getFavorites` (`:418-421`).
- `api/chats.controller.js` — tambah method `setFavorites(session, body)` + decorator `@Put('favorites')` dengan policy `Action.Send`.
- `Dockerfile.overlay` — pastikan COPY file di atas (sudah ada) dan base digest TIDAK berubah.
- `C:\Users\User\Documents\waha-pin\verify-favorites-contract.js` — update v3 (assertion inbound tetap; ganti larangan encode menjadi assertion encode aman + runtime outbound).
- `C:\Users\User\Documents\waha-pin\verify-image-protocol.ps1` — v6 (tambah cek encode outbound & endpoint PUT; cek v5 tetap).
- Backup dulu file overlay & guard ke `.bak-fav2-<ts>`.

**Micro-tasks:**
- 1.1 Backup file overlay + guard (copy .bak) sebelum edit.
- 1.2 Patch `chat-utils.js` **di dalam `chatModificationToAppPatch`** (sisipkan sebelum cabang `'pin' in mod` atau setelahnya; jangan mengubah cabang lain):
  ```js
  else if ('favorites' in mod) {
      // WAHA-FAVORITES PATCH (outbound): full-list favoritesAction (App State field 56) — OP.SET saja.
      const favIds = Array.isArray(mod.favorites) ? mod.favorites.map((id) => String(id || '')).filter(Boolean) : [];
      patch = {
          syncAction: {
              favoritesAction: {
                  favorites: favIds.map((id) => ({ id }))
              }
          },
          index: ['favorites'],
          type: 'regular_high',
          apiVersion: 1,
          operation: OP.SET
      };
  }
  ```
  Acceptance: `node --check` lolos (di dalam container/image build nanti); tidak ada `OP.REMOVE` di cabang ini; `patch.syncAction.timestamp = Date.now()` tetap ditambahkan oleh baris `:661` existing. **Bila Fase 0 menemukan `proto` tidak punya field encode → STOP.**
- 1.3 Patch `session.noweb.core.js` setelah `getFavorites` (`:1357-1369`):
  ```js
  // WAHA-FAVORITES PATCH (outbound)
  async chatsSetFavorites(request) {
      const raw = request && Array.isArray(request.ids) ? request.ids : null;
      if (!raw) return { ok: false, errorCode: 'BAD_REQUEST', error: 'ids wajib berupa array JID.' };
      const normalize = (value) => {
          if (typeof value !== 'string') return null;
          let jid = value.trim();
          if (!jid || jid.includes(':')) return null;
          if (jid.endsWith('@c.us')) jid = jid.replace(/@c\.us$/, '@s.whatsapp.net');
          if ((0, jid_utils_1.isLidUser)(jid) || (0, baileys_1.isPnUser)(jid) || (0, baileys_1.isJidGroup)(jid)) return jid;
          return null;
      };
      const resolved = [];
      const seen = new Set();
      for (const item of raw) {
          const norm = normalize(item);
          if (!norm) return { ok: false, errorCode: 'BAD_REQUEST', error: 'JID favorit tidak valid.' };
          let target = norm;
          if ((0, baileys_1.isPnUser)(norm)) {
              try { target = await this.resolvePinTargetJid(norm); } catch (_) { target = norm; }
          }
          if (!seen.has(target)) { seen.add(target); resolved.push(target); }
      }
      if (resolved.length > 100) return { ok: false, errorCode: 'BAD_REQUEST', error: 'Maksimal 100 chat favorit.' };
      let currentIds = [];
      try {
          const cur = await this.getFavorites();
          currentIds = Array.isArray(cur && cur.ids) ? cur.ids : [];
      } catch (_) { currentIds = []; }
      if (Array.isArray(request.expectedIds)) {
          const expected = request.expectedIds.map(normalize).filter(Boolean);
          const currentNormalized = currentIds.map(normalize).filter(Boolean);
          const same = expected.length === currentNormalized.length && expected.every((id, i) => id === currentNormalized[i]);
          if (!same) return { conflict: true, ids: currentIds, count: currentIds.length };
      }
      try {
          if (!this.sock || typeof this.sock.chatModify !== 'function') {
              return { ok: false, errorCode: 'UNAVAILABLE', error: 'chatModify tidak tersedia.' };
          }
          await this.sock.chatModify({ favorites: resolved }, resolved[0] || '0@s.whatsapp.net');
          if (this.store && typeof this.store.saveFavorites === 'function') {
              await this.store.saveFavorites(resolved);
          } else {
              this._favoritesFallback = resolved;
          }
          this.logger.info(`chatsSetFavorites: count=${resolved.length}`);
          return { ok: true, ids: resolved, count: resolved.length };
      } catch (err) {
          const msg = err && err.message ? err.message : String(err);
          this.logger.warn(`chatsSetFavorites: gagal: ${msg}`);
          return { ok: false, errorCode: 'SEND_FAILED', error: 'Gagal mengirim perubahan favorit ke WhatsApp.' };
      }
  }
  ```
  Catatan: **jangan** mengemit `favoritesUpdateSubject` dari method ini (hindari echo loop); webhook hanya untuk perubahan dari perangkat lain. `resolvePinTargetJid` existing (`:1242-1287`) dipakai ulang untuk resolusi PN→LID; grup/tidak dikenal dikembalikan apa adanya. Bila Fase 0 menemukan `isJidGroup` tidak diekspor di old fork, pakai pengecekan suffix `endsWith('@g.us')`.
  Acceptance: tidak ada `require` baru; tidak ada `OP.REMOVE`; log hanya count (tanpa JID).
- 1.4 Patch `session.abc.js` setelah `getFavorites()`:
  ```js
  // WAHA-FAVORITES PATCH (outbound)
  chatsSetFavorites(request) {
      throw new exceptions_1.NotImplementedByEngineError();
  }
  ```
- 1.5 Patch `chats.controller.js`:
  - Tambah method di class (dekat `getFavorites`):
    ```js
    async setFavorites(session, body) {
        if (!body || !Array.isArray(body.ids)) {
            throw new common_1.HttpException({ message: 'ids wajib berupa array JID.' }, 400);
        }
        if (body.ids.length > 100) {
            throw new common_1.HttpException({ message: 'Maksimal 100 chat favorit.' }, 400);
        }
        const result = await session.chatsSetFavorites(body);
        if (result && result.conflict) {
            throw new common_1.HttpException({ message: 'Favorites changed on another device.', ids: result.ids || [], count: result.count || 0 }, 409);
        }
        if (result && result.ok === false) {
            const code = result.errorCode === 'BAD_REQUEST' ? 400 : 503;
            throw new common_1.HttpException({ message: result.error || 'Gagal mengubah favorit.' }, code);
        }
        return result;
    }
    ```
  - Tambah decorator **setelah** decorator GET favorites (`:155-165`) dan sebelum `@Delete(':chatId')` (`:166-178`) agar urutan route aman:
    ```js
    // WAHA-FAVORITES PATCH (outbound)
    __decorate([
        (0, common_1.Put)('favorites'),
        SessionApiParam_1.SessionApiParam,
        (0, policies_decorator_1.CheckPolicies)((0, policies_1.CanSession)(casl_types_1.Action.Send, (0, policies_1.FromParam)('session'))),
        (0, swagger_1.ApiOperation)({ summary: 'Replace favorite chat ids (full list)' }),
        __param(0, SessionApiParam_1.WorkingSessionParam),
        __param(1, (0, common_1.Body)()),
        __metadata("design:type", Function),
        __metadata("design:paramtypes", [session_abc_1.WhatsappSession, Object]),
        __metadata("design:returntype", void 0)
    ], ChatsController.prototype, "setFavorites", null);
    ```
  Acceptance: tidak ada duplikasi `put`/route; policy `Action.Send`; response 409 membawa `ids`; gunakan `common_1.Put` (sudah diimpor via `common_1`).
- 1.6 **Plan B (hanya bila H2 gagal)**: salin `/app/node_modules/@adiwajshing/baileys/lib/Socket/chats.js` ke overlay (`overlay-2026.11.1\node_modules\@adiwajshing\baileys\lib\Socket\chats.js`), tambahkan `setFavorites` yang memanggil `appPatch` langsung dengan patch dari `chatModificationToAppPatch({ favorites }, '')`, sesuai hasil Fase 0; tambahkan COPY di Dockerfile.overlay. Jangan lakukan bila H2 lolos.
- 1.7 Update `verify-favorites-contract.js` menjadi v3:
  - Pertahankan seluruh assertion inbound (enum, store, getFavorites, decode, eager listener, pin/label helpers).
  - Ganti assertion `source#8` encode: bagian encode **WAJIB** memuat `'favorites' in mod`, `favoritesAction`, `index: ['favorites']`, `'regular_high'`, `apiVersion: 1`, `operation: OP.SET`; ekstrak blok cabang favorites encode (window sekitar `'favorites' in mod`) dan pastikan **tidak** memuat `OP.REMOVE`; blok decode tetap tidak memuat `OP.REMOVE` pada cabang decode.
  - Tambah source test: `chatsSetFavorites` ada di core & abc; `Put)('favorites')` + `setFavorites` ada di controller; marker `WAHA-FAVORITES PATCH (outbound)` ada.
  - Tambah runtime test (fake instance `Object.create(CoreKelas.prototype)`, stub `getFavorites`, `store.saveFavorites`, `resolveContactLid`, `store.findLidByPN`, `sock.chatModify`, logger; tanpa socket nyata):
    1. ids `['65154721022180@lid','120363@g.us']` → `chatModify` dipanggil `{favorites:[...]}`, `saveFavorites` dengan urutan sama, return `{ok:true,count:2}`.
    2. ids kosong → `chatModify({favorites:[]})` (clear) dan return `{ok:true,count:0}`.
    3. >100 ids → `errorCode:'BAD_REQUEST'`, `chatModify` tidak dipanggil.
    4. JID invalid / device suffix `:12` → `BAD_REQUEST`, tanpa `chatModify`.
    5. expectedIds tidak sama urutan/isi dengan store → `{conflict:true, ids:current}` tanpa `chatModify`.
    6. PN input dengan store mapping LID → `favorites` berisi LID (bukan PN).
    7. `chatModify` throw → `{ok:false,errorCode:'SEND_FAILED'}` dan `saveFavorites` tidak dipanggil.
    8. `getFavorites` store throw → conflict check hanya aktuall fallback; tidak crash.
  Acceptance: script PASS di image baru.
- 1.8 Update `verify-image-protocol.ps1` → **v6**:
  - Pertahankan semua cek v5 (pin OP.SET, label LID-aware, decode favorites, store/API, eager listener, check `OP.REMOVE` decode) **tanpa melonggarkan**.
  - Ganti cek "encodePart tidak boleh memuat favoritesAction" menjadi: encodePart WAJIB memuat `'favorites' in mod` + `favoritesAction` + `index: ['favorites']` + `'regular_high'` + `apiVersion: 1` + `OP.SET`; ambil window cabang encode favorites dan pastikan tidak memuat `OP.REMOVE`.
  - Tambah cek controller memuat `Put)('favorites')` dan `setFavorites`, abc memuat `chatsSetFavorites`, core memuat `chatsSetFavorites` dan marker outbound.
  - Tambah kontrol negatif: image lama (`waha-pin:2026.11.1-lid-label-fav`) WAJIB FAIL di cek outbound baru.
- 1.9 Build image:
  ```powershell
  Set-Location "C:\Users\User\Documents\waha-pin\overlay-2026.11.1"
  docker build -f Dockerfile.overlay -t waha-pin:2026.11.1-lid-label-fav-out .
  ```
  Lalu jalankan:
  ```powershell
  docker run --rm --entrypoint node -v "C:\Users\User\Documents\waha-pin\verify-favorites-contract.js:/tmp/verify-favorites-contract.js:ro" waha-pin:2026.11.1-lid-label-fav-out /tmp/verify-favorites-contract.js
  docker run --rm --entrypoint node -v "C:\Users\User\Documents\waha-pin\verify-pin-lid-contract.js:/tmp/verify-pin-lid-contract.js:ro" waha-pin:2026.11.1-lid-label-fav-out /tmp/verify-pin-lid-contract.js
  docker run --rm --entrypoint node -v "C:\Users\User\Documents\waha-pin\verify-label-lid-contract.js:/tmp/verify-label-lid-contract.js:ro" waha-pin:2026.11.1-lid-label-fav-out /tmp/verify-label-lid-contract.js
  powershell -ExecutionPolicy Bypass -File "C:\Users\User\Documents\waha-pin\verify-image-protocol.ps1" -Image "waha-pin:2026.11.1-lid-label-fav-out"
  powershell -ExecutionPolicy Bypass -File "C:\Users\User\Documents\waha-pin\verify-image-protocol.ps1" -Image "waha-pin:2026.11.1-lid-label-fav"   # WAJIB FAIL (kontrol negatif)
  ```
  Acceptance: build sukses; kontrak favorites v3 PASS; pin-lid & label-lid PASS; guard v6 PASS image baru, FAIL image lama; tidak ada error `node --check`/syntax. Catat log ke `waha-pin\logs\fav2-f1-build.txt`.
**Verifikasi fase:** semua acceptance 1.1–1.9 PASS.
**Regression gate:** guard 2 arah + kontrak pin/label/favorites PASS; image lama tetap utuh.
**Rollback Fase 1:** tidak menyentuh container aktif; `docker rmi waha-pin:2026.11.1-lid-label-fav-out` bila gagal; kembalikan file overlay/guard dari `.bak-fav2-<ts>`.

---

### FASE 2 — Swap lokal ke image outbound + verifikasi read-only (blast radius: container lokal)

**Tujuan:** memastikan image baru mempertahankan inbound/pin/label dan route GET/PUT terdaftar, tanpa melakukan mutasi favorites (flag app belum ada).

**Micro-tasks:**
- 2.1 Backup segar (ulang 0.2 dengan `$ts` baru).
- 2.2 Switch mengikuti `C:\Users\User\Documents\waha-pin\SWITCH-WAHA.md` (prosedur backup/env/rename anchor):
  - `docker stop clinic-waha`; `docker rename clinic-waha "clinic-waha-pre-favout-<ts>"` (anchor rollback, jangan hapus).
  - Jalankan `clinic-waha` baru dengan image `waha-pin:2026.11.1-lid-label-fav-out`, env **persis** snapshot env pre-swap (jangan hilangkan `WAHA_WEBHOOKS`/event label/favorites), volume `waha_sessions:/app/.sessions`, port `3001:3000`.
- 2.3 Verifikasi runtime read-only:
  ```powershell
  $k=(Get-Content "C:\Users\User\Documents\chatbot AG\.env"|Select-String '^WAHA_API_KEY=').Line.Split('=',2)[1].Trim().Trim('"')
  Invoke-RestMethod "http://localhost:3001/api/sessions/default" -Headers @{'X-Api-Key'=$k} | ConvertTo-Json -Depth 8
  Invoke-RestMethod "http://localhost:3001/api/default/chats/favorites" -Headers @{'X-Api-Key'=$k} | ConvertTo-Json -Depth 6
  docker logs clinic-waha --since 3m 2>&1 | Select-String -Pattern 'favorites|device_removed|stream:error|invalid wire|Failed to decode' | Select-Object -Last 40
  ```
  Acceptance: `/api/version` 2026.11.1; sesi `default` WORKING ±3 menit tanpa QR; `GET favorites` 200 `{ids,count}`; route `PUT` terdaftar (uji `OPTIONS`/request tanpa auth → 401/403, bukan 404); 0 pola terlarang. Jangan kirim `PUT` valid di fase ini.
- 2.4 Verifikasi guard final pasca-swap & session config event:
  ```powershell
  powershell -ExecutionPolicy Bypass -File "C:\Users\User\Documents\waha-pin\verify-image-protocol.ps1" -Image (docker inspect clinic-waha --format '{{.Config.Image}}')
  ```
  Acceptance: guard PASS di image aktif; session config (`GET /api/sessions/default`) masih memuat `favorites.update` + event label; tidak ada log `Ignoring unknown webhook events`.
**Verifikasi fase:** 2.1–2.4 PASS.
**Regression gate:** sesi WORKING, log bersih, guard PASS.
**Rollback Fase 2:** `docker stop clinic-waha; docker rm clinic-waha; docker rename clinic-waha-pre-favout-<ts> clinic-waha; docker start clinic-waha`; verifikasi image kembali lawas & sesi WORKING. Volume tidak diubah.

---

### FASE 3 — App: flag tenant, domain/LID helper, WahaClient write, service outbound + test adversarial (blast radius: DB + service, flag default OFF)

**Tujuan:** menyiapkan lapisan data/state/outbound di app, tanpa mengaktifkan perilaku (flag OFF) dan tanpa mengubah UI dulu.

**File disentuh:**
- `prisma/schema.prisma:919-925` (tambah flag setelah `sync_pin_to_whatsapp` / `sync_labels_to_whatsapp`)
- `prisma/migrations/20261228130000_add_tenant_sync_favorites_whatsapp/migration.sql` (baru)
- `src/routes/admin/waba.subroute.ts:77-95,288-391` (expose flag GET/PATCH)
- `src/domain/favorites-list.ts:1-111` (helper `isFavoritesLabelName`, konstanta max)
- `src/services/label-identity.service.ts:38-70` (tambah `resolveLidForPhone`)
- `src/integrations/waha/client.ts:105-149,534-560,1104-1121` (tambah `setFavorites`, mock list)
- `src/services/whatsapp-favorites.service.ts:121-375` (refactor lock internal, outbound `setFavoriteForConversation`, status conflict)
- `tests/setup.ts` (bila perlu mock method baru; delegate existing sudah ada di `:555-599`)
- test unit/integration terkait.

**Micro-tasks:**
- 3.1 Schema + migrasi:
  - `prisma/schema.prisma` setelah `sync_pin_to_whatsapp Boolean @default(false)` (`:922`) tambahkan:
    ```prisma
    // Sinkronisasi Favorites sistem -> WhatsApp (App State full-list). Default OFF.
    // Mutasi full-list berisiko (overwrite daftar + device_removed); lihat KNOWN_ISSUES #414.
    sync_favorites_to_whatsapp Boolean @default(false)
    ```
  - Buat `prisma/migrations/20261228130000_add_tenant_sync_favorites_whatsapp/migration.sql`:
    ```sql
    -- Opt-in per tenant: outbound Favorites (full-list) ke WhatsApp via WAHA overlay.
    ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "sync_favorites_to_whatsapp" BOOLEAN NOT NULL DEFAULT false;
    ```
  - Terapkan lokal setelah approval: `npx prisma migrate deploy`, `npx prisma generate` (JANGAN `--no-engine`), drift check `npx prisma migrate diff --from-url "$env:DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --script` → `-- This is an empty migration.` (isi `DATABASE_URL` dari `.env` tanpa mencetak).
- 3.2 `waba.subroute.ts`:
  - GET response `:84-86`: tambah `syncFavoritesToWhatsApp: !!(tenant as any)?.sync_favorites_to_whatsapp,`.
  - PATCH body type `:300-302`: tambah `sync_favorites_to_whatsapp?: boolean;`; destructure `:315-317`; validation `:322-327` + `if (sync_favorites_to_whatsapp !== undefined && typeof sync_favorites_to_whatsapp !== 'boolean') return 400 { error: 'sync_favorites_to_whatsapp harus boolean.' }`; update `data` `:335-336`; audit payload `:376-378`; response data `:386-390` tambah `syncFavoritesToWhatsApp`.
- 3.3 `domain/favorites-list.ts`:
  - Tambah `export const FAVORITES_MAX_ITEMS = 100;`
  - Tambah:
    ```ts
    /** Cocokkan nama label internal Favorites (case-insensitive, toleran mark tak terlihat). */
    export function isFavoritesLabelName(name: unknown): boolean {
      const normalized = String(name ?? '')
        .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
        .trim()
        .toLowerCase();
      return normalized === FAVORITES_LABEL_NAME.toLowerCase();
    }
    ```
  Acceptance: pure, tanpa Prisma/HTTP; test kasus `Favorites`, `favorites`, ` Favorites `, `\u200eFavorites`, `Favorite` → false.
- 3.4 `label-identity.service.ts` tambah method setelah `resolvePhoneForLid`:
  ```ts
  /** Resolve LID dari nomor HP customer: DB whatsapp_lid_map -> WAHA /lids/pn/{phone} (lalu persist). Null bila belum ada. */
  async resolveLidForPhone(tenantId: string, phone: string): Promise<{ lid: string; source: 'db' | 'waha_lids' } | null> {
    const digits = normalizePhoneDigits(phone);
    if (digits.length < 8) return null;
    try {
      const row = await prisma.whatsappLidMap.findFirst({
        where: { tenant_id: tenantId, phone: digits },
        orderBy: { updated_at: 'desc' },
        select: { lid: true },
      });
      const clean = row?.lid ? normalizeLidJid(row.lid) : '';
      if (clean) return { lid: clean, source: 'db' };
    } catch (err: any) {
      console.warn('[LABEL IDENTITY] DB baca phone->lid gagal:', err?.message || err);
    }
    try {
      const client = await getWahaClientForTenant(tenantId);
      const lookup = await client.getLidLookupForPhone(digits);
      if (lookup?.ok && lookup.lid) {
        const clean = normalizeLidJid(lookup.lid);
        if (clean) {
          await this.persistLidMapping(tenantId, clean, digits, 'waha_lids');
          return { lid: clean, source: 'waha_lids' };
        }
      }
    } catch (err: any) {
      console.warn('[LABEL IDENTITY] lookup phone->lid gagal:', err?.message || err);
    }
    return null;
  }
  ```
  Acceptance: tidak throw; test DB hit, DB miss+WAHA hit persist, WAHA gagal → null.
- 3.5 `WahaClient`:
  - Interface `IWahaClient` `:145-148` tambah:
    ```ts
    /** Outbound full-list favorites (App State regular_high). Opsional agar driver lain tidak patah. */
    setFavorites?(ids: string[], expectedIds?: string[]): Promise<WahaFavoritesWriteResult>;
    ```
    (export tipe `WahaFavoritesWriteResult` di atas interface):
    ```ts
    export type WahaFavoritesWriteResult =
      | { ok: true; ids: string[]; count: number }
      | { ok: false; conflict: true; ids?: string[]; count?: number; error: string }
      | { ok: false; conflict?: false; error: string; status?: number };
    ```
  - Property mock dekat `mockPinnedChats` (`:691`): `public mockFavoriteIds: string[] = [];` dan ubah `getFavoriteChatIds` mock (`:1105`) menjadi `if (this.shouldMock) return { ok: true, ids: [...this.mockFavoriteIds] };` (tetap `[]` saat awal; test lama `ids:[]` tetap PASS).
  - Implementasi `setFavorites` setelah `getFavoriteChatIds` (`:1121`):
    ```ts
    public async setFavorites(ids: string[], expectedIds?: string[]): Promise<WahaFavoritesWriteResult> {
      const list = Array.isArray(ids) ? ids.map((x) => String(x || '').trim()).filter(Boolean) : null;
      if (!list) return { ok: false, error: 'ids wajib array.' };
      if (this.shouldMock) {
        this.mockFavoriteIds = [...list];
        return { ok: true, ids: [...list], count: list.length };
      }
      try {
        const body: any = { ids: list };
        if (Array.isArray(expectedIds)) body.expectedIds = expectedIds;
        const response = await this.runSerialized(() =>
          this.withRetry('setFavorites', () =>
            axios.put(`${this.baseUrl}/api/${this.session}/chats/favorites`, body, { headers: this.headers, timeout: Math.max(this.timeoutMs, 15000) })
          )
        );
        const data = response.data || {};
        const raw = Array.isArray(data) ? data : (data.ids ?? data.favorites ?? list);
        const out = (Array.isArray(raw) ? raw : []).map((x: any) => (typeof x === 'string' ? x : x?.id)).filter((x: any) => typeof x === 'string' && x);
        return { ok: true, ids: out, count: typeof data.count === 'number' ? data.count : out.length };
      } catch (error: any) {
        const status = error?.response?.status;
        const data = error?.response?.data || {};
        if (status === 409) {
          const raw = Array.isArray(data.ids) ? data.ids : (Array.isArray(data.currentIds) ? data.currentIds : []);
          return { ok: false, conflict: true, ids: raw, count: raw.length, error: data.message || 'Favorites berubah di perangkat lain.' };
        }
        console.warn('[WAHA API ERROR] setFavorites gagal:', status || error?.code || 'error');
        return { ok: false, error: data.message || error?.message || 'waha_error', status };
      }
    }
    ```
  Acceptance: guard `waha-label-ban-invariant` tetap PASS (nama method bukan mutasi label); mock tidak memanggil axios; test baru untuk 409/500/ok.
- 3.6 `whatsapp-favorites.service.ts`:
  - Import `isFavoritesLabelName, FAVORITES_MAX_ITEMS` dan `logBestEffortError` existing; import `WahaFavoritesWriteResult` optional type.
  - Perluas `ApplyFavoritesListResult.status` dengan `'conflict'`; tambah opsi `expectedCurrentIds?: string[]` pada argumen `applyFavoritesList`.
  - Refactor: pisahkan isi lock menjadi `private async applyFavoritesListLocked(args)` agar bisa dipanggil internal; `applyFavoritesList` hanya membungkus `runExclusive` lalu memanggil locked. Di dalam locked **setelah stale guard** (atau sebelum stale guard) baca current favorite JIDs (`prisma.whatsappFavorite.findMany({where:{tenant_id:tenantId}, orderBy:{position:'asc'}, select:{jid:true}})`) lalu bila `expectedCurrentIds` diberikan dan array tidak identik → return `{ status:'conflict', stored: current.length, projected:0, unresolved:0, reason:'baseline_mismatch' }` **tanpa write**. Pastikan test lama yang memakai mock `findMany` default `[]` tidak berubah hasil.
  - Tambah tipe hasil `SetFavoriteResult`:
    ```ts
    export type SetFavoriteResult =
      | { status: 'ok'; isFavorite: boolean; wahaSync: 'ok'; message: string }
      | { status: 'already'; isFavorite: boolean; wahaSync: 'already'; message: string }
      | { status: 'disabled'; wahaSync: 'disabled'; message: string }
      | { status: 'not_found' }
      | { status: 'no_phone' }
      | { status: 'limit'; max: number }
      | { status: 'conflict'; wahaSync: 'conflict'; message: string }
      | { status: 'failed'; wahaSync: 'failed'; message: string };
    ```
  - Tambah `async setFavoriteForConversation(tenantId, conversationId, desiredIsFavorite: boolean): Promise<SetFavoriteResult>` dengan alur eksplisit:
    1. Query `prisma.tenant.findUnique({where:{id:tenantId}, select:{sync_favorites_to_whatsapp:true, whatsapp_provider:true}})`; `!sync_favorites_to_whatsapp` atau `whatsapp_provider==='WABA'` → `disabled` (tanpa panggilan WAHA/DB write).
    2. Query conversation tenant-scoped + customer phone (`prisma.conversation.findFirst({where:{id:conversationId, tenant_id:tenantId}, select:{id:true, customer:{select:{phone:true}}}})`); null → `not_found`; phone kosong/`@g.us` → `no_phone`.
    3. `digits = phone.replace(/\D/g,'')`; `lidRes = await labelIdentityService.resolveLidForPhone(tenantId, digits)` (catch → null); candidate `[lidRes?.lid, `${digits}@s.whatsapp.net`]`.
    4. Ambil current JIDs ordered dari `getStoredFavorites(tenantId)` (normalisasi via `normalizeFavoriteJid`, buang null). `matches = current.filter(jid => candidates.includes(jid) || phoneDigitsFromFavoriteJid(jid) === digits)`.
       - `desiredIsFavorite === true && matches.length > 0` → heal: `await this.applyFavoritesList({tenantId, rawList: current, source:'admin', eventTimestamp:null})`; return `{status:'already', isFavorite:true, wahaSync:'already', message:'Percakapan sudah ada di Favorit WhatsApp.'}`.
       - `desiredIsFavorite === false && matches.length === 0` → heal sama; return `{status:'already', isFavorite:false, wahaSync:'already', message:'Percakapan sudah tidak ada di Favorit WhatsApp.'}`.
       - `desiredIds = desiredIsFavorite ? [...current, lidRes?.lid ?? `${digits}@s.whatsapp.net`] : current.filter(j => !matches.includes(j))` (dedupe, pertahankan urutan existing; **jangan** rewrite urutan lain).
       - Bila `desiredIds.length > FAVORITES_MAX_ITEMS` → `{status:'limit', max:100}` (tanpa WAHA).
    5. `client = await getWahaClientForTenant(tenantId)`; `if (typeof (client as any).setFavorites !== 'function') return failed`; panggil `const res = await (client as any).setFavorites(desiredIds, current)`.
    6. Bila `res.ok === false && res.conflict` → jangan tulis lokal; best-effort `void this.reconcileFromWaha(tenantId,'admin_sync')` (atau panggil langsung setelah return; pastikan tidak nested lock); return `{status:'conflict', wahaSync:'conflict', message:'Favorit berubah di perangkat lain. Daftar disegarkan; silakan coba lagi.'}`.
    7. Bila `res.ok === false` → return `{status:'failed', wahaSync:'failed', message:'WAHA gagal menyinkronkan favorit; perubahan dibatalkan.'}` tanpa mutasi lokal.
    8. Bila `res.ok === true`: panggil `this.applyFavoritesList({tenantId, rawList: res.ids, source:'admin', eventTimestamp:null, expectedCurrentIds: current})`. Bila hasil `conflict` → jangan timpa; best-effort `reconcileFromWaha`; return `{status:'conflict', ...}`. Bila `applied|empty_clear|partial` → return `{status:'ok', isFavorite: desiredIsFavorite, wahaSync:'ok', message: desiredIsFavorite ? 'Percakapan ditambahkan ke Favorit WhatsApp.' : 'Percakapan dihapus dari Favorit WhatsApp.'}`.
    9. Semua catch → log tanpa JID/telepon mentah; return `{status:'failed', ...}` (fail-closed).
  - `getStoredFavorites` existing dipakai; jangan campur lock `favorites-sync` dengan `label-state` (sudah nested di apply).
  Acceptance: flag OFF → nol panggilan `getWahaClientForTenant`/WAHA/DB write; `applyFavoritesList` tetap idempoten; status conflict tidak menimpa; label projection terpanggil di jalur ok/already.
- 3.7 Tests adversarial (wajib, bukan hanya happy path):
  - `tests/unit/favorites-list.test.ts`: helper `isFavoritesLabelName` (4+ variasi), `FAVORITES_MAX_ITEMS=100`.
  - `tests/unit/label-identity-lid.test.ts` (atau file existing yang cocok): `resolveLidForPhone` DB hit, WAHA fallback persist, WAHA error → null, phone invalid.
  - `tests/unit/waha-favorites-client.test.ts`: `setFavorites` PUT URL/body `{ids,expectedIds}`; response `{ids,count}`; HTTP 409 `{conflict:true,ids}`; HTTP 500 `{ok:false,status:500}`; mock mode updates `mockFavoriteIds` dan `getFavoriteChatIds` mengembalikan list; tidak throw.
  - `tests/unit/whatsapp-favorites-service.test.ts`: tambahkan minimal 18 kasus outbound:
    (a) flag OFF → disabled, `getWahaClientForTenant` tidak dipanggil, tidak ada write;
    (b) provider WABA → disabled;
    (c) conversation tidak ada → not_found;
    (d) tanpa phone → no_phone;
    (e) already favorite → already, tidak ada `setFavorites`, projection heal dipanggil;
    (f) already not favorite → already, tidak ada `setFavorites`;
    (g) add favorite via LID mapping → `setFavorites(desired, current)` full-list benar (append), apply snapshot dengan expectedCurrentIds=current, return ok;
    (h) add favorite tanpa LID mapping → fallback PN `@s.whatsapp.net` (sesuai keputusan open question; diverifikasi di E2E);
    (i) remove favorite matched `@lid` → desired excludes hanya JID itu, JID lain urutan tetap;
    (j) remove favorite matched PN (legacy) → terhapus;
    (k) add would exceed 100 → limit, tanpa `setFavorites`;
    (l) WAHA 409 → conflict, stored/labels tidak berubah, reconcile dipanggil;
    (m) WAHA throw/HTTP 500 → failed, stored/labels tidak berubah (fail-closed);
    (n) WA 200 tetapi saat apply current berubah (baseline mismatch) → conflict, tidak overwrite, reconcile dipanggil;
    (o) payload `res.ids` berisi urutan server → apply menyimpan urutan itu;
    (p) empty current + add first favorite → desired length 1;
    (q) current existing berisi `@g.us` + `@lid` → order dipertahankan saat remove;
    (r) tenant lookup error → failed tanpa throw.
  - Update test existing `whatsapp-favorites-service.test.ts`: mock `whatsappFavorite.findMany` default `[]`; pastikan `expectedCurrentIds` tidak mengubah test lama. Bila test baru membutuhkan `tenant.findUnique`, mock sesuai pola test pin (`tests/unit/whatsapp-pin-sync.test.ts:51-55`).
- 3.8 Jalankan:
  ```powershell
  Set-Location "C:\Users\User\Documents\chatbot AG"
  npm run typecheck
  npx vitest run tests/unit/favorites-list.test.ts tests/unit/whatsapp-favorites-service.test.ts tests/unit/waha-favorites-client.test.ts tests/unit/label-identity-lid.test.ts tests/unit/v3/waha-label-ban-invariant.test.ts tests/unit/customer-label-flag-sync.test.ts tests/unit/label-flag-domain.test.ts
  ```
  Acceptance: semua PASS; `npm run check:silent-catch` PASS.
**Verifikasi fase:** migrasi terpasang+drift empty; flag default false di DB; typecheck & test PASS.
**Regression gate:** test favorites/label/pin existing PASS; flag tidak mengubah perilaku inbound.
**Rollback Fase 3:** revert file via git; bila migrasi sudah diterapkan: `ALTER TABLE "tenants" DROP COLUMN IF EXISTS "sync_favorites_to_whatsapp";` (setelah backup) atau restore dump; jangan hapus tabel whatsapp_favorites existing.

---

### FASE 4 — App: API admin toggle favorite, SSE realtime, serializer `isFavorite`, webhook consistency + test (blast radius: endpoint/event; belum UI)

**Tujuan:** endpoint target-state favorite, SSE `favorites.updated`, field `isFavorite` di payload Live Chat, event handler/route publish SSE, test integration.

**File disentuh:**
- `src/routes/admin/favorites.subroute.ts` (tambah PATCH conversation favorite; publish SSE; audit)
- `src/services/live-chat-hub.service.ts:8-23` (tambah `'favorites.updated'`)
- `src/services/ingress/favorites-event.service.ts` (publish SSE setelah apply perubahan)
- `src/services/live-chat.serializer.ts:238-281` (tambah `isFavorite`)
- `src/services/live-chat.types.ts:36-41` (tambah `isFavorite?: boolean`)
- test: `tests/integration/favorites-admin.test.ts`, `tests/integration/webhook-favorites.test.ts`, `tests/unit/livechat-favorite-field.test.ts` (baru)

**Micro-tasks:**
- 4.1 `favorites.subroute.ts` tambah route:
  ```ts
  fastify.patch('/api/admin/live-chat/conversations/:id/favorite', async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = (request.body || {}) as { isFavorite?: boolean };
    const tenantId = resolveSessionTenantId(request);
    if (typeof body.isFavorite !== 'boolean') {
      return reply.status(400).send({ success: false, error: 'Body wajib memuat isFavorite (boolean).' });
    }
    const result = await whatsappFavoritesService.setFavoriteForConversation(tenantId, id, body.isFavorite);
    // map status -> HTTP + audit; publish SSE hanya untuk ok/already
    if (result.status === 'not_found') return reply.status(404).send({ success: false, error: 'Percakapan tidak ditemukan.' });
    if (result.status === 'no_phone') return reply.status(422).send({ success: false, error: 'Nomor WhatsApp pelanggan tidak ditemukan.' });
    if (result.status === 'limit') return reply.status(422).send({ success: false, code: 'FAVORITES_LIMIT', error: `Maksimal ${result.max} chat favorit di WhatsApp.` });
    if (result.status === 'disabled') return reply.status(409).send({ success: false, code: 'FAVORITES_SYNC_DISABLED', wahaSync: 'disabled', error: result.message });
    if (result.status === 'conflict') return reply.status(409).send({ success: false, code: 'FAVORITES_CONFLICT', wahaSync: 'conflict', error: result.message });
    if (result.status === 'failed') return reply.status(503).send({ success: false, code: 'FAVORITES_SYNC_FAILED', wahaSync: 'failed', error: result.message });
    try {
      const hub = getLiveChatHub();
      await hub.publish({ type: 'favorites.updated', tenantId, payload: { source: 'admin' } });
    } catch (err) { logBestEffortError('favorites_admin.sse', err, { tenantId }); }
    // auditService.logAdminAction action FAVORITES_TOGGLE targetId conversation id, payload {isFavorite, status, wahaSync}
    return reply.status(200).send({ success: true, isFavorite: result.isFavorite, wahaSync: result.wahaSync, message: result.message });
  });
  ```
  Acceptance: auth/RBAC sama dengan route admin lain (registered di `adminRoutes`); tidak akses Prisma langsung; tidak echo JID/telepon; audit no sensitive; semua status terpetakan.
- 4.2 `favorites.subroute.ts` POST `/api/admin/favorites/sync`: setelah `reconcileFromWaha` sukses (`status==='ok'`) publish SSE `favorites.updated` `{source:'admin_sync'}` best-effort; jangan ubah kontrak response existing.
- 4.3 `live-chat-hub.service.ts:8-23`: tambah `| 'favorites.updated'` di union `LiveChatHubEventType`.
- 4.4 `favorites-event.service.ts`: setelah `applyFavoritesList` return `res`, bila `res.status === 'applied' || res.status === 'empty_clear' || (res.status === 'partial' && (res.stored > 0 || res.projected > 0))` → publish SSE `favorites.updated` `{source:'webhook'}` best-effort try/catch log (jangan gagal webhook bila Redis mati). Jangan publish untuk `ignored`/`stale`/malformed. **Jangan** log JID.
  - Update `tests/integration/webhook-favorites.test.ts`: spy `getLiveChatHub().publish` (atau mock modul hub) agar tidak menyentuh Redis; assert publish dipanggil untuk applied dan tidak dipanggil untuk ignored/malformed/stale.
- 4.5 `live-chat.serializer.ts`: di dalam serializer, normalisasi labels:
  ```ts
  const customerLabels = c.customer?.labels?.map((cl: any) => cl.label || cl) || [];
  const isFavorite = customerLabels.some((l: any) => isFavoritesLabelName(l?.name));
  ```
  lalu di return (`:262`) gunakan `customerLabels,` dan tambah `isFavorite,` setelah `pinnedAt`/`isPinned`. Import `isFavoritesLabelName` dari `../domain/favorites-list`. Jangan mengubah field lain.
- 4.6 `live-chat.types.ts:36-41`: tambah `isFavorite?: boolean;` (setelah `customerLabels` atau dekat `isPinned`).
- 4.7 Test baru `tests/unit/livechat-favorite-field.test.ts`: serializer dengan `customer.labels=[{label:{id:'x',name:'Favorites',color:'#f00'}}]` → `isFavorite:true`, `customerLabels` memuat; tanpa label → `false`; label `Favorites` dengan LRM/zero-width → true; label lain `Hold` → false; memastikan `isPinned` tidak berubah.
- 4.8 Test `tests/integration/favorites-admin.test.ts` perluas: PATCH tanpa auth 401; body tidak boolean 400; `setFavoriteForConversation` spy return ok → 200 `{success:true,isFavorite,wahaSync:'ok'}` + publish SSE + audit; disabled → 409; conflict → 409; failed → 503; not_found 404; no_phone 422; limit 422; status `already` → 200 wahaSync already.
- 4.9 Regression:
  ```powershell
  npm run typecheck
  npm run build
  npm run check:reuse
  npm run check:architecture
  npm run check:silent-catch
  npx vitest run tests/unit/livechat-favorite-field.test.ts tests/integration/favorites-admin.test.ts tests/integration/webhook-favorites.test.ts tests/unit/whatsapp-favorites-service.test.ts tests/unit/waha-favorites-client.test.ts tests/unit/favorites-list.test.ts
  ```
  Acceptance: typecheck/build/gates PASS; tests PASS; bila architecture baseline route/import bertambah, update hanya lewat jalur resmi `--update-baseline --allow-update --allow-increase --reason=...` dan catat alasan; jangan longgarkan aturan.
**Verifikasi fase:** endpoint contract + SSE + serializer tests PASS; tidak ada panggilan WAHA saat flag OFF.
**Rollback Fase 4:** revert file fase via git; event SSE baru tidak dipancarkan; UI lama tidak rusak (field tambahan opsional). Tidak perlu rollback DB.

---

### FASE 5 — Dashboard UI: menu konteks Favorite, ikon Pin+Favorite header mobile, hook, SSE, toggle Settings + gate UI (blast radius: bundle dashboard)

**Tujuan:** UI/UX ala pin/unpin: menu konteks (klik kanan desktop / tahan mobile yang sudah ada) berisi Pin/Unpin + Favorite/Unfavorite (ikon hati), ikon Pin + Favorite (love) di header Live Chat mobile, state sinkron, feedback via `useUiFeedback`, tanpa halaman/komponen baru.

**File disentuh (tidak ada file komponen/halaman baru; tidak perlu ADR):**
- `packages/admin-dashboard/src/types/livechat.ts:68-75` tambah `isFavorite?: boolean;`
- `packages/admin-dashboard/src/hooks/useLiveChatThreads.ts:250-316,485-521` tambah `favoritePendingId`, `handleToggleFavorite`, return.
- `packages/admin-dashboard/src/hooks/useLiveChatSse.ts:105-130` tangani `favorites.updated` → `loadChats(true)`; pastikan dependency effect memuat `loadChats` (tidak ada perubahan lain).
- `packages/admin-dashboard/src/components/livechat/LiveChatMessageContextMenu.tsx:15-26,74-127,216-242` tambah prop `onToggleFavorite`, `favoritePendingId`; tambah button Heart di mobile & desktop.
- `packages/admin-dashboard/src/components/livechat/LiveChatMessagePane.tsx:84-200,202-... ,517-590` tambah props `handleTogglePin`, `handleToggleFavorite`, `favoritePendingId`; tambah strip mobile `lg:hidden` ikon Pin + Heart di bawah header row.
- `packages/admin-dashboard/src/components/livechat/LiveChatModals.tsx:81-92,158-169,456-469` teruskan props baru ke context menu.
- `packages/admin-dashboard/src/pages/tenant/LiveChatMonitor.tsx:149-185,1102-... ,1366-1375` destructure & pass handler.
- Settings: `packages/admin-dashboard/src/pages/tenant/Settings.tsx:123-125,522,534-560,942-956` tambah state/handler flag & confirm; `packages/admin-dashboard/src/components/settings/WhatsAppProviderPanel.tsx:18,22-36,84-86,243-272` tambah props + kartu toggle Favorites (ikon `Heart`).
- Nota: tidak ada komponen UI baru → tidak ada entri `ui-registry.json` baru; gunakan ulang komponen existing. Bila executor memutuskan membuat komponen baru, WAJIB daftarkan `ui-registry.json` dan pakai primitif `components/ui`/`common` (hindari; lebih baik inline di file existing).

**Micro-tasks:**
- 5.1 `types/livechat.ts`: tambah `isFavorite?: boolean;` setelah `pinnedAt`.
- 5.2 `useLiveChatThreads.ts`:
  - Tambah state `const [favoritePendingId, setFavoritePendingId] = useState<string | null>(null);` dan ref `favoritePendingRef` agar double-tap tidak mengirim dua request.
  - Tambah `handleToggleFavorite` mengikuti `handleTogglePin` (`:250-288`) tetapi **fail-closed**:
    ```ts
    const handleToggleFavorite = useCallback(async (chat: LiveChatItem) => {
      if (favoritePendingRef.current === chat.conversationId) return;
      favoritePendingRef.current = chat.conversationId;
      setFavoritePendingId(chat.conversationId);
      const target = !chat.isFavorite;
      try {
        const res: any = await apiRequest(`/api/admin/live-chat/conversations/${chat.conversationId}/favorite`, {
          method: 'PATCH',
          body: JSON.stringify({ isFavorite: target }),
        });
        if (res?.success === false) {
          toast(res?.error || 'Gagal mengubah favorit.', 'error');
          void refreshChatItem(chat.conversationId);
          return;
        }
        const next = typeof res?.isFavorite === 'boolean' ? res.isFavorite : target;
        setChats((prev) => prev.map((c) => c.conversationId === chat.conversationId ? { ...c, isFavorite: next } : c));
        // Ambil label customerLabels + isFavorite terbaru dari server (SSE juga memicu loadChats).
        void refreshChatItem(chat.conversationId);
        if (res?.wahaSync === 'already') {
          toast(res?.message || (next ? 'Percakapan sudah ada di Favorit WhatsApp.' : 'Percakapan sudah tidak ada di Favorit WhatsApp.'), 'info');
        } else {
          toast(next ? 'Percakapan ditambahkan ke Favorit.' : 'Percakapan dihapus dari Favorit.', 'success');
        }
      } catch (err: any) {
        toast(err?.message || 'Gagal mengubah favorit.', 'error');
        // fail-closed: jangan ubah state lokal; paksa muat kebenaran server
        void refreshChatItem(chat.conversationId);
      } finally {
        favoritePendingRef.current = null;
        setFavoritePendingId(null);
      }
    }, [refreshChatItem, toast]);
    ```
  - Return tambah `handleToggleFavorite, favoritePendingId` di `:485-521`.
- 5.3 `useLiveChatSse.ts`: di `onEvent` sebelum `conversation.updated` (sekitar `:105-120`) tambah:
  ```ts
  if (type === 'favorites.updated') {
    // Favorite berubah dari HP/admin lain: muat ulang daftar agar isFavorite + customerLabels segar.
    loadChats(true);
    return;
  }
  ```
  Acceptance: tipe event baru tidak mengganggu switch existing; pastikan `loadChats` ada di dependency effect (cek akhir file).
- 5.4 `LiveChatMessageContextMenu.tsx`:
  - Import `Heart` dari `lucide-react` (`:3-12`).
  - Props `:15-26`: `onToggleFavorite: (chat: any) => void; favoritePendingId?: string | null;` dan destructure.
  - Mobile button setelah tombol Pin (`:75-82`):
    ```tsx
    <button
      type="button"
      onClick={() => { const c = contextMenu.chat; onClose(); onToggleFavorite(c); }}
      disabled={favoritePendingId === contextMenu.chat.conversationId}
      aria-pressed={!!contextMenu.chat.isFavorite}
      className="w-full px-3.5 py-3 text-left rounded-xl bg-surface-2 hover:bg-fill-1 active:bg-fill-2 flex items-center space-x-3 transition font-medium text-xs text-ink cursor-pointer disabled:opacity-50"
    >
      <Heart size={16} className={contextMenu.chat.isFavorite ? 'text-rose-500 fill-current' : 'text-ink-2'} />
      <span>{contextMenu.chat.isFavorite ? 'Hapus dari Favorit' : 'Tambahkan ke Favorit'}</span>
    </button>
    ```
  - Desktop button setelah tombol Pin (`:217-224`) dengan `size={14}`, class `... py-2.5 ...`, teks sama, `onClose()` sebelum `onToggleFavorite`.
  Acceptance: tombol punya teks (bukan ikon-saja) → gate a11y tidak naik; tap target mobile `py-3` ≥44px; `aria-pressed`; tidak ada `window.confirm/alert`.
- 5.5 `LiveChatMessagePane.tsx`:
  - Props `:84-200`: tambah `handleTogglePin: (chat: LiveChatItem) => Promise<void> | void; handleToggleFavorite: (chat: LiveChatItem) => Promise<void> | void; favoritePendingId?: string | null;`; destructure.
  - Import `Heart` (dan `Pin` sudah ada di `:15`).
  - Setelah baris header utama (setelah `</div>` penutup baris flex di sekitar `:590`, sebelum penutup header `:591`), tambah strip mobile:
    ```tsx
    <div className="lg:hidden flex items-center gap-2 pt-1.5">
      <button
        type="button"
        onClick={() => handleTogglePin(selectedChat)}
        aria-pressed={!!selectedChat.isPinned}
        className={`flex-1 min-h-[44px] px-2.5 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition active:scale-95 cursor-pointer ${selectedChat.isPinned ? 'bg-accent-soft border-accent/40 text-accent' : 'bg-surface-2 border-divider text-ink-2'}`}
      >
        <Pin size={15} className={selectedChat.isPinned ? 'fill-current' : ''} />
        <span>{selectedChat.isPinned ? 'Lepas Sematan' : 'Sematkan'}</span>
      </button>
      <button
        type="button"
        onClick={() => handleToggleFavorite(selectedChat)}
        disabled={favoritePendingId === selectedChat.conversationId}
        aria-pressed={!!selectedChat.isFavorite}
        className={`flex-1 min-h-[44px] px-2.5 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition active:scale-95 cursor-pointer disabled:opacity-50 ${selectedChat.isFavorite ? 'bg-rose-50 dark:bg-rose-950/30 border-rose-300 dark:border-rose-800 text-rose-600 dark:text-rose-300' : 'bg-surface-2 border-divider text-ink-2'}`}
      >
        <Heart size={15} className={selectedChat.isFavorite ? 'text-rose-500 fill-current' : ''} />
        <span>{selectedChat.isFavorite ? 'Hapus Favorit' : 'Favoritkan'}</span>
      </button>
    </div>
    ```
  Acceptance: tombol terlihat hanya < `lg` (mobile/tablet), min-h 44px, ada teks + aria-pressed, `title`/`aria-label` boleh ditambah; tidak menutupi tab lain; tidak memecah desktop header. **Jangan** menambah ikon pin/favorite ke desktop header (desktop memakai menu konteks + badge existing) kecuali user minta.
- 5.6 `LiveChatModals.tsx`: props `:81-92` tambah `handleToggleFavorite: (chat: LiveChatItem) => Promise<void>; favoritePendingId?: string | null;`; destructure `:158-169`; render context menu `:458-469` tambah `onToggleFavorite={handleToggleFavorite} favoritePendingId={favoritePendingId}`.
- 5.7 `LiveChatMonitor.tsx`: destructure dari hook (`:164-165`) tambah `handleToggleFavorite, favoritePendingId`; pass ke `LiveChatMessagePane` (`:1102-...`) `handleTogglePin={handleTogglePin} handleToggleFavorite={handleToggleFavorite} favoritePendingId={favoritePendingId}`; pass ke `LiveChatModals` (`:1366-1375`) `handleToggleFavorite={handleToggleFavorite} favoritePendingId={favoritePendingId}`.
- 5.8 Settings flag UI:
  - `Settings.tsx`: state `syncFavoritesToWhatsApp`, `togglingSyncFavorites`; load `setSyncFavoritesToWhatsApp(Boolean(d.syncFavoritesToWhatsApp))` di `:522` area; handler `handleToggleSyncFavorites` mirip `handleToggleSyncPin` (`:534-560`) dengan `confirm` (dari `useUiFeedback`) menjelaskan risiko full-list overwrite + App State `device_removed`; PATCH body `{ sync_favorites_to_whatsapp: newVal }`; set state dari `res.data?.syncFavoritesToWhatsApp`; toast sukses/gagal; pass props ke `WhatsAppProviderPanel` di `:942-956`.
  - `WhatsAppProviderPanel.tsx`: import `Heart`; props `:34-36` tambah `syncFavoritesToWhatsApp?: boolean; togglingSyncFavorites?: boolean; handleToggleSyncFavorites?: (val:boolean)=>void;`; destructure; render kartu baru setelah kartu Pin (`:243-272`) dengan `ToggleSwitch` label `'FAVORIT WHATSAPP AKTIF'`/`'FAVORIT LOKAL SAJA'`, `title="Toggle Sinkronisasi Favorites ke WhatsApp"`, dan teks peringatan yang sama (inbound tetap jalan; outbound full-list menimpa daftar; risiko App State).
  Acceptance: tidak ada `window.confirm/alert`; semua pakai `confirm`/`toast`; toggle gagal mengembalikan state; `ToggleSwitch` existing.
- 5.9 Build & gate dashboard:
  ```powershell
  Set-Location "C:\Users\User\Documents\chatbot AG\packages\admin-dashboard"
  npm run build
  npm run check:design
  npm run check:ui-reuse
  ```
  Acceptance: `tsc` + `vite build` exit 0; semua check PASS (a11y baseline tidak boleh naik; bila turun boleh `--update` hanya sesuai prosedur). Catat `ui-registry.json` tidak berubah (tidak ada komponen baru) — bila executor membuat file komponen baru, wajib daftar + jalankan ulang check.
- 5.10 Smoke UI lokal (setelah rebuild dashboard, restart bot app sesuai README): buka `/admin` Live Chat desktop & mobile viewport; cek menu konteks Pin + Favorite; klik kanan desktop; long-press 450ms mobile; lihat tombol Pin/Favorit di header mobile; keyboard/aria; tidak ada console error. Catat bukti di `waha-pin\logs\fav2-f5-ui.txt`.
**Verifikasi fase:** build/gate PASS; smoke UI PASS; tidak ada page/komponen baru.
**Regression gate:** `check:design`, `check:ui-reuse`, `npm run build` (dashboard) PASS; baseline a11y tidak naik.
**Rollback Fase 5:** revert file dashboard via git + rebuild dashboard; flag UI kembali tanpa kartu Favorites; tidak ada perubahan DB/overlay.

---

### FASE 6 — E2E lokal dua arah + regresi penuh + monitoring sesi (blast radius: data lokal nomor internal)

**Tujuan:** membuktikan toggle Favorite dari UI benar-benar menulis WhatsApp full-list (HP berubah), unfavorite menghapus, perubahan HP tetap masuk dan UI realtime, flag OFF fail-closed, konflik/limit/error aman, sesi WAHA WORKING.

**Prasyarat:** approval user untuk flag ON + uji chat internal; backup segar; dashboard sudah dibuild; app dev/server lokal memakai DB lokal; **jangan** pakai chat pelanggan. Catat conversationId & phone internal yang disetujui.

**Matriks uji (catat ke `waha-pin\logs\fav2-f6-e2e-<ts>.md`):**
| # | Skenario | Acceptance |
|---|---|---|
| E1 | Flag OFF (default): PATCH favorite `true` via UI/API | HTTP 409 `FAVORITES_SYNC_DISABLED`; 0 request `PUT /chats/favorites` di WAHA; `whatsapp_favorites`/labels tidak berubah; UI toast error, ikon tidak berubah |
| E2 | Set flag ON via Settings toggle (confirm) | PATCH `/api/admin/whatsapp-provider` 200 `syncFavoritesToWhatsApp:true`; DB `t`; tidak ada error |
| E3 | UI toggle Favorite pada chat internal yang belum favorit | `setFavorites` PUT body `{ids:[...current, targetLid], expectedIds: current}`; WAHA 200; store `favorites` bertambah; app `whatsapp_favorites`+label projection bertambah; HP user melihat chat masuk Favorit; UI heart filled + badge/refresh; SSE `favorites.updated` |
| E4 | UI toggle Unfavorite chat yang sama | PUT full-list tanpa JID tersebut; HP favorite hilang; DB row & label hilang; UI heart kosong; tidak ada JID lain hilang |
| E5 | HP Add to Favorites (chat internal lain) | event inbound `favorites.update` → webhook → DB/proyeksi; SSE `favorites.updated` → UI menampilkan favorit tanpa reload manual; `last_event_at` tercatat |
| E6 | HP Remove Favorite | sama, UI heart hilang; label hilang |
| E7 | Double-click/tap cepat pada tombol Favorite | hanya 1 PATCH/PUT (pending guard); tidak ada duplikat; state akhir konsisten |
| E8 | Dua perubahan bersamaan (HP ubah saat UI PUT) | WAHA `expectedIds` mismatch → 409 → app status conflict → tidak ada overwrite lokal; reconcile memuat state HP; UI toast + refresh |
| E9 | Favorit sudah 100 lalu add | HTTP 422 `FAVORITES_LIMIT`; 0 PUT; UI toast; data tidak berubah |
| E10 | WAHA down/stop saat toggle UI | HTTP 503 `FAVORITES_SYNC_FAILED`; stored/labels tidak berubah (fail-closed); UI toast error; setelah WAHA hidup, syncing lagi berhasil |
| E11 | Customer tanpa mapping LID (JP: fallback PN `@s.whatsapp.net`) | catat apakah WA menerima/abaikan; bila tidak diterima, STOP outbound untuk customer tanpa LID, catat di KNOWN_ISSUES, keputusan open question; jangan kirim ke chat pelanggan |
| E12 | Webhook duplicate/out-of-order setelah outbound | event sama idempoten; stale timestamp → `stale`, state tidak regresi; tidak ada loop echo karena overlay tidak emit event own write |
| E13 | Variasi payload nyata: list campuran `@lid`+`@g.us`+`@s.whatsapp.net`, duplikat, JID device `:12`, list kosong (clear) | parser/normalizer menolak device, dedupe, order; clear hanya lewat full-list kosong (OP.SET), bukan OP.REMOVE |
| E14 | Parafrase/multi-device: toggle dari UI dengan tiga cara (klik kanan desktop, long-press mobile, tombol header mobile); judul/tooltip/aria; viewport 375px | semua memicu aksi yang sama; tap target ≥44px; tidak ada horizontal overflow; menu bottom sheet safe-area; `prefers-reduced-motion` tidak wajib |
| E15 | Keamanan sesi pasca semua uji | `docker logs clinic-waha` 0 `device_removed/stream:error/invalid wire/Failed to decode`; sesi `default` WORKING; 0 `OP.REMOVE` di log/kode; flag dikembalikan OFF setelah uji (kecuali user minta tetap ON) |
| E16 | Guard image & test penuh | guard v6 PASS di image aktif; contract favorites/pin/label PASS; typecheck/build/gates + test relevan PASS |

**Micro-tasks:**
- 6.1 Backup segar + baseline DB (`whatsapp_favorites`, `customer_labels` Favorites) sebelum E1.
- 6.2 Jalankan E1–E7 berurutan pada chat internal, jeda minimal 180 detik antar mutasi App State (ikuti kebiasaan uji pin), cek log/HTTP/DB/HP tiap langkah.
- 6.3 Jalankan E8–E13 via API/kontrol lokal (jangan mengirim mutasi ke chat pelanggan; untuk simulasi konflik boleh update DB/WAHA store? **Jangan** memalsukan store produksi; lebih baik gunakan dua permintaan berurutan cepat atau mode mock unit; E8 boleh diuji dengan unit test + injeksi event webhook lokal, bukan mutasi liar).
- 6.4 E14: uji UI manual desktop + mobile viewport (375px) di browser; catat screenshot/teks; pastikan `useUiFeedback` (bukan alert).
- 6.5 Cleanup: kembalikan flag `sync_favorites_to_whatsapp=false` (default aman) via Settings/PATCH; jangan hapus favorite milik user tanpa izin; bila ada favorite QA, daftar dan tunggu instruksi.
- 6.6 Regression penuh:
  ```powershell
  Set-Location "C:\Users\User\Documents\chatbot AG"
  npm run typecheck
  npm run build
  npm run check:reuse
  npm run check:architecture
  npm run check:silent-catch
  npm test
  ```
  Acceptance: semua gate exit 0; failure yang diklaim pre-existing wajib dibuktikan revert-and-rerun sesuai AGENTS.md; simpan log `waha-pin\logs\fav2-f6-final-<ts>.txt`.
- 6.7 Observasi 10–30 menit pasca uji: log WAHA bersih, sesi WORKING, app log tanpa `P2022`/unhandled/FATAL, webhook normal, flag OFF.
**Verifikasi fase:** E1–E16 PASS (E11 jika PN fallback gagal → catat keputusan terpisah, jangan lanjut sebagai sukses diam-diam).
**Regression gate:** semua gate + full test PASS; guard v6 PASS.
**Rollback Fase 6:** flag OFF; bila data uji merusak: restore dump backup Fase 0/6; image rollback ke anchor Fase 2 (`clinic-waha-pre-favout-<ts>`); app rollback git; volume sesi hanya restore dengan izin user.

---

### FASE 7 — Dokumentasi, Known Issues, Feature Inventory, SWITCH-WAHA, Changelog

**File disentuh:**
- `docs/KNOWN_ISSUES.md` — tambah entri baru di atas (setelah #413, sebelum #412): `## 414. [WAHA/Favorites] Sinkronisasi Favorites Dua Arah + UI Pin/Favorite Live Chat (2026-12-28, OPEN — lokal)`. Isi: status lokal belum deploy; inbound existing; outbound baru via flag `sync_favorites_to_whatsapp` default OFF; overlay image baru & guard v6; endpoint WAHA `PUT /api/:session/chats/favorites` (full-list, max 100, expectedIds→409, OP.SET tanpa OP.REMOVE); endpoint app `PATCH /api/admin/live-chat/conversations/:id/favorite`; SSE `favorites.updated`; UI menu konteks + header mobile; fail-closed; risiko App State/device_removed; hasil E1–E16; open items (PN fallback, multi-tenant runtime, label Favorites dihapus).
  - Juga perbarui status plan lama `plans/2026-12-28-favorites-sync-via-overlay-plan.md`: catat Fase 6 (outbound) kini dikerjakan di plan ini; Fase 7 docs inbound digabung di sini; **jangan hapus/rewrite plan lama**.
- `docs/FEATURE_INVENTORY.md` — tambah baris fitur Favorites (inbound + outbound + UI) dan kronologi 2026-12-28; sebut endpoint API, flag, event, tabel, komponen UI existing yang diperluas (bukan halaman baru).
- `docs/WAHA_LABEL_GUIDANCE.md` — tambah bagian Favorites outbound: bedakan label predefined id 2 vs `favoritesAction` field 56; flag & endpoint; guard v6; jangan pakai OP.REMOVE; cara rollback image.
- `C:\Users\User\Documents\waha-pin\SWITCH-WAHA.md` — tambah image `waha-pin:2026.11.1-lid-label-fav-out`, anchor rollback `clinic-waha-pre-favout-<ts>`, guard v6, catatan event session wajib tetap memuat `favorites.update` + label events, prosedur rollback.
- `CHANGELOG.md` — entri `[Unreleased]` 2026-12-28: ringkasan outbound+UI, bukti test, status lokal belum deploy.
- Cek `docs/MODULE_INDEX.md` tidak perlu entri baru (tidak ada modul/file halaman baru); bila executor membuat file route baru, wajib update MODULE_INDEX.

**Micro-tasks:** 7.1–7.5 edit docs di atas; 7.6 jalankan `npm run typecheck`, `npx vitest run tests/unit/v3/waha-label-ban-invariant.test.ts tests/unit/favorites-list.test.ts tests/unit/whatsapp-favorites-service.test.ts tests/integration/favorites-admin.test.ts tests/integration/webhook-favorites.test.ts tests/unit/livechat-favorite-field.test.ts`, `npm run check:architecture`; 7.7 pastikan tidak ada klaim terverifikasi palsu; semua path/angka sesuai Fase 0–6.
**Verifikasi fase:** docs akurat, gate PASS.
**Rollback Fase 7:** revert perubahan docs via git; backup `SWITCH-WAHA.md` sebelum edit.

---

## 4. Risks & rollback

| Risiko | Dampak | Mitigasi / rollback |
|---|---|---|
| R1 `favoritesAction` encode/proto/server menolak patch (H1/H3) | Outbound tidak jalan / error | Fase 0 verifikasi proto+`chatModify`; Fase 6 uji internal dulu; bila gagal STOP outbound, jangan pakai polling/fallback; catat #414 |
| R2 App State mutation memicu `device_removed`/logout (kelas #3197/#3227/#2940) | Sesi WhatsApp rusak | Flag default OFF; hanya aksi user eksplisit; full-list OP.SET tanpa OP.REMOVE; jeda ≥180 dtk antar mutasi; monitor log; rollback container anchor |
| R3 Full-list overwrite menimpa favorite perangkat lain | Kehilangan daftar favorit | UI menghitung dari mirror `whatsapp_favorites` + `expectedIds` optimistic conflict 409; tidak menulis lokal bila konflik; max 100; list kosong hanya jika user unfavorite item terakhir |
| R4 Resolusi LID salah / PN fallback tidak diterima | Favorit salah chat/duplikat | Resolve LID via `whatsapp_lid_map`/WAHA `/lids/pn`; cocokkan existing by LID/PN; fallback PN hanya dengan verifikasi E11; bila PN gagal → error fail-closed |
| R5 Race inbound vs outbound | State regresi/echo loop | Lock `favorites-sync:tenant` untuk apply; `expectedIds` di WAHA; overlay tidak emit event own write; `expectedCurrentIds` CAS di app; reconcile saat konflik |
| R6 Flag OFF namun UI tetap mengubah state | Mirror lokal beda dari WA | Service fail-closed di flag OFF; UI menampilkan toast error; `refreshChatItem` memuat truth |
| R7 SSE/Redis mati | UI tidak realtime | publish best-effort catch; endpoint response + `refreshChatItem` + `loadChats` fallback; boot reconcile tetap ada |
| R8 Label internal `Favorites` hilang/rename | `isFavorite` false meski source ada | `applyFavoritesList` `partial` warning; docs; jangan auto-create label; pertimbangkan proteksi nama sistem (open question) |
| R9 Guard/a11y/baseline gagal | Gate merah | Ikuti jalur resmi update baseline hanya dengan alasan; tombol baru wajib teks/aria-label; tidak menambah komponen/file halaman |
| R10 Migrasi/flags | DB drift / Prisma error | Migrasi `IF NOT EXISTS`; `migrate deploy` + `generate` (bukan `--no-engine`); drift check empty; backup dump |
| R11 Test flake/DB offline | Test merah palsu | Mock delegate existing; revert-and-rerun buktikan pre-existing; jangan longgarkan assertion |
| R12 Data pribadi JID/telepon di log | Privasi | Log hanya tenant/conversationId/count/status; jangan log JID/phone mentah; audit tanpa secret |

**Rollback total lokal (urutan):**
1. App: revert file Fase 3–5 via git + rebuild dashboard; bila flag migration sudah jalan: `ALTER TABLE "tenants" DROP COLUMN IF EXISTS "sync_favorites_to_whatsapp";` (setelah backup) atau restore dump `wa_clinic_db-pre-favtwo-<ts>.sql`; **jangan** drop `whatsapp_favorites` existing.
2. WAHA: `docker stop clinic-waha; docker rm clinic-waha; docker rename clinic-waha-pre-favout-<ts> clinic-waha; docker start clinic-waha`; verifikasi image kembali image sebelumnya & sesi WORKING. Jangan menyentuh volume kecuali darurat dengan izin user.
3. Overlay: pulihkan file `.bak-fav2-<ts>`; image baru boleh dihapus.
4. Docs: revert commit/docs.

## 5. Pertanyaan terbuka (butuh keputusan user sebelum eksekusi)
1. **Flag baru vs reuse `sync_pin_to_whatsapp`**: rekomendasi **flag baru `sync_favorites_to_whatsapp` default OFF** (risiko & semantik full-list berbeda dari pin; bisa dimatikan independen). Setuju?
2. **Perilaku flag OFF**: rekomendasi **fail-closed** (toggle ditolak 409 + toast; tidak ada perubahan lokal). Alternatif: izinkan perubahan lokal saja (tidak disarankan karena akan tertimpa event/reconcile berikutnya). Setuju fail-closed?
3. **Fallback PN bila LID belum terpetakan**: rekomendasi coba resolve LID dulu; bila tidak ada, pakai `@s.whatsapp.net` hanya jika E11 membuktikan diterima; bila tidak, tolak dengan error `no_lid` (fail-closed). Pilih?
4. **Semantik konflik**: rekomendasi `expectedIds` → 409 + auto reconcile + toast "coba lagi" (tanpa retry otomatis yang bisa menimpa perubahan HP). Setuju?
5. **Header mobile**: rekomendasi strip tombol Pin + Favorit (ikon+teks, min 44px) di bawah baris header pada `<lg`, bukan menambah ikon ke header actions yang sudah padat. Setuju?
6. **Batas 100 & urutan**: rekomendasi append favorit baru di akhir daftar, pertahankan urutan existing; tolak add ke-101 dengan 422. Setuju?
7. **OC/otorisasi**: route toggle mengikuti auth/RBAC admin Live Chat existing; apakah staff role tertentu boleh toggle favorite? (rekomendasi: sama dengan pin/unpin conversation).
8. **Label Favorites di list**: tetap tampil sebagai label chip existing (`customerLabels`) + ikon heart di menu/header; tidak menambah badge heart terpisah di list. Setuju?
9. **Dokumentasi plan lama**: rekomendasi plan ini menggantikan Fase 6 outbound di `plans/2026-12-28-favorites-sync-via-overlay-plan.md` dan menggabungkan Fase 7 docs; file plan lama tidak dihapus/diubah isinya kecuali catatan silang. Setuju?
