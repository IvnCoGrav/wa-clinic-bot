# Plan (REVISI 2) — Sinkronisasi Status Pin WhatsApp → Aplikasi/Dashboard (Request-Driven Targeted + Pre-check Aksi)

Tanggal: 2026-12-15
Status: DRAFT PLAN REVISI 2 (read-only) — menunggu approval user
DEPLOY FREEZE #387: semua kerja lokal; dilarang `git push` / deploy live.

PERUBAHAN DIBANDING REVISI 1:
- TIDAK ADA cron / polling / background scan (dipertahankan).
- Ditambahkan **Ide B (WAJIB)**: pre-check targeted sebelum `PATCH /pin` — baca status WA 1 percakapan; bila sudah sama dengan target, JANGAN panggil WAHA pin/unpin; balas `wahaSync:'already'` + notifikasi "sudah ... di WhatsApp"; state lokal tetap diselaraskan + SSE.
- Fallback terdefinisi saat baca status gagal/unknown: lanjut aksi normal (idempoten), log ringkas, tidak memblokir user.
- Response API ditambah field non-breaking (`wahaSync:'already'`, `wahaAlreadySynced:true`, `status:'already_pinned'|'already_unpinned'`, `message`).
- Hook dashboard `handleTogglePin` menampilkan toast info memakai `useUiFeedback` (bukan alert/confirm).

## 0. Bukti dan keputusan desain
- **WAHA NOWEB tidak mengirim sinyal/webhook pin ke app** (`waha-pin/logs/pin-read-evidence-2026-12-15.md` baris 37-45; `structures/enums.dto.ts:3-36` tanpa event pin; NOWEB events2 tanpa pin; `chats.update` hanya update store `NowebPersistentStore.ts:174-176,543-554`). Nilai `pinned` = timestamp (number) saat ter-pin, `null` saat lepas, absen = undefined.
- `GET /api/{session}/chats` tanpa filter ids/search, default `limit=20`, `merge=true` (`chats.dto.ts:218-244`) → tidak dipakai.
- `POST /api/{session}/chats/overview` body `{pagination:{limit,offset,merge}, filter:{ids:[...]}}` (`chats.controller.ts:85-98`; `chats.dto.ts:263-306`); ids dikonversi via hooks.wid.chat (`session.noweb.core.ts:1831-1840`; `WidToJIDPlugin.ts:10-15`; `jids.ts:52-78`; `phone.ts:20-43` — `@lid` dipertahankan, PN → `@s.whatsapp.net`); `merge:false` filter ids = `whereIn(chats.id, ids)` (`SqlChatMethods.ts:117-119`); hasil memuat `_chat.pinned` (`session.noweb.core.ts:1871-1886`). Default `merge=true` dedupe bisa menyembunyikan LID (`SqlChatMethods.ts:38-62,101-104`) → wajib `merge:false` + ids PN & LID.
- Pemetaan LID targeted: `GET /api/{session}/lids/pn/:phoneNumber` & `/lids/:lid` (`lids.controller.ts:69-109`, `session.noweb.core.ts:2176-2188`) — baca store lokal.
- App: `WahaChat` tanpa pinned (`client.ts:21-25`); `getChats()` tanpa parameter & error→`[]` (`client.ts:1057-1076`); route pin (`livechat-pin.route.ts:27-121`; validasi `:39-45`; lokal+SSE `:48-89`; sync `:91-104`; respons `:106-112`); `togglePinConversation` (`conversation.service.ts:152-182`); `getPinStatus` (`:192-206`); `buildConversationUpdatedPayload` (`:52-78`); `syncPinToWhatsAppForConversation` (`whatsapp-provider.service.ts:434-466`, masih singleton `wahaClient` `:458`); session per tenant `factory.ts:97-119`; flag tenant `schema.prisma:899,904`; SSE hub `live-chat-hub.service.ts:174-192`.
- FE: SSE handler `useLiveChatSse.ts:227-278`, connect `:86-98`, visibility `:637-655`; pilih percakapan `useLiveChatActiveThread.ts:642-645`; `refreshChatItem` & `handleTogglePin` (`useLiveChatThreads.ts:146-160, 239-267`; toast type `:22`); `LiveChatMonitor.tsx:7,48` (`useUiFeedback` → toast/confirm; diteruskan ke hook `:105-140`); tombol reload thread `LiveChatMessagePane.tsx:1148`; Settings flag `Settings.tsx:548`.
- **Desain final**:
  - Trigger A: saat percakapan dibuka/dipilih → `POST /api/admin/live-chat/conversations/:id/pin/refresh` (1 percakapan; targeted).
  - Trigger D: tab visible / SSE reconnect → refresh hanya `selectedIdRef.current`.
  - Trigger C (tanpa UI baru): piggyback tombol reload thread existing bila plumbing mudah.
  - Trigger B (WAJIB): pre-check di `PATCH /pin` sebelum write WAHA; bypass write bila WA sudah sama dengan target; notifikasi toast info; state DB/SSE tetap konsisten.
  - Tidak ada E (batch layar), tidak ada F (overlay) kecuali Fase 0 membuktikan overview bermasalah.
- Aturan nilai: `undefined`/unknown = skip refresh (dan pre-check → fallback normal); `null`/0 = unpin; angka>0 = pin (normalisasi ms vs detik); prioritas baris LID lalu PN. Konflik: refresh/WA menang saat refresh; aksi user tetap target eksplisit; CAS `applyExternalPinState` + grace `pin_state_changed_at` untuk refresh A/D (B tidak memakai grace). Flag `sync_pin_to_whatsapp` OFF atau provider WABA = nol panggilan WAHA. Multi-tenant: `getWahaClientForTenant(tenantId)`, query tenant-scoped. Keamanan: client hanya mengembalikan `{id,pinnedKnown,pinned}` / `{lid,pn}`; payload mentah tidak pernah di-log/disimpan.

