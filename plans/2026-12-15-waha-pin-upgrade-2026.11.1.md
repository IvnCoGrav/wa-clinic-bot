# Implementation Plan — FASE F: Upgrade WAHA Lokal 2026.7.2 → 2026.11.1 (Plus Endpoint Pin/Unpin Custom)

> **STATUS: FASE F.1–F.11 DIEKSEKUSI LOKAL; F.12 (dokumentasi) SELESAI VIA PLAN LID-FIX.** Upgrade lokal ke 2026.11.1 + overlay pin berjalan; temuan bug unpin LID diperbaiki di [`2026-12-15-waha-pin-lid-fix.md`](2026-12-15-waha-pin-lid-fix.md) (image `waha-pin:2026.11.1-lid`). **BELUM DEPLOY / DEPLOY FREEZE #387 MASIH AKTIF.**
>
> **DEPLOY FREEZE #387 TETAP BERLAKU.** Dilarang `git push`, `deploy-live.js`, `deploy-to-server.js`, atau menyentuh server live. `docker-compose.yml`, `deploy_config.txt`, dan pin image produksi **tidak diubah** di fase ini.
>
> **Catatan lanjutan (2026-12-15):** upgrade lokal ke 2026.11.1-standard terbukti belum cukup untuk akun **LID-migrated** — pin/unpin via PN mengembalikan HTTP 201 tetapi tidak mengubah pin di HP karena HP mengikuti index `pin_v1` **LID**. Perbaikan dilanjutkan di plan terpisah [`2026-12-15-waha-pin-lid-fix.md`](2026-12-15-waha-pin-lid-fix.md) (image overlay `waha-pin:2026.11.1-lid`, guard v3) dan **dokumentasi F.12 diselesaikan di Fase 6 plan tersebut** (lihat catatan di F.11/F.12 bawah). Deploy freeze tetap berlaku; belum deploy.

---

## 1. Apa yang Terjadi / Bukti Investigasi

### 1.1 Fakta terverifikasi

