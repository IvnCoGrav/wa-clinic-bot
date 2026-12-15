# PLAN — Logging Forensik & Zero Silent Failure

- **Tanggal:** 2026-12-02
- **Revisi:** 2 — keputusan sudah dikunci, siap eksekusi
- **Status:** DISETUJUI (belum ada perubahan kode; eksekusi dimulai dari Fase 0)
- **Sumber audit:** `LOG-001` s.d. `LOG-008` (audit logging forensik, 2026-12-02)
- **Cakupan:** `src/` (backend), `packages/admin-dashboard/src/` (frontend), pipeline log, lifecycle proses, route admin/staff, webhook, queue, cron, tracking.
- **Prinsip:** *fail-soft tetap fail-soft*, tetapi tidak ada kegagalan yang hilang tanpa jejak; log tidak boleh membanjiri disk; respons HTTP yang sudah dipakai client tidak berubah saat logging ditambahkan.

**Keputusan final (2026-12-02):** budget log 10 MB/file & 200 MB total (retensi 60 hari); `unhandledRejection` diperlakukan seperti `uncaughtException` (log + flush + exit 1); WABA boleh fail-closed setelah idempotensi dipastikan; frontend dikerjakan sekarang (paralel setelah Fase 1).

---

## 1. Pendapat Singkat atas Audit & Rencana Sebelumnya

Auditnya sudah benar arahnya. Tiga prioritas yang disebut (penyatuan pipeline, 140 catch 500, silent catch) memang akar masalahnya. Namun rencana 4 fase sebelumnya perlu **empat koreksi** sebelum dieksekusi:

1. **Rotasi/ukuran log belum masuk rencana — ini blocker, bukan nice-to-have.**
   Terverifikasi di repo: `logs/app-2026-09-28.log` = **84,36 MB** dalam satu hari, dan `log-buffer.ts` **tidak punya rotasi berbasis ukuran** (hanya hapus file > 60 hari). Fase 4 berencana menambah logging di ~600 titik. Tanpa cap ukuran + rotasi lebih dulu, insiden 84 MB akan terulang, bahkan bisa memenuhi disk VPS dan menjatuhkan aplikasi. **Rotasi harus Fase 0.**
2. **Jangan mengubah bentuk respons HTTP bersamaan dengan penambahan log.**
   Banyak route mengembalikan `{ success: false, message: err.message }` dan client mungkin bergantung pada bentuk itu. Fase 2 harus **hanya menambah log** dulu (perilaku respons identik), baru fase terpisah menyeragamkan kontrak error.
3. **Angka 670/140 perlu distandarkan dulu.**
   Re-check dengan pola yang lebih ketat menghasilkan **593** blok catch senyap (bukan 670), sedangkan **140** catch `return reply.status(500)` terkonfirmasi. Selisihnya bukan masalah besar, tetapi tanpa *inventory script* yang reproducible, progres tidak bisa diukur. Fase 0 membuat baseline + ratchet.
4. **"140 endpoint" sebaiknya disebut "140 catch site".**
   Satu route bisa punya beberapa catch. Ini penting agar ekspektasi test dan estimasi tidak meleset.

Tambahan yang saya nilai wajib ada (tidak ada di rencana lama):

- **Metrik, bukan hanya teks log.** Log tidak bisa memicu alert dengan andal. Tambahkan counter ke `/api/admin/health`: `logWriteFailures`, `logDropped`, `silentCatchLogged`, `cronFailures`, `trackingFallback`, `redisTransitionErrors`.
- **Fail-closed webhook WABA butuh idempotensi.** Melempar error di production agar Meta retry hanya aman jika `persistInbound` idempoten (unique pada `provider + inboundMessageId`). Verifikasi constraint ini **sebelum** mengubah perilaku; kalau belum ada, tambahkan dulu.
- **Pino adalah sumber utama, bukan `console`.** Monkey-patch `console` sekarang dipakai karena seluruh kode memakai `console.*`, tetapi jangka panjang logger harus satu pintu. Bridge Pino → sink buffer harus lewat `pino.multistream`, bukan `console.error` (menghindari duplikasi dan rekursi).
- **Keputusan produk tracking code (2 → 3 karakter) dipisah** dari plan logging. Jangan campur perubahan perilaku data dengan observabilitas.

---

## 2. Arsitektur Target