## 1. FASE 0 — Verifikasi read-only & baseline
0.1 Baseline: `npm run typecheck`; `npx vitest run tests/unit/whatsapp-pin-sync.test.ts tests/unit/livechat-pin-whatsapp-sync.test.ts tests/unit/waha-pin-protocol-contract.test.ts tests/unit/livechat-pin-degraded.test.ts tests/unit/chat-unread-and-pin.test.ts`; `npm run find:module -- "pin sync whatsapp"`.
0.2 Verifikasi WAHA read-only (JANGAN cetak key/payload mentah):
- GET `/api/<session>` → hanya `status` (`WORKING`).
- POST `/api/<session>/chats/overview` body `{"pagination":{"limit":2,"offset":0,"merge":false},"filter":{"ids":["6288235780925@s.whatsapp.net","65154721022180@lid"]}}` → proyeksikan hanya `{id:_chat.id, hasPinnedKey, pinnedType}`; acceptance kedua baris muncul, tanpa field sensitif tercetak.
- GET `/api/<session>/lids/pn/6288235780925` & `/lids/65154721022180%40lid` → proyeksikan `{hasLid, lidSuffix, pnSuffix}`.
- Uji id PN `@c.us` di filter; simpan ringkasan tersanitasi `waha-pin/logs/pin-reverse-targeted-fase0.txt`.
- Bila overview gagal/berbeda dari source → STOP & laporkan; pertimbangkan opsi F (overlay) sebelum lanjut.
0.3 (izin user; aksi di HP) user pin lalu unpin chat uji dari HP → panggil overview targeted → catat nilai `pinned` baris PN vs LID & satuan ms/detik. Bila belum bisa: lanjut dengan prioritas LID + validasi wajib Fase 5.
0.4 Verifikasi FE read-only poin trigger: `useLiveChatActiveThread.ts:642-645`, `useLiveChatSse.ts:86-98,637-655`, `useLiveChatThreads.ts:22,146-160,239-267`, `LiveChatMonitor.tsx:7,48,105-140`, `components/common/UiFeedback` (useUiFeedback/toast), `LiveChatMessagePane.tsx:1148`, `Settings.tsx:548`.

Regression gate Fase 0: baseline hijau; 0.2–0.3 tercatat; nol mutasi DB/WAHA/repo.

## 2. FASE 1 — Data & State Machine
1.1 Migrasi `prisma/migrations/20261215120000_add_conversation_pin_state_changed_at/migration.sql`:
```sql
ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "pin_state_changed_at" TIMESTAMP(3);
```
1.2 `prisma/schema.prisma` setelah `pinned_at` (baris 206): `pin_state_changed_at DateTime?`. `npm run prisma:generate` (JANGAN `--no-engine`), terapkan lokal `npx prisma migrate deploy` (setelah approval), drift check `npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --script` → `-- This is an empty migration.`
1.3 `conversation.service.ts` `togglePinConversation` (`:152-182`): tambah `pin_state_changed_at: new Date()` di data update + fallback memory.
1.4 Tambah `applyExternalPinState` di `ConversationService` (setelah `getPinStatus` `:192-206`):
```ts
public async applyExternalPinState(
  conversationId: string,
  tenantId: string,
  target: { isPinned: boolean; pinnedAt: Date | null },
  expected: { isPinned: boolean; pinnedAt: Date | null; pinStateChangedAt: Date | null }
): Promise<{ outcome: 'updated' | 'conflict' | 'not_found' | 'error'; conversation?: any }> {
  const now = new Date();
  try {
    const res = await prisma.conversation.updateMany({
      where: {
        id: conversationId,
        tenant_id: tenantId,
        is_pinned: expected.isPinned,
        pinned_at: expected.pinnedAt,
        pin_state_changed_at: expected.pinStateChangedAt,
      },
      data: {
        is_pinned: target.isPinned,
        pinned_at: target.isPinned ? target.pinnedAt : null,
        pin_state_changed_at: now,
      },
    });
    if (res.count === 0) {
      const exists = await prisma.conversation.findFirst({
        where: { id: conversationId, tenant_id: tenantId },
        select: { id: true },
      });
      return { outcome: exists ? 'conflict' : 'not_found' };
    }
    const updated = await prisma.conversation.findFirst({
      where: { id: conversationId, tenant_id: tenantId },
    });
    if (!updated) return { outcome: 'not_found' };
    setMemoryConversation(conversationId, updated);
    return { outcome: 'updated', conversation: updated };
  } catch (error) {
    console.warn('[Conversation Service] applyExternalPinState DB error:', (error as Error)?.message);
    return { outcome: 'error' };
  }
}
```
1.5 Test `tests/unit/conversation-pin-apply.test.ts`: CAS cocok/diff/conflict/tenant lain/DB error/unpin `pinned_at:null`/toggle set `pin_state_changed_at`.

Regression gate Fase 1: typecheck; `npx vitest run tests/unit/conversation-pin-apply.test.ts tests/unit/chat-unread-and-pin.test.ts tests/unit/livechat-pin-whatsapp-sync.test.ts tests/unit/livechat-pin-degraded.test.ts` hijau; drift empty.

