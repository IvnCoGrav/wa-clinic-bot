# Panduan Operasional & Maintenance Fitur WAHA Label (WhatsApp Business Sync)

Dokumen ini adalah panduan teknis/operasional untuk fitur **Label WhatsApp (WAHA)** di sistem WhatsApp Clinic Bot.

> **Status (2026-12-24, lokal):** sinkronisasi label arah sistem→HP dibuka lewat **satu seam opt-in** (default OFF, per tenant). Mutasi label WAHA bebas tetap dilarang. Rujukan: `docs/KNOWN_ISSUES.md` #412, plan `plans/2026-12-24-label-outbound-lid-aware-plan.md`.

---

## 1. Arsitektur & Mekanisme Kerja (kondisi saat ini)

### 1.1 Inbound (HP/WAHA → sistem) — LID-aware, berbasis ID
1. Webhook WAHA `label.chat.added` / `label.chat.deleted` diproses `src/services/ingress/label-event.service.ts`.
2. Jika `chatId` adalah `@lid`, nomor HP di-resolve lewat `src/services/label-identity.service.ts` dengan urutan: cache in-memory → DB `whatsapp_lid_map` → WAHA `GET /lids/{lid}` (hasil berhasil dipersist). Jika tetap tidak terpetakan: event **DIBUANG** dengan log `[LABEL EVENT] ... DIBUANG (cegah entitas palsu)`.
3. Identitas label **WAJIB lewat mapping ID** (`labels.waha_label_id` → label internal). Tidak ada fallback pencocokan nama saat mapping ID ada/tersedia. Payload tanpa `labelId` hanya memakai jalur kompatibilitas `legacy_name` (degraded) seperlunya.
4. Hasil deterministik dilog: `[LABEL EVENT] OK/IGNORED/DIBUANG/DEGRADED`.

### 1.2 Outbound (sistem → WAHA/HP) — seam opt-in tunggal
1. **Satu-satunya seam mutasi outbound:** `labelSyncService.syncCustomerLabelsToWhatsApp()` (`src/services/label-sync.service.ts`).
2. Seam hanya menulis ke WAHA bila flag tenant `tenants.sync_labels_to_whatsapp = true` (default **OFF**) dan provider aktif bukan WABA. Selain itu mengembalikan `disabled`/`skipped` (tanpa panggilan WAHA).
3. Mapping label memakai **ID WAHA eksplisit** (`labels.waha_label_id`). Label internal tanpa `waha_label_id` → `skipped` (fail-closed, **tanpa fallback nama**, tidak membuat label baru di WAHA).
4. Pemanggil seam (setelah write DB): `src/routes/admin/customers.subroute.ts`, `src/routes/admin/labels.subroute.ts`, `src/routes/admin/livechat.subroute.ts`, `src/services/reservation-lifecycle.service.ts`, `src/services/label-reconciliation.service.ts` (dibatasi **25 sinkronisasi WAHA per run**).
5. Method klien WAHA yang dipakai seam: `applyChatLabelsByWahaIds` (`src/integrations/waha/client.ts`). Method lama `addLabel`/`removeLabel`/`batchUpdateLabels` **DEPRECATED** (tanpa pemanggil aktif; dilarang dipakai ulang).

### 1.3 Overlay WAHA (lokal)
- Image lokal: `waha-pin:2026.11.1-lid-label` (di atas base `devlikeapro/waha:noweb-2026.11.1`).
- Patch overlay: `C:\Users\User\Documents\waha-pin\overlay-2026.11.1\core\engines\noweb\session.noweb.core.js` — helper `resolveLabelTargetJid`; `getChatLabels`/`putLabelsToChat` memakai `targetJid` (LID-aware) untuk akun LID-migrated.
- Guard: `C:\Users\User\Documents\waha-pin\verify-label-lid-contract.js`, `C:\Users\User\Documents\waha-pin\verify-pin-lid-contract.js`, `C:\Users\User\Documents\waha-pin\verify-image-protocol.ps1` (v4).

---

## 2. Mapping Label & Duplikat (penting)

- Identitas label sistem↔WAHA **berbasis ID** (`labels.waha_label_id`), bukan nama.
- Label kanonik "Hold" (hasil verifikasi lokal 2026-12-24): WAHA label id **7** (`name: "Hold"`) dipetakan ke label internal DB `Hold` (`id 61939969-b412-41a7-bf9e-a9d917426995`, `waha_label_id="7"`).
- Residu/duplikat non-kanonik: WAHA label id **1** (`name: "hold"`, huruf kecil) **TIDAK dihapus** (risiko App State) dan **TIDAK dipetakan**. Event inbound dengan `waha_label_id=1` akan diabaikan (`IGNORED`) — ini disengaja. Jangan hapus label WAHA lewat runtime; perubahan mapping hanya via data (`labels.waha_label_id`) / API admin label.
- Jangan buat/menghapus label baru di WAHA dari kode runtime.

