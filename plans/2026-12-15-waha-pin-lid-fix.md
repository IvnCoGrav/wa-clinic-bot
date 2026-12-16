# Plan — Perbaikan Pin/Unpin Chat WAHA untuk Akun LID (Overlay 2026.11.1)

Tanggal: 2026-12-15
Status: SELESAI DIEKSEKUSI (Fase 0–7 lokal selesai 2026-12-15) — BELUM DEPLOY / DEPLOY FREEZE #387 MASIH AKTIF
DEPLOY FREEZE #387: semua kerja lokal; dilarang `git push` / deploy live.

## 1. Akar Masalah (terbukti)

- Akun uji memakai **LID addressing**. Chat uji `6288235780925@s.whatsapp.net` punya LID `65154721022180@lid`.
  - Bukti: mapping di `/app/.sessions/noweb/default/lid-mapping-*`, tabel `lid_map` di store, tctoken; `waha-pin/logs/lid-check-output.txt`, `waha-pin/logs/store-lidmap-output.txt`, `waha-pin/logs/store-check-output.txt`.
- State app `regular_low` punya **dua** entri `pin_v1`: `["pin_v1","6288235780925@s.whatsapp.net"]` dan `["pin_v1","65154721022180@lid"]`.
- Overlay WAHA (`overlay-2026.11.1/core/engines/noweb/session.noweb.core.js:1241-1254`) menulis patch hanya ke index **PN** karena `hooks.wid.chat` (`toJID`) mengubah `@c.us` → `@s.whatsapp.net`, tidak pernah ke `@lid`.
- Uji kausal: `POST /api/default/chats/65154721022180%40lid/unpin` → HTTP 201, sesi tetap `WORKING`, 0 pola terlarang, **HP melepas pin** (menu berubah "Pin chat"). Bukti: `waha-pin/logs/LID-unpin-window.log`, `LID-unpin-summary.txt`.
- Pin/unpin via PN: HTTP 201 & state lokal berubah, tetapi HP tidak mengikuti (2 kali uji). Bukti: `waha-pin/logs/D2-window.log`.
- Kode Baileys `appPatch` tidak memeriksa error nested collection pada balasan server (`diagnostic-appPatch-2026-12-15.md`) — 201 bukan jaminan server menerapkan.
- Encoding `OP.SET` + `pinAction.pinned=false` sudah benar (`pin-encode-output.txt`); bukan masalah encoding/`OP.REMOVE`.
- Referensi komunitas: tulir/whatsmeow issue #1301 (Okt 2026) — pada akun LID-migrated, tulisan companion ber-index PN tidak mengubah state primary; WhatsApp Web menulis index LID.

## 2. Desain Solusi (fondasional, tool contract WAHA overlay)

Perubahan hanya di `C:\Users\User\Documents\waha-pin\overlay-2026.11.1\core\engines\noweb\session.noweb.core.js` (tanpa ubah aplikasi `WahaClient.pinChat`, tanpa `OP.REMOVE`, tanpa dependency baru):

1. Helper `resolvePinTargetJid(jid)`:
   - `@lid` → normalisasi `jidNormalizedUser`, pakai.
   - bukan PN user (grup/broadcast) → pakai apa adanya.
   - PN `@c.us` → `@s.whatsapp.net`.
   - Coba `this.resolveContactLid(pnJid)` (`sock.signalRepository.lidMapping.getLIDForPN`); bila gagal coba `this.store.findLidByPN(pnJid)`; bila tetap tidak ada → fallback PN semula.
   - Error resolver ditangkap + log warn; tidak melempar sebelum `chatModify`.
2. `chatsPutPin(chatId, pin)`:
   - `jid = await this.hooks.wid.chat.promise(chatId, 'chatsPutPin')`
   - `targetJid = await this.resolvePinTargetJid(jid)`
   - `messages = await this.store.getMessagesByJid(targetJid, {}, {limit:1})`; bila kosong dan `targetJid !== jid` fallback `getMessagesByJid(jid, ...)`; bila tetap kosong lempar `NoLastMessageInChatException(chatId)`.
   - log info `chatsPutPin: chatId=... jid=... targetJid=... pin=...`
   - `this.sock.chatModify({ pin: pin, lastMessages: messages }, targetJid)` → index `['pin_v1', targetJid]` (LID bila ada mapping), tetap `OP.SET`.