## 3. FASE 2 — Kontrak baca targeted WahaClient + tenant-scoped pin write
2.1 `src/integrations/waha/client.ts` tipe baru (setelah `WahaChat` baris 25):
```ts
export interface WahaPinRow { id: string; pinnedKnown: boolean; pinned: number | null; }
export type WahaPinReadResult = { ok: true; rows: WahaPinRow[] } | { ok: false; rows: []; error: string };
export type WahaLidLookupResult =
  | { ok: true; lid: string | null; pn: string | null }
  | { ok: false; error: string };
```
2.2 Tambah metode di `WahaClient` (dekat `getChats` `:1057`; jangan ubah `getChats()` lama):
```ts
public async getChatPinsByIds(chatIds: string[]): Promise<WahaPinReadResult> {
  const unique = Array.from(new Set(chatIds.map((s) => String(s || '').trim()).filter(Boolean)));
  const maxIds = parseInt(process.env.PIN_SYNC_MAX_TARGET_IDS || '8', 10);
  if (unique.length === 0) return { ok: false, rows: [], error: 'Tidak ada chat id target.' };
  if (unique.length > maxIds) return { ok: false, rows: [], error: `Target chat melebihi batas (${maxIds}).` };
  if (this.shouldMock) {
    const rows: WahaPinRow[] = unique.map((id) => {
      const known = this.mockPinnedChats.has(id) || this.mockPinnedChats.has(`${id.replace(/@.*$/, '')}@c.us`);
      return { id, pinnedKnown: known, pinned: known ? Date.now() : null };
    });
    return { ok: true, rows };
  }
  try {
    const response = await axios.post(
      `${this.baseUrl}/api/${this.session}/chats/overview`,
      { pagination: { limit: unique.length, offset: 0, merge: false }, filter: { ids: unique } },
      { headers: this.headers, timeout: Math.max(this.timeoutMs, 15000) }
    );
    const raw = Array.isArray(response.data) ? response.data : (response.data?.value || []);
    const rows: WahaPinRow[] = raw
      .map((summary: any) => {
        const chat = summary?._chat || {};
        const id = typeof chat.id === 'string' ? chat.id : '';
        const hasKey = Object.prototype.hasOwnProperty.call(chat, 'pinned') && chat.pinned !== undefined;
        const num = hasKey && chat.pinned !== null ? Number(chat.pinned) : null;
        return { id, pinnedKnown: hasKey, pinned: hasKey && num !== null && Number.isFinite(num) ? num : null };
      })
      .filter((r: WahaPinRow) => Boolean(r.id));
    return { ok: true, rows };
  } catch (error: any) {
    console.warn('[WAHA API WARN] getChatPinsByIds gagal:', error?.response?.status || error?.code || 'error');
    return { ok: false, rows: [], error: 'Status pin WAHA tidak dapat dibaca.' };
  }
}

public async getLidLookupForPhone(phoneDigits: string): Promise<WahaLidLookupResult> {
  const digits = String(phoneDigits || '').replace(/\D/g, '');
  if (!digits) return { ok: false, error: 'Nomor tidak valid.' };
  if (this.shouldMock) return { ok: true, lid: null, pn: `${digits}@c.us` };
  try {
    const response = await axios.get(`${this.baseUrl}/api/${this.session}/lids/pn/${encodeURIComponent(digits)}`, {
      headers: this.headers, timeout: Math.max(this.timeoutMs, 10000),
    });
    const lid = typeof response.data?.lid === 'string' && response.data.lid.includes('@lid') ? response.data.lid.trim() : null;
    const pn = typeof response.data?.pn === 'string' ? response.data.pn.trim() : null;
    return { ok: true, lid, pn };
  } catch (error: any) {
    console.warn('[WAHA API WARN] getLidLookupForPhone gagal:', error?.response?.status || error?.code || 'error');
    return { ok: false, error: 'Pemetaan LID WAHA tidak dapat dibaca.' };
  }
}

public async getLidLookupForLid(lid: string): Promise<WahaLidLookupResult> {
  const raw = String(lid || '').trim();
  if (!raw.includes('@lid')) return { ok: false, error: 'LID tidak valid.' };
  if (this.shouldMock) return { ok: true, lid: raw, pn: null };
  try {
    const response = await axios.get(`${this.baseUrl}/api/${this.session}/lids/${encodeURIComponent(raw)}`, {
      headers: this.headers, timeout: Math.max(this.timeoutMs, 10000),
    });
    const outLid = typeof response.data?.lid === 'string' ? response.data.lid.trim() : raw;
    const pn = typeof response.data?.pn === 'string' ? response.data.pn.trim() : null;
    return { ok: true, lid: outLid.includes('@lid') ? outLid : raw, pn };
  } catch (error: any) {
    console.warn('[WAHA API WARN] getLidLookupForLid gagal:', error?.response?.status || error?.code || 'error');
    return { ok: false, error: 'Pemetaan LID WAHA tidak dapat dibaca.' };
  }
}
```
2.3 `src/services/whatsapp-provider.service.ts`:
- import `getWahaClientForTenant` dari `../integrations/whatsapp/factory`.
- `syncPinToWhatsAppForConversation` (`:434-466`): query tenant select `{ sync_pin_to_whatsapp: true, whatsapp_provider: true }`; bila `!sync_pin_to_whatsapp` → `disabled`; bila `whatsapp_provider === 'WABA'` → `{ status:'disabled' }`; ganti `wahaClient.pinChat(chatId, pin)` (`:458`) → `const client = await getWahaClientForTenant(tenantId); const ok = client.pinChat ? await client.pinChat(chatId, pin) : false;`.
2.4 Test `tests/unit/waha-pin-targeted-read.test.ts`: body/URL overview benar; `merge:false`; limit = jumlah id; guard > max ids → `ok:false` tanpa axios; strip `tcToken`/`contactPrimaryIdentityKey`/payload mentah dari hasil & log; HTTP 500/timeout → `ok:false`; `/lids` parsing + error `ok:false`.
Update `tests/unit/whatsapp-pin-sync.test.ts`: tambah kasus `whatsapp_provider:'WABA'` → disabled; test lama tetap (mock tanpa field = bukan WABA); spy `getWahaClientForTenant` untuk tenant-scoped.

Regression gate Fase 2: typecheck; `npx vitest run tests/unit/waha-pin-targeted-read.test.ts tests/unit/whatsapp-pin-sync.test.ts tests/unit/waha-pin-protocol-contract.test.ts` hijau; `npm run check:architecture` tanpa pelanggaran baru.