---

## 3. Konfigurasi & Cara Mengaktifkan (lokal)

- Flag tenant (default OFF): `tenants.sync_labels_to_whatsapp`.
- API (admin): `GET/PATCH /api/admin/whatsapp-provider` field `sync_labels_to_whatsapp` / `syncLabelsToWhatsApp` (`src/routes/admin/waba.subroute.ts`).
- Toggle UI dashboard: **belum ada** (gunakan PATCH API).
- Flag operasional existing (tetap): `ENABLE_WAHA_HOLD_LABEL`, `ENABLE_LIFECYCLE_LABELS` (default OFF). `WAHA_LABEL_COOLDOWN_MS` dipakai klien untuk cooldown setelah PUT label.

Contoh cek/set flag (jangan echo secret):
```powershell
# GET status (contoh; sesuaikan host/port/key lokal)
Invoke-RestMethod "http://localhost:3000/api/admin/whatsapp-provider" -Headers @{'x-api-key'=$key}
# PATCH nyalakan (hanya untuk uji lokal nomor internal)
Invoke-RestMethod -Method Patch -Uri "http://localhost:3000/api/admin/whatsapp-provider" -Headers @{'x-api-key'=$key} -ContentType 'application/json' -Body '{"sync_labels_to_whatsapp":true}'
```

---

## 4. Troubleshooting / Maintenance

### Cek daftar label WAHA
```powershell
$headers = @{"X-Api-Key"="my_waha_api_key_secret"}
Invoke-RestMethod -Uri "http://localhost:3001/api/default/labels" -Headers $headers | ConvertTo-Json -Depth 10
```

### Cek label pada chat tertentu (LID-aware lewat overlay)
```powershell
Invoke-RestMethod -Uri "http://localhost:3001/api/default/labels/chats/628123456789@c.us" -Headers $headers
```

### Cek mapping internal
- `GET /api/admin/labels` → lihat `waha_label_id` per label internal.
- DB: tabel `whatsapp_lid_map` untuk peta LID↔HP.

### Gejala umum
| Gejala | Arahkan ke | Catatan |
| :--- | :--- | :--- |
| Toggle label di sistem tapi HP tidak berubah | Outbound | Pastikan flag `sync_labels_to_whatsapp=true`, provider bukan WABA, label punya `waha_label_id`, dan lihat log `[WAHA LABEL SYNC]`. |
| Event label HP tidak mengubah DB | Inbound | Cek log `[LABEL EVENT]` (IGNORED = id belum dipetakan / duplikat non-kanonik; DIBUANG = LID tak terpetakan). |
| Label tampil di WAHA tapi bukan di HP | Overlay/identitas | Pastikan image `waha-pin:2026.11.1-lid-label` aktif dan log overlay menunjukkan `targetJid=<...@lid>`. |
| Ada label duplikat nama di WAHA | Mapping ID | Jangan andalkan nama. Tetapkan `waha_label_id` kanonik; biarkan duplikat non-kanonik tak terpetakan (atau putuskan hapus manual terpisah dengan risiko App State). |

---

## 5. Ringkasan File Terkait (path repo nyata)

- `src/services/label-sync.service.ts` — seam outbound opt-in (satu-satunya pemanggil mutasi WAHA label).
- `src/services/label-identity.service.ts` — resolve LID persisten + mapping label by ID.
- `src/services/ingress/label-event.service.ts` — handler inbound label event (LID-aware, log deterministik).
- `src/integrations/waha/client.ts` — klien WAHA (read label objek, `applyChatLabelsByWahaIds`, lookup LID).
- `src/routes/webhook.route.ts` — fallback hold check pakai ID.
- `src/routes/admin/customers.subroute.ts`, `src/routes/admin/labels.subroute.ts`, `src/routes/admin/livechat.subroute.ts` — wiring admin/livechat.
- `src/routes/admin/waba.subroute.ts` — flag tenant `sync_labels_to_whatsapp`.
- `src/services/label-reconciliation.service.ts` — rekonsiliasi (seam opt-in, batas 25/run).
- `src/services/reservation-lifecycle.service.ts` — sinkron label lifecycle via seam.
- `tests/unit/v3/waha-label-ban-invariant.test.ts` — guard anti-mutasi WAHA liar / seam tunggal.
- `C:\Users\User\Documents\waha-pin\overlay-2026.11.1\core\engines\noweb\session.noweb.core.js` — overlay LID-aware.
- `C:\Users\User\Documents\waha-pin\SWITCH-WAHA.md` — prosedur switch/rollback image WAHA.