```
                 ┌──────────────────────────────┐
 console.* ─────▶│                              │
 Pino (Fastify) ─▶  log-sink.ts (single entry)  │──▶ ring buffer (500, admin UI)
 Prisma events ──▶│  - redaksi secret + PII      │──▶ rotating file logs/app-*.log
 safe-catch ─────▶│  - dedup / rate-limit        │──▶ stdout (docker logs)
 process guards ─▶│  - queue ber-cap + drop cnt  │
                 └──────────────┬───────────────┘
                                │
                    flush 250ms / 100 baris / shutdown / fatal
```

Aturan:

- **Satu fungsi ingest** (`appendLog`). Semua sumber menulis ke sana.
- **Tidak pernah throw.** Kegagalan tulis disk dicatat ke `orig.error` (throttled) + counter, bukan ditelan.
- **Redaksi sebelum tulis**: Bearer, `sk-*`, `password=`, `token=`, cookie, URL DB berpassword, query string sensitif, nomor HP (sudah ada `hashPiiPhone`).
- **Correlation ID** dari AsyncLocalStorage (`context.ts`) + `reqId` Fastify, disertakan di setiap entri file.
- **Backpressure**: queue maksimum 5.000 baris; jika penuh, buang yang tertua dan naikkan `logDropped` (jangan tumbuh tanpa batas).

---

## 3. Fase Eksekusi

### Fase 0 — Guardrail & Baseline (0,5–1 hari) — WAJIB PERTAMA

**Tujuan:** aman untuk menambah log, dan progres bisa diukur.

| # | Tugas | File |
|---|-------|------|
| 0.1 | Rotasi ukuran: `LOG_MAX_FILE_MB` (default 10), `LOG_MAX_TOTAL_MB` (default 200), rollover `app-YYYY-MM-DD.N.log`, cleanup tertua | `src/utils/log-buffer.ts` |
| 0.2 | Cap `writeQueue` (5.000 baris) + `logDropped` counter + flush sinkron darurat `appendFileSync` | `src/utils/log-buffer.ts` |
| 0.3 | Script inventory: hitung catch senyap & catch 500 per file, keluarkan baseline JSON | `scripts/audit/silent-catch-inventory.mjs`, `scripts/audit/silent-catch-baseline.json` |
| 0.4 | Gate CI `check:silent-catch`: gagal jika ada situs baru tanpa anotasi `// safe-catch-ok: alasan` | `package.json`, `.github/workflows/*` |
| 0.5 | Feature flag env: `LOG_SINK_MODE`, `SILENT_CATCH_LOG`, `EXIT_ON_UNHANDLED_REJECTION`, `LOG_OFFLINE_MOCK_ERRORS`; update env contract | `scripts/check-env-contract.mjs` + `.env.example` |
| 0.6 | Test harness log: direktori temp, `NODE_ENV=test` tidak menulis file | `tests/unit/log-buffer.test.ts` |

**Acceptance:**
- Menulis 10.000 baris uji tidak menghasilkan file > `LOG_MAX_FILE_MB`; total direktori ≤ `LOG_MAX_TOTAL_MB`.
- Baseline inventory menghasilkan angka yang sama setiap dijalankan.
- `npm run typecheck` + `check:env-contract` hijau.

---

### Fase 1 — Fondasi Pipeline & Process Lifecycle (2–3 hari) — `LOG-002`, `LOG-003`

