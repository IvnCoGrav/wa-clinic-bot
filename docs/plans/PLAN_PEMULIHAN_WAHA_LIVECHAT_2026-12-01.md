# Plan Pemulihan WAHA & Sinkronisasi LiveChat — Insiden 2026-12-01

- **Status:** Fase 1 sudah dieksekusi (restart sesi). Fase 2 menunggu verifikasi pesan uji. Fase 3–6 belum dieksekusi.
- **Pemilik keputusan:** Owner klinik (semua aksi yang menyentuh WAHA wajib 2-step verification + warning eksplisit).
- **Dasar aturan:** `AGENTS.md` (Investigation Gate, Human-in-the-Loop, SaaS-readiness, anti make-up), `docs/KNOWN_ISSUES.md` #382, skill `waha-testing-safety`, `server-access`.

## 1. Konteks & bukti (read-only)

| Waktu WIB | Bukti | Fakta |
|---|---|---|
| 07:18:15 | `logs/emergency_alerts.log` | `WAHA_DISCONNECTED`, antrean outbound di-pause |
| 07:22:45 | alert | `WAHA_SESSION_STUCK_STARTING` (5 menit), alert menunjuk client-fingerprint rejection / versi NOWEB usang |
| 07:50:34 | alert | Kirim pesan admin gagal (`sendText timeout 10000ms`) |
| 08:02:42 | `docker ps` | Container WAHA di-recreate (log lama hilang) |
| 08:03:15 | alert | Sesi reconnect, antrean jalan |
| 13:23:54 | DB `messages` | Pesan masuk terakhir ("Okee") |
| 14:10–18:26 | log WAHA | 10 pesan dari 2 pelanggan asli gagal didekripsi (`Bad MAC` / `No matching sessions found`) → tidak pernah masuk DB |
| 19:16 & 20:04 | log WAHA | `Stream Errored (ack)` → `connection closed` → reconnect (berulang ±tiap jam) |
| 20:04 | git + docker | App/worker redeploy fix #383 (`0ec2b2c1`) |
| 20:16 | WAHA API | `WAHA_NOWEB_WA_VERSION=2.3000.1056616254` + `WAHA_NOWEB_WA_VERSION_FORCE=true` |
| 20:16 | WAHA API | Sesi `WORKING`, `presence=offline`, `store.fullSync=true` (env `FULL_SYNC=false`) |
| 20:16 | aksi | **Fase 1:** `POST /api/sessions/default/restart` → `WORKING` ±10 detik, tanpa QR |
| 20:17 | DB + WAHA | Backfill berhasil: 9 pesan lama (13:51–14:08 WIB) masuk dengan timestamp asli (efek #383) |
| 20:20 | DB + WAHA | Pesan uji nyata (pengirim 0925 → nomor 0526) **masuk di HP klinik tetapi tidak sampai ke WAHA**; tidak ada event `message`/`retry`/`decrypt` setelah 20:17 |
| 20:25 | WAHA | `status=WORKING`, `presence=null`; chat 0925 terakhir hanya outbound 20:07 — **kanal terima live tetap mati** |

**Kesimpulan tambahan:** sesi bisa melakukan history-sync (backfill) dan status `WORKING`, tetapi **tidak menerima pesan live**. Indikasi kuat kunci Signal/socket receive rusak sejak burst `Bad MAC` pukul 13:20 WIB; restart sesi tidak memperbaikinya.

## 1b. Resolusi aktual (2026-12-01 ~20:38–20:53 WIB)

1. Restart sesi (20:16) **tidak** menyembuhkan inbound (hanya memicu backfill 9 pesan lama).
2. Recreate container + `FORCE=false` (20:37) juga **tidak** menyembuhkan inbound.
3. **Re-pair (logout + scan QR) oleh owner (20:38)** → inbound langsung normal. Ini membuktikan akar masalah ada di **identitas/kunci perangkat WAHA yang korup**, bukan di app/DB.
4. WAHA history sync berjalan (14 chunk, 20:43–20:44).
5. `sync-full` dijalankan (20:50) untuk impor WAHA → DB: 961 chat, berjalan di background, idempoten, timestamp asli.
6. Bukti pemulihan data: pesan 628999098527 20:40:35, 6287733168777 20:39:44, dan Bunda Meta 19:37/19:55 sudah masuk DB.
7. Perubahan server: `.env` `WAHA_NOWEB_WA_VERSION_FORCE=false` (backup `.env.bak-20261201-203730`), log forensik `logs/waha-forensic-2026-12-01.log`.

**Sisa risiko yang belum ditutup:** tidak ada alarm inbound-silence/decrypt-burst (Fase 4) dan `store.fullSync` sesi masih `true` (Fase 3.2).

## 1c. Audit pasca `sync-full` (2026-12-01 22:20–22:26 WIB)

- **Sync selesai:** 959/961 chat, 371 pesan, 2 chat dilewati. Live inbound normal (308 inbound hari ini, terakhir 22:24).
- **Efek samping 1 — 238 customer LID palsu:** 190 tanpa pesan (aman) + 48 berisi 51 pesan nyata. Akar kode: `waha-history-sync.service.ts:497-505` memakai angka LID sebagai nomor HP bila `getPhoneNumberFromLid()` gagal; customer/conversation dibuat sebelum memastikan ada pesan valid.
- **Tindakan:** 190 customer + 190 conversation kosong dihapus dalam transaksi, dengan backup `_backup_lid_junk_customers_20261201` dan `_backup_lid_junk_conversations_20261201`. 48 LID berisi pesan dipertahankan (tidak ada pemetaan PN, isi nyata).
- **Efek samping 2 — health `false`, drift 110:** selisih hanya 0,0–0,1 menit (beberapa detik) antara `last_message_at` dan `MAX(messages.created_at)`; bukan pesan hilang. Health memakai perbandingan harus persis sama.

### Micro-task lanjutan (belum dieksekusi, butuh persetujuan)

1. **LID guard** (`src/services/waha-history-sync.service.ts`, blok 494–517): jika `@lid` dan `getPhoneNumberFromLid()` gagal → `skippedChats++` dan `continue` (jangan pakai digit LID).
2. **No-empty-conversation guard** (blok 517–560): hitung `validMessages` lebih dulu; jika kosong → skip sebelum `getOrCreateCustomer`/`getOrCreateConversation`.
3. **Health tolerance** (`src/routes/admin/livechat.subroute.ts`, query drift): toleransi <60 detik ATAU samakan `last_message_at` dengan `createdAt` pesan terakhir.
4. **Label LID** (opsional, dashboard): tampilkan 48 chat LID sebagai "Kontak LID" agar tidak terlihat seperti nomor rusak.
5. **Test adversarial:** LID tanpa mapping, chat tanpa pesan valid, timestamp provider detik vs milidetik, sync berulang (idempoten).

Bukti mentah disimpan di server: `logs/waha-forensic-2026-12-01.log` (22 MB).

## 2. Tujuan

1. Pesan masuk pelanggan kembali muncul di DB dan LiveChat (kanal masuk sehat).
2. Tidak ada lagi kehilangan pesan senyap (gagal dekripsi / sesi macet) tanpa notifikasi.
3. Urutan, preview, dan unread LiveChat konsisten meski terjadi catch-up/reconnect.
4. Konfigurasi WAHA tidak lagi memaksa versi WhatsApp Web yang ditolak.

**Non-goals:** upgrade WAHA besar tanpa staging; mengubah alur bisnis chatbot; menyentuh label WAHA.

## 3. Ringkasan Fase 1 (sudah dieksekusi)

- Aksi: restart **sesi** (bukan container) via API lokal WAHA di dalam container.
- Hasil: `status=WORKING`, `me=6285794210526@c.us`, `reachoutTimelock=null`, tanpa QR.
- Catatan: `presence` masih `null`; belum ada inbound baru. **Verifikasi wajib dengan pesan uji nyata.**

## 4. FMEA ringkas (prioritas perbaikan)

| ID | Risiko | S | O | D | RPN | Urutan |
|---|---|---|---|---|---|---|
| R-01 | Inbound mati tanpa terdeteksi | 9 | 7 | 9 | 567 | 1 |
| R-02 | Tidak ada alarm inbound silence / decrypt | 7 | 8 | 9 | 504 | 2 |
| R-03 | `FORCE=true` versi WA Web lama | 8 | 7 | 8 | 448 | 3 |
| R-04 | Drift timestamp/urutan catch-up | 6 | 8 | 4 | 192 | 4 (sudah difix #383) |
| R-05 | Log WAHA hilang saat recreate | 5 | 6 | 9 | 270 | 5 |
| R-06 | `fullSync` env vs sesi tidak sinkron | 5 | 7 | 6 | 210 | 6 |

## 5. Fase 2 — Verifikasi & pemulihan pesan (P0, sekarang)

**2.1 Uji inbound nyata (manual, aman)**
- Kirim 1 pesan teks dari HP pribadi ke nomor klinik. Jangan kirim berulang <5 detik (skill `waha-testing-safety`).
- Kriteria lulus: baris baru di `messages` dengan `direction='INBOUND'` ≤30 detik, muncul di LiveChat, tidak ada `failed to decrypt` baru.
- Query verifikasi:
  ```sql
  SELECT to_char(created_at+interval '7 hours','HH24:MI:SS'), left(content,60)
  FROM messages WHERE direction='INBOUND' AND created_at >= now() - interval '10 minutes'
  ORDER BY created_at DESC;
  ```

**2.2 Jika pesan uji GAGAL**
- Cek `docker compose logs waha --since 10m | grep -iE "decrypt|Bad MAC|stream errored|reconnect"`.
- Jika decrypt masih gagal → Fase 3.2 (reset store sesi) atau Fase 3.3 (upgrade), **bukan** restart berulang.
- Eskalasi ke owner dengan 2-step verification sebelum aksi lanjutan.

**2.3 Rekonsiliasi pesan hilang 13:23–20:16**
- Bandingkan `chats/{id}/messages` WAHA vs `messages` DB untuk chat aktif 24 jam.
- 10 pesan yang gagal dekripsi **tidak dapat dipulihkan dari WAHA** (tidak pernah didekripsi). Catat sebagai kehilangan data + follow-up manual ke pelanggan terkait (`Bunda Meta`, `Bunda Satria&Vina&Adelin`).
- Kriteria lulus: daftar pesan hilang terdokumentasi; tidak ada pesan lain yang belum tersinkron.

**2.4 Regression gate Fase 2**
- Tidak ada `failed to decrypt` baru ≥30 menit.
- `presence` kembali `online` (atau minimal ada bukti `message.any` inbound masuk).

## 6. Fase 3 — Stabilisasi konfigurasi WAHA (P0/P1, butuh 2-step)

**3.1 Matikan paksa versi lama (file: `.env` di server, bukan repo)**
- Ubah `WAHA_NOWEB_WA_VERSION_FORCE=true` → `false`.
- Alasan: `docs/KNOWN_ISSUES.md` #382 dan commit `ff66828c` sudah menetapkan default `false`; `FORCE=true` berisiko downgrade/ditolak.
- Verifikasi: `docker exec wa-clinic-bot-waha-1 printenv WAHA_NOWEB_WA_VERSION_FORCE` → `false`.
- **Belum berlaku sampai WAHA di-recreate** → butuh 2-step verification + warning QR.

**3.2 Selaraskan `fullSync`**
- Sesi berjalan masih `store.fullSync=true` meski env `false`.
- Opsi A (aman): biarkan `true` dan andalkan fix #383 (timestamp/urutan sudah benar).
- Opsi B (hemat RAM): update config sesi via `PUT /api/sessions/default` dengan `noweb.store.fullSync=false`, lalu restart sesi sekali.
- Kriteria lulus: `GET /api/sessions/default` → `store.fullSync` sesuai keputusan; tidak ada drift baru setelah reconnect.

**3.3 (Opsional) Upgrade WAHA ≥ 2026.8.1 + `auto-web`**
- Wajib staging dulu, pin versi, dan siapkan rollback image (`devlikeapro/waha:noweb-2026.7.2`).
- Risiko: QR ulang bila auth tidak kompatibel. Butuh 2-step + jendela sepi.

**Rollback Fase 3:** kembalikan `.env` dari backup, `docker compose up -d --no-deps waha` dengan image lama yang sudah di-pin.

## 7. Fase 4 — Observability & alarm (P1, perubahan kode)

**4.1 Alert inbound silence (tenant-aware)**
- Lokasi: `src/services/waha-monitor.service.ts` (tambahan pengecekan), `src/services/alert.service.ts` (AlertType baru `WAHA_INBOUND_SILENCE`).
- Sumber data: `messages` (MAX `created_at` `INBOUND`) per tenant — bukan hardcode; ambang disimpan di `Tenant.settings.wahaMonitor.inboundSilenceMinutes` (default 30, hanya jam operasional dari `settings.operationalHours`).
- Anti-noise: alert hanya bila sesi `WORKING`, ada aktivitas outbound dalam 60 menit, dan belum pernah alert dalam 60 menit.
- Test adversarial: tenant tanpa inbound historis, akhir pekan, jam tutup, sesi STOPPED (tidak boleh alert silence), clock skew.

**4.2 Alert decrypt-burst**
- Deteksi tidak bisa dari dalam app tanpa membaca log container. Alternatif fondasional: hitung `SELECT count(*) FROM messages WHERE direction='INBOUND'` vs jumlah event `message.any` inbound dari webhook (tambahkan counter di `webhook.route.ts`). Bila selisih > ambang dalam 15 menit → alert.
- Bila tidak layak, minimal 4.1 + alarm `presence` offline.

**4.3 Alert presence offline**
- Jika `status=WORKING` tetapi `presence` `offline`/`null` > 15 menit → alert `WAHA_PRESENCE_OFFLINE`.

**4.4 Registrasi & dokumentasi**
- Perbarui `docs/FEATURE_INVENTORY.md`, `docs/MODULE_INDEX.md`, `scripts/module-registry.json` bila menambah modul.
- Test + `npm run build`, `npm run check:reuse`, `npm run check:architecture`.

## 8. Fase 5 — Integritas data (P1)

1. Jalankan `npx tsx scripts/repair-stale-message-timestamps.ts --dry-run` di server; simpan output.
2. Bila ada drift: `--apply` (transaksional), lalu bandingkan ulang `conversations.last_message_at` vs timestamp asli.
3. Jadwalkan rekonsiliasi mingguan WAHA vs DB (script read-only) untuk mendeteksi pesan hilang lebih dini.
4. Kriteria lulus: 0 selisih >2 menit untuk pesan 7 hari terakhir; laporan rekonsiliasi tersimpan.

## 9. Fase 6 — Runbook operasional (P1)

1. **Sebelum recreate/restart WAHA:** simpan `docker compose logs waha > logs/waha-forensic-<tanggal>.log` dan `docker inspect` ke file.
2. **Batasi restart:** maksimal 1 restart sesi per 24 jam tanpa persetujuan owner (risiko shadow-ban).
3. **Jangan recreate container** untuk memperbaiki sesi; gunakan restart sesi via gateway.
4. Catat setiap insiden + aksi di `docs/KNOWN_ISSUES.md` dan `CHANGELOG.md`.

## 10. Urutan eksekusi & gerbang

| Urutan | Fase | Gate |
|---|---|---|
| 1 | 2.1 uji inbound | pesan muncul di DB + LiveChat |
| 2 | 3.1 FORCE=false | 2-step + warning QR, verifikasi env |
| 3 | 4.1–4.3 alarm | test hijau + build + reuse/architecture |
| 4 | 5 repair/backfill | dry-run direview owner |
| 5 | 3.3 upgrade | staging + rollback plan |

## 11. Risiko & asumsi

- `[ASUMSI]` Penyebab disconnect pagi tidak dapat dibuktikan langsung karena log container hilang; indikasi terkuat adalah `FORCE=true` + versi NOWEB lama (alert 07:22).
- `[ASUMSI]` Restart sesi tidak memerlukan QR (terbukti: status WORKING tanpa QR).
- `[RISIKO]` Perubahan versi WAHA dapat memicu QR ulang dan downtime lebih lama.
- `[RISIKO]` Pesan yang gagal dekripsi tidak dapat dipulihkan; hanya bisa ditindaklanjuti manual.
- `[CELAH]` Log WAHA tidak menyimpan status sesi terstruktur; metrik historis tidak tersedia.
