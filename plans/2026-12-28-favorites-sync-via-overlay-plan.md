# Plan: Sinkronisasi Favorites WhatsApp (Ikon Hati) via Overlay WAHA + App (LOKAL)

Tanggal: 2026-12-28 · Repo app: `C:\Users\User\Documents\chatbot AG` · Overlay WAHA: `C:\Users\User\Documents\waha-pin\overlay-2026.11.1` · Scope: **LOKAL saja** (deploy live di luar scope) · Planner tidak bisa menjalankan shell/docker (permission denied); seluruh klaim runtime wajib diverifikasi ulang di Fase 0.

## 1. Apa yang terjadi / bukti investigasi

### 1.1 Gejala
- Uji M5 (Plan `plans/2026-12-28-fix-hold-flag-customer-labels-sync.md`) gagal: aksi **"Add to Favorites"** (ikon hati) di HP tidak menghasilkan event `label.chat.added` maupun record apa pun di WAHA. Sebaliknya label custom Hold (WAHA id 7) berjalan penuh lewat `labelAssociationAction`.
- Label predefined WAHA id `2` bernama `‎Favorites` (mengandung LRM, type `3` = `LabelListType.FAVORITES`) memang ada di store WAHA, tetapi BUKAN jalur aksi ikon hati.
- Mapping internal DB `labels` name `Favorites` dengan `waha_label_id="2"` (dibuat Fase 0 plan sebelumnya) **tidak berfungsi** karena mekanismenya salah; mapping ini juga berisiko membuat outbound label sync mencoba menulis label id 2 bila flag `sync_labels_to_whatsapp` ON.

### 1.2 Fakta terverifikasi (kode & log)
| Fakta | Bukti |
|---|---|
| Overlay aktif hanya menimpa 3 file dist + Dockerfile | `waha-pin\overlay-2026.11.1\Dockerfile.overlay:1-4` (`api/chats.controller.js`, `core/abc/session.abc.js`, `core/engines/noweb/session.noweb.core.js`) |
| `chats.controller.js` overlay sudah memuat route pin kustom (preseden route didaftarkan lewat patch dist) | `overlay-2026.11.1\api\chats.controller.js:31-103` (method), `:327-352` (decorator `Post(':chatId/pin')`/`unpin`), `:366-373` (`@Controller('api/:session/chats')`) |
| `session.abc.js` overlay punya method abstrak pin; method non-noweb melempar `NotImplementedByEngineError` | `overlay-2026.11.1\core\abc\session.abc.js:400-417`, `:418-441` |
| Overlay noweb sudah punya helper LID pin/label dan emitter label | `overlay-2026.11.1\core\engines\noweb\session.noweb.core.js:1241-1457`, wiring event `:2058-2179` (label `:2167-2178`) |
| Baileys image adalah `@adiwajshing/baileys` GitHub fork (`github:devlikeapro/Baileys#fork-master-2026-04-28`) | `waha-2026.11.1\package.json:32` |
| Investigasi READ-ONLY sebelumnya membuktikan `favoritesAction` field 56 ada di proto Baileys, tidak ada handler di `chat-utils.js`, jatuh ke `else ... 'unprocessable update'`; `labelAssociationAction` field 15 generik | `waha-pin\logs\label-favorites-investigation.txt:74-107` (proto baris 5773/5774/5814; chat-utils 775-804, 820-870), `:127-137` (kesimpulan mekanisme) |
| `chat-utils.js` versi lama punya cabang `pinAction` (regular_low), `labelEditAction`, `labelAssociationAction`, lalu handler lain dan else `unprocessable update` | `waha-pin\logs\F13-baileys-pin-branch.txt:72-84` (pin), `:165-181` (label), `:182-236` (tail handler); log ini dari investigasi 12-15, Fase 0 wajib cek file image aktif |
| WAHA `WAHAEvents` hanya berisi event yang dikenal; `AllEvents` & `WAHAEventsWild` diturunkan dari enum | `waha-2026.11.1\src\structures\enums.dto.ts:3-44` |
| Validasi config webhook memakai `@IsIn(AllEvents, { each: true })` | `waha-2026.11.1\src\structures\webhooks.config.dto.ts:86-92` |
| `WebhookPlugin` memakai `EventWildUnmask(WAHAEvents, WAHAEventsWild)` lalu subscribe `session.getEventObservable(event)` | `waha-2026.11.1\src\modules\waha-webhook\WebhookPlugin.ts:16-65`; `waha-2026.11.1\src\utils\events.ts:5-45` |
| Payload webhook dibentuk `populateSessionInfo`: spread payload + inject `id/timestamp/event/session/...` | `waha-2026.11.1\src\core\abc\manager.abc.ts:252-274` |
| Pipeline `events2` menetapkan `data._eventId = ...; data._timestampMs = ...` → **payload event WAJIB objek, bukan array** | `waha-2026.11.1\src\core\abc\session.abc.ts:275-296`; overlay `session.abc.js:76-86` |
| Emitter label WAHA NOWEB hanya dari `labels.edit` dan `labels.association`; tidak ada favorites | `waha-2026.11.1\src\core\engines\noweb\session.noweb.core.ts:3243-3294`; overlay `session.noweb.core.js:2167-2178` |
| Store SQLite NOWEB: migrasi dari array `Migrations`; tabel baru cukup ditambah string `CREATE TABLE IF NOT EXISTS` (validasi schema hanya untuk yang terdaftar di `NOWEB_STORE_SCHEMA`) | `waha-2026.11.1\src\core\engines\noweb\store\schemas.ts:44-136`; `store\sqlite3\Sqlite3Storage.ts:40-63`, `:69-106` |
| `Sqlite3Storage` punya `this.knex` dan repositori per entitas; `NowebPersistentStore` memegang `public storage` | `store\sqlite3\Sqlite3Storage.ts:21-106`; `store\NowebPersistentStore.ts:93-108`, `:780-813` |
| Store `NowebPersistentStore` hanya menyimpan labels/labelAssociations/chats generik; tidak ada field favorite | `store\NowebPersistentStore.ts:230-233`, `:664-682`, `:780-813`; `waha-pin\logs\label-favorites-investigation.txt:63-67`, `:112-123` |
| App mendaftarkan event label di default session config | `src/services/whatsapp-provider.service.ts:270-280` |
| App juga mendaftarkan event label di `startSession` config PUT | `src/integrations/waha/client.ts:1573-1584` |
| `syncSessionWebhooks` menimpa `webhooks: desired.webhooks` sehingga event baru wajib didaftarkan di `buildDefaultSessionConfig` | `src/services/whatsapp-provider.service.ts:350-365` |
| Webhook route punya cabang khusus label sebelum pemrosesan pesan | `src/routes/webhook.route.ts:154-157` |
| Jenis event di types app sudah longgar (`(string & {})`) | `src/integrations/waha/types.ts:54-58` |
| Badge Live Chat dibaca dari `customer.labels` (`customer_labels`) | `src/services/live-chat.serializer.ts:262` |
| Inbound label generik menulis `customer_labels` lewat `customerService.applyCustomerLabelAssociation`; hanya mengikat `waha_label_id` | `src/services/ingress/label-event.service.ts:18-109`; `src/services/customer.service.ts:334-401` |
| Resolver LID→PN persisten + WAHA `/lids/{lid}` sudah ada | `src/services/label-identity.service.ts:38-70`; `src/integrations/waha/client.ts:1255-1270` |
| Lookup label internal by WAHA id ada; tidak ada fallback nama | `src/services/label-identity.service.ts:76-89` |
| Tabel `labels`, `customer_labels`, `whatsapp_lid_map` sudah ada; `Label.waha_label_id` nullable unik | `prisma/schema.prisma:1179-1225` |
| PATCH label admin mendukung `waha_label_id: null` (unmap) | `src/routes/admin/labels.subroute.ts:238-303` (validasi `:251-256`) |
| Guard label `waha-label-ban-invariant` memindai `.addLabel/.removeLabel/.batchUpdateLabels/.applyChatLabelsByWahaIds` dll | `tests/unit/v3/waha-label-ban-invariant.test.ts:51-155` |
| Mock Prisma offline punya delegate `label`, `whatsappLidMap`, `customerLabel`, `$transaction` reject | `tests/setup.ts:544-578` |
| Admin route subroutes didaftarkan di `adminRoutes` | `src/routes/admin.route.ts:324-354` |
| `sync_labels_to_whatsapp` flag tenant; GET/PATCH `/api/admin/whatsapp-provider` | `prisma/schema.prisma:920-925`; `src/routes/admin/waba.subroute.ts:288-379` |
| `customerService.syncFlagsFromAssignedLabels` sudah menurunkan Hold/Admin dari baris; label non-Hold/Admin (termasuk Favorites) tidak mengubah boolean | `src/services/customer.service.ts:403-450` (per `plans/2026-12-28-fix-hold-flag-customer-labels-sync.md:147-157`) |
| `src/utils/jid.ts` punya `parseJidType` (phone/lid/group/broadcast/newsletter/unknown) | `src/utils/jid.ts:9-34` |
| `WAHA_LABEL_GUIDANCE.md` menyatakan status label lokal | `docs/WAHA_LABEL_GUIDANCE.md:1-97` |
| Known Issue #412 terbaru ada di atas | `docs/KNOWN_ISSUES.md:6-16` |
| Feature inventory baris sinkron label + kronologi | `docs/FEATURE_INVENTORY.md:56`, `:334` |
| Changelog entri label 2026-12-24 | `CHANGELOG.md:9-21` |
| SWITCH-WAHA.md memuat tabel image & prosedur switch/rollback + guard v4 | `waha-pin\SWITCH-WAHA.md:32-57`, `:61-130` |
| Guard image v4 mencakup pin + label LID-aware | `waha-pin\verify-image-protocol.ps1:1-89` |

### 1.3 Koreksi tegas atas asumsi lama
1. **SALAH**: "Favorites = label WAHA id 2 yang cukup dipetakan `labels.waha_label_id='2'` dan diproses lewat `label.chat.added`". Bukti membantah: aksi hati memakai App State action **`favoritesAction` (field 56)** dengan payload daftar penuh `repeated Favorite { id }` (lihat `waha-pin\logs\label-favorites-investigation.txt:74-107`, `:127-137`; referensi upstream Baileys `packages/baileys/src/Utils/chat-utils.ts:1411-1414` emit `favorites.update {ids}`, `Socket/chats.ts:1918-1944` `setFavorites`: index `['favorites']`, syncAction `favoritesAction {favorites:[{id}]}`, max 100, conflict 409). Label id 2 murni definisi label predefined (type 3) — tidak pernah menghasilkan `labelAssociationAction`.
2. **SALAH** bila plan lama menganggap cukup event label generik untuk menampilkan badge Favorites. Yang benar: tambah decode overlay + event baru + simpan full-list + proyeksikan ke `customer_labels` (label internal `Favorites`).
3. **Nasib `labels.waha_label_id="2"`**: di-unmap (`null`) via PATCH API admin (bukan hapus label). Mapping itu menyesatkan dan berisiko dianggap outbound label valid bila flag `sync_labels_to_whatsapp=true`.

