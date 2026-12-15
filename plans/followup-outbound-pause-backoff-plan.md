# Plan disetujui — 2026-12-14

# Plan: Pause Otomatis + Anti-Burst Pengiriman Follow-Up Saat Provider WhatsApp Down

## 1. Ringkasan Eksekutif
1. Saat ini provider down → worker tetap mencoba sampai 20 item per tick dan setiap item yang gagal langsung dicap `FAILED` tanpa retry (burst percobaan gagal + burst alert) (`src/services/follow-up-engine.service.ts:327-407,743-764`).
2. Tidak ada pause otomatis berbasis kegagalan kirim outbound. Yang ada: kill-switch manual `waha_outbound_cutoff`, mode libur, pause seri reservasi, `WahaMonitorService` (inbound saja, WABA tidak berlaku).
3. Akar masalah 4 lapisan: (a) kontrak error driver membuang HTTP status, (b) `typing.service` meratakan kegagalan jadi satu string, (c) `FollowUp` tidak punya `attempts`/`next_retry_at`, (d) worker tidak punya circuit breaker per-tenant yang persisten di DB.
4. `isRateLimit` driver WABA mati total.
5. Mekanisme paus: 3 dari 4 jenis ada; yang hilang adalah pause otomatis karena provider down.
6. Solusi: kontrak error terstruktur → state DB → gate deterministik di worker → recovery reschedule memakai alokator slot existing.
7. Anti-burst saat pulih: 300 item ÷ 40/hari = 8 hari, disebar ±11 menit (09:00–16:30 WIB) → 1–2 item/tick.

## 2. Mekanisme paus yang sudah ada (bukti)
| Jenis | Ada? | Lokasi | Celah |
|---|---|---|---|
| Pause manual darurat `waha_outbound_cutoff` | ✅ | `prisma/schema.prisma:862`, `whatsapp-provider.service.ts:56-72`, `waba.subroute.ts:232-282`, `follow-up-engine.service.ts:184-189` | tidak membedakan sengaja vs gangguan |
| Pause otomatis provider down | ❌ | — | diminta user |
| Auto-pause inbound WAHA | ⚠️ sempit | `waha-monitor.service.ts:188-207` → `queue.service.ts:681-732` | inbound saja, in-memory, tidak untuk WABA |
| Pause terjadwal/libur | ✅ | `followup-scheduling.ts:242-277`, `followup-holiday.service.ts`, `follow-up-engine.service.ts:191-208` | tidak reaktif |
| Pause per-seri | ✅ | `follow-up-engine.service.ts:329-344` | hanya penundaan item |

## 3. Akar masalah
| # | Gejala | Lapisan | Bukti | Solusi |
|---|---|---|---|---|
| 1 | Error tak bisa dibedakan | Kontrak gateway | `gateway.types.ts:17-25`; `waha.driver.ts:65-71` membuang `status` | `SendError.httpStatus` + `kind` + util classifier |
| 2 | Kegagalan jadi satu string | Kontrak tool | `typing.service.ts:548-557,592-595` | `failure?` opsional pada hasil |
| 3 | Tidak bisa retry/backoff | State/DB | `schema.prisma:657-699` | `attempts`, `next_retry_at`, `last_error_*`, `last_attempt_at` |
| 4 | Tak ada state provider down per tenant | Data | CircuitBreaker in-memory | tabel `whatsapp_provider_health` |
| 5 | Batch tetap 20 saat down | Worker | `:327-407` | gate awal tick + `break` |
| 6 | FAILED massal & alert storm | State | `:743-763,923-928` | retryable → QUEUED+`next_retry_at`; alert terminal saja |
| 7 | Pulih → backlog dihantam / dibunuh 48h | Jadwal | `:226-236,346-353` | recovery reschedule via alokator sebelum sweep |
| 8 | `isRateLimit` tak dikonsumsi | Kontrak | 5 hit saja | klasifikasi; 131026 diperbaiki |

