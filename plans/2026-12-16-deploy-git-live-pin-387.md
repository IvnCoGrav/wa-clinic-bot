# Plan Deploy Aman Bertahap — Fitur #387 (Pin LID + Sinkron Pin Dua Arah Request-Driven) ke Git & Live

Tanggal: 2026-12-16
Status: SELESAI DIEKSEKUSI & DEPLOYED 2026-12-16 — app `a0daa35e010e22f9a646aa7136214904e9a99cc0`, docs `1d68c991fb8d6098644db8e58aa2f7a706016062`, server branch `live/deploy-387-20261216` @ `0d72586ff4a0138baf5a840e330938bf9a1770c5` + Caddy `b79fc66f6d11d004aab1e8762c978b88ee24cd04`, image WAHA `waha-pin:2026.11.1-lid`, sesi WORKING, flag OFF, monitoring ≥31 menit bersih, review LULUS DENGAN CATATAN + docs fix koreksi status pasca-review ini.
Basis bukti: `C:\Users\User\Documents\waha-pin\logs\deploy-investigation\deploy-investigation-{git,live,mechanism}.txt`, `C:\Users\User\Documents\waha-pin\SWITCH-WAHA.md`, `AGENTS.md:119`, `deploy_config.txt:90-95`, migrasi `prisma/migrations/20261214100000_*`, `20261214110000_*`, `20261214131912_*`, `20261215120000_*`.

## Prinsip wajib
- TIDAK memakai `scripts/deploy-live.js` (pull origin master, timpa env model AI, tanpa migrasi/worker) dan TIDAK memakai `scripts/deploy-to-server.js` (`git checkout -- .` menghapus Caddyfile live).
- TIDAK `git push --force`, TIDAK replace tree dengan remote, TIDAK `git reset --hard`/`git checkout -- .` di server.
- TIDAK mencetak/men-commit secret; `.env` hanya dibackup lokal di server (mode 600).
- TIDAK menyentuh WAHA pada Fase 4; WAHA hanya di Fase 5 lewat compose `--no-deps waha` + 2-step + WARNING.
- TIDAK membuat/memakai patch `OP.REMOVE` (dilarang permanen, `SWITCH-WAHA.md:108-119`).
- Semua placeholder `<TS>` = timestamp UTC `YYYYMMDDTHHMMSSZ`; `<DEPLOY_SHA>` = commit final hasil merge yang di-push; `<DEPLOY_BRANCH>` = branch target hasil keputusan D1 (rekomendasi `deploy/2026-11-13-merged`).
- SSH live: `ssh -p 1403 -i "$env:USERPROFILE\.ssh\id_ed25519_klinik" ubuntu@43.173.11.79` (bash; jangan cetak secret).