3. Entri `pin_v1` PN lama tidak dihapus (butuh multi-mutation/`OP.REMOVE` yang dilarang & berisiko `device_removed`); dicatat sebagai residu di `KNOWN_ISSUES.md #387`.
4. Guard `verify-image-protocol.ps1` dinaikkan ke v3: cek lama + cek overlay memakai `resolvePinTargetJid` → `targetJid`, `resolveContactLid`/`findLidByPN`, tanpa `OP.REMOVE`; kontrol positif (image baru PASS) & negatif (image lama FAIL).
5. Uji statis in-container `verify-pin-lid-contract.js` (fake sock/store, tanpa mutasi).

## 3. Fase & Micro-Tasks

Variabel kerja:
```powershell
$WA = 'C:\Users\User\Documents\waha-pin'
$OV = "$WA\overlay-2026.11.1"
$LOG = "$WA\logs"
$IMG_OLD = 'waha-pin:2026.11.1-standard'
$IMG_NEW = 'waha-pin:2026.11.1-lid'
```
API key dibaca dari `.env` tanpa echo (`WAHA_API_KEY`, `ADMIN_API_KEY`).

### FASE 0 — Verifikasi read-only, snapshot, backup, baseline (tanpa edit/mutasiWA)
- 0.1 Snapshot container/image/disk/anchor rollback (`F13-ps-before.txt`, `F13-images-before.txt`, `F13-inspect-selected.txt`, `F13-disk.txt`). Acceptance: image aktif `waha-pin:2026.11.1-standard`, satu container aktif, anchor rollback ada, free disk ≥3 GB.
- 0.2 Cek sesi `default` = `WORKING` + flag tenant saat ini (`syncPinToWhatsApp`).
- 0.3 Verifikasi API Baileys di container (H1–H3): `chatModify` (`chats.js`), `getLIDForPN` (`Signal/lid-mapping.js`), `chatsPutPin` di `/app/dist/...`; simpan ke `F13-*.txt`. Jika bentuk API berbeda dari asumsi → STOP, revisi plan.
- 0.4 Uji encoding read-only: `chatModificationToAppPatch({pin:false}, '65154721022180@lid')` → index `["pin_v1","65154721022180@lid"]`, op 0 (SET), `pinned:false`; PN `pinned:true`.
- 0.5 Verifikasi `lid_map` + state `regular_low` (versi saat ini 8).
- 0.6 Baseline log forbidden 30 menit terakhir.
- 0.7 Matikan flag tenant lokal `sync_pin_to_whatsapp=false` selama perbaikan (catat nilai awal).
- 0.8 Backup volume sesi segar (`waha_sessions_pre_lid_<ts>.tar.gz`), ukuran > 0.
- 0.9 Baseline repo: `npm run typecheck` + vitest test pin terkait PASS.

Regression Gate Fase 0: semua bukti ada, H1–H5 terjawab, log bersih, flag OFF, backup ada, baseline test PASS.

### FASE 1 — Edit overlay + guard v3 + uji statis (belum swap)
- 1.1 Backup `session.noweb.core.js` dan `verify-image-protocol.ps1`.
- 1.2 Pasang `resolvePinTargetJid` + `chatsPutPin` baru (kode lengkap di laporan planner; hanya tambah helper, tidak ada `require` baru, tanpa `OP.REMOVE`).
- 1.3 `node --check` 3 file overlay; diff vs `orig/` hanya blok pin.
- 1.4 Guard v3 (`verify-image-protocol.ps1`): default image `waha-pin:2026.11.1-lid`, cek `resolvePinTargetJid`, `chatsPutPin` target `targetJid`, tolak `targetJid` → `jid` lama, larang `OP.REMOVE` di blok pin.
- 1.5 Buat `verify-pin-lid-contract.js` (7 kasus resolver + 4 kasus chatsPutPin: LID, fallback store, fallback PN, `@lid` literal, grup, device suffix, fallback lastMessages, throw tanpa pesan, pin=false).

Regression Gate Fase 1: `node --check` PASS, diff sesuai, tanpa `OP.REMOVE`.

