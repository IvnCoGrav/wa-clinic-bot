# Implementation Plan: Perbaikan Fitur Pin-Chat WAHA Setelah Insiden `device_removed`

> **STATUS: PLAN SAJA — BELUM EKSEKUSI.**
> Rencana ini read-only. Eksekusi wajib menunggu **approval eksplisit pengguna** dan izin tool `shell`/`edit` yang saat ini ditolak. Bila izin belum tersedia, executor wajib berhenti dan menyerahkan perintah manual ke pengguna — jangan mencari jalan pintas.

> **DEPLOY FREEZE AKTIF (#387):** DILARANG `git push`, `deploy-live.js`, `deploy-to-server.js`, atau menyentuh server live. Semua pekerjaan **hanya lokal** di `C:\Users\User\Documents\chatbot AG` dan `C:\Users\User\Documents\waha-pin`. Freeze baru dicabut bila pengguna manusia menyatakan fitur ini SELESAI secara eksplisit.

---

## 1. Apa yang Terjadi / Bukti Investigasi

### 1.1 Kronologi insiden (dari log lokal yang ada)

| Waktu (UTC) | Kejadian | Bukti |
|---|---|---|
| 2026-12-15 00:17:39 | Pengguna menjalankan reset sesi (`WAHA_SESSION_RESET`) | `logs/app-2026-12-15.log:195` |
| 2026-12-15 00:19:11 | Pin pertama berhasil | `logs/app-2026-12-15.log:263` — `[WAHA PIN] pinChat(true) berhasil ...` |
| 2026-12-15 00:19:19 | Unpin berhasil (dikirim sebagai `OP.REMOVE` oleh patch `test2`) | `logs/app-2026-12-15.log:268` — `[WAHA PIN] pinChat(false) berhasil ...` |
| 2026-12-15 00:24:28 | Pin kedua berhasil | `logs/app-2026-12-15.log:393` |
| 2026-12-15 00:24:29.640 | WAHA log: `stream:error { code: "401", conflict: { type: "device_removed" } }` → sesi `FAILED` | Laporan insiden yang diberikan; **wajib direkam ulang** ke file log di Fase A/B karena planner tidak bisa menjalankan `docker logs` (izin shell ditolak) |

**Kesimpulan:** setelah unpin dikirim dengan operasi non-standar `OP.REMOVE`, sesi perangkat dicabut WhatsApp (`device_removed`) dan perlu scan QR ulang.

### 1.2 Bukti kode patch yang salah

- `C:\Users\User\Documents\waha-pin\overlay-2026.7.2\node_modules\@adiwajshing\baileys\lib\Utils\chat-utils.js:487-500` — cabang `'pin' in mod` diubah menjadi:
  ```js
  // WAHA-PIN PATCH (#387): unpin WAJIB dikirim sebagai REMOVE.
  operation: mod.pin ? OP.SET : OP.REMOVE
  ```
- `C:\Users\User\Documents\waha-pin\overlay-2026.7.2\Dockerfile.overlay:5-6` — Dockerfile overlay **menyalin file Baileys yang sudah dipatch** ke image:
  ```dockerfile
  # Patch #387: unpin App State harus OP.REMOVE ...
  COPY node_modules/@adiwajshing/baileys/lib/Utils/chat-utils.js /app/node_modules/@adiwajshing/baileys/lib/Utils/chat-utils.js
  ```
- Image yang berjalan menurut konteks adalah `waha-pin:2026.7.2-test2` (overlay + patch `OP.REMOVE`). Ini **wajib diverifikasi ulang** di awal eksekusi dengan `docker inspect`/`docker exec` karena planner tidak bisa menjalankan Docker sekarang.
- Overlay endpoint 3 file (`api/chats.controller.js`, `core/abc/session.abc.js`, `core/engines/noweb/session.noweb.core.js`) memanggil `chatModify({ pin, lastMessages }, jid)` — lihat `overlay-2026.7.2/core/engines/noweb/session.noweb.core.js:1135-1144`.
- Source TS `waha-2026.7.2/src/core/engines/noweb/session.noweb.core.ts:1675-1695` dan `waha-2026.11.1/src/.../session.noweb.core.ts:1916-1938` memakai `chatModify({ pin: pin, lastMessages: messages }, jid)` — **tidak** berisi patch `OP.REMOVE` (patch itu hanya ada di file JS `node_modules` overlay).

### 1.3 Kondisi aplikasi (sudah benar, bukan sumber bug)

- `src/integrations/waha/client.ts:514-540` — `WahaClient.pinChat(chatId, pin)` memanggil endpoint HTTP `.../pin` atau `.../unpin`, tidak pernah menyusun operasi Baileys sendiri.
- `src/services/whatsapp-provider.service.ts:434-466` — `syncPinToWhatsAppForConversation()` hanya berjalan bila `tenants.sync_pin_to_whatsapp = true`; tidak pernah melempar; mengembalikan `ok|failed|disabled`.
- `src/routes/admin/livechat-pin.route.ts:94-112` — route melaporkan `wahaSync` dan `wahaSyncError` jujur; kegagalan WAHA tidak membatalkan pin internal.
- `docs/KNOWN_ISSUES.md:69` sendiri mencatat patch `OP.REMOVE` **BELUM TERVERIFIKASI**, tetapi baris `:49` menulis status “FIXED ... terverifikasi hidup di lokal” — ini **klaim yang saling bertentangan dan harus dikoreksi**.

### 1.4 Bukti protokol standar

Semua referensi protokol WhatsApp App State untuk `pin_v1` memakai **`SET` dengan nilai boolean `pinned`** untuk pin maupun unpin:

- Baileys asli (`chat-utils.js` sebelum patch, `:487-496`): `type: 'regular_low'`, `apiVersion: 5`, `index: ['pin_v1', jid]`, `operation: OP.SET`, `pinAction: { pinned: !!mod.pin }`.
- whatsmeow (Go): `appstate.BuildPin(target, pin)` → `SET`, `Index: ["pin_v1", jid]`, `Version: 5`, `PinAction{Pinned: &pin}`.
- whatsapp-rust: `pin_chat`/`unpin_chat` → `send_pin_mutation(jid, true/false)` → `SET`, schema `PIN` `pin_v1`, `regular_low`, version 5.

### 1.5 Masalah dokumentasi/operasional yang ikut menyebabkan insiden

- `C:\Users\User\Documents\waha-pin\SWITCH-WAHA.md:15` masih menyebut `waha-pin:2026.7.2-test2` sebagai image yang “dipakai sekarang” dan `:85-101` mengarahkan pengujian ke patch `OP.REMOVE`.
- `docs/plans/2026-12-14-waha-pin-chat-module.md:15` menandai patch `OP.REMOVE` “belum terverifikasi”, tetapi rencana tersebut tidak punya gerbang protokol yang menolak deviasi dari `OP.SET`.
- Tidak ada pemeriksaan otomatis yang memastikan image WAHA yang dipakai memakai `OP.SET` standar.
- Pengujian sebelumnya mengirim pin → unpin hanya berselang ±8 detik, lalu pin lagi ±5 menit kemudian, tanpa jeda minimal dan tanpa gerbang abort yang ketat.

---

## 2. Akar Masalah

1. **Inferensi yang salah saat gangguan Meta-wide (14 Des 2026).** Kegagalan unpin `service-unavailable` ketika Baileys masih memakai `OP.SET` disimpulkan sebagai “WhatsApp menuntut `OP.REMOVE`”. Itu keliru: gangguan Meta-wide sedang terjadi saat itu; semua implementasi referensi memakai `OP.SET` dengan `pinned: false`.
2. **Patch protokol non-standar diterapkan di lapisan Baileys.** Overlay `chat-utils.js` mengubah unpin menjadi `OP.REMOVE`, lalu image `waha-pin:2026.7.2-test2` dijalankan di lokal. Operasi App State yang malformed/inkonsisten adalah kelas yang dikenal dapat memicu `device_removed`.
3. **Dokumentasi dan status fitur tidak sinkron.** `docs/KNOWN_ISSUES.md` #387 menandai fitur “FIXED/terverifikasi” padahal patch unpin belum teruji; `SWITCH-WAHA.md` masih mengarahkan ke image berpatch. Tidak ada guard yang mengikat image ke protokol standar.
4. **Protokol uji ulang tidak konservatif.** Mutasi App State dilakukan beruntun tanpa jeda minimal, tanpa baseline monitoring, dan tanpa abort otomatis.
5. **State sesi saat ini rusak.** Sesi tester berstatus `FAILED` akibat `device_removed` dan flag tenant lokal `sync_pin_to_whatsapp` dilaporkan `true`, sehingga ada risiko mutasi tak sengaja saat re-pair bila tidak dimatikan lebih dulu.

**Perbaikan fondasional yang dituju:**
- Kembalikan **protokol** ke `OP.SET` standar dengan menghapus file Baileys berpatch dari overlay dan menjalankan image standar.
- Amankan **state/konfigurasi** dengan mematikan flag tenant selama remediasi dan re-pair.
- Kembalikan **sesi** lewat reset/re-pair yang terkontrol.
- Tambahkan **guard deterministik**: verifikasi image (gagal bila ada `WAHA-PIN PATCH`/`OP.REMOVE` di cabang pin) dan test kontrak klien (URL `/pin` dan `/unpin`).
- Perbaiki **dokumentasi** agar tidak ada lagi instruksi yang mengarahkan ke patch salah.

---

## 3. Prinsip & Batasan yang Wajib Dipatuhi

- **Read-only planner:** plan ini tidak mengubah file apa pun.
- **DEPLOY FREEZE:** tidak ada `git push`/deploy ke live selama fitur belum dinyatakan selesai oleh pengguna.
- **Satu container saja** yang boleh memakai volume `waha_sessions` pada satu waktu.
- **Jangan menyentuh label WAHA** (mandat repo).
- **Jangan `prisma generate --no-engine`** dan jangan `db push` untuk perubahan skema produksi.
- **Jangan menambah dependency runtime** baru.
- **Jangan memakai image `:latest`** — selalu tag eksplisit/digest.
- **Setiap perubahan kode/test** wajib melalui regression gate di Fase G.
- Izin `shell`/`edit` saat ini ditolak; executor wajib meminta izin/approval pengguna sebelum menjalankan perintah. Bila tetap ditolak, pengguna dapat menjalankan perintah yang sama secara manual dan menyerahkan outputnya.
- Semua perintah PowerShell di bawah dijalankan dari `C:\Users\User\Documents\chatbot AG` kecuali disebutkan lain. Jangan hardcode API key — baca dari `.env`.

---

## FASE A — Pengamanan Awal, Koreksi Analisis, dan Guard

**Tujuan:** menghentikan risiko mutasi tak sengaja, mengamankan bukti, dan meluruskan dokumentasi yang salah sebelum menyentuh container/sesi.

**File/lokasi yang disentuh:**
- `docs/KNOWN_ISSUES.md` (#387 dan catatan silang #384)
- `docs/plans/2026-12-14-waha-pin-chat-module.md`
- `docs/FEATURE_INVENTORY.md`
- `CHANGELOG.md`
- `C:\Users\User\Documents\waha-pin\SWITCH-WAHA.md`
- (baru, lokal) `C:\Users\User\Documents\waha-pin\verify-image-protocol.ps1`
- (baru, repo) `tests/unit/waha-pin-protocol-contract.test.ts`

### Micro-tasks

- [ ] **A1. Verifikasi kondisi nyata (read-only).** Cek container, image, dan isi file Baileys di dalam container.
  ```powershell
  docker ps -a --format "{{.Names}} | {{.Image}} | {{.Status}}" | Select-String clinic-waha
  docker inspect clinic-waha --format "{{.Config.Image}}"
  docker exec clinic-waha sh -lc "grep -n 'operation: mod.pin\|WAHA-PIN PATCH' /app/node_modules/@adiwajshing/baileys/lib/Utils/chat-utils.js"
  ```
  **Ekspektasi awal:** output menunjukkan `WAHA-PIN PATCH` dan `operation: mod.pin ? OP.SET : OP.REMOVE` (image test2). Catat output ke file bukti:
  ```powershell
  New-Item -ItemType Directory -Force 'C:\Users\User\Documents\waha-pin\logs' | Out-Null
  docker exec clinic-waha sh -lc "grep -n 'operation: mod.pin\|WAHA-PIN PATCH' /app/node_modules/@adiwajshing/baileys/lib/Utils/chat-utils.js" |
    Out-File -Encoding UTF8 'C:\Users\User\Documents\waha-pin\logs\bukti-patch-OP-REMOVE-20261215.txt'
  ```
- [ ] **A2. Rekam log insiden yang masih tersedia.** Simpan log WAHA dan log aplikasi sebelum container dihentikan.
  ```powershell
  docker logs clinic-waha --since 2026-12-14T23:50:00Z 2>&1 |
    Out-File -Encoding UTF8 'C:\Users\User\Documents\waha-pin\logs\waha-insiden-20261215.log'
  Select-String -Path 'C:\Users\User\Documents\waha-pin\logs\waha-insiden-20261215.log' `
    -Pattern 'stream:error|device_removed|conflict|401|service-unavailable|Bad MAC|LTHash'
  ```
  **Acceptance:** file log tersimpan; baris `device_removed` ditemukan dan timestamp-nya dicatat. Jika tidak ditemukan karena log sudah terputar, catat jujur di KNOWN_ISSUES dan pakai bukti dari log app + laporan insiden.
- [ ] **A3. Matikan flag sinkronisasi pin di DB lokal.** Ini mencegah pin tak sengaja memanggil WAHA selama re-pair dan pengujian awal.
  ```powershell
  $adminKey = (Get-Content .env | Select-String '^ADMIN_API_KEY=').Line.Split('=',2)[1].Trim().Trim('"')
  Invoke-RestMethod -Method Patch -Uri 'http://localhost:3000/api/admin/whatsapp-provider' `
    -Headers @{ 'x-api-key' = $adminKey } -ContentType 'application/json' `
    -Body '{"sync_pin_to_whatsapp":false}' | ConvertTo-Json -Depth 5
  (Invoke-RestMethod -Uri 'http://localhost:3000/api/admin/whatsapp-provider' `
    -Headers @{ 'x-api-key' = $adminKey }).data.syncPinToWhatsApp
  ```
  **Acceptance:** output akhir `False`. Bila app lokal sedang mati, jalankan SQL setara lewat Prisma/psql:
  `UPDATE tenants SET sync_pin_to_whatsapp = false WHERE id = 'default-tenant';`
  Bila ada tenant lain, cek dengan `SELECT id, sync_pin_to_whatsapp FROM tenants;` dan matikan yang `true` selama masa remediasi.
- [ ] **A4. Koreksi analisis di `docs/KNOWN_ISSUES.md` #387.**
  - Ubah status di sekitar baris 49 menjadi jujur: **REOPENED / PERBAIKAN PROTOKOL BERJALAN** (bukan “FIXED”).
  - Ganti isi poin 6 (sekitar baris 69) dengan ringkasan: patch `OP.REMOVE` terbukti salah secara protokol; insiden 2026-12-15 00:24:29 UTC `device_removed` terjadi setelah rangkaian pin/unpin memakai patch; referensi whatsmeow/whatsapp-rust/Baileys memakai `OP.SET` + `pinned` untuk pin maupun unpin; patch dicabut; verifikasi ulang belum selesai.
  - Perbarui poin 7/8: jangan sebut image `test2` sebagai kondisi yang dianjurkan; catat image standar yang akan dipakai.
  - Tambahkan catatan silang di #384 (sekitar baris 152) bahwa keputusan “pin murni internal” telah direvisi oleh #387 menjadi opt-in.
- [ ] **A5. Perbarui `docs/plans/2026-12-14-waha-pin-chat-module.md`.** Pada tabel status, ubah Fase 3 menjadi `REOPENED — insiden device_removed; kembali ke protokol SET standar`; tambahkan link ke plan ini (`docs/plans/2026-12-15-waha-pin-protocol-fix.md` bila executor menyimpannya di repo).
- [ ] **A6. Perbarui `C:\Users\User\Documents\waha-pin\SWITCH-WAHA.md`.**
  - Tandai `waha-pin:2026.7.2-test2` sebagai **DILARANG / QUARANTINE**.
  - Tambahkan image standar baru (dibuat di Fase B) sebagai image yang dipakai.
  - Hapus saran di bagian “Kalau unpin masih gagal” yang mengarahkan membandingkan `test` vs `test2` untuk menyimpulkan `OP.REMOVE`; ganti dengan aturan: **jangan pernah membuat patch `OP.REMOVE`; bila unpin gagal, STOP dan laporkan**.
- [ ] **A7. Buat guard lokal `C:\Users\User\Documents\waha-pin\verify-image-protocol.ps1`.**
  ```powershell
  param([string]$Image = 'waha-pin:2026.7.2-standard')
  $pinLine = (docker run --rm --entrypoint sh $Image -c "grep -n 'operation: mod.pin' /app/node_modules/@adiwajshing/baileys/lib/Utils/chat-utils.js") -join "`n"
  if ($pinLine -notmatch 'operation:\s*OP\.SET') {
    Write-Error "GAGAL: cabang pin bukan OP.SET. Output: $pinLine"
    exit 1
  }
  $patched = (docker run --rm --entrypoint sh $Image -c "grep -c 'WAHA-PIN PATCH' /app/node_modules/@adiwajshing/baileys/lib/Utils/chat-utils.js || true").Trim()
  if ([int]$patched -ne 0) {
    Write-Error "GAGAL: patch WAHA-PIN PATCH terdeteksi ($patched baris)"
    exit 1
  }
  Write-Host "OK: protokol pin standard OP.SET terverifikasi pada $Image"
  ```
- [ ] **A8. Tambah test kontrak klien `tests/unit/waha-pin-protocol-contract.test.ts`** (mengunci bahwa `pinChat(true)` memanggil `/pin` dan `pinChat(false)` memanggil `/unpin`, bukan menyimpulkan operasi protokol di klien). Contoh:
  ```ts
  import { describe, it, expect, afterEach, vi } from 'vitest';
  import axios from 'axios';
  import { WahaClient } from '../../src/integrations/waha/client';

  describe('WahaClient.pinChat — kontrak endpoint standar', () => {
    const origNodeEnv = process.env.NODE_ENV;
    const origMock = process.env.WAHA_MOCK;

    afterEach(() => {
      process.env.NODE_ENV = origNodeEnv;
      process.env.WAHA_MOCK = origMock;
      vi.restoreAllMocks();
    });

    it('pin → POST /chats/{jid}/pin dan unpin → POST /chats/{jid}/unpin', async () => {
      process.env.NODE_ENV = 'development';
      process.env.WAHA_MOCK = 'false';
      const postSpy = vi.spyOn(axios, 'post').mockResolvedValue({ data: {} } as any);
      const client = new WahaClient({ session: 'default' });

      await client.pinChat('628123456789@s.whatsapp.net', true);
      await client.pinChat('628123456789@s.whatsapp.net', false);

      expect(postSpy).toHaveBeenCalledTimes(2);
      expect(String(postSpy.mock.calls[0][0])).toMatch(/\/api\/default\/chats\/.*\/pin$/);
      expect(String(postSpy.mock.calls[1][0])).toMatch(/\/api\/default\/chats\/.*\/unpin$/);
    });

    it('pin gagal (WAHA menolak) → false, tidak melempar', async () => {
      process.env.NODE_ENV = 'development';
      process.env.WAHA_MOCK = 'false';
      vi.spyOn(axios, 'post').mockRejectedValue(new Error('Request failed with status code 500'));
      const client = new WahaClient({ session: 'default' });
      const result = await client.pinChat('628123456789@s.whatsapp.net', false);
      expect(result).toBe(false);
    });
  });
  ```
  **Catatan executor:** bila `tests/setup.ts` mengunci `NODE_ENV=test` secara global atau mock axios bentrok, sesuaikan hanya cara isolasi test (mis. `vi.stubEnv`), jangan mengubah perilaku `shouldMock` produksi. Test tetap harus menguji jalur HTTP nyata tanpa memanggil WAHA sungguhan.
- [ ] **A9. Catat awal di `CHANGELOG.md`** (atau lakukan sekaligus di Fase G setelah hasil akhir diketahui; jangan mengklaim hasil sebelum Fase D selesai).

### Acceptance Criteria Fase A
- Output `A1` membuktikan image yang berjalan sebelum perbaikan berisi `WAHA-PIN PATCH`/`OP.REMOVE` (atau dicatat jujur bila ternyata berbeda).
- `GET /api/admin/whatsapp-provider` mengembalikan `syncPinToWhatsApp: false`.
- `docs/KNOWN_ISSUES.md` #387 tidak lagi mengklaim “FIXED/terverifikasi” untuk patch `OP.REMOVE`.
- `SWITCH-WAHA.md` tidak lagi menganjurkan `test2`.
- Script `verify-image-protocol.ps1` ada.
- Test kontrak baru lulus (jalankan setelah izin tersedia):
  ```powershell
  npx vitest run tests/unit/waha-pin-protocol-contract.test.ts tests/unit/whatsapp-pin-sync.test.ts
  ```
- **Regression gate Fase A:** `npm run typecheck` harus PASS. Bila test baru gagal karena isolasi env, perbaiki test sebelum lanjut.

### Rollback Fase A
- Kembalikan perubahan dokumentasi dengan `git checkout -- <file>` bila perlu (hanya lokal).
- Nyalakan kembali flag hanya jika memang diinginkan dan sesi sudah dipulihkan:
  `PATCH /api/admin/whatsapp-provider {"sync_pin_to_whatsapp":true}` — **jangan** dilakukan selama sesi belum `WORKING`.

---

## FASE B — Rollback Patch Baileys & Pakai Image Standar

**Tujuan:** membuang patch `OP.REMOVE` dari image yang berjalan dan menggantinya dengan overlay 3 file di atas Baileys asli (`OP.SET` untuk pin maupun unpin), tanpa mengubah volume sesi.

**Lokasi:**
- `C:\Users\User\Documents\waha-pin\overlay-2026.7.2\Dockerfile.overlay`
- `C:\Users\User\Documents\waha-pin\overlay-2026.7.2\node_modules\...` (karantina)
- Image hasil: `waha-pin:2026.7.2-standard`
- Container: `clinic-waha`

### Micro-tasks

- [ ] **B1. Backup volume sesi segar (sebelum ganti container).**
  ```powershell
  $bak = "waha_sessions_pre_standard_$(Get-Date -Format yyyyMMdd_HHmmss).tar.gz"
  docker run --rm -v waha_sessions:/data `
    -v "C:\Users\User\Documents\waha-pin\backups:/backup" `
    alpine tar czf "/backup/$bak" -C /data .
  Get-Item "C:\Users\User\Documents\waha-pin\backups\$bak" | Select-Object FullName,Length
  ```
  **Acceptance:** file backup ada dan ukurannya > 0 byte. Catat nama file di log kerja. Backup lama `waha_sessions_backup_20261214.tar.gz` tetap disimpan.
- [ ] **B2. Karantina file Baileys berpatch dan bersihkan Dockerfile overlay.**
  ```powershell
  $ov = 'C:\Users\User\Documents\waha-pin\overlay-2026.7.2'
  New-Item -ItemType Directory -Force "$ov\quarantine" | Out-Null
  Move-Item "$ov\node_modules\@adiwajshing\baileys\lib\Utils\chat-utils.js" `
    "$ov\quarantine\chat-utils.OP-REMOVE.js" -Force
  ```
  Ganti isi `Dockerfile.overlay` menjadi **tepat**:
  ```dockerfile
  FROM devlikeapro/waha:noweb-2026.7.2@sha256:33ecd1b782b2708db2ff1d366f51608889a036e76332dceae3fbbe3f10f2d75e
  COPY api/chats.controller.js /app/dist/api/chats.controller.js
  COPY core/abc/session.abc.js /app/dist/core/abc/session.abc.js
  COPY core/engines/noweb/session.noweb.core.js /app/dist/core/engines/noweb/session.noweb.core.js
  ```
  **Catatan:** jangan menyalin `node_modules` apa pun. Endpoint overlay hanya 3 file JS.
- [ ] **B3. Build image standar.**
  ```powershell
  Set-Location 'C:\Users\User\Documents\waha-pin\overlay-2026.7.2'
  docker build -f Dockerfile.overlay -t waha-pin:2026.7.2-standard .
  docker images --format "{{.Repository}}:{{.Tag}} | {{.ID}} | {{.Size}}" | Select-String 'waha-pin'
  Set-Location 'C:\Users\User\Documents\chatbot AG'
  ```
  **Acceptance:** image `waha-pin:2026.7.2-standard` terbentuk; base digest sesuai; tidak ada error build.
- [ ] **B4. Verifikasi protokol image sebelum swap.**
  ```powershell
  powershell -ExecutionPolicy Bypass -File 'C:\Users\User\Documents\waha-pin\verify-image-protocol.ps1' -Image 'waha-pin:2026.7.2-standard'
  docker run --rm --entrypoint sh waha-pin:2026.7.2-standard -c "grep -n 'chatsPinChat' /app/dist/core/abc/session.abc.js /app/dist/api/chats.controller.js"
  ```
  **Acceptance:** script mencetak `OK: protokol pin standard OP.SET terverifikasi`; `chatsPinChat` muncul di file abc dan controller.
- [ ] **B5. Swap container ke image standar (volume sama, tanpa dua container aktif).**
  ```powershell
  $ts = Get-Date -Format yyyyMMdd_HHmmss
  docker stop clinic-waha
  docker rename clinic-waha "clinic-waha-test2-$ts"
  docker ps -a --format "{{.Names}} | {{.Image}} | {{.Status}}" | Select-String 'clinic-waha'
  $wkey = (Get-Content .env | Select-String '^WAHA_API_KEY=').Line.Split('=',2)[1].Trim().Trim('"')
  $swp  = (Get-Content .env | Select-String '^WAHA_SWAGGER_PASSWORD=').Line.Split('=',2)[1].Trim().Trim('"')
  $dbp  = (Get-Content .env | Select-String '^WAHA_DASHBOARD_PASSWORD=').Line.Split('=',2)[1].Trim().Trim('"')
  docker run -d --name clinic-waha --restart unless-stopped `
    -p 3001:3000 -v waha_sessions:/app/.sessions --env-file .env `
    -e "WAHA_API_KEY=$wkey" -e "WHATSAPP_SWAGGER_PASSWORD=$swp" -e "WAHA_DASHBOARD_PASSWORD=$dbp" `
    -e WAHA_CLIENT_DEVICE_NAME="Mac OS" -e WAHA_CLIENT_BROWSER_NAME=Safari `
    -e WAHA_NOWEB_STORE_ENABLED=true -e WAHA_NOWEB_STORE_FULLSYNC=false -e WAHA_NOWEB_STORE_FULL_SYNC=false `
    -e WHATSAPP_FILES_LIFETIME=86400 `
    -e WAHA_NOWEB_WA_VERSION=2.3000.1056616254 -e WAHA_NOWEB_WA_VERSION_FORCE=false `
    -e 'WAHA_WEBHOOKS=[{"url":"http://host.docker.internal:3000/webhook","events":["message","message.any","session.status"]}]' `
    waha-pin:2026.7.2-standard
  ```
  **Peringatan:** pastikan **tidak ada** container lain yang memakai volume `waha_sessions` saat container baru start. Cek ulang `docker ps -a` sebelum start. Jangan pakai `WAHA_NOWEB_STORE_FULLSYNC=true` pada session ini karena menghasilkan pesan keluar dua kali (risiko duplikasi balasan).
  **Acceptance:**
  - `docker ps` menunjukkan `clinic-waha` berjalan dengan image `waha-pin:2026.7.2-standard`.
  - `docker exec clinic-waha sh -lc "grep -n 'operation: mod.pin\|WAHA-PIN PATCH' /app/node_modules/@adiwajshing/baileys/lib/Utils/chat-utils.js"` menunjukkan `operation: OP.SET` dan **tidak** ada `WAHA-PIN PATCH`.
  - `docker logs --tail 100 clinic-waha` tidak menunjukkan error start.
- [ ] **B6. Verifikasi endpoint kustom terdaftar (tanpa mutasi).**
  ```powershell
  $spec = Invoke-RestMethod 'http://localhost:3001/api/openapi.json' -Headers @{ 'X-Api-Key' = $wkey }
  $spec.paths.PSObject.Properties.Name | Select-String 'chats/\{chatId\}/(un)?pin'
  ```
  **Acceptance:** path `POST /api/{session}/chats/{chatId}/pin` dan `/unpin` muncul (jika spec tidak tersedia di image overlay, cukup verifikasi `grep chatsPinChat` dari B4 dan lanjut).

### Regression Gate Fase B
- Script guard B4 PASS.
- Image yang berjalan memakai `OP.SET` standar.
- Tidak ada perubahan pada volume sesi selain yang dilakukan WAHA sendiri.

### Rollback Fase B
- Kembali ke container sebelumnya (container test2 yang di-rename, atau image resmi):
  ```powershell
  docker stop clinic-waha
  docker rm clinic-waha
  docker rename "clinic-waha-test2-$ts" clinic-waha   # ganti nama aktual dari langkah B5
  docker start clinic-waha
  ```
  Atau untuk rollback penuh ke image resmi tanpa endpoint pin: gunakan container `clinic-waha-original` bila ada (`docker stop clinic-waha; docker rm clinic-waha; docker rename clinic-waha-original clinic-waha; docker start clinic-waha`).
- **Jangan restore backup volume** kecuali sesi benar-benar rusak dan sudah didiskusikan; backup lama berisi kredensial yang kemungkinan sudah dicabut (`device_removed`).

---

## FASE C — Re-pair QR & Verifikasi Sesi

**Tujuan:** memulihkan sesi tester yang terkena `device_removed` secara aman, dengan flag sinkronisasi pin tetap OFF.

**Prasyarat:** Fase A selesai (flag `false`, backup log ada); Fase B selesai (image standar tanpa patch, volume sama).

### Micro-tasks

- [ ] **C1. Pastikan flag tetap OFF dan image standar terverifikasi.**
  ```powershell
  $adminKey = (Get-Content .env | Select-String '^ADMIN_API_KEY=').Line.Split('=',2)[1].Trim().Trim('"')
  (Invoke-RestMethod 'http://localhost:3000/api/admin/whatsapp-provider' -Headers @{ 'x-api-key' = $adminKey }).data |
    Select-Object provider, wahaStatus, syncPinToWhatsApp
  ```
  **Acceptance:** `syncPinToWhatsApp = False`. Bila `True`, ulangi A3 sebelum lanjut.
- [ ] **C2. Mulai perekaman log WAHA di terminal terpisah.** Simpan ke file agar bukti tidak hilang.
  ```powershell
  $logFile = "C:\Users\User\Documents\waha-pin\logs\waha-repair-$(Get-Date -Format yyyyMMdd-HHmmss).log"
  docker logs -f --since 5m clinic-waha 2>&1 |
    Tee-Object -FilePath $logFile |
    Select-String 'stream:error|Stream Errored|conflict|device_removed|401|Bad MAC|LTHash|app state|service-unavailable|SCAN_QR|WORKING|FAILED'
  ```
- [ ] **C3. Reset dan minta QR baru lewat endpoint aplikasi.**
  ```powershell
  $reset = Invoke-RestMethod -Method Post `
    -Uri 'http://localhost:3000/api/admin/whatsapp-provider/session/reset' `
    -Headers @{ 'x-api-key' = $adminKey } -ContentType 'application/json' -Body '{}'
  $reset | ConvertTo-Json -Depth 6
  ```
  Jika QR tidak langsung muncul:
  ```powershell
  (Invoke-RestMethod 'http://localhost:3000/api/admin/whatsapp-provider/qr' `
    -Headers @{ 'x-api-key' = $adminKey }).data | ConvertTo-Json -Depth 4
  ```
  Alternatif UI: Dashboard → Settings → WhatsApp Provider → **Reset Session / Scan QR Ulang**.
  **Acceptance:** respons berisi status `SCAN_QR_CODE` dengan QR (atau QR tersedia di UI).
- [ ] **C4. Scan QR dengan HP nomor tester.** Buka WhatsApp → Perangkat Tertaut → Tautkan Perangkat → scan QR.
  **Acceptance:** status berubah menjadi `WORKING` di aplikasi dan WAHA.
  ```powershell
  docker exec clinic-waha node -e "fetch('http://localhost:3000/api/sessions',{headers:{'X-Api-Key':process.env.WAHA_API_KEY}}).then(r=>r.json()).then(a=>console.log(JSON.stringify(a.map(s=>({name:s.name,status:s.status})))))"
  ```
- [ ] **C5. Verifikasi sesi sehat dan webhook berfungsi.** Kirim satu pesan uji masuk/keluar dari HP tester (bukan pin). Cek log aplikasi dan WAHA.
  ```powershell
  docker logs --since 5m clinic-waha 2>&1 |
    Select-String 'stream:error|Stream Errored|conflict|device_removed|401|Bad MAC|LTHash|app state|service-unavailable'
  ```
  **Acceptance:** tidak ada hasil pencarian; sesi `WORKING`; pesan uji tercatat di log aplikasi lokal.
- [ ] **C6. Jeda observasi baseline minimal 15 menit** tanpa mutasi App State apa pun. Bila muncul error koneksi/apa pun, STOP dan catat.

### Acceptance Criteria Fase C
- Sesi `default` = `WORKING` tanpa scan ulang tambahan.
- Tidak ada `conflict`/`device_removed`/`stream:error` di log WAHA selama 15 menit baseline.
- `syncPinToWhatsApp = false` selama seluruh Fase C.
- File log repair tersimpan.

### Regression Gate Fase C
- `GET /api/admin/whatsapp-provider/qr` mengembalikan status `WORKING`.
- Log WAHA bersih dari pola terlarang.
- Bila gagal: jangan langsung ulangi reset berulang kali; catat error, boleh coba reset sekali lagi dengan persetujuan, lalu masuk Fase E.

### Rollback Fase C
- Bila reset gagal total: hentikan upaya, matikan flag (sudah), catat di KNOWN_ISSUES, dan pertimbangkan rollback container ke image resmi `clinic-waha-original` (tanpa endpoint pin) agar operasional WhatsApp tetap memakai image resmi. Scan QR ulang tetap diperlukan karena `device_removed`.

---

## FASE D — Uji Pin/Unpin Standar Bertahap dengan Jeda & Monitoring

**Tujuan:** membuktikan protokol standar (`OP.SET` untuk pin dan unpin) bekerja tanpa memicu `device_removed`, dengan laju mutasi konservatif dan abort criteria ketat.

**Prasyarat:** Fase C lulus; flag tenant masih `false`; image `waha-pin:2026.7.2-standard` terverifikasi; HP tester siap; log monitoring aktif.

### Protokol waktu (wajib dipatuhi)
- Jeda minimal antar mutasi: **5 menit** (rekomendasi **10 menit**).
- Observasi setelah mutasi terakhir: **minimal 30 menit**.
- Tidak boleh menjalankan pin/unpin massal atau beberapa chat sekaligus.
- Semua mutasi dicatat dengan timestamp, HTTP status, hasil HP, dan potongan log.

### Micro-tasks

- [ ] **D1. Ambil satu chatId uji yang valid** (punya minimal 1 pesan di store, bukan grup, belum di-pin).
  ```powershell
  $wahaKey = (Get-Content .env | Select-String '^WAHA_API_KEY=').Line.Split('=',2)[1].Trim().Trim('"')
  $chats = Invoke-RestMethod 'http://localhost:3001/api/default/chats?limit=20' -Headers @{ 'X-Api-Key' = $wahaKey }
  $chats | Select-Object id,name | Format-Table -AutoSize
  ```
  Tetapkan `$chatId = '<chatId-terpilih>'` dan `$encChat = [uri]::EscapeDataString($chatId)`.
- [ ] **D2. Pastikan baseline bersih 15 menit** (sudah dilakukan C6; cukup cek ulang singkat).
  ```powershell
  docker logs --since 15m clinic-waha 2>&1 |
    Select-String 'stream:error|Stream Errored|conflict|device_removed|Bad MAC|LTHash|app state|service-unavailable'
  ```
  **Acceptance:** tidak ada hasil. Jika ada, STOP (Fase E).
- [ ] **D3. Mutasi M1 — pin lewat endpoint WAHA langsung (image standar).**
  ```powershell
  $r1 = Invoke-WebRequest -Method Post `
    -Uri "http://localhost:3001/api/default/chats/$encChat/pin" `
    -Headers @{ 'X-Api-Key' = $wahaKey } -UseBasicParsing
  $r1.StatusCode
  ```
  Catat timestamp UTC/Iokal. **Acceptance:** HTTP 200/201 (catat angka aktual); dalam ≤15 detik chat muncul di bagian “Chat yang disematkan” pada HP tester. Tunggu 60 detik, lalu:
  ```powershell
  docker logs --since 2m clinic-waha 2>&1 |
    Select-String 'stream:error|Stream Errored|conflict|device_removed|Bad MAC|LTHash|app state|service-unavailable'
  ```
  **Acceptance:** tidak ada hasil. Jeda **minimal 5–10 menit** sebelum M2; cek status sesi tetap `WORKING`.
- [ ] **D4. Mutasi M2 — unpin lewat endpoint WAHA langsung (harus tetap `OP.SET` + `pinned:false`).**
  ```powershell
  $r2 = Invoke-WebRequest -Method Post `
    -Uri "http://localhost:3001/api/default/chats/$encChat/unpin" `
    -Headers @{ 'X-Api-Key' = $wahaKey } -UseBasicParsing
  $r2.StatusCode
  ```
  **Acceptance:** HTTP 200/201; chat keluar dari area tersemat di HP tester ≤15 detik; log 2 menit pasca-unpin bersih. **Bila HTTP 500 `service-unavailable` atau error lain: JANGAN patch ke `OP.REMOVE`; STOP dan catat sebagai kegagalan Fase D → Fase E.**
  Jeda berikutnya **minimal 5–10 menit**.
- [ ] **D5. Mutasi M3 — pin ulang chat yang sama.**
  ```powershell
  $r3 = Invoke-WebRequest -Method Post `
    -Uri "http://localhost:3001/api/default/chats/$encChat/pin" `
    -Headers @{ 'X-Api-Key' = $wahaKey } -UseBasicParsing
  $r3.StatusCode
  ```
  **Acceptance:** HTTP 200/201; chat kembali tersemat di HP; log bersih; sesi `WORKING`. Observasi **minimal 30 menit** setelah M3 dengan monitoring log berkala (setiap 5–10 menit).
- [ ] **D6. Uji integrasi aplikasi dengan flag OFF terlebih dahulu.** Pastikan `syncPinToWhatsApp=false`. Pin/unpin via dashboard atau API harus tetap menyimpan pin internal dan mengembalikan `wahaSync:"disabled"` tanpa memanggil WAHA.
  ```powershell
  Invoke-RestMethod -Method Patch `
    -Uri 'http://localhost:3000/api/admin/live-chat/conversations/<convId>/pin' `
    -Headers @{ 'x-api-key' = $adminKey } -ContentType 'application/json' `
    -Body '{"isPinned":true}' | ConvertTo-Json -Depth 5
  ```
  **Acceptance:** `success=true`, `wahaSync="disabled"`, tidak ada log `[WAHA PIN]` baru. (Gunakan `convId` percakapan tester yang benar; bisa lewat UI Live Chat.)
- [ ] **D7. Nyalakan flag lokal untuk uji aplikasi terbatas (setelah D2–D5 lulus dan sesi stabil).**
  ```powershell
  Invoke-RestMethod -Method Patch -Uri 'http://localhost:3000/api/admin/whatsapp-provider' `
    -Headers @{ 'x-api-key' = $adminKey } -ContentType 'application/json' `
    -Body '{"sync_pin_to_whatsapp":true}' | ConvertTo-Json -Depth 5
  ```
  Tunggu 1–2 menit, lalu uji satu mutasi aplikasi (mis. unpin dari dashboard untuk tester) dengan jeda ≥5–10 menit:
  ```powershell
  Invoke-RestMethod -Method Patch `
    -Uri 'http://localhost:3000/api/admin/live-chat/conversations/<convId>/pin' `
    -Headers @{ 'x-api-key' = $adminKey } -ContentType 'application/json' `
    -Body '{"isPinned":false}' | ConvertTo-Json -Depth 5
  ```
  **Acceptance:** `wahaSync="ok"`, chat unpin di HP, log WAHA bersih. Observasi 10–30 menit. Bila perlu uji lagi pin lewat aplikasi, beri jeda ulang ≥5–10 menit.
- [ ] **D8. Matriks negatif & batas (aman, tanpa mutasi berisiko berlebih).**
  - **N1 — chatId tidak valid** (`123@x`): `POST .../chats/123%40x/pin` → harus 4xx dengan pesan jelas, bukan 500 tanpa info; cek log tidak memicu `stream:error`.
  - **N2 — chatId valid tanpa pesan di store** (mis. nomor dummy yang tidak punya riwayat): `POST .../pin` → harus 422/4xx (`NoLastMessageInChatException`), tidak mengubah state; cek log.
  - **N3 — sesi non-WORKING**: **jangan** stop sesi live utama pada tahap ini (berisiko mengulang masalah koneksi). Kontrak ini sudah diuji lewat unit test/guard `WorkingSessionParam`; catat sebagai “diverifikasi lewat kontrak/unit test, bukan live stop”.
  - **N4 — batas 3 chat tersemat**: tunda sampai sesi stabil ≥30 menit dan pengguna menyetujui; bila diuji, beri jeda ≥5 menit per pin dan monitoring. Catat perilaku aktual (ditolak atau ganti tertua), jangan diasumsikan.
  - **N5 — pin → unpin → pin chat sama**: sudah dicakup M1–M3 dengan jeda.
  - **N6 — unpin dari HP tester**: setelah sesi stabil, unpin satu chat dari HP (bukan dashboard), observasi log App State; catat bahwa sinkronisasi kita satu arah (dashboard tidak membaca balik).
  **Acceptance:** N1, N2 lulus sesuai harapan; N3–N6 dicatat status pelaksanaannya secara jujur.
- [ ] **D9. Simpan bukti lengkap.** Salin snippet log bersih + timestamp + status HTTP ke catatan kerja untuk dimasukkan ke `docs/KNOWN_ISSUES.md` #387.

### Abort Criteria Fase D (WAJIB)
Hentikan **segera** semua mutasi dan masuk Fase E bila salah satu terjadi:
- Muncul di log WAHA: `stream:error`, `Stream Errored`, `conflict`, `device_removed`, `401`, `Bad MAC`, `LTHash`, `app state` error, atau `service-unavailable`.
- Status sesi berubah dari `WORKING` ke `FAILED`/`DISCONNECTED`/lainnya.
- HP tester logout / perangkat tertaut hilang.
- Satu mutasi mengembalikan HTTP 401/403/500.
- Unpin gagal — **jangan** mengulang agresif dan **jangan** membuat patch `OP.REMOVE`.

Saat abort: matikan flag (`sync_pin_to_whatsapp=false`), catat timestamp & log, jangan kirim mutasi lagi, lanjut Fase E.

### Regression Gate Fase D
- M1, M2, M3 lulus dengan jeda dan tanpa forbidden log.
- Observasi ≥30 menit pasca mutasi terakhir bersih; sesi `WORKING`.
- Uji integrasi aplikasi `wahaSync="ok"` (D7) lulus dan `disabled` (D6) jujur.
- Bila semua lulus → lanjut ke Fase F (opsional) atau G.
- Bila gagal → **jangan lanjut ke Fase F**; ikuti Fase E.

### Rollback Fase D
- `PATCH /api/admin/whatsapp-provider {"sync_pin_to_whatsapp":false}`.
- Tidak ada rollback image yang perlu bila hanya flag; untuk memulihkan akses fitur, kembali ke pin internal (DB + SSE).
- Bila sesi rusak, lihat Fase E.

---

## FASE E — Jalur Keputusan Bila `device_removed` / Kegagalan Terulang

**Tujuan:** punya prosedur tetap bila protokol standar pun gagal, tanpa kembali ke tambal-sulam `OP.REMOVE`.

### Micro-tasks

- [ ] **E1. Isolasi segera.**
  - Matikan flag: `PATCH /api/admin/whatsapp-provider {"sync_pin_to_whatsapp":false}`.
  - Jangan kirim pin/unpin lagi.
  - Simpan log WAHA dan log aplikasi ke `C:\Users\User\Documents\waha-pin\logs\` dengan timestamp; catat jam dan langkah terakhir.
- [ ] **E2. Rollback container ke image resmi tanpa endpoint pin (operasional aman).**
  ```powershell
  docker ps -a --format "{{.Names}} | {{.Image}} | {{.Status}}" | Select-String 'clinic-waha'
  docker stop clinic-waha
  docker rm clinic-waha
  # Bila container asli tersimpan:
  docker rename clinic-waha-original clinic-waha
  docker start clinic-waha
  ```
  Jika `clinic-waha-original` tidak ada, jalankan ulang image resmi `devlikeapro/waha:noweb-2026.7.2@sha256:33ecd1b7...` dengan perintah env yang sama seperti B5 tetapi tag resmi. Pastikan hanya satu container memakai volume `waha_sessions`.
- [ ] **E3. Re-pair sesi bila diperlukan** dengan prosedur Fase C (flag tetap OFF) atau biarkan menunggu instruksi pengguna; jangan loop reset.
- [ ] **E4. Terapkan keputusan berdasarkan bukti (decision matrix):**

| Temuan | Keputusan |
|---|---|
| Standard `SET` 2026.7.2 gagal unpin `service-unavailable` tetapi sesi tetap `WORKING` dan tidak ada `device_removed` | Jangan patch `REMOVE`. Catat sebagai bug/ketidakcocokan versi. Hanya boleh mencoba 2026.11.1 (Fase F) setelah approval pengguna; bila tetap gagal → bekukan fitur. |
| `device_removed` terulang dengan `SET` standar di 2026.7.2 | Bekukan sinkronisasi pin di 2026.7.2. Jangan jalankan pin/unpin lagi di nomor tester sampai ada keputusan pengguna. Usulkan Fase F hanya bila pengguna setuju risiko scan ulang. |
| `device_removed` terulang juga di 2026.11.1 | **Terminal: matikan fitur sinkronisasi pin WhatsApp.** Biarkan `sync_pin_to_whatsapp` default `false`, jangan aktifkan di tenant; kembali ke pin internal (DB + SSE) dan image WAHA resmi. Catat keputusan final di `docs/KNOWN_ISSUES.md` #387. |
| Gangguan Meta-wide terbukti dari sumber eksternal (HP resmi juga tidak bisa kirim/terima) | Tunda pengujian, jangan menyimpulkan protokol salah. Tunggu pulih, ulangi dari baseline Fase D. |

- [ ] **E5. Catat semua temuan dan keputusan** di `docs/KNOWN_ISSUES.md` #387 dan `CHANGELOG.md`; jangan mengklaim fitur selesai bila belum lolos.

**Acceptance Fase E:** flag OFF, container aman (image resmi/standar), log tersimpan, keputusan tertulis di dokumen, tidak ada patch `OP.REMOVE` yang dibuat ulang.

---

## FASE F — Opsi Peningkatan ke WAHA 2026.11.1 (Hanya Setelah Fase D Lulus)

**Tujuan:** mengevaluasi versi WAHA yang lebih baru (berisi perbaikan App State sync 2026.10.1) tanpa mengulang kesalahan patch. **Fase opsional** — hanya dijalankan bila Fase D lulus, pengguna menyetujui risikonya, dan sumber daya cukup.

**Prasyarat wajib:**
- Fase D lulus penuh (pin/unpin standar terbukti, sesi sehat ≥30 menit).
- Pengguna memberikan approval eksplisit (karena melibatkan swap image dan risiko scan ulang).
- Ruang disk cukup. Cek dulu:
  ```powershell
  Get-PSDrive C | Select-Object Used,Free
  ```
  Jangan lanjut bila ruang tidak cukup; jangan hapus data pribadi. Build penuh `yarn install`/`yarn build` sebelumnya gagal karena disk ±2 GB.
- Ada backup volume segar dan backup log.

### Micro-tasks

- [ ] **F1. Verifikasi source 2026.11.1** di `C:\Users\User\Documents\waha-pin\waha-2026.11.1`:
  - `src/core/abc/session.abc.ts:832-841` (`chatsPutPin/chatsPinChat/chatsUnpinChat`)
  - `src/api/chats.controller.ts:282-294` (`POST :chatId/pin|unpin`)
  - `src/core/engines/noweb/session.noweb.core.ts:1916-1938` (`chatModify({ pin, lastMessages })`)
  - Pastikan **tidak ada** patch `OP.REMOVE` di source/node_modules yang akan dipakai.
- [ ] **F2. Pilih jalur build yang aman:**
  - **Jalur utama:** build penuh dari source 2026.11.1 (`yarn install && yarn build` → `docker build` sesuai plan lama) di mesin berdisk cukup. Tag eksplisit `waha-pin:2026.11.1-standard`; jangan `:latest`.
  - **Alternatif hanya bila** image resmi `devlikeapro/waha:noweb-2026.11.1` sudah ada lokal dan struktur `dist` kompatibel: buat overlay 3 file JS hasil kompilasi yang sesuai versi tersebut, **tanpa** menyalin `node_modules`/Baileys. Verifikasi dengan `verify-image-protocol.ps1` dan `grep chatsPinChat`.
- [ ] **F3. Backup volume segar** dengan nama `waha_sessions_pre_2026.11.1_<timestamp>.tar.gz`; verifikasi ukuran > 0.
- [ ] **F4. Swap container** ke `waha-pin:2026.11.1-standard` (perintah sama seperti B5, ganti tag; jangan ada dua container memakai volume).
- [ ] **F5. Verifikasi sesi:** `GET /api/sessions` → `WORKING` tanpa scan ulang (bila perlu scan, catat dan scan nomor tester dengan flag OFF).
- [ ] **F6. Jalankan ulang matriks ringkas Fase D** (baseline bersih 15 menit → pin → jeda ≥10 menit → unpin → jeda → pin → monitoring ≥30 menit) dengan abort criteria yang sama. **Jangan** menjalankan uji 4-pin atau bulk.
- [ ] **F7. Bila ada anomali:** STOP, rollback ke `waha-pin:2026.7.2-standard` + volume backup bila perlu (hati-hati: restore kredensial lama bisa memperburuk; koordinasikan), catat di KNOWN_ISSUES, dan pertimbangkan Fase E.
- [ ] **F8. Bila lulus:** catat digest/tag image baru, hasil uji, dan rekomendasi produksi (tetap belum deploy karena freeze).

### Acceptance Criteria Fase F
- Image 2026.11.1 terverifikasi memakai `OP.SET` standar (guard PASS) dan endpoint pin/unpin ada.
- Sesi `WORKING`; matriks ringkas lulus; tidak ada `device_removed`/`conflict`/`stream:error`.
- Rollback ke image standar 2026.7.2 terbukti tersedia.
- Semua hasil tercatat di KNOWN_ISSUES.

### Rollback Fase F
```powershell
docker stop clinic-waha
docker rm clinic-waha
# jalankan kembali container dengan image waha-pin:2026.7.2-standard (perintah B5)
```
Jangan menghapus image lama sebelum Fase G selesai.

---

## FASE G — Dokumentasi Akhir, Regression Gate, dan Cleanup

**Tujuan:** menutup pekerjaan dengan dokumentasi jujur, hasil tes yang bisa diaudit, gerbang regresi hijau, dan mencegah image berpatch terpakai lagi. **Tanpa push/deploy.**

### Micro-tasks

- [ ] **G1. Finalisasi `docs/KNOWN_ISSUES.md` #387.**
  - Status akhir sesuai hasil nyata (mis. `FIXED IN SOURCE + LOCAL VERIFIED DENGAN PROTOKOL STANDAR` hanya bila Fase D lulus; atau `DISABLED/FROZEN` bila Fase E memutuskan demikian).
  - Cantumkan kronologi insiden 2026-12-15, bukti log (`logs/app-2026-12-15.log:195,263,268,393`), file patch lama, alasan protokol (`OP.SET` standar), langkah remediasi (image standar tanpa patch Baileys, re-pair, flag OFF→ON terkontrol), hasil uji D/F dengan timestamp, abort criteria, dan sisa batasan (mis. batas 3 pin belum diuji, sinkronisasi satu arah).
  - Jangan mengklaim “terverifikasi ≥30 menit” bila observasi belum benar-benar dilakukan.
- [ ] **G2. Perbarui `docs/FEATURE_INVENTORY.md`.** Baris fitur pin (sekitar baris 176) dan riwayat (sekitar baris 321) menyebut protokol standar: endpoint kustom WAHA tetap dipakai tetapi **tanpa patch Baileys `OP.REMOVE`**; sebut image standar dan risiko opt-in.
- [ ] **G3. Perbarui `CHANGELOG.md`.** Tambah entri tanggal 2026-12-15 (di atas entri 2026-12-14) yang menjelaskan: insiden `device_removed` akibat patch `OP.REMOVE`; perbaikan kembali ke `OP.SET` standar; image standar; re-pair; hasil uji; test guard baru; catatan **belum deploy (deploy freeze #387)**.
- [ ] **G4. Perbarui `docs/plans/2026-12-14-waha-pin-chat-module.md`** dan simpan plan ini sebagai `docs/plans/2026-12-15-waha-pin-protocol-fix.md` (bila executor diizinkan menulis file plan).
- [ ] **G5. Perbarui `C:\Users\User\Documents\waha-pin\SWITCH-WAHA.md`** dengan kondisi akhir: image standar yang dipakai, daftar container, lokasi backup terbaru, aturan larangan patch `OP.REMOVE`, dan prosedur rollback resmi.
- [ ] **G6. Quarantine image berpatch agar tidak terpakai tak sengaja.**
  ```powershell
  docker tag waha-pin:2026.7.2-test2 waha-pin:2026.7.2-test2-DO-NOT-USE
  docker rmi waha-pin:2026.7.2-test2
  docker images --format "{{.Repository}}:{{.Tag}} | {{.ID}}" | Select-String 'waha'
  ```
  Bila `docker rmi` gagal karena image masih dipakai container lama, biarkan container lama terhenti; jangan hapus volume. Pastikan file `quarantine/chat-utils.OP-REMOVE.js` tidak pernah masuk Dockerfile.
- [ ] **G7. Cleanup container lama** (opsional, setelah semua verifikasi selesai): simpan satu backup container/image untuk rollback; jangan hapus `clinic-waha-original` sampai pengguna menyatakan selesai.
- [ ] **G8. Jalankan regression gate lengkap.** Dari `C:\Users\User\Documents\chatbot AG`:
  ```powershell
  npm run typecheck
  npm run build
  npm run check:reuse
  node scripts/reuse/check-architecture.mjs --warn
  npm run check:silent-catch
  npx vitest run tests/unit/whatsapp-pin-sync.test.ts tests/unit/livechat-pin-whatsapp-sync.test.ts tests/unit/livechat-pin-degraded.test.ts tests/unit/conversation-pin-migration.test.ts tests/unit/waha-pin-protocol-contract.test.ts
  ```
  Bila UI tidak diubah, build dashboard tidak wajib; bila ada perubahan UI/docs terkait, jalankan juga:
  ```powershell
  npm --prefix packages/admin-dashboard run build
  ```
  **Acceptance:** semua perintah di atas PASS. Bila ada kegagalan yang diklaim pre-existing, buktikan dengan revert-and-rerun sesuai mandat repo; jangan langsung dianggap bukan regresi.
- [ ] **G9. Cek status git lokal** dan pastikan tidak ada file rahasia/`.env` yang ikut berubah; **jangan push**. Commit lokal hanya jika diminta pengguna.
- [ ] **G10. Lapor ke pengguna** ringkasan hasil (lulus/gagal, bukti log, keputusan flag lokal, langkah berikut) dan minta pernyataan eksplisit apakah fitur dinyatakan selesai sebelum freeze dicabut.

### Acceptance Criteria Fase G
- Dokumen `KNOWN_ISSUES.md`, `FEATURE_INVENTORY.md`, `CHANGELOG.md`, dan `SWITCH-WAHA.md` akurat dan saling konsisten.
- Semua regression gate PASS.
- Image berpatch sudah di-quarantine/tidak dipakai; container aktif memakai image standar (atau image resmi bila fitur dibekukan).
- Tidak ada `git push` atau deploy live yang terjadi.
- Laporan akhir disampaikan ke pengguna.

---

## 4. Risks & Rollback

| # | Risiko | Dampak | Mitigasi / Rollback |
|---|---|---|---|
| R1 | `device_removed` terulang walau `OP.SET` standar | Sesi tester logout lagi, perlu scan QR | Flag OFF default; jeda ≥5–10 menit; monitoring log; abort criteria; Fase E menghentikan fitur bila berulang |
| R2 | Image standar salah build / masih membawa patch | Mutasi App State berbahaya | Guard `verify-image-protocol.ps1` wajib PASS sebelum swap; `grep WAHA-PIN PATCH` harus 0; build hanya dari Dockerfile overlay yang sudah dibersihkan |
| R3 | Dua container memakai volume `waha_sessions` bersamaan | Konflik sesi / logout | Cek `docker ps -a` sebelum start; hanya satu container aktif; rename container lama sebelum start baru |
| R4 | Re-pair QR gagal / sesi tidak kembali `WORKING` | Bot tidak terhubung | Backup volume & log; coba reset sekali lagi dengan persetujuan; jika tetap gagal, rollback container ke image resmi dan catat di KNOWN_ISSUES |
| R5 | Flag lokal `sync_pin_to_whatsapp=true` memicu pin tak sengaja saat re-pair/uji | Mutasi tak terkendali | Wajib A3 mematikan flag dan C1 memverifikasinya sebelum reset/scan; baru nyalakan di D7 setelah protokol lulus |
| R6 | Kegagalan unpin `service-unavailable` disalahartikan lagi sebagai alasan `OP.REMOVE` | Insiden berulang | Larangan eksplisit di SWITCH-WAHA & plan; Fase E decision matrix; guard image; tidak ada file patch di overlay |
| R7 | Restore backup volume membawa kredensial yang sudah `device_removed` | Sesi tetap rusak | Jangan restore volume kecuali darurat & disetujui; backup hanya untuk pengamanan, pemulihan sesi lewat reset + scan QR |
| R8 | Uji coba menghabiskan kuota/waktu atau mengganggu operasi lokal | Pesan/chat tidak terkirim | Uji di nomor tester; jangan bulk; jangan stop sesi live untuk N3; catat semua langkah |
| R9 | Disk penuh saat build 2026.11.1 | Build gagal / host terganggu | Cek `Get-PSDrive C` dulu; tunda Fase F bila ruang < kebutuhan; jangan hapus data pribadi |
| R10 | Perubahan test/docs merusak regression gate | Gate gagal | Jalankan G8 setelah semua edit; rollback edit dengan `git checkout -- <file>` bila perlu (lokal) |

### Rollback cepat ringkas
- **Matikan fitur (paling cepat):** `PATCH /api/admin/whatsapp-provider {"sync_pin_to_whatsapp":false}` → pin kembali murni internal (DB + SSE).
- **Rollback container ke image resmi:** `docker stop clinic-waha; docker rm clinic-waha; docker rename clinic-waha-original clinic-waha; docker start clinic-waha`.
- **Rollback image standar 2026.7.2** bila uji 2026.11.1 gagal: jalankan ulang container dengan `waha-pin:2026.7.2-standard` (perintah B5).
- **Rollback dokumentasi/kode lokal:** `git checkout -- <file>`; **tidak ada push/deploy** selama freeze.

---

## 5. Catatan Persetujuan & Izin Tool

1. Plan ini **belum dieksekusi**. Executor wajib menunggu pernyataan eksplisit pengguna (misalnya “Setuju, eksekusi Fase A–D”).
2. Saat sesi ini, izin `shell` dan `edit` ditolak (`permission.rejected`). Executor harus meminta izin tersebut atau menyerahkan daftar perintah PowerShell di atas kepada pengguna untuk dijalankan manual. Jangan mengeksekusi lewat jalur lain atau mengubah file tanpa izin.
3. **DEPLOY FREEZE** tetap berlaku sampai pengguna menyatakan fitur ini SELESAI: dilarang `git push`, deploy live, atau menyentuh server produksi dalam bentuk apa pun.