## 4. FASE 3 — Domain helper + layanan targeted (refresh A/D + precheck B)
3.1 `src/domain/pin-state.ts`:
```ts
export type NormalizedWahaPin =
  | { known: false }
  | { known: true; isPinned: true; pinnedAt: Date | null }
  | { known: true; isPinned: false; pinnedAt: null };

export function normalizeWahaPinnedValue(input: { pinnedKnown: boolean; pinned: number | null }): NormalizedWahaPin {
  if (!input.pinnedKnown) return { known: false };
  if (input.pinned === null || input.pinned === 0) return { known: true, isPinned: false, pinnedAt: null };
  if (!Number.isFinite(input.pinned) || input.pinned < 0) return { known: false };
  const ms = input.pinned >= 1e12 ? input.pinned : input.pinned >= 1e9 ? input.pinned * 1000 : null;
  return { known: true, isPinned: true, pinnedAt: ms !== null ? new Date(ms) : null };
}

export function buildPinTargetJids(phone: string): { pnJids: string[]; lidJid: string | null; digits: string; isLidPhone: boolean } {
  const raw = String(phone || '').trim();
  const isLidPhone = raw.endsWith('@lid');
  const digits = raw.replace(/@.*$/, '').replace(/\D/g, '');
  return {
    digits, isLidPhone,
    pnJids: isLidPhone || !digits ? [] : [`${digits}@s.whatsapp.net`, `${digits}@c.us`],
    lidJid: isLidPhone && digits ? `${digits}@lid` : null,
  };
}

export function resolveAuthoritativePinRow(
  rows: Map<string, { pinnedKnown: boolean; pinned: number | null }>,
  args: { pnJids: string[]; lidJid: string | null }
): { row: { id: string; pinnedKnown: boolean; pinned: number | null }; source: 'lid' | 'pn' } | null {
  if (args.lidJid) {
    const lidRow = rows.get(args.lidJid);
    if (lidRow && lidRow.pinnedKnown) return { row: { id: args.lidJid, ...lidRow }, source: 'lid' };
  }
  for (const jid of args.pnJids) {
    const pnRow = rows.get(jid);
    if (pnRow && pnRow.pinnedKnown) return { row: { id: jid, ...pnRow }, source: 'pn' };
  }
  return null;
}
```
3.2 `src/services/pin-sync.service.ts` (baru; jalankan `npm run find:module -- "pin sync whatsapp"` dulu; daftarkan capability & `npm run docs:modules` bila registry mewajibkan):
- Helper internal `readWaPinStateForConversation(tenantId, conversationId)` — single-flight map `${tenantId}:${conversationId}`:
  1. `prisma.tenant.findUnique({ where:{ id: tenantId }, select:{ sync_pin_to_whatsapp:true, whatsapp_provider:true } })`; tidak ada / flag false / `whatsapp_provider === 'WABA'` → `{ status:'disabled' }`.
  2. `prisma.conversation.findFirst({ where:{ id: conversationId, tenant_id: tenantId }, select:{ id:true, is_pinned:true, pinned_at:true, pin_state_changed_at:true, customer:{ select:{ phone:true } } } })`; tidak ada → `not_found`; DB error → `unavailable`.
  3. Tanpa phone → `{ status:'unknown', conversation }`.
  4. `buildPinTargetJids(phone)`; jika PN → `client.getLidLookupForPhone(digits)` (cache TTL `PIN_LID_CACHE_SECONDS` default 300, key `${tenantId}:${digits}`); `ok:false` → `unavailable`; `lid` ada → set `lidJid`; jika `isLidPhone` → opsional `getLidLookupForLid(lidJid)` untuk pnJids fallback (gagal → lanjut LID saja).
  5. `ids` final unik DM saja (≤4); `client.getChatPinsByIds(ids)`; `ok:false` → `unavailable`.
  6. `resolveAuthoritativePinRow` + `normalizeWahaPinnedValue`; null/!known → `{ status:'unknown', conversation }`; else `{ status:'known', waIsPinned, source, conversation }`.
  - Tidak pernah menulis DB, tidak memakai grace, tidak pernah melempar; tidak pernah memanggil `getChats`/`conversation.findMany`.
- `refreshConversationPin(tenantId, conversationId)` (A/D): pakai read; `disabled/not_found/unavailable/unknown` → kembalikan status; `known` → bila lokal sama → `unchanged`; bila `conv.pin_state_changed_at` dalam grace `PIN_SYNC_GRACE_SECONDS` (default 30) → `skipped_recent`; else `conversationService.applyExternalPinState(...)`; `updated` → publish SSE `conversation.updated` payload `buildConversationUpdatedPayload(out.conversation)` (try/catch + `logBestEffortError`).
- **Baru** `precheckPinAction(tenantId, conversationId, targetIsPinned)`:
```ts
export type PinPrecheckResult =
  | { status: 'disabled' }
  | { status: 'not_found' }
  | { status: 'unavailable' }
  | { status: 'unknown' }
  | { status: 'already'; waIsPinned: boolean; source?: 'lid' | 'pn' }
  | { status: 'differs'; waIsPinned: boolean; source?: 'lid' | 'pn' };
```
  implementasi: panggil `readWaPinStateForConversation`; `known` → `waIsPinned === targetIsPinned ? {status:'already',...} : {status:'differs',...}`; **tanpa grace, tanpa DB write, tanpa SSE**.
- Log ringkas tanpa PII: `[PIN REFRESH]` / `[PIN PRECHECK] tenant=... conv=... status=...` (tanpa nomor/LID/objek chat).
3.3 Test:
- `tests/unit/pin-state.test.ts`: normalisasi ms/detik/null/0/negatif/NaN/absen; `buildPinTargetJids` semua format; `resolveAuthoritativePinRow` (LID menang, fallback PN `@s.whatsapp.net` lalu `@c.us`, LID tanpa kunci → fallback, tidak ada → null).
- `tests/unit/conversation-pin-refresh.test.ts`: anti-boros (spy `getChats`/`getChatsPinPage`/`prisma.conversation.findMany` tidak pernah dipanggil); LID priority + stale PN; undefined skip; flag OFF tanpa WAHA; tenant isolation; WAHA error `unavailable`; grace `skipped_recent`; CAS conflict tanpa SSE; idempotensi unchanged; single-flight; LID cache TTL; payload sensitif tak bocor.
- `tests/unit/pin-precheck-service.test.ts`: status disabled/not_found/unavailable/unknown/already/differs; **tanpa grace**; tidak menulis DB/SSE; single-flight; tidak scan list.

Regression gate Fase 3: typecheck; `npx vitest run tests/unit/pin-state.test.ts tests/unit/conversation-pin-refresh.test.ts tests/unit/pin-precheck-service.test.ts tests/unit/conversation-pin-apply.test.ts tests/unit/waha-pin-targeted-read.test.ts` hijau; `check:reuse`/`check:architecture` tanpa baseline baru.