### FASE 2 — Build image `waha-pin:2026.11.1-lid` + verifikasi statis
- 2.1 `docker build -f Dockerfile.overlay -t waha-pin:2026.11.1-lid .` (base digest resmi tetap).
- 2.2 Guard v3: image baru PASS, image lama FAIL (kontrol dua arah).
- 2.3 Verifikasi route metadata endpoint (`:chatId/pin`, `:chatId/unpin`) dari image baru.
- 2.4 Jalankan `verify-pin-lid-contract.js` via `docker run --rm` → semua PASS.
- 2.5 Grep isi image: helper + targetJid ada, tanpa `OP.REMOVE`.

Regression Gate Fase 2: guard 2 arah PASS, endpoint PASS, contract smoke PASS. Gagal → jangan swap.

### FASE 3 — Swap container lokal (tanpa scan QR)
- 3.1 Rekam env/non-secret config container aktif (nama env, binds, cmd) — pastikan `WAHA_NOWEB_WA_VERSION=auto-web` & bind `waha_sessions:/app/.sessions`.
- 3.2 Stop + rename `clinic-waha` ke anchor `clinic-waha-2026.11.1-standard-<ts>`; jalankan `clinic-waha` baru dengan image `$IMG_NEW`, env persis sama (satu-satunya beda = image).
- 3.3 Verifikasi `/api/version` 200, sesi `default` `WORKING` ≤3 menit tanpa QR, log forbidden kosong, hanya satu container aktif; anchor Exited.
  Gagal → rollback R1 (rename balik + start anchor).

### FASE 4 — Uji live API WAHA (pin/unpin dua arah di HP)
Aturan: satu chat uji saja; 1 mutasi → cek HTTP/log/versi/sesi → user cek HP → jeda ≥180 detik → scan forbidden; tanpa OP.REMOVE; max 3 pin.
- 4.1 M1 PIN via `@c.us` (format aplikasi): 201, log `targetJid=65154721022180@lid pin=true`, versi +1, HP ter-pin, sesi WORKING, 0 pola terlarang.
- 4.2 M2 UNPIN via `@c.us`: 201, target LID, versi +1, HP lepas pin, jeda ≥180 dtk.
- 4.3 M3 PIN via `@s.whatsapp.net`: 201, target LID, versi +1, HP ter-pin.
- 4.4 M4 UNPIN via `@lid`: 201, target LID, versi +1, HP lepas.
- 4.5 M5 UNPIN ulang saat sudah lepas (idempotensi `@c.us`): 201, target LID, HP tetap lepas.
- 4.6 Negatif aman: chat tanpa pesan (`6200000000000@s.whatsapp.net`) → 4xx (bukan 201), tidak ada mutasi.
- 4.7 Catat: tidak ada DM non-LID live; fallback non-LID diuji statis Fase 2.4.
- 4.8 Observasi akhir ≥10 menit: log forbidden kosong, sesi WORKING, HP tidak ter-pin.

Regression Gate Fase 4: M1–M5 lulus, 0 pola terlarang, tanpa `OP.REMOVE`/`device_removed`.

### FASE 5 — Uji integrasi aplikasi/dashboard (flag ON)
- 5.1 Cari conversation ID untuk 0925 via API admin; catat `isPinned` awal (false).
- 5.2 Nyalakan flag tenant `sync_pin_to_whatsapp=true`.
- 5.3 PATCH pin `{"isPinned":true}` → 200, `wahaSync:"ok"`, log app `[WAHA PIN] pinChat(true) berhasil`, log WAHA target LID, HP ter-pin.
- 5.4 PATCH unpin `{"isPinned":false}` → 200, `wahaSync:"ok"`, log app `[WAHA PIN] pinChat(false) berhasil`, log WAHA target LID, HP lepas pin.
- 5.5 Kembalikan flag sesuai keputusan user (default aman: false).

