# Plan — Perbaikan Paginasi Sinkronisasi Riwayat WhatsApp (WAHA)

- **Tanggal:** 2026-12-14
- **Status:** **FASE 1–6 TERKERJA (2026-12-14, atas persetujuan "jalankan fase 1-6"). Menunggu deploy Fase 7 (approval terpisah).** Catatan implementasi: paginasi diletakkan di modul baru `src/integrations/waha/chat-pagination.ts` (`collectAllChats` + `collectAllChatsStrict`) agar `client.ts` tidak bertambah baris (gate `check:reuse` FILE_SIZE). Pasca-review: gagal jaringan di tengah paginasi kini melempar error (status `failed`), cap `maxChats` memberi warning, mock `getChats` menghormati limit/offset, dan target branch deploy di §7.1 dikoreksi ke `deploy/2026-11-13-merged` (remote `server`). Full suite: 8.918 passed / 3 failed pre-existing (dibuktikan via revert-and-rerun di HEAD bersih).
- **Pemicu:** Banner Live Chat menampilkan `Sinkronisasi Background Berjalan: 6 / 20 chat (0 pesan baru)` padahal WhatsApp asli berisi ribuan chat.
- **Referensi:** `src/integrations/waha/client.ts`, `src/services/waha-history-sync.service.ts`, `docker-compose.yml`, `docs/KNOWN_ISSUES.md` #383.

---

## 0. Ringkasan Eksekutif

Akar masalah **bukan** pada proses simpan pesan, melainkan pada **cara mengambil daftar chat**:
`WahaClient.getChats()` memanggil `GET /api/{session}/chats` **tanpa `limit`**, dan WAHA memberi default **20 chat**. Akibatnya bot hanya melihat 20 dari 1.052 chat yang tersedia di server.

Perbaikan: tambahkan paginasi kanonis di client (`getAllChats`) lalu pakai di seluruh jalur sync. Tidak ada perubahan skema DB, tidak ada dependency baru, tidak menyentuh container WAHA.

**Dampak yang diharapkan:** banner berubah dari `... / 20` menjadi `... / ~1.052`, dan chat ke-21 dst. mulai diproses.

---

## 1. Bukti & Akar Masalah (sudah diverifikasi read-only di produksi)

Dijalankan dari container `app` ke WAHA `default` pada 2026-12-14:

```
GET /api/default/chats                                  → 200, count = 20
GET /api/default/chats?limit=100                        → 200, count = 100
GET /api/default/chats?limit=500&offset=0               → 200, count = 500
GET /api/default/chats?limit=500&offset=500             → 200, count = 500
GET /api/default/chats?limit=500&offset=1000            → 200, count = 52
GET /api/default/chats?limit=500&offset=1500            → 200, count = 0
```

Total chat riil di WAHA: **1.052** (1.050 `@s.whatsapp.net` + 1 channel + 1 broadcast).
Kontrak OpenAPI WAHA: parameter `limit` pada `GET /api/{session}/chats` memiliki **default 20**.
Env WAHA terkonfirmasi: `WAHA_NOWEB_STORE_ENABLED=true`, `WAHA_NOWEB_STORE_FULLSYNC=false`.
DB saat ini: 1.410 conversations / 1.413 customers / 41.633 messages.

**Kesimpulan:** bot hanya meminta 20 chat (1,9% data). `0 pesan baru` adalah konsekuensi karena 20 chat yang sama dibaca berulang dan semuanya sudah ada di DB.

---

## 2. Non-Goals (tidak dikerjakan di plan ini)

1. Tidak mengubah skema Prisma / migrasi database.
2. Tidak menambah dependency npm.
3. Tidak me-restart / mengubah container WAHA.
4. Tidak mengubah `WAHA_NOWEB_STORE_FULLSYNC` (dibahas terpisah di Fase 8, butuh 2-step verification).
5. Tidak menaikkan `messagesPerChat` secara default (tetap 100; dibahas di Fase 6).
6. Tidak menyentuh label WAHA, CAPI, atau alur chatbot AI.

---

## 3. Keputusan Desain