| # | Tugas | Detail |
|---|-------|--------|
| 1.1 | `src/utils/log-sink.ts` | `appendLog(level, msg, meta)`, `flushLogSink()`, `flushLogSinkSync()`, `getLogSinkStats()`. Redaksi + PII + dedup fingerprint. |
| 1.2 | Refactor `log-buffer.ts` | `console.*` wrapper memanggil `appendLog`; hapus logika tulis ganda. `capture()` lama dipensiunkan. |
| 1.3 | Bridge Pino | Fastify `logger.stream` = `pino.multistream([stdout, { stream: bufferSink }])`; parse JSON line → `appendLog`. Jangan pakai `console.error` agar tidak dobel. |
| 1.4 | Bridge Prisma | `log: [{ emit: 'event', level: 'error' }, { emit: 'event', level: 'warn' }]` + `prisma.$on('error', ...)`. Guard `typeof prisma.$on === 'function'` untuk test mock. Tag `P2002` + konteks `generateTrackingCode`. |
| 1.5 | Correlation ID | Set ALS di `onRequest`; sertakan `correlationId` di Pino `mixin` dan di file line. `genReqId` memakai header `x-request-id` bila ada. |
| 1.6 | Process guards | `src/lifecycle/process-guards.ts`: `uncaughtException` **dan** `unhandledRejection` → `flushLogSinkSync()` lalu `process.exit(1)`. Sebelum exit, tulis penanda `FATAL` + fingerprint agar restart-loop bisa dideteksi. Didaftarkan di `app.ts` **dan** `worker.ts`, idempoten. Flag rollback: `EXIT_ON_UNHANDLED_REJECTION=false` (default `true`). |
| 1.7 | Flush saat shutdown | Panggil `flushLogSink()` **paling akhir** di `shutdown.ts` setelah log `[SHUTDOWN] Selesai`, dan di force-exit timer sebelum `process.exit(1)`. |
| 1.8 | `safe-catch.ts` | `logBestEffortError(scope, err, meta?)`: rate-limit per fingerprint (3/60s lalu 1/60s), suppressed counter tiap 5 menit, ramah `Database offline` saat test. |

**Acceptance:**
- Error 500 yang dilempar ke `app.setErrorHandler` muncul **tepat satu kali** di stdout, `getLogBuffer()`, dan file.
- Error Prisma muncul di file + buffer, bukan hanya stderr.
- `kill -TERM`: semua entri < 250 ms ikut tertulis.
- Child process `uncaughtException`: baris terakhir di disk memuat pesan fatal + stack, exit code 1.
- Child process `unhandledRejection`: baris `FATAL` tertulis, exit code 1, dan tidak ada rejection yang hilang.
- Token uji `Bearer abc`, `postgres://user:pass@host/db`, `password=rahasia` ter-redaksi.
- Test offline (`Database offline`) tidak membanjiri stdout.

**Rollback:** `LOG_SINK_MODE=console` (kembali ke perilaku lama), `SILENT_CATCH_LOG=off`.

---

### Fase 2 — Tutup 140 Catch HTTP 500 (3–4 hari) — `LOG-001`

**Prinsip: log dulu, ubah kontrak belakangan.**

| # | Tugas | Detail |
|---|-------|--------|
| 2.1 | Helper `logRouteError(request, reply, err, label)` | Menulis ke `request.log.error` + `appendLog` dengan `correlationId`, method, url, label. **Tidak** mengubah `reply.send`. |
| 2.2 | Helper `sendInternalError(request, reply, err, label, shape)` (opsional, setelah 2.1 stabil) | Menjaga bentuk respons existing; di production tidak membocorkan `err.message` mentah. |
| 2.3 | Migrasi batch 1 (paling kritis) | `livechat.subroute.ts` (15), `reservation-*.subroute.ts`, `waba.subroute.ts` (9), `backup*`, `settings-*.subroute.ts` (16). |
| 2.4 | Migrasi batch 2 | `follow-up.subroute.ts` (10), `evaluations.subroute.ts` (7), `google-integration.subroute.ts` (9), `staff-scorecard.subroute.ts` (9), `customers.subroute.ts` (8). |
| 2.5 | Migrasi batch 3 | Sisa 26 file; verifikasi tidak ada catch yang sudah log lewat `fastify.log` (hindari dobel). |
| 2.6 | Test kontrak | Untuk 1 route per area: inject error → status 500, body **sama seperti sebelumnya**, 1 entri log baru. |

**Aturan migrasi:** satu PR per batch; setiap PR wajib menyertakan before/after grep count. Jangan pakai codemod buta — 140 situs terlalu beragam bentuk responsnya.

**Acceptance:** `rg` count catch 500 tanpa log = 0 (kecuali allowlist dengan alasan); tidak ada perubahan snapshot respons; semua entri punya `correlationId`.

**Rollback:** helper hanya menambah log; rollback = revert PR batch, tanpa migrasi data.

---

### Fase 3 — Jalur Kritis (2–3 hari) — `LOG-004`, `LOG-006`, `LOG-007`, `LOG-008`