## 5. FASE 4 — Route on-demand + pre-check di PATCH + FE (TANPA cron)
4.1 `src/routes/admin/livechat-pin.route.ts`:
- Import `pinSyncService` + tipe `PinPrecheckResult` (dari `../../services/pin-sync.service`), `logBestEffortError` sudah ada (`:6`).
- Di `togglePinConversationHandler`, **setelah** validasi `isPinned` boolean (`:39-45`) dan **sebelum** `togglePinConversation` (`:48`):
```ts
let precheck: PinPrecheckResult = { status: 'unknown' };
try {
  precheck = await pinSyncService.precheckPinAction(tenantId, id, isPinned);
} catch (precheckErr) {
  logBestEffortError('livechat.pin_precheck', precheckErr);
  precheck = { status: 'unavailable' };
}
```
- Blok lokal existing (`togglePinConversation`, `getPinStatus`, penanganan 404/503/degraded, publish hub `:48-89`) tetap; early-return degraded/404/503 menghentikan sebelum precheck branch & sync WAHA.
- Setelah publish hub (`:81-89`) dan **sebelum** blok sync (`:91-104`):
```ts
if (precheck.status === 'already') {
  return reply.status(200).send({
    success: true,
    isPinned: updated.is_pinned,
    wahaSync: 'already',
    wahaAlreadySynced: true,
    status: isPinned ? 'already_pinned' : 'already_unpinned',
    message: isPinned
      ? 'Percakapan sudah disematkan di WhatsApp.'
      : 'Percakapan sudah tidak disematkan di WhatsApp.',
  });
}
if (precheck.status === 'unknown' || precheck.status === 'unavailable') {
  console.warn(`[PIN PRECHECK] tenant=${tenantId} conv=${id} status=${precheck.status} -> fallback aksi normal`);
}
```
- `differs`/`unknown`/`unavailable`/`disabled`/`not_found` lanjut ke blok sync existing (`:94-104`) & respons existing (`:106-112`) tanpa perubahan field (`success`, `isPinned`, `wahaSync:'ok'|'failed'|'disabled'`, `wahaSyncError?`, `message`).
- Route baru `POST /api/admin/live-chat/conversations/:id/pin/refresh`:
```ts
fastify.post('/api/admin/live-chat/conversations/:id/pin/refresh', async (request, reply) => {
  const { id } = request.params as { id: string };
  const tenantId = resolveSessionTenantId(request);
  try {
    const result = await pinSyncService.refreshConversationPin(tenantId, id);
    if (result.status === 'not_found') {
      return reply.status(404).send({ success: false, error: 'Percakapan tidak ditemukan.' });
    }
    return reply.status(200).send({ success: true, ...result });
  } catch (err: any) {
    logRouteError(request, err, 'admin.livechat.pin_refresh');
    return reply.status(500).send({ success: false, error: err?.message || 'Gagal menyegarkan status sematan.' });
  }
});
```
- **Tidak ada** cron / `background-crons` / `cron.service` / env interval.
4.2 FE `packages/admin-dashboard/src/hooks/useLiveChatThreads.ts`:
- `handleTogglePin` (`:239-267`): setelah update state + sortChats (`:253-262`), ganti bagian toast (`:263`) menjadi:
```ts
if (res?.wahaSync === 'already' || res?.wahaAlreadySynced) {
  toast(
    res?.message ||
      (newPinned
        ? 'Percakapan sudah disematkan di WhatsApp.'
        : 'Percakapan sudah tidak disematkan di WhatsApp.'),
    'info'
  );
  return;
}
toast(newPinned ? 'Percakapan disematkan di atas.' : 'Sematan percakapan dilepas.', 'success');
```
- Tambah `refreshPinState(conversationId)` (best-effort, tanpa toast error) → `POST /api/admin/live-chat/conversations/:id/pin/refresh`; bila status `updated`/`unchanged` dengan `typeof res.isPinned === 'boolean'` → update item chats + `sortChats`; expose dari hook.
4.3 Wiring `LiveChatMonitor.tsx` (`:105-140`,`:188-240`): teruskan `refreshPinState` ke `useLiveChatActiveThread` & `useLiveChatSse` (param opsional baru).
4.4 `useLiveChatActiveThread.ts` effect selectedId (`:642-645`): setelah `loadThread(selectedId)` panggil `refreshPinState?.(selectedId)` (guard ref agar sekali per id).
4.5 `useLiveChatSse.ts`: di `onStatusChange` `wasDisconnected && connected` (`:91-97`) dan `handleVisibilityChange` visible + `sseConnectedRef.current` (`:644-649`): bila `selectedIdRef.current` panggil `refreshPinState?.(selectedIdRef.current)`. Optional piggyback `LiveChatMessagePane.tsx:1148` bila prop mudah.
4.6 `Settings.tsx` (~`:548`): wording flag dua arah (dashboard → WA; pin dari HP muncul saat percakapan dibuka/disertai pre-check aksi). Tanpa ubah struktur UI.
4.7 `.env.example` (opsional, default di kode): `PIN_SYNC_MAX_TARGET_IDS=8`, `PIN_SYNC_GRACE_SECONDS=30`, `PIN_LID_CACHE_SECONDS=300`. Tidak ada env cron.
4.8 Test:
- `tests/unit/livechat-pin-precheck.test.ts`: sudah unpinned + PATCH false → sync/`client.pinChat` tidak dipanggil, 200 `wahaSync:'already'`, `wahaAlreadySynced:true`, `status:'already_unpinned'`, message "sudah tidak disematkan di WhatsApp", `isPinned:false`, SSE sekali, DB updateMany target false; sudah pinned + PATCH true → `already_pinned`; beda → sync terpanggil `wahaSync:'ok'` tanpa field already; unknown/unavailable → fallback sync terpanggil; service throw → fallback; flag OFF → tanpa WAHA `wahaSync:'disabled'`; provider WABA → disabled; tenant lain/tidak ada → 404; body invalid → 400 tanpa precheck.
- `tests/unit/livechat-pin-refresh-route.test.ts`: 200 updated/unchanged/disabled/unavailable, 404 not_found, throw → 500; auth; app boot `app.ready()` tidak bentrok route.
- Update `tests/unit/livechat-pin-whatsapp-sync.test.ts`: `vi.spyOn(pinSyncService, 'precheckPinAction').mockResolvedValue({ status: 'disabled' })` di `beforeEach`; tambah kasus `already` tidak memanggil `syncPinToWhatsAppForConversation`.
- Update `tests/unit/livechat-pin-degraded.test.ts`: mock/izinkan precheck `'unavailable'` sehingga kasus degraded/400 tetap fokus.
- Dashboard: `npm run typecheck` + `npm run build` di `packages/admin-dashboard`.

