# Plan: Membuka Sinkronisasi Label WhatsApp Arah Sistem → HP (Opt-in, LID-aware, Lokal Dulu)

Tanggal: 2026-12-24 · Repo: `C:\Users\User\Documents\chatbot AG` (HEAD `141149d9`, tree bersih per `waha-pin\logs\label-test-20261224T035042Z\manifest.json:8-9`) · Overlay: `C:\Users\User\Documents\waha-pin`

## 1. Apa yang terjadi / bukti investigasi

### 1.1 Kondisi sekarang (terverifikasi baca kode)

| Fakta | Bukti |
|---|---|
| Mandat larangan label WAHA berlaku mutlak | `AGENTS.md:69` |
| Guard pemindai `src/` menegakkan larangan (`wahaClient.addLabel/removeLabel`, `.addLabel/.removeLabel/.batchUpdateLabels`, `getChatLabels` hanya di webhook) | `tests/unit/v3/waha-label-ban-invariant.test.ts:51-87` |
| Endpoint admin toggle label hanya menulis DB, tanpa WAHA | `src/routes/admin/customers.subroute.ts:525-585` (`dbOnly: true` di `:570,:578`) |
| Mutasi label WAHA di client ada tetapi DEPRECATED, digate env, tanpa pemanggil aktif | `src/integrations/waha/client.ts:770-861` (`addLabel`), `:867-927` (`removeLabel`), `:937-1024` (`batchUpdateLabels`); gate env `:776-778`, `:871-875`, `:945-946` |
| Client hanya mengembalikan **nama** label chat (ID dibuang) | `src/integrations/waha/client.ts:1047-1050` (`names = chatLabels.map(l => l.name)`) |
| Fallback webhook mencocokkan label **berdasarkan nama** | `src/routes/webhook.route.ts:1457-1458` (`labels.some(l => l.toLowerCase() === 'hold')`) |
| Event label `@lid` hanya resolve via cache in-memory (hilang saat restart) | `src/services/ingress/label-event.service.ts:24-36` → `src/utils/jid.ts:44-80` (alt field tidak ada di payload label, lalu cache) ; `src/integrations/waha/label-cache.ts:24-26,42-54` |
| Resolusi LID→PN tidak persisten di DB | tidak ada model/tabel LID di `prisma/schema.prisma` (grep `lid`/`jid` → 0 match); cache `lidCache` in-memory saja (`label-cache.ts:24`) |
| Event sukses tidak dilog | `label-event.service.ts:17-73` — hanya `console.warn` di `:31-33`, `:71`; tidak ada log sukses |
| Sumber LID deterministik sudah ada di client: `getLidLookupForLid` (WAHA `/lids/{lid}`) & `getLidLookupForPhone` | `src/integrations/waha/client.ts:1156-1171`, `:1139-1154`; endpoint WAHA `C:\Users\User\Documents\waha-pin\waha-2026.11.1\src\api\lids.controller.ts:40-109` |
| **Perangkap**: `getPhoneNumberFromLid` mengembalikan **digit LID** sebagai fallback saat gagal | `src/integrations/waha/client.ts:444` → tidak boleh dipakai untuk mapping baru |
| Pola flag tenant opt-in + seam sudah mapan (`sync_pin_to_whatsapp`) | `prisma/schema.prisma:919-922`, migrasi `prisma/migrations/20261214110000_add_tenant_sync_pin_whatsapp/migration.sql:1-4`, `src/services/whatsapp-provider.service.ts:434-470`, `src/routes/admin/waba.subroute.ts:84,299,319-321,329,369,378` |
| `prisma.label` & tabel `labels` sudah ada, unik per tenant+Nama | `prisma/schema.prisma:1176-1189`; `customer_labels` `:1191-1202`; kolom WAHA-id belum ada |
| Latest migration saat ini `20261223120000_loyalty_slot_unique_index` | `prisma/migrations/` listing |
| `ENABLE_LIFECYCLE_LABELS` & `ENABLE_WAHA_HOLD_LABEL` default OFF di lokal; `ENABLE_WAHA_UNREAD` gate | `webhook.route.ts:1407-1409`, `client.ts:488-489`, `reservation-dispatch-status.subroute.ts:313,337`, `reservation-lifecycle.service.ts:368` |
| Test existing memakai label event dengan `labelId: '6'` + `label.name: 'hold'` dan `prisma` selalu offline | `tests/integration/label-events.test.ts:37-47`; `tests/setup.ts:84-85` (flag label ON), `:119-551` (mock Prisma reject "Database offline") |
| Test existing `f8-label-lid-identity` memakai payload **tanpa** `labelId` dan cache LID | `tests/unit/f8-label-lid-identity.test.ts:12-13,25-58` |
| Test existing route label mengharapkan `data.dbOnly === true` | `tests/integration/admin-customer-label.test.ts:69,151` |
| `docs/SWITCH-WAHA.md` **tidak ada** di repo; panduan switch ada di `C:\Users\User\Documents\waha-pin\SWITCH-WAHA.md`; dokumen label repo = `docs/WAHA_LABEL_GUIDANCE.md` (basi: masih menjelaskan `addLabel` aktif & path `c:/Users/Ivan/...` di `:73-75`) | glob `docs/*WAHA*`, `docs/WAHA_LABEL_GUIDANCE.md:1-75` |
| Nomor Known Issue terakhir = 411 → entri baru = **412** | `docs/KNOWN_ISSUES.md:9469-9474` |

### 1.2 Sisi WAHA (overlay & sumber TS, terverifikasi)

| Fakta | Bukti |
|---|---|
| Overlay aktif `waha-pin:2026.11.1-lid` berisi 3 file dist + Dockerfile dari digest resmi | `waha-pin\overlay-2026.11.1\Dockerfile.overlay:1-4`; `waha-pin\logs\label-test-20261224T035042Z\manifest.json:20-21` |
| Helper pin LID-aware sudah ada di overlay | `waha-pin\overlay-2026.11.1\core\engines\noweb\session.noweb.core.js:1241-1286` (`resolvePinTargetJid`), `:1287-1305` (`chatsPutPin`) |
| `getChatLabels`/`putLabelsToChat` **belum** LID-aware (pakai `jid` hasil hook `toJID`) | same file `:1365-1369` dan `:1370-1383`; TS sumber `waha-2026.11.1\src\core\engines\noweb\session.noweb.core.ts:2021-2041` |
| Hook `wid.chat` hanya mengubah `@c.us`→`@s.whatsapp.net`; `@lid` lewat apa adanya | `waha-2026.11.1\src\modules\waha-wid-jid\WidToJIDPlugin.ts:10-15` (+ stage FIRST `WidEnsureSuffixPlugin.ts:10-14`) |
| Store label `getChatLabels` = exact match `chatId` di `labelAssociations` | `waha-2026.11.1\src\core\engines\noweb\store\NowebPersistentStore.ts:808-813`; index unik `(type, chatId)` `store\schemas.ts:123-127` |
| Event `label.chat.added/deleted` payload = `LabelChatAssociation { labelId, chatId, label }`, **tanpa** PN alternatif | `waha-2026.11.1\src\structures\labels.dto.ts:186-198`; pembentuk payload `session.noweb.core.ts:2055-2065`; emitter `:3259-3293` |
| `getChatLabels` (HTTP) mengembalikan `Label[]` lengkap dengan `id` & `name` | `waha-2026.11.1\src\api\labels.controller.ts:140-164`; DTO `labels.dto.ts:149-172` |
| Guard pin v3 + kontrak pin statis sudah ada sebagai pola untuk guard label | `waha-pin\verify-image-protocol.ps1:1-78`; `waha-pin\verify-pin-lid-contract.js:1-244` |
| **Jebakan operasional**: contoh `docker run` di `SWITCH-WAHA.md:75` mendaftarkan webhook hanya `["message","message.any","session.status"]` — **tanpa** event label. Container aktif menerima event label, jadi env asli harus diambil dari `docker inspect clinic-waha`, bukan disalin dari dokumen | `waha-pin\SWITCH-WAHA.md:60-77`; event label nyata masuk (log app `04:38:03.914Z` `logs/app-2026-12-24.log:1560-1561`, `04:47:13.467Z` `:1769-1770`) |

### 1.3 Koreksi ringan atas klaim prompt

1. Klaim "`docs/SWITCH-WAHA.md` (atau dokumen setara)" → di repo **tidak ada**; setaranya `C:\Users\User\Documents\waha-pin\SWITCH-WAHA.md` + `docs/WAHA_LABEL_GUIDANCE.md` (basi). Plan memperbarui keduanya.
2. Klaim "`webhook.route.ts:113,153-156,1465` handler event label" → terverifikasi; `1465` adalah komentar safety-net, handler sebenarnya `:153-156`.
3. Klaim daftar "`client.ts — method addLabel (~767-861)`" → sebenarnya `770-861` (komentar mulai 766). Dipakai baris persis di plan.
4. Tidak bisa memverifikasi isi `waha-labels.json`/`waha-sessions.json` (file UTF-16 dianggap biner oleh tool baca) → daftar label WAHA (id 1 `hold`, id 7 `Hold`) dianggap **HIPOTESIS terkonfirmasi parsial**; Fase 0 mewajibkan verifikasi via `GET /api/default/labels`.

### 1.4 HIPOTESIS yang wajib diverifikasi Fase 0/3

- **H1** — Apakah `PUT /api/default/labels/chats/<lid>` setelah patch overlay benar-benar menulis `labelAssociationAction` ber-`chatId` LID dan terbaca di HP? (Bukti pendukung: chat `65154721022180@lid` menempel di label 1 & 7 → store memakai LID; `session.noweb.core.ts:2035-2040` meneruskan `jid` ke `sock.addChatLabel/removeChatLabel`). Verifikasi: Fase 4 E2E + inspeksi log overlay `putLabelsToChat: ... targetJid=...`.
- **H2** — Apakah `addChatLabel(jidLid, labelId)` di Baileys meng-encode chatId LID (tidak mengonversi balik ke PN)? Verifikasi Fase 0: `docker run --rm --entrypoint grep -n "addChatLabel" <image>` + baca `chat-utils.js` encoder; bila mengonversi PN → STOP, revisi plan (kemungkinan butuh patch encoder terpisah, di luar scope).
- **H3** — Label kanonik (id 1 vs id 7) yang benar-benar tampil di HP. Verifikasi Fase 5 dengan aksi owner di HP + log `labelId` event.

---

## 2. Akar masalah (lintas lapisan)