| Keputusan | Alasan |
|---|---|
| Paginasi diletakkan di `WahaClient.getAllChats()` | Pengetahuan "WAHA default limit=20" adalah detail provider; jangan diduplikasi di 3 pemanggil (`service`, `migration`, `cli`). |
| `getChats(options)` tetap ada dan kompatibel | Pemanggil lama tidak langsung rusak; `getAllChats` memakai `this.getChats` sehingga mock test lama tetap bekerja. |
| `pageSize` default 200, `maxChats` default 5.000 | 1.052 chat = 6 request. Aman untuk memori & WAHA. |
| `sortBy=conversationTimestamp&sortOrder=desc` | Urutan deterministik untuk paginasi; terverifikasi diterima WAHA 2026.11.1. |
| Dedupe `id` + guard `added === 0` | Mencegah infinite loop bila provider mengabaikan `offset`. |
| `shouldContinue` untuk pembatalan | Tombol "Batalkan" tetap menghormati token run walau pembatalan terjadi saat fetch halaman. |
| `getAllChats` memakai `this.getChats` (bukan axios langsung) | Mock/test yang meng-override `getChats` tetap berfungsi; tidak ada network nyata di test. |
| Halaman diambil dulu, baru loop proses | `totalChats` di banner langsung benar (bukan bertahap menebak). |

---

## 4. Fase Eksekusi

> Setiap fase ditutup dengan **regression gate**. Jangan lanjut fase berikutnya bila gate merah.

### Fase 1 — Paginasi kanonis di `WahaClient`

**File:** `src/integrations/waha/client.ts`

**1.1** Tambah field opsional pada `WahaChat` (baris 20-24):

```ts
export interface WahaChat {
  id: string;
  name?: string;
  unreadCount?: number;
  /** Timestamp pesan terakhir (detik) — dikirim WAHA, dipakai untuk observabilitas. */
  conversationTimestamp?: number;
}
```

**1.2** Tambah dua interface opsi setelah `WahaChat` (setelah baris 24):

```ts
export interface WahaChatPageOptions {
  /** Jumlah chat per halaman. WAHA default 20 bila tidak diisi — selalu kirim eksplisit. */
  limit?: number;
  /** Offset halaman (default 0). */
  offset?: number;
}

export interface WahaAllChatsOptions {
  /** Ukuran halaman (default 200, diklem 1..1000). */
  pageSize?: number;
  /** Batas aman total chat (default 5000) agar tidak pernah infinite loop. */
  maxChats?: number;
  /** Jeda antar halaman dalam ms (default 100). */
  pageDelayMs?: number;
  /** Callback progres: (jumlah terkumpul, offset berikutnya). */
  onPage?: (collected: number, nextOffset: number) => void;
  /** Callback pembatalan: return false → loop berhenti rapi. */
  shouldContinue?: () => boolean;
}
```

**1.3** Ubah signature interface `IWahaClient` (baris 117):

```ts
  getChats(options?: WahaChatPageOptions): Promise<WahaChat[]>;
```

**1.4** Ganti implementasi `getChats` (baris 1004-1026) dengan:

```ts
  /**
   * Mengambil SATU halaman daftar chat dari WAHA (GET /api/{session}/chats).
   * Tanpa `limit` WAHA hanya mengembalikan 20 chat pertama — selalu kirim limit/offset.
   */
  public async getChats(options: WahaChatPageOptions = {}): Promise<WahaChat[]> {
    if (this.shouldMock) {
      return this.mockChats;
    }

    const fetchTimeout = Math.max(this.timeoutMs, 25000);
    const limit = Math.min(Math.max(Math.trunc(options.limit ?? 20), 1), 1000);
    const offset = Math.max(Math.trunc(options.offset ?? 0), 0);
    try {
      const response = await axios.get(
        `${this.baseUrl}/api/${this.session}/chats`,
        {
          headers: this.headers,
          params: {
            limit,
            offset,
            sortBy: 'conversationTimestamp',
            sortOrder: 'desc',
          },
          timeout: fetchTimeout,
        }
      );
      const payload = response.data?.value ?? response.data;
      return Array.isArray(payload) ? payload : [];
    } catch (error: any) {
      console.warn('[WAHA API WARN] getChats failed/timed out:', error?.response?.data || error.message);
      return [];
    }
  }
```

**1.5** Tambah `getAllChats` tepat setelah `getChats`:

```ts
  /**
   * Mengambil SELURUH chat dengan paginasi. WAHA membatasi 20 chat per halaman
   * bila `limit` tidak dikirim; metode ini menutup celah tersebut.
   * Insiden 2026-12-14: banner "6 / 20 chat (0 pesan baru)".
   */
  public async getAllChats(options: WahaAllChatsOptions = {}): Promise<WahaChat[]> {
    if (this.shouldMock) return this.mockChats;

    const pageSize = Math.min(Math.max(Math.trunc(options.pageSize ?? 200), 1), 1000);
    const maxChats = Math.max(Math.trunc(options.maxChats ?? 5000), pageSize);
    const pageDelayMs = Math.max(Math.trunc(options.pageDelayMs ?? 100), 0);
    const collected: WahaChat[] = [];
    const seenIds = new Set<string>();
    let offset = 0;

    while (collected.length < maxChats) {
      if (options.shouldContinue && !options.shouldContinue()) break;

      const page = await this.getChats({ limit: pageSize, offset });
      if (!page.length) break;

      let added = 0;
      for (const chat of page) {
        const id = String(chat?.id || '').trim();
        if (!id || seenIds.has(id)) continue;
        seenIds.add(id);
        collected.push(chat);
        added++;
        if (collected.length >= maxChats) break;
      }

      offset += page.length;
      options.onPage?.(collected.length, offset);

      // Provider mengabaikan offset / mengembalikan halaman duplikat → berhenti,
      // jangan pernah infinite loop.
      if (added === 0) break;
      if (page.length < pageSize) break;
      if (pageDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, pageDelayMs));
    }

    return collected;
  }
```

**Acceptance Fase 1:**
- `npm run typecheck` hijau.
- `npm run build` hijau.
- Test baru Fase 4 untuk `getAllChats` hijau.
- Tidak ada pemanggil `getChats()` lama yang error (signature opsional).

**Regression gate 1:**
```
npx vitest run tests/unit/waha-retry.test.ts tests/unit/waha-reply-fallback.test.ts tests/unit/waha-client-qr.test.ts
npm run check:reuse
```

---

### Fase 2 — Background full sync memakai seluruh halaman

**File:** `src/services/waha-history-sync.service.ts`

**2.1** Ganti blok baris 228-231:

```ts
        const chats = await client.getChats();
        const totalChats = chats.length;
        initialProgress.totalChats = totalChats;
        this.publishProgress(tenantId, initialProgress);
```

menjadi:

```ts
        // WAHA default limit=20 → WAJIB paginasi agar seluruh chat terbaca.
        const chats = await client.getAllChats({
          pageSize: 200,
          shouldContinue: () => this.syncRunTokens.get(tenantId) === runToken,
          onPage: (collected) => {
            if (this.syncRunTokens.get(tenantId) !== runToken) return;
            initialProgress.totalChats = collected;
            this.publishProgress(tenantId, initialProgress);
          },
        });
        const totalChats = chats.length;
        initialProgress.totalChats = totalChats;
        this.publishProgress(tenantId, initialProgress);

        // Dibatalkan saat masih mengambil daftar chat → tutup rapi, jangan lanjut.
        if (this.syncRunTokens.get(tenantId) !== runToken) {
          initialProgress.status = 'cancelled';
          initialProgress.isSyncing = false;
          this.publishProgress(tenantId, initialProgress);
          return;
        }
```

**2.2** Pastikan `syncedChats` tidak bisa melebihi `totalChats` (tidak ada perubahan kode; guard `continue` tetap). `skippedChats` tetap dihitung per chat.

**Acceptance Fase 2:**
- Test unit `background sync membaca >20 chat` hijau (Fase 4).
- `/sync-status` mengembalikan `totalChats` = jumlah riil chat (bukan 20).
- Tombol Batalkan saat fase fetch menghentikan run dengan `status: 'cancelled'`.

**Regression gate 2:**
```
npx vitest run tests/unit/waha-history-sync.test.ts
```

---

### Fase 3 — Semua pemanggil `getChats()` dimigrasikan

**3.1** `src/services/waha-history-sync.service.ts` baris 482:

```ts
      const chats = await client.getChats();
```
menjadi:
```ts
      // Paginasi penuh: batch offset/limit tetap dipotong di bawah, tetapi
      // daftar sumbernya tidak lagi dibatasi 20 chat oleh WAHA.
      const chats = await client.getAllChats({ pageSize: 200 });
```

**3.2** `src/services/migration.service.ts` baris 216:

```ts
    const chats = await wahaClient.getAllChats({ pageSize: 200 });
```

