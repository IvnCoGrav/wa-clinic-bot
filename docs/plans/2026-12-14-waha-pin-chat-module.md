# Plan Detail: Endpoint Pin Chat WAHA (Custom Build) — Uji Nomor Tester

> ## ⛔ DEPLOY FREEZE (instruksi pengguna, 2026-12-14)
> **Jangan `git push` dan jangan deploy ke live sampai pengguna menyatakan fitur ini SELESAI.**
> Selama belum ada konfirmasi: hanya kerjakan di lokal, **lewati** langkah push/deploy.
> Status saat ini: **BELUM SELESAI** (verifikasi pin/unpin tertunda akibat gangguan Meta-wide).

> ## STATUS IMPLEMENTASI (2026-12-14)
>
> | Fase | Status | Bukti |
> |---|---|---|
> | 0 Build baseline | SELESAI (alternatif) | `yarn install` penuh gagal: disk C: ±2 GB (`No space left on device`). Diganti build **overlay** di atas image resmi |
> | 1 Patch 3 file | SELESAI | `waha-pin\overlay-2026.7.2` (JS) + `waha-2026.7.2\src`, `waha-2026.11.1\src` (TS) |
> | 2 Build + swap | SELESAI | `waha-pin:2026.7.2-test2` berjalan; volume `waha_sessions` sama; backup volume tersedia |
> | 3 Uji pin | **REOPENED — insiden `device_removed`; kembali ke protokol SET standar** | `POST /pin` → **201**; unpin gagal `service-unavailable` saat gangguan Meta-wide → dipatch ke `OP.REMOVE` (**TERBUKTI SALAH** 2026-12-15: rangkaian pin/unpin memakai patch diikuti `401 device_removed` 00:24:29 UTC sesi `FAILED`). Jangan ulangi patch `OP.REMOVE`; perbaikan di `plans/2026-12-15-waha-pin-protocol-fix.md` (repo: `docs/plans/` bila disalin) |
> | 4 Naik 2026.11.1 | SOURCE SIAP, build ditunda | disk |
> | 5 Integrasi aplikasi | SELESAI | flag tenant, client, seam, route `wahaSync`, UI toggle, 22 tes, docs |
>
> **Blocker verifikasi:** gangguan Meta-wide 14 Des 2026 mulai 04:09–04:13 UTC (Facebook, Messenger, WhatsApp).
> HP resmi juga tidak bisa kirim/terima. Uji pin/unpin harus diulang setelah Meta pulih — panduan:
> `C:\Users\User\Documents\waha-pin\SWITCH-WAHA.md`
>
> **Perbaikan protokol (2026-12-15):** lihat [`plans/2026-12-15-waha-pin-protocol-fix.md`](../../plans/2026-12-15-waha-pin-protocol-fix.md) — Fase 3 di-reopen, patch `OP.REMOVE` dilarang, kembali ke `OP.SET` standar.

- **Tanggal:** 2026-12-14
- **Status:** PLAN FINAL — belum ada eksekusi kode. Menunggu persetujuan.
- **Persetujuan yang sudah diberikan:** basis versi, pemakaian nomor tester, mulai dari Fase 0–3.
- **Sumber analisis:** source WAHA `2026.11.1` (commit `985aa2d`, dikloning ke `C:\Users\User\Documents\waha-pin\waha`), image WAHA `noweb-2026.7.2` yang berjalan (`clinic-waha`), dan library Baileys di dalam container.

---

# BAGIAN I — ANALISIS MENDALAM

## 1.1 Bukti bahwa mekanismenya identik dengan label/arsip

| Fakta | Bukti (file:line) |
|---|---|
| Pin chat = patch App State `pin_v1`, tipe `regular_low`, apiVersion 5 | Baileys `lib/Utils/chat-utils.js:487-499` |
| Arsip chat = patch App State `archive`, tipe **`regular_low`**, apiVersion 3 | Baileys `lib/Utils/chat-utils.js:431-444` |
| Tandai belum dibaca = patch `markChatAsRead`, tipe **`regular_low`** | Baileys `lib/Utils/chat-utils.js:445-456` |
| WAHA memakai `chatModify` untuk arsip & unread | `src/core/engines/noweb/session.noweb.core.ts:1889-1926` |
| WAHA **tidak** mengekspos route pin chat | 25 controller disisir di `dist/api/` (image) — tidak ada |

**Kesimpulan:** benar, skemanya sama. Yang hilang hanyalah endpoint-nya.