1. **Data/DB**: tidak ada tabel pemetaan LID↔PN persisten → inbound `@lid` hanya bergantung cache memori (`label-cache.ts:24`, hilang saat restart) dan payload label tidak membawa PN alternatif (`labels.dto.ts:186-198`). Tidak ada pemetaan ID label internal↔WAHA → identitas label hanya nama.
2. **Kontrak tool/klien**: `getChatLabelsOrNull` membuang `id` (`client.ts:1048`); pemanggil membandingkan **nama** (`webhook.route.ts:1457-1458`, `label-event.service.ts:44-48`) → duplikat `hold`/`Hold` ambigu; event `@lid` tak terpetakan dibuang tanpa jejak sukses (`label-event.service.ts:31-33`).
3. **Kontrak overlay WAHA**: `putLabelsToChat`/`getChatLabels` memakai `jid` hasil hook (`session.noweb.core.ts:2021-2041`) yang untuk akun LID-migrated = PN/`@s.whatsapp.net`, padahal store/HP memakai index LID (pelajaran identik kasus pin #387: `docs/KNOWN_ISSUES.md:75-76`). Akibat: tulis label via PN membuat asosiasi "yatim" di index PN (HTTP 201, HP tidak berubah) dan baca via PN mengembalikan kosong.
4. **State machine/flag**: satu-satunya jalur mutasi label adalah DB (`customers.subroute.ts:561-563`); tidak ada seam outbound opt-in per tenant yang memakai mapping ID, audit, idempotensi, error handling.
5. **Data kotor**: duplikat nama label di WAHA (id 1 `hold` & id 7 `Hold`) membuat "hapus label 7" meninggalkan chat tetap menempel di label 1 (state WAHA≠DB).

---

## 3. Constraint & keputusan yang sudah disetujui (dipakai sebagai syarat)

- **G1**: revisi **sempit** `AGENTS.md:69` — hanya mengizinkan satu seam outbound opt-in (default OFF per tenant); larangan label WAHA bebas tetap.
- **G2**: mapping label internal↔WAHA berbasis **ID** (kolom DB), bukan nama.
- **G3**: uji di **LOKAL** dulu; deploy live di luar scope.
- **G4**: risiko App State (Baileys) diterima **hanya** di nomor internal; tidak ada uji ke pelanggan.
- **G5**: monitor Baileys; tidak upgrade WAHA/Baileys.
- **Zero new runtime dependency**; tidak `prisma generate --no-engine`; tidak `prisma migrate diff --from-migrations` (pakai `--from-url` drift check, `AGENTS.md:22-24`).
- Prinsip: semua keputusan runtime dari **DB/tenant config**, bukan env global baru (env hanya untuk konstanta teknis non-bisnis bila perlu; plan ini **tidak** menambah env baru).

---

## FASE 0 — Verifikasi read-only, backup segar, baseline (blast radius: 0)

**Tujuan:** membuktikan H1–H3 sebelum menyentuh apa pun; menyimpan anchor rollback baru.

**Langkah mikro:**
- 0.1 Snapshot status: `git rev-parse HEAD`, `git status --short` (harus bersih), `docker ps --format "{{.Names}} {{.Image}} {{.Status}}"`.
- 0.2 Verifikasi label WAHA nyata (ganti asumsi):
  ```powershell
  $k=(Get-Content .env|Select-String '^WAHA_API_KEY=').Line.Split('=',2)[1].Trim().Trim('"')
  Invoke-RestMethod "http://localhost:3001/api/default/labels" -Headers @{'X-Api-Key'=$k} | ConvertTo-Json -Depth 6 | Out-File -Encoding utf8 C:\Users\User\Documents\waha-pin\logs\label-plan-f0-labels.json
  ```
  Acceptance: daftar ID+nama+tipe tercatat utf8; bila ≠ (1 hold/7 Hold) → koreksi angka di Fase 5 sebelum lanjut.
- 0.3 Verifikasi sesi & mapping LID:
  ```powershell
  Invoke-RestMethod "http://localhost:3001/api/default/lids/65154721022180@lid" -Headers @{'X-Api-Key'=$k} | ConvertTo-Json
  ```
  Acceptance: `pn` berisi `6288235780925...` (smartphone number) — bukti `/lids/{lid}` layak jadi sumber deterministik.
- 0.4 Verifikasi H2 (API Baileys label di image):
  ```powershell
  docker run --rm --entrypoint sh waha-pin:2026.11.1-lid -c "grep -rn 'addChatLabel' /app/node_modules/baileys/lib | head -5"
  ```
  Acceptance: terlihat implementasi `addChatLabel(jid,label)` memakai `jid` sebagai `chatId`; bila tidak → STOP & revisi.
- 0.5 Ambil env asli container (nama saja, jangan echo secret):
  ```powershell
  docker inspect clinic-waha --format '{{json .Config.Env}}' | ConvertFrom-Json | ForEach-Object { ($_ -split '=')[0] } | Out-File -Encoding utf8 C:\Users\User\Documents\waha-pin\logs\label-plan-f0-env-names.txt
  docker inspect clinic-waha --format '{{json .Config.Env}}' > C:\Users\User\Documents\waha-pin\backups\clinic-waha-env-20261224.json
  ```
  Acceptance: `WAHA_WEBHOOKS` memuat event `label.chat.added` & `label.chat.deleted` (dibaca lokal, jangan commit). Bila tidak → event label tidak akan pernah sampai; catat sebagai blocker terpisah.
- 0.6 Backup segar volume sesi + DB (di luar git):
  ```powershell
  $ts = Get-Date -Format 'yyyyMMddTHHmmssZ'
  docker run --rm -v waha_sessions:/data -v C:\Users\User\Documents\waha-pin\backups:/backup alpine tar czf "/backup/waha_sessions-pre-label-overlay-$ts.tar.gz" -C /data .
  docker exec clinic-postgres pg_dump -U postgres wa_clinic_db | Out-File -Encoding utf8 "C:\Users\User\Documents\waha-pin\backups\wa_clinic_db-pre-label-phase1-$ts.sql"
  ```
  Acceptance: kedua file > 0 byte; catat di `waha-pin\logs\label-plan-f0-backup.txt`.
- 0.7 Baseline repo: `npm run typecheck` exit 0; jalankan test terkait label yang ada:
  `npx vitest run tests/unit/v3/waha-label-ban-invariant.test.ts tests/unit/f8-label-lid-identity.test.ts tests/integration/label-events.test.ts tests/integration/admin-customer-label.test.ts tests/integration/labels-admin.test.ts tests/unit/waha-label-cache.test.ts tests/unit/waha-label-resilience.test.ts`
  Acceptance: semua PASS (catat output ke `waha-pin\logs\label-plan-f0-vitest.txt`).
- 0.8 Pastikan flag lokal tetap: `WAHA_MOCK=false`; `ENABLE_WAHA_HOLD_LABEL=false`; `ENABLE_LIFECYCLE_LABELS=false` (dibaca dari `.env`, jangan ditulis nilainya ke plan).

**Rollback:** tidak ada perubahan (read-only + file backup).
**Regression gate Fase 0:** semua langkah 0.1–0.8 lulus; H1–H3 terjawab atau STOP.

---

## FASE 1 — Skema DB + migrasi (blast radius: sedang; semua kode aman default)

**Tujuan:** fondasi data: flag tenant opt-in, mapping ID label, mapping LID persisten.

### 1.1 `prisma/schema.prisma` — Tenant flag
Setelah `sync_pin_to_whatsapp Boolean @default(false)` (`prisma/schema.prisma:922`), tambahkan:
```prisma
  // Opt-in per tenant (default OFF): sinkron label internal -> WhatsApp via WAHA.
  // Hanya lewat seam labelSyncService; mapping ID di labels.waha_label_id. Lihat KNOWN_ISSUES #412.
  sync_labels_to_whatsapp   Boolean          @default(false)
```

### 1.2 `prisma/schema.prisma` — Label mapping
Di `model Label` (`:1176-1189`), setelah `description String?`:
```prisma
  /// ID label di WAHA (string angka, mis. "7"). Pemetaan identitas label WAHA <-> internal
  /// berbasis ID, BUKAN nama (duplikat nama "hold"/"Hold" di WAHA tidak ambigu).
  waha_label_id String?
```
Dan di blok index:
```prisma
  @@unique([tenant_id, waha_label_id])
```

### 1.3 `prisma/schema.prisma` — tabel LID map (setelah `CustomerLabel`, `:1202`)
```prisma
/// Pemetaan LID WhatsApp <-> nomor HP, persisten per tenant (pengganti cache in-memory).
/// Sumber: "waha_lids" (GET /lids/{lid}), "inbound_payload", "manual".
model WhatsappLidMap {
  id         String   @id @default(uuid())
  tenant_id  String   @default("default-tenant")
  lid        String
  phone      String
  source     String   @default("unknown")
  created_at DateTime @default(now())
  updated_at DateTime @updatedAt

  @@unique([tenant_id, lid])
  @@index([tenant_id, phone])
  @@map("whatsapp_lid_map")
}
```

### 1.4 Migrasi `prisma/migrations/20261224120000_label_sync_lid_aware/migration.sql`
```sql
-- Flag opt-in per tenant: sinkron label internal -> WhatsApp via WAHA (default OFF).
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "sync_labels_to_whatsapp" BOOLEAN NOT NULL DEFAULT false;

-- Pemetaan identitas label internal <-> ID label WAHA (ID, bukan nama).
ALTER TABLE "labels" ADD COLUMN IF NOT EXISTS "waha_label_id" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "labels_tenant_id_waha_label_id_key" ON "labels"("tenant_id", "waha_label_id");

-- Pemetaan LID <-> nomor HP persisten per tenant.
CREATE TABLE IF NOT EXISTS "whatsapp_lid_map" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL DEFAULT 'default-tenant',
  "lid" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "source" TEXT NOT NULL DEFAULT 'unknown',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "whatsapp_lid_map_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_lid_map_tenant_id_lid_key" ON "whatsapp_lid_map"("tenant_id", "lid");
CREATE INDEX IF NOT EXISTS "whatsapp_lid_map_tenant_id_phone_idx" ON "whatsapp_lid_map"("tenant_id", "phone");
```

### 1.5 Terapkan & generate (lokal)
```powershell
npx prisma validate
npx prisma migrate deploy
npx prisma generate            # JANGAN pakai --no-engine
npx prisma migrate diff --from-url "$env:DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --script
```
Acceptance: `validate` OK; `migrate deploy` menerapkan 1 migrasi; `diff` mencetak `-- This is an empty migration.`; `prisma.whatsappLidMap` & `prisma.label.waha_label_id` tersedia di tipe.

### 1.6 `tests/setup.ts` — tambah delegate Prisma baru ke mock offline
Di dalam objek mock (`tests/setup.ts:119-551`), sebelum `$transaction` (`:544`), tambahkan (semua reject "Database offline", konsisten dengan delegate lain):
```ts
      label: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
        delete: vi.fn().mockRejectedValue(new Error('Database offline')),
        deleteMany: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      whatsappLidMap: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
        deleteMany: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
```

**Perintah verifikasi Fase 1:**
```powershell
npm run typecheck
npx prisma validate
npx vitest run tests/integration/admin-customer-label.test.ts tests/integration/labels-admin.test.ts
```
**Acceptance Fase 1:** migrasi terpasang; drift check kosong; `npm run typecheck` exit 0; test yang ada tetap hijau; tidak ada perilaku runtime berubah (flag default OFF, kolom nullable).
**Rollback Fase 1:** `DROP COLUMN` manual tidak diperlukan selama kode belum memakainya; bila perlu, restore dump `wa_clinic_db-pre-label-phase1-<ts>.sql` (lokal).

---

## FASE 2 — Inbound fondasional: identitas LID persisten + pemetaan label berbasis ID + log deterministik

**Tujuan:** hilangkan ketergantungan cache in-memory & pencocokan nama; tambahkan observability.

### 2.1 `src/integrations/waha/label-cache.ts` — cache objek label (ID+nama)
Tambahkan setelah `cache` (`:22-24`):
```ts
interface LabelObject { id: string; name: string; }
const labelObjectsCache = new Map<string, { labels: LabelObject[]; expiresAt: number }>();

export function getCachedLabelObjects(chatId: string): LabelObject[] | null {
  const entry = labelObjectsCache.get(chatId);
  if (!entry || entry.expiresAt < Date.now()) return null;
  return entry.labels;
}
export function setCachedLabelObjects(chatId: string, labels: LabelObject[]): void {
  labelObjectsCache.set(chatId, { labels, expiresAt: Date.now() + CACHE_TTL_MS });
}
```
Dan di `invalidateCachedLabels(chatId)` (`:38-40`) tambahkan `labelObjectsCache.delete(chatId);`; di `clearLabelCache()` (`:57-60`) tambahkan `labelObjectsCache.clear();`.

### 2.2 `src/integrations/waha/client.ts` — method baca berbasis objek
Sisipkan setelah `getChatLabels` (`:1057-1060`; jangan ubah method lama):
```ts
  /**
   * Seperti getChatLabelsOrNull tetapi mempertahankan ID label WAHA.
   * Dipakai jalur identitas label (pemetaan ID, bukan nama).
   */
  public async getChatLabelObjectsOrNull(chatId: string): Promise<Array<{ id: string; name: string }> | null> {
    const targetChatId = await this.resolvePrimaryJid(chatId);
    const cached = getCachedLabelObjects(targetChatId);
    if (cached) return cached;
    if (this.shouldMock) {
      return (this.mockLabels.get(targetChatId) || []).map((name, idx) => ({ id: `mock_${idx}_${name}`, name }));
    }
    try {
      const response = await this.withRetry('getChatLabelObjects', () =>
        axios.get(`${this.baseUrl}/api/${this.session}/labels/chats/${targetChatId}`, {
          headers: this.headers, timeout: this.timeoutMs,
        })
      );
      const raw = response.data?.value || response.data || [];
      const objs = raw
        .map((l: any) => ({ id: String(l?.id ?? ''), name: String(l?.name ?? '') }))
        .filter((o: { id: string; name: string }) => o.id && o.name);
      setCachedLabelObjects(targetChatId, objs);
      return objs;
    } catch (error: any) {
      console.warn(`[WAHA API ERROR] getChatLabelObjectsOrNull failed for ${targetChatId}:`, error?.response?.data || error.message);
      return null;
    }
  }
```
Tambahkan import `getCachedLabelObjects, setCachedLabelObjects` di import blok `./label-cache` (`:6-12`).

### 2.3 Baru: `src/services/label-identity.service.ts`
```ts
import { prisma } from '../db/client';
import { getCachedLidPhone, setCachedLidPhone } from '../integrations/waha/label-cache';
import { getWahaClientForTenant } from '../integrations/whatsapp/factory';
import { isBypassLabelName } from '../utils/contact-policy';

export type LidResolution = { phone: string; source: 'cache' | 'db' | 'waha_lids' };
export type WahaLabelResolution =
  | { status: 'found'; label: { id: string; name: string } }
  | { status: 'unmapped' }
  | { status: 'unavailable' };

export function normalizeLidJid(lid: string): string {
  const digits = String(lid || '').trim().replace(/@.*$/, '').replace(/:\d+$/, '').replace(/\D/g, '');
  return digits ? `${digits}@lid` : '';
}
export function normalizePhoneDigits(phone: string): string {
  return String(phone || '').replace(/@.*$/, '').replace(/\D/g, '');
}

class LabelIdentityService {
  /** Persist pemetaan LID->PN ke DB (best-effort) + cache in-memory. */
  async persistLidMapping(tenantId: string, lid: string, phone: string, source: string): Promise<void> {
    const cleanLid = normalizeLidJid(lid);
    const digits = normalizePhoneDigits(phone);
    if (!cleanLid || digits.length < 8) return;
    setCachedLidPhone(cleanLid, digits);
    try {
      await prisma.whatsappLidMap.upsert({
        where: { tenant_id_lid: { tenant_id: tenantId, lid: cleanLid } },
        update: { phone: digits, source },
        create: { tenant_id: tenantId, lid: cleanLid, phone: digits, source },
      });
    } catch (err: any) {
      console.warn(`[LABEL IDENTITY] gagal persist LID ${cleanLid} -> ${digits}:`, err?.message || err);
    }
  }

  /** Resolve nomor HP dari LID: cache -> DB -> WAHA /lids/{lid} (lalu persist). Null = belum terpetakan. */
  async resolvePhoneForLid(tenantId: string, lid: string): Promise<LidResolution | null> {
    const cleanLid = normalizeLidJid(lid);
    if (!cleanLid) return null;
    const cached = getCachedLidPhone(cleanLid);
    if (cached && cached.length >= 8) return { phone: cached, source: 'cache' };
    try {
      const row = await prisma.whatsappLidMap.findUnique({
        where: { tenant_id_lid: { tenant_id: tenantId, lid: cleanLid } },
        select: { phone: true },
      });
      if (row?.phone && row.phone.length >= 8) {
        setCachedLidPhone(cleanLid, row.phone);
        return { phone: row.phone, source: 'db' };
      }
    } catch (err: any) {
      console.warn(`[LABEL IDENTITY] DB baca lid map gagal (${cleanLid}):`, err?.message || err);
    }
    try {
      const client = await getWahaClientForTenant(tenantId);
      const lookup = await client.getLidLookupForLid(cleanLid);
      if (lookup?.ok && lookup.pn) {
        const digits = normalizePhoneDigits(lookup.pn);
        if (digits.length >= 8) {
          await this.persistLidMapping(tenantId, cleanLid, digits, 'waha_lids');
          return { phone: digits, source: 'waha_lids' };
        }
      }
    } catch (err: any) {
      console.warn(`[LABEL IDENTITY] lookup WAHA /lids gagal (${cleanLid}):`, err?.message || err);
    }
    return null;
  }

  /**
   * Pemetaan ID label WAHA -> label internal (kolom labels.waha_label_id).
   * TIDAK ada fallback pencocokan nama di sini.
   */
  async resolveInternalLabelByWahaId(tenantId: string, wahaLabelId: string): Promise<WahaLabelResolution> {
    const id = String(wahaLabelId || '').trim();
    if (!id) return { status: 'unmapped' };
    try {
      const label = await prisma.label.findFirst({
        where: { tenant_id: tenantId, waha_label_id: id },
        select: { id: true, name: true },
      });
      return label ? { status: 'found', label } : { status: 'unmapped' };
    } catch (err: any) {
      console.warn(`[LABEL IDENTITY] DB baca mapping label gagal (waha_label_id=${id}):`, err?.message || err);
      return { status: 'unavailable' };
    }
  }

  /** Klasifikasi semantik flag dari nama label internal DB (unik per tenant, jadi deterministik). */
  classifyInternalLabelFlags(name: string): { isHold: boolean; isAdmin: boolean } {
    const norm = String(name || '').toLowerCase().replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
    return { isHold: norm === 'hold', isAdmin: isBypassLabelName(name) || norm.includes('admin') };
  }
}

export const labelIdentityService = new LabelIdentityService();
```

### 2.4 `src/services/ingress/label-event.service.ts` — tulis ulang handler (deterministik + log)
Ganti fungsi `handleLabelChatEvent` (`:17-73`) dengan:
```ts
export async function handleLabelChatEvent(event: WahaWebhookEvent, tenantId: string): Promise<void> {
  try {
    const payload: any = event.payload;
    const chatId: string | undefined = payload?.chatId;
    const wahaLabelId: string | undefined = payload?.labelId ?? payload?.label?.id;
    const labelName: string | undefined = payload?.label?.name || payload?.labelName;
    if (!chatId) return;
    if (!wahaLabelId && !labelName) return;

    const jidType = parseJidType(chatId);
    let phone = '';
    let phoneSource = 'chatId_phone';
    if (jidType === 'phone') {
      phone = normalizeWahaJid(chatId);
    } else if (jidType === 'lid') {
      const resolved = await labelIdentityService.resolvePhoneForLid(tenantId, chatId);
      if (!resolved) {
        console.warn(`[LABEL EVENT] JID LID ${chatId} tidak dapat dipetakan ke nomor HP (cache/DB/WAHA) — event "${event.event}" label_id=${wahaLabelId ?? '-'} nama="${labelName ?? '-'}" DIBUANG (cegah entitas palsu).`);
        invalidateCachedLabels(chatId);
        return;
      }
      phone = resolved.phone;
      phoneSource = resolved.source;
    } else {
      invalidateCachedLabels(chatId);
      return;
    }
    if (!phone) return;

    // Identitas label: WAJIB lewat mapping ID. Fallback nama hanya bila payload tak membawa ID
    // (kompatibilitas payload lawas/non-NOWEB) ATAU DB mapping tak tersedia (degraded mode).
    let flagSource: 'id_map' | 'legacy_name' = 'id_map';
    let flags: { isHold: boolean; isAdmin: boolean } = { isHold: false, isAdmin: false };
    if (wahaLabelId) {
      const res = await labelIdentityService.resolveInternalLabelByWahaId(tenantId, String(wahaLabelId));
      if (res.status === 'found') {
        flags = labelIdentityService.classifyInternalLabelFlags(res.label.name);
      } else if (res.status === 'unmapped') {
        console.warn(`[LABEL EVENT] IGNORED waha_label_id=${wahaLabelId} (nama="${labelName ?? '-'}") belum dipetakan ke label internal tenant=${tenantId} — tidak ada fallback nama.`);
        invalidateCachedLabels(chatId);
        return;
      } else {
        flagSource = 'legacy_name';
      }
    } else {
      flagSource = 'legacy_name';
    }
    if (flagSource === 'legacy_name') {
      if (!labelName) return;
      flags = labelIdentityService.classifyInternalLabelFlags(labelName);
      if (!flags.isHold && !flags.isAdmin) { invalidateCachedLabels(chatId); return; }
      console.warn(`[LABEL EVENT] DEGRADED fallback nama label "${labelName}" (waha_label_id=${wahaLabelId ?? '-'} tidak dapat dipetakan via DB).`);
    }
    if (!flags.isHold && !flags.isAdmin) { invalidateCachedLabels(chatId); return; }

    const isAdded = event.event === 'label.chat.added';
    let lastErr: any = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await customerService.setLabelFlags(phone, {
          isAdminLabeled: flags.isAdmin ? isAdded : undefined,
          isHoldLabeled: flags.isHold ? isAdded : undefined,
        }, tenantId);
        lastErr = null;
        break;
      } catch (e: any) {
        lastErr = e;
        if (attempt < 3) await new Promise((r) => setTimeout(r, 100 * attempt));
      }
    }
    if (lastErr) throw lastErr;

    console.log(`[LABEL EVENT] OK event=${event.event} chatId=${chatId} phone=${phone} phoneSource=${phoneSource} wahaLabelId=${wahaLabelId ?? '-'} isHold=${flags.isHold} isAdmin=${flags.isAdmin} added=${isAdded} flagSource=${flagSource} tenant=${tenantId}`);
    invalidateCachedLabels(chatId);
  } catch (err: any) {
    console.warn(`[LABEL EVENT] Failed to process label event ${event.event}:`, err?.message || err);
  }
}
```
Update import di file (`:1-4`) tambah `import { labelIdentityService } from '../label-identity.service';`.

**Catatan kompatibilitas test (sengaja, terdokumentasi):**
- `tests/unit/f8-label-lid-identity.test.ts` payload tanpa `labelId` → jalur `legacy_name` (nama) → tetap lulus.
- `tests/integration/label-events.test.ts` payload `labelId:'6'` + DB offline → `resolveInternalLabelByWahaId` mengembalikan `unavailable` → `legacy_name` → tetap lulus.

### 2.5 `src/routes/webhook.route.ts` — jalur fallback label pakai ID
Ganti blok `:1449-1461`:
```ts
        let hasHoldLabel = false;
        if (customer && customer.labels_synced_at !== null && typeof customer.is_hold_labeled === 'boolean') {
          hasHoldLabel = customer.is_hold_labeled;
        } else {
          const labelObjs = await tenantWaha.getChatLabelObjectsOrNull(chatId);
          if (labelObjs !== null) {
            let isAdmin = false;
            for (const obj of labelObjs) {
              const res = await labelIdentityService.resolveInternalLabelByWahaId(resolvedTenantId, obj.id);
              let flags: { isHold: boolean; isAdmin: boolean };
              if (res.status === 'found') {
                flags = labelIdentityService.classifyInternalLabelFlags(res.label.name);
              } else if (res.status === 'unavailable') {
                flags = labelIdentityService.classifyInternalLabelFlags(obj.name);
              } else {
                console.warn(`[WEBHOOK HOLD] IGNORED waha_label_id=${obj.id} (nama="${obj.name}") belum dipetakan — tanpa fallback nama.`);
                continue;
              }
              if (flags.isHold) hasHoldLabel = true;
              if (flags.isAdmin) isAdmin = true;
            }
            customerService.setLabelFlags(phone, { isAdminLabeled: isAdmin, isHoldLabeled: hasHoldLabel }, resolvedTenantId).catch((_scErr3) => logBestEffortError('webhook.customer_setLabelFlags', _scErr3));
          }
        }
```
Import `labelIdentityService` di bagian atas file. Hapus pemakaian `labels`/`getChatLabelsOrNull` pada jalur ini bila tidak dipakai lagi (cek `labels` dideklarasikan di atas; pastikan tidak ada referensi tersisa — grep `labels = await` di file sebelum commit). Pemanggilan `getChatLabelsOrNull` lain (backfill script) tidak diubah.

### 2.6 Skrip backfill pemetaan LID dari WAHA (opsional tapi dianjurkan, read-only terhadap WAHA)
Baru: `scripts/backfill-lid-map.ts` (memakai `getLidLookupForPhone`/endpoint `/lids` daftar; `prisma.whatsappLidMap.upsert`) — opsional, hanya dijalankan manual dengan flag `--dry-run` default. Acceptance: menjalankan `--dry-run` mencetak ringkasan jumlah mapping tanpa menulis; `--apply` mem-persist. **Tidak** dipanggil runtime/cron.

### 2.7 Test baru: `tests/unit/label-identity-lid.test.ts`
Minimal kasus (semua offline, spy Prisma/factory):
1. Cache dingin + DB punya row → phone terpakai, `setLabelFlags` dipanggil dengan phone (bukan digit LID).
2. Cache dingin + DB kosong + `getLidLookupForLid` `{ok:true,pn:'628...'}` → resolve + `whatsappLidMap.upsert` dipanggil (persist).
3. Cache dingin + DB kosong + lookup `{ok:true,pn:null}` → tidak ada `setLabelFlags`, log `[LABEL EVENT] JID LID ... DIBUANG`.
4. `labelId` ada + mapping DB → label found → `isHoldLabeled`/`isAdminLabeled` sesuai; tidak ada name matching.
5. `labelId` ada + mapping DB mengembalikan null (DB online) → event diabaikan (`setLabelFlags` tidak dipanggil), log `IGNORED waha_label_id=`.
6. Dua event berurutan (added lalu deleted) dengan ID sama → flag true lalu false.
7. Parafrase/adversarial: payload tanpa `label` object tapi `labelId` valid → tetap diproses (menggunakan mapping).
8. `label.chat.added` untuk `@lid` tak terpetakan **tidak** membuat customer/phone `65154...` (anti entitas palsu).

### 2.8 Perintah verifikasi Fase 2
```powershell
npm run typecheck
npx vitest run tests/unit/label-identity-lid.test.ts tests/unit/f8-label-lid-identity.test.ts tests/integration/label-events.test.ts tests/unit/waha-label-cache.test.ts tests/unit/waha-label-resilience.test.ts tests/unit/v3/waha-label-ban-invariant.test.ts
npm run build
```
**Acceptance Fase 2:** semua test di atas PASS (termasuk test lama tanpa diubah); `typecheck` exit 0; `build` exit 0; tidak ada perubahan pada jalur WAHA mutasi; log sukses `[LABEL EVENT] OK ...` muncul.
**Rollback Fase 2:** `git checkout -- src/services/ingress/label-event.service.ts src/routes/webhook.route.ts src/integrations/waha/client.ts src/integrations/waha/label-cache.ts` lalu hapus `src/services/label-identity.service.ts` + migrasi belum dipakai (kolom/tabel extra aman dibiarkan). Tidak ada mutasi WAHA.

---

## FASE 3 — Overlay WAHA LID-aware untuk label + image baru + swap lokal

**Tujuan:** `getChatLabels`/`putLabelsToChat` menargetkan index LID untuk akun LID-migrated (pola identik `resolvePinTargetJid`).

### 3.1 Backup file overlay
```powershell
$OV='C:\Users\User\Documents\waha-pin\overlay-2026.11.1'
Copy-Item "$OV\core\engines\noweb\session.noweb.core.js" "$OV\..\logs\session.noweb.core.js.bak-before-label-lid"
Copy-Item 'C:\Users\User\Documents\waha-pin\verify-image-protocol.ps1' 'C:\Users\User\Documents\waha-pin\verify-image-protocol.v3.bak.ps1'
```

### 3.2 Patch `$OV\core\engines\noweb\session.noweb.core.js`
**(a)** Sisipkan helper baru setelah `resolvePinTargetJid` (setelah baris `:1286`), **tanpa** mengubah helper pin (agar kontrak `verify-pin-lid-contract.js` 11/11 tetap):
```js
    async resolveLabelTargetJid(jid) {
        const safeJid = typeof jid === 'string' ? jid : String(jid || '');
        if (!safeJid) {
            return safeJid;
        }
        const normalizedJid = safeJid.endsWith('@c.us')
            ? safeJid.replace(/@c\.us$/, '@s.whatsapp.net')
            : safeJid;
        if ((0, jid_utils_1.isLidUser)(normalizedJid)) {
            return (0, baileys_1.jidNormalizedUser)(normalizedJid);
        }
        if (!(0, baileys_1.isPnUser)(normalizedJid)) {
            return safeJid;
        }
        const pnJid = normalizedJid;
        const normalizeLid = (value) => {
            if (!value) {
                return null;
            }
            const lid = String(value);
            if (lid.endsWith('@lid')) {
                return (0, baileys_1.jidNormalizedUser)(lid);
            }
            if (!lid.includes('@')) {
                return `${lid.replace(/:\d+$/, '')}@lid`;
            }
            return null;
        };
        try {
            const lid = normalizeLid(await this.resolveContactLid(pnJid));
            if (lid) {
                return lid;
            }
        }
        catch (err) {
            const msg = err && err.message ? err.message : String(err);
            this.logger.warn(`labels: gagal resolve LID via lidMapping untuk ${pnJid}: ${msg}`);
        }
        try {
            const lid = normalizeLid(await this.store.findLidByPN(pnJid));
            if (lid) {
                return lid;
            }
        }
        catch (err) {
            const msg = err && err.message ? err.message : String(err);
            this.logger.warn(`labels: gagal resolve LID via store.findLidByPN untuk ${pnJid}: ${msg}`);
        }
        return pnJid;
    }
```
**(b)** Ganti blok `getChatLabels` + `putLabelsToChat` (`:1365-1383`) menjadi:
```js
    async getChatLabels(chatId) {
        const jid = await this.hooks.wid.chat.promise(chatId, 'getChatLabels');
        const targetJid = await this.resolveLabelTargetJid(jid);
        const labels = await this.store.getChatLabels(targetJid);
        this.logger.info(`getChatLabels: chatId=${chatId} jid=${jid} targetJid=${targetJid} count=${labels.length}`);
        return labels.map(this.toLabel);
    }
    async putLabelsToChat(chatId, labels) {
        const jid = await this.hooks.wid.chat.promise(chatId, 'putLabelsToChat');
        const targetJid = await this.resolveLabelTargetJid(jid);
        const labelsIds = labels.map((label) => label.id);
        const currentLabels = await this.store.getChatLabels(targetJid);
        const currentLabelsIds = currentLabels.map((label) => label.id);
        const addLabelsIds = lodash.difference(labelsIds, currentLabelsIds);
        const removeLabelsIds = lodash.difference(currentLabelsIds, labelsIds);
        this.logger.info(`putLabelsToChat: chatId=${chatId} jid=${jid} targetJid=${targetJid} add=[${addLabelsIds.join(',')}] remove=[${removeLabelsIds.join(',')}]`);
        for (const labelId of addLabelsIds) {
            await this.sock.addChatLabel(targetJid, labelId);
        }
        for (const labelId of removeLabelsIds) {
            await this.sock.removeChatLabel(targetJid, labelId);
        }
    }
```
Cek sintaks: `node --check "$OV\core\engines\noweb\session.noweb.core.js"`; diff vs `$OV\orig\session.noweb.core.js` hanya boleh blok label (+ helper baru).

### 3.3 Guard baru: `C:\Users\User\Documents\waha-pin\verify-label-lid-contract.js`
Model mengikuti `verify-pin-lid-contract.js:44-104` (instance palsu via `Object.create(Kelas.prototype)`, `logger` palsu, `hooks.wid.chat.promise` mengembalikan JID, `store.getChatLabels` mencatat jid & mengembalikan `[]`/asosiasi palsu, `sock.addChatLabel`/`removeChatLabel` mencatat pasangan `(jid,labelId)`, `store.findLidByPN`/`resolveContactLid` palsu). Kasus minimum:
1. `getChatLabels('6288235780925@c.us')` dengan mapping LID → `store.getChatLabels` dipanggil dengan `65154721022180@lid`.
2. `putLabelsToChat('6288235780925@c.us', [{id:'7'}])` → `addChatLabel('65154721022180@lid','7')`, `removeChatLabel` tidak dipanggil.
3. `putLabelsToChat` saat store sudah punya `{id:'7'}` → `addLabelsIds=[]` (idempoten, tidak ada `addChatLabel`).
4. `putLabelsToChat` remove: store punya `['1','7']`, target `['7']` → `removeChatLabel(lid,'1')` saja.
5. Resolver: `signal` null → `store.findLidByPN` → LID; keduanya null → fallback PN (`@s.whatsapp.net`).
6. Input `@lid` langsung → apa adanya; `@g.us` → apa adanya; `@lid` dengan device `:3@lid` → normalized; `jid` kosong/undefined tidak throw.
7. `resolveContactLid`/`findLidByPN` throw → tertangkap, log warn, fallback PN.

### 3.4 Guard image v4: `verify-image-protocol.ps1`
- Ubah default param `:1` → `waha-pin:2026.11.1-lid-label`.
- Setelah blok pin (`:57-75`), tambahkan:
```powershell
# 8) Kontrak overlay label LID-aware (2026-12-24)
if ($coreRaw -notmatch 'async resolveLabelTargetJid\s*\(') { Fail "resolveLabelTargetJid tidak ada di overlay" }
if ($coreRaw -notmatch 'const targetJid = await this\.resolveLabelTargetJid\(jid\)') { Fail "method label tidak memakai resolveLabelTargetJid" }
if ($coreRaw -notmatch 'this\.store\.getChatLabels\(targetJid\)') { Fail "getChatLabels/putLabelsToChat tidak membaca store via targetJid" }
if ($coreRaw -notmatch 'this\.sock\.addChatLabel\(targetJid,\s*labelId\)') { Fail "addChatLabel tidak memakai targetJid" }
if ($coreRaw -notmatch 'this\.sock\.removeChatLabel\(targetJid,\s*labelId\)') { Fail "removeChatLabel tidak memakai targetJid" }
if ($coreRaw -match 'this\.sock\.addChatLabel\(jid,') { Fail "addChatLabel masih memakai jid asli" }
if ($coreRaw -match 'this\.sock\.removeChatLabel\(jid,') { Fail "removeChatLabel masih memakai jid asli" }
Write-Host "OK: overlay label LID-aware (resolveLabelTargetJid -> targetJid) terverifikasi pada $Image"
```

### 3.5 Build image baru + verifikasi statis (belum swap)
```powershell
cd C:\Users\User\Documents\waha-pin\overlay-2026.11.1
docker build -f Dockerfile.overlay -t waha-pin:2026.11.1-lid-label .
docker run --rm --entrypoint node -v C:\Users\User\Documents\waha-pin\verify-label-lid-contract.js:/tmp/verify-label-lid-contract.js:ro waha-pin:2026.11.1-lid-label /tmp/verify-label-lid-contract.js
powershell -ExecutionPolicy Bypass -File C:\Users\User\Documents\waha-pin\verify-pin-lid-contract.js 2>$null   # (jalankan via docker seperti doc bila perlu)
powershell -ExecutionPolicy Bypass -File 'C:\Users\User\Documents\waha-pin\verify-image-protocol.ps1' -Image 'waha-pin:2026.11.1-lid-label'
powershell -ExecutionPolicy Bypass -File 'C:\Users\User\Documents\waha-pin\verify-image-protocol.ps1' -Image 'waha-pin:2026.11.1-lid'
```
Perintah kontrak pin yang benar (dari `verify-pin-lid-contract.js:5-7`):
```powershell
docker run --rm --entrypoint node -v C:\Users\User\Documents\waha-pin\verify-pin-lid-contract.js:/tmp/verify-pin-lid-contract.js:ro waha-pin:2026.11.1-lid-label /tmp/verify-pin-lid-contract.js
```
**Acceptance:** kontrak label semua PASS; kontrak pin tetap PASS (11/11); guard v4: image baru PASS, image lama `waha-pin:2026.11.1-lid` FAIL (kontrol negatif).

### 3.6 Swap container lokal
```powershell
$envjson = Get-Content C:\Users\User\Documents\waha-pin\backups\clinic-waha-env-20261224.json -Raw | ConvertFrom-Json
docker stop clinic-waha
docker rename clinic-waha "clinic-waha-2026.11.1-lid-$(Get-Date -Format yyyyMMdd_HHmmss)"
# Jalankan container baru dengan env PERSIS dari snapshot (termasuk WAHA_WEBHOOKS yang memuat event label):
docker run -d --name clinic-waha --restart unless-stopped -p 3001:3000 -v waha_sessions:/app/.sessions --env-file .env $(($envjson | Where-Object { $_ -notmatch '^(PATH|HOSTNAME|HOME)=' } | ForEach-Object { '-e'; $_ })) waha-pin:2026.11.1-lid-label
docker ps --format "{{.Names}} {{.Image}} {{.Status}}"
```
(Bila argumen array env merepotkan di PowerShell, cara aman: `docker run ... --env-file .env` lalu tambahkan satu per satu `-e NAMA=nilai` untuk nama-nama di `label-plan-f0-env-names.txt` selain yang sudah ada di `.env`; **wajib** `WAHA_WEBHOOKS` terverifikasi sama.)
Verifikasi:
```powershell
$k=(Get-Content .env|Select-String '^WAHA_API_KEY=').Line.Split('=',2)[1].Trim().Trim('"')
Invoke-RestMethod "http://localhost:3001/api/sessions" -Headers @{'X-Api-Key'=$k} | ConvertTo-Json -Depth 4
Invoke-RestMethod "http://localhost:3001/api/version" -Headers @{'X-Api-Key'=$k}
docker logs --since 5m clinic-waha | Select-String -Pattern 'device_removed|stream:error|invalid wire|Failed to decode'
```
**Acceptance:** sesi `default` = `WORKING` (≤3 menit, tanpa QR); versi `2026.11.1`; 0 pola terlarang; hanya satu container aktif; anchor lama `Exited`.
**Rollback Fase 3 (R1):**
```powershell
docker stop clinic-waha; docker rm clinic-waha
docker rename clinic-waha-2026.11.1-lid-<ts> clinic-waha; docker start clinic-waha
docker inspect clinic-waha --format '{{.Config.Image}} {{.Image}}'   # harus waha-pin:2026.11.1-lid / sha256:99c7157b...
```
**Regression gate Fase 3:** kontrak label+pin PASS; guard v4 2 arah PASS; sesi WORKING; 0 `device_removed`.

---

## FASE 4 — Seam outbound opt-in sistem→HP + revisi sempit AGENTS.md + guard test

**Tujuan:** satu seam kebenaran `labelSyncService` yang menulis label ke WAHA **hanya** bila flag tenant ON, memakai mapping ID, idempoten, audit, dan tidak pernah melempar.

### 4.1 `src/integrations/waha/client.ts` — 2 method baru (setelah `getChatLabels`, `:1060`)
```ts
  /** Daftar seluruh label sesi WAHA (read-only). null bila gagal. */
  public async getSessionLabels(): Promise<Array<{ id: string; name: string }> | null> {
    if (this.shouldMock) return [];
    try {
      const response = await axios.get(`${this.baseUrl}/api/${this.session}/labels`, {
        headers: this.headers, timeout: this.timeoutMs,
      });
      const raw = response.data?.value || response.data || [];
      return raw.map((l: any) => ({ id: String(l?.id ?? ''), name: String(l?.name ?? '') })).filter((o: { id: string }) => o.id);
    } catch (error: any) {
      console.warn('[WAHA API ERROR] getSessionLabels failed:', error?.response?.data || error.message);
      return null;
    }
  }

  /**
   * Terapkan asosiasi label ke chat MENGGUNAKAN ID LABEL WAHA secara eksplisit
   * (tidak pernah membuat label baru, tidak mencocokkan nama, tidak menulis DB).
   * Hanya boleh dipanggil dari `labelSyncService` (opt-in flag tenant; lihat AGENTS.md).
   * Best-effort: return false bila gagal.
   */
  public async applyChatLabelsByWahaIds(chatId: string, addIds: string[], removeIds: string[]): Promise<boolean> {
    const targetChatId = await this.resolveActiveJid(chatId);
    const add = Array.from(new Set((addIds || []).map(String).filter(Boolean)));
    const rem = Array.from(new Set((removeIds || []).map(String).filter(Boolean)));
    if (add.length === 0 && rem.length === 0) return true;

    if (this.shouldMock) {
      const cur = new Set(this.mockChatLabelIds.get(targetChatId) || []);
      for (const id of add) cur.add(id);
      for (const id of rem) cur.delete(id);
      this.mockChatLabelIds.set(targetChatId, Array.from(cur));
      invalidateCachedLabels(targetChatId);
      return true;
    }

    return this.withLabelLock(targetChatId, () =>
      this.runSerialized(() =>
        this.withRetry('applyChatLabelsByWahaIds', async () => {
          const currentRes = await axios.get(
            `${this.baseUrl}/api/${this.session}/labels/chats/${targetChatId}`,
            { headers: this.headers, timeout: this.timeoutMs }
          );
          const current = currentRes.data?.value || currentRes.data || [];
          const currentIds: string[] = current.map((l: any) => String(l.id));
          const finalIds = currentIds.filter((id) => !rem.includes(id));
          for (const id of add) if (!finalIds.includes(id)) finalIds.push(id);
          const same = finalIds.length === currentIds.length && finalIds.every((id, i) => id === currentIds[i]);
          if (same) {
            console.log(`[WAHA LABEL SYNC] no-op target=${targetChatId} ids=[${finalIds.join(',')}]`);
            return true;
          }
          await axios.put(
            `${this.baseUrl}/api/${this.session}/labels/chats/${targetChatId}`,
            { labels: finalIds.map((id) => ({ id })) },
            { headers: this.headers, timeout: this.timeoutMs }
          );
          invalidateCachedLabels(targetChatId);
          console.log(`[WAHA LABEL SYNC] applied target=${targetChatId} add=[${add.join(',')}] remove=[${rem.join(',')}] final=[${finalIds.join(',')}]`);
          const defaultCooldown = process.env.NODE_ENV === 'test' ? '0' : '2000';
          const cooldownMs = parseInt(process.env.WAHA_LABEL_COOLDOWN_MS || defaultCooldown, 10);
          if (cooldownMs > 0) await this.sleep(cooldownMs);
          return true;
        })
      )
    ).catch((error: any) => {
      const status = error?.response?.status;
      console.error(`[WAHA LABEL SYNC] FAILED target=${targetChatId} status=${status ?? '-'}:`, error?.response?.data || error.message);
      return false;
    });
  }
```
Tambah field publik `public mockChatLabelIds: Map<string, string[]> = new Map();` di dekat `mockLabels` (`:667`).
Tambah deklarasi opsional di `IWahaClient` (`:103-160`): `getChatLabelObjectsOrNull?(...)`, `getSessionLabels?(...)`, `applyChatLabelsByWahaIds?(...)` (opsional agar mock client lain tidak wajib mengimplementasikan).
**Catatan `check:reuse`:** `client.ts` akan bertambah ±90 baris; update baseline lewat jalur resmi (pola `docs/KNOWN_ISSUES.md:81`): `npm run check:reuse:update -- --allow-increase --reason="Tambah method label sinkronisasi opt-in (applyChatLabelsByWahaIds/getSessionLabels/getChatLabelObjectsOrNull) untuk seam labelSyncService #412"`.

### 4.2 Baru: `src/services/label-sync.service.ts` (SATU-SATUNYA pemanggil `applyChatLabelsByWahaIds`)
```ts
import { prisma } from '../db/client';
import { getWahaClientForTenant } from '../integrations/whatsapp/factory';
import { normalizePhoneDigits } from './label-identity.service';

export type LabelSyncStatus = 'ok' | 'disabled' | 'failed' | 'skipped' | 'noop';
export interface LabelSyncResult { status: LabelSyncStatus; reason?: string; }

function toChatId(phone: string): string {
  const raw = String(phone || '').trim();
  if (!raw) return '';
  if (raw.includes('@')) return raw;               // @lid / @c.us / @s.whatsapp.net dipakai apa adanya
  const digits = normalizePhoneDigits(raw);
  return digits ? `${digits}@s.whatsapp.net` : '';
}

class LabelSyncService {
  /**
   * Sinkronkan perubahan label customer ke WhatsApp (WAHA) — OPT-IN PER TENANT.
   * Kontrak:
   * - flag tenant `sync_labels_to_whatsapp` OFF / DB tak terbaca / provider WABA → 'disabled' (NOL panggilan WAHA).
   * - add/remove berupa ID label internal (Prisma `labels.id`); mapping ke ID WAHA via `labels.waha_label_id`.
   * - Ada label internal tanpa `waha_label_id` → 'skipped' (fail-closed, tanpa fallback nama).
   * - Kegagalan WAHA → 'failed'; TIDAK pernah melempar & TIDAK me-rollback DB.
   */
  async syncCustomerLabelsToWhatsApp(params: {
    tenantId: string;
    customerId?: string;
    phone?: string;
    addLabelIds?: string[];
    removeLabelIds?: string[];
    origin: string;
  }): Promise<LabelSyncResult> {
    const { tenantId, origin } = params;
    try {
      let tenant: { sync_labels_to_whatsapp?: boolean; whatsapp_provider?: string | null } | null = null;
      try {
        tenant = await prisma.tenant.findUnique({
          where: { id: tenantId },
          select: { sync_labels_to_whatsapp: true, whatsapp_provider: true },
        });
      } catch (err: any) {
        console.warn(`[WAHA LABEL SYNC] tenant lookup gagal (${tenantId}) → disabled:`, err?.message || err);
        return { status: 'disabled' };
      }
      if (!tenant?.sync_labels_to_whatsapp) return { status: 'disabled' };
      if ((tenant as any).whatsapp_provider === 'WABA') return { status: 'disabled' };

      const addIds = Array.from(new Set(params.addLabelIds || []));
      const remIds = Array.from(new Set(params.removeLabelIds || []));
      if (addIds.length === 0 && remIds.length === 0) return { status: 'noop' };

      let phone = params.phone || '';
      if (!phone && params.customerId) {
        const cust = await prisma.customer.findUnique({ where: { id: params.customerId }, select: { phone: true } });
        phone = cust?.phone || '';
      }
      const chatId = toChatId(phone);
      if (!chatId) return { status: 'skipped', reason: 'phone_tidak_ditemukan' };

      const labels = await prisma.label.findMany({
        where: { tenant_id: tenantId, id: { in: [...addIds, ...remIds] } },
        select: { id: true, name: true, waha_label_id: true },
      });
      const byId = new Map(labels.map((l) => [l.id, l]));
      const mapToWaha = (ids: string[], side: string): string[] | null => {
        const out: string[] = [];
        for (const id of ids) {
          const row = byId.get(id);
          if (!row || !row.waha_label_id) {
            console.warn(`[WAHA LABEL SYNC] SKIP ${origin}: label internal ${id} (${row?.name || '?'}) belum punya waha_label_id — tidak ada fallback nama.`);
            return null;
          }
          out.push(row.waha_label_id);
        }
        return out;
      };
      const addWaha = mapToWaha(addIds, 'add');
      const remWaha = mapToWaha(remIds, 'remove');
      if (addWaha === null || remWaha === null) return { status: 'skipped', reason: 'waha_label_id_belum_dipetakan' };

      const client = await getWahaClientForTenant(tenantId);
      if (typeof (client as any).applyChatLabelsByWahaIds !== 'function') {
        return { status: 'failed', reason: 'client_tidak_menyediakan_method' };
      }
      const ok = await client.applyChatLabelsByWahaIds(chatId, addWaha, remWaha);
      console.log(`[WAHA LABEL SYNC] tenant=${tenantId} origin=${origin} chatId=${chatId} add=[${addWaha.join(',')}] remove=[${remWaha.join(',')}] status=${ok ? 'ok' : 'failed'}`);
      return ok ? { status: 'ok' } : { status: 'failed', reason: 'waha_menolak' };
    } catch (err: any) {
      console.warn(`[WAHA LABEL SYNC] error origin=${origin}:`, err?.message || err);
      return { status: 'failed', reason: err?.message || 'error_tidak_dikenal' };
    }
  }
}

export const labelSyncService = new LabelSyncService();
```

### 4.3 Wiring pemanggil (semua setelah DB write; respons admin menyertakan `wahaSync`)
1. **`src/routes/admin/customers.subroute.ts:551-579`** — ganti blok komentar `:561-563` dengan pemanggilan seam lalu sertakan hasil di audit & respons:
   - Cari label internal Hold/Admin (by id via `prisma.label.findFirst` memakai nama existing route: route sudah punya `normalizedLabel`; perlu `const labelRow = await prisma.label.findFirst({ where: { tenant_id: tenantId, name: { equals: normalizedLabel === 'hold' ? 'Hold' : ..., mode:'insensitive' } } })` — CARA LEBIH BERSIH: ambil `customerLabel` id lewat nama label sistem yang memang sudah dipakai route ini bukan hardcode baru; gunakan `prisma.label.findFirst({ where: { tenant_id: tenantId, name: { equals: normalizedLabel, mode: 'insensitive' } } })`).
   - Bila `labelRow`: `const wahaSync = await labelSyncService.syncCustomerLabelsToWhatsApp({ tenantId, customerId: customer.id, phone: customer.phone, addLabelIds: enabled ? [labelRow.id] : [], removeLabelIds: enabled ? [] : [labelRow.id], origin: 'admin_customer_label_toggle' });` else `{ status: 'skipped' }`.
   - Audit payload `:570` → `{ label, enabled, wahaSync: wahaSync.status }`.
   - Respons `:578` → `data: { id, phone: customer.phone, label, enabled, wahaSync: wahaSync.status }` (hapus `dbOnly`).
2. **`src/routes/admin/labels.subroute.ts`**
   - Branch `labelIds` (setelah `:426`, sebelum `return` `:437`): panggil seam dengan `addLabelIds = validLabelIds`, `removeLabelIds = <label ids customer sebelumnya yang tidak ada di validLabelIds>`; ambil `before` sebelum transaksi. Tambah `wahaSync` ke respons `data` (jadi `{ labels: [...], wahaSync }` — perbarui test `labels-admin.test.ts` bila perlu; cek assertion sebelum ubah).
   - Branch single `labelId` (setelah `:530`, sebelum `return` `:537`): `addLabelIds: isRemove ? [] : [resolvedLabelId]`, `removeLabelIds: isRemove ? [resolvedLabelId] : []`, origin `admin_customer_label_assign`. Respons tambah `wahaSync`.
3. **`src/routes/admin/livechat.subroute.ts:994-1016`** (manual release): setelah `holdLabel` dihapus, panggil seam `{ tenantId, customerId: customer.id, phone: customer.phone, removeLabelIds: holdLabel ? [holdLabel.id] : [], origin: 'livechat_manual_release' }` (hanya bila `holdLabel` ter-load). Ganti pesan log `:1016` agar menyebut `wahaSync`.
4. **`src/services/reservation-lifecycle.service.ts:603-631`** (`applyLifecycleLabels`, sudah digate `ENABLE_LIFECYCLE_LABELS` di `:368`): setelah DB upsert/delete sukses, panggil seam `{ tenantId, customerId, addLabelIds: add.map(name => labelIds.get(name)).filter(Boolean), removeLabelIds: removeIds, origin: 'lifecycle_apply' }` (ambih `phone` dari `prisma.customer.findUnique` di dalam service atau biarkan seam resolve via `customerId`). Tanpa flag tenant → seam mengembalikan `disabled` (nol WAHA).
5. **`src/services/label-reconciliation.service.ts:29` dan `:47`**: setelah update DB per customer, panggil seam:
   - drift hold=true → cari label Hold internal via `prisma.label.findFirst({ where: { tenant_id: tenantId, waha_label_id: { not: null }, name: { equals: 'Hold', mode: 'insensitive' } } })` (hanya label yang sudah terpetakan) → `addLabelIds`.
   - drift hold=false → `removeLabelIds` id yang sama.
   (Bila label belum terpetakan, jangan panggil — biar `skipped`.)

### 4.4 Flag API tenant: `src/routes/admin/waba.subroute.ts`
- GET `:84`: tambahkan `syncLabelsToWhatsApp: !!(tenant as any)?.sync_labels_to_whatsapp,`.
- PATCH body type `:299`: tambah `sync_labels_to_whatsapp?: boolean;`.
- Destructure `:306-314`: tambah `sync_labels_to_whatsapp`.
- Validasi setelah `:319-321`: `if (sync_labels_to_whatsapp !== undefined && typeof sync_labels_to_whatsapp !== 'boolean') return reply.status(400).send({ error: 'sync_labels_to_whatsapp harus boolean.' });`
- Assign `:329`: `if (sync_labels_to_whatsapp !== undefined) data.sync_labels_to_whatsapp = sync_labels_to_whatsapp;`
- Audit `:369`: tambah `sync_labels_to_whatsapp: !!(tenant as any).sync_labels_to_whatsapp,`
- Respons `:378`: tambah `syncLabelsToWhatsApp: !!(tenant as any).sync_labels_to_whatsapp`.

### 4.5 Revisi sempit `AGENTS.md:69` (teks pengganti tepat)
Ganti baris 69 dengan:
```markdown
- **Larangan Menyentuh Label WAHA (MANDATORY — direvisi sempit 2026-12-24)**: DILARANG KERAS memanggil atau memodifikasi label WhatsApp di WAHA secara bebas (misalnya `wahaClient.addLabel`/`removeLabel`/`batchUpdateLabels`, atau membuat/menghapus label WAHA dari kode runtime). Seluruh penandaan label, tag, atau status (seperti "tanya jadwal", MQL, status percakapan) TETAP HANYA BOLEH dilakukan di **level internal sistem / database** (tabel `Customer`, session DB, tabel `labels`/`customer_labels`, livechat internal tag), BUKAN ke WAHA. **Pengecualian sempit (opt-in per tenant, default OFF)**: satu seam `labelSyncService.syncCustomerLabelsToWhatsApp()` (`src/services/label-sync.service.ts`) BOLEH menulis asosiasi label ke WAHA **hanya bila** flag tenant `tenants.sync_labels_to_whatsapp = true`, memakai pemetaan ID eksplisit `labels.waha_label_id` (DILARANG mencocokkan nama label WAHA), TIDAK pernah membuat/menghapus label baru di WAHA, dan hanya pemanggil sah `WahaClient.applyChatLabelsByWahaIds` (ditegakkan `tests/unit/v3/waha-label-ban-invariant.test.ts`). Pembacaan label WAHA read-only (`getChatLabelsOrNull`, `getChatLabelObjectsOrNull`, `getSessionLabels`, `getLidLookupForLid/Phone`) dan endpoint overlay LID-aware tunduk pada guard test yang sama.
```

### 4.6 Revisi guard test `tests/unit/v3/waha-label-ban-invariant.test.ts` (menegakkan, BUKAN mematikan)
- Pertahankan test `:51-61` & `:63-75` (ban `addLabel/removeLabel/batchUpdateLabels` — tetap berlaku).
- Tambah setelah test `:77-87`:
```ts
  it('applyChatLabelsByWahaIds HANYA boleh dipanggil dari src/services/label-sync.service.ts', () => {
    const violations = scanSrc(
      /\.(applyChatLabelsByWahaIds)\(/,
      (rel) => rel === 'src/integrations/waha/client.ts' || rel === 'src/services/label-sync.service.ts'
    );
    expect(violations, `[WAHA LABEL OPT-IN VIOLATION] ${violations.join('\n')}`).toHaveLength(0);
    // Penegak gerbang flag: seam wajib membaca flag tenant sebelum memanggil WAHA.
    const seam = fs.readFileSync(path.join(SRC_DIR, 'services/label-sync.service.ts'), 'utf8');
    expect(seam).toMatch(/sync_labels_to_whatsapp/);
    expect(seam.indexOf('sync_labels_to_whatsapp')).toBeLessThan(seam.indexOf('.applyChatLabelsByWahaIds('));
  });

  it('DILARANG membuat/menghapus label WAHA (createLabel/deleteLabel/updateLabel) di seluruh src/', () => {
    const violations = scanSrc(/\.(createLabel|deleteLabel|updateLabel)\(/, (rel) => rel === 'src/integrations/waha/client.ts');
    expect(violations, `[WAHA LABEL BAN VIOLATION] ${violations.join('\n')}`).toHaveLength(0);
  });

  it('getChatLabelObjectsOrNull hanya diizinkan di label-identity/label-sync/webhook', () => {
    const violations = scanSrc(
      /\.getChatLabelObjectsOrNull\(/,
      (rel) => ['src/integrations/waha/client.ts', 'src/services/label-identity.service.ts', 'src/services/label-sync.service.ts', 'src/routes/webhook.route.ts'].includes(rel)
    );
    expect(violations, `[WAHA LABEL READ VIOLATION] ${violations.join('\n')}`).toHaveLength(0);
  });
```
(Perbarui juga sanity test `:89-118` bila pola baru perlu dicakup.)

### 4.7 Test baru: `tests/unit/label-outbound-sync.test.ts`
Pola mocking mengikuti `tests/unit/whatsapp-pin-sync.test.ts:6-16` (`vi.mock('../../src/integrations/whatsapp/factory')`). Kasus minimum:
1. Flag OFF (tenant `sync_labels_to_whatsapp=false`) → `applyChatLabelsByWahaIds` tidak dipanggil; hasil `disabled`.
2. Tenant lookup reject (DB offline) → `disabled`, nol panggilan WAHA.
3. Provider WABA + flag true → `disabled`.
4. Flag ON + label punya `waha_label_id` → `applyChatLabelsByWahaIds(chatId, ['7'], [])` dipanggil; `chatId='628xxx@s.whatsapp.net'`.
5. Flag ON + label internal `waha_label_id: null` → `skipped`, nol panggilan WAHA (anti fallback nama).
6. Flag ON + WAHA return false → `failed` (bukan klaim sukses), tidak throw.
7. Flag ON + `applyChatLabelsByWahaIds` throw → `failed`, tidak throw.
8. Add & remove bersamaan → argumen add/remove dipetakan benar.
9. Phone `@lid` → chatId diteruskan apa adanya (tanpa suffix ganda).
10. No-op (add/remove kosong) → `noop`, nol panggilan.
11. Idempotensi mock client: panggil 2x add id sama → `mockChatLabelIds` tetap 1 elemen (uji di `tests/unit/waha-label-client-optin.test.ts` atau blok yang sama dengan `mockChatLabelIds`).

### 4.8 Test integrasi existing yang harus disesuaikan
- `tests/integration/admin-customer-label.test.ts:69` & `:151`: `expect(body.data.dbOnly).toBe(true)` → `expect(body.data.wahaSync).toBe('disabled')` (DB offline → seam `disabled`). Cek grep `dbOnly` lain: `grep -n "dbOnly" tests/ -r`.
- `tests/integration/labels-admin.test.ts:50-67` — bila respons disetujui berubah bentuk, sesuaikan assertion (jangan lemahkan); pastikan tetap 200.
- `tests/integration/label-events.test.ts` — **tidak diubah** (lihat 2.4); tambah 1 kasus baru di file terpisah `tests/integration/label-events-id-map.test.ts` dengan `vi.spyOn(prisma.label,'findFirst')`? (DB offline → tidak bisa; gunakan unit test 2.7 untuk mapping ID).

### 4.9 (Opsional, di luar scope inti) UI toggle dashboard
`packages/admin-dashboard/src/components/settings/WhatsAppProviderPanel.tsx:34,84,252-260` + `pages/tenant/Settings.tsx:123,522,549-552,954` — duplikasi pola `syncPinToWhatsApp`. Bila dikerjakan: `cd packages/admin-dashboard; npm run build` lalu restart app. Tidak wajib untuk acceptance plan ini (flag bisa diubah via PATCH API).

### 4.10 Perintah verifikasi Fase 4
```powershell
npm run typecheck
npx vitest run tests/unit/label-outbound-sync.test.ts tests/unit/label-identity-lid.test.ts tests/unit/v3/waha-label-ban-invariant.test.ts tests/unit/f8-label-lid-identity.test.ts tests/integration/label-events.test.ts tests/integration/admin-customer-label.test.ts tests/integration/labels-admin.test.ts tests/unit/lifecycle-label*.test.ts
npm run build
npm run check:reuse
npm run check:architecture
npm run check:silent-catch
```
**Acceptance Fase 4:** semua test hijau (guard baru PASS; tak ada pelanggaran `check:reuse` setelah baseline resmi diupdate); `typecheck` & `build` exit 0; `AGENTS.md` sudah direvisi.
**Rollback Fase 4:** `git checkout -- AGENTS.md src/ tests/ prisma/` + hapus 2 file baru; flag tetap OFF di DB; tidak ada mutasi WAHA yang terkirim selama flag OFF.

---

## FASE 5 — Bereskan duplikat `hold`/`Hold` dan isi mapping ID (data-driven)

**Tujuan:** tetapkan label kanonik via bukti empiris (bukan nama hardcode), isi `labels.waha_label_id`, bersihkan asosiasi yatim di chat uji.

### 5.1 Tambah field mapping di API admin label
`src/routes/admin/labels.subroute.ts:240` body PATCH → `{ name?: string; color?: string; description?: string; waha_label_id?: string | null }`; validasi `if (waha_label_id !== undefined && waha_label_id !== null && !/^\d+$/.test(String(waha_label_id))) return 400 'waha_label_id harus string angka atau null.'`; assign ke `data.waha_label_id = waha_label_id === null ? null : String(waha_label_id)` (`:257-260`); sertakan di audit payload. GET `/api/admin/labels` sudah mengembalikan semua kolom (`:103-106`) sehingga `waha_label_id` ikut tampil.

### 5.2 Tetapkan kanonik (bukti, bukan nama)
- 5.2.1 Pastikan app (Fase 2) berjalan; minta owner melakukan SATU aksi di HP: pasang label "Hold" pada chat uji `65154721022180@lid` (atau cabut lalu pasang).
- 5.2.2 Baca log app event:
  ```powershell
  Select-String -Path logs\app-*.log -Pattern 'LABEL EVENT' | Select-Object -Last 5
  ```
  Acceptance: muncul `[LABEL EVENT] OK ... wahaLabelId=<X> ...` — `<X>` adalah ID label yang dipakai aplikasi HP (kanonik). Bila muncul `IGNORED waha_label_id=` → itu ID non-kanonik yang belum dipetakan (bagus: berarti mapping belum ada).
- 5.2.3 Konfirmasi visual: `GET /api/default/labels/<X>/chats` (via WAHA) mengembalikan chat uji; dan label `<X>` tampil di aplikasi WA.
- 5.2.4 Kandidat lain (`<Y>`, satu-satunya ID lain bernama hold/Hold) dinyatakan **non-kanonik** dan TIDAK dipetakan; TIDAK dihapus (hindari mutasi delete App State) — dicatat sebagai residu di KNOWN_ISSUES #412.

### 5.3 Isi mapping DB (lokal, data-driven; tanpa hardcode di runtime)
Ambil id internal label Hold di DB (mis. `61939969-b412-41a7-bf9e-a9d917426995` per konteks), lalu:
```powershell
$key=(Get-Content .env|Select-String '^ADMIN_API_KEY=').Line.Split('=',2)[1].Trim().Trim('"')
# webhook/API admin mewajibkan key; contoh menetapkan mapping lewat API (port 3000 = app dev lokal):
Invoke-RestMethod -Method Patch -Uri "http://localhost:3000/api/admin/labels/<INTERNAL_LABEL_ID>" -Headers @{'x-api-key'=$key} -ContentType 'application/json' -Body '{"waha_label_id":"<X>"}'
```
Acceptance: `GET /api/admin/labels` menunjukkan `waha_label_id:"<X>"` untuk label "Hold"; label duplikat lain `waha_label_id:null`.

### 5.4 Bersihkan asosiasi yatim pada chat uji (hanya lewat overlay, target LID)
- 5.4.1 Baca label chat via WAHA (overlay menargetkan LID):
  ```powershell
  $k=(Get-Content .env|Select-String '^WAHA_API_KEY=').Line.Split('=',2)[1].Trim().Trim('"')
  Invoke-RestMethod "http://localhost:3001/api/default/labels/chats/65154721022180%40lid" -Headers @{'X-Api-Key'=$k} | ConvertTo-Json -Depth 5
  ```
  Acceptance: daftar ID saat ini tercatat (mis. `[1,7]`).
- 5.4.2 Tetapkan state yang diinginkan = sesuai DB (`customers.is_hold_labeled` untuk `6288235780925`). Bila DB `false` → target `labels: [{"id":"<kanonik>"}]` hanya bila DB true; bila false → buang `hold` supaya hanya label lain yang tersisa. Kirim **satu** PUT dengan daftar ID final:
  ```powershell
  $body = '{"labels":[]}'   # sesuaikan: hanya label non-hold yang sah, atau [{"id":"<X>"}] bila DB true
  Invoke-RestMethod -Method Put -Uri "http://localhost:3001/api/default/labels/chats/65154721022180%40lid" -Headers @{'X-Api-Key'=$k} -ContentType 'application/json' -Body $body | Out-Null
  docker logs --since 2m clinic-waha | Select-String 'putLabelsToChat'
  ```
  Acceptance: log overlay memuat `putLabelsToChat: chatId=... jid=... targetJid=65154721022180@lid add=[...] remove=[...]`; chat tidak lagi menempel label non-kanonik; sesi WORKING; HP menampilkan konsisten dengan DB.
- 5.4.3 Catat residu: label non-kanonik tetap ada di daftar label WAHA tetapi tidak dipetakan & diabaikan inbound (log `IGNORED waha_label_id=<Y>`).

**Rollback Fase 5 (data):** `waha_label_id` bisa di-null-kan lewat PATCH API; pembersihan asosiasi bisa dibalik dengan PUT daftar label lama (5.4.1) dari catatan langkah 5.4.1; flag tetap OFF.
**Regression gate Fase 5:** `npm run typecheck`; `npx vitest run tests/unit/label-identity-lid.test.ts tests/unit/v3/waha-label-ban-invariant.test.ts tests/integration/labels-admin.test.ts`; log event `[LABEL EVENT] OK ... flagSource=id_map` terverifikasi.

---

## FASE 6 — Matriks uji lokal (E1–E12) + regresi penuh

Persiapan sekali (`$k`, `$key` dari `.env`; jangan echo). Semua uji pakai **nomor internal** `6288235780925` / chat `65154721022180@lid` (G4). Ambil `convId`/`customerId` dari DB lokal via admin API atau `docker exec clinic-postgres psql -U postgres -d wa_clinic_db -c "SELECT id,phone,is_hold_labeled,is_admin_labeled,labels_synced_at FROM customers WHERE phone='6288235780925';"`.

| # | Skenario | Langkah | Acceptance otomatis |
|---|---|---|---|
| E1 | **Cache dingin, event HP untuk chat baru** | Restart app (`Ctrl+C` lalu `npm run dev`). Pastikan `labels` chat uji tidak ada di cache. Minta owner pasang/hapus label di HP. Cek log app & DB | Log `[LABEL EVENT] OK ... phoneSource=db|waha_lids ... flagSource=id_map` (bukan `DIBUANG`); kolom `is_hold_labeled` berubah; `whatsapp_lid_map` punya row `lid='65154721022180@lid'` (bila belum ada sebelumnya). |
| E2 | **Cache dingin, event HP untuk chat belum pernah ada di DB map** | Pakai chat internal lain yang belum pernah masuk (atau hapus row `whatsapp_lid_map` untuk uji lalu restart). Pasang label di HP | Harus tetap ter-resolve via `getLidLookupForLid` (`phoneSource=waha_lids`) ATAU ditolak dengan log `DIBUANG` bila WAHA tidak punya mapping — tidak pernah membuat customer dengan digit LID. |
| E3 | **Duplikat nama label** | Pasang label non-kanonik `<Y>` di HP | Log `IGNORED waha_label_id=<Y> ... belum dipetakan`; kolom DB tidak berubah. |
| E4 | **Sistem→HP flag OFF** | Pastikan `sync_labels_to_whatsapp=false`. Admin toggle hold ON lewat `PATCH /api/admin/customers/<id>/label {"label":"hold","enabled":true}` | Respons `wahaSync:"disabled"`; DB `is_hold_labeled=true`; **0** request `PUT /labels/chats` di log WAHA (hitung dari `docker logs --since 2m clinic-waha | Select-String 'putLabelsToChat'` → kosong). |
| E5 | **Sistem→HP flag ON** | `PATCH /api/admin/whatsapp-provider {"sync_labels_to_whatsapp":true}`; toggle hold ON | Respons `wahaSync:"ok"`; log overlay `putLabelsToChat ... targetJid=65154721022180@lid add=[<X>]`; log app `[WAHA LABEL SYNC] applied ...`; HP menampilkan label; sesi `WORKING`; 0 `device_removed`. |
| E6 | **Idempotensi** | Ulang PATCH yang sama 2x | Request kedua `wahaSync:"ok"` tanpa perubahan daftar (log `putLabelsToChat` tidak diulang atau `add=[] remove=[]`); tidak ada duplikasi. |
| E7 | **Uncheck dari HP** | Owner melepas label di HP | Event `label.chat.deleted` → DB `is_hold_labeled=false`; log `[LABEL EVENT] OK ... added=false flagSource=id_map`; state WAHA cocok (tidak ada asosiasi tersisa di `<X>`). |
| E8 | **Uncheck dari sistem** | Flag ON; `PATCH .../label {"enabled":false}` | `wahaSync:"ok"`; log overlay `remove=[<X>]`; HP label lepas; DB false. |
| E9 | **Per-tenant flag** | Buat tenant dummy di DB lokal (mis. `tenant_id='uji-label-tenant'`) + row `tenants` flag true, atau set flag tenant lain false; uji seam pada tenant lain | Tenant lain flag OFF → `disabled`, nol request WAHA; tenant flag ON → `ok`. (Bila hanya ada 1 tenant, verifikasi via unit test #1 di Fase 4 + SQL set/unset flag di tenant yang sama sudah cukup, dicatat.) |
| E10 | **Kegagalan WAHA** | Matikan sementara WAHA? **Jangan** — cukup stop `clinic-waha` (lokal) atau blok port; toggle label via admin | Respons `wahaSync:"failed"`; DB tetap ter-update (tidak rollback); log app `[WAHA LABEL SYNC] error ...`/`FAILED ... status=...`; sesi tidak ada mutasi; setelah WAHA nyala kembali → 1x toggle ulang memulihkan (`ok`). Alternatif aman tanpa stop: gunakan `WAHA_BASE_URL` salah di sesi uji terpisah. |
| E11 | **Sesi kembali WORKING & tanpa `device_removed`** | Setelah seluruh mutasi, tunggu ≥60 dtk; poll sesi & log | `GET /api/sessions` → `default` `WORKING`; `docker logs --since 10m clinic-waha | Select-String -Pattern 'device_removed|stream:error|invalid wire|Failed to decode'` → kosong; log app `unhandled|FATAL` → kosong. |
| E12 | **Flag dikembalikan OFF** | `PATCH /api/admin/whatsapp-provider {"sync_labels_to_whatsapp":false}` | `GET` → `syncLabelsToWhatsApp:false`; DB `tenants.sync_labels_to_whatsapp=false`; toggle label berikutnya → `wahaSync:"disabled"`, nol request WAHA. |

**Verifikasi regresi penuh (gate Fase 6):**
```powershell
npm run typecheck
npm run build
npm run check:reuse
npm run check:architecture
npm run check:silent-catch
npx vitest run tests/unit/label-outbound-sync.test.ts tests/unit/label-identity-lid.test.ts tests/unit/v3/waha-label-ban-invariant.test.ts tests/unit/f8-label-lid-identity.test.ts tests/integration/label-events.test.ts tests/integration/admin-customer-label.test.ts tests/integration/labels-admin.test.ts tests/unit/waha-label-cache.test.ts tests/unit/waha-label-resilience.test.ts
npm test
```
Acceptance: semua suite terkait hijau; `npm test` penuh tanpa failure baru (failure pre-existing wajib dibuktikan revert-and-rerun sebelum dinyatakan bukan regresi, `AGENTS.md:76`). Simpan output ke `waha-pin/logs/label-plan-f6-*.txt`.

**Rollback Fase 6:** matikan flag `sync_labels_to_whatsapp=false` (langsung menghentikan seluruh outbound, tanpa deploy); bila overlay bermasalah → rollback container ke anchor `clinic-waha-2026.11.1-lid-<ts>` (Fase 3.6).

---

## FASE 7 — Dokumentasi & penutupan

1. **`docs/KNOWN_ISSUES.md`** — sisipkan entri **#412** di awal bagian (di atas `## 396`, `docs/KNOWN_ISSUES.md:6`): `[WAHA/Label] Sinkronisasi label arah sistem→HP (opt-in) + inbound LID-aware berbasis ID — OPEN (lokal)` berisi: akar masalah (cache in-memory, name matching, overlay belum LID-aware), keputusan G1–G5, risiko App State Baileys `#3198/#3227/#2940` (dicatat sebagai **monitoring saja, tidak upgrade** — G5), residu label duplikat non-kanonik tidak dihapus, tabel `whatsapp_lid_map`, flag `sync_labels_to_whatsapp` default OFF, path plan ini, daftar file berubah. Verifikasi: `Select-String -Path docs\KNOWN_ISSUES.md -Pattern '^## 412\.'` → 1 match.
2. **`docs/FEATURE_INVENTORY.md`** — tambah baris fitur baru (label sync outbound opt-in per tenant + identitas label ID + LID map persisten + endpoint PATCH flag) di tabel fitur/API dan baris kronologi; perbarui deskripsi "Label Reconciliation" (`:267`) bila kini ikut memanggil seam.
3. **`docs/WAHA_LABEL_GUIDANCE.md`** — tulis ulang bagian yang basi: `:11-23` (addLabel deprecated → jelaskan seam opt-in + mapping ID), `:31` (duplikat→mapping ID), `:73-75` (hapus path lama `c:/Users/Ivan/...`, ganti `src/services/label-sync.service.ts`, `src/services/label-identity.service.ts`, `src/routes/admin/customers.subroute.ts`).
4. **`C:\Users\User\Documents\waha-pin\SWITCH-WAHA.md`** — tambah baris image `waha-pin:2026.11.1-lid-label` di tabel `:35-44`, bagian swap (pakai env snapshot, bukan contoh `:75`), rollback anchor baru, catatan residu label non-kanonik, dan guard v4 (`:81-83`). Update juga `verify-pin-lid-contract.js` doc bila perlu.
5. **`CHANGELOG.md`** — entri 2026-12-24 (lokal, belum deploy; flag OFF default).
6. **`docs/SWITCH-WAHA.md`** — tidak ada di repo; **tidak dibuat** (panduan switch tetap di `waha-pin`).
7. Catat: deploy live **di luar scope**; bila nanti live, wajib 2-step verification + WARNING (AGENTS `:119`) dan backup.

**Regression gate Fase 7:** `npm run typecheck` + `npx vitest run tests/unit/v3/waha-label-ban-invariant.test.ts` + `npm run check:architecture` exit 0; semua checklist Fase 6 tervalidasi ulang; tak ada perubahan kode di fase ini.

---

## 4. Risks & rollback (ringkas)

| Risiko | Dampak | Mitigasi / rollback |
|---|---|---|
| **R1** Mutasi App State (label) memicu `device_removed`/`stream:error` (kelas risiko sama #387/Baileys) | Sesi WAHA lokal putus | Hanya di nomor internal (G4); 1 mutasi per langkah + jeda ≥180 dtk (seperti plan pin: `plans/2026-12-15-waha-pin-lid-fix.md:89`); STOP semua mutasi, matikan flag, rollback container ke `waha-pin:2026.11.1-lid` (anchor), catat #412. |
| **R2** Resolver label salah target (tetap PN) | HTTP 201 tetapi HP tidak berubah; asosiasi yatim | Wajib log `targetJid=65154721022180@lid` di overlay; bila PN → STOP & rollback; guard v4 menolak `addChatLabel(jid,` |
| **R3** `addChatLabel` Baileys mengonversi LID→PN internal | Sama seperti R2 | Verifikasi H2 di Fase 0 sebelum build; bila benar mengonversi → STOP, revisi (di luar scope). |
| **R4** `WAHA_WEBHOOKS` container baru kehilangan event label (jebakan `SWITCH-WAHA.md:75`) | Inbound label mati total | Snapshot env & verifikasi `label.chat.*` hadir (Fase 0.5) sebelum swap; verifikasi E1 setelah swap. |
| **R5** Event label non-kanonik diabaikan setelah mapping diberlakukan | Jika owner ternyata memakai ID non-kanonik, inbound diam | Fase 5.2 menetapkan kanonik secara empiris; log `IGNORED waha_label_id=<Y>` memudahkan koreksi mapping (PATCH API) tanpa deploy. |
| **R6** Test lama rusak karena perubahan payload (`dbOnly`) / kontrak label event | Regresi suite | Fase 2.4 menjaga fallback `legacy_name` (DB unavailable / tanpa labelId); Fase 4.8 memperbarui assertion yang memang berubah; full suite di Fase 6. |
| **R7** Flag nyala tak sengaja | Mutasi WAHA tak diinginkan | Default OFF di skema; E12 mengembalikan OFF; semua pemanggil lewat seam yang mengecek flag dulu. |
| **R8** Duplikat nama label tetap ada di WAHA (tidak dihapus) | Kebingungan operator | Mapping ID menetralkan ambiguitas; residu dicatat di #412; penghapusan label = keputusan terpisah (berisiko App State delete) → open question. |
| **R9** `check:reuse` gagal karena `client.ts` membesar | Gate CI merah | Update baseline lewat jalur resmi (Fase 4.1) dengan alasan tertulis; verified `check:reuse` exit 0. |
| **R10** DB offline saat mapping | Inbound jatuh ke fallback nama (degraded) atau skipped (outbound) | Outbound fail-closed (`disabled`/`skipped`); inbound `unavailable` → legacy name + log `DEGRADED` (perilaku setara hari ini). |

**Rollback total (lokal):**
1. `PATCH /api/admin/whatsapp-provider {"sync_labels_to_whatsapp":false}` (instan, tanpa deploy).
2. Container: `docker stop clinic-waha; docker rm clinic-waha; docker rename clinic-waha-2026.11.1-lid-<ts> clinic-waha; docker start clinic-waha` → image `waha-pin:2026.11.1-lid` (sha256 `99c7157b…`).
3. Kode: `git checkout -- <file>` / revert commit fase; migrasi DB aditif (kolom/tabel) aman dibiarkan; bila perlu restore `wa_clinic_db-pre-label-phase1-<ts>.sql`.
4. Volume sesi: restore hanya dengan izin user dari `waha_sessions-pre-label-overlay-<ts>.tar.gz`.

## 5. Pertanyaan terbuka

1. **Label kanonik**: apakah benar yang tampil di HP adalah id `7` (`Hold`) dan id `1` (`hold`) adalah buatan API lama? (Fase 5.2 membuktikan via log `labelId`; keputusan default: **jangan hapus** label non-kanonik — setuju atau ingin dihapus lewat langkah terpisah berisiko?)
2. **Cakupan wiring lifecycle**: plan memanggil seam juga dari `applyLifecycleLabels` (Pending Payment/Repeat Order/New Customer) — apakah boleh, atau outbound dibatasi hanya untuk label `Hold`/`Admin` dulu di iterasi pertama?
3. **UI toggle dashboard** untuk `sync_labels_to_whatsapp`: dikerjakan sekarang (ubah `WhatsAppProviderPanel.tsx` + rebuild dashboard) atau cukup via PATCH API di iterasi lokal ini?
4. **Reconciliation**: apakah reconciliation periodik boleh menulis label ke WAHA untuk semua customer yang di-fix (bisa banyak mutasi saat flag ON), atau dibatasi (mis. maks N per run)?
5. **`whatsapp_lid_map` backfill** dari `GET /api/{session}/lids/` (skrip opsional 2.6): dijalankan `--apply` di lokal sekarang atau `--dry-run` saja?