**3.3** `src/cli/scrape-all.ts` baris 17:

```ts
  const chats = await wahaClient.getAllChats({ pageSize: 200 });
```

**3.4** `src/cli/mock-waha-client.ts`: **tidak perlu diubah** (method dengan parameter lebih sedikit tetap valid terhadap interface). Verifikasi `npm run typecheck`.

**Acceptance Fase 3:**
- `grep -rn "getChats()" src/` hanya menyisakan pemanggilan dengan argumen opsional di test/mock.
- `sync-history` mengembalikan `totalChats` = 1.052 (bukan 20) tanpa error.
- `scrape-all` dan migration tidak error typecheck.

**Regression gate 3:**
```
npx vitest run tests/integration/live-chat-reply.test.ts tests/unit/waha-sync-tenant.test.ts
npm run typecheck
```

---

### Fase 4 — Test adversarial (wajib, bukan happy-path)

**4.1** File baru: `tests/unit/waha-chat-pagination.test.ts`

Gunakan `WahaClient` asli lalu override `getChats` di instance (tanpa network):

```ts
import { describe, it, expect, vi } from 'vitest';
import { WahaClient } from '../../src/integrations/waha/client';

function fakeClient(pages: { limit: number; offset: number }[], total: number) { /* ... */ }
```

Test wajib:
1. **1.052 chat → 3 halaman** (`pageSize=500`): hasil 1.052, offset dipanggil `[0, 500, 1000]`.
2. **Kelipatan pas** (1.000 chat, `pageSize=500`): halaman ke-4 kosong → berhenti, hasil 1.000.
3. **Provider mengabaikan offset** (selalu mengembalikan 20 chat yang sama): hasil 20, **tidak infinite loop**.
4. **Pembatalan** (`shouldContinue` false setelah halaman pertama): hasil hanya halaman pertama.
5. **`maxChats`** (250, pageSize 100): hasil tepat 250, berhenti di tengah halaman.
6. **`getChats` mengirim parameter wajib**: spy `axios.get` dan pastikan
   `params.limit`, `params.offset`, `params.sortBy === 'conversationTimestamp'`,
   `params.sortOrder === 'desc'`.
7. **Response WAHA rusak** (`{}` atau `null`): `getAllChats` → `[]`, tidak crash.

**4.2** Tambah 1 test di `tests/unit/waha-history-sync.test.ts`:

```ts
it('background sync membaca SELURUH halaman (>20) dan totalChats benar', async () => {
  const tenant = 'test-bg-sync-pagination';
  const all = Array.from({ length: 201 }, (_, i) =>
    chat(`6281${String(i).padStart(8, '0')}@c.us`, `C ${i}`)
  );
  // Mock WAJIB menghormati limit/offset — bukan mockResolvedValue statis.
  mockChats.mockImplementation(async (opts?: { limit?: number; offset?: number }) => {
    const limit = opts?.limit ?? 20;
    const offset = opts?.offset ?? 0;
    return all.slice(offset, offset + limit);
  });
  mockMessages.mockResolvedValue([]); // semua chat tanpa pesan valid → skip cepat

  await wahaHistorySyncService.startBackgroundFullSync(50, tenant);

  let status = wahaHistorySyncService.getBackgroundSyncStatus(tenant);
  const deadline = Date.now() + 5000;
  while (status.isSyncing && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 20));
    status = wahaHistorySyncService.getBackgroundSyncStatus(tenant);
  }

  expect(status.status).toBe('completed');
  expect(status.totalChats).toBe(201);   // bukan 20
  expect(status.skippedChats).toBe(201);
});
```

**Acceptance Fase 4:**
- Semua test baru hijau.
- Test lama `waha-history-sync.test.ts` dan `live-chat-reply.test.ts` tetap hijau tanpa melonggarkan assertion.

**Regression gate 4:**
```
npx vitest run tests/unit/waha-chat-pagination.test.ts tests/unit/waha-history-sync.test.ts tests/integration/live-chat-reply.test.ts
npm test
```
Untuk kegagalan yang diklaim pre-existing: wajib revert-and-rerun (kembalikan file ke HEAD, jalankan test yang sama, buktikan tetap gagal).

---

### Fase 5 — Dokumentasi, registry, dan changelog

**5.1** `scripts/module-registry.json`: tambah kapabilitas:

```json
{
  "id": "whatsapp.chat_pagination",
  "title": "Paginasi daftar chat WAHA",
  "description": "Mengambil seluruh chat WAHA dengan limit/offset eksplisit (default WAHA hanya 20 chat) plus guard anti-infinite-loop, dedupe id, pembatalan, dan batas aman.",
  "canonical": "src/integrations/waha/client.ts",
  "exports": ["WahaClient", "WahaChatPageOptions", "WahaAllChatsOptions"],
  "forbiddenDeclarations": [],
  "allowedFiles": ["src/integrations/waha/client.ts"],
  "test": "tests/unit/waha-chat-pagination.test.ts"
}
```

**5.2** Jalankan `npm run docs:modules` (regenerasi `docs/MODULE_INDEX.md`).

**5.3** `docs/KNOWN_ISSUES.md`: tambah entri **#387** (di atas #386) berisi:
- Status **RESOLVED IN SOURCE — MENUNGGU DEPLOY**.
- Gejala banner `6 / 20`, bukti 1.052 chat, akar masalah default limit 20.
- Perbaikan + file.
- Sisa limitasi: WAHA store `FULLSYNC=false` (±3 bulan) dan 100 pesan/chat.

**5.4** `docs/FEATURE_INVENTORY.md` baris 190: ubah deskripsi menjadi
"Mengunduh riwayat percakapan lama dari nomor WhatsApp ke PostgreSQL secara bertahap **dengan paginasi seluruh chat (limit/offset WAHA)** atau penuh."

**5.5** `CHANGELOG.md`: tambah entri di paling atas (tanggal 2026-12-14, format Keep a Changelog) berisi konteks, perubahan, dan verifikasi.

**Acceptance Fase 5:**
- `npx vitest run tests/unit/module-registry.test.ts` hijau.
- `npm run check:reuse` tanpa pelanggaran baru.
- `git diff --stat` hanya menyentuh file yang direncanakan.

---

### Fase 6 — Kejujuran UI (teks modal & batas pesan)

**File:** `packages/admin-dashboard/src/components/livechat/LiveChatSyncModal.tsx`

**6.1** Baris 49-52: tambahkan keterangan sumber data:

```
Sistem akan menarik seluruh daftar chat yang tersedia di server WhatsApp (WAHA),
lalu menyelaraskan riwayatnya ke database bot di latar belakang tanpa mengganggu
chat aktif. Jumlah chat yang tersedia mengikuti penyimpanan WAHA di server.
```

**6.2** Baris 61-63: tambahkan batas pesan:

```
Riwayat Percakapan: hingga 100 pesan terakhir per chat (pesan teks, media,
dan status kirim/baca). Riwayat lebih lama mengikuti retensi server WAHA.
```

**6.3** (Opsional, keputusan terpisah) Naikkan `messagesPerChat` di
`packages/admin-dashboard/src/hooks/useLiveChatBackgroundSync.ts:83` dari `100` ke `300`.
**Jangan lakukan tanpa persetujuan**, karena memperlama sync pertama secara signifikan.

**Acceptance Fase 6:**
- `npm --prefix packages/admin-dashboard run build` hijau.
- `npm run check:ui-reuse` 0 pelanggaran baru.

---

### Fase 7 — Verifikasi live & deploy (butuh persetujuan terpisah)

> Ini **bukan** bagian dari eksekusi otomatis. Deploy standar app-only = 1-step verification. Tidak menyentuh WAHA.

**7.1** Deploy app+worker (WAHA tidak disentuh), branch live yang benar:
```
cd /opt/wa-clinic-bot
git fetch server
git merge --ff-only server/deploy/2026-11-13-merged
bash scripts/deploy-prod.sh
```
Catatan: JANGAN `git pull origin master` — branch live adalah `deploy/2026-11-13-merged` (remote `server`).

**7.2** Trigger sync-full lewat dashboard, lalu cek:
```
GET /api/admin/live-chat/sync-status
```
Harapan: `totalChats` > 1.000 (bukan 20), `isSyncing` berjalan, `status` akhir `completed`.

**7.3** Cek database:
```sql
SELECT COUNT(*) FROM customers WHERE phone = '0';        -- harus 0
SELECT COUNT(*) FROM conversations;
SELECT COUNT(*) FROM messages;
SELECT COUNT(*) FROM conversations c
JOIN (SELECT conversation_id, MAX(created_at) latest FROM messages GROUP BY conversation_id) m
  ON m.conversation_id = c.id
WHERE ABS(EXTRACT(EPOCH FROM (c.last_message_at - m.latest))) > 60; -- drift harus 0
```