## Fakta terverifikasi (dasar keputusan)
- Lokal `deploy/2026-11-13-merged` @ `7543182f`, upstream `origin/deploy/2026-11-13-merged` @ `b8e79164`, ahead 2 / behind 32 (investigasi git:47-54,90-92). Merge-base `88c9d87e`; merge 3-arah mempertahankan pin/outage lokal + loyalty remote.
- Working tree lokal: 26 modified + 14 untracked, staged 0 (git:6-45). Overlap 25/26 file dengan 377 file remote (git:155-184).
- Commit lokal `7543182f` (#388 followup pause) juga memuat migrasi pin 1410/1411 + outage 14131912; tidak ada di remote (git:336-339). `13f5339d` duplikat blob plan remote `fc92f31b` (git:338-339).
- Live: SSH `ubuntu@43.173.11.79:1403`, `/opt/wa-clinic-bot`, HEAD `4a7c99fc916079f2663667e454913e2737dbe3e1`, branch `feat/financial-mtd-forecast`, tanpa upstream, commit tidak ada di GitHub (git:332; live:9-42).
- Dirty live: `Caddyfile` (fungsi: `/kala*` → `kala-dashboard:8621`, 2 vhost OpenSEO), `docker-compose.yml` (komentar), `scripts/server-watchdog.sh` (mode 644→755), untracked `capiFallbackLandingDomain'` (0 B), `metaPurchasePolicy'` (12 B) (live:10-15,148-243).
- WAHA live: resmi `devlikeapro/waha:noweb-2026.11.1@sha256:64aa714ae0c25441e2e94f2bcc91ad2174656c5598d7861be4052c9fe5b53022` (image id `64aa714ae0c2`), tidak ada image `waha-pin:*` di server (live:126-135,144,198).
- DB live: 143 row `_prisma_migrations` (126 distinct; 17 row lama `finished_at NULL`), terakhir `20261209000000_add_loyalty_program`; belum ada 4 migrasi pin/outage target (live:331-355,505-524).
- `.env` live tidak punya `PIN_*`; punya `WAHA_NOWEB_WA_VERSION=auto-web` (live:260-276). Default kode aman (`.env.example:29-31`).
- `scripts/deploy-prod.sh` kanonis: validasi `.env` + `.env.worker` + contract → build app+worker (dashboard di Dockerfile) → `prisma migrate deploy` one-shot → `up -d --no-deps app worker` → drift → `/health` + `/ready`; tidak git pull, tidak sentuh WAHA/Caddy (mechanism:25-41,52-73; live:541-728).
- 1-step untuk deploy app standar; 2-step + WARNING untuk apa pun yang menyentuh WAHA/Meta (AGENTS.md:119; deploy_config.txt:90-95; mechanism:52-73). 2-step = dua konfirmasi manusia eksplisit di chat, bukan mekanisme kode.

---

## FASE 0 — Gerbang Keputusan & Pencabutan Freeze #387 (tanpa mutasi)
0.1 Sajikan plan + keputusan D1–D10.
0.2 Minta user menulis eksplisit: **"fitur #387 SELESAI, freeze dicabut"** (syarat `SWITCH-WAHA.md:3-7`). Bila tidak diberikan, STOP — jangan jalankan Fase 3–6.
0.3 Catat: branch target (D1), waktu jendela sepi, konfirmator 1-step & 2-step (D8), jawaban D2–D7, D9, D10.
0.4 Pastikan tidak ada perubahan lain yang sedang dikerjakan user di server/lokal.
Acceptance: semua D1–D10 terjawab tertulis; pernyataan freeze tercatat; jendela waktu disepakati; belum ada mutasi.

## FASE 1 — Pengamanan & Backup (read-only ke live app; hanya backup)
### 1.1 Snapshot lokal & fetch ulang
```powershell
cd "C:\Users\User\Documents\chatbot AG"
New-Item -ItemType Directory -Force "C:\Users\User\Documents\waha-pin\backups\pre-deploy-387" | Out-Null
git status --short > "C:\Users\User\Documents\waha-pin\backups\pre-deploy-387\local-status.txt"
git diff > "C:\Users\User\Documents\waha-pin\backups\pre-deploy-387\local-modified.patch"
git fetch origin --prune
git rev-parse HEAD
git rev-parse origin/deploy/2026-11-13-merged
git ls-remote origin refs/heads/deploy/2026-11-13-merged
git branch -f backup/pre-deploy-387-20261216 HEAD
```
Jika `ORIGIN_DEPLOY_SHA != b8e79164...` → remote bergerak: catat commit baru, ulangi audit overlap/konflik sebelum lanjut.

### 1.2 Preflight live read-only
```powershell
ssh -p 1403 -i "$env:USERPROFILE\.ssh\id_ed25519_klinik" ubuntu@43.173.11.79 "cd /opt/wa-clinic-bot && date -u +%FT%TZ && git status --short && git rev-parse HEAD && git branch --show-current && sha256sum Caddyfile docker-compose.yml scripts/server-watchdog.sh && docker compose ps && df -h /opt /var/lib/docker"
```
Harus: HEAD `4a7c99fc...`, dirty sesuai, app+worker healthy, WAHA image `64aa714a...`, disk cukup (>5 GB). Bila beda → STOP.

### 1.3 Backup working tree + git rescue branch/bundle di server, salin ke lokal
```powershell
ssh -p 1403 -i "$env:USERPROFILE\.ssh\id_ed25519_klinik" ubuntu@43.173.11.79 "set -e; cd /opt/wa-clinic-bot; TS=\$(date -u +%Y%m%dT%H%M%SZ); B=backups/deploy-387-\$TS; mkdir -p \"\$B\"; cp -p Caddyfile docker-compose.yml scripts/server-watchdog.sh \"\$B\"/; cp -p \"capiFallbackLandingDomain'\" \"metaPurchasePolicy'\" \"\$B\"/; git diff > \"\$B/live-worktree.patch\"; git status --short > \"\$B/live-status.txt\"; git rev-parse HEAD > \"\$B/live-HEAD.txt\"; git branch -f rescue/live-4a7c99fc-20261216 4a7c99fc; git bundle create \"\$B/live-repo.bundle\" --all; sha256sum \"\$B/Caddyfile\" \"\$B/docker-compose.yml\" \"\$B/scripts/server-watchdog.sh\" \"\$B/capiFallbackLandingDomain'\" \"\$B/metaPurchasePolicy'\" \"\$B/live-worktree.patch\" > \"\$B/SHA256SUMS\"; echo \"\$B\""
```
Catat `<TS>`; salin ke lokal (tanpa `.env`):
```powershell
New-Item -ItemType Directory -Force "C:\Users\User\Documents\waha-pin\backups\live-387-20261216" | Out-Null
scp -P 1403 -i "$env:USERPROFILE\.ssh\id_ed25519_klinik" -r "ubuntu@43.173.11.79:/opt/wa-clinic-bot/backups/deploy-387-<TS>" "C:\Users\User\Documents\waha-pin\backups\live-387-20261216\"
```

### 1.4 Analisis keunikan commit live `4a7c99fc` vs remote `b8e79164`
```powershell
ssh -p 1403 -i "$env:USERPROFILE\.ssh\id_ed25519_klinik" ubuntu@43.173.11.79 "cd /opt/wa-clinic-bot && git fetch origin --prune && echo '---diff stat 4a7c99fc..b8e79164---' && git diff --stat 4a7c99fc b8e79164 && echo '---patch-id---' && git show 4a7c99fc | git patch-id --stable && git show b8e79164 | git patch-id --stable && echo '---diff Caddyfile/compose upstream vs live HEAD---' && git diff --stat 4a7c99fc ${ORIGIN_DEPLOY_SHA} -- Caddyfile docker-compose.yml scripts/server-watchdog.sh"
```
Bila diff kosong / patch-id sama → `4a7c99fc` duplikat; tetap diselamatkan via branch rescue + bundle. Bila ada diff → catat & STOP sementara, susun langkah port ditinjau user.

### 1.5 Backup database live
```powershell
ssh -p 1403 -i "$env:USERPROFILE\.ssh\id_ed25519_klinik" ubuntu@43.173.11.79 "set -e; cd /opt/wa-clinic-bot; B=backups/deploy-387-<TS>; docker compose exec -T postgres sh -c 'pg_dump -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -Fc' > \"\$B/db-pre-deploy-387.dump\"; ls -lh \"\$B/db-pre-deploy-387.dump\"; docker compose exec -T postgres pg_restore --list < \"\$B/db-pre-deploy-387.dump\" | head -5"
```
Sesuaikan nama env postgres dari container (jangan cetak password). Salin dump ke lokal (opsional).

### 1.6 Backup volume sesi WAHA + catat anchor image resmi
```powershell
ssh -p 1403 -i "$env:USERPROFILE\.ssh\id_ed25519_klinik" ubuntu@43.173.11.79 "set -e; cd /opt/wa-clinic-bot; B=backups/deploy-387-<TS>; docker compose exec -T waha tar czf - -C /app/.sessions . > \"\$B/waha_sessions-pre-overlay-\$(date -u +%Y%m%dT%H%M%SZ).tar.gz\"; ls -lh \"\$B\"/waha_sessions-*.tar.gz; tar tzf \"\$B\"/waha_sessions-pre-overlay-*.tar.gz | head -10; docker volume ls | grep -i waha; docker inspect wa-clinic-bot-waha-1 --format '{{.Image}} {{.Config.Image}}'; docker image ls --no-trunc devlikeapro/waha; docker image inspect devlikeapro/waha:noweb-2026.11.1 --format '{{.Id}} {{.RepoDigests}}' 2>&1 || true"
```
Fallback bila tar tidak ada di container WAHA: `docker run --rm -v <nama_volume_waha>:/data:ro -v "$PWD/$B":/backup node:20-slim@sha256:2cf067cfed83d5ea958367df9f966191a942351a2df77d6f0193e162b5febfc0 tar czf /backup/waha_sessions-pre-overlay.tar.gz -C /data .`
Catat anchor: image id `64aa714ae0c2…` & digest `sha256:64aa714a...`.

### 1.7 Putuskan file sisa live (D9)
```powershell
ssh -p 1403 -i "$env:USERPROFILE\.ssh\id_ed25519_klinik" ubuntu@43.173.11.79 "cd /opt/wa-clinic-bot && B=backups/deploy-387-<TS> && mv -n \"capiFallbackLandingDomain'\" \"metaPurchasePolicy'\" \"\$B/\" && git restore -- docker-compose.yml scripts/server-watchdog.sh && git status --short"
```
`Caddyfile` TIDAK disentuh.

### 1.8 Regression gate Fase 1
- [ ] Backup Caddyfile, compose, watchdog, 2 untracked ada lokal & server; `SHA256SUMS` cocok.
- [ ] `live-repo.bundle` nonzero; `rescue/live-4a7c99fc-20261216` ada.
- [ ] DB dump nonzero & `pg_restore --list` terbaca.
- [ ] tar volume sesi nonzero & `tar tzf` terbaca.
- [ ] HEAD live masih `4a7c99fc…`, container status tidak berubah.
- [ ] Hasil analisis 1.4 tercatat.

## FASE 2 — Git Lokal: Commit #387 & Merge Remote (lokal saja)
### 2.1 Commit #387 (tanpa `.env`)
- Commit backend: `.env.example`, `prisma/schema.prisma`, migrasi `20261215120000_*`, `src/domain/pin-state.ts`, `src/services/pin-sync.service.ts`, `src/integrations/waha/client.ts`, `src/routes/admin/livechat-pin.route.ts`, `src/services/conversation.service.ts`, `src/services/whatsapp-provider.service.ts`, `scripts/module-registry.json`, test pin (konversation-pin-migration, degraded, livechat-pin-whatsapp-sync, whatsapp-pin-sync, conversation-pin-apply, conversation-pin-refresh, livechat-pin-precheck, livechat-pin-refresh-route, pin-precheck-service, pin-state, waha-pin-protocol-contract, waha-pin-targeted-read).
- Commit FE: `packages/admin-dashboard/src/components/settings/WhatsAppProviderPanel.tsx`, `hooks/useLiveChatActiveThread.ts`, `useLiveChatSse.ts`, `useLiveChatThreads.ts`, `pages/tenant/LiveChatMonitor.tsx`, `pages/tenant/Settings.tsx`.
- Commit docs: `CHANGELOG.md`, `docs/FEATURE_INVENTORY.md`, `docs/KNOWN_ISSUES.md`, `docs/MODULE_INDEX.md`, `docs/plans/2026-12-14-waha-pin-chat-module.md`, `plans/2026-12-15-*.md`.
- Commit baseline reuse sementara; nanti regenerate.
- Pastikan `git ls-files .env` kosong.

### 2.2 Baseline test pra-merge
`npm run typecheck`, `npm run build`, `npm test` → simpan ke `waha-pin/backups/pre-deploy-387/*-pra-merge.txt`. Perbaiki bila gagal.

### 2.3 Merge 3-arah remote deploy
```powershell
git fetch origin --prune
git rev-parse origin/deploy/2026-11-13-merged
git switch -c deploy/2026-12-16-pin-387-merge
git merge --no-ff origin/deploy/2026-11-13-merged -m "merge: origin/deploy/2026-11-13-merged (loyalty/livechat/WAHA 2026.11.1) dengan #387 + #388"
```
Resolusi konflik preserve-both:
- docs gabung; schema gabung + `npx prisma validate` + generate; 4 migrasi target + loyalty ada; module-registry union valid; client.ts paginasi remote + method pin; service/route gabung; FE gabung; tests gabung; baseline jangan merge manual; `docker-compose.yml` WAHA `noweb-2026.11.1@sha256:64aa714a...` + `auto-web` (belum overlay).
- Jika kacau: `git merge --abort`, ulangi.

### 2.4 Regenerate baseline reuse resmi
`npm run check:reuse:update`; review diff; `npm run check:reuse`; `npm run check:baseline-ratchet`; commit.

### 2.5 Regression gate penuh pasca-merge
`typecheck`, `build`, dashboard build, `check:reuse`, `check:architecture`, `check:silent-catch`, `check:ui-reuse`, `prisma validate`, `git diff --check`, vitest pin semua, `npm test` penuh (banding baseline pra-merge). Acceptance: semua sukses, tanpa failure baru.

### Rollback Fase 2
`git merge --abort` / kembali ke `backup/pre-deploy-387-20261216`; tidak ada mutasi remote/live.

## FASE 3 — Push ke Git (non-force)
```powershell
git fetch origin --prune
git rev-parse origin/deploy/2026-11-13-merged
git push origin HEAD:refs/heads/deploy/2026-11-13-merged
git ls-remote origin refs/heads/deploy/2026-11-13-merged
```
Non-fast-forward → STOP, jangan force. Opsional D2: push rescue branch `rescue/live-4a7c99fc-20261216`. Catat `<DEPLOY_SHA>`.

## FASE 4 — Deploy Aplikasi ke Live (tanpa WAHA; 1-step verification)
**Gate 1-step:** tampilkan `<DEPLOY_SHA>`, ringkasan gate, bukti backup; minta konfirmasi eksplisit user ("Lanjut deploy app").

### 4.1 Preflight server + fresh backup DB
- Verifikasi HEAD masih `4a7c99fc…`, backup ada; opsional D4 tambah key `PIN_*` di `.env` (backup `.env` dulu mode 600, tanpa cetak); fresh `pg_dump -Fc`.

### 4.2 Siapkan kode di server tanpa kehilangan apa pun
- Commit Caddyfile live sebagai commit rescue lokal server (`git switch -c rescue/live-caddy-20261216 HEAD; git add Caddyfile; git commit`).
- Fetch & checkout target: `git fetch origin --prune; git switch -c live/deploy-387-20261216 <DEPLOY_SHA>; git cherry-pick <CADDY_COMMIT>`; selesaikan konflik Caddyfile preserve-both bila ada; verifikasi sha256 Caddyfile = backup (bila upstream tidak ubah Caddyfile) & ketiga elemen (/kala→kala-dashboard:8621, 2 vhost OpenSEO) ada.
- Bila `4a7c99fc` punya perubahan unik (1.4): port manual dulu.
- Verifikasi compose image WAHA resmi, auto-web, tree clean, `bash -n scripts/deploy-prod.sh`.
- JANGAN pakai script lama; JANGAN `git checkout -- .`.

### 4.3 Tag image lama & jalankan `deploy-prod.sh`
- Tag app/worker `pre-pin-387-20261216`.
- `bash scripts/deploy-prod.sh 2>&1 | tee backups/deploy-387-<TS>/deploy-prod-app-<TS>.log`.
- Error migrasi tak dikenal → STOP; jangan hapus row `_prisma_migrations`.
Rollback app: retag image lama → `docker compose up -d --no-build --no-deps app worker`, verifikasi health.

### 4.4 Verifikasi pasca-deploy app
- Container app/worker healthy; 4 migrasi `finished_at` terisi; kolom pin ada; `sync_pin_to_whatsapp=f`; Caddyfile hash & isi benar; WAHA masih image resmi `64aa714a…` & sesi WORKING; log app bersih; `/health` `/ready`; drift empty; dashboard /admin OK; endpoint pin ada (flag OFF → disabled); tanpa pin chat apa pun.
- **Checkpoint:** laporkan & BERHENTI sebelum Fase 5.

## FASE 5 — Deploy Overlay WAHA `waha-pin:2026.11.1-lid` (2-step + WARNING + staging-first)
Prasyarat: Gate 0 (freeze dicabut) + checkpoint Fase 4 OK + 2-step (dua konfirmasi eksplisit user).
### 5.1 Verifikasi image lokal
- `docker image inspect waha-pin:2026.11.1-lid` (id `99c7157be6bb…`), guard v3 PASS, `verify-pin-lid-contract.js` 11/11; tidak ada `OP.REMOVE`. Bila image hilang: build ulang dari `Dockerfile.overlay` base digest resmi (bukan base lain).
### 5.2 Transfer image ke server & verifikasi
- `docker save | gzip` → `scp` → server `docker load`; cek sha256 & image ID sama; jalankan contract smoke di server; scp `verify-pin-lid-contract.js`.
### 5.3 Staging-first terisolasi (volume kosong baru, tanpa volume live)
- `docker run -d --name waha-pin-staging-<TS> --restart no -v waha_pin_staging_<TS>:/app/.sessions -e WAHA_API_KEY=staging-only-key ... waha-pin:2026.11.1-lid`; cek boot log + `/api/sessions` 200 `[]`; hapus container+volume staging; pastikan WAHA live tak berubah.
### 5.4 Backup fresh sebelum swap & simpan compose lama
- `cp docker-compose.yml backups/.../docker-compose.pre-overlay.yml`; `sha256sum Caddyfile`; tar volume sesi `waha_sessions-pre-swap-<TS>.tar.gz`; cek anchor image resmi `64aa714a…` ada.
### 5.5 Edit compose service WAHA (1 baris image → `waha-pin:2026.11.1-lid`), `docker compose config --quiet`.
### 5.6 2-step verification — WARNING eksplisit & konfirmasi tertulis
Tampilkan WARNING (risiko sesi terputus/perlu QR, riwayat `device_removed`, `OP.REMOVE` dilarang, flag tenant tetap OFF, tanpa uji pin chat pelanggan, rollback anchor resmi + backup volume/compose) dan minta user mengetik konfirmasi eksplisit (mis. "SETUJU SWAP WAHA LIVE"). Tanpa itu STOP.
### 5.7 Swap & pemantauan
- `docker compose up -d --no-deps waha`; cek image container = overlay; sesi `default` `WORKING` tanpa QR ≤5 menit; bila gagal → rollback 5.9.
- Scan log pola terlarang (`failed to decode patch|stream:error|conflict|device_removed|Bad MAC|LTHash`) ≥10 menit → harus 0.
- Cek `/health` `/ready` app, webhook & komunikasi app↔WAHA, Caddyfile utuh; flag `sync_pin_to_whatsapp` tetap OFF; default D6: TIDAK uji pin chat nyata (hanya guard/contract/sesi/log). Bila user memilih uji chat internal yang disetujui eksplisit → sebut chatId, bukan pelanggan/`6285794210526`.
### 5.8 Monitoring pasca-swap 30–60 menit + 24 jam.
### 5.9 Rollback WAHA
- `cp docker-compose.pre-overlay.yml docker-compose.yml; docker compose up -d --no-deps waha`; verifikasi image resmi `64aa714a…` & sesi WORKING.
- Restore volume dari tar hanya dengan izin user & downtime (destruktif; bisa tetap perlu QR).

## FASE 6 — Penutupan & Dokumentasi
- Simpan `DEPLOY-REPORT.md` di backup server & lokal: SHA, branch server, hash Caddyfile, image ID/digest, backup paths, waktu swap, hasil verifikasi, keputusan user.
- Update `CHANGELOG.md`, `docs/KNOWN_ISSUES.md`, `docs/FEATURE_INVENTORY.md`, `docs/MODULE_INDEX.md`; commit & push normal (tanpa force) setelah persetujuan; update `waha-pin/SWITCH-WAHA.md` (freeze dicabut atas pernyataan user, status deploy live, rollback, larangan `OP.REMOVE` tetap).
- Monitoring 24 jam (container, sesi WORKING, log, health/ready, pesan normal); simpan backup & image `pre-pin-387` minimal 7 hari; jangan hapus rescue branch/bundle.
- Laporan akhir ke user; flag `sync_pin_to_whatsapp` tetap OFF (mengaktifkan nanti = keputusan terpisah + uji chat internal).

## Keputusan User (Gate 0)
- D1 Target branch push: rekomendasi `deploy/2026-11-13-merged` (alternatif branch baru).
- D2 Commit live `4a7c99fc`: verifikasi duplikat `b8e79164`; rescue branch + bundle; perlu push rescue branch ke GitHub?
- D3 `13f5339d` (duplikat blob remote) dipertahankan di history; `#388` (`7543182f`, wajib) ikut push — setuju?
- D4 Tambah key `PIN_*` di `.env` live (default: tidak perlu; default kode aman)?
- D5 Staging WAHA: default staging minimal terisolasi di server (volume kosong) + guard lokal; alternatif nomor/sesi uji atau host staging.
- D6 Uji pin live: default TIDAK uji pin chat nyata; bila uji hanya chat internal disetujui eksplisit, dilarang chat pelanggan.
- D7 Permintaan eksplisit pencabutan DEPLOY FREEZE #387 ("fitur #387 SELESAI, freeze dicabut") + jendela jam sepi.
- D8 Konfirmator 2-step WAHA (langkah 1 & 2) + jam swap.
- D9 Setuju relokasi 2 file artefak live ke backup + restore komentar compose/mode watchdog; setuju update/push docs deploy.
- D10 Konfirmasi tidak ada smoke test yang memicu event Meta/Pixel (bila ada → 2-step).

## Ringkasan Rollback per Lapisan
1. Lokal git: `backup/pre-deploy-387-20261216`; `git merge --abort`/revert; tanpa force push.
2. Server git/worktree: `rescue/live-4a7c99fc-20261216`, `rescue/live-worktree-20261216`, `rescue/live-caddy-20261216`, `live-repo.bundle`, salinan Caddyfile/compose/watchdog di `backups/deploy-387-<TS>/`.
3. Database: `db-pre-deploy-387.dump` & `db-pre-deploy-app-*.dump`; migrasi aditif; restore hanya bila kerusakan data & koordinasi.
4. App/worker: image `wa-clinic-bot-app/worker:pre-pin-387-20261216`; `docker compose up -d --no-build --no-deps app worker`.
5. WAHA: `docker-compose.pre-overlay.yml` + image resmi anchor `noweb-2026.11.1@sha256:64aa714a…` + `waha_sessions-pre-swap-*.tar.gz`; `up -d --no-deps waha`; restore volume hanya atas izin user.