| # | Temuan | Perubahan |
|---|--------|-----------|
| 3.1 | WABA turn durability **(disetujui fail-closed)** | **Prasyarat:** pastikan `persistInbound` idempoten — unique constraint/upsert pada `(provider, inboundMessageId)`. Jika belum ada, tambahkan constraint + test replay **sebelum** mengubah perilaku. Lalu samakan dengan WAHA: `console.warn` + throw di production, `logBestEffortError` di non-produksi. Uji retry Meta tidak menggandakan turn/pesan. |
| 3.2 | Queue | `claimForProcessing` / `markStatus` gagal → `logBestEffortError('queue.claim', ...)`. Claim gagal tetap diperlakukan "tidak claimable" (jangan ubah alur), tetapi terlihat. |
| 3.3 | Cron | Hapus `try/catch` penelan di `ad-watchdog` agar `createExclusiveCronTask` mencatat `recordCronFailure`; `trackIntervalStaggered` baris 111 → `logBestEffortError`. |
| 3.4 | Redis & gzip | `broadcast-queue.service.ts`, `distributed-kv.ts`: log `err.message` saat transisi sehat→error + cooldown 60 detik. `backup.service.ts`: log error stream gzip + `pipeline.destroy()`. |
| 3.5 | Tracking | P2002 retry: log ringkas `[TRACKING] retry=N resolvedLen=L`; `Keyspace exhausted` → error + alert; fallback memory → `console.error('[TRACKING FALLBACK]', err.message)` + counter. Filter `P2002` yang memang ekspektasi retry, jangan sembunyikan P2002 lain. |
| 3.6 | Reservasi & CAPI | `reservation-core.service.ts` (sync items, notif same-day) dan `capi.service.ts` efek samping → `logBestEffortError` dengan `reservationId`/`eventId`, tanpa token. |

**Acceptance:** simulasi `persistInbound` gagal → non-prod lanjut + warn, prod reject + log; `ad-watchdog` throw → `cron-health` FAILED + `consecutiveFailures=1`; Redis error event → 1 log per transisi, bukan per detik.

---

### Fase 4 — Sapu Bersih Silent Catch Backend (4–6 hari) — `LOG-005`

**Klasifikasi dulu, jangan ganti semua.**

- **Kelas A — wajib log (warn/error):** persistensi DB, network/HTTP, queue, pembayaran, auth, webhook, cron, external API, file I/O penting.
- **Kelas B — log sampled/debug:** cache, telemetry, sinkronisasi non-kritis, parsing opsional yang punya fallback jelas.
- **Kelas C — boleh senyap:** feature detection, `JSON.parse` dengan fallback eksplisit, `new URL()` probe, cleanup. Wajib anotasi `// safe-catch-ok: alasan`.

Langkah:

1. Jalankan inventory Fase 0, kelompokkan per modul.
2. Migrasi per modul dengan urutan volume × risiko: `follow-up-*`, `customer.service`, `capi`, `message`, `live-chat`, `waha-history-sync`, `ad-attribution`, `state-machine`, `v3/*`, `integrations/waha`.
3. Setiap situs Kelas A → `logBestEffortError(scope, err, meta)`.
4. Turunkan baseline ratchet di PR yang sama; CI menolak kenaikan.
5. Ukur volume: target steady-state < 50 baris/menit; jika lebih, naikkan sampling, bukan menghapus log.

**Acceptance:** baseline turun ke 0 untuk Kelas A; tidak ada kenaikan file log > 10 MB/hari di staging; test offline tetap hijau tanpa spam.

---

### Fase 5 — Frontend (2–3 hari, **dikerjakan sekarang**) — `LOG-005` frontend

Dimulai paralel setelah Fase 1 selesai (butuh endpoint `reportClientError` di backend). Tidak menunggu Fase 4.

1. Pasang `window.onerror` + `unhandledrejection` → `reportClientError` (batch, rate-limit, tanpa PII, kirim ke endpoint backend yang dilindungi auth/rate-limit).
2. Migrasikan 20 situs teratas (`StaffToday.tsx`, `useLiveChatReservations.ts`, `CustomerMapTab.tsx`, `CreateReservationModal.tsx`) ke `errorPolicy.ts`.
3. Sisa 193 situs: ratchet bertahap, bukan big-bang.

**Acceptance:** error React yang tidak tertangkap muncul di backend dengan `correlationId` + route asal; tidak ada PII/secret di payload; test offline tidak mengirim request.

---

### Fase 6 — Verifikasi & Rollout (1–2 hari)