### 1.4 HIPOTESIS yang WAJIB dibuktikan Fase 0/2 (jangan dianggap fakta)
- **H1**: Proto `WAProto` di image aktif benar-benar punya field 56 `favoritesAction` (dari log lama; Fase 0 cek ulang) dan `decodePatches`/`processSyncAction` di `chat-utils.js` dipanggil untuk collection `regular_high` sehingga cabang baru `action?.favoritesAction` akan tereksekusi. Verifikasi: baca file `/app/node_modules/@adiwajshing/baileys/lib/Utils/chat-utils.js` disalin Fase 0 + `grep -n "processSyncAction\|regular_high\|favoritesAction"`. Bila `processSyncAction` tidak dipanggil untuk `regular_high` → STOP, revisi plan.
- **H2**: WhatsApp benar-benar mengirim mutation `favoritesAction` ke companion (WAHA) saat pengguna menekan "Add to Favorites", dan mutation itu saat ini jatuh ke `else` (tidak crash). Verifikasi Fase 2: log WAHA debug/hasil patch saat aksi HP + store `favorites` + GET endpoint. Bila tidak ada mutation masuk → STOP, catat blocker (mungkin WA hanya sinkron ke primary device / butuh mekanisme lain); jangan bikin fallback polling chat.
- **H3**: ID favorit yang dikirim berformat bare JID user/group (`@lid`, `@s.whatsapp.net`, `@g.us`), urutan sesuai daftar, dan list kosong = clear semua. Verifikasi Fase 2 beberapa aksi nyata (tambah 1, tambah 2, lepas 1, lepas semua, grup) + inspeksi row SQLite.
- **H4**: Nama path/isi file dist WAHA di image aktif sesuai sumber TS (`/app/dist/structures/enums.dto.js`, `.../core/engines/noweb/store/NowebPersistentStore.js`, `.../store/sqlite3/Sqlite3Storage.js`, `.../store/schemas.js`, `.../api/chats.controller.js`, `.../core/abc/session.abc.js`, `.../core/engines/noweb/session.noweb.core.js`). Verifikasi Fase 0: `docker create` + `docker cp` file asli ke folder kerja, catat sha256.
- **H5**: Menambah route `GET /api/:session/chats/favorites` di `chats.controller.js` tidak bentrok dengan route `:chatId` lain. Verifikasi Fase 0: baca daftar `@Get` di dist controller; acceptance: tidak ada `@Get(':chatId')` polos; uji curl Fase 2.
- **H6**: Menambah `CREATE TABLE IF NOT EXISTS favorites (...)` di array `Migrations` (schemas.js) aman untuk store SQLite yang sudah ada dan tidak merusak `validateSchema` (karena tabel tidak punya schema descriptor). Verifikasi Fase 0 baca `Sqlite3Storage.js`/`Sqlite3SchemaValidation.js`; Fase 2 uji start sesi + `PRAGMA table_info(favorites)`.
- **H7**: Menambah anggota enum `WAHAEvents` di dist `enums.dto.js` otomatis membuat event valid di `WebhookConfig` (`AllEvents`) dan `WebhookPlugin` (`WAHAEventsWild`) sehingga `favorites.update` diterima WAHA untuk config session PUT. Verifikasi Fase 0 baca dist `enums.dto.js` (posisi `AllEvents`, `WAHAEventsWild`), Fase 2 PUT session config via app boot lalu cek log tidak ada "Ignoring unknown webhook events".

---

## 2. Akar masalah (lintas lapisan)

1. **Protokol/app-state (Baileys lama)**: `favoritesAction` field 56 tidak didecode; jatuh ke `unprocessable update` (`chat-utils.js` sekitar 775-870; log `label-favorites-investigation.txt:94-104`). Tidak ada event `favorites.update` yang dipancarkan.
2. **Data/store WAHA**: Tidak ada tabel/kolom `favorites` di `NOWEB_STORE_SCHEMA`/`Migrations` (`store\schemas.ts:91-136`; log `:112-123`); tidak ada method store/engine `getFavorites/saveFavorites`; tidak ada endpoint read-only (`session.noweb.core`/`labels.controller`).
3. **Kontrak event/API WAHA**: `WAHAEvents` tidak punya `FAVORITES_UPDATE` (`enums.dto.ts:3-36`); `WebhookPlugin` menolak event tidak dikenal (`WebhookPlugin.ts:36-44` + `utils/events.ts:34-37`) sehingga meski engine emit, event tidak akan divalidasi/didaftarkan. `events2` mewajibkan payload objek (`session.abc.ts:287-291`).
4. **Data/DB app**: Tidak ada tabel full-list favorite (source of truth); `customer_labels` hanya punya label `Favorites` hasil mapping id 2 yang salah mekanisme; tidak ada reconciler full-list (replace semua, clear saat kosong, urutan, guard stale/out-of-order).
5. **Kontrak webhook app**: `buildDefaultSessionConfig` dan `startSession` tidak mendaftarkan `favorites.update` (`whatsapp-provider.service.ts:270-280`, `client.ts:1579`); `webhook.route.ts` tidak punya cabang `favorites.update`; tidak ada jalur reconcile saat boot / manual.
6. **Proyeksi badge**: `live-chat.serializer.ts:262` membaca `customer_labels`, sehingga tanpa proyeksi eksplisit dari full-list Favorites ke label internal, badge tak pernah tampil/hilang.
7. **Guard & operasional**: Belum ada guard kontrak overlay v5, image `-fav`, dokumentasi/known issue yang membedakan Favorites (favoritesAction) vs label predefined id 2; mapping id 2 masih terpasang.

---

## 3. Fase-fase pelaksanaan

> Prinsip wajib: tidak menambah runtime dependency; semua nama file/line diverifikasi Fase 0; tidak menyentuh `prisma generate --no-engine`, `db push`, `migrate dev`, `migrate diff --from-migrations`; tidak melemahkan guard existing; tidak ada hardcode data bisnis (nama label sistem `Favorites` diperbolehkan); payload event WHATA harus objek.

### FASE 0 — Investigasi read-only, ekstraksi bukti image, backup, baseline (blast radius: 0)

**Tujuan:** membuktikan H1–H7, menyimpan salinan file asli image untuk patch overlay, backup DB/volume/env, baseline test & guard.