### FASE 6 — Test repo, dokumentasi, regression gate
- 6.1 Perluas `tests/unit/waha-pin-protocol-contract.test.ts` (format `@c.us`, `@lid`, error HTTP).
- 6.2 Perluas `tests/unit/whatsapp-pin-sync.test.ts` (`@lid` apa adanya, `@c.us` apa adanya, flag OFF).
- 6.3 Update `docs/KNOWN_ISSUES.md` #387: root cause LID, bukti, perbaikan overlay, image, guard v3, residu entri PN lama, future risk archive/unread belum LID-aware, deploy freeze.
- 6.4 Update `docs/FEATURE_INVENTORY.md` (baris 176 & 321).
- 6.5 Tambah `CHANGELOG.md` entri 2026-12-15 LID fix (belum deploy).
- 6.6 Update `C:\Users\User\Documents\waha-pin\SWITCH-WAHA.md` (image `waha-pin:2026.11.1-lid`, guard v3, rollback anchor).
- 6.7 Update `plans/2026-12-15-waha-pin-upgrade-2026.11.1.md` (catat temuan F.11 + link plan ini).
- 6.8 Regression gate repo: `npm run typecheck`, `npm run build`, `npm run check:reuse`, `npm run check:architecture`, `npm run check:silent-catch`, vitest pin terkait; bila mungkin `npm test` penuh (bandingkan failure pre-existing).
- 6.9 Guard v3 final PASS.

### FASE 7 — Penutupan & laporan
- 7.1 Cek akhir container/sesi/log/flag/HP.
- 7.2 Simpan plan final + bukti centang.
- 7.3 Laporan Bahasa Indonesia sederhana + minta keputusan pencabutan deploy freeze. Tanpa push/deploy.

## 4. Risiko & Rollback (ringkas)
- R1 `device_removed`/`stream:error`/`failed to decode patch` → STOP semua mutasi, simpan log, matikan flag, rollback container ke anchor image lama, laporkan.
- R2 Resolver salah → M1 wajib log `targetJid=65154721022180@lid`; bila PN → STOP & rollback.
- R3 API Baileys beda dari asumsi → Fase 0 STOP, revisi plan.
- R4 `lastMessages` kosong → fallback lookup target → jid asli; chat tanpa pesan tetap throw (kontrak lama).
- R5 Entri PN lama tetap ada → dicatat residu di KNOWN_ISSUES.
- R6 Dua container volume sama → stop+rename dulu, verifikasi hanya 1 aktif.
- R7 Flag nyala tak sengaja → dimatikan di Fase 0.7, baru ON di Fase 5.
- R11 Uji live → 1 mutasi per langkah, jeda ≥180 dtk, observasi akhir ≥10 menit.

Rollback cepat:
- Feature off: `PATCH /api/admin/whatsapp-provider {"sync_pin_to_whatsapp":false}`.
- Container: `docker stop clinic-waha; docker rm clinic-waha; docker rename clinic-waha-2026.11.1-standard-<ts> clinic-waha; docker start clinic-waha`.

## 5. Pertanyaan untuk User
1. Setujui eksekusi Fase 0–7 (termasuk swap container lokal dan uji mutasi App State)? — **Disetujui user ("detuju"/setuju).**
2. Flag `sync_pin_to_whatsapp` setelah uji: `false` (default aman) atau `true`? — **Default aman `false`; sudah OFF (API + DB `default-tenant|f`).**
3. Ritme uji live: 5 mutasi berurutan dengan jeda ≥180 dtk + observasi 10 menit — setuju atau dipersingkat/diperpanjang? — **Disetujui; dijalankan dengan jeda ≥180 dtk.**
4. `lastMessages`: tetap fetch + throw `NoLastMessageInChatException` untuk chat tanpa pesan (kontrak lama) — setuju? — **Disetujui & diuji (HTTP 422).**
5. Residu entri `pin_v1` PN lama dicatat (tidak dihapus) — setuju? — **Disetujui; dicatat di KNOWN_ISSUES #387.**

## 6. Hasil Eksekusi (Fase 7.2 — bukti centang)