## 4. Desain
State machine tanpa menambah enum `FollowUpStatus` (trigger `active_slot_key` hanya mengisi untuk PENDING/QUEUED):
```
PENDING → QUEUED → claim lease → SENDING → SENT
                       ↑              ├ gagal RATE_LIMIT/PROVIDER_DOWN & attempts<MAX
                       │              │   → tetap QUEUED + next_retry_at
                       │              └ gagal terminal / attempts>=MAX → FAILED + alert
                       └ recovery reschedule menyebar backlog
```
Kolom baru `FollowUp`: `attempts Int @default(0)`, `next_retry_at DateTime?`, `last_error_code String?`, `last_error_class String?`, `last_attempt_at DateTime?`, `@@index([tenant_id, status, next_retry_at])`.
Tabel baru `WhatsappProviderHealth` (PK id, unique `[tenant_id, provider]`, map `whatsapp_provider_health`; kolom: state, consecutive_failures, suspended_at, suspend_reason, last_error_code, last_error_at, probe_allowed_at, cooldown_minutes, probe_claimed_at, last_alerted_at, last_recovery_at, created_at, updated_at).
Klasifikasi error: PROVIDER_DOWN (HTTP≥500, ECONNREFUSED/ETIMEDOUT, timeout, session not working) → retry-wait + break + mungkin suspend; RATE_LIMIT (429, 130429) → retry-wait backoff panjang + break, tidak suspend; RECIPIENT_INVALID (131026, 400 nomor) → SKIPPED; CONTENT_REJECTED (400/422 template, 131047) → FAILED final + alert; CUTOFF (`WAHA_INTERNAL_CUTOFF`) → jangan sentuh item.

## 5. Fase Eksekusi (8 fase)
- **Phase 1 — Kontrak kegagalan kirim terstruktur (fase ini)**
- Phase 2 — Migrasi DB (5 kolom + index + tabel health; tanpa ALTER TYPE; drift check `--from-url`/`--to-schema-datamodel` harus "empty migration")
- Phase 3 — `src/services/whatsapp-provider-health.service.ts` (6 method, akses via `(prisma as any)?.whatsappProviderHealth`, increment atomic, cooldown ×2 cap 6 jam, env `FOLLOWUP_PROVIDER_SUSPEND_AFTER=2`, `FOLLOWUP_PROVIDER_COOLDOWN_MINUTES=30`, `FOLLOWUP_PROVIDER_COOLDOWN_MAX_MINUTES=360`)
- Phase 4 — Integrasi worker (gate setelah cut-off sebelum mode libur; tick probe `take:1`; filter `next_retry_at`; `executeFollowUpDetailed`; helper `applySendFailure`; `break` saat PROVIDER_DOWN/RATE_LIMIT; kill-switch `FOLLOWUP_PROVIDER_GUARD_ENABLED`)
- Phase 5 — `runProviderRecoveryReschedule` (reuse `rescheduleOverdueFollowUps` + `allocateFollowUpSlots`, stale cap → `PROVIDER_STALE`, dedupe 60 mnt, wajib sebelum sweep expired/48h)
- Phase 6 — Pause manual per tenant (`settings.followUpPause`, `GET/PATCH /api/admin/follow-ups/delivery-control`, audit `FOLLOWUP_PAUSE_TOGGLE`, alasan wajib)
- Phase 7 — Dashboard `FollowUpQueue.tsx` (tombol Jeda, banner outage, reuse modal/toast, tanpa page baru)
- Phase 8 — Observability + docs (`FOLLOWUP_PROVIDER_DOWN`/`RECOVERED` hanya pada transisi; update `docs/KNOWN_ISSUES.md`, `docs/FEATURE_INVENTORY.md`, `docs/MODULE_INDEX.md`, `CHANGELOG.md`)
Prioritas gate: cutoff > pause manual > outage SUSPENDED > mode libur > jam kerja > kuota.

## 6. Risiko
Double-send timeout-after-delivery (backoff ≥15 mnt, `sent_at` tidak diretry, catat di KNOWN_ISSUES); trap enum Prisma (tanpa enum baru); trigger `active_slot_key` (retry tetap QUEUED); test lama crash (delegate opsional + fail-open HEALTHY); backlog dibunuh EXPIRED_PENDING/48h (urutan recovery reschedule kritis); flapping (cooldown eksponensial, alert transisi saja). Rollback: `FOLLOWUP_PROVIDER_GUARD_ENABLED=false` / `git revert` per fase; skema aditif nullable.

## 7. Keputusan default (karena user tidak memilih, pakai ini)
guard default **ON** dengan kill-switch; suspend setelah **2** kegagalan beruntun; `FOLLOWUP_MAX_ATTEMPTS=3`; pause manual **per tenant**; desain provider-agnostik (WAHA & WABA).

---

## FASE YANG HARUS KAMU EKSEKUSI SEKARANG: **PHASE 1 — Kontrak kegagalan kirim terstruktur (fondasi)**

Tujuan: error kirim bisa diklasifikasi deterministik. Dependency: tidak ada. Blast radius: sedang (jalur kirim chat dipakai semua fitur).