Regression gate Fase 4: `npm run typecheck`; `npm run build`; dashboard build; `npx vitest run tests/unit/livechat-pin-precheck.test.ts tests/unit/livechat-pin-refresh-route.test.ts tests/unit/livechat-pin-whatsapp-sync.test.ts tests/unit/livechat-pin-degraded.test.ts` hijau; `check:architecture` & `check:silent-catch` PASS.

## 6. FASE 5 — Uji integrasi lokal terkontrol (flag ON sementara)
Syarat: approval user; deploy freeze; 1 chat uji; flag dikembalikan OFF; jangan matikan container WAHA.
5.1 Catat awal: flag, DB chat uji, overview targeted PN+LID (proyeksi saja).
5.2 Nyalakan flag lokal `sync_pin_to_whatsapp=true`.
5.3 Uji B (inti):
- HP unpin → dashboard masih pinned → klik Unpin → 200 `{wahaSync:'already', wahaAlreadySynced:true, status:'already_unpinned'}`, toast info "Percakapan sudah tidak disematkan di WhatsApp.", DB `is_pinned=false, pinned_at=null`; **log WAHA tidak menampilkan request `POST .../chats/.../pin|unpin` baru**.
- HP pin → dashboard unpinned → klik Pin → `already_pinned` + toast + tanpa request write WAHA.
- HP pin → dashboard unpinned (setelah refresh A) → klik Unpin → `wahaSync:'ok'`, request unpin terkirim, HP lepas.
- HP unpin → dashboard pinned → klik Pin → `wahaSync:'ok'`, request pin terkirim, HP ter-pin.
5.4 Uji A: HP pin/unpin → buka/pilih percakapan (atau tab visible/SSE reconnect) → `PIN REFRESH status=updated`, DB & dashboard berubah ≤1 request overview ids.
5.5 Diamkan dashboard 2–3 menit → nol request pin/overview dari app.
5.6 Flag OFF: buka percakapan → `disabled` tanpa WAHA; PATCH pin → `wahaSync:'disabled'`, tanpa panggilan baca/tulis WAHA, pin internal normal.
5.7 WAHA error aman: unit test (`unavailable`); live hanya via mock/proxy (jangan matikan WAHA).
5.8 Kembalikan flag OFF; simpan bukti tersanitasi `waha-pin/logs/pin-reverse-fase5.txt`.

Regression gate Fase 5: semua skenario lulus; sesi WAHA `WORKING`; 0 `device_removed`; nol background check.

