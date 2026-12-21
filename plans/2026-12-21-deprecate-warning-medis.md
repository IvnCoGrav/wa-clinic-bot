# Implementation Plan — Deprecate Total Fitur Warning Medis Otomatis (STRICT MEDICAL ESCALATION)

> Status: **SELESAI & DEPLOYED TO LIVE 2026-12-21**. Feat commit `7a944aab3317a4b22b8ffaaeb903127b0bf91c4c` (#396), merge deploy `f2baea12be5ed555c9aa60ecda2d748a7dea692d` (mencakup `7b06f25d`) ke `origin/deploy/2026-11-13-merged`. Fase 1-2 kode+test selesai; Fase 3 docs + gate deploy Fase 5 terverifikasi (`/health` 200, `/ready` 200, `/cta` 200 READY; WAHA `waha-pin:2026.11.1-lid` StartedAt 2026-12-16T03:31:30Z sesi WORKING). Drift DB 13 pernyataan pre-existing sejak #387; tambahan drift di luar 13 tak terbukti dari log #387 (head -40) — apa adanya. Redis 127.0.0.1 ECONNREFUSED pre-existing sejak #387. Disusun 2026-12-21.

## 0. Ringkasan Eksekutif

Keputusan user: **"Matikan total fitur warning medis"**.

Plan ini menghapus total dua jalur otomatis yang masih bisa mengirim *warning medis* dan/atau melakukan eskalasi otomatis karena hasil deteksi medis deterministik:

1. **State machine:** blok `STRICT MEDICAL ESCALATION` di `src/state-machine/machine.ts:146-253` (deteksi → `escalateToHumanHandling` → alert `MEDICAL_*` → balasan keselamatan deterministik `safetyReply`).
2. **V3 triage gate:** cabang `ESCALATE` medis/trauma di `src/v3/agent/pipeline/medical-signal-detector.ts:341-357,472-502` dan pemanggilnya di `src/v3/agent/agent-runner.ts:262-317`.

Kedua jalur **wajib dihapus bersamaan** — jika hanya `machine.ts`, bug yang sama tetap bisa muncul dari triage gate V3 (memanggil `MedicalDetectionService.detectMedicalConcern(lower, historyTexts)` dengan riwayat percakapan dan memakai topik `triage_escalate`).

**Dipertahankan:**
- `MedicalDetectionService` & `medical-keywords.ts` sebagai utilitas non-warning (staging FAQ: `legacy-harvesting.service.ts:471`, `self-learning.service.ts:89-110`; filter katalog: `treatment-catalog.service.ts:2224`), tapi tidak lagi dipanggil dari jalur percakapan otomatis.
- Skrining `SCREEN` pasca-vaksinasi dan `ASK_STAGE` maternal.
- Tool LLM `escalate_to_human` (handoff keputusan LLM/manusia) beserta alert `MEDICAL_EMERGENCY_HIGH`-nya.
- Alur `medical_concern` historis/admin (badge dashboard, auto-release 24 jam, staging FAQ medis, laporan harian).
- Prompt katalog `SAFETY_NO_MATCH` (`get-catalog.tool.ts:1050`) dan guardrail `sanitizeMedicalAffirmation` (`guardrail-pipeline.ts:1158-1163`).

**Prinsip solusi:** hapus jalur di lapisan state machine / pipeline gate; tidak menambah larangan teks prompt, tidak menambah regex/daftar kata baru, tidak menambah dependency, tidak ada migrasi DB, tidak menyentuh label WAHA.

## 1. Bukti Insiden & Akar Masalah

### 1.1 Insiden 21 Des 2026 08:40 WIB
- 08:39 WIB customer (Ainun) mengirim "Bu bidan ada yang kosong".
- 08:40:04 WIB `[AUTO-RELEASE TRIGGERED] Conversation 75c1ec4d-... human handling timed out (49.03 hrs > 6 hrs). Restoring previous_state: INITIAL`.
- 08:40:10 WIB `[STRICT MEDICAL ESCALATION] Severity HIGH ... Symptoms: red-flag batuk-ruam-demam: batuk, demam` → `[HUMAN HANDOFF] Reason: Kondisi medis terdeteksi (Severity: HIGH)` → `[CRITICAL ALERT] [MEDICAL_EMERGENCY_HIGH]` + web-push admin.
- 08:40:16 WIB bot mengirim pesan safety: "Mohon maaf Bunda 🙏 Keluhan seperti ini membutuhkan perhatian medis segera dan tidak bisa ditangani dengan pijat..." (`machine.ts:233-235`).
- Pemicu false positive: riwayat 19 Des 07:32 WIB ("anaknya lagi bapil td malam sempat jatuh dan panas 40,3°") masih masuk 6 pesan terakhir (`machine.ts:152-161`, `llm-context.ts:8`, `message.service.ts:815-835`); aturan komposit sadar-riwayat tanpa TTL (`medical-detection.service.ts:25-35`, `medical-keywords.ts:340-425`).
- Admin manusia sudah membalas 08:41 dan sebelumnya sudah memberi advis medis 19 Des 07:38. Frekuensi 7 hari: 1 kejadian.

### 1.2 Rantai kausal terverifikasi
- Auto-release `medical_concern` 24 jam: `conversation.service.ts:589-595`; dipanggil `webhook.route.ts:1247`, `waba-webhook.route.ts:526`, `machine.ts:256`.
- Riwayat tanpa batas umur: `message.service.ts:815-835`; detektor komposit `medical-keywords.ts:340-425`.
- Gate medis eksekusi langsung: `machine.ts:146-253`; `conversation-gates.ts:72-84`.
- Jalur kedua di V3: `agent-runner.ts:262-317` → `medical-signal-detector.ts:341-357,472-502` → `triage_escalate` (`clinic-faq.tool.ts:132-138`).
- Tidak ada flag/config tenant untuk fitur ini (`feature-flags.ts:1-81`). Deprecate bersih = hapus kode.

## 2. Cakupan Final

| Jalur / Simbol | Lokasi | Keputusan |
|---|---|---|
| State machine medical gate (`detectMedicalConcern`, `evaluateMedicalGate`, `escalateToHumanHandling` medical, alert `MEDICAL_*`, `safetyReply`) | `src/state-machine/machine.ts:146-253` | HAPUS TOTAL |
| `evaluateMedicalGate` & `MedicalGateInput` | `src/state-machine/conversation-gates.ts:55-84` | HAPUS |
| V3 triage gate cabang `ESCALATE` | `src/v3/agent/pipeline/medical-signal-detector.ts:472-502` | HAPUS CABANG |
| `detectHighSeverityEmergency` | `src/v3/agent/pipeline/medical-signal-detector.ts:341-357` | HAPUS FUNGSI |
| Topik `triage_escalate` | `src/v3/tools/clinic-faq.tool.ts:14,132-138` | HAPUS dari tipe + fallback (baris DB lama dibiarkan) |
| `MedicalDetectionService` & `medical-keywords.ts` | `src/services/medical-detection.service.ts`, `src/config/medical-keywords.ts` | PERTAHANKAN (utilitas non-warning) |
| `detectPhysicalTraumaSignal` | `medical-signal-detector.ts:324-336` | PERTAHANKAN (dipakai `isMedicalSafetyQuery` untuk sanitizer) |
| Skrining `SCREEN` pasca-vaksinasi & `ASK_STAGE` maternal | `medical-signal-detector.ts`, `agent-runner.ts` | PERTAHANKAN |
| Tool `escalate_to_human` (`CRITICAL_MEDICAL`) | `src/v3/tools/escalate-human.tool.ts:60-81`; `machine.ts:637-641` | PERTAHANKAN (keputusan LLM/manusia) |
| Alert `MEDICAL_CONCERN_MEDIUM` same-day request | `reservation-core.service.ts:198-206` | PERTAHANKAN (bukan warning ke customer; misnomer pre-existing) |
| Alur `medical_concern` historis/admin | `conversation.service.ts:405,517,589-595`; dll | PERTAHANKAN |
| Prompt katalog `SAFETY_NO_MATCH` | `get-catalog.tool.ts:1021-1022,1050` | PERTAHANKAN |
| Prompt `router-tool-routing` & `global-safety` | `router-tool-routing.layer.ts:31`; `global-safety.layer.ts:18-21` | PERTAHANKAN |
| `sanitizeMedicalAffirmation` / `isMedicalSafetyQuery` | `guardrail-pipeline.ts:1158-1163`; `sanitizer.ts:725` | PERTAHANKAN |

## 3. File Terdampak

### Runtime
- `src/state-machine/machine.ts`
- `src/state-machine/conversation-gates.ts`
- `src/v3/agent/pipeline/medical-signal-detector.ts`
- `src/v3/agent/agent-runner.ts`
- `src/v3/tools/clinic-faq.tool.ts`
- `src/v3/domain/types.ts`

### Test
- HAPUS `tests/unit/medical-silent-escalation.test.ts` → GANTI BARU `tests/unit/medical-warning-deprecated.test.ts` (adversarial: insiden 21 Des, 4 parafrase normal, 4 pesan gejala keras)
- UPDATE `tests/unit/conversation-gates.test.ts`
- UPDATE `tests/unit/v3-triage-gate.test.ts`
- UPDATE `tests/unit/fase8-rag-prompt-log.test.ts`
- UPDATE `tests/v3/agent-runner.test.ts`
- UPDATE `tests/integration/v3-conversation-matrix.test.ts` (CM-08, CM-18, CM-21)
- TIDAK diubah: `medical_detection.test.ts`, `medical-sawan-screening.test.ts`, `medical-rf06-composite.test.ts`, `medical-keywords-scope.test.ts`, `dose-inquiry-redflag.test.ts`, `neonatal-fever-emergency.test.ts`, `persistent-cough-rash-redflag.test.ts`, `v3/escalation-hard-guards.test.ts`, `self-learning.test.ts`, `alert_triggers.test.ts`

### Dokumentasi
- `docs/KNOWN_ISSUES.md` — entri baru (#396 atau nomor kosong berikutnya; cek dulu)
- `docs/FEATURE_INVENTORY.md` — update baris 63, 82, 97 + baris riwayat 2026-12-21
- `CHANGELOG.md` — entri 2026-12-21
- `docs/MODULE_INDEX.md` — via `npm run docs:modules` (jangan edit manual)

## 4. Fase Eksekusi

### FASE 0 — Baseline & Snapshot (Read-Only)
- Jalankan baseline: `npm run typecheck`; `npx vitest run tests/unit/conversation-gates.test.ts tests/unit/medical-silent-escalation.test.ts tests/unit/medical_detection.test.ts tests/unit/v3-triage-gate.test.ts tests/unit/fase8-rag-prompt-log.test.ts tests/integration/v3-conversation-matrix.test.ts tests/v3/agent-runner.test.ts`; `npm test`.
- Catat `git rev-parse HEAD` & `git status --short`. Kegagalan pre-existing wajib dibuktikan revert-and-rerun.
- Acceptance: baseline tercatat; tidak ada file diubah.

### FASE 1 — Hapus Cabang `ESCALATE` Medis di V3 Triage Gate
Blast radius: pipeline V3, medical-signal-detector, clinic-faq.tool, domain types, test terkait.
- **1.1 `src/v3/agent/pipeline/medical-signal-detector.ts`**: hapus import `checkMedicalKeywords`/`EMERGENCY_SYMPTOM_PATTERNS` & `MedicalDetectionService` (baris 9–10); `TriageAction = 'ASK_STAGE' | 'SCREEN' | 'SAFE'`; hapus `fallbackText?`; hapus fungsi `detectHighSeverityEmergency` (338–357); ganti `evaluateTriageGate` (468–503) agar tanpa cabang trauma/emergency (sisakan SCREEN/ASK_STAGE/SAFE) + komentar DEPRECATED #396; pertahankan `detectPhysicalTraumaSignal` untuk `isMedicalSafetyQuery`.
- **1.2 `src/v3/tools/clinic-faq.tool.ts`**: hapus `'triage_escalate'` dari `ClinicPolicyTopic` (baris 14) dan `case 'triage_escalate'` (132–138). Baris DB `clinic_policies` lama dibiarkan.
- **1.3 `src/v3/agent/agent-runner.ts`**: update komentar & panggilan `evaluateTriageGate` (262–269) tanpa `conversationHistory`; `triageReply = policyFaq?.suggestedReply || ''` (baris 283); hapus blok `if (triageVerdict.action === 'ESCALATE')` (285–317); sisakan SCREEN/ASK_STAGE.
- **1.4 `src/v3/domain/types.ts`**: update komentar `triageStatus` (243–244); `'ESCALATE'` dipertahankan sebagai nilai historis.
- **1.5 Update test**: `v3-triage-gate.test.ts` (Lapis 1 → kontrak deprecated: trauma tetap `detectPhysicalTraumaSignal=true` tapi gate tidak ESCALATE; emergency tidak ESCALATE), `fase8-rag-prompt-log.test.ts` C-011, `tests/v3/agent-runner.test.ts` Skenario 3 (eskalasi via tool LLM), `tests/integration/v3-conversation-matrix.test.ts` CM-08.
- **Regression gate Fase 1**:
  `npm run typecheck`; `npx vitest run tests/unit/v3-triage-gate.test.ts tests/unit/fase8-rag-prompt-log.test.ts tests/v3/agent-runner.test.ts tests/integration/v3-conversation-matrix.test.ts tests/unit/vaccine-screening-conflict.test.ts tests/unit/v3-safety-sanitizer.test.ts tests/unit/medical-signal-detector.test.ts`; `npm run build`; `npm run check:reuse`; `npm test`.
- **Acceptance**: `rg -n "triage_escalate|detectHighSeverityEmergency|TRIAGE_GATE:ESCALATE" src` → 0 hasil kode; gate tidak pernah ESCALATE; SCREEN/ASK_STAGE tetap hijau; tidak ada failure baru; `check:reuse` exit 0.

### FASE 2 — Hapus Gerbang Medis di State Machine + Test Deprecation
Blast radius: `machine.ts`, `conversation-gates.ts`, test unit/integrasi, alur normal.
- **2.1 `src/state-machine/machine.ts`**: hapus import yang hanya dipakai blok medis (baris 10 `getBrandIdentity`, baris 13 `isDummyOrTestContact`); ganti blok baris 146–253 (GATE MEDIS) dengan komentar DEPRECATED #396 + tetap muat `incomingText`, `bubbleCorrelationId`, `recentDbMsgs`, `historyFormatted` untuk V3; pastikan tidak ada sisa referensi `MedicalDetectionService`/`evaluateMedicalGate`/`safetyReply`/`MEDICAL_*`; update komentar basi (75–76, 521–522, 566–569, 931–937).
- **2.2 `src/state-machine/conversation-gates.ts`**: hapus `MedicalGateInput` & `evaluateMedicalGate` (55–84); update komentar (12–13, 22).
- **2.3 Test**: `tests/unit/conversation-gates.test.ts` hapus test medical gate; hapus `tests/unit/medical-silent-escalation.test.ts`; buat `tests/unit/medical-warning-deprecated.test.ts` (insiden 21 Des + parafrase + gejala keras → tidak ada warning/eskalasi/alert medis; V3 tetap dipanggil); update `v3-conversation-matrix.test.ts` CM-18 & CM-21.
- **Regression gate Fase 2**:
  `npm run typecheck`; `npx vitest run tests/unit/medical-warning-deprecated.test.ts tests/unit/conversation-gates.test.ts tests/unit/medical_detection.test.ts tests/unit/v3-triage-gate.test.ts tests/unit/fase8-rag-prompt-log.test.ts tests/v3/agent-runner.test.ts tests/integration/v3-conversation-matrix.test.ts tests/unit/unresolved-faq-writer.test.ts tests/unit/alert_triggers.test.ts tests/unit/self-learning.test.ts tests/unit/v3/escalation-hard-guards.test.ts`; `npm run build`; `npm run check:reuse`; `npm test`.
- **Acceptance**: `rg -n "evaluateMedicalGate|MedicalGateInput|STRICT MEDICAL ESCALATION|MEDICAL FAQ EXEMPTION|safetyReply" src` → 0 hasil kode; `rg -n "MedicalDetectionService|detectMedicalConcern" src/state-machine src/v3/agent/pipeline` → 0; `rg -n "perhatian medis segera|tidak bisa ditangani dengan pijat" src` → 0; test deprecated hijau; alur normal hijau; tidak ada failure baru.

### FASE 3 — Dokumentasi Wajib
- `docs/KNOWN_ISSUES.md`: entri baru (cek nomor berikutnya via `rg -n "^## \d+\." docs/KNOWN_ISSUES.md`; snapshot lokal 396) — status, gejala, akar, keputusan, cakupan, bukti uji, sisa risiko.
- `docs/FEATURE_INVENTORY.md`: update baris 63, 82, 97 + baris riwayat 2026-12-21.
- `CHANGELOG.md`: entri `#### 2026-12-21 - Deprecate Total: Warning Medis Otomatis (STRICT MEDICAL ESCALATION) & Triage ESCALATE Medis (#396)`.
- `docs/MODULE_INDEX.md`: jalankan `npm run docs:modules`; ekspektasi tidak ada diff.
- **Regression gate Fase 3**: `npm run typecheck`; `npm run build`; `npm run check:reuse`; `npx vitest run tests/unit/medical-warning-deprecated.test.ts`; `npm test`.

### FASE 4 — Verifikasi Akhir & Bukti Anti-Regresi
- Jalankan: `npm run typecheck`; `npm run build`; `npm run check:reuse`; `npm run check:architecture`; `npm run check:silent-catch`; suite terarah (medical-warning-deprecated, conversation-gates, v3-triage-gate, fase8-rag-prompt-log, agent-runner, v3-conversation-matrix, medical_detection, self-learning, escalation-hard-guards, alert_triggers, unresolved-faq-writer, vaccine-screening-conflict, v3-safety-sanitizer); `npm run test:golden`; `npm test`.
- Grep audit anti-dangling: `evaluateMedicalGate|MedicalGateInput|detectHighSeverityEmergency|triage_escalate|TRIAGE_GATE:ESCALATE` → 0; `MedicalDetectionService|detectMedicalConcern` di state-machine & v3 pipeline → 0; `perhatian medis segera|tidak bisa ditangani dengan pijat|demi keselamatan medis` → 0.
- Acceptance: semua gate exit 0 (failure pre-existing wajib dibuktikan revert-and-rerun); test deprecated membuktikan insiden, parafrase, gejala keras tidak memicu warning; alur normal hijau; `package.json` tidak berubah; tidak ada migrasi; tidak menyentuh label WAHA.

## 5. Risiko & Rollback
1. Kehilangan jaring pengaman medis deterministik — handoff hanya via keputusan LLM (`escalate_to_human`) atau admin (keputusan bisnis eksplisit user).
2. Test matriks integrasi CM-08/18/21 mengassert perilaku lama → diupdate ke kontrak baru.
3. Data historis `medical_concern` dipertahankan (tidak dihapus).
4. Alert `MEDICAL_EMERGENCY_HIGH` masih bisa muncul dari tool LLM `escalate_to_human` (di luar scope; perlu keputusan terpisah bila ingin nol total).
5. `AlertType.MEDICAL_CONCERN_MEDIUM` di `reservation-core.service.ts:201` misnomer pre-existing — dicatat.
6. Deploy live terpisah: server live HEAD `7b06f25d`, lokal `5b75f3a1`; ada perubahan uncommitted di server (`Caddyfile`, `docker-compose.yml`, `docs/KNOWN_ISSUES.md`) — jangan jalankan deploy/push/mutasi server dari plan ini.
- Rollback per fase via `git checkout -- <file fase>`; rollback total sesuai daftar di plan; hapus file test baru.

## 6. HIPOTESIS (wajib diverifikasi saat eksekusi)
1. Hasil test CM-08/18/21 setelah perubahan sesuai prediksi — verifikasi dengan vitest setelah Fase 1 & 2; jangan longgarkan assertion.
2. Baseline `npm test` lokal mungkin punya failure pre-existing — buktikan revert-and-rerun.
3. Nomor `KNOWN_ISSUES` berikutnya = 396 — cek dengan rg sebelum insert.
4. HEAD live `7b06f25d` vs lokal `5b75f3a1` — verifikasi sebelum deploy (di luar plan).
5. Kutipan log live berasal dari ringkasan diagnostik — baca ulang read-only bila perlu bukti tambahan.