## 1.2 Mengapa harus 3 lapis, bukan plugin

Dokumentasi resmi WAHA (`docs/how-to/development`) menyatakan:
- **Plugin** tidak punya akses database dan hanya mendapat `session`, `logger`, `config`, `deps`.
- **Module** hanya bisa menyumbang plugin/controller; tidak bisa memanggil engine.
- **"A new API method should be implemented across all engines where possible"** → lapis **Engines**.

Objek `this.sock` (yang memegang `chatModify`) bersifat privat di engine NOWEB. Mengaksesnya dari luar engine = bergantung pada internal → patah setiap upgrade. **Ditolak.**

Maka patch minimal yang benar: **abc (kontrak) → noweb (implementasi) → controller (HTTP)**.

## 1.3 Analisis risiko App State (diperdalam)

- Pin memakai koleksi **`regular_low`** — koleksi yang sama dengan kejadian `device_removed` Agustus (`docs/changelog/archive-2026-08.md:3306`).
- Namun `archive`/`unarchive` yang juga `regular_low` **sudah dipakai WAHA secara luas** dan berfungsi. Artinya `regular_low` sendiri bukan masalah; penyebab insiden adalah **bug encoding patch app-state** yang kemudian diperbaiki: changelog `2026.10.1` → *"NOWEB — fix app state sync — fix #2298, #2297"*.
- **Implikasi:** menjalankan pin di `2026.7.2` membawa risiko bug app-state lama. Menjalankan di `2026.11.1` membawa perbaikan tersebut, tetapi menambah variabel upgrade.

### Strategi dua tahap (mengisolasi variabel)

1. **Tahap A — patch `2026.7.2`** (paritas penuh). Volume `waha_sessions` yang ada bisa dipakai langsung → **tanpa scan QR ulang**. Kalau pin gagal, jelas bukan soal versi.
2. **Tahap B — patch `2026.11.1`** hanya setelah Tahap A terbukti, untuk mendapat perbaikan app-state sync.

## 1.4 Prasyarat teknis yang wajib terpenuhi

| Prasyarat | Alasan | Status |
|---|---|---|
| `WAHA_NOWEB_STORE_ENABLED=true` | `chatModify` butuh `lastMessages` dari store; tanpa store → `NoLastMessageInChatException` (422) | Aktif di compose |
| Session `WORKING` | `@WorkingSessionParam` menolak sesi non-aktif | Saat ini `WORKING` |
| Chat punya ≥1 pesan tersimpan | `session.noweb.core.ts:1896-1898` melempar 422 bila store kosong | Perlu dipastikan |
| Engine `NOWEB` | Pin hanya diimplementasikan di NOWEB | Default image `noweb` |

## 1.5 Batasan produk WhatsApp yang harus diuji

- WhatsApp membatasi jumlah chat tersemat (umumnya **3 chat**). Pin ke-4 bisa ditolak atau menggantikan yang tertua — **harus diuji**, bukan diasumsikan.
- Pin adalah App State per-akun: perubahan dari WAHA akan terlihat di HP tester, dan unpin dari HP juga akan terlihat di App State. Aplikasi kita **tidak** membaca App State (satu arah).

## 1.6 Kebutuhan build (terverifikasi dari source)

- `Dockerfile` multi-stage: `yarn install` → `yarn build` → butuh unduhan dari GitHub: dashboard (zip by SHA), binary `gows` (release by ref), dan dependency engine `@adiwajshing/baileys` (github ref).
- Base image: `node:24.22-bookworm-slim`; Go `1.24-bookworm` untuk stage gows.
- Target Makefile: `make build-noweb` → `docker build . -t waha-plus:noweb --build-arg USE_BROWSER=none --build-arg WHATSAPP_DEFAULT_ENGINE=NOWEB`.
- **Estimasi build:** 15–30 menit tergantung jaringan (unduh dependency + kompilasi sharp).

## 1.7 Kondisi lingkungan saat ini (baseline)

| Item | Nilai |
|---|---|
| Container WAHA | `clinic-waha`, image `devlikeapro/waha:noweb-2026.7.2@sha256:33ecd1b7…` |
| Session | `default` → **`WORKING`** (nomor tester sudah tertaut) |
| Volume sesi | `waha_sessions` |
| Port | 3001 |
| Aplikasi | `localhost:3000`, mode non-mock |

---

# BAGIAN II — PLAN EKSEKUSI