1. `npm run typecheck`, `npm run build`, `npm test`, `check:reuse`, `check:architecture`, `check:silent-catch`.
2. Uji beban log: 10.000 error identik → output ≤ threshold + `suppressed` terlihat.
3. Simulasi disk penuh (mock `appendFile` reject) → app tetap hidup, counter naik, tidak ada unhandled rejection.
4. Staging soak 24–48 jam: ukur MB/hari, baris/menit, p95 latency, ukuran direktori.
5. Deploy: worker dulu → app; pantau 1 jam; rollback via env flag tanpa deploy kode.

---

## 4. Matriks Temuan → Fase

| Temuan | RPN | Fase | Catatan |
|--------|-----|------|---------|
| Rotasi/ukuran log (baru) | — | 0 | Blocker; mencegah insiden 84 MB terulang |
| `LOG-001` 140 catch 500 | 640 | 2 | Log dulu, kontrak respons belakangan |
| `LOG-002` process hooks & flush | 450 | 1 | `uncaughtException` wajib exit setelah flush |
| `LOG-003` pipeline terpecah | 448 | 1 | Pino multistream, bukan `console.error` |
| `LOG-005` silent catch | 504 | 4 (+5 FE) | Klasifikasi A/B/C + ratchet |
| `LOG-004` WABA/queue | 288 | 3 | Cek idempotensi sebelum fail-closed |
| `LOG-008` tracking | 270 | 3 | Keputusan panjang kode = produk, terpisah |
| `LOG-007` Redis/gzip | 224 | 3 | Cooldown log per transisi |
| `LOG-006` cron | 192 | 3 | Hapus catch penelan di `ad-watchdog` |

---

## 5. Estimasi & Urutan Waktu

| Fase | Estimasi | Dependensi |
|------|----------|------------|
| 0 | 0,5–1 hari | — |
| 1 | 2–3 hari | Fase 0 |
| 2 | 3–4 hari | Fase 1 |
| 5 (frontend) | 2–3 hari | Fase 1 (paralel dengan Fase 2/3) |
| 3 | 2–3 hari | Fase 1 |
| 4 | 4–6 hari | Fase 2 & 3 |
| 6 | 1–2 hari | Semua |

**Jalur kritis:** 0 → 1 → 2 → 3 → 4 → 6 = **±13–19 hari-kerja**. Fase 5 berjalan paralel sehingga tidak menambah jalur kritis.

**Milestone deploy (masing-masing bisa rollback sendiri):**

1. **M1 (Fase 0+1):** pipeline aman + rotasi + process guards. Deploy worker → app.
2. **M2 (Fase 2):** 140 catch 500 tercatat. Per batch area.
3. **M3 (Fase 3):** jalur kritis WABA/queue/cron/tracking.
4. **M4 (Fase 4):** silent catch backend + ratchet CI.
5. **M5 (Fase 5):** frontend error reporting, dirilis bersama M2/M3 bila siap.

Setiap milestone wajib melewati Definition of Done di bagian 7 sebelum lanjut.

---

## 6. Risiko & Mitigasi

| Risiko | Mitigasi |
|--------|----------|
| Log flood setelah Fase 4 | Cap queue, rate-limit fingerprint, sampling, budget MB/hari, soak test |
| Disk penuh | Rotasi + total cap + counter + alert health |
| Respons API berubah | Fase 2 hanya menambah log; test kontrak per area |
| Duplikasi log Pino + console | Satu pintu `appendLog`; test "tepat 1 entri" |
| Rekursi saat logger gagal | `appendLog` tidak pernah throw; error tulis ke `orig.error` throttled |
| Webhook retry menggandakan pesan | Verifikasi unique constraint + uji idempotensi sebelum fail-closed |
| Test offline rusak | `logBestEffortError` mengenali mock `Database offline`; `NODE_ENV=test` tidak menulis file |
| Exit pada setiap `unhandledRejection` memicu restart loop | Fingerprint + counter `fatalRestarts`; backoff restart container; rollback `EXIT_ON_UNHANDLED_REJECTION=false` |
| Frontend mengirim data sensitif | Payload hanya `message`, `stack` ter-truncate, route, versi build; scrubbing PII di server; rate-limit per IP/sesi |
| Secret/PII bocor | Redaksi pola + test token/password/URL DB/HP |

---

## 7. Definition of Done (Global)