Semua bukti di `C:\Users\User\Documents\waha-pin\logs\`.

- [x] **Fase 0** — Verifikasi read-only: image aktif `waha-pin:2026.11.1-standard`, sesi WORKING, flag ON→OFF, disk 12,12 GB, backup `waha_sessions_pre_lid_20261215_124646.tar.gz` (281790 B). H1–H5 terbukti (chatModify→index jid; pin branch tanpa lastMessages; getLIDForPN; resolveContactLid; store.findLidByPN). Encoding LID op=SET. `regular_low` versi 8. Baseline `typecheck` exit 0; vitest pin 17/17 PASS. Bukti `F13-*.txt`.
- [x] **Fase 1** — Overlay diedit (dikerjakan `executor-fallback` setelah executor utama berhenti tanpa laporan): `resolvePinTargetJid` + `chatsPutPin` target LID. Koreksi urutan `@c.us` → `@s.whatsapp.net` sebelum cek `isPnUser` (temuan uji Fase 2). Guard v3 + `verify-pin-lid-contract.js` dibuat. `node --check` exit 0, 0 `OP.REMOVE`, 0 `require` baru.
- [x] **Fase 2** — Build `waha-pin:2026.11.1-lid` (base digest resmi tetap). Guard v3 image baru PASS exit 0; image lama FAIL exit 1 (control negatif). Endpoint verify ALL PASS. LID contract smoke 11/11 PASS. 0 `OP.REMOVE`, SYNTAX_OK.
- [x] **Fase 3** — Swap container `clinic-waha` → image `waha-pin:2026.11.1-lid`; anchor rollback baru `clinic-waha-2026.11.1-standard-20261215_125855`; `/api/version` 2026.11.1; sesi `default` WORKING ±25 dtk tanpa QR; log forbidden kosong; hanya satu container aktif.
- [x] **Fase 4** — Uji live via WAHA API (tiap mutasi jeda ≥180 dtk, konfirmasi visual user tiap langkah):
  - M1 pin `@c.us` → 201, `targetJid=…@lid`, versi 8→9, HP ter-pin ✅
  - M2 unpin `@c.us` → 201, versi 9→10, HP lepas ✅
  - M3 pin `@s.whatsapp.net` → 201, versi 10→11, HP ter-pin ✅
  - M4 unpin `@lid` → 201, versi 11→12, HP lepas ✅
  - M5 unpin ulang `@c.us` (idempoten) → 201, versi 12→13, HP tetap lepas ✅
  - 4.6 negatif chat tanpa pesan → HTTP 422 `NoLastMessageInChatException`, tanpa mutasi App State ✅
  - Sesi WORKING; 0 pola terlarang; observasi 10 menit bersih.
- [x] **Fase 5** — Uji dashboard app (flag ON):
  - PATCH `isPinned:true` → 200 `wahaSync:"ok"`, log app `[WAHA PIN] pinChat(true) berhasil`, log WAHA target LID, versi 13→14, HP ter-pin ✅
  - PATCH `isPinned:false` → 200 `wahaSync:"ok"`, log app `[WAHA PIN] pinChat(false) berhasil`, log WAHA target LID, versi 14→15, HP lepas ✅
  - Flag dikembalikan OFF (API + DB `default-tenant|f`) ✅
- [x] **Fase 6** — Test repo diperluas (`whatsapp-pin-sync.test.ts` 14 tes; `waha-pin-protocol-contract.test.ts` 5 tes; total 5 file pin 38 PASS). Docs diperbarui: `docs/KNOWN_ISSUES.md` #387, `docs/FEATURE_INVENTORY.md`, `CHANGELOG.md`, `SWITCH-WAHA.md`, plan upgrade (F.12). Gate: `typecheck` 0, `build` 0, `check:reuse` 0 (186/0 baru), `check:architecture` 0 (58/0 baru), `check:silent-catch` 0. `npm test` penuh: 8991 lulus / 4 gagal / 28 skipped — 3× `reservation-series-address` + 1× `reuse-gate` timing terbukti pre-existing via revert-and-rerun. Guard v3 final PASS.
- [x] **Fase 7** — Final check: container `clinic-waha` = `waha-pin:2026.11.1-lid` Up; sesi WORKING; flag OFF (API+DB); `regular_low` versi 15; scan forbidden sejak 06:40:50Z = 0; GET /chats chat 0925 `pinned:null`.
- [x] **Review** — `reviewer` (read-only): kesimpulan **LULUS DENGAN CATATAN**, tanpa temuan KRITIS/SEDANG. Catatan minor: update plan (dokumen ini), header status plan upgrade, bukti ID image pasca-rebuild, edge-case minor overlay (device suffix PN/`jid` undefined), typo `ldMapping`→`lidMapping`; semuanya ditindaklanjuti/dicatat, tidak mengubah perilaku fitur.

**Belum dilakukan (sesuai DEPLOY FREEZE #387):** commit/push, deploy live, pencabutan freeze — menunggu pernyataan eksplisit user.