## FASE 0 — Verifikasi sumber & baseline build

**Tujuan:** memastikan build bersih SEBELUM patch, agar kegagalan build tidak tertukar dengan kegagalan patch.

- [ ] **0.1** Sumber sudah dikloning di `C:\Users\User\Documents\waha-pin\waha` (commit `985aa2d`, tag `2026.11.1`).
- [ ] **0.2** Buat klon kedua untuk Tahap A (versi paritas):
  ```powershell
  cd C:\Users\User\Documents\waha-pin
  git clone --depth 1 --branch 2026.7.2 https://github.com/devlikeapro/waha.git waha-2026.7.2
  ```
- [ ] **0.3** Build baseline bersih (tanpa patch):
  ```powershell
  cd C:\Users\User\Documents\waha-pin\waha-2026.7.2
  yarn install
  yarn build
  ```
  **Acceptance:** `dist/api/chats.controller.js` terbentuk.
- [ ] **0.4** Catat komitmen build:
  ```powershell
  git rev-parse HEAD | Tee-Object ..\BASE_REF_2026.7.2.txt
  ```

**Gerbang Fase 0:** `yarn build` sukses pada source bersih. Gagal → STOP, lapor (kemungkinan soal jaringan/dependency), jangan lanjut.

---

## FASE 1 — Patch 3 file (Tahap A: `2026.7.2`)

Semua path relatif ke `C:\Users\User\Documents\waha-pin\waha-2026.7.2`.

### 1.1 `src/core/abc/session.abc.ts`

Sisipkan **setelah** `chatsUnarchiveChat()` (pola persis `:820-826`):

```ts
  public chatsPutPin(chatId: string, pin: boolean): Promise<any> {
    throw new NotImplementedByEngineError();
  }

  public chatsPinChat(chatId: string): Promise<any> {
    return this.chatsPutPin(chatId, true);
  }

  public chatsUnpinChat(chatId: string): Promise<any> {
    return this.chatsPutPin(chatId, false);
  }
```

**Catatan:** `NotImplementedByEngineError` sudah diimpor di file ini (dipakai method di sekitarnya) — tidak perlu import baru.

### 1.2 `src/core/engines/noweb/session.noweb.core.ts`

Sisipkan **setelah** `chatsUnarchiveChat()` (`:1910-1913`), meniru `chatsPutArchive` (`:1889-1903`):

```ts
  @Activity()
  protected async chatsPutPin(
    chatId: string,
    pin: boolean,
  ): Promise<any> {
    const jid = await this.hooks.wid.chat.promise(chatId, 'chatsPutPin');
    const messages = await this.store.getMessagesByJid(jid, {}, { limit: 1 });
    if (messages.length === 0) {
      throw new NoLastMessageInChatException(chatId);
    }
    return await this.sock.chatModify(
      { pin: pin, lastMessages: messages },
      jid,
    );
  }

  @Activity()
  public chatsPinChat(chatId: string): Promise<any> {
    return this.chatsPutPin(chatId, true);
  }

  @Activity()
  public chatsUnpinChat(chatId: string): Promise<any> {
    return this.chatsPutPin(chatId, false);
  }
```

**Import yang sudah tersedia di file ini (tanpa penambahan):** `Activity`, `NoLastMessageInChatException`, `this.hooks`, `this.store`, `this.sock`.

### 1.3 `src/api/chats.controller.ts`

Sisipkan **setelah** `unarchiveChat()` (`:261-271`):

```ts
  @Post(':chatId/pin')
  @SessionApiParam
  @CheckPolicies(CanSession(Action.Send, FromParam('session')))
  @ChatIdApiParam
  @ApiOperation({ summary: 'Pin the chat' })
  pinChat(
    @WorkingSessionParam session: WhatsappSession,
    @Param('chatId') chatId: string,
  ) {
    return session.chatsPinChat(chatId);
  }

  @Post(':chatId/unpin')
  @SessionApiParam
  @CheckPolicies(CanSession(Action.Send, FromParam('session')))
  @ChatIdApiParam
  @ApiOperation({ summary: 'Unpin the chat' })
  unpinChat(
    @WorkingSessionParam session: WhatsappSession,
    @Param('chatId') chatId: string,
  ) {
    return session.chatsUnpinChat(chatId);
  }
```

**Import:** `Post`, `Param`, `ApiOperation`, `SessionApiParam`, `WorkingSessionParam`, `ChatIdApiParam`, `CheckPolicies`, `CanSession`, `FromParam`, `Action`, `WhatsappSession` — **semuanya sudah ada** di header file. Tidak ada import baru.

