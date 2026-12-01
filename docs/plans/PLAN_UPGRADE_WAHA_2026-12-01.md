# Runbook Upgrade WAHA (2026-12-01)

- **Status:** RENCANA — belum dieksekusi. Upgrade menyentuh WAHA, wajib **2-step verification + warning QR**.
- **Tujuan:** keluar dari pin versi manual (`WAHA_NOWEB_WA_VERSION=2.3000.1056616254` + `FORCE`) menuju `auto-web` di WAHA ≥ 2026.8.1, agar tidak berulang client-fingerprint rejection.
- **Konteks insiden:** `docs/KNOWN_ISSUES.md` #383, `docs/plans/PLAN_PEMULIHAN_WAHA_LIVECHAT_2026-12-01.md`.

## 1. Prasyarat

1. **Staging host** terpisah (bukan produksi) dengan nomor uji tersendiri.
2. Backup volume sesi produksi (read-only aman):
   ```bash
   docker run --rm -v wa-clinic-bot_waha_sessions:/src -v /opt/backups:/backup alpine \
     tar czf /backup/waha_sessions-$(date +%Y%m%d-%H%M).tgz -C /src .
   ```
3. Catat baseline: `docker inspect` WAHA, `logs/waha-forensic-<tanggal>.log`, status sesi, jumlah chat/pesan.
4. Jendela sepi (di luar jam operasional), owner memegang HP nomor klinik untuk scan QR bila diminta.

## 2. Uji di staging

1. Ubah compose staging:
   - image: `devlikeapro/waha:2026.8.1` (pin digest).
   - `WAHA_NOWEB_WA_VERSION=auto-web`
   - `WAHA_NOWEB_WA_VERSION_FORCE=false`
2. `docker compose up -d --no-deps waha` (staging).
3. Scan QR dengan nomor uji; tunggu `WORKING`.
4. Uji selama **≥24 jam**:
   - inbound/outbound normal,
   - tidak ada burst `failed to decrypt` / `Bad MAC`,
   - tidak ada `Stream Errored (ack)` berulang,
   - presence/status stabil.
5. Catat versi WA Web efektif dari `/api/sessions/default`.

**Gate staging:** 24 jam tanpa kehilangan pesan + tanpa reconnect loop. Bila gagal → stop, jangan lanjut produksi.

## 3. Eksekusi produksi (2-step)

1. Warning eksplisit ke owner: downtime 2–5 menit, **risiko QR ulang**, outbound pause.
2. Backup volume sesi (langkah 1.2) + backup `.env`.
3. Ubah `.env` produksi:
   ```
   WAHA_NOWEB_WA_VERSION=auto-web
   WAHA_NOWEB_WA_VERSION_FORCE=false
   ```
4. `docker compose up -d --no-deps waha` (jangan `down`, jangan hapus volume).
5. Pantau 10 menit: status, presence, log decrypt/stream.
6. Uji inbound nyata (1 pesan dari nomor staf) → harus muncul di DB/LiveChat ≤30 detik.
7. Pantau alarm `WAHA_INBOUND_SILENCE` dan `WAHA_SESSION_FAILED` selama 24 jam.

## 4. Rollback

1. Kembalikan image ke `devlikeapro/waha:noweb-2026.7.2` (pin digest lama).
2. Kembalikan `.env` dari backup.
3. `docker compose up -d --no-deps waha`.
4. Bila sesi korup: restore volume dari snapshot, lalu restart sesi (bukan recreate berulang).
5. Bila QR diminta dan gagal: hentikan, eskalasi ke owner.

## 5. Verifikasi pasca-upgrade

- `GET /api/sessions/default` → `WORKING`, `me` benar.
- `sync-health` → `healthy: true`.
- 0 pesan inbound hilang (bandingkan WAHA store vs DB 24 jam).
- Tidak ada alert `WAHA_INBOUND_SILENCE` palsu.
- Catat hasil di `docs/KNOWN_ISSUES.md` dan `CHANGELOG.md`.

## 6. Risiko

| Risiko | Dampak | Mitigasi |
|---|---|---|
| QR ulang wajib | Downtime lebih lama | Owner siaga + jendela sepi |
| Sesi hilang | Perlu pairing ulang | Backup volume sebelum eksekusi |
| Versi WA Web berubah | Perilaku NOWEB berubah | Uji staging 24 jam |
| Meta restriction | Outbound diblokir sementara | Hentikan tes berulang, cek `reachoutTimelock` |