## 7. FASE 6 — Dokumentasi & regression gate penuh
6.1 `docs/KNOWN_ISSUES.md` #387: perbarui poin 4 & 9(c) → sinkron balik request-driven targeted (A/D) + pre-check aksi B (bypass write WAHA bila WA sudah sesuai target, `wahaSync:'already'` + `wahaAlreadySynced`/`status`, fallback unknown/unavailable → tetap kirim aksi, flag OFF = nol panggilan WAHA, tanpa polling/cron, WAHA tetap tidak mengirim event pin). Batasan: perubahan HP untuk chat yang tidak dibuka tidak otomatis tampil sampai dibuka/disertai aksi; `pinned` undefined = skip; prioritas LID; tanpa ubah overlay.
6.2 `docs/FEATURE_INVENTORY.md`: update baris fitur pin (~176) + riwayat 2026-12-15; jumlah cron tidak berubah. Bila capability baru di `scripts/module-registry.json`, `npm run docs:modules`.
6.3 `CHANGELOG.md`: entri 2026-12-15 (konteks, lapisan DB/service/client/route/FE, response API baru, fallback, env opsional, verifikasi, deploy freeze).
6.4 Update file plan dengan checklist + bukti.
6.5 Regression gate penuh: `npm run typecheck`, `npm run build`, dashboard build, `check:reuse`, `check:architecture`, `check:silent-catch`, vitest semua pin test lama+baru, `npm test` penuh (pre-existing dibuktikan revert-and-rerun), `npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --script` → empty.
6.6 `git push`/deploy DILARANG (freeze #387); lapor + minta keputusan pencabutan freeze.

## 8. Risks & Rollback
- R1 Boros resource → targeted read 1 percakapan; guard `PIN_SYNC_MAX_TARGET_IDS=8`; test anti-boros; tanpa cron. Rollback: revert hook FE/route atau matikan flag.
- R2 Race pre-check vs HP/klik lain → pre-check read-only tanpa grace; write PATCH idempoten target; CAS/grace hanya di refresh A/D; single-flight read; tanpa loop.
- R3 Wrong target karena baca basi/unknown → hanya `known && waIsPinned === target` yang memicu `already`; `unknown`/`unavailable` fallback normal write. Prioritas LID + undefined skip.
- R4 Kebocoran token LID → client hanya field minimal; log status/kode saja; test spy.
- R5 WAHA down/timeout → read gagal → fallback write tetap jalan; write gagal → `wahaSync:'failed'`; tidak crash.
- R6 Multi-tenant/sesi → `getWahaClientForTenant`; conversation tenant-scoped; test isolasi.
- R7 Flag OFF tak sengaja memanggil WAHA → precheck/refresh disabled sebelum lookup client; test flag OFF.
- R8 Migrasi → kolom nullable additive; rollback lokal `DROP COLUMN IF EXISTS pin_state_changed_at`.
- R9 Breaking klien lama → field lama dipertahankan; `wahaSync:'already'` + field tambahan non-breaking; test route lama diperbarui dengan mock precheck.
- Rollback cepat: flag tenant OFF → precheck/refresh `disabled`, PATCH internal saja; revert kode FE/route bila perlu; overlay WAHA tidak disentuh.

## 8b. Progres Eksekusi (diperbarui 2026-12-15 08:48Z — PAUSED, dilanjutkan besok)

Status: **Fase 0–4 SELESAI; Fase 5 sedang berjalan (Tahap 1 selesai), Fase 6 belum.**
DEPLOY FREEZE #387 masih aktif.

- [x] **Fase 0** — baseline hijau; `POST /chats/overview` targeted 2 id (PN+LID, merge=false) mengembalikan 2 baris + `_chat.pinned` (201, 3.060 byte); `/lids/pn` & `/lids/:lid` 54 byte; `@c.us` terkonversi ke `@s.whatsapp.net`; FE path terkonfirmasi (catatan: `LiveChatMessagePane:1148` = tombol "Coba Lagi", piggyback C dilewati; wording flag di `Settings.tsx:535-538`). 0.3 terverifikasi: pin dari HP → baris **LID** berisi timestamp ms (`1797322309877`), PN `null`; unpin HP → keduanya `null`.
- [x] **Fase 1** — migrasi `20261215120000_add_conversation_pin_state_changed_at` diterapkan lokal (drift check empty); `pin_state_changed_at` di schema; `togglePinConversation` set kolom; `conversationService.applyExternalPinState` CAS (fail-closed, tidak throw); test `conversation-pin-apply.test.ts` 9 lulus; tripwire `conversation-pin-migration.test.ts` diperbarui.
- [x] **Fase 2** — `WahaClient.getChatPinsByIds` (guard `PIN_SYNC_MAX_TARGET_IDS=8`, merge=false, sanitasi field sensitif), `getLidLookupForPhone`, `getLidLookupForLid`; `syncPinToWhatsAppForConversation` pakai `getWahaClientForTenant(tenantId)` + gate provider WABA; test `waha-pin-targeted-read` 18 + `whatsapp-pin-sync` 18 lulus; architecture 58/58 baseline (0 baru). Catatan: `client.ts` +82 baris → `check:reuse` naik 1 (baseline 185→186) — **diurus di Fase 6** dengan `--allow-increase` + alasan resmi & catatan known-issues.
- [x] **Fase 3** — `src/domain/pin-state.ts` + `src/services/pin-sync.service.ts` (read targeted single-flight, cache LID TTL 300 dtk, refresh A/D dengan grace 30 dtk + CAS + SSE `conversation.updated`, `precheckPinAction` B tanpa grace/tulis/SSE); modul didaftarkan di `scripts/module-registry.json` (+2 capability) dan `docs/MODULE_INDEX.md` diregenerasi (59→61); test `pin-state` 24 + `conversation-pin-refresh` 28 + `pin-precheck-service` 17 = 69 baru (total 96 lulus); typecheck/architecture/silent-catch hijau.
- [x] **Fase 4** — route `src/routes/admin/livechat-pin.route.ts`: pre-check sebelum toggle; branch `already` → 200 `{success,isPinned,wahaSync:'already',wahaAlreadySynced:true,status:'already_pinned'|'already_unpinned',message}`; fallback `unknown/unavailable` → alur normal + warn; route baru `POST /api/admin/live-chat/conversations/:id/pin/refresh` (RBAC ikut scope `/api/admin/live-chat`); FE `useLiveChatThreads` toast info already + `refreshPinState`; wiring `useLiveChatActiveThread` (selectedId sekali), `useLiveChatSse` (reconnect/visible selectedId), `LiveChatMonitor`, wording dua arah di `Settings.tsx` + `WhatsAppProviderPanel.tsx`; `.env.example` +3 env; test route precheck 9 + refresh 7 + update 2 file lain = 28 lulus; backend+dashboard build & all gate exit 0 (catch FE diberi `safe-catch-ok`).
- [x] **Fase 5 (SELESAI 2026-12-16)** — flag ON lewat API+DB; Tahap 1: refresh saat flag OFF → `disabled`; refresh flag ON → `unchanged` (not pinned); PATCH pin via app → `wahaSync:'ok'` (pre-check `differs`), `[PIN PRECHECK] status=differs`, `[WAHA PIN] pinChat(true) berhasil`, WAHA version 17→18, baris LID timestamp `1797324219154`, app `isPinned=true pinnedAt=2026-12-15T08:43:39.129Z`, sesi WORKING, 0 forbidden.
  - Tahap 2 (`already_unpinned`): app pinned true, WAHA null → PATCH unpin → 200 `wahaSync:'already'`, `wahaAlreadySynced:true`, `status:'already_unpinned'`, message benar; log app `[PIN PRECHECK] status=already`; tidak ada POST pin/unpin ke WAHA (hanya overview), versi tetap 19.
  - Tahap 3 (`already_pinned`): app false, WAHA pinned → PATCH pin → `wahaSync:'already'`, `status:'already_pinned'`; tanpa write WAHA (versi tetap 20).
  - Tahap 4 (`differs` dua arah): PATCH pin → `wahaSync:'ok'` write pin (versi 21→22); PATCH unpin → `wahaSync:'ok'` write unpin (22→23); log `PIN PRECHECK status=differs` + `[WAHA PIN]`; sesi WORKING, 0 forbidden.
  - Tahap 5: refresh A → `updated` (DB ikut, `pinnedAt` dari timestamp WA), refresh lagi → `unchanged`; cleanup unpin `wahaSync:'ok'` (24→25); flag OFF → refresh `disabled`, PATCH pin/unpin `wahaSync:'disabled'` internal tetap jalan, **0 panggilan WAHA**, versi tetap; idle 120 dtk **0 request** pin/overview; final: flag OFF (API+DB), app/WAHA/HP tidak ter-pin, versi `regular_low`=25, sesi `WORKING`, 0 forbidden. Bukti `waha-pin/logs/pin-reverse-f5-*.txt`, `pin-reverse-fase5.txt`.
  - **Snapshot sebelum jeda (08:48Z, setelah user unpin dari HP):** flag ON (API+DB `default-tenant|t`); app DB masih `isPinned=true pinnedAt=08:43:39.129Z` (belum di-refresh — sengaja untuk uji B); WAHA overview PN `null` & LID `null`; versi `regular_low` **19** (patch HP masuk, log `synced regular_low to v19`); sesi WORKING; forbidden 0. Bukti: `waha-pin/logs/pin-reverse-f5-pause-snapshot.txt`.
  - **Langkah lanjutan Fase 5 besok (flag masih ON; state siap untuk `already_unpinned`):**
    1. PATCH `{isPinned:false}` via app (`conversationId 9499e034-118a-4901-9391-6cc700ce2f1f`) → harus 200 `wahaSync:'already'`, `status:'already_unpinned'`, `message:"Percakapan sudah tidak disematkan di WhatsApp."`; DB `isPinned=false`, `pinned_at=null`, SSE sekali; **log WAHA tidak ada POST pin/unpin baru** (hanya baca overview).
    2. Skenario `already_pinned`: user pin dari HP → PATCH `{isPinned:true}` saat app masih false → `already_pinned` + tanpa write WAHA.
    3. Skenario `differs`: HP pin tapi app false → PATCH `{isPinned:false}` → `wahaSync:'ok'` + write unpin; HP unpin tapi app pinned → PATCH `{isPinned:true}` → `wahaSync:'ok'` + write pin.
    4. Refresh A: HP pin/unpin → panggil `POST .../pin/refresh` (atau buka percakapan di dashboard) → `PIN REFRESH status=updated`, DB & dashboard berubah; tidak ada scan list.
    5. Idle 2–3 menit: nol request pin/overview dari app (tidak ada cron/background).
    6. Flag OFF: refresh → `disabled`; PATCH → `wahaSync:'disabled'`, nol panggilan baca/tulis WAHA, pin internal normal.
    7. Kembalikan flag OFF + simpan bukti `waha-pin/logs/pin-reverse-fase5.txt`; pastikan sesi WAHA WORKING & 0 forbidden.
- [x] **Fase 6 (SELESAI 2026-12-16)** — dokumen: `docs/KNOWN_ISSUES.md` #387 (status dua arah targeted, `wahaSync:'already'`/field, fallback, tanpa cron/event WAHA, batasan, bukti Fase 5, alasan reuse gate), `docs/FEATURE_INVENTORY.md` (baris fitur pin + riwayat 2026-12-16; cron tetap 26), `CHANGELOG.md` (entri 2026-12-16; belum deploy). Baseline `check:reuse` resmi: `node scripts/reuse/check-reuse.mjs --update-baseline --allow-update --allow-increase --reason="..."` → baseline 185→186 (`client.ts 1804→1886`), `npm run check:reuse` exit 0. Gate: typecheck 0, build 0, architecture 0, silent-catch 0, vitest pin 13 file/160 test lulus, dashboard tsc+build 0, drift check empty migration, `npm test` penuh 9.109 lulus / 4 gagal / 28 skipped (3× `reservation-series-address` `PAST_SESSION_DATE` + 1× `reuse-gate` timing — terbukti pre-existing via revert-and-rerun/isolated run). Final: container `waha-pin:2026.11.1-lid`, sesi WORKING, flag OFF, conversation `is_pinned=false`. Bukti `waha-pin/logs/pin-reverse-f6-tests.txt`.
- [x] **Review** — `reviewer` (read-only, model A): kesimpulan **LULUS DENGAN CATATAN** — tidak ada temuan KRITIS/SEDANG. Catatan minor (non-blocking): (1) precheck dipanggil sebelum cek 404/degraded (tidak memicu WAHA); (2) `syncPinToWhatsAppForConversation` baca conversation via `findUnique` tanpa `tenant_id` (aman dari route, gap defense-in-depth); (3) timeout precheck LID 10 dtk + overview 15 dtk saat WAHA lambat; (4) `pinnedAt` lokal FE memakai `new Date()` pada toggle/already sampai refresh berikutnya; (5) log drift check awalnya exit 1 karena env PowerShell lalu rerun exit 0; (6) format boolean `f` vs `false` di dokumen. Reviewer tidak bisa menjalankan shell/rerun sendiri (keterbatasan tool), verifikasi berbasis baca file + log bukti.
- [x] **Laporan akhir** — disampaikan ke user; DEPLOY FREEZE #387 tetap aktif (belum commit/push/deploy) sampai pernyataan eksplisit user.
- Catatan lingkungan saat jeda: dev server app (`npm run dev`, tsx watch) berjalan dengan kode Fase 4; container WAHA `clinic-waha` = `waha-pin:2026.11.1-lid`; **flag tenant masih ON** (akan dikembalikan OFF di akhir Fase 5); user HP chat 0925 sudah unpin.

## 9. Pertanyaan untuk user
1. Fallback saat baca status gagal (`unknown/unavailable`): tetap jalankan aksi seperti perilaku lama (rekomendasi) — setuju?
2. Teks notifikasi toast info "Percakapan sudah tidak disematkan di WhatsApp." / "Percakapan sudah disematkan di WhatsApp." — oke?
3. Response baru (`wahaSync:'already'`, `wahaAlreadySynced:true`, `status:'already_pinned'|'already_unpinned'`) — setuju?
4. Pre-check/refresh digate flag `sync_pin_to_whatsapp` (OFF = nol panggilan WAHA)? Rekomendasi: ya.
5. Default env `PIN_SYNC_GRACE_SECONDS=30`, `PIN_LID_CACHE_SECONDS=300`, `PIN_SYNC_MAX_TARGET_IDS=8` — oke?
6. Izin uji Fase 0.3 & Fase 5 (pin/unpin dari HP user, flag ON sementara lalu OFF)?
7. Overlay endpoint (opsi F) tetap tidak dibuat dulu dan hanya fallback bila Fase 0 gagal — setuju?