### 1.4 Engine lain

`WEBJS`, `WPP`, `GOWS` sengaja dibiarkan mewarisi `NotImplementedByEngineError()`. Kita hanya memakai NOWEB.

**Gerbang Fase 1:**
```powershell
yarn build
rg -n "chatsPinChat" src
```
**Acceptance:** build lulus; `chatsPinChat` muncul di 3 file (abc, noweb, controller).

---

## FASE 2 — Build image & swap terkontrol (Tahap A)

### 2.1 Backup volume sesi (wajib, murah)

```powershell
docker run --rm -v waha_sessions:/data -v ${env:TEMP}:/backup alpine `
  tar czf /backup/waha_sessions_backup_20261214.tar.gz -C /data .
```
**Acceptance:** file `.tar.gz` > 0 byte.

### 2.2 Build image

```powershell
cd C:\Users\User\Documents\waha-pin\waha-2026.7.2
make build-noweb   # atau: docker build . -t waha-pin:2026.7.2 --build-arg USE_BROWSER=none --build-arg WHATSAPP_DEFAULT_ENGINE=NOWEB
docker tag waha-plus:noweb waha-pin:2026.7.2
docker images --digests waha-pin
```
**Acceptance:** image `waha-pin:2026.7.2` ada, digest tercatat.

### 2.3 Swap container (downtime singkat, volume sama → tanpa scan ulang)

```powershell
docker stop clinic-waha
docker rename clinic-waha clinic-waha-prev
docker run -d --name clinic-waha --restart unless-stopped `
  -p 3001:3000 -v waha_sessions:/app/.sessions --env-file .env `
  -e WAHA_API_KEY=<key-bersih-tanpa-kutip> `
  -e WHATSAPP_SWAGGER_PASSWORD=<pwd> -e WAHA_DASHBOARD_PASSWORD=<pwd> `
  -e WAHA_CLIENT_DEVICE_NAME="Mac OS" -e WAHA_CLIENT_BROWSER_NAME=Safari `
  -e WAHA_NOWEB_STORE_ENABLED=true -e WAHA_NOWEB_STORE_FULLSYNC=false `
  -e WHATSAPP_FILES_LIFETIME=86400 `
  -e 'WAHA_WEBHOOKS=[{"url":"http://host.docker.internal:3000/webhook","events":["message","message.any","session.status"]}]' `
  waha-pin:2026.7.2