**Micro-tasks:**
- 0.1 Snapshot repo & container:
  ```powershell
  git -C "C:\Users\User\Documents\chatbot AG" rev-parse HEAD
  git -C "C:\Users\User\Documents\chatbot AG" status --short
  docker ps --format "{{.Names}} {{.Image}} {{.Status}}" | Select-String clinic-waha
  ```
  Acceptance: catat HEAD/status (working tree berisi perubahan #412/#412-fix uncommitted; jangan revert); container `clinic-waha` image `waha-pin:2026.11.1-lid-label`.
- 0.2 Backup segar sebelum menyentuh apa pun:
  ```powershell
  $ts = Get-Date -Format 'yyyyMMddTHHmmssZ'
  docker exec clinic-postgres pg_dump -U postgres wa_clinic_db | Out-File -Encoding utf8 "C:\Users\User\Documents\waha-pin\backups\wa_clinic_db-pre-favorites-$ts.sql"
  docker run --rm -v waha_sessions:/data -v C:\Users\User\Documents\waha-pin\backups:/backup alpine tar czf "/backup/waha_sessions-pre-favorites-$ts.tar.gz" -C /data .
  docker inspect clinic-waha --format '{{json .Config.Env}}' > "C:\Users\User\Documents\waha-pin\backups\clinic-waha-env-pre-favorites-$ts.json"
  ```
  Acceptance: dump DB > 0 byte, tar > 0 byte, file env ada (jangan tampilkan/echo isi secret); catat `$ts` di `waha-pin\logs\favorites-f0-evidence.md`.
- 0.3 Ekstrak file image asli ke staging (read-only terhadap container aktif):
  ```powershell
  $dest = "C:\Users\User\Documents\waha-pin\logs\fav-f0"
  New-Item -ItemType Directory -Force -Path $dest | Out-Null
  $cid = docker create waha-pin:2026.11.1-lid-label
  docker cp ${cid}:/app/node_modules/@adiwajshing/baileys/lib/Utils/chat-utils.js "$dest\baileys-chat-utils.js"
  docker cp ${cid}:/app/dist/structures/enums.dto.js "$dest\enums.dto.js"
  docker cp ${cid}:/app/dist/core/abc/session.abc.js "$dest\session.abc.js"
  docker cp ${cid}:/app/dist/core/engines/noweb/session.noweb.core.js "$dest\session.noweb.core.js"
  docker cp ${cid}:/app/dist/core/engines/noweb/store/NowebPersistentStore.js "$dest\NowebPersistentStore.js"
  docker cp ${cid}:/app/dist/core/engines/noweb/store/sqlite3/Sqlite3Storage.js "$dest\Sqlite3Storage.js"
  docker cp ${cid}:/app/dist/core/engines/noweb/store/sqlite3/Sqlite3SchemaValidation.js "$dest\Sqlite3SchemaValidation.js"
  docker cp ${cid}:/app/dist/core/engines/noweb/store/schemas.js "$dest\schemas.js"
  docker cp ${cid}:/app/dist/api/chats.controller.js "$dest\chats.controller.js"
  docker rm $cid
  Get-FileHash "$dest\*" -Algorithm SHA256 | Out-File -Encoding utf8 "$dest\manifest.txt"
  ```
  Acceptance: semua file ada; bila salah satu path `docker cp` gagal → cari path dengan `docker run --rm --entrypoint sh waha-pin:2026.11.1-lid-label -c "find /app/dist /app/node_modules/@adiwajshing/baileys -name '...'"; koreksi path plan sebelum lanjut.
- 0.4 Verifikasi H1/H3 (Baileys):
  ```powershell
  docker run --rm --entrypoint sh waha-pin:2026.11.1-lid-label -c "grep -n 'favoritesAction\|FavoritesAction\|processSyncAction\|regular_high\|unprocessable update' /app/node_modules/@adiwajshing/baileys/lib/Utils/chat-utils.js | head -100"
  docker run --rm --entrypoint sh waha-pin:2026.11.1-lid-label -c "grep -rn 'favoritesAction' /app/node_modules/@adiwajshing/baileys/lib /app/node_modules/@adiwajshing/baileys/WAProto 2>/dev/null | head -30"
  docker run --rm --entrypoint sh waha-pin:2026.11.1-lid-label -c "grep -n 'processSyncAction' /app/node_modules/@adiwajshing/baileys/lib/Socket/chats.js /app/node_modules/@adiwajshing/baileys/lib/Utils/chat-utils.js"
  ```
  Acceptance: catat di evidence: (a) apakah proto punya field 56; (b) fungsi `processSyncAction` dan bagaimana dipanggil dari `decodePatches`/`decodeSyncdMutations` (apakah semua collection termasuk `regular_high` diproses); (c) variabel yang tersedia di scope (nama `action`/`syncAction`, `ev`, `isInitialSync`, `id`, `type`); (d) tetap tidak ada `favoritesAction` di `chatModificationToAppPatch`. Bila tidak cocok dengan asumsi blok patch Fase 1 → sesuaikan blok sebelum eksekusi.
- 0.5 Verifikasi H4/H5/H6/H7 (WAHA dist):
  ```powershell
  Get-Content "$dest\enums.dto.js" | Select-String -Pattern 'WAHAEvents|AllEvents|WAHAEventsWild' -Context 0,2
  Get-Content "$dest\schemas.js" | Select-String -Pattern 'Migrations|NOWEB_STORE_SCHEMA' -Context 0,3
  Get-Content "$dest\Sqlite3Storage.js" | Select-String -Pattern 'migration0001init|validateSchema|getLabelsRepository' -Context 0,3
  Get-Content "$dest\chats.controller.js" | Select-String -Pattern '@Get|Get\)|Controller\)' -Context 0,1
  ```
  Acceptance: enum tidak punya favorites; `Migrations` array ada; `Sqlite3Storage` punya `this.knex`; tidak ada `@Get(':chatId')` polos; catat syntax compiled enum (`WAHAEvents["LABEL_CHAT_DELETED"] = ...`) untuk patch.
- 0.6 Verifikasi DB lokal read-only:
  ```powershell
  docker exec clinic-postgres psql -U postgres -d wa_clinic_db -c "SELECT id,name,waha_label_id FROM labels WHERE tenant_id='default-tenant' ORDER BY name;"
  docker exec clinic-postgres psql -U postgres -d wa_clinic_db -c "SELECT l.name, COUNT(*) FROM customer_labels cl JOIN labels l ON l.id=cl.label_id GROUP BY l.name ORDER BY l.name;"
  docker exec clinic-postgres psql -U postgres -d wa_clinic_db -c "SELECT id, phone FROM customers WHERE phone='6288235780925';"
  docker exec clinic-postgres psql -U postgres -d wa_clinic_db -c "SELECT COUNT(*) AS lid_rows FROM whatsapp_lid_map;"
  ```
  Acceptance: catat id internal label `Favorites`, nilai `waha_label_id` (harus `"2"` bila belum diunmap), apakah ada baris `customer_labels` Favorites sisa QA, dan customer uji.
- 0.7 Verifikasi runtime webhook event list & env (tanpa echo secret):
  ```powershell
  $k=(Get-Content "C:\Users\User\Documents\chatbot AG\.env"|Select-String '^WAHA_API_KEY=').Line.Split('=',2)[1].Trim().Trim('"')
  Invoke-RestMethod "http://localhost:3001/api/sessions/default" -Headers @{'X-Api-Key'=$k} | ConvertTo-Json -Depth 30 | Out-File -Encoding utf8 "C:\Users\User\Documents\waha-pin\logs\fav-f0-session.json"
  docker inspect clinic-waha --format '{{json .Config.Env}}' | ConvertFrom-Json | ForEach-Object { ($_ -split '=')[0] } | Out-File -Encoding utf8 "C:\Users\User\Documents\waha-pin\logs\fav-f0-envnames.txt"
  ```
  Acceptance: catat event session webhook sekarang (belum ada `favorites.update`); catat apakah ada env webhook global (nama variabel saja; nilai secret JANGAN ditulis ke log/plan).
- 0.8 Verifikasi log WAHA saat ini (apakah pernah muncul `unprocessable update`/favorites):
  ```powershell
  docker logs clinic-waha --since 2h 2>&1 | Select-String -Pattern 'favorites|unprocessable|device_removed|stream:error|invalid wire' | Select-Object -Last 50 | Out-File -Encoding utf8 "C:\Users\User\Documents\waha-pin\logs\fav-f0-waha-logs.txt"
  ```
  Acceptance: catat temuan; 0 `device_removed` baseline.
- 0.9 Baseline guard & test:
  ```powershell
  docker run --rm --entrypoint node -v C:\Users\User\Documents\waha-pin\verify-pin-lid-contract.js:/tmp/verify-pin-lid-contract.js:ro waha-pin:2026.11.1-lid-label /tmp/verify-pin-lid-contract.js
  docker run --rm --entrypoint node -v C:\Users\User\Documents\waha-pin\verify-label-lid-contract.js:/tmp/verify-label-lid-contract.js:ro waha-pin:2026.11.1-lid-label /tmp/verify-label-lid-contract.js
  powershell -ExecutionPolicy Bypass -File 'C:\Users\User\Documents\waha-pin\verify-image-protocol.ps1' -Image 'waha-pin:2026.11.1-lid-label'
  Set-Location "C:\Users\User\Documents\chatbot AG"; npm run typecheck
  npx vitest run tests/unit/v3/waha-label-ban-invariant.test.ts tests/unit/customer-label-flag-sync.test.ts tests/unit/label-flag-domain.test.ts tests/unit/label-outbound-sync.test.ts tests/unit/label-identity-lid.test.ts tests/integration/label-events.test.ts tests/integration/admin-customer-label.test.ts tests/integration/labels-admin.test.ts tests/unit/label-reconciliation-cap.test.ts tests/unit/f8-label-lid-identity.test.ts
  ```
  Acceptance: semua PASS; simpan output ke `waha-pin\logs\fav-f0-vitest.txt`.
- 0.10 Tulis ringkasan evidence H1–H7 + keputusan GO/STOP ke `waha-pin\logs\favorites-f0-evidence.md` (tidak commit).

**Verifikasi fase:** semua langkah 0.1–0.10 tercatat, H1–H7 terjawab; bila H1/H4/H5/H6/H7 gagal → STOP revisi plan.
**Rollback:** tidak ada perubahan; backup tersimpan.

---

### FASE 1 — Patch overlay: decode `favoritesAction` + event/enum/store/API WAHA + guard v5 (blast radius: image baru, belum dipakai)

**Tujuan:** image lokal baru `waha-pin:2026.11.1-lid-label-fav` yang: (a) memancarkan event Baileys `favorites.update` dari decode `favoritesAction`; (b) WAHA menyimpan full-list ke SQLite store `favorites`; (c) WAHA memancarkan event internal/webhook `favorites.update` payload objek `{ids, count, initialSync}`; (d) expose `GET /api/:session/chats/favorites`; (e) guard kontrak v5.

**File disentuh (overlay `C:\Users\User\Documents\waha-pin\overlay-2026.11.1\`):**
- sumber asli hasil salin Fase 0 ke subfolder overlay (pertahankan `orig/`):
  `node_modules/@adiwajshing/baileys/lib/Utils/chat-utils.js`, `structures/enums.dto.js`, `core/abc/session.abc.js`, `core/engines/noweb/session.noweb.core.js`, `core/engines/noweb/store/NowebPersistentStore.js`, `core/engines/noweb/store/sqlite3/Sqlite3Storage.js`, `core/engines/noweb/store/schemas.js`, `api/chats.controller.js`
- `Dockerfile.overlay` (tambah COPY)
- guard baru `C:\Users\User\Documents\waha-pin\verify-favorites-contract.js`
- update `C:\Users\User\Documents\waha-pin\verify-image-protocol.ps1` → v5

**Micro-tasks:**
- 1.1 Salin file asli Fase 0 ke path overlay sesuai struktur Dockerfile; patch dengan marker komentar `WAHA-FAVORITES PATCH` di tiap file JS yang diubah agar guard bisa membedakan asli vs patch.
- 1.2 Patch `baileys/lib/Utils/chat-utils.js` (decode saja; JANGAN tambah encode/outbound di fase ini). Sisipkan cabang **sebelum** `else if (action?.timeFormatAction)` atau sebelum cabang else terakhir, sesuaikan nama variabel dengan hasil Fase 0 (asumsi dari `F13-baileys-pin-branch.txt:177-236`: variabel `action`, `ev`, `isInitialSync`):
  ```js
  else if (action?.favoritesAction) {
      // WAHA-FAVORITES PATCH: decode favoritesAction (SyncActionValue field 56) -> full-list event.
      const rawFavorites = action.favoritesAction.favorites || [];
      const favorites = (Array.isArray(rawFavorites) ? rawFavorites : [])
          .map((item) => (item && typeof item.id === 'string' ? item.id : null))
          .filter((id) => typeof id === 'string' && id.length > 0);
      ev.emit('favorites.update', { ids: favorites, initialSync: !!isInitialSync });
  }
  ```
  Acceptance: tidak ada perubahan di `chatModificationToAppPatch`; tidak ada `OP.REMOVE`; marker ada.
- 1.3 Patch `structures/enums.dto.js`: tambahkan anggota enum `FAVORITES_UPDATE = 'favorites.update'` sesuai syntax compiled hasil Fase 0 (mis. setelah assignment `LABEL_CHAT_DELETED`):
  ```js
  WAHAEvents["FAVORITES_UPDATE"] = "favorites.update";
  ```
  Acceptance: `Object.values(WAHAEvents)` memuat nilai itu; `AllEvents` & `WAHAEventsWild` dihitung setelah definisi; **tidak perlu** mengubah `webhooks.dto.js` karena pengiriman webhook memakai `populateSessionInfo` generik (Fase 0 verifikasi).
- 1.4 Patch `store/schemas.js`: tambahkan string migrasi di akhir array `Migrations`:
  ```js
  // WAHA-FAVORITES PATCH: tabel daftar favorit penuh (urutan = position)
  'CREATE TABLE IF NOT EXISTS favorites (position INTEGER PRIMARY KEY, jid TEXT NOT NULL)',
  ```
  Acceptance: tabel dibuat saat storage init; tidak menambah entry ke `NOWEB_STORE_SCHEMA` (hindari validasi kolom yang tidak perlu); Fase 0 sudah cek `Sqlite3SchemaValidation` hanya meloop schema terdaftar.
- 1.5 Patch `store/sqlite3/Sqlite3Storage.js`: tambahkan method pada class (dekat method repo):
  ```js
  // WAHA-FAVORITES PATCH
  async getFavorites() {
      const rows = await this.knex('favorites').select('jid').orderBy('position', 'asc');
      return rows.map((r) => String(r.jid));
  }
  async saveFavorites(jids) {
      const list = Array.isArray(jids) ? jids.map((x) => String(x)).filter(Boolean) : [];
      await this.knex.transaction(async (trx) => {
          await trx('favorites').delete();
          if (list.length > 0) {
              await trx('favorites').insert(list.map((jid, index) => ({ position: index, jid })));
          }
      });
      return list;
  }
  ```
  Acceptance: nama kolom/tabel sesuai migrasi 1.4; compiled `this.knex` ada (Fase 0 cek).
- 1.6 Patch `store/NowebPersistentStore.js`: tambahkan method (mis. dekat `getChatLabels`):
  ```js
  // WAHA-FAVORITES PATCH
  async getFavorites() {
      if (this.storage && typeof this.storage.getFavorites === 'function') {
          return await this.storage.getFavorites();
      }
      return [];
  }
  async saveFavorites(jids) {
      if (this.storage && typeof this.storage.saveFavorites === 'function') {
          return await this.storage.saveFavorites(jids);
      }
      return Array.isArray(jids) ? jids : [];
  }
  ```
  Acceptance: tetap kompatibel store non-SQLite (mengembalikan default kosong; persistensi in-memory fallback dilakukan di session).
- 1.7 Patch `core/abc/session.abc.js`: tambahkan method abstrak setelah `chatsUnpinChat` (`:409-417`):
  ```js
  getFavorites() {
      throw new exceptions_1.NotImplementedByEngineError();
  }
  ```
- 1.8 Patch `core/engines/noweb/session.noweb.core.js`:
  - Tambah method public (mis. dekat `getChatLabels`/`chatsUnpinChat`):
    ```js
    // WAHA-FAVORITES PATCH
    async getFavorites() {
        try {
            if (this.store && typeof this.store.getFavorites === 'function') {
                const ids = await this.store.getFavorites();
                return { ids: Array.isArray(ids) ? ids : [], count: Array.isArray(ids) ? ids.length : 0 };
            }
        } catch (err) {
            const msg = err && err.message ? err.message : String(err);
            this.logger.warn(`getFavorites: gagal membaca store: ${msg}`);
        }
        return { ids: Array.isArray(this._favoritesFallback) ? this._favoritesFallback : [], count: Array.isArray(this._favoritesFallback) ? this._favoritesFallback.length : 0 };
    }
    ```
  - Di `subscribeEngineEvents2()` setelah blok label (`:2167-2178`), tambahkan:
    ```js
    // WAHA-FAVORITES PATCH: event full-list dari Baileys favoritesAction
    const favoritesUpdate$ = (0, rxjs_1.fromEvent)(this.sock.ev, 'favorites.update').pipe(
      (0, rxjs_1.mergeMap)(async (data) => {
        const raw = data && Array.isArray(data.ids) ? data.ids : [];
        const ids = raw.map((x) => String(x || '')).filter(Boolean);
        try {
          if (this.store && typeof this.store.saveFavorites === 'function') {
            await this.store.saveFavorites(ids);
          } else {
            this._favoritesFallback = ids;
          }
        } catch (err) {
          const msg = err && err.message ? err.message : String(err);
          this.logger.warn(`favorites.update: gagal simpan daftar: ${msg}`);
        }
        this.logger.info(`favorites.update: count=${ids.length} initialSync=${!!(data && data.initialSync)}`);
        return { ids, count: ids.length, initialSync: !!(data && data.initialSync) };
      })
    );
    this.events2.get(enums_dto_1.WAHAEvents.FAVORITES_UPDATE).switch(favoritesUpdate$);
    ```
    Acceptance: payload event adalah objek (wajib, karena `events2` menempelkan `_eventId`; lihat `session.abc.ts:287-291`); tidak ada panggilan WAHA App State (inbound read-only).
- 1.9 Patch `api/chats.controller.js`: tambah method di class `ChatsController` (dekat `getChatsOverview` sebelum route `:chatId`):
  ```js
  async getFavorites(session) {
      return session.getFavorites();
  }
  ```
  dan blok decorator (sisipkan setelah decorator `getChatsOverview` sebelum `deleteChat`/sebelum `@Get(':chatId/picture')` agar urutan route aman):
  ```js
  __decorate([
      (0, common_1.Get)('favorites'),
      SessionApiParam_1.SessionApiParam,
      (0, policies_decorator_1.CheckPolicies)((0, policies_1.CanSession)(casl_types_1.Action.Read, (0, policies_1.FromParam)('session'))),
      (0, swagger_1.ApiOperation)({ summary: 'Get favorite chat ids (full list)' }),
      __param(0, SessionApiParam_1.WorkingSessionParam),
      __metadata("design:type", Function),
      __metadata("design:paramtypes", [session_abc_1.WhatsappSession]),
      __metadata("design:returntype", void 0)
  ], ChatsController.prototype, "getFavorites", null);
  ```
  Acceptance: route `GET /api/:session/chats/favorites` terdaftar dan pakai `WorkingSessionParam` + policy `Action.Read`; tidak mengubah route existing.
- 1.10 Update `Dockerfile.overlay` menjadi:
  ```dockerfile
  FROM devlikeapro/waha:noweb-2026.11.1@sha256:64aa714ae0c25441e2e94f2bcc91ad2174656c5598d7861be4052c9fe5b53022
  COPY api/chats.controller.js /app/dist/api/chats.controller.js
  COPY core/abc/session.abc.js /app/dist/core/abc/session.abc.js
  COPY core/engines/noweb/session.noweb.core.js /app/dist/core/engines/noweb/session.noweb.core.js
  COPY core/engines/noweb/store/NowebPersistentStore.js /app/dist/core/engines/noweb/store/NowebPersistentStore.js
  COPY core/engines/noweb/store/sqlite3/Sqlite3Storage.js /app/dist/core/engines/noweb/store/sqlite3/Sqlite3Storage.js
  COPY core/engines/noweb/store/schemas.js /app/dist/core/engines/noweb/store/schemas.js
  COPY structures/enums.dto.js /app/dist/structures/enums.dto.js
  COPY node_modules/@adiwajshing/baileys/lib/Utils/chat-utils.js /app/node_modules/@adiwajshing/baileys/lib/Utils/chat-utils.js
  ```
  (sesuaikan nama folder overlay dengan hasil Fase 0; jangan ubah digest base).
- 1.11 Buat `C:\Users\User\Documents\waha-pin\verify-favorites-contract.js` (gaya `verify-label-lid-contract.js`: require dist, `assert`, exit 1 bila gagal) dengan minimal assertion:
  1. `require('/app/dist/structures/enums.dto.js').WAHAEvents.FAVORITES_UPDATE === 'favorites.update'` dan `AllEvents.includes('favorites.update')`.
  2. `session.noweb.core.js` memuat `resolveLabelTargetJid` + `resolvePinTargetJid` (regresi overlay lama) dan method `getFavorites`.
  3. instance palsu (`Object.create(Kelas.prototype)`) dengan `store.getFavorites` → `getFavorites()` mengembalikan `{ids:[...], count:n}` sesuai urutan; bila store melempar → return `{ids:[],count:0}` tanpa throw; fallback `_favoritesFallback` dihormati.
  4. `session.abc.js` base `getFavorites` melempar `NotImplementedByEngineError` (atau error code sesuai class asli).
  5. `chats.controller.js` memuat string `Get)('favorites')` dan `getFavorites`; `schemas.js` memuat `CREATE TABLE IF NOT EXISTS favorites`; `Sqlite3Storage.js` memuat `getFavorites`/`saveFavorites`; `NowebPersistentStore.js` memuat method-nya.
  6. file `chat-utils.js` memuat marker `WAHA-FAVORITES PATCH`, `action?.favoritesAction`, `ev.emit('favorites.update'` dan **tidak** memuat `favoritesAction` di dalam blok encode (`chatModificationToAppPatch`) — cek via potong string sebelum `export const chatModificationToAppPatch` dan sesudahnya; juga pastikan tidak ada `OP.REMOVE` pada cabang favorites.
  Acceptance: script dapat dijalankan `docker run --rm --entrypoint node -v ...:/tmp/verify-favorites-contract.js:ro waha-pin:2026.11.1-lid-label-fav /tmp/verify-favorites-contract.js` → semua PASS.
- 1.12 Update `verify-image-protocol.ps1` ke v5: pertahankan seluruh cek 1–8 v4 persis (jangan longgarkan), tambah langkah 9:
  - baca `/app/dist/structures/enums.dto.js` → wajib memuat `favorites.update`;
  - baca `/app/dist/core/engines/noweb/session.noweb.core.js` → wajib `favorites.update`, `getFavorites`, dan tetap memuat `resolvePinTargetJid`/`resolveLabelTargetJid` (sudah dicek v4);
  - baca `chat-utils.js` (path dari langkah 1) → wajib `action?.favoritesAction` + `ev.emit('favorites.update'`; blok encode (`chatModificationToAppPatch` sampai akhir file) **tidak** boleh memuat `favoritesAction` (fase inbound-only); tetap wajib cek pin OP.SET v4;
  - cek marker `WAHA-FAVORITES PATCH` ada di file overlayed; pastikan forbidden marker `WAHA-PIN PATCH` tetap dicek.
- 1.13 Build image:
  ```powershell
  Set-Location "C:\Users\User\Documents\waha-pin\overlay-2026.11.1"
  docker build -f Dockerfile.overlay -t waha-pin:2026.11.1-lid-label-fav .
  ```
  **Verifikasi Fase 1:**
  ```powershell
  docker run --rm --entrypoint node -v C:\Users\User\Documents\waha-pin\verify-favorites-contract.js:/tmp/verify-favorites-contract.js:ro waha-pin:2026.11.1-lid-label-fav /tmp/verify-favorites-contract.js
  docker run --rm --entrypoint node -v C:\Users\User\Documents\waha-pin\verify-pin-lid-contract.js:/tmp/verify-pin-lid-contract.js:ro waha-pin:2026.11.1-lid-label-fav /tmp/verify-pin-lid-contract.js
  docker run --rm --entrypoint node -v C:\Users\User\Documents\waha-pin\verify-label-lid-contract.js:/tmp/verify-label-lid-contract.js:ro waha-pin:2026.11.1-lid-label-fav /tmp/verify-label-lid-contract.js
  powershell -ExecutionPolicy Bypass -File 'C:\Users\User\Documents\waha-pin\verify-image-protocol.ps1' -Image 'waha-pin:2026.11.1-lid-label-fav'
  # kontrol negatif: image lama harus FAIL di langkah 9 favorites
  powershell -ExecutionPolicy Bypass -File 'C:\Users\User\Documents\waha-pin\verify-image-protocol.ps1' -Image 'waha-pin:2026.11.1-lid-label'
  ```
  **Kriteria lulus:** build sukses; kontrak favorites PASS; pin-lid & label-lid PASS; guard v5 PASS di image baru dan FAIL di image lama (kontrol negatif).
  **Rollback Fase 1:** tidak menyentuh container aktif; cukup hapus tag image baru bila gagal (`docker rmi waha-pin:2026.11.1-lid-label-fav`) dan kembalikan `verify-image-protocol.ps1` dari backup.

---

### FASE 2 — Swap lokal ke image `-fav` + uji decode/event/store/API (blast radius: container lokal)

**Tujuan:** membuktikan H2/H3/H5/H6/H7 secara runtime dengan nomor/chat internal (6288235780925 / 65154721022180@lid). Belum menyentuh app.

**Micro-tasks:**
- 2.1 Backup segar (ulang 0.2 dengan `$ts` baru) + simpan env snapshot names.
- 2.2 Switch container mengikuti prosedur `waha-pin\SWITCH-WAHA.md:61-130`:
  - `docker stop clinic-waha`; `docker rename clinic-waha "clinic-waha-2026.11.1-lid-label-fav-$(Get-Date -Format yyyyMMdd_HHmmss)"` (anchor rollback; jangan hapus).
  - Jalankan image baru dengan env PERSIS snapshot `clinic-waha-env-pre-favorites-<ts>.json` (termasuk `WAHA_WEBHOOKS`/webhook global; jangan copy contoh env minimal dari dokumenSWITCH yang bisa menghilangkan event label). Volume `waha_sessions:/app/.sessions`, port 3001:3000, env-file `.env` (jangan echo secret).
  - Acceptance: `docker ps` menampilkan `clinic-waha` image `waha-pin:2026.11.1-lid-label-fav`; sesi `default` kembali `WORKING` (cek API); log start tanpa error migrasi/schema.
- 2.3 Verifikasi store/API:
  ```powershell
  $k=(Get-Content "C:\Users\User\Documents\chatbot AG\.env"|Select-String '^WAHA_API_KEY=').Line.Split('=',2)[1].Trim().Trim('"')
  Invoke-RestMethod "http://localhost:3001/api/default/chats/favorites" -Headers @{'X-Api-Key'=$k} | ConvertTo-Json -Depth 5
  docker exec clinic-waha node -e "const D=require('better-sqlite3'); const db=new D('/app/.sessions/noweb/default/store.sqlite3',{readonly:true}); console.log(db.prepare(\"SELECT name FROM sqlite_master WHERE type='table' AND name='favorites'\").all()); console.log(db.prepare('PRAGMA table_info(favorites)').all());"
  ```
  Acceptance: endpoint 200 `{ "ids": [...], "count": n }` (awal kemungkinan kosong); tabel `favorites` ada. Bila route 404 → cek urutan decorator/duplikasi route (STOP & perbaiki overlay).
- 2.4 Uji aksi HP **Add to Favorites** pada chat internal:
  - Di HP: favoritkan 1 chat (chat uji LID). Tunggu ≤ 5 dtk; cek:
    ```powershell
    Invoke-RestMethod "http://localhost:3001/api/default/chats/favorites" -Headers @{'X-Api-Key'=$k} | ConvertTo-Json -Depth 5
    docker logs clinic-waha --since 2m 2>&1 | Select-String -Pattern 'favorites\.update|favoritesAction|unprocessable' | Select-Object -Last 30
    ```
  - Acceptance: log `favorites.update: count=1 ...`; response `ids` memuat JID chat tersebut (catat format nyata: `@lid` atau `@s.whatsapp.net`); row `favorites` position 0.
- 2.5 Uji skenario lain (H3): favoritkan chat kedua (PN/LID), cek `ids` panjang 2 + urutan/position; lepas satu → `ids` tinggal satu; lepas semua → `ids: []` dan tabel `favorites` 0 row; favoritkan grup → `ids` memuat `@g.us`; restart container (atau `docker restart clinic-waha`) → `GET favorites` tetap sama (persist SQLite). Acceptance semua cocok; catat bukti ke `waha-pin\logs\favorites-f2-e2e.md`.
- 2.6 Cek keamanan sesi: `docker logs clinic-waha` grep `device_removed|stream:error|invalid wire|Failed to decode` = 0; sesi WORKING.
- 2.7 **STOP GATE**: bila 2.4 tidak menghasilkan `favorites.update`/mutation (H2 gagal), JANGAN lanjut Fase 3; kumpulkan log WAHA (naikkan debug bila perlu lewat env/level yang sudah ada tanpa mengubah protokol), catat blocker di docs/KNOWN_ISSUES #412 dan lapor user. Jangan buat fallback polling chat.

**Verifikasi fase:** semua acceptance 2.2–2.6 PASS.
**Rollback Fase 2:**
```powershell
docker stop clinic-waha; docker rm clinic-waha
docker rename clinic-waha-2026.11.1-lid-label-fav-<timestamp> clinic-waha
docker start clinic-waha
docker inspect clinic-waha --format '{{.Config.Image}}'   # kembali waha-pin:2026.11.1-lid-label
```
Volume tidak diubah; tabel `favorites` ekstra di SQLite tidak mengganggu image lama (schema validation hanya memeriksa tabel terdaftar).

---

### FASE 3 — App: skema DB + domain normalisasi + service reconciler proyeksi + test adversarial (blast radius: DB app; kode baru tanpa aktif sampai Fase 4)

**Tujuan:** menyimpan full-list favorit sebagai source of truth dan memproyeksikannya ke `customer_labels` label internal `Favorites` (badge Live Chat existing), termasuk clear list, order, dedupe, LID→PN, stale guard, malformed ignore.

**File baru/disentuh:**
- `prisma/migrations/20261228120000_add_whatsapp_favorites/migration.sql` (baru)
- `prisma/schema.prisma` (tambah model setelah `WhatsappLidMap` `:1213-1225`)
- `src/domain/favorites-list.ts` (baru)
- `src/services/whatsapp-favorites.service.ts` (baru)
- `src/services/ingress/favorites-event.service.ts` (baru)
- `tests/setup.ts` (tambah delegate mock `whatsappFavorite`, `whatsappFavoriteSync`)
- `tests/unit/favorites-list.test.ts`, `tests/unit/whatsapp-favorites-service.test.ts`, `tests/integration/webhook-favorites.test.ts` (baru; webhook test fase 4)

**Micro-tasks:**
- 3.1 `prisma/schema.prisma` setelah `model WhatsappLidMap` (`:1213-1225`) tambahkan:
  ```prisma
  /// Daftar penuh chat Favorites WhatsApp (urutan = position), source of truth per tenant.
  /// Diisi dari event WAHA `favorites.update` (favoritesAction App State field 56) / API read-only.
  model WhatsappFavorite {
    id         String   @id @default(uuid())
    tenant_id  String   @default("default-tenant")
    jid        String
    position   Int
    updated_at DateTime @updatedAt

    @@unique([tenant_id, jid])
    @@index([tenant_id, position])
    @@map("whatsapp_favorites")
  }

  /// Metadata versi event terakhir untuk guard stale/out-of-order + idempotensi.
  model WhatsappFavoriteSync {
    tenant_id     String    @id
    last_event_at DateTime?
    last_event_id String?
    updated_at    DateTime  @updatedAt

    @@map("whatsapp_favorites_sync")
  }
  ```
- 3.2 Buat migrasi `prisma/migrations/20261228120000_add_whatsapp_favorites/migration.sql`:
  ```sql
  -- Full-list Favorites WhatsApp (source of truth) + metadata sinkron per tenant.
  CREATE TABLE IF NOT EXISTS "whatsapp_favorites" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL DEFAULT 'default-tenant',
    "jid" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "whatsapp_favorites_pkey" PRIMARY KEY ("id")
  );
  CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_favorites_tenant_id_jid_key" ON "whatsapp_favorites"("tenant_id", "jid");
  CREATE INDEX IF NOT EXISTS "whatsapp_favorites_tenant_id_position_idx" ON "whatsapp_favorites"("tenant_id", "position");

  CREATE TABLE IF NOT EXISTS "whatsapp_favorites_sync" (
    "tenant_id" TEXT NOT NULL,
    "last_event_at" TIMESTAMP(3),
    "last_event_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "whatsapp_favorites_sync_pkey" PRIMARY KEY ("tenant_id")
  );
  ```
  Catatan: `updated_at` wajib diisi kode (Prisma `@updatedAt`), tidak perlu default SQL; samakan dengan pola migrasi existing.
- 3.3 Terapkan migrasi lokal (setelah Fase 2 PASS, sebelum menjalankan app dengan kode baru):
  ```powershell
  Set-Location "C:\Users\User\Documents\chatbot AG"
  npx prisma migrate deploy
  npx prisma generate
  npx prisma migrate diff --from-url "$env:DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --script
  ```
  Acceptance: `migrate deploy` sukses; `prisma generate` sukses (bukan `--no-engine`; matikan dev server/prisma studio dulu bila engine DLL terkunci); diff check mencetak `-- This is an empty migration.`. Bila `$env:DATABASE_URL` kosong, isi dari `.env` tanpa mencetak/commit nilainya.
- 3.4 Buat `src/domain/favorites-list.ts` (pure, tanpa Prisma/HTTP):
  - konstanta `FAVORITES_LABEL_NAME = 'Favorites'`.
  - `normalizeFavoriteJid(raw: unknown): string | null`:
    - terima string/objek `{id}`; trim; reject kosong;
    - reject jika mengandung `:` (device suffix seperti `628...:12@s.whatsapp.net` / `...@lid:2`) — jangan silent strip (berdasarkan aturan bare JID);
    - suffix `@c.us` → ganti ke `@s.whatsapp.net` (kanonis);
    - terima `@s.whatsapp.net` (digit >=8), `@lid` (digit >=8), `@g.us` (bagian lokal nonempty);
    - reject `@broadcast`, `@newsletter`, `status@`, `@g.us` dengan `:` dsb;
    - lainnya null.
  - `parseFavoritesList(input: unknown): { status:'ok'; ids:string[]; rejected:number } | { status:'malformed' }`:
    - input harus array; elemen invalid dibuang & dihitung `rejected`; duplikat setelah normalisasi dibuang **mempertahankan posisi pertama**; urutan dipertahankan.
  - `phoneDigitsFromFavoriteJid(jid:string): string | null` (hanya tipe phone → digit; lid/group → null).
- 3.5 Buat `src/services/whatsapp-favorites.service.ts`:
  - dependencies import: `prisma`, `logBestEffortError`, `customerLabelStateService`, `labelIdentityService`, `getWahaClientForTenant`, pure helpers.
  - `applyFavoritesList(args: { tenantId; rawList: unknown; source: 'webhook'|'waha_api'|'boot'|'admin'; eventTimestamp?: number|string|null; eventId?: string|null }): Promise<{ status: 'applied'|'ignored'|'stale'|'partial'|'empty_clear'; stored: number; projected: number; unresolved: number; reason?: string }>`:
    1. `parseFavoritesList`; bila malformed → return `ignored` (tanpa DB write).
    2. `customerLabelStateService.runExclusive(\`favorites-sync:${tenantId}\`, async () => { ... })`.
    3. Stale guard: `eventTs = eventTimestamp ? new Date(Number(...)) : null`; baca `prisma.whatsappFavoriteSync.findUnique({where:{tenant_id: tenantId}})`; bila `eventTs && row?.last_event_at && eventTs.getTime() < row.last_event_at.getTime()` → return `stale`.
    4. Resolve nomor customer untuk setiap JID tipe phone/lid: phone → digit; lid → `await labelIdentityService.resolvePhoneForLid(tenantId, jid)` (try/catch per item; gagal → unresolved). Batasi concurrency (mis. worker pool kecil 4) agar webhook tidak lama; only for lid.
    5. Cari label internal `Favorites`: `prisma.label.findFirst({ where: { tenant_id: tenantId, name: { equals: FAVORITES_LABEL_NAME, mode: 'insensitive' } }, select:{id:true,name:true} })`. Bila tidak ada → tetap simpan source rows + sync meta, log `[FAVORITES SYNC] label internal Favorites belum ada untuk tenant=...`; status `partial`; projected 0.
    6. Cari customer yang cocok: `prisma.customer.findMany({ where: { tenant_id: tenantId, phone: { in: [...phones] } }, select: { id:true, phone:true } })`; buat `desiredCustomerIds` Set (dedupe; LID+PN menunjuk customer sama → satu).
    7. Baca current projection: `prisma.customerLabel.findMany({ where: { label_id: label.id, customer: { tenant_id: tenantId } }, select: { customer_id:true } })` → `currentIds`.
    8. Simpan source of truth secara atomik:
       ```ts
       await prisma.$transaction(async (tx) => {
         await tx.whatsappFavorite.deleteMany({ where: { tenant_id: tenantId } });
         if (normalizedIds.length > 0) {
           await tx.whatsappFavorite.createMany({
             data: normalizedIds.map((jid, index) => ({ tenant_id: tenantId, jid, position: index, updated_at: now })),
             skipDuplicates: true,
           });
         }
         await tx.whatsappFavoriteSync.upsert({
           where: { tenant_id: tenantId },
           update: { last_event_at: eventTs ?? now, last_event_id: eventId ?? null, updated_at: now },
           create: { tenant_id: tenantId, last_event_at: eventTs ?? now, last_event_id: eventId ?? null, updated_at: now },
         });
       });
       ```
       (Bila Prisma mock test menyulitkan interactive transaction, ekstrak ke fungsi `persistFavoritesSnapshot(tx,...)` dan test dengan tx palsu; jangan menurunkan atomisitas di kode produksi.)
    9. Proyeksi `customer_labels` (hanya jika label ada): `toAdd = desiredIds - currentIds`, `toRemove = currentIds - desiredIds`; untuk tiap customer id, jalankan `customerLabelStateService.runExclusive(\`label-state:${tenantId}:${customerId}\`, ...)` → `applyLabelAssociationRowChange({ customerId, labelId: label.id, added:true/false })`; catch per-customer & log; jangan sentuh label Hold/Admin/boolean; tidak membuat customer baru untuk JID tak dikenal; **grup tidak diproyeksikan** (masuk source saja); list kosong → `toRemove = semua current` (clear badge semua customer tenant).
       - Catatan: label Favorites bukan kategori Hold/Admin di `classifyInternalLabelFlags` (`src/domain/label-flags.ts:41-47`) sehingga boolean tidak berubah; `labels_synced_at` tidak wajib diubah untuk proyeksi ini (atau update via `customerService` kalau mau; rekomendasi: tidak, biar tidak memicu saingan logika).
    10. Log ringkas tanpa data pribadi berlebih: `[FAVORITES SYNC] tenant=... source=... status=... stored=N projected=+A/-R unresolved=U label=Favorites`.
  - `reconcileFromWaha(tenantId, origin='admin_sync' | 'boot'): Promise<{ status: 'ok'|'disabled'|'unavailable'|'malformed'; count?: number; reason?: string }>`:
    1. Cek tenant provider: `prisma.tenant.findUnique({ where: { id: tenantId }, select: { whatsapp_provider: true } })`; bila `WABA` → `disabled`; bila DB error → `unavailable` (jangan clear apa pun).
    2. `getWahaClientForTenant(tenantId)`; panggil `client.getFavoriteChatIds()` (fungsi ditambah Fase 4; di fase 3 bisa import optional dan guard typeof). Bila hasil `!ok` → return `unavailable` **tanpa menimpa stored**.
    3. `applyFavoritesList({tenantId, rawList: res.ids, source: origin === 'boot' ? 'boot' : 'waha_api', eventTimestamp: null, eventId: null})`.
  - `getStoredFavorites(tenantId)` → `prisma.whatsappFavorite.findMany({ where:{tenant_id:tenantId}, orderBy:{position:'asc'}, select:{jid:true, position:true, updated_at:true} })` + meta sync.
- 3.6 Buat `src/services/ingress/favorites-event.service.ts`:
  ```ts
  export async function handleFavoritesUpdateEvent(event: WahaWebhookEvent, tenantId: string): Promise<void> {
    try {
      const payload: any = (event as any)?.payload;
      if (!payload || !Array.isArray(payload.ids)) {
        console.warn(`[FAVORITES EVENT] IGNORED payload tidak valid tenant=${tenantId}`);
        return;
      }
      const res = await whatsappFavoritesService.applyFavoritesList({
        tenantId,
        rawList: payload.ids,
        source: 'webhook',
        eventTimestamp: (event as any)?.timestamp ?? null,
        eventId: (event as any)?.id ?? null,
      });
      console.log(`[FAVORITES EVENT] OK tenant=${tenantId} status=${res.status} stored=${res.stored} projected=${res.projected} unresolved=${res.unresolved}`);
    } catch (err: any) {
      console.warn(`[FAVORITES EVENT] Failed: tenant=${tenantId}:`, err?.message || err);
    }
  }
  ```
- 3.7 Unmap mapping salah `waha_label_id="2"` (setelah Fase 0 mengonfirmasi id label internal `Favorites`):
  ```powershell
  $admin=(Get-Content "C:\Users\User\Documents\chatbot AG\.env"|Select-String '^ADMIN_API_KEY=').Line.Split('=',2)[1].Trim().Trim('"')
  Invoke-RestMethod -Method Patch -Uri "http://localhost:3000/api/admin/labels/<ID_LABEL_FAVORITES>" -Headers @{'x-api-key'=$admin} -ContentType 'application/json' -Body '{"waha_label_id":null}'
  ```
  Acceptance: response `waha_label_id: null`; label `Favorites` tetap ada; `SELECT ... WHERE waha_label_id='2'` = 0 row; tidak menghapus label. (Bila eksekusi API gagal DB offline, lakukan `UPDATE labels SET waha_label_id=NULL WHERE id='<ID>' AND tenant_id='default-tenant';` setelah backup — data fix, bukan migrasi.)
- 3.8 `tests/setup.ts`: tambah delegate mock `whatsappFavorite` dan `whatsappFavoriteSync` (findUnique/findFirst/findMany/create/createMany/update/updateMany/upsert/delete/deleteMany sesuai, semua reject `Database offline`) setelah `customerLabel` (`:564-575`). Pastikan `$transaction` mock existing tetap.
- 3.9 Test adversarial baru:
  - `tests/unit/favorites-list.test.ts` (min 12 kasus): list kosong valid; duplikat → posisi pertama; urutan dipertahankan; whitespace; `@c.us`→`@s.whatsapp.net`; `@lid` valid; `@g.us` valid; device suffix `628...:12@s.whatsapp.net` ditolak; `...@lid:2` ditolak; `@broadcast`/`@newsletter` ditolak; objek `{id}` diterima; input non-array/string → malformed; array berisi campuran valid/invalid → rejected count.
  - `tests/unit/whatsapp-favorites-service.test.ts` (min 18 kasus): full list replace (deleteMany + createMany posisi benar); tambah 2 favorit → 2 baris; unfavorite 1 dari 2 → hanya 1 row projection dihapus (customer_labels deleteMany terhadap id yang tepat, bukan semua); list kosong → source kosong & semua `customer_labels` Favorites tenant dihapus; LID terpetakan ke customer sama dengan PN dedupe; LID tak terpetakan → tetap tersimpan di `whatsapp_favorites`, tidak ada row customer_labels, unresolved=1; grup → tersimpan, tidak diproyeksikan; stale timestamp lebih lama → `stale`, tidak ada write; timestamp sama → idempotent; malformed payload → `ignored`, tidak ada write/clear; label internal Favorites tidak ada → source tersimpan, `partial`, warning; DB error → tidak throw ke pemanggil (service catch/log); reconcileFromWaha non-ok → `unavailable` dan stored tidak berubah; provider WABA → `disabled`; tenant lookup error → `unavailable`; dua event bersamaan diserialisasi lock; `eventTimestamp null` dari sync API diterima.
  - Update/ biarkan `tests/unit/customer-label-flag-sync.test.ts` tetap PASS (fixture label id 2 mocks; jangan ubah perilaku produksi).
- 3.10 Jalankan test fokus + typecheck:
  ```powershell
  npm run typecheck
  npx vitest run tests/unit/favorites-list.test.ts tests/unit/whatsapp-favorites-service.test.ts tests/unit/customer-label-flag-sync.test.ts tests/unit/label-flag-domain.test.ts tests/unit/v3/waha-label-ban-invariant.test.ts
  ```
  Acceptance: semua PASS; `npm run check:silent-catch` PASS (gunakan `logBestEffortError`/`safe-catch-ok` sesuai pola; jangan silent catch baru).

**Verifikasi Fase 3:** migrasi apply + drift empty; typecheck; test baru + regresi label PASS.
**Rollback Fase 3:** hapus file baru + revert schema/migration/setup (git checkout); bila migrasi sudah di DB lokal: restore dump `wa_clinic_db-pre-favorites-<ts>.sql` (atau `DROP TABLE whatsapp_favorites, whatsapp_favorites_sync;` dengan izin — backup tersedia); mapping `waha_label_id` bisa dipulihkan via PATCH bila perlu.

---

### FASE 4 — App: webhook event, daftar event WAHA, client pull, boot reconcile, admin API (blast radius: aktif membaca event)

**Tujuan:** menghubungkan overlay→app: webhook `favorites.update` diproses, event didaftarkan di session WAHA, app bisa pull `GET favorites` saat boot/manual, API admin read/sync.

**File disentuh:**
- `src/routes/webhook.route.ts` (cabang event)
- `src/services/whatsapp-provider.service.ts:270-280` (tambah `favorites.update` di array events)
- `src/integrations/waha/client.ts` (tambah method `getFavoriteChatIds`, events `:1579`, optional interface `IWahaClient` `:105-147`)
- `src/integrations/waha/types.ts` (opsional tambah payload favorites)
- `src/app.ts` (boot reconcile setelah syncSessionWebhooks)
- `src/routes/admin/favorites.subroute.ts` (baru) + `src/routes/admin.route.ts` (import + register)
- test: `tests/integration/webhook-favorites.test.ts`, `tests/integration/favorites-admin.test.ts`, `tests/unit/waha-favorites-client.test.ts` (baru)

**Micro-tasks:**
- 4.1 `src/routes/webhook.route.ts`: import `{ handleFavoritesUpdateEvent }` dari `../services/ingress/favorites-event.service`; sisipkan setelah blok tenant resolve (`:152`) sebelum cabang label (`:154`):
  ```ts
  if (event.event === 'favorites.update') {
    await handleFavoritesUpdateEvent(event, resolvedTenantId);
    return reply.status(200).send({ status: 'FAVORITES_EVENT_PROCESSED' });
  }
  ```
- 4.2 `src/services/whatsapp-provider.service.ts` array events `:270-280` tambah `'favorites.update'` setelah `'label.chat.deleted'`. **Wajib** karena `syncSessionWebhooks` (`:355-357`) menimpa webhooks dengan `desired.webhooks`.
- 4.3 `src/integrations/waha/client.ts`:
  - `:1579` array events di `startSession` tambah `'favorites.update'`.
  - Tambah interface `getFavoriteChatIds?(): Promise<{ ok: true; ids: string[] } | { ok: false; error: string }>` di `IWahaClient` dan implementasi public di `WahaClient`:
    ```ts
    public async getFavoriteChatIds(): Promise<{ ok: true; ids: string[] } | { ok: false; error: string }> {
      if (this.shouldMock) return { ok: true, ids: [] };
      try {
        const response = await axios.get(`${this.baseUrl}/api/${this.session}/chats/favorites`, {
          headers: this.headers,
          timeout: this.timeoutMs,
        });
        const raw = response.data?.ids ?? response.data?.favorites ?? [];
        const ids = (Array.isArray(raw) ? raw : [])
          .map((x: any) => (typeof x === 'string' ? x : x?.id))
          .filter((x: any) => typeof x === 'string' && x.length > 0);
        return { ok: true, ids };
      } catch (error: any) {
        console.warn('[WAHA API WARN] getFavoriteChatIds gagal:', error?.response?.status || error?.code || 'error');
        return { ok: false, error: error?.message || 'waha_error' };
      }
    }
    ```
    Acceptance: guard `waha-label-ban-invariant` tetap PASS (method tidak match pola mutasi label); tidak ada pemanggil selain service favorites.
- 4.4 `src/integrations/waha/types.ts`: tambahkan `export interface WahaFavoritesPayload { ids?: string[]; count?: number; initialSync?: boolean }` (opsional) dan perluas tipe; tidak wajib.
- 4.5 Boot reconcile di `src/app.ts` sekitar callback `syncSessionWebhooks` (`:413-437`): setelah/bersamaan (non-blocking, best-effort catch log) panggil:
  ```ts
  import('./services/whatsapp-favorites.service').then(({ whatsappFavoritesService }) =>
    whatsappFavoritesService.reconcileFromWaha(tid, 'boot').catch((_e: any) =>
      console.warn(`[FAVORITES BOOT] reconcile gagal tenant ${tid}:`, _e?.message || _e)
    )
  );
  ```
  Hanya untuk tenant dengan provider WAHA (service sendiri cek provider); jangan block startup; WAHA belum WORKING → `unavailable`, stored tidak berubah.
- 4.6 Admin route baru `src/routes/admin/favorites.subroute.ts`:
  ```ts
  import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
  import { whatsappFavoritesService } from '../../services/whatsapp-favorites.service';
  import { resolveSessionTenantId } from './route-helpers';
  import { auditService } from '../../services/audit.service';
  export async function favoritesAdminRoutes(fastify: FastifyInstance) {
    fastify.get('/api/admin/favorites', async (request: FastifyRequest, reply: FastifyReply) => {
      const tenantId = resolveSessionTenantId(request);
      try {
        const data = await whatsappFavoritesService.getStoredFavorites(tenantId);
        return reply.status(200).send({ success: true, data });
      } catch (err: any) {
        return reply.status(503).send({ success: false, error: 'Gagal membaca daftar favorites.' });
      }
    });
    fastify.post('/api/admin/favorites/sync', async (request: FastifyRequest, reply: FastifyReply) => {
      const tenantId = resolveSessionTenantId(request);
      const result = await whatsappFavoritesService.reconcileFromWaha(tenantId, 'admin_sync');
      try {
        await auditService.logAdminAction({
          apiKey: (request as any).adminKeyUsed,
          adminIdentity: (request as any).adminIdentity,
          tenantId,
          action: 'FAVORITES_SYNC',
          targetId: tenantId,
          payload: { status: result.status, count: result.count ?? null },
          ipAddress: request.ip,
        });
      } catch {}
      return reply.status(200).send({ success: result.status === 'ok', data: result });
    });
  }
  ```
  (Sesuaikan signature `auditService.logAdminAction` dengan existing; hindari catch kosong — gunakan `logBestEffortError` sesuai `check:silent-catch`.)
  Daftarkan di `src/routes/admin.route.ts`: import `favoritesAdminRoutes` lalu `fastify.register(favoritesAdminRoutes);` setelah `labelsAdminRoutes` (`:343`).
- 4.7 Tests:
  - `tests/unit/waha-favorites-client.test.ts`: mock axios GET mengembalikan `{data:{ids:['a@lid','b@g.us']}}` → ok; response array/`favorites`; HTTP error → `{ok:false}` tanpa throw; mock mode `shouldMock` → `{ok:true,ids:[]}`.
  - `tests/integration/webhook-favorites.test.ts`: `buildApp()` + `app.inject({method:'POST',url:'/webhook',payload:{event:'favorites.update',session:'default',timestamp:Date.now(),payload:{ids:['65154721022180@lid']}}})` → 200 `FAVORITES_EVENT_PROCESSED`; mock service spy dipanggil dengan tenant & timestamp; payload `ids` bukan array → 200 dan `[FAVORITES EVENT] IGNORED`; pastikan event `label.chat.added` existing tetap `LABEL_EVENT_PROCESSED`.
  - `tests/integration/favorites-admin.test.ts`: GET 401 tanpa auth; GET 200 data tersimpan (mock); POST sync memanggil service & mengembalikan `status:'ok'`; provider WABA → `disabled`; audit dipanggil (sesuai pola test admin existing).
  - Update test yang mengassert daftar event session default (grep `label.chat.deleted` di tests/): tambahkan `favorites.update` pada ekspektasi; jangan melonggarkan assertion lain.
- 4.8 Regression gate Fase 4:
  ```powershell
  npm run typecheck
  npm run build
  npm run check:reuse
  npm run check:architecture
  npm run check:silent-catch
  npx vitest run tests/unit/waha-favorites-client.test.ts tests/integration/webhook-favorites.test.ts tests/integration/favorites-admin.test.ts tests/integration/waha-webhook.test.ts tests/unit/v3/waha-label-ban-invariant.test.ts tests/unit/customer-label-flag-sync.test.ts tests/unit/label-outbound-sync.test.ts tests/integration/label-events.test.ts tests/integration/admin-customer-label.test.ts tests/integration/labels-admin.test.ts
  ```
  Acceptance semua PASS. Bila baseline gate perlu update (file-size/route count dsb) lakukan hanya via jalur resmi `--update-baseline --allow-update --allow-increase --reason=...` dan catat alasan; tidak melonggarkan aturan.
- 4.9 Terapkan ke session WAHA lokal berjalan: restart app dev (atau trigger `syncSessionWebhooks` via boot app), lalu verifikasi:
  ```powershell
  Invoke-RestMethod "http://localhost:3001/api/sessions/default" -Headers @{'X-Api-Key'=$k} | ConvertTo-Json -Depth 30
  # cek webhooks[0].events memuat 'favorites.update'
  docker logs clinic-waha 2>&1 | Select-String -Pattern 'Ignoring unknown webhook events'
  ```
  Acceptance: event `favorites.update` ada di session config; tidak ada log unknown event; app log `[WhatsAppProvider] Webhook events disinkronkan`/sukses.

**Verifikasi Fase 4:** semua 4.8–4.9 PASS.
**Rollback Fase 4:** revert file fase via git; `syncSessionWebhooks` otomatis mengembalikan daftar lama bila app lama di-restart; layanan favorites belum mengubah data production sampai event diterima (DB table bisa dibiarkan/drop via restore).

---

### FASE 5 — E2E lokal end-to-end + regresi penuh (blast radius: data lokal nomor internal)

**Tujuan:** membuktikan event HP → WAHA event → webhook app → `whatsapp_favorites` + `customer_labels` → badge Live Chat; un-favorite menghapus; full-list & edge cases; sesi aman.

**Matriks uji (catat output ke `waha-pin\logs\favorites-e2e-<ts>.md`):**
| # | Skenario | Acceptance |
|---|---|---|
| F1 | HP Add to Favorites 1 chat internal (`65154721022180@lid`) | WAHA log `favorites.update: count=1`; `GET /api/default/chats/favorites` ids berisi 1; webhook app log `[FAVORITES EVENT] OK ...`; `whatsapp_favorites` 1 row pos 0; `customer_labels` label `Favorites` untuk customer 6288235780925 bertambah; boolean `is_hold_labeled`/`is_admin_labeled` tidak berubah; `GET /api/admin/live-chat/conversations/<conv>` `customerLabels` memuat Favorites; badge UI tampil setelah refresh/cache |
| F2 | HP tambah favorit chat kedua | `ids` panjang 2 urutan benar; `whatsapp_favorites` pos 0 & 1; 2 customer_labels (bila chat kedua customer dikenal); tidak duplikat |
| F3 | HP lepas favorit satu chat | event full list length 1; source tersisa 1; customer_labels hanya 1 customer tersisa (hapus 1); badge chat removed hilang |
| F4 | HP lepas favorit terakhir | event `ids: []`; `whatsapp_favorites` 0 row; semua `customer_labels` Favorites tenant 0 row (badge hilang semua); label lain utuh |
| F5 | HP favoritkan grup (`@g.us`) | source `whatsapp_favorites` menyimpan jid grup; TIDAK ada customer_labels dibuat; tidak error |
| F6 | Restart app / panggil `POST /api/admin/favorites/sync` | data source + proyeksi konsisten; idempoten; tidak duplikat; log boot reconcile `ok` |
| F7 | WAHA mati / endpoint error saat `POST /api/admin/favorites/sync` | response `unavailable`/`disabled`; `whatsapp_favorites` dan `customer_labels` existing TIDAK terhapus (fail-closed) |
| F8 | Webhook malformed (`payload.ids = "x"` / hilang / elemen invalid) | 200 `FAVORITES_EVENT_PROCESSED`; log `IGNORED`; tidak ada write/clear; elemen invalid dibuang (rejected) |
| F9 | Dua event out-of-order (timestamp lama dikirim setelah timestamp baru) | event lama `stale`, DB mengikuti event yang lebih baru |
| F10 | Retry webhook duplicate event id/timestamp sama | idempoten; count source/customer_labels tidak bertambah |
| F11 | Verifikasi keamanan WAHA | 0 `device_removed`/`stream:error`/`invalid wire`/`Failed to decode`; sesi `default` WORKING; label WAHA id 2 tetap label predefined (association labelId=2 tetap 0, tidak dipakai) |
| F12 | Parafrase/variasi payload nyata (bukan hanya happy path): urutan favorit campuran `@lid` + `@s.whatsapp.net` + `@g.us`, duplikat JID, JID device (`:12`) | source menyimpan yang valid sesuai urutan/dedupe; JID device ditolak dengan log/`rejected`; tidak crash; tidak ada customer palsu (LID tak terpetakan tidak membuat customer) |
| F13 | Live Chat badge via API + UI (tutup/tutup ulang percakapan, reload) | `customerLabels` di API memuat label Favorites; bila UI belum cache-refresh, tunggu/tutup buka percakapan; dokumentasikan bila perlu refresh |
| F14 | Guard image + overlay pasca swap | `verify-image-protocol.ps1` v5 PASS di image aktif; `verify-favorites-contract.js` PASS; `verify-pin-lid-contract.js`/`verify-label-lid-contract.js` PASS |

**Micro-tasks:**
- 5.1 Siapkan data uji: pastikan customer uji ada; catat baseline DB (`whatsapp_favorites` 0 row, `customer_labels` Favorites 0 row) sebelum F1.
- 5.2 Jalankan F1–F5 berurutan di HP nomor internal; setelah tiap aksi ambil output endpoint/log/DB (query psql). Jangan uji ke chat pelanggan.
- 5.3 Jalankan F6–F10 via API/webhook curl/Invoke-RestMethod (gunakan `x-api-key` admin; jangan echo secret); F9 bisa kirim payload manual dengan timestamp lebih lama via `Invoke-RestMethod -Method Post http://localhost:3000/webhook` (unsigned lokal diizinkan test env; atau gunakan secret sesi) — pastikan tidak memakai event produksi.
- 5.4 Cek F11 logs + F14 guards.
- 5.5 Regression penuh:
  ```powershell
  npm run typecheck
  npm run build
  npm run check:reuse
  npm run check:architecture
  npm run check:silent-catch
  npm test
  ```
  Simpan output `waha-pin\logs\favorites-f5-final-*.txt`. Failure yang diklaim pre-existing wajib dibuktikan revert-and-rerun (kembalikan file fase test terkait ke HEAD lalu jalankan test sama) sebelum dinyatakan bukan regresi (lihat AGENTS.md Best-Practice Gerbang Regresi).
- 5.6 Bersihkan data uji? **Jangan** hapus source favorites milik user; bila ada favorite QA sisa, listkan; cleanup hanya atas persetujuan user (un-favorite di HP atau admin sync). Jangan hapus label internal Favorites.

**Verifikasi Fase 5:** semua F1–F14 PASS (bila F13 UI cache belum tampil, catat dan refresh; harus tampil).
**Rollback Fase 5:** restore dump bila data uji merusak; image rollback seperti Fase 2; app rollback git; tidak ada mutasi HP (inbound only).

---

### FASE 6 — OPSIONAL (BELUM DIEKSEKUSI TANPA KEPUTUSAN USER): Outbound Favorites sistem→HP

**Peringatan:** Ini full-list overwrite App State `regular_high` index `['favorites']` (`OP.SET`; list kosong valid). Risiko tinggi: menimpa daftar favorit akun/perangkat lain, batas max 100, konflik HTTP 409; risiko `device_removed` kelas App State Baileys (#3197/#3227/#2940). Rekomendasi: **JANGAN dikerjakan di plan ini** sampai user memilih secara eksplisit; default hanya inbound HP→sistem. Bila nanti disetujui, buat plan terpisah dengan gate flag tenant opt-in `sync_favorites_to_whatsapp` default false dan **hanya aksi admin eksplisit** (bukan otomatis tiap perubahan DB):
- Migrasi flag tenant + API PATCH `/api/admin/whatsapp-provider`.
- Overlay Baileys `chatModificationToAppPatch` cabang `'favorites' in mod` → `syncAction.favoritesAction {favorites: ids.map(id=>({id}))}`, index `['favorites']`, type `regular_high`, apiVersion sesuai referensi (cek upstream), operation `OP.SET` **saja** (DILARANG `OP.REMOVE`); patched Socket/chats `setFavorites` semantics (max 100, conflict 409) — butuh verifikasi Fase 0 lanjutan karena Baileys lama belum punya.
- Endpoint WAHA `POST /api/:session/chats/favorites` dengan validasi array JID max 100, guard policy `Action.Send`, log; seam app tunggal `favoritesSyncService.syncToWhatsApp()` flag-gated; test guard.
- Rollback/anchor baru; wajib uji HP internal dulu; docs & known issue risiko.

---

### FASE 7 — Dokumentasi, Known Issues, Feature Inventory, Changelog

**File disentuh:**
- `docs/KNOWN_ISSUES.md` (#412 di `:6-16`) — tambah update 2026-12-28: koreksi Favorites bukan label id 2; mekanisme `favoritesAction` field 56; overlay image `waha-pin:2026.11.1-lid-label-fav`; event `favorites.update` payload objek `{ids,count,initialSync}`; tabel `whatsapp_favorites`/`whatsapp_favorites_sync`; proyeksi ke `customer_labels` label `Favorites`; mapping `waha_label_id=2` di-unmap; batasan: grup tidak diproyeksikan, JID LID tak terpetakan hanya source, inbound always-on (jika disetujui), outbound belum/opsional; status lokal belum deploy live; hasil H-FAV/F1–F14.
- `docs/FEATURE_INVENTORY.md`: update baris sinkron label (`:56`) atau tambah baris fitur Favorites; tambah kronologi 2026-12-28 di dekat `:334`. Cantumkan endpoint admin baru `GET /api/admin/favorites`, `POST /api/admin/favorites/sync`, event webhook `favorites.update`, endpoint WAHA `/api/:session/chats/favorites`, tabel DB.
- `docs/WAHA_LABEL_GUIDANCE.md`: tambah bagian Favorites (bedakan label predefined id 2 vs favoritesAction; overlay & guard v5; cara cek `GET /api/default/chats/favorites`; mapping internal Favorites tanpa `waha_label_id`; jangan kira label.chat event untuk hati).
- `C:\Users\User\Documents\waha-pin\SWITCH-WAHA.md` (di luar repo, sesuai lokasi panduan sebenarnya): tabel image tambah `waha-pin:2026.11.1-lid-label-fav`; anchor rollback `clinic-waha-2026.11.1-lid-label-...`; guard v5; catat event webhook `favorites.update` wajib ada di session config/env yang dipakai; jangan hilangkan event label.
- `CHANGELOG.md`: entri 2026-12-28 di bawah `[Unreleased]` dengan ringkasan perubahan + bukti test + status lokal belum deploy.
- Catat temuan repo pembanding: Baileys upstream (sudah mendukung `favorites.update`/`setFavorites`), whatsapp-rust `src/features/favorites.rs` (referensi di prompt; belum diverifikasi planner — Fase 0/7 catat sebagai pembanding eksternal), whatsmeow belum (bila belum dicek, tulis "belum diverifikasi" — jangan mengarang).
- Update `plans/` referensi silang? Tidak perlu menulis ulang plan lama; cukup rujuk plan ini di KNOWN_ISSUES #412.

**Verifikasi Fase 7:**
```powershell
npm run typecheck
npx vitest run tests/unit/v3/waha-label-ban-invariant.test.ts tests/unit/favorites-list.test.ts tests/unit/whatsapp-favorites-service.test.ts tests/integration/webhook-favorites.test.ts tests/integration/favorites-admin.test.ts
npm run check:architecture
```
Acceptance: docs tidak memuat klaim terverifikasi palsu; semua path/angka sesuai hasil Fase 0–5; gate PASS.
**Rollback Fase 7:** revert perubahan docs via git; panduan SWITCH-WAHA simpan backup sebelum edit.

---

## 4. Risks & rollback

| Risiko | Dampak | Mitigasi / rollback |
|---|---|---|
| R1 `favoritesAction` tidak pernah dikirim WA ke companion / tidak diproses collection `regular_high` (H1/H2) | Fitur tak berfungsi | Gate STOP Fase 0/2; jangan lanjut; catat blocker #412; jangan fallback polling chat (bukan sumber resmi) |
| R2 Patch Baileys `chat-utils.js` merusak decode App State | Sesi/logout/`device_removed` | Patch hanya cabang decode tanpa `OP.REMOVE`; guard kontrak; uji lokal nomor internal; anchor container lama; rollback image segera bila ada pola terlarang |
| R3 Payload event array merusak `events2` (`_eventId` pada array) | Event webhook rusak | Kontrak payload objek `{ids,count,initialSync}` (dikunci guard + test) |
| R4 Tabel `favorites` tambahan di SQLite store mengganggu image lama saat rollback | Validasi schema error | `CREATE TABLE IF NOT EXISTS`; schema validation hanya untuk `NOWEB_STORE_SCHEMA`; tabel ekstra diabaikan image lama (verifikasi Fase 0); backup volume |
| R5 Resolusi LID→PN saat webhook memanggil WAHA `/lids` banyak/lambat | Webhook timeout/retry | Pakai cache/DB dulu; concurrency terbatas; catch per JID; unresolved tetap di source; reconcile boot/admin |
| R6 Event webhook hilang saat app down > retry | Data stale | Boot reconcile `GET /favorites` + endpoint admin sync; tidak menghapus data saat unavailable |
| R7 Label internal `Favorites` dihapus/rename admin | Proyeksi gagal diam-diam | Log warning `[FAVORITES SYNC]`; pertimbangkan proteksi nama sistem (opsional, keputusan user); jangan auto-create label dari kode |
| R8 Admin assign/remove label Favorites manual tertimpa event berikutnya | Kebingungan operator | Dokumentasikan Favorites = mirror daftar HP; event/sync adalah sumber otoritatif |
| R9 Event out-of-order / retry | State regresi/duplikat | `last_event_at` guard `<`, upsert/delete idempoten, lock per tenant + per customer |
| R10 Stale timestamp / clock | Event valid terlewat | Timestamp dari WAHA `_timestampMs`; boot sync pakai now; equality accepted; monitor log `stale` |
| R11 Prisma mock offline / test baru | Test crash | Tambah delegate mock; test service mock transaksi; jalankan suite |
| R12 File baseline reuse/architecture naik | Gate merah | Update hanya jalur resmi dengan alasan; jangan longgarkan guard label |
| R13 Mapping `waha_label_id="2"` salah memicu outbound label sync | Mutasi label id 2 tak diinginkan | Unmap via PATCH null (Fase 3.7); guard label sync tetap fail-closed bila null |
| R14 Add event ke session config salah satu tempat | Event tidak terkirim | Update dua lokasi: `buildDefaultSessionConfig` & `client.startSession`; verifikasi GET session config |
| R15 Data pribadi JID non-customer tersimpan | Privasi | Source full-list diperlukan untuk clear/order; batasi akses admin; jangan log JID mentah; keputusan retensi user |

**Rollback total lokal:**
1. App: `git checkout -- <file fase>` + hapus file baru; bila DB sudah kena migrasi, restore dump `wa_clinic_db-pre-favorites-<ts>.sql` (backup Fase 0/2) atau drop 2 tabel baru dengan izin.
2. WAHA: `docker stop clinic-waha; docker rm clinic-waha; docker rename clinic-waha-2026.11.1-lid-label-fav-<ts> clinic-waha; docker start clinic-waha`; verifikasi image kembali `waha-pin:2026.11.1-lid-label`. Volume sesi tidak perlu restore kecuali ada kerusakan; bila perlu restore tar `waha_sessions-pre-favorites-<ts>.tar.gz` hanya dengan izin user (destruktif).
3. Mapping label: bisa dipulihkan `waha_label_id="2"` via PATCH bila memang diinginkan (tidak disarankan); jangan menghapus label internal.
4. Dokumentasi: revert commit/docs.

## 5. Pertanyaan terbuka (butuh keputusan user sebelum/ketika eksekusi)

1. **Outbound Favorites (sistem→HP)**: setuju **ditunda** (hanya inbound HP→sistem di plan ini), atau mau dibuat fase terpisah gated flag `sync_favorites_to_whatsapp` default OFF? Rekomendasi: tunda karena full-list overwrite App State + max 100 + risiko 409/device events.
2. **Inbound always-on vs flag**: apakah sinkronisasi inbound Favorites boleh selalu aktif (pasif, tanpa mutasi App State) untuk tenant WAHA, atau perlu flag tenant tersendiri? Rekomendasi: always-on untuk inbound (mengikuti label inbound yang juga selalu aktif).
3. **Group chat favorite**: disimpan di source tapi tidak diproyeksikan ke badge customer — setuju? (Rekomendasi: ya; grup bukan customer perorangan.)
4. **Label internal Favorites**: tetap nama `Favorites` (dicari case-insensitive) tanpa kolom baru, `waha_label_id` di-null-kan; tidak ditambahkan ke `DEFAULT_SYSTEM_LABELS`? Perlu ditambahkan ke proteksi `SYSTEM_LABEL_NAMES` agar tidak bisa dihapus admin? (Rekomendasi: unmap id 2; pertimbangkan proteksi agar label tidak hilang.)
5. **JID favorit yang belum terpetakan (LID tanpa mapping)**: simpan di source + log, tidak membuat customer; apakah perlu retry resolusi otomatis saat mapping LID baru masuk (mis. hook di `labelIdentityService.persistLidMapping`) atau cukup event/sync berikutnya? (Rekomendasi: cukup event/sync berikutnya + admin sync; hindari hook kompleks.)
6. **Data pribadi favorit non-customer**: source menyimpan seluruh JID favorit (termasuk chat pribadi/grup). Setuju menyimpannya per tenant, atau perlu batasan retensi/minimisasi? (Rekomendasi: simpan full-list karena semantik clear/urutan; akses admin-only, tanpa log JID.)
7. **Manual admin assign label Favorites**: saat ini route label mengizinkan assign/remove manual; proyeksi event berikutnya akan menimpa. Setuju (dokumentasikan sebagai mirror), atau perlu label Favorites dijadikan read-only di UI/API admin? (Butuh keputusan terpisah.)
8. **Interval reconcile**: cukup webhook + boot reconcile + endpoint manual admin (tanpa cron/polling)? (Rekomendasi: ya, hindari polling WAHA.)