- Setiap respons 500 memiliki minimal satu entri log dengan `correlationId`, tanpa stack/message sensitif di body produksi.
- Error Prisma dan error Fastify muncul di `logs/app-*.log` dan panel Debug Admin.
- Tidak ada kehilangan log saat SIGTERM; fatal error tercatat sebelum exit.
- `unhandledRejection` & `uncaughtException` menghasilkan satu baris `FATAL` + flush + exit code 1.
- Direktori `logs/` tidak pernah melebihi budget; tidak ada file harian > 10 MB.
- `check:silent-catch` hijau dan baseline hanya bisa turun.
- Error frontend yang tidak tertangkap tercatat di backend dengan route asal dan tanpa PII.
- Health endpoint mengekspos counter log & cron.
- Tidak ada regresi pada `npm test`.

---

## 8. Keputusan Final (Terkunci 2026-12-02)

| # | Keputusan | Konsekuensi implementasi |
|---|-----------|--------------------------|
| 1 | Budget log: **10 MB/file, 200 MB total, retensi 60 hari** | Rotasi berbasis ukuran + cleanup tertua + alert `logWriteFailures`/`logDropped`. |
| 2 | **`unhandledRejection` → log + flush + exit(1)**, sama seperti `uncaughtException` | Semua rejection tercatat sebagai `FATAL` sebelum proses keluar; flag `EXIT_ON_UNHANDLED_REJECTION=false` hanya untuk rollback darurat. Restart-loop dideteksi lewat fingerprint + counter health. |
| 3 | **WABA fail-closed disetujui** | Wajib verifikasi unique/upsert `(provider, inboundMessageId)` lebih dulu; retry Meta harus idempoten. |
| 4 | **Frontend dikerjakan sekarang** | Fase 5 dimulai paralel setelah Fase 1; endpoint `reportClientError` masuk Fase 1/2. |

Tidak ada keputusan terbuka. Perubahan atas salah satu poin di atas harus lewat revisi plan ini.

---

## 9. Rencana PR (Kecil, Bisa Di-Review Terpisah)

| PR | Isi | Fase | Perkiraan LOC |
|----|-----|------|---------------|
| PR-0.1 | Rotasi ukuran + cap queue + `flushLogSinkSync` + test | 0 | ~200 |
| PR-0.2 | Inventory script + baseline + gate CI + env flags + env contract | 0 | ~250 |
| PR-1.1 | `log-sink.ts` + redaksi secret/PII + test | 1 | ~300 |
| PR-1.2 | Bridge Pino (`multistream`) + correlationId | 1 | ~150 |
| PR-1.3 | Bridge Prisma event + filter P2002 retry | 1 | ~120 |
| PR-1.4 | Process guards + flush shutdown/force-exit | 1 | ~150 |
| PR-1.5 | `safe-catch.ts` + rate-limit + test | 1 | ~180 |
| PR-1.6 | Endpoint `reportClientError` (backend) | 1/5 | ~150 |
| PR-2.1…2.3 | Migrasi 140 catch 500 per batch area | 2 | ~400/batch |
| PR-3.1…3.6 | WABA, queue, cron, Redis, tracking, reservasi/CAPI | 3 | ~150/PR |
| PR-4.x | Silent catch per modul + turunkan baseline | 4 | ~300/PR |
| PR-5.1 | FE global error reporter + `errorPolicy` wiring | 5 | ~200 |
| PR-5.2 | Migrasi 20 situs FE teratas | 5 | ~250 |
| PR-6.1 | Soak test + runbook + dashboard health | 6 | ~100 |

Aturan: satu PR tidak mencampur perubahan perilaku dengan refactor; setiap PR menyertakan angka before/after (`rg` count atau baseline) dan test yang relevan.

---

## 10. Langkah Pertama (Fase 0, PR-0.1)

- Rotasi `LOG_MAX_FILE_MB=10` / `LOG_MAX_TOTAL_MB=200`, rollover `app-YYYY-MM-DD.N.log`, cleanup tertua.
- Cap `writeQueue` 5.000 baris + `logDropped` + `flushLogSinkSync()`.
- Test `tests/unit/log-buffer.test.ts`: rotasi, total cap, drop counter, flush saat exit, redaksi.
- Tidak menyentuh route/service apa pun.

Setelah PR-0.1 hijau dan ter-deploy, lanjut PR-0.2 (inventory + gate CI), lalu Fase 1.