**7.4** Catat hasil ke `docs/KNOWN_ISSUES.md` #387 dan `CHANGELOG.md` (status deploy).

**Rollback:** revert commit + `docker compose up -d --no-deps app`. Tidak ada migrasi/skema, jadi rollback aman.

---

### Fase 8 — (TERPISAH, opsional) Perpanjang retensi WAHA

**Bukan** bagian perbaikan bug. Hanya jika klinik butuh riwayat > ±3 bulan.

- Ubah `WAHA_NOWEB_STORE_FULLSYNC=true` (dan `WAHA_NOWEB_STORE_FULL_SYNC=true`) di `docker-compose.yml`.
- Konsekuensi: riwayat ±1 tahun (maks 100K pesan/chat), konsumsi RAM/disk WAHA naik.
- **Butuh restart container WAHA** → risiko sesi WhatsApp. Wajib **2-step verification + warning eksplisit** sesuai `server-access` runbook. Perubahan nilai store setelah QR scan juga berisiko kehilangan riwayat store.
- Rekomendasi: jadwalkan maintenance, backup volume `waha_sessions`, dan siapkan QR di HP klinik.

---

## 5. Matriks Regresi

| Gate | Perintah | Kriteria |
|---|---|---|
| Typecheck | `npm run typecheck` | exit 0 |
| Build backend | `npm run build` | exit 0 |
| Build dashboard (jika Fase 6) | `npm --prefix packages/admin-dashboard run build` | exit 0 |
| Unit paginasi | `npx vitest run tests/unit/waha-chat-pagination.test.ts` | semua lulus |
| Unit sync | `npx vitest run tests/unit/waha-history-sync.test.ts` | semua lulus |
| Integrasi live chat | `npx vitest run tests/integration/live-chat-reply.test.ts` | semua lulus |
| Registry | `npx vitest run tests/unit/module-registry.test.ts` | semua lulus |
| Reuse | `npm run check:reuse` | 0 pelanggaran baru |
| UI reuse | `npm run check:ui-reuse` | 0 pelanggaran baru |
| Full suite | `npm test` | tidak ada failure baru; failure lama wajib dibuktikan pre-existing via revert-and-rerun |

---

## 6. Risiko & Mitigasi

| Risiko | Dampak | Mitigasi |
|---|---|---|
| Sync pertama memproses ~1.052 chat dan bisa lama | Dashboard tetap jalan, tapi proses panjang | Background + tombol Batalkan + progres nyata; `pageSize` 200 & jeda 100 ms |
| WAHA terbebani 6 request daftar + 1.052 request pesan | Latensi WAHA naik | Request sekuensial, jeda antar batch 50 ms yang sudah ada |
| Provider mengabaikan `offset` | Infinite loop | Dedupe `id` + guard `added === 0` |
| Chat baru masuk saat sync (urutan bergeser) | 1–2 chat bisa terlewat di run itu | Dedupe id; run berikutnya menangkap; tidak menggandakan pesan |
| Riwayat >3 bulan tetap tidak muncul | Ekspektasi "semua chat" tidak terpenuhi | Dicatat di UI + KNOWN_ISSUES; Fase 8 terpisah |
| Browser/DB berat saat 100k cek duplikat | Sync lebih lambat | Tetap idempoten; optimasi batch dedupe dicatat sebagai follow-up bila terbukti lambat |

---

## 7. Checklist Persetujuan

- [ ] Setuju paginasi diletakkan di `WahaClient.getAllChats` (bukan loop di service).
- [ ] Setuju `pageSize=200`, `maxChats=5.000`, jeda 100 ms.
- [ ] Setuju tidak menaikkan `messagesPerChat` pada fase ini.
- [ ] Setuju Fase 8 (`FULLSYNC`) ditunda dan diputuskan terpisah.
- [ ] Setuju eksekusi Fase 1–6 (kode + test + dokumentasi).
- [ ] Setuju Fase 7 (deploy app-only) dilakukan setelah semua gate hijau.

**Setelah checklist disetujui, eksekusi dimulai dari Fase 1 dan berhenti di setiap regression gate.**