| # | Fakta | Konsekuensi |
|---|---|---|
| 1 | Pin `POST /chats/{jid}/pin` **pernah berhasil end-to-end** (HTTP 201 + chat ter-pin di HP tester, 14 Des) | Mekanisme `chatModify({pin,lastMessages}, jid)` **benar** |
| 2 | Setelah pin sukses: `WARN failed to decode patch, skipping {"version":2}` lalu ±60 detik kemudian `stream:error 401 conflict device_removed` → sesi `FAILED` | Kegagalan di **lapisan decode App State patch** (Baileys), bukan endpoint WAHA |
| 3 | Terjadi pada image **standar** (tanpa patch `OP.REMOVE`) | Patch `OP.REMOVE` **bukan** penyebab |
| 4 | Live 2026.11.1: 12,6 hari / 179.638 baris → `failed to decode patch`=0, `device_removed`=0, `stream:error 401`=0, sesi `WORKING` | Indikasi kuat bug sudah diperbaiki di 2026.11.1 (changelog 2026.10.1: *NOWEB — fix app state sync, #2298/#2297*) |
| 5 | Label Baileys sama (`7.0.0-rc14`) tetapi isi berbeda (chat-utils 871 vs 877 baris) | Paritas harus dari **image**, bukan nomor versi |
| 6 | Ref Baileys bergerak: `github:devlikeapro/Baileys#fork-master-2026-04-28` di kedua source | Build ulang dari source bisa menghasilkan biner berbeda dari live |

### 1.2 Koreksi klaim (wajib dipatuhi executor)

- **K-1** — `auto-web` **tidak dikenal** di 2026.7.2 (`waha-2026.7.2/src/core/config/NowebEngineConfigService.ts:35-48` hanya menerima `x.y.z`). Enum `auto-web` baru ada di 2026.11.1 (`:14-17`, `:55-71`). → env `auto-web` hanya boleh dipasang bersama container 2026.11.1.
- **K-2** — Nilai `WAHA_NOWEB_WA_VERSION` dengan `FORCE=false` bukan "pin mati": efektif = `max(built-in image, env)` (`:68-73`). Selisih versi WA Web **belum terbukti** sebagai akar masalah.
- **K-3** — Guard lama hardcode path `chat-utils.js` + regex `operation:` pertama setelah `'pin' in mod`; pada Baileys 877 baris bisa bergeser → guard harus mendeteksi path + assert `pinAction` (fail-closed).
- **K-4** — Patch TS 2026.11.1 kemungkinan **gagal typecheck** (TS2415): `session.abc.ts:832` `public chatsPutPin` vs `session.noweb.core.ts:1916` `protected async chatsPutPin`. Opsi B (build dari source) butuh perbaikan source dulu.
- **K-5** — Klaim "2026.11.1 punya endpoint pin" hanya dari source lokal yang sudah dipatch; F.3 wajib membuktikan image resmi **belum** punya route tsb.

---

## 2. Akar Masalah (multi-lapis)

1. **Protokol/app-state:** Baileys bundel 2026.7.2 gagal decode patch App State saat mutasi `pin_v1` → state tidak sinkron → WhatsApp mencabut perangkat (`401 conflict device_removed`).
2. **Versi/paritas:** lokal 2026.7.2 (build 2026-07-29) tertinggal 4 bulan dari live 2026.11.1 (2026-12-02) pada jalur bug yang sama.
3. **Kontrak produk:** WAHA resmi tidak punya `POST /chats/{chatId}/pin` → overlay 3 file harus dipindah ke versi baru **tanpa** menyentuh `node_modules`.
4. **Operasional:** disk terbatas, sesi `FAILED`, dan setiap mutasi App State berisiko.

---

## 3. Keputusan Arsitektur: Opsi A (overlay JS) vs Opsi B (build penuh)

**Keputusan: Opsi A — overlay 3 file JS di atas image resmi 2026.11.1.**
Alasan: paritas persis dengan live (Baileys milik image resmi), disk ±3,2 GB (vs 8–12 GB), waktu 10–20 menit, verifikasi statis sebelum swap.
Opsi B hanya bila Opsi A gagal **dan** dengan approval baru (butuh perbaikan TS2415).

---

## 4. Fase Pelaksanaan (F.1 … F.12)

Variabel kerja:

```powershell
$REF = 'devlikeapro/waha:noweb-2026.11.1@sha256:64aa714ae0c25441e2e94f2bcc91ad2174656c5598d7861be4052c9fe5b53022'
$WA  = 'C:\Users\User\Documents\waha-pin'
$OV  = "$WA\overlay-2026.11.1"
$LOG = "$WA\logs"
$IMG_NEW = 'waha-pin:2026.11.1-standard'
$IMG_OLD = 'waha-pin:2026.7.2-standard'
```

**Larangan global:** jangan `docker container prune`, `docker system prune --volumes`, menghapus volume/backup; jangan tag `:latest`.

### FASE F.1 — Snapshot kondisi & pengamanan (read-only)
- [ ] F1.1 Buat direktori & snapshot: `docker ps -a`, `docker images`, `docker inspect clinic-waha`, daftar container pemakai volume, `Get-PSDrive C`.
- [ ] F1.2 Verifikasi flag `sync_pin_to_whatsapp = False` (bila True → PATCH false dulu; gagal → STOP).
- [ ] F1.3 Rekam log 6 jam + pola terlarang ke `$LOG\F1-forbidden-patterns-20261215.txt`.
**Acceptance:** file bukti ada; flag False; pola `device_removed` minimal 1 baris (atau catat jujur bila log terputar).

### FASE F.2 — Bebaskan disk (gate ≥6 GB)
- [ ] F2.1 `docker builder prune -af` + `docker image prune -f`.
- [ ] F2.2 Hapus **hanya** container Exited sekali-pakai (`clinic-waha-broken`, `clinic-waha-prev2`, `clinic-waha-test2-*`); **DILARANG** hapus `clinic-waha-original`.
- [ ] F2.3 `docker rmi waha-pin:2026.7.2-test` & `test2` (boleh gagal bila masih dipakai; catat).
- [ ] F2.4 Catat `Free` akhir.
**Abort:** Free <4 GB → STOP; 4–6 GB → lanjut hanya dengan persetujuan pengguna.

### FASE F.3 — Pull image resmi 2026.11.1 + buktikan protokol & ketiadaan route
- [ ] F3.1 `docker pull $REF`; verifikasi `RepoDigests` memuat `sha256:64aa714a…`, Created ≈ 2026-12-02, Size ±3,1 GB. Beda → STOP.
- [ ] F3.2 Temukan path Baileys; potret cabang `'pin' in mod` (harus ada `operation: OP.SET` + `pinAction`). Bila path beda → catat untuk guard v2.
- [ ] F3.3 Buktikan image resmi **belum** punya route: grep `':chatId/pin'`, `chatsPinChat`, `WAHA-PIN PATCH` di `/app/dist` → harus kosong. Bila ternyata sudah ada route pin → **jangan overlay**, pakai image resmi apa adanya.

### FASE F.4 — Ekstrak 3 file dist & kunci anchor
- [ ] F4.1 `docker create` + `docker cp` 3 file ke `$OV\orig\`.
- [ ] F4.2 Salin ke folder kerja; rekam anchor (`unarchiveChat`, `chatsArchiveChat`, `chatsPutArchive`, `NoLastMessageInChatException`, `hooks.wid.chat`) ke `$LOG\F4-anchors.txt`.
- [ ] F4.3 Catat **ekspresi persis**: `throw ... NotImplementedByEngineError()`, `throw ... NoLastMessageInChatException(chatId)`, dan satu blok `__decorate([...], X.prototype, "unarchiveChat", null)` utuh dari file 2026.11.1.
**Abort:** anchor tidak ditemukan → STOP, jangan menebak.

### FASE F.5 — Patch 3 file JS (aditif)
**Aturan:** (R1) tanpa `require()` baru; (R2) decorator disalin dari file 2026.11.1 yang sama; (R3) hanya penambahan.
- [ ] F5.1 `session.abc.js`: sisipkan `chatsPutPin/chatsPinChat/chatsUnpinChat` setelah `chatsUnreadChat` (pakai nama require aktual, mis. `exceptions_1`).
- [ ] F5.2 `session.noweb.core.js`: sisipkan versi async memakai `this.hooks.wid.chat.promise`, `this.store.getMessagesByJid`, `NoLastMessageInChatException`, `this.sock.chatModify({ pin, lastMessages }, jid)`; tambahkan 3 blok `__decorate` `@Activity()`.
- [ ] F5.3 `chats.controller.js`: sisipkan `pinChat`/`unpinChat` + 2 blok `__decorate` (meniru `unarchiveChat`, ganti path & summary).
- [ ] F5.4 Review `git diff --no-index` orig vs hasil: **hanya** baris `+`, tanpa `require(` baru.
**Abort:** ada baris `-` atau `require(` baru → revert dari `orig/`.

### FASE F.6 — Gerbang sintaks + guard protokol v2
- [ ] F6.1 `node --check` ketiga file.
- [ ] F6.2 Tulis ulang `verify-image-protocol.ps1` v2: deteksi path (`@adiwajshing/baileys` atau `baileys`), larang `WAHA-PIN PATCH` di `/app/dist` + lib, wajib `OP.SET` **dan** `pinAction`.
- [ ] F6.3 Kontrol dua arah: guard v2 PASS di `$IMG_OLD`, exit 1 di `waha-pin:2026.7.2-test2`.
**Abort:** guard gagal di `$IMG_OLD` → perbaiki guard, jangan build.

### FASE F.7 — Build overlay + verifikasi endpoint (statis)
- [ ] F7.1 Dockerfile overlay: `FROM $REF` + 3 `COPY` (tanpa node_modules).
- [ ] F7.2 `docker build -t $IMG_NEW .`; catat id/created/size.
- [ ] F7.3 Guard PASS + `grep chatsPinChat` di 3 file + `grep ':chatId/pin|:chatId/unpin'`.
- [ ] F7.4 Verifikasi **metadata route** dengan Node: `Reflect.getMetadata(PATH_METADATA/METHOD_METADATA)` untuk `pinChat`/`unpinChat` harus `':chatId/pin'`, `':chatId/unpin'`, POST; method engine/abc = 3.
**Abort:** exit ≠ 0 atau path metadata beda → jangan swap.

### FASE F.8 — Boot smoke test (port 3011, tanpa volume sesi)
- [ ] F8.1 Jalankan container uji tanpa volume, `auto-web`; tunggu 30 detik; `docker logs`.
- [ ] F8.2 `/api/version` 200; log memuat fetch versi WA Web **atau** warning gagal-fetch (keduanya sah); **tidak boleh** "invalid format".
- [ ] F8.3 POST pin ke sesi yang tidak ada → 4xx; tidak ada `stream:error`/`device_removed`.
- [ ] F8.4 Hapus container uji.
**Abort:** crash-loop / 404 / "invalid format".

### FASE F.9 — Backup volume + swap container
- [ ] F9.1 Backup volume dengan `$IMG_OLD` (tanpa pull).
- [ ] F9.2 Pastikan hanya `clinic-waha` memakai volume.
- [ ] F9.3 Swap: stop, rename container lama (`clinic-waha-2026.7.2-standard-<ts>`), jalankan container baru dengan image baru + `auto-web`; catat nama rollback ke `$LOG\F9-rollback-anchor.txt`.
- [ ] F9.4 Bandingkan env lama vs baru: diff **hanya** `WAHA_NOWEB_WA_VERSION`.
- [ ] F9.5 Cek log boot + status sesi.
**Abort:** gagal start / "invalid format" / dua container memakai volume → rollback F.R1.

### FASE F.10 — Re-pair QR (tindakan pengguna), flag OFF
- [ ] F10.1 Pastikan flag OFF.
- [ ] F10.2 Mulai perekaman log repair.
- [ ] F10.3 Reset sesi & ambil QR (API/dashboard).
- [ ] F10.4 **Pengguna** scan QR.
- [ ] F10.5 Verifikasi `WORKING` + daftar chat **tidak kosong** (store aktif; tunggu hingga 10 menit).
- [ ] F10.6 Uji non-pin: kirim 1 pesan biasa, webhook masuk, log bersih.
- [ ] F10.7 Baseline bersih **≥15 menit**.
**Abort:** `WORKING` tidak tercapai setelah 1× reset ulang; store kosong → STOP; rollback bila perlu.

### FASE F.11 — Uji pin tunggal (ketat) + (opsional) unpin standar
**Protokol:** 1× pin → cek HTTP + visual → cek log 60 detik → jeda **≥10 menit** → (opsional) 1× unpin → cek visual → observasi **≥30 menit**. Dilarang pin beruntun/bulk/`OP.REMOVE`/pin ke-4.
- [ ] F11.1 Pilih 1 chat (ada pesan, bukan grup, belum pinned; konfirmasi visual).
- [ ] F11.2 M1: `POST .../pin`; catat timestamp + HTTP; minta pengguna cek "Chat yang disematkan".
- [ ] F11.3 Tunggu 60 dtk; cek log (decode patch/stream:error/conflict/device_removed/401/Bad MAC/LTHash) + status `WORKING`.
- [ ] F11.4 Jeda ≥10 menit; cek ulang.
- [ ] F11.5 (Opsional) M2: `POST .../unpin`; catat; cek visual + log 2 menit. **Bila gagal → jangan patch REMOVE; STOP.**
- [ ] F11.6 Observasi ≥30 menit; simpan bukti.
**Abort:** `failed to decode patch` → STOP seketika; `stream:error`/`conflict`/`device_removed`/`401` → STOP; sesi ≠ WORKING → STOP; HTTP 4xx/5xx → STOP; store kosong/422 → perbaiki prasyarat.
**Decision:** `device_removed` terulang di 2026.11.1 → **TERMINAL: bekukan fitur** (flag OFF permanen, rollback ke image resmi 2026.11.1 tanpa overlay, catat final di #387). `failed to decode patch` tanpa device_removed → STOP + laporkan. Semua lulus → F.12.

**Temuan lanjutan F.11 (2026-12-15, via plan lid-fix):** uji pin/unpin pada image `waha-pin:2026.11.1-standard` menemukan bug unpin yang **bukan** `device_removed` terulang dan **bukan** kebutuhan `OP.REMOVE`: akun uji memakai LID addressing (LID `65154721022180@lid` untuk chat `6288235780925@s.whatsapp.net`; state `regular_low` punya dua index `pin_v1` PN + LID), overlay lama hanya menulis index PN sehingga HP tidak berubah meski HTTP 201; unpin via `@lid` langsung melepas pin di HP (uji kausal). Keputusan terminal di atas **tidak terpicu** oleh temuan ini. Perbaikan di plan [`2026-12-15-waha-pin-lid-fix.md`](2026-12-15-waha-pin-lid-fix.md): `resolvePinTargetJid` menulis index LID (tetap `OP.SET`, tanpa `OP.REMOVE`), image `waha-pin:2026.11.1-lid`, guard v3, uji live M1–M5 + 4.6 dan Fase 5 via dashboard lulus (semua sesi `WORKING`, 0 pola terlarang). Checkbox F11.1–F11.6 di atas sengaja **tidak dicentang** dalam catatan ini karena rincian prosedural per sub-langkah (mis. jeda observasi) tidak direkonstruksi di sini — bukti ringkasnya ada di `docs/KNOWN_ISSUES.md` #387.

### FASE F.12 — Dokumentasi, regression gate repo, penutupan
**Catatan penyelesaian (2026-12-15):** dokumentasi F.12 **diselesaikan di Fase 6 plan [`2026-12-15-waha-pin-lid-fix.md`](2026-12-15-waha-pin-lid-fix.md)** — `docs/KNOWN_ISSUES.md` #387 (status FIXED DI OVERLAY LOKAL (LID), root cause LID + bukti M1–M5/Fase 5, residu), `docs/FEATURE_INVENTORY.md` (resolusi LID + riwayat 2026-12-15), `CHANGELOG.md` entri 2026-12-15, dan `C:\Users\User\Documents\waha-pin\SWITCH-WAHA.md` (image LID, `auto-web`, anchor rollback baru). Checkbox di bawah dicentang hanya setelah dokumen-dokumen tersebut selesai ditulis; F12.8 (pernyataan eksplisit pengguna untuk mencabut freeze) tetap terbuka.
- [x] F12.1 `docs/KNOWN_ISSUES.md` #387: status nyata, kronologi decode patch → device_removed, alasan upgrade, bukti live 0/0/0, hasil F.11, catatan compose/deploy masih 2026.7.2. *(Selesai di Fase 6 lid-fix: status FIXED DI OVERLAY LOKAL (LID), root cause LID + bukti M1–M5/Fase 5, residu; compose/produksi belum diubah.)*
- [x] F12.2 `docs/FEATURE_INVENTORY.md`: image lokal 2026.11.1-standard + `auto-web`, tanpa klaim produksi. *(Selesai di Fase 6 lid-fix: image lokal terbaru `waha-pin:2026.11.1-lid` + resolusi LID + guard v3; `auto-web` dicatat di SWITCH-WAHA.)*
- [x] F12.3 `CHANGELOG.md`: entri 2026-12-15 (insiden, upgrade lokal, hasil uji, belum deploy). *(Selesai: entri 2026-12-15 fix LID di atas entri 2026-12-14, dengan angka gate Fase 6.)*
- [x] F12.4 `SWITCH-WAHA.md`: tabel image baru, perintah `auto-web`, aturan unpin gagal = STOP, catat container rollback + backup terbaru. *(Selesai di Fase 6 lid-fix: tabel image LID, switch `auto-web`, anchor `clinic-waha-2026.11.1-standard-20261215_125855`, guard v3, residu PN.)*
- [x] F12.5 Plan ini: centang + tulis bukti. *(Catatan lanjutan di atas + temuan F.11 + penyelesaian F.12 ini; bukti gate di `waha-pin/logs/F13-regression-*.txt`.)*
- [x] F12.6 Gate repo: `npm run typecheck`, `npm run check:reuse`, vitest terkait (3 file), `npm run build`, `check-architecture`, `check:silent-catch`. *(Selesai di Fase 6 lid-fix: semua PASS + vitest pin 5 file/38 tes; npm test penuh 8.991 lulus/4 gagal pre-existing terbukti revert-and-rerun — detail di CHANGELOG 2026-12-15.)*
- [x] F12.7 `git status`: pastikan `.env`/secret tidak berubah; jangan commit/push. *(Diverifikasi di penutupan Fase 6 lid-fix: hanya test/docs/plan terkait; tidak ada commit/push.)*
- [ ] F12.8 Laporkan + minta pernyataan eksplisit pengguna sebelum freeze dicabut.

---

## 5. Risks & Rollback

### 5.1 Risiko
| # | Risiko | Mitigasi |
|---|---|---|
| R1 | Disk penuh saat pull | Gate F.2 ≥6 GB; abort <4 GB |
| R2 | Digest beda dari live | F3.1 bandingkan RepoDigests; beda → STOP |
| R3 | Patch JS salah (metadata) | F.6–F.8 verifikasi statis + boot smoke sebelum swap |
| R4 | Dua container satu volume | F9.2 cek `--filter volume`; rename dulu |
| R5 | `device_removed` terulang | Flag OFF, 1 mutasi, jeda ≥10 mnt, abort, keputusan terminal |
| R6 | `failed to decode patch` muncul | STOP seketika, simpan log, tanpa retry |
| R7 | Store kosong pasca re-pair | F10.5 cek daftar chat non-kosong sebelum pin |
| R8 | Re-pair berulang | Maks 1× reset ulang, lalu rollback |
| R9 | Store 2026.11.1 tak terbaca 2026.7.2 | Backup volume F9.1; hapus **hanya** store sqlite (bukan creds) bila perlu |
| R10 | `auto-web` butuh internet | Fallback built-in (warning) — diterima, catat |
| R11 | Waktu henti lokal | Lakukan di jendela sepi (±20–30 mnt) |
| R12 | Opsi B dibutuhkan | Butuh approval baru + perbaikan TS2415 |

### 5.2 Rollback
- **F.R1 (≤1 menit):** stop container baru → rm → rename container lama dari `F9-rollback-anchor.txt` → start. Catatan: kembali ke 2026.7.2 mengembalikan bug lama; sesi tetap perlu scan QR.
- **F.R2:** bila store 2026.11.1 tidak terbaca image lama → setelah backup, hapus **hanya** file store sqlite (verifikasi nama via `ls`), bukan `creds`.
- **F.R3:** `auto-web` tidak sah di 2026.7.2 → rollback konfigurasi = F.R1 (image + env sekaligus). Jangan set `FORCE=true`.
- **F.R4 (terminal):** flag `sync_pin_to_whatsapp=false`; pin kembali internal (DB + SSE); container ke image resmi 2026.11.1 tanpa overlay.
- **F.R5:** `git checkout --` dokumen; pulihkan `SWITCH-WAHA.md` dari salinan awal F.12.

---

## 6. Catatan Persetujuan
1. Plan ini **belum dieksekusi**; tidak ada file/perintah Docker yang dijalankan.
2. Eksekusi hanya setelah persetujuan eksplisit pengguna (boleh subset, mis. F.1–F.8 tanpa swap).
3. **DEPLOY FREEZE #387 tetap berlaku**; hanya lokal. `docker-compose.yml`, `deploy_config.txt`, dan pin image produksi tidak diubah; selisih versi lokal vs produksi dicatat di #387.
4. Bila abort di tengah: jalankan F.R1/F.R4 dan catat; jangan tinggalkan container setengah-terpasang atau dua container di volume yang sama.