```

### 2.4 Verifikasi endpoint baru

```powershell
$k = '<key>'
$spec = Invoke-RestMethod "http://localhost:3001/api/openapi.json" -Headers @{ 'X-Api-Key' = $k }
$spec.paths.PSObject.Properties.Name | Select-String "chats/\{chatId\}/(un)?pin"
```
**Acceptance:**
- `POST /api/{session}/chats/{chatId}/pin` dan `/unpin` muncul.
- `GET /api/sessions` → `WORKING` (tanpa scan ulang).

**Gerbang Fase 2:** endpoint terdaftar + sesi tetap `WORKING`. Bila sesi butuh re-pair → OK, lanjut (nomor tester), tapi catat.

---

## FASE 3 — Uji fungsi dengan nomor tester

### 3.1 Ambil `chatId` yang valid

```powershell
$k = '<key>'
$chats = Invoke-RestMethod "http://localhost:3001/api/default/chats?limit=20" -Headers @{ 'X-Api-Key' = $k }
$chats | Select-Object id, name | Format-Table
```

### 3.2 PIN

```powershell
$chatId = '<chatId>'
Invoke-RestMethod -Method Post -Uri "http://localhost:3001/api/default/chats/$chatId/pin" -Headers @{ 'X-Api-Key' = $k }
```
**Acceptance:** HTTP 201 dan chat muncul di bagian **"Chat yang disematkan"** pada WhatsApp nomor tester ≤10 detik.

### 3.3 UNPIN

```powershell
Invoke-RestMethod -Method Post -Uri "http://localhost:3001/api/default/chats/$chatId/unpin" -Headers @{ 'X-Api-Key' = $k }
```
**Acceptance:** chat keluar dari area tersemat.

### 3.4 Matriks uji negatif & batas (wajib)

| No | Skenario | Ekspektasi |
|---|---|---|
| N1 | `chatId` tidak valid (mis. `123@x`) | 4xx dengan pesan jelas, bukan 500 tanpa info |
| N2 | `chatId` valid tapi belum punya pesan di store | 422 `NoLastMessageInChatException` |
| N3 | Session di-`stop` lalu pin | 4xx (guard `WorkingSessionParam`), sesi tidak rusak |
| N4 | Pin 4 chat berturut-turut (batas WhatsApp) | Amati: ditolak atau ganti tertua; catat perilaku nyata |
| N5 | Pin → unpin → pin ulang chat yang sama | Konsisten, tidak ada error |
| N6 | Pin dari HP tester lalu unpin dari API | App State sinkron; catat hasilnya |

### 3.5 Pemantauan kesehatan (WAJIB, selama & 30 menit setelah uji)

```powershell
docker logs -f clinic-waha | Select-String "stream:error|conflict|device_removed|app state|Bad MAC"
```
**Abort criteria:** muncul `device_removed`, `conflict`, atau `stream:error 401` → **STOP segera**, lakukan rollback (Bagian IV), lapor.

**Gerbang Fase 3:** pin & unpin terbukti di WhatsApp + sesi sehat ≥30 menit + matriks N1–N6 tercatat. Baru boleh lanjut.

---

## FASE 4 (opsional) — Naik ke `2026.11.1`

Hanya jika Fase 3 lulus dan Anda ingin perbaikan app-state sync `2026.10.1`.

- [ ] 4.1 Ulangi Fase 1 pada `waha-pin/waha` (tag `2026.11.1`).
- [ ] 4.2 Build `waha-pin:2026.11.1`.
- [ ] 4.3 Backup volume, swap container (sama seperti 2.1–2.3).
- [ ] 4.4 Verifikasi sesi: `WORKING` tanpa re-scan. Bila re-scan diperlukan → catat, scan dengan nomor tester.
- [ ] 4.5 Ulangi seluruh matriks Fase 3.
- [ ] 4.6 Rollback ke `waha-pin:2026.7.2` bila ada anomali.

---

## FASE 5 — Integrasi ke aplikasi (setelah Fase 3/4 lulus)

### 5.1 Flag tenant (data-driven, default OFF)

- [ ] Migrasi baru: `ALTER TABLE tenants ADD COLUMN sync_pin_to_whatsapp BOOLEAN NOT NULL DEFAULT false;`
- [ ] Folder migrasi: `prisma/migrations/20261214110000_add_tenant_sync_pin_whatsapp/migration.sql`
- [ ] `npx prisma generate` (JANGAN `db push` untuk deploy; lokal boleh `migrate deploy`).
- [ ] Seed/ekspos di `GET /api/admin/tenant-settings` + `PUT` untuk mengubah.

### 5.2 Klien WAHA

- [ ] `src/integrations/waha/client.ts`:
  - `pinChat(chatId: string, pin: boolean): Promise<boolean>` → `POST /api/{session}/chats/{chatId}/pin|unpin`, memakai `withRetry` yang sudah ada.
  - Cabang `shouldMock` → stateful (`mockPinnedChats: Set<string>`), agar test offline tetap deterministik.
- [ ] `src/services/whatsapp-provider.service.ts`: seam `syncPinToWhatsApp(tenantId, chatId, pin)` yang membaca flag tenant dan memetakan `chatId` internal → JID WhatsApp (`<phone>@c.us`).

### 5.3 Route pin (kontrak jujur, lanjutan pola #385)

- [ ] `src/routes/admin/livechat-pin.route.ts`:
  - Pin internal disimpan lebih dulu (tetap seperti sekarang).
  - Bila flag tenant aktif → panggil `syncPinToWhatsApp`.
  - Respons menambah `wahaSync: 'ok' | 'failed' | 'disabled'` + `wahaSyncError?`.
  - **Tidak boleh** mengklaim sukses WhatsApp bila gagal.

### 5.4 UI

- [ ] `packages/admin-dashboard/src/pages/tenant/Settings.tsx`: toggle "Sinkronkan pin ke WhatsApp" + peringatan risiko (teks dari DB/konstanta UI, bukan hardcode data bisnis).
- [ ] Live Chat: indikator kecil bila `wahaSync === 'failed'` (pakai `useUiFeedback`, bukan `alert`).

### 5.5 Test adversarial (wajib, bukan happy-path)

- [ ] Flag OFF → `wahaClient.pinChat` **tidak** dipanggil (spy).
- [ ] WAHA 500/timeout → pin internal tetap tersimpan, `wahaSync: 'failed'`, tanpa audit sukses palsu.
- [ ] `chatId` tanpa `@c.us`/`@g.us` → ditolak sebelum memanggil WAHA.
- [ ] Mock stateful: pin→unpin→pin konsisten.
- [ ] Regresi: seluruh test pin/live-chat lama tetap hijau.

### 5.6 Dokumentasi

- [ ] `docs/KNOWN_ISSUES.md` — entri baru: fitur App State berisiko, hasil uji nomor tester, batasan (3 pin), mitigasi.
- [ ] `docs/FEATURE_INVENTORY.md` — baris fitur + baris riwayat.
- [ ] `CHANGELOG.md`.
- [ ] `npm run docs:modules` bila ada util/modul baru.

### 5.7 Gerbang regresi

```powershell
npm run typecheck
npx vitest run tests/unit/livechat-pin-degraded.test.ts tests/unit/whatsapp-provider-disconnect.test.ts
npm run build
npm run check:reuse
node scripts/reuse/check-architecture.mjs --warn
npm run check:silent-catch
```

---

# BAGIAN III — RISIKO & MITIGASI

| # | Risiko | Prob. | Dampak | Mitigasi |
|---|---|---|---|---|
| R1 | App State ditolak → `device_removed` | Rendah–sedang | Logout, perlu scan QR | Uji di nomor tester; backup volume; pantau log; abort criteria |
| R2 | Bug app-state sync versi 2026.7.2 | Sedang | Sesi tidak stabil | Fase 4 naik ke 2026.11.1 (berisi fix #2298/#2297) |
| R3 | Build gagal (jaringan/GitHub) | Sedang | Tidak ada perubahan | Sumber sudah dikloning; ulangi build; build di CI bila perlu |
| R4 | Sesi butuh re-pair setelah swap | Sedang | Scan QR sekali | Nomor tester; backup volume tersedia |
| R5 | Batas 3 pin WhatsApp | Tinggi | Pin ke-4 gagal/diam | Uji N4; dokumentasikan; UI menampilkan pesan |
| R6 | Chat tanpa pesan → 422 | Sedang | Pin gagal | Uji N2; pesan galat jelas ke pengguna |
| R7 | Image kustom menyimpang standar | Rendah | Supply chain | Tag + digest eksplisit; commit SHA tercatat; bukan `latest` |
| R8 | Dua sesi memakai kredensial sama | Rendah bila disiplin | Konflik/logout | Hanya satu container memakai volume `waha_sessions` pada satu waktu |

---

# BAGIAN IV — ROLLBACK

**Rollback Fase 2/3/4 (cepat, <2 menit):**
```powershell
docker stop clinic-waha
docker rm clinic-waha
docker rename clinic-waha-prev clinic-waha
docker start clinic-waha
```
**Rollback volume (bila sesi rusak):**
```powershell
docker run --rm -v waha_sessions:/data -v ${env:TEMP}:/backup alpine `
  sh -c "rm -rf /data/* && tar xzf /backup/waha_sessions_backup_20261214.tar.gz -C /data"
```
**Rollback Fase 5:** set `tenants.sync_pin_to_whatsapp = false` → fitur kembali internal tanpa deploy ulang.

---

# BAGIAN V — YANG DILARANG

- ❌ Memakai ulang kredensial sesi WAHA di proses lain (memicu `device_removed`).
- ❌ Menjalankan dua container dengan volume `waha_sessions` yang sama secara bersamaan.
- ❌ Image `:latest`.
- ❌ Mengakses `this.sock` dari plugin/module.
- ❌ Menambah operasi pin massal (bulk) sebelum ada pengujian laju.
- ❌ Mengeksekusi tanpa persetujuan tertulis pengguna.

---

# BAGIAN VI — DEFINISI SELESAI (Fase 0–3)

1. Endpoint `pin` & `unpin` ada di OpenAPI dan bisa dipanggil dengan API key.
2. Chat tester benar-benar naik ke "Chat yang disematkan" di WhatsApp, dan turun saat unpin.
3. Matriks uji N1–N6 tercatat hasil nyatanya.
4. Tidak ada `device_removed`/`conflict` dalam 30 menit pemantauan.
5. Rollback terbukti bisa dilakukan (uji rollback sekali, lalu swap balik).
6. Hasil dicatat di `docs/KNOWN_ISSUES.md` sebelum Fase 5 dimulai.