### File
- BARU `src/integrations/whatsapp/send-failure.ts` (~90 LOC)
- `src/integrations/whatsapp/gateway.types.ts:17-25`
- `src/integrations/whatsapp/waha.driver.ts:58-83`
- `src/integrations/whatsapp/waba.driver.ts:138-143,189-194`
- `src/services/typing.service.ts:27-33,527-557,592-595`
- BARU `tests/unit/whatsapp-send-failure-classifier.test.ts`

### Micro-tasks
1.1 Buat `src/integrations/whatsapp/send-failure.ts`:
```ts
export type SendFailureKind =
  | 'PROVIDER_DOWN' | 'RATE_LIMIT' | 'RECIPIENT_INVALID'
  | 'CONTENT_REJECTED' | 'CUTOFF' | 'UNKNOWN';

export interface NormalizedSendFailure {
  kind: SendFailureKind;
  code: string;
  message: string;
  httpStatus?: number;
  retryable: boolean;   // true hanya untuk PROVIDER_DOWN & RATE_LIMIT
}

/** Klasifikasi murni — tanpa DB, tanpa regex kalimat bisnis. */
export function classifySendFailure(input: {
  provider: 'WAHA' | 'WABA';
  code?: string | null;
  message?: string | null;
  httpStatus?: number | null;
  isRateLimit?: boolean;
}): NormalizedSendFailure
```
1.2 `gateway.types.ts` — tambah opsional (backward-compatible): `httpStatus?: number; kind?: SendFailureKind;` pada `error`.
1.3 `waha.driver.ts:65-71` — teruskan status yang selama ini dibuang; blok `catch` `:77-83` juga memakai classifier + `httpStatus: err?.response?.status`.
1.4 `waba.driver.ts` — ganti `isRateLimit` mentah dengan klasifikasi nyata; `isRateLimit: failure.kind === 'RATE_LIMIT'`, teruskan `httpStatus` + `kind`. Catat di komentar bahwa `131026` hari ini salah kelas (undeliverable ≠ rate limit).
1.5 `typing.service.ts` — `HumanReplyResult += failure?: NormalizedSendFailure;`; simpan `lastFailure` dari error transport; lempar `Object.assign(new Error(...), { sendFailure: lastFailure })`; kembalikan `failure: (error as any)?.sendFailure`.

### Acceptance criteria (WAJIB dipenuhi & dibuktikan dengan output)
- `npm run typecheck` → 0 error.
- `npx vitest run tests/unit/whatsapp-send-failure-classifier.test.ts` → hijau, minimal 12 kasus: 500/503 → PROVIDER_DOWN+retryable; timeout tanpa status → PROVIDER_DOWN; ECONNREFUSED → PROVIDER_DOWN; 429 → RATE_LIMIT; 130429 → RATE_LIMIT; 131026 → RECIPIENT_INVALID + tidak retryable; 131047 → CONTENT_REJECTED; 400 validasi → tidak retryable; `WAHA_INTERNAL_CUTOFF` → CUTOFF; kode tak dikenal tanpa status → PROVIDER_DOWN (fail-safe, mengikuti `src/utils/circuit-breaker.ts:36-37`).
- Suite kontrak yang sudah ada (jalankan yang benar-benar ada di repo, cek dengan glob `tests/**/*waba*`, `tests/**/*typing*`, `tests/**/*gateway*`) tetap hijau.

### Regression gate fase ini (jalankan berurutan, laporkan output apa adanya)
```
npm run typecheck
npx vitest run tests/unit/whatsapp-send-failure-classifier.test.ts
npx vitest run <suite kontrak WABA/typing/gateway yang ADA di repo>
```
Jika ada kegagalan: perbaiki dulu sampai hijau. Kegagalan yang kamu klaim "pre-existing" WAJIB dibuktikan (kembalikan file ke HEAD, jalankan test yang sama, harus tetap gagal) dan laporkan buktinya.

### Tambahan tugas kecil
Simpan teks plan yang disetujui di atas ke `plans/followup-outbound-pause-backoff-plan.md` (folder `plans/` belum ada — buat). Jangan mengubah isi plan, hanya tambahkan header `# Plan disetujui — 2026-12-14`.

### Larangan tegas
- Jangan menyentuh `prisma/schema.prisma`, migrasi, worker, service health, route, dashboard, atau dokumen `docs/*` (itu fase lain).
- Jangan mengubah `package.json`.
- Jangan mengubah perilaku runtime yang tidak diminta: semua field baru wajib opsional.
