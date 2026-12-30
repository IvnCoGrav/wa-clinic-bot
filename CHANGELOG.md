# Changelog

Semua perubahan signifikan pada proyek ini didokumentasikan di sini.
Format mengikuti [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
dan proyek ini menggunakan [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

#### 2026-12-30 - Google Sheets Sync: Validasi header adaptif — tahan rename label admin (#418, LOKAL — siap deploy)

- **Konteks:** Live `7590f4a6` (commit `b588de9e`) memvalidasi **teks nama header A-Q** (`SHEET_HEADER_LABELS`) di `assertHeaderLayout` (`src/services/sheets/sheets-client.ts`). Admin me-rename header tab `Des` (P="Column 19", Q="Nominal Catatan ") → `SHEET_LAYOUT_MISMATCH:Des:header:P:Column 19` → outbox defer 10x → dead-letter (10 pending, 3 failed; 13 reservasi completed belum masuk sheet). Admin menegaskan spreadsheet agile: header tidak dikembalikan. Plan: `plans/2026-12-30-sheets-adaptive-header-plan.md`. Known Issue: #418.
- **Perubahan:** `src/services/sheets/row-formatter.ts` hapus `SHEET_HEADER_LABELS`; `src/services/sheets/sheets-client.ts` hapus `normalizeHeaderLabel` + loop perbandingan nama header. `assertHeaderLayout` kini hanya gerbang struktural: 17 kolom pertama (A-Q) wajib punya sel header tak kosong (`SHEET_LAYOUT_MISMATCH:<tab>:<count>`); teks label bebas di-rename admin. Kontrak data tetap posisi 17 kolom A-Q (`SHEET_COLUMN_COUNT=17`, proteksi K/O/P/Q) — tidak ada perubahan format baris/penulisan. `isDataNotReadyError` tetap men-defer mismatch struktural (bounded).
- **Test:** `tests/unit/sheets-column-layout.test.ts` — regresi tab `Des` ter-rename lolos, 17 header bebas, kolom A rename, variasi kapitalisasi/spasi/slash, whitespace-only ditolak, Q spasi ditolak; test 16 kolom/kosong/hole/kolom ekstra tetap. Gate: `npm run typecheck` + `npm run build` + `npm run check:reuse` + `npm run check:architecture` + `npm run check:silent-catch` + targeted suite + full `npm test` (lihat log `logs/after-sheets-adaptive-20261230.txt`).
- **Status deploy:** BELUM DEPLOY. Butuh approval eksplisit user + deploy app & worker (`--no-deps`, tanpa menyentuh WAHA) + pemulihan outbox (10 pending auto-retry; 3 failed requeue via endpoint) + verifikasi 13 baris.

#### 2026-12-29 - Live Chat: Hardening Favorites + Paritas Reservasi Aktif + Header Hamburger (#414, LOKAL — belum deploy)

- **Konteks:** Perbaikan 5 poin uji lokal 2026-12-29 (Favorites redundan/race, kartu PENDING/BUKTI TRANSFER reservasi basi, header Live Chat tumpang tindih). Plan: `plans/2026-12-29-fix-livechat-ui-favorites-pending-plan.md` (FASE 1–5). Known Issue: #414.
- **Perubahan:**
  - **Favorites state machine (Fase 1):** `src/services/whatsapp-favorites.service.ts` + `src/routes/admin/favorites.subroute.ts` — guard event stale `<= last_event_at`; reconcile boot memakai `observedAt` sebelum GET WAHA (anti-race snapshot lama menimpa state baru); status `noop` saat sumber/proyeksi sudah sama (tidak memajukan cursor, tidak publish SSE, tidak tulis audit); toggle `already` tidak publish SSE/audit; kegagalan proyeksi -> `partial` + `projectionFailed` (snapshot source-of-truth tetap tersimpan). Flag `sync_favorites_to_whatsapp` tetap gate outbound saja; inbound HP->sistem selalu-on.
  - **Kontrak reservasi aktif kanonis (Fase 2):** `src/domain/reservation-status.ts` + `src/services/live-chat.serializer.ts` + dashboard `reservationStatus.ts`/`reservationOwnership.ts` — paritas jendela aktif 2 jam untuk pending berjadwal/confirmed/hold; pending tanpa `booking_date` aktif hanya bila `created_at` dalam TTL 7 hari (`PENDING_UNSCHEDULED_TTL_MS`, fail-safe saat `created_at` null/invalid).
  - **Presentasi Favorites/label pasien (Fase 3):** `labelUtils.ts` (`filterPatientLabels`/`isSystemManagedFavoriteLabel`), `useLiveChatBotAndLabels.ts`, `LiveChatMessagePane.tsx`, `CustomerDetailPanel.tsx`, `CustomerProfilePanel.tsx`, `pages/tenant/CustomerLabels.tsx` — Favorites disembunyikan dari chips label header, Label Pasien detail/profile, picker label, dan halaman manajemen label (data/API/DB tidak berubah). Ikon hati tetap di aksi header + indikator ThreadList.
  - **Header aksi responsif (Fase 4):** `LiveChatMessagePane.tsx` — aksi inline `hidden 2xl:flex`; hamburger `2xl:hidden` (`role="menu"`, tap target >=44px, Esc/outside-click/focus, tutup saat ganti chat); handler aksi/label dipakai bersama.
- **Test/gate (lokal, 2026-12-29):** root `npm run typecheck` PASS; `npm run build` PASS; vitest target 10 file / 138 test PASS (`whatsapp-favorites-service`, `webhook-favorites`, `favorites-admin`, `reservation-ownership`, `reservation-status`, `favorites-label-presentation`, `livechat-payload-completeness`, `live-chat-enroute-status`, `favorites-list`, `waha-favorites-client`); `npm run check:architecture` PASS (58/58, Baru 0); `npm run check:silent-catch` PASS. Dashboard `npm run build` PASS; `npm run check:ui-reuse` PASS (0). **Pre-existing di luar scope (bukan regresi fase ini):** `npm run check:reuse` FAIL (1 baru: `src/services/customer.service.ts` naik 3334->3394 baris, file dirty di luar scope); dashboard `check:design` FAIL (hex 303/275 baseline pre-existing, file analytics/loyalty). Bukti: `C:\Users\User\Documents\waha-pin\logs\favfix-f5-verify.txt`.
- **Status deploy:** **BELUM DEPLOY KE LIVE** (lokal saja). Butuh hard-refresh Ctrl+F5. Perlu review/E2E livechat end-to-end.

#### 2026-12-29 - Pembayaran: `payment_verified_at` SSOT kasir (pemisahan state kasir vs CAPI/heuristik) (#415, LOKAL — belum deploy)

- **Konteks:** Reservasi belum dibayar bisa tampil LUNAS karena `purchase_occurred_at` dipakai ganda (kasir + approve CAPI + heuristik chat). Kasus nyata: Bunda Lutfiah (`3546e9f4-8909-47c9-a43e-29987640fca1`, 6285168615559) — `purchase_occurred_at=created_at` dari approve CAPI, tanpa bukti/method bayar. Plan: `plans/2026-12-29-status-lunas-terapis-payment-verified-at.md`. Known Issue: #415.
- **Perubahan kontrak:**
  - **`payment_verified_at` = SSOT kasir (lunas terverifikasi).** `purchase_occurred_at` tetap tanggal kejadian/pencatatan (bukan penentu lunas). Migrasi additive: `prisma/migrations/20261229090000_add_payment_verified_at/migration.sql`.
  - **`approve-purchase` (CAPI) tidak lagi menulis kolom kasir** (`payment_verified_at`/`purchase_occurred_at`); hanya `purchase_review_status`/`purchase_event_*`.
  - **Heuristik chat `purchase-detection` tidak lagi menulis kolom kasir.**
  - **Auto-proof:** `shouldVerify=true` -> bukti disimpan, `payment_verified_at` kosong (menunggu verifikasi); `shouldVerify=false` tetap auto-lunas (CG-2). `needs_staff_verification` tidak dipakai untuk bukti bayar.
  - **UI terapis:** state LUNAS TERVERIFIKASI / MENUNGGU VERIFIKASI BUKTI / PERLU VERIFIKASI ADMIN / BELUM BAYAR; aksi unggah bukti susulan; tanpa teks `SUDAH LUNAS: JANGAN TAGIH`.
  - **Endpoint/skrip baru:** `POST /api/staff/reservations/:id/payment-proof` (lampir bukti saja), `POST /api/admin/reservation/:id/unmark-legacy-payment` (admin, alasan wajib, audit), `scripts/audit-legacy-payment-anomalies.mjs` (dry-run default; apply allowlist+backup).
- **Status deploy:** **BELUM DEPLOY KE LIVE**. Data produksi lama butuh dry-run + allowlist + backup (CG-3/CG-5) sebelum apply.

#### 2026-12-28 - Google Sheets Sync: Kolom M "Bukti Bayar" nominal + kontrak 17 kolom A-Q (#413, LOKAL - belum deploy)

- **Konteks:** Menambah Kolom M "Bukti Bayar" (nominal dari bukti bayar) pada sinkronisasi Google Sheets transaksi reservasi. Plan: `plans/2026-12-28-sheets-kolom-m-bukti-bayar-nominal.md`. Known Issue: #413.
- **Perubahan (Fase 1-3, sudah ada di working tree; fase ini hanya dokumentasi):**
  - **Kontrak kolom kanonis 17 A-Q:** `src/services/sheets/row-formatter.ts` (`SheetColumnKey`/`SHEET_COLUMNS`/`SHEET_COLUMN_COUNT=17`/`SHEET_PROTECTED_COLUMN_INDEXES` untuk K,O,P,Q) menggantikan angka hafalan 16/A-P. Kolom M = `resolveReceiptAmountCell` (nominal `receipt_amount` angka murni, dibulatkan) hanya bila `proof_url` ada dan `receipt_amount > 0`; selain itu kosong (`''`) agar aman SUM/AVERAGE.
  - **Sinkronisasi & proteksi:** `src/services/sheets/sheets-sync.service.ts` memakai indeks proteksi kontrak + helper export `resolveReceiptAmountForStorage`/`enqueueSheetsSyncBestEffort`. `src/services/sheets/sheets-client.ts` clear range dinamis + gerbang `SHEET_LAYOUT_MISMATCH` (`ensureMonthlyTab` cek header baris 1 = 17 kolom); `isDataNotReadyError` mencakup mismatch.
  - **Kelengkapan data manual:** `src/services/reservation-payment-verification.service.ts`, `src/services/staff-reservation.service.ts` (mismatch & lunas), dan `src/routes/admin/reservation-dispatch-payment-proof.subroute.ts` (`PUT /proof`) mengisi `receipt_amount` + enqueue Sheets saat relevan.
  - **Backfill aman (Fase 4B, script manual):** `src/scripts/backfill-sheet-bukti-bayar.ts` — default **dry-run** (read-only, tidak tulis DB/enqueue/sync Sheets). `--apply` wajib token konfirmasi eksplisit (`--confirm=BACKFILL_SHEET_BUKTI_BAYAR_CONFIRMED`). Filter deterministik Desember 2026 WIB (`wibMonthBoundsUtc`) + guard `is_enabled` (apply ditolak saat false, config tidak diubah) + guard ref mismatch tab/spreadsheet (reuse `resolveSheetTarget` + `resolveSpreadsheetIdFromConfig` dari `month-resolver.ts`; kandidat mismatch di-skip dengan alasan jelas untuk mencegah append/duplikat). Test: `tests/unit/sheets-backfill-bukti-bayar-filter.test.ts`.
  - **Test:** `tests/unit/sheets-column-layout.test.ts`, `tests/integration/admin-proof-upload-sheets-enqueue.test.ts`, plus perluasan `tests/unit/sheets-rekapan-formatter.test.ts`, `tests/unit/sheets-sync.service.test.ts`, `tests/unit/staff-payment-validation.test.ts`, `tests/integration/admin-verify-payment.test.ts`.
- **Sisa risiko:** tab lama/`_TEMPLATE` di luar kendali kode bisa masih 16 kolom (sinkron ditolak `SHEET_LAYOUT_MISMATCH`, bukan menulis bergeser); backfill baris completed lama butuh eksekusi manual terkontrol (script tersedia; dry-run Fase 4B per 2026-12-28 menemukan 0 kandidat, dan config DB `is_enabled=false` saat dry-run — apply butuh konfirmasi/aktivasi config terpisah); upload manual tanpa nominal -> Kolom M kosong by design.
- **Tech debt pre-existing (di luar scope):** `setCellNote` di `sheets-sync.service.ts` sekitar baris 324-334 memakai `rowIndex: existingRow` vs `targetRowIndex`.
- **Status deploy:** **BELUM DEPLOY KE LIVE** (lokal saja).

#### 2026-12-24 - Label WAHA Outbound Opt-in + Inbound LID-aware by ID (#412, LOKAL — belum deploy)

- **Konteks:** Membuka sinkronisasi label WhatsApp arah sistem→HP secara aman (opt-in) sekaligus memperbaiki inbound label event untuk akun LID-migrated. Keputusan gate user: G1 revisi sempit mandat label (`AGENTS.md:69`, seam opt-in saja), G2 mapping label berbasis ID (`labels.waha_label_id`), G3 uji lokal dulu, G4 risiko App State hanya nomor internal, G5 monitor Baileys (tanpa upgrade). Plan: `plans/2026-12-24-label-outbound-lid-aware-plan.md`. Known Issue: #412.
- **Perubahan:**
  - **DB/migrasi (lokal):** `prisma/migrations/20261224120000_label_sync_lid_aware/` — `tenants.sync_labels_to_whatsapp` default false; `labels.waha_label_id` + unique `(tenant_id,waha_label_id)`; tabel `whatsapp_lid_map` (unique `tenant_id+lid`, index `tenant_id+phone`).
  - **Outbound seam (default OFF):** `src/services/label-sync.service.ts` `syncCustomerLabelsToWhatsApp()` — hanya saat flag ON + provider bukan WABA; mapping ID (tanpa fallback nama); gagal WAHA → `failed` tanpa throw/rollback DB. Wiring: `customers.subroute.ts`, `labels.subroute.ts`, `livechat.subroute.ts`, `reservation-lifecycle.service.ts`, `label-reconciliation.service.ts` (batas 25 sinkronisasi WAHA/run). Flag API: `src/routes/admin/waba.subroute.ts` (`sync_labels_to_whatsapp`/`syncLabelsToWhatsApp`).
  - **Inbound LID-aware:** `src/services/label-identity.service.ts` (resolve LID cache→DB→WAHA `/lids/{lid}` lalu persist); `src/services/ingress/label-event.service.ts` log deterministik `[LABEL EVENT] OK/IGNORED/DIBUANG/DEGRADED`; `webhook.route.ts` fallback hold by ID.
  - **Client WAHA:** `applyChatLabelsByWahaIds` (mutasi hanya via seam), `getChatLabelObjectsOrNull`; cache objek label.
  - **Overlay WAHA lokal:** `waha-pin:2026.11.1-lid-label` (`core/engines/noweb/session.noweb.core.js` helper `resolveLabelTargetJid`; `getChatLabels`/`putLabelsToChat` targetJid LID-aware). Guard: `verify-label-lid-contract.js` (13/13), `verify-pin-lid-contract.js` (11/11), `verify-image-protocol.ps1` v4. Anchor rollback: container `clinic-waha-2026.11.1-lid-20261224_125026` (Exited) + image `waha-pin:2026.11.1-lid` (sha256 `99c7157b…`). Backup: `waha_sessions-pre-label-overlay-20261224T051824Z.tar.gz`, `wa_clinic_db-pre-label-phase1-20261224T051824Z.sql`, `clinic-waha-env-20261224.json`.
- **Bukti uji lokal (nomor internal 6288235780925 / 65154721022180@lid):** E1 PASS (cold cache; event HP 07:36:42Z → `OK ... phoneSource=db wahaLabelId=7 flagSource=id_map`). E2 PASS (LID map row source `waha_lids` terbentuk 06:36:50Z; tidak ada entitas LID palsu). E3 PASS (id 1 duplikat non-kanonik IGNORED; DB tetap). E4 PASS (flag OFF → `disabled`, 0 putLabelsToChat). E5 PASS (flag ON → `ok`; overlay targetJid LID add=[7]; label tampil di HP). E6 PASS (idempoten no-op). E7 PASS (hapus dari HP → DB false). E8 PASS (uncheck sistem → remove=[7]). E9 PASS dengan keterbatasan (1 tenant; unit 11/11). E10 PASS (WAHA stop → `failed` tanpa rollback DB; WAHA start WORKING; direkonsiliasi). E11 PASS (0 `device_removed`/`stream:error`; 0 unhandled/FATAL). E12 PASS (flag OFF kembali; 0 request WAHA). Cleanup residu id 1: 1 PUT `remove=[1]`, IGNORED, DB tetap false.
- **Gate:** typecheck/build/check:reuse (Baru 0)/check:architecture (Baru 0)/check:silent-catch PASS; suite target 74/74 PASS. `npm test` penuh (log `C:\Users\User\Documents\waha-pin\logs\label-plan-f7-final-npmtest.txt`): `Test Files 2 failed | 1207 passed | 1 skipped (1210)`, `Tests 2 failed | 9638 passed | 28 skipped (9668)`. Dua kegagalan (flaky timing di bawah beban penuh, bukan regresi fitur ini): (a) `tests/unit/reuse-gate.test.ts` #10 (89.7 dtk > 60 dtk saat beban full suite); (b) `tests/unit/staff-auth-and-reservation.test.ts` GPS test (`Test timed out in 15000ms`). Rerun isolasi PASS (55.4 dtk dan 28/28). Keduanya tercatat sebagai flaky historis (#368 & entri staff-auth di KNOWN_ISSUES). Revert-and-rerun penuh tidak dilakukan. Bukti: `C:\Users\User\Documents\waha-pin\logs\label-plan-*.txt`.
- **Residu/keterbatasan:** UI toggle dashboard belum ada (pakai PATCH API); duplikat WAHA id 1 "hold" non-kanonik tidak dihapus/tidak dipetakan (IGNORED); E9 multi-tenant runtime belum diuji; drift pre-existing `loyalty_redemptions.updated_at` di luar scope; risiko App State Baileys #3198/#3227/#2940 monitoring saja (G5); tidak ada uji chat pelanggan (G4).
- **Status deploy:** **BELUM DEPLOY KE LIVE** (lokal saja). Butuh approval terpisah + 2-step verification + WARNING (risiko WAHA/Meta).

#### 2026-12-23 - Loyalty Phase 5/5B/6 Remediation (ringkas, source)
- Fase 5/5B: perbaikan race klaim, konsistensi lifecycle/reschedule, baseline, dan guardrail terkait temuan audit loyalty.
- Fase 6: tutup temuan review ulang - legacy ditentukan oleh absennya ledger (bukan pre_loyalty null), guard manualDiscountAmount==existing untuk edit legacy, normalisasi key slot + skrip migrasi + partial unique index (migrasi baru, belum dijalankan ke live), double-apply loyalty dihapus, recompute sebelum complete, konsistensi birthDate ('' = clear), UI sync-history menandai truncated.


#### 2026-12-23 - Loyalty [AG] Otomatis + Integritas Ledger + Perbaikan [AG] Lain (belum deploy ke live)

- **Konteks:** Penutupan Fase 4C (lanjutan perbaikan [AG] loyalty/ops). Keputusan owner: GB soft-delete LiveChat = audit by-design (teks asli tetap tampil staf), GC fail-closed DB-error guard staf = tetap (dengan catatan opt-out klasifikasi), GD URL publik loyalty nomor HP = accepted risk (#392). Plan eksekusi: `plans/plan-perbaikan-4-temuan-20261223.md`.
- **Perubahan:**
  1. **Loyalty otomatis + integritas ledger (Fase 2 [AG], migrasi `20261222120000_loyalty_auto_apply_integrity` & `20261222121000_child_birth_date_source` dibuat, BELUM dideploy ke live):** klaim otomatis semua jalur booking via `applyAutoLoyaltyForReservation` (max(manual,loyalty), tie=manual; voucher hanya terpakai bila menang), milestone terlewat dicatat `LAPSED` (tanpa kredit retroaktif), acuan ultah = `booking_date`, pola tukar tempat (ke-4 ultah booking = 30% ultah; milestone 10% pindah ke ke-12; ke-8 tetap 20%). `counts_for_loyalty=false` untuk historis/import, `pre_loyalty_discount_amount`, arsip void klaim sebelum delete + restore relink voided, baseline korektif kartu offline diff append-only (sumber `offline_card` / void `baseline_sync_removed`), `birth_date_source` (`estimated`/`confirmed`) + skrip rekonsiliasi (birth date sumber eksternal tetap perlu verifikasi).
  2. **Perbaikan [AG] lain:** paginasi WAHA membawa metadata `truncated/hasMore` apa adanya (UI label "sebagian (cap 5.000 chat)"); determinisme repeat-order kronologis + skrip rekonsiliasi dry-run/apply (`reconcile-repeat-order-flag.ts`, belum dijalankan apply ke live, butuh approval owner #395); hardcode default KalaWeb guidance dihapus (artikel tampil hanya bila tenant set `guidancePublicBaseUrl`/`guidanceCmsUrl` atau env terkait; tanpa config -> `[]`, tanpa fetch/URL karangan).
  3. **Dokumentasi/registry:** update `FEATURE_INVENTORY.md`, `KNOWN_ISSUES.md` (#390 tetap DITUNDA menunggu persetujuan visual owner, #392 GD accepted risk, #395 historis menunggu approval owner, #398 catatan kecil birth_date_source skrip rekonsiliasi), `ui-registry.json` (+LiveChatRightSidebar/LiveChatStaffTimelineTab/CustomerDetailPanel), ADR-002 revisi 2026-12-22.
  4. **S4 soft-delete (GB, audit by-design):** TIDAK ada perubahan perilaku kode; test regresi mengunci teks asli tetap tersimpan/disiarkan saat `markMessageDeleted`.
- **Verifikasi (bukti gate lokal, belum deploy live):** `npm run typecheck` PASS; test terarah loyalty/contact-policy/child-birthdate/waha-pagination/message-actions-vertical PASS; `npm run build` PASS; `npm --prefix packages/admin-dashboard run build` PASS; `npm run check:reuse` PASS; `npm run check:ui-reuse` PASS; `npm test` penuh (lihat bagian gate laporan Fase 4C untuk output/exit code apa adanya). **Belum deploy ke live.**
#### 2026-12-21 - Deprecate Total: Warning Medis Otomatis (STRICT MEDICAL ESCALATION) & Triage ESCALATE Medis (#396)

- **Konteks:** Keputusan bisnis eksplisit — matikan total fitur warning medis otomatis. Insiden 21 Des 2026 08:40 WIB: setelah auto-release 24 jam percakapan medical_concern, state machine membaca riwayat lama (keluhan 19 Des) dan mengirim warning medis deterministik + eskalasi/alert MEDICAL_EMERGENCY_HIGH ke customer yang hanya menanya slot kosong ("Bu bidan ada yang kosong"). Akar masalah: dua jalur otomatis (state machine + V3 triage gate) sama-sama bisa memicu warning/eskalasi medis berbasis deteksi deterministik atas riwayat tanpa TTL. Plan: plans/2026-12-21-deprecate-warning-medis.md (#396).
- **Perubahan (fondasional, hapus jalur — bukan tambal-sulam prompt/regex):**
  - **State machine (src/state-machine/machine.ts, src/state-machine/conversation-gates.ts):** hapus blok STRICT MEDICAL ESCALATION (deteksi MedicalDetectionService, evaluateMedicalGate, escalateToHumanHandling medis, alert MEDICAL_*, balasan safetyReply) dan hapus MedicalGateInput/evaluateMedicalGate. Jalur percakapan normal tetap lanjut ke V3.
  - **V3 triage gate (src/v3/agent/pipeline/medical-signal-detector.ts, src/v3/agent/agent-runner.ts, src/v3/tools/clinic-faq.tool.ts, src/v3/domain/types.ts):** hapus cabang ESCALATE medis/trauma, hapus detectHighSeverityEmergency, hapus import MedicalDetectionService dari pipeline, hapus topik triage_escalate; gate triase kini hanya SCREEN (pasca-vaksin) / ASK_STAGE (maternal) / SAFE. detectPhysicalTraumaSignal tetap dipertahankan untuk isMedicalSafetyQuery sanitizer.
  - **Dipertahankan (di luar scope):** MedicalDetectionService & medical-keywords.ts (utilitas non-warning: staging FAQ, filter katalog), skrining SCREEN/ASK_STAGE, tool LLM escalate_to_human (keputusan AI/admin), alur medical_concern historis/admin, prompt SAFETY_NO_MATCH, guardrail sanitizeMedicalAffirmation.
  - **Test:** tests/unit/medical-silent-escalation.test.ts diganti tests/unit/medical-warning-deprecated.test.ts (adversarial: insiden 21 Des, 4 parafrase normal, 4 gejala keras → tidak ada warning/eskalasi/alert medis; V3 tetap dipanggil). Update conversation-gates.test.ts, v3-triage-gate.test.ts, fase8-rag-prompt-log.test.ts, tests/v3/agent-runner.test.ts, tests/integration/v3-conversation-matrix.test.ts (CM-08/18/21).
- **Verifikasi (bukti Fase 1-2 yang sudah ada; gate Fase 3 docs rerun):** Fase 1 terarah lulus (v3-triage-gate, fase8-rag-prompt-log, agent-runner, v3-conversation-matrix, vaccine-screening-conflict, v3-safety-sanitizer, medical-signal-detector) + typecheck/build/check:reuse PASS. Fase 2 terarah 100/100 lulus; npm test penuh 9259 lulus / 1 gagal (reuse-gate timing #10, pre-existing flaky beban mesin, bukti isolasi 14/14 lulus) / 28 skipped. Grep audit: evaluateMedicalGate|MedicalGateInput|detectHighSeverityEmergency|triage_escalate|TRIAGE_GATE:ESCALATE = 0 di src; MedicalDetectionService|detectMedicalConcern di src/state-machine & src/v3/agent/pipeline = 0; string warning medis deterministik = 0 di src. Fase 3 (docs) menjalankan gate ulang — lihat laporan eksekusi.
- **Risiko/sisa:** jaring pengaman medis deterministik otomatis hilang (keputusan bisnis); handoff medis hanya via tool escalate_to_human atau admin. Alert MEDICAL_EMERGENCY_HIGH masih mungkin dari tool LLM (di luar scope).
- **Status deploy:** **DEPLOYED TO LIVE 2026-12-21** (merge `f2baea12be5ed555c9aa60ecda2d748a7dea692d`, mencakup `7b06f25d`; feat commit `7a944aab3317a4b22b8ffaaeb903127b0bf91c4c`; branch `deploy/2026-12-16-pin-387-merge` → `origin/deploy/2026-11-13-merged`). Gate deploy Fase 5: `GET /health` 200, `GET /ready` 200, `GET /cta` 200 READY; WAHA `waha-pin:2026.11.1-lid` StartedAt `2026-12-16T03:31:30Z` sesi `WORKING`; warning undefined/grep=0. Drift DB 13 pernyataan saat deploy terbukti pre-existing sejak deploy #387; tambahan drift di luar 13 pernyataan itu tidak terbukti dari log deploy #387 (bukti lokal: `head -40` log) — dinyatakan apa adanya. Redis `127.0.0.1:6379` ECONNREFUSED berulang sejak #387 (pre-existing). Backup: server `/opt/wa-clinic-bot/backups/deploy-396-20261221T060753Z/`, lokal `C:\Users\User\Documents\waha-pin\backups\deploy-396-20261221T060753Z/`. Server tidak di-pull oleh fase docs ini.

#### 2026-12-18 - Fix [AG]: Integritas Pengukuran Tracking Klik Meta (Fase 1) — Retensi Klik, Jendela Klaim 30 Hari, Telemetri Fallback

- **Konteks:** Audit efektivitas iklan 1–18 Des menemukan jebakan pengukuran: cron menghapus klik ditinggalkan berumur >7 hari, sehingga snapshot klik lama tampak “100% terpasang” dan abandonment klik→chat (±62–68% dari klik asli, direkonstruksi dari log cron) tidak terlihat. Penjahit klik→pelanggan sendiri terbukti sehat (semua kode yang tiba di pesan terpasang). Fallback CTA tanpa kode di landing juga tidak terinstrumentasi sama sekali.
- **Perubahan:**
  1. **Retensi (`src/services/cron.service.ts`):** `cleanupOldAdClicks` tidak lagi hard-delete klik ditinggalkan; setelah melewati jendela klaim, `trackingCode` dilepas (NULL) dan baris dipertahankan sebagai denominator funnel yang benar.
  2. **Jendela klaim 30 hari (kanonis):** konstanta `TRACKING_CODE_CLAIM_WINDOW_MS` di `src/routes/tracking.route.ts` dipakai `generateTrackingCode` (`expires_at`), pencocokan atribusi (`src/services/ad-attribution.service.ts`, termasuk fallback memori), dan cron.
  3. **Observabilitas:** log `[ATTRIBUTION MISS]` saat kode berbentuk tracking tiba tetapi tidak ada klik yang bisa diklaim (sebelumnya jalur senyap); endpoint baru `POST /api/tracking/fallback` (rate-limit + auth/origin sama seperti `/click`) mencatat CTA fail-open dari `src/landing/public/go.html` dengan reason `timeout|error|no_code` via beacon — termasuk penghapusan kode literal `'promo'` saat API tidak mengembalikan kode.
- **Verifikasi:** `tests/unit/tracking.test.ts` (klaim 30 hari + retensi tanpa hard-delete + telemetri go.html), `tests/integration/ad-click.test.ts` (endpoint fallback 401/204), `ad-attribution.test.ts`, `code-generation.test.ts` hijau; typecheck hijau. Tanpa migrasi skema.

#### 2026-12-16 - Deploy Live #387: Pin LID + Sinkron Pin Dua Arah Request-Driven (app `a0daa35e` + overlay WAHA `2026.11.1-lid`)

- **Konteks:** Fitur #387 (pin LID overlay + sinkron pin dua arah request-driven + pre-check B) dan #388 resmi di-deploy ke live setelah Gate 0 (semua rekomendasi D1–D10; freeze #387 dicabut atas pernyataan eksplisit pengguna), deploy app 1-step, dan swap WAHA 2-step. Plan: `plans/2026-12-16-deploy-git-live-pin-387.md`. Laporan lengkap: `backups/deploy-387-20261216T021656Z/DEPLOY-REPORT.md` di server (`/opt/wa-clinic-bot/`) dan salinan lokal `C:\Users\User\Documents\waha-pin\logs\DEPLOY-REPORT-387-20261216.md`.
- **Git:** push non-force `origin/deploy/2026-11-13-merged` = `a0daa35e010e22f9a646aa7136214904e9a99cc0` (merge 32 commit remote + #387 + #388 + cherry-pick analytics live `a0f578a7`, plus remediasi `32feaccc`/`a0daa35e` dari merge; KNOWN remote dinomori ulang 389–395). Commit live unik diselamatkan sebagai `origin/rescue/live-4a7c99fc-20261216` = `4a7c99fc916079f2663667e454913e2737dbe3e1`. Branch kerja lokal: `deploy/2026-12-16-pin-387-merge`. Server: branch `live/deploy-387-20261216` @ `0d72586ff4a0138baf5a840e330938bf9a1770c5` (target `a0daa35e` + cherry-pick commit Caddyfile `b79fc66f6d11d004aab1e8762c978b88ee24cd04`; sha256 Caddyfile `6be26693…`, berisi `/kala*` → `kala-dashboard:8621` + 2 vhost OpenSEO).
- **Aplikasi:** `scripts/deploy-prod.sh` exit 0 (log `backups/deploy-387-20261216T021656Z/deploy-prod-app-20261216T030950Z.log`); image lama di-tag `wa-clinic-bot-app/worker:pre-pin-387-20261216`; app/worker recreate; `/health` 200, `/ready` 200. Empat migrasi terpasang (`finished_at` terisi di DB live 2026-12-16 03:14:50 UTC): `20261214100000_add_conversation_pin_columns`, `20261214110000_add_tenant_sync_pin_whatsapp`, `20261214131912_add_followup_provider_outage_control`, `20261215120000_add_conversation_pin_state_changed_at`. Peringatan drift hanya dari tabel backup lama non-pin + `DROP DEFAULT` (pre-existing; tabel backup lama tidak dihapus).
- **WAHA:** compose service `waha` diubah 1 baris → `image: waha-pin:2026.11.1-lid` (sha256 compose `0d3c9de9…`; backup pre-overlay `docker-compose.pre-overlay.yml` sha256 `e4b00365…` di direktori backup yang sama). Swap T0 `2026-12-16T03:31:28Z`; container baru Id `e2455410…`; image overlay id `sha256:99c7157b…` di atas base digest resmi `devlikeapro/waha:noweb-2026.11.1@sha256:64aa714a…`; sesi `default` WORKING sejak `03:31:46Z` (18 detik, tanpa QR); monitor awal 10 menit 0 pola terlarang; `GET /api/version` 2026.11.1; webhook aplikasi normal (`POST /webhook` 200). Tidak ada uji pin chat pelanggan pada deploy ini.
- **Flag & data:** flag tenant `sync_pin_to_whatsapp=false` (OFF, aman secara default; mengaktifkan adalah keputusan terpisah + wajib uji chat internal); jumlah `is_pinned=true` di DB live = 0 (tidak ada pin test). Backup lengkap di `/opt/wa-clinic-bot/backups/deploy-387-20261216T021656Z/` (dump DB pra-deploy & pra-app, tar volume sesi pre-overlay & pre-swap, bundle rescue live, artefak compose/Caddyfile, tar image overlay, log deploy, `DEPLOY-REPORT.md`).
- **Status monitoring:** monitoring lanjutan pasca-swap ≥30 menit selesai pada Fase 6 — poll 03:47/03:51/03:56Z dan final 04:02:34Z (±31 menit, WAHA `Up 31 minutes`): sesi `default` WORKING, versi 2026.11.1, semua container Up (app healthy), `/health`+`/ready` 200, pola terlarang WAHA sejak swap 0 untuk semua pola, log app `P2022`/`unhandled`/`FATAL` 0, Caddyfile hash tetap, flag `f`/OFF, pin count 0, aktivitas webhook/pesan normal naik selama monitoring; tidak ada rollback (bukti `waha-pin/logs/deploy-f6-monitoring.txt`, ringkasan di lampiran `DEPLOY-REPORT.md`). Monitoring 24 jam tetap diperlukan/dipantau berkala di luar sesi deploy. **Residu tercatat:** entri `pin_v1` PN lama tetap ada; archive/unread WAHA belum LID-aware; drift tabel backup lama non-pin dicatat terpisah; branch server punya commit Caddyfile lokal dan baris overlay compose live (1 baris) tidak ada di git — bila compose digenerate ulang dari git, baris overlay harus diterapkan lagi secara sadar. Larangan `OP.REMOVE` tetap permanen. Gate Fase 2 lokal: semua gerbang exit 0; vitest pin+analytics 163 lulus; `npm test` penuh 9.264 lulus / 1 gagal (`reuse-gate` timing, terisolasi 14/14 lulus, pre-existing) / 28 skipped.

#### 2026-12-16 - Fitur: Sinkron Pin Dua Arah WhatsApp ↔ Dashboard — Request-Driven Targeted + Pre-check Aksi (#387)

- **Konteks:** Sinkron pin sebelumnya satu arah (dashboard → WhatsApp); pin/unpin dari HP tidak terbaca balik ke dashboard, dan mengklik pin/unpin di dashboard selalu mengirim tulis WAHA walau status di WhatsApp sudah sama dengan target. WAHA tetap tidak mengirim event/webhook pin (perubahan dari HP hanya masuk store internal WAHA), jadi solusi yang dipakai adalah baca targeted per 1 percakapan **request-driven** — tanpa cron/polling/background scan baru. Plan: `plans/2026-12-15-pin-reverse-sync.md`. Detail: `docs/KNOWN_ISSUES.md` #387.
- **Perubahan per lapisan:**
  - **DB:** migrasi `20261215120000_add_conversation_pin_state_changed_at` (kolom nullable `pin_state_changed_at`); `togglePinConversation` mengisi kolom; `applyExternalPinState` CAS tenant-scoped (fail-closed) untuk update dari status eksternal.
  - **Domain/service:** `src/domain/pin-state.ts` (normalisasi `pinned` timestamp ms/detik/null/`undefined`=unknown; prioritas baris LID > PN) + `src/services/pin-sync.service.ts` (single-flight read, cache LID TTL 300 dtk, grace 30 dtk khusus refresh A/D; pre-check B tanpa grace dan tanpa tulis DB/SSE). Registry modul +2 capability, `docs/MODULE_INDEX.md` 59→61.
  - **WahaClient targeted reads:** `getChatPinsByIds` (`POST /chats/overview` merge=false, guard `PIN_SYNC_MAX_TARGET_IDS=8`, hanya `{id,pinnedKnown,pinned}` — field sensitif tidak pernah dibaca keluar/di-log), `getLidLookupForPhone`, `getLidLookupForLid`. Tulis pin kini tenant-scoped: `syncPinToWhatsAppForConversation` memakai `getWahaClientForTenant(tenantId)` + gate provider WABA.
  - **Route:** pre-check di `PATCH /api/admin/live-chat/conversations/:id/pin` — bila status WA sudah sama dengan target, WAHA pin/unpin **tidak dipanggil**, respons 200 `{success:true, isPinned, wahaSync:'already', wahaAlreadySynced:true, status:'already_pinned'|'already_unpinned', message:"Percakapan sudah (tidak) disematkan di WhatsApp."}` (DB/SSE tetap diselaraskan); bila berbeda → `wahaSync:'ok'|'failed'`; bila tak terbaca (`unknown`/`unavailable`) → fallback aksi normal (idempoten); flag OFF/provider WABA → `wahaSync:'disabled'` tanpa panggilan WAHA. Route baru `POST /api/admin/live-chat/conversations/:id/pin/refresh` (refresh A/D; hasil `updated`/`unchanged`/`disabled`/`unavailable`/`not_found`/`skipped_recent`/`conflict`).
  - **FE:** `handleTogglePin` toast info untuk `already` (via `useUiFeedback`); `refreshPinState` di `useLiveChatThreads`; wiring `LiveChatMonitor` → `useLiveChatActiveThread` (saat percakapan dibuka/dipilih) & `useLiveChatSse` (SSE reconnect/tab visible, percakapan terbuka saja); wording flag dua arah di `Settings.tsx` + `WhatsAppProviderPanel.tsx`.
  - **Env opsional baru** (`.env.example`): `PIN_SYNC_MAX_TARGET_IDS=8`, `PIN_SYNC_GRACE_SECONDS=30`, `PIN_LID_CACHE_SECONDS=300` — tanpa env cron apa pun.
  - **Reuse gate:** baseline resmi `src/integrations/waha/client.ts` dinaikkan 1804→1886 (+82; baseline 185→186) lewat jalur resmi `--update-baseline --allow-update --allow-increase --reason=…` untuk metode baca targeted sinkron balik ini; alasan dicatat di `docs/KNOWN_ISSUES.md` #387.
- **Bukti uji live Fase 5 (2026-12-15/16, lokal):** Tahap 1 PATCH pin (`differs`) → `wahaSync:'ok'` versi 17→18; Tahap 2 `already_unpinned` → 200 `wahaSync:'already'` tanpa POST pin/unpin di log WAHA, versi tetap 19; Tahap 3 `already_pinned` → `already`, tanpa write, versi tetap 20; Tahap 4 `differs` dua arah → `ok` write pin (21→22) dan unpin (22→23); Tahap 5 refresh A → `updated` lalu `unchanged`, cleanup `ok` (24→25), flag OFF → `disabled` dengan 0 panggilan WAHA, idle 120 dtk 0 request; kondisi akhir flag OFF, tidak ter-pin, sesi WORKING, 0 pola terlarang. Bukti: `waha-pin/logs/pin-reverse-fase5.txt`.
- **Verifikasi / regression gate Fase 6 (2026-12-16):** `npm run typecheck` PASS; `npm run build` PASS; `npm run check:reuse` PASS (186 baseline / 0 baru, setelah kenaikan resmi `client.ts` +82 di atas); `npm run check:architecture` PASS (58/0 baru); `npm run check:silent-catch` PASS (backend 0/0, frontend 162/162, unlogged500 0/0); vitest pin **13 file / 160 tes PASS**; dashboard `tsc --noEmit` + `build` PASS; drift check Prisma `-- This is an empty migration.` `npm test` penuh: **9.109 lulus / 4 gagal / 28 skipped** (9.141 tes, 1.154 file) — keempat kegagalan **terbukti pre-existing**: 3× `reservation-series-address` (`PAST_SESSION_DATE`) tetap gagal 3/3 saat diisolasi dengan file test+service bersih terhadap HEAD, dan 1× `reuse-gate` #10 timing (91 dtk > 60 dtk di bawah beban suite penuh) lulus 14/14 saat diisolasi. Bukti: `waha-pin/logs/pin-reverse-f6-tests.txt`.
- **Catatan:** **Belum deploy — deploy freeze #387 tetap aktif.** Tanpa cron/polling/background scan; overlay WAHA tidak diubah; residu entri `pin_v1` PN lama tetap ada; perubahan dari HP untuk chat yang tidak dibuka tidak otomatis tampil sampai chat dibuka/disertai aksi. Larangan `OP.REMOVE` tetap permanen.

#### 2026-12-15 - Fix: Pin/Unpin WhatsApp untuk Akun LID — Resolusi Target LID di Overlay WAHA (#387)

- **Konteks / akar masalah:** Akun uji memakai LID addressing (chat `6288235780925@s.whatsapp.net` ↔ LID `65154721022180@lid`; state `regular_low` punya dua index `pin_v1` PN + LID). Overlay WAHA lama hanya menulis index **PN** (hook `wid.chat` → `@s.whatsapp.net`), padahal HP mengikuti index **LID** — pin/unpin via PN kembali HTTP 201 dan mengubah state lokal tetapi tidak mengubah pin di HP. Uji kausal membuktikan unpin via LID (`POST /chats/65154721022180%40lid/unpin`) melepas pin di HP. Pendukung: Baileys `appPatch` tidak memeriksa error nested collection pada balasan server (201 bukan jaminan diterapkan), dan referensi tulir/whatsmeow #1301 untuk perilaku akun LID-migrated. Detail: `docs/KNOWN_ISSUES.md` #387 dan `plans/2026-12-15-waha-pin-lid-fix.md`.
- **Perbaikan (overlay lokal saja, `src/**` aplikasi tidak diubah):**
  - **Overlay `overlay-2026.11.1/core/engines/noweb/session.noweb.core.js`:** helper `resolvePinTargetJid` (konversi `@c.us`→`@s.whatsapp.net`; resolusi LID via `resolveContactLid`→`lidMapping.getLIDForPN` atau fallback `store.findLidByPN`; fallback PN); `chatsPutPin` memakai `targetJid` untuk `getMessagesByJid` (fallback jid asli bila kosong) dan `chatModify({pin,lastMessages}, targetJid)`, tetap `OP.SET` **tanpa `OP.REMOVE`**, dengan log info `chatsPutPin: chatId=… jid=… targetJid=… pin=…`.
  - **Image & guard:** image baru `waha-pin:2026.11.1-lid` (id `99c7157be6bb`, base digest resmi `sha256:64aa714a…`); `verify-image-protocol.ps1` **v3** — image baru PASS, image lama `waha-pin:2026.11.1-standard` FAIL (kontrol negatif); uji statis `verify-pin-lid-contract.js` 11/11 PASS; endpoint verify ALL PASS. Container aktif `clinic-waha` = image LID; rollback anchor baru `clinic-waha-2026.11.1-standard-20261215_125855`.
- **Hasil uji lokal:** Fase 4 via WAHA API — M1 pin `@c.us` 201 (state 8→9, HP ter-pin), M2 unpin `@c.us` 201 (9→10, HP lepas), M3 pin `@s.whatsapp.net` 201 (10→11, HP ter-pin), M4 unpin `@lid` 201 (11→12, HP lepas), M5 unpin ulang `@c.us` 201 (12→13, HP tetap lepas), 4.6 pin chat tanpa pesan → 422 `NoLastMessageInChatException` tanpa mutasi. Fase 5 via dashboard app — PATCH pin `true`/`false` → 200 `wahaSync:"ok"` dua arah (state 13→14→15, HP mengikuti). Semua sesi `WORKING`, 0 pola terlarang; flag `sync_pin_to_whatsapp` dikembalikan OFF (API + DB).
- **Test repo (Fase 6):** `tests/unit/waha-pin-protocol-contract.test.ts` diperluas ke 5 kasus (`@c.us` ter-encode PN, `@lid` pin/unpin dengan `axios.get` di-mock, HTTP 500 pin `@lid` → `false`); `tests/unit/whatsapp-pin-sync.test.ts` diperluas ke 14 kasus (`@lid` pin/unpin dan `@c.us` diteruskan apa adanya tanpa suffix ganda; detail resolusi LID tidak di-assert di service karena kontrak overlay). **Verifikasi Fase 6 (run 2026-12-15):** `npm run typecheck` PASS (exit 0); `npm run build` PASS (root: backend `tsc` + copy landing/config assets); `check:reuse` PASS (186 baseline / 0 baru); `check:architecture` PASS (58 baseline / 0 baru); `check:silent-catch` PASS (backend 0/0, frontend 162/162, unlogged500 0/0); vitest pin terkait **5 file / 38 tes PASS** (termasuk 6 kasus baru di atas). `npm test` penuh: **8.991 lulus / 4 gagal / 28 skipped** (9.023 tes, 1.147 file) — keempat kegagalan **terbukti pre-existing via revert-and-rerun** (file perubahan Fase 6 dikembalikan ke HEAD lalu test yang sama dijalankan ulang): 3x `reservation-series-address` tetap gagal `PAST_SESSION_DATE` 3/3 (fixture tanggal sudah lewat; file test bersih terhadap HEAD), dan 1x `reuse-gate` #10 durasi 78.683 dtk > 60 dtk di bawah beban suite penuh (terisolasi lulus 14/14, #10 dalam 45.926 dtk; gate `:reuse` standalone juga PASS). Bukti log: `waha-pin/logs/F13-regression-*.txt`, `F13-revert-rerun-preexisting.txt`.
- **Catatan:** **Belum deploy — deploy freeze #387 tetap aktif.** Residu: entri `pin_v1` PN lama tetap ada (sengaja tidak dihapus); `chatsPutArchive`/`chatsUnreadChat` belum LID-aware (future risk); sinkron tetap satu arah. Larangan `OP.REMOVE` tetap permanen.

#### 2026-12-14 - Fitur: Pause Otomatis & Anti-Burst Follow-Up Saat Provider WhatsApp Down (#388)

- **Konteks:** Saat gangguan Meta/WAHA, worker follow-up mencoba 20 item/tick dan semuanya habis sebagai `FAILED` tanpa retry, memicu alert storm, tanpa pause otomatis — flag `isRateLimit` driver tidak pernah dikonsumsi. Perbaikan fondasional 11 fase (Phase 1–7 classifier/retry/health/gate/recovery/pause-manual, Phase 8 alert transisi + dokumentasi, Phase 9 remediasi reviewer, Phase 10 remediasi re-review N-1..N-9, Phase 11 penutupan catatan reviewer final S-1/S-2/S-3/M-1/M-2). Detail: `docs/KNOWN_ISSUES.md` #388. **Belum deploy** (deploy freeze #387 aktif).
- **Perbaikan per lapisan:**
  - **Kontrak error:** classifier kanonis `classifySendFailure` (`src/integrations/whatsapp/send-failure.ts`) — error driver kini membawa `httpStatus`/`kind` terstruktur (`PROVIDER_DOWN`/`RATE_LIMIT`/`RECIPIENT_INVALID`/`CONTENT_REJECTED`/`CUTOFF`/`UNKNOWN`); `typing.service` meneruskan `sendFailure` utuh, bukan string generik.
  - **State retry:** kolom `attempts`/`next_retry_at`/`last_error_code`/`last_error_class`/`last_attempt_at` pada `follow_ups` + index `[tenant_id, status, next_retry_at]` (migrasi `20261214131912`).
  - **State health persisten:** tabel `whatsapp_provider_health` + `WhatsappProviderHealthService` — suspend per tenant+provider setelah N `PROVIDER_DOWN`, probe atomik ber-lease, cooldown eksponensial ter-cap.
  - **Gate worker:** sebelum batch, worker memeriksa izin kirim dengan urutan cut-off → pause manual → mode libur → jam kerja → gerbang outage provider (suspended → skip terlog); kegagalan provider/rate-limit menghentikan sisa batch (`FOLLOWUP_BATCH_ABORTED` + `break`).
  - **Recovery:** saat tick probe, sebelum probe dikirim → backlog dijadwalkan ulang bertahap via alokator slot beban-aware (dedupe via `last_recovery_at` yang ditulis `confirmProbe`).
  - **Pause manual:** endpoint `GET|PATCH /api/admin/follow-ups/delivery-control` (status pause + kesehatan provider + backlog; alasan wajib saat pause, teraudit) + panel UI antrean follow-up.
  - **Alert transisi episode (Phase 8):** `FOLLOWUP_PROVIDER_DOWN` (WARNING) sekali per episode via klaim atomik `last_alerted_at`, `FOLLOWUP_PROVIDER_RECOVERED` (INFO) saat pulih lalu penanda direset; best-effort, tidak pernah menggagalkan keputusan suspend.
  - **Registrasi modul:** capability `whatsapp.send_failure` + `followup.provider_health` di `scripts/module-registry.json` (`docs/MODULE_INDEX.md` digenerate ulang, 59 modul).
  - **Remediasi reviewer (Phase 9):** status HTTP WAHA kini diteruskan di transport/driver WAHA/typing dan dipetakan deterministik di classifier (404 RECIPIENT_INVALID, 400/422 CONTENT_REJECTED, 401/403 UNKNOWN tanpa suspend); cabang CUTOFF di applySendFailure hanya melepas klaim tanpa mengubah item; RATE_LIMIT tidak menghabiskan attempts dan tidak pernah terminal (backoff basis tetap ter-cap 240 mnt); resume pause manual menyebarkan backlog overdue lebih dulu (rescheduleOverdueAfterPause, ringkasan data.resumeReschedule); alert DOWN/RECOVERED tenant-aware (tenantId top-level); endpoint reset baru POST /api/admin/follow-ups/delivery-control/reset; minor: retryFollowUp admin me-reset attempts/next_retry_at/last_error_*, teks PROVIDER_STALE diperjelas, confirmProbe atomik via updateMany, recordSuccess mereset last_alerted_at, gerbang health dipanggil setelah mode libur & jam kerja, countDueBacklog menyamakan filter worker, dead-code httpStatus di engine dibersihkan.
  - **Remediasi re-review (Phase 10, N-1..N-9):** gate status sesi WAHA sebelum batch (`getSessionStatusForTenant`, status non-WORKING → `PROVIDER_DOWN` + log `FOLLOWUP_PROVIDER_SESSION_NOT_WORKING`, status tak terbaca fail-open) agar sesi mati tidak membakar 20 item/tick sebagai error per-item; item retry-wait (`next_retry_at` terisi) dikecualikan dari aturan `OVERDUE_48H` agar rate-limit >48 jam tidak membunuh backlog; endpoint reset kini menyebarkan backlog (`rescheduleOverdueAfterPause`) sebelum `reset()` dengan `resumeReschedule` di response+audit; label stale khusus pause `PAUSE_STALE` + `staleCancelledCount` diteruskan di resume/reset (bukan label holiday/provider yang salah); endpoint reset membatasi `reason` maks 500 karakter dan memvalidasi `provider` terhadap gateway aktif tenant (400 bila tidak sama, gagal resolve tetap diizinkan best-effort dan dicatat di audit); classifier `classifySendFailure` kini provider-aware (WAHA 422 → `PROVIDER_DOWN`, WAHA 404 → `RECIPIENT_INVALID`, WABA 422 → `CONTENT_REJECTED`, WABA 404 → `UNKNOWN`; 400/401/403 dan 429/5xx/jaringan tidak berubah). Dokumentasi: jalur media WAHA (`sendImageDetailed`) tercatat belum memakai classifier (N-7), endpoint reset dinyatakan API-only belum ada UI dashboard (N-8), dan rentang baris delivery-control di KNOWN_ISSUES #388 diperbarui ke aktual GET 533-581 / PATCH 583-653 / reset 655-723 (N-9). Tidak ada env baru.
  - **Penutupan catatan reviewer final (Phase 11, S-1/S-2/S-3/M-1/M-2):** (S-1) plafon absolut retry-wait `FOLLOWUP_RETRY_MAX_AGE_DAYS` default 14 hari di `processDueFollowUps` sebelum blok `OVERDUE_48H` — item `next_retry_at` terisi yang umurnya lewat plafon di-`CANCELLED` + `PROVIDER_STALE` (`processing_claimed_at`/`next_retry_at` dikosongkan), menutup retry-tanpa-batas jalur `RATE_LIMIT` yang tidak menaikkan `attempts`; (S-2) label stale dibedakan — `rescheduleOverdueAfterPause(tenantId, { staleCancelReason })` default `PAUSE_STALE` untuk resume pause manual (PATCH tanpa opsi), jalur reset meneruskan `PROVIDER_STALE`; (S-3) endpoint reset membaca `snapshot` kesehatan sebelum reset dan hanya menyebar backlog bila `SUSPENDED` — bila HEALTHY jadwal tidak disentuh, `resumeReschedule: null` di response + audit, `reset()` tetap berjalan, validasi lain tidak berubah; (M-1) komentar `getSessionStatusForTenant` dikoreksi jujur (`null` hanya bila resolusi sesi gagal; WAHA tak terjangkau → `'DISCONNECTED'` → diblokir gate) tanpa mengubah perilaku; (M-2) pemetaan 4xx di `docs/FEATURE_INVENTORY.md` baris Provider Outage Guard diselaraskan ke provider-aware pasca-Phase 10 (WAHA 404 → `RECIPIENT_INVALID`, WAHA 422 → `PROVIDER_DOWN`, WABA 400/422 → `CONTENT_REJECTED`, WABA 404 → `UNKNOWN`, 401/403 → `UNKNOWN`, 429/5xx/jaringan sesuai aturan lama). Env baru Phase 11: `FOLLOWUP_RETRY_MAX_AGE_DAYS` (default 14).
- **Env baru** (semua opsional, default di kode; didokumentasikan di `.env.example`): `FOLLOWUP_PROVIDER_GUARD_ENABLED`, `FOLLOWUP_PROVIDER_SUSPEND_AFTER`, `FOLLOWUP_PROVIDER_COOLDOWN_MINUTES`, `FOLLOWUP_PROVIDER_COOLDOWN_MAX_MINUTES`, `FOLLOWUP_PROVIDER_PROBE_LEASE_MS`, `FOLLOWUP_RECOVERY_DEDUPE_MINUTES`, `FOLLOWUP_MAX_ATTEMPTS`, `FOLLOWUP_RETRY_BACKOFF_MINUTES`, `FOLLOWUP_RATE_LIMIT_BACKOFF_MINUTES`, `FOLLOWUP_RETRY_MAX_AGE_DAYS` (Phase 11, default 14).
- **Verifikasi (Phase 11, run terakhir):** typecheck PASS; suite outage terkait 7 file / **112 tes hijau** (Phase 10: 108; Phase 11 menambah 4 kasus — gate 28 termasuk S-1 retry-wait 15 hari→`CANCELLED`/`PROVIDER_STALE` vs 3 hari→tetap diproses, manual-pause 21 termasuk delegasi `PROVIDER_STALE` jalur reset + reset SUSPENDED→reschedule vs HEALTHY→`resumeReschedule: null`, classifier + propagation termasuk N-6 provider-aware); batch integrasi terkait 5 file / **87 tes hijau**; check:architecture PASS (58 baseline / 0 baru); check:silent-catch PASS (backend 0/0, frontend 162/162, unlogged500 0/0); check:reuse PASS (186 baseline / 0 baru); npm run build + dashboard build PASS. check:env-contract tetap FAIL karena .env.worker belum ada di mesin ini (lingkungan, bukan kode; tidak dibuatkan secret). Baseline gate tidak diubah pada Phase 11. npm test penuh Phase 11 (run 2026-12-15): **8.981 lulus / 6 gagal / 28 skipped** (9.015 tes, 1.146 file) — kegagalan: 3x reservation-series-address `PAST_SESSION_DATE` (fixture tanggal test sudah lewat; rerun terisolasi tetap 3 gagal yang sama, file test bersih terhadap HEAD dan tidak disentuh Phase 11), 1x reuse-gate durasi 82.512 dtk > 60 dtk di bawah beban suite penuh (standalone `check:reuse` PASS 186/0 dalam 48,9 dtk), dan 2x media-watermark-autoprune (rerun terisolasi lulus 15/15; file test bersih terhadap HEAD, hanya mengimpor `media.service`/`prisma`/`fs` — tidak ada file Phase 11 dalam rantai impornya — sehingga kegagalan hanya muncul di bawah beban suite penuh dan bukan regresi Phase 11).

#### 2026-12-14 - Fitur: Sinkronisasi Pin Percakapan ke WhatsApp via Endpoint Kustom WAHA (Opt-in) (#387)

- **Konteks:** Pengguna mem-pin percakapan di dashboard (tersimpan di DB sejak #384) tetapi pin tidak muncul di WhatsApp. Audit membuktikan WAHA tidak punya endpoint pin-chat (25 controller disisir di dalam container image `noweb-2026.7.2`; hanya pin *pesan*), padahal mekanisme Baileys-nya identik dengan label/arsip (`chat-utils.js:487-499`, patch App State `pin_v1`).
- **Perbaikan:**
  - **Endpoint kustom WAHA** `POST /api/{session}/chats/{chatId}/pin|unpin` — patch 3 lapis meniru `archive` (abc `NotImplementedByEngineError` → NOWEB `chatModify({pin,lastMessages})` `@Activity()` → controller `CanSession(Action.Send)`). Divalidasi sebagai image overlay `waha-pin:2026.7.2-test` di atas digest resmi; patch TS setara disiapkan di source `2026.7.2` dan `2026.11.1`.
  - **Opt-in per tenant:** `tenants.sync_pin_to_whatsapp` (migrasi `20261214110000`, default `false`), diekspos di GET/PATCH `/api/admin/whatsapp-provider`, toggle Settings dengan dialog peringatan risiko.
  - **Klien & seam:** `WahaClient.pinChat()` (pola `markUnread`, mock stateful) + `whatsappProviderService.syncPinToWhatsAppForConversation()` (tidak pernah melempar).
  - **Kontrak jujur:** route pin mengembalikan `wahaSync: 'ok'|'failed'|'disabled'` (+ `wahaSyncError`); kegagalan WAHA tidak membatalkan pin internal dan tidak diklaim sukses.
  - **Reuse gate:** baseline `client.ts` diperbarui lewat jalur resmi `--allow-increase --reason=…` (+37 baris `pinChat` yang terikat konteks privat).
- **Verifikasi:** pin via WAHA custom → HTTP 201, sesi `WORKING`, tanpa `conflict`/`device_removed` di log; typecheck 0 error; build backend+dashboard lulus; reuse 186/0 baru; architecture 58/0; silent-catch PASS; test baru 15 kasus (11 unit service/client + 4 route) hijau bersama suite pin lama (22 total). Detail & risiko: `docs/KNOWN_ISSUES.md` #387. Build image penuh dari source ditunda (disk host ±2 GB) — overlay dipakai untuk uji lokal.

#### 2026-12-14 - Fix: Replay Job Test Berbulan-bulan Dieksekusi sebagai Pesan Customer (#386)

- **Konteks:** Setelah siklus Putuskan → Mulai Koneksi WAHA di lokal (#385), antrean BullMQ yang di-pause monitor WAHA di-resume dan mengeksekusi **2.337 job tertinggal**: terukur **4.160 customer sintetis + 4.160 conversation + ±4.150 pesan** masuk DB lokal, plus 1.092+ alert eskalasi. Job yang terputar membawa id fixture test (`msg_tc41_*`, `msg_auto_resume_*`, `msg_release_event_*`, `msg_nc_*`).
- **Akar Masalah Fondasional:**
  1. Test di `NODE_ENV=test` tetap membuka koneksi Redis nyata — job test tertulis ke `bull:message_queue_shard_*` bersama dan tidak pernah dibersihkan, menumpuk berbulan-bulan.
  2. Tidak ada gerbang umur job pada jalur pesan masuk (processor BullMQ maupun fallback memori memproses semua yang keluar antrean).
  3. Pause→resume monitor WAHA menguras seluruh backlog `wait` tanpa penyaringan umur.
- **Perbaikan:**
  - **Gerbang umur job** (`src/utils/queue-job-age.ts`, `src/services/queue.service.ts`): `isQueueJobStale()` + `resolveQueueJobMaxAgeMs()` (default 6 jam; env tidak valid/negatif → default; `"0"` → gerbang mati eksplisit). BullMQ memakai waktu jadwal (`timestamp + delay`), fallback memori memakai `payload.enqueuedAt`. Kedaluwarsa → log `[QUEUE SKIP STALE]` + dibuang (complete, tanpa retry). Timestamp rusak/0/masa depan fail-safe MEMPROSES.
  - **Isolasi test**: di `NODE_ENV=test`, QueueService tidak membuat klien Redis kecuali opt-in `QUEUE_TEST_REDIS=true`.
  - **Purge boot dev**: `WAHA_MOCK=true` → drain + clean `completed`/`failed` sebelum worker shard mulai.
  - **Data lokal**: dump pra-bersih `wa_clinic_db_pre_cleanup_20261214_091549.sql` (27,54 MB), lalu hapus 4.160 customer hari-ini (semua sintetis: 0 nama/alamat, 0 reservasi) dalam satu transaksi CASCADE (termasuk 6.252 follow-up replay). Akhir: customers 680, conversations 676, messages 8.069, follow_ups 142; Redis kosong semua shard.
- **Verifikasi:** suite queue/hub terkait hijau (7 file / 47 tes); `npm run typecheck` 0 error; `check:reuse` 186 baseline / 0 baru; `check:architecture` 58 / 0 baru; `check:silent-catch` PASS; test penjaga baru `queue-job-age-gate` (10) + `queue-test-isolation` (3) hijau; antrean Redis terverifikasi kosong dan purge boot terkonfirmasi di log server dev. Trade-off eksplisit: pesan nyata tertunda > ambang akan dibuang-terlog (bisa diubah via `QUEUE_JOB_MAX_AGE_MS`) — detail: `docs/KNOWN_ISSUES.md` #386.

#### 2026-12-14 - Fix: "Putuskan Koneksi WAHA" Sukses Palsu, Mock WAHA Stateless & Kontrak Disconnect Jujur (#385)

- **Konteks:** Di lokal, tombol "Putuskan Koneksi WAHA" menampilkan toast "berhasil diputuskan", tetapi kartu status kembali `WORKING` dan audit log mencatat disconnect sukses yang tidak pernah terjadi.
- **Akar Masalah Fondasional:**
  1. Mock WAHA (`WAHA_MOCK=true`) tidak stateful: `getSessionStatus()` selalu `WORKING`; `stopSession`/`deleteSession` tidak mengubah apa pun.
  2. `disconnectSessionForTenant` mengabaikan hasil boolean stop/delete dan selalu mengembalikan pesan "Session WAHA telah terputus".
  3. Route disconnect selalu `200 success` + audit `WAHA_SESSION_DISCONNECT`, apa pun status akhirnya.
  4. UI menampilkan toast sukses sebelum verifikasi, lalu `loadQr()` menimpa status dengan kebenaran server.
- **Perbaikan:**
  - **Mock stateful** (`src/integrations/waha/client.ts`): `mockSessionStatus` per session — start→`WORKING`, stop→`STOPPED`, delete→`DISCONNECTED`, create→`STOPPED`, `getSession` null saat `DISCONNECTED`.
  - **Kontrak jujur** (`src/services/whatsapp-provider.service.ts`): verifikasi status akhir; field baru `disconnected` & `verified`; daftar `WAHA_STATUS_STILL_ACTIVE` (WORKING/SCAN_QR_CODE/STARTING/AUTHENTICATING/STOPPING/FAILED/UNKNOWN) memblokir klaim sukses.
  - **Gerbang HTTP** (`src/routes/admin/waba.subroute.ts`): gagal → `502` + audit `WAHA_SESSION_DISCONNECT_FAILED`; WAHA tak terjangkau → `200` dengan `verified:false` dan pesan yang mengaku belum terverifikasi.
  - **UI** (`packages/admin-dashboard/src/pages/tenant/Settings.tsx`): toast error/info sesuai hasil verifikasi dan selalu memuat ulang status nyata.
- **Verifikasi:** `npm run typecheck` 0 error; `npm run build` backend + dashboard lulus; `check:reuse` 186/0 baru; `check:architecture` 58/0 baru; `check:silent-catch` PASS; 3 file test baru (7 + 7 unit, 3 integration) hijau; uji hidup lokal `WORKING → DISCONNECTED → WORKING` dan audit `{"status":"DISCONNECTED","verified":true}`. Belum diuji terhadap WAHA asli (container WAHA tidak dijalankan) — detail: `docs/KNOWN_ISSUES.md` #385.

#### 2026-12-14 - Fix: Pin Percakapan Deterministik, Drift Migrasi Kolom Conversation & Anti Status Palsu (#384)

- **Konteks:** Audit fitur pin percakapan (pin chat ke atas daftar, bukan pin bubble) menemukan empat masalah berlapis: drift DDL, kontrak API implisit, status pin palsu saat DB mati, dan payload lokasi palsu pada setiap mutasi.
- **Akar Masalah Fondasional:**
  1. Empat kolom `Conversation` (`last_customer_message_at`, `is_pinned`, `pinned_at`, `is_manual_unread`) hanya ada di `schema.prisma`, tidak pernah masuk migrasi. Environment `migrate deploy` gagal `P2022` pada daftar chat/pin/`updateLastCustomerMessageAt` lalu diam-diam jatuh ke memory fallback.
  2. `togglePinConversation` menebak target state saat body kosong (baca-lalu-balik) → dua admin bisa saling membatalkan (TOCTOU).
  3. Memory fallback diklaim `200 success` dan menyiarkan `isPinned` palsu; "tidak ditemukan" dan "DB mati" sama-sama `404`.
  4. `buildConversationUpdatedPayload` mengirim `sharelocNeeded:true` dan `isSandboxTest:false` palsu saat baris hasil mutasi tidak membawa relasi `customer`.
  5. Merge SSE `payload.pinnedAt ?? c.pinnedAt` tidak memadamkan timestamp saat unpin; restore backup hanya menulis `pinned_at` di cabang `create`.
- **Perbaikan:**
  - **Migrasi** `20261214100000_add_conversation_pin_columns`: `ADD COLUMN IF NOT EXISTS` untuk empat kolom + index default Prisma `conversations_tenant_id_is_pinned_last_message_at_idx` (idempoten).
  - **Kontrak pin** (`src/services/conversation.service.ts`, `src/routes/admin/livechat-pin.route.ts`): target boolean wajib (400 bila kosong/string), `getPinStatus()` sebagai seam baca, `404` vs `503 degraded` jujur, dan `200 { degraded: true }` tanpa SSE bila persistensi DB tidak terverifikasi. Route dipisah dari `livechat.subroute.ts` (batas 1500 baris).
  - **Anti-fabrikasi lokasi** (`src/services/live-chat.serializer.ts`, `src/services/conversation.service.ts`): seam `buildLiveChatLocationFields`/`buildLiveChatLocationOverrides` dipakai DTO + SSE; baris tanpa relasi `customer` tidak mengirim field lokasi/sandbox.
  - **Klien** (`useLiveChatThreads.ts`, `useLiveChatSse.ts`): `degraded` memicu toast + muat ulang server; unpin memadamkan `pinnedAt`.
  - **Backup** (`src/services/backup.service.ts`): restore cabang `update` kini menulis `pinned_at` (`null` eksplisit saat unpin).
- **Verifikasi:** `npm run typecheck` 0 error; `npm run build` backend + dashboard sukses; `check:reuse` 186 baseline / 0 baru; `check:architecture` 58 baseline / 0 baru; suite Live Chat 28 file / 227 tes hijau; test baru `conversation-pin-migration` (4), `livechat-pin-degraded` (7), `backup-restore-pin` (2) + perluasan `livechat-tenant-write` dan `conversation-location-adequacy`. Full suite: **8.820 lulus / 4 gagal**, keempatnya terbukti bukan regresi (3x `reservation-series-address` gagal `PAST_SESSION_DATE` karena fixture tanggal sudah lewat — dibuktikan dengan `git stash`; 1x `reuse-gate` #10 batas 60 dtk karena beban suite penuh — lulus 14/14 terisolasi).
- **Belum dieksekusi:** migrasi **belum dijalankan di DB mana pun** — deploy wajib `npx prisma migrate deploy` (bukan `db push`). Drift index pra-existing (`conversations_tenant_human_lastmsg_idx`) sengaja tidak disentuh. Sinkronisasi pin ke WhatsApp/WAHA tetap permanently out of scope. Detail: `docs/KNOWN_ISSUES.md` #384.
#### 2026-12-14 - Fix [AG]: Sinkronisasi Riwayat WhatsApp Hanya Membaca 20 Chat (Default Limit WAHA)

- **Konteks:** Banner Live Chat selalu menampilkan `6 / 20 chat (0 pesan baru)` padahal WAHA berisi 1.052 chat. `WahaClient.getChats()` memanggil `GET /api/{session}/chats` tanpa `limit`, padahal default WAHA adalah 20 chat/halaman — bot hanya melihat 1,9% data lalu mengulang 20 chat yang sama. Plan: `docs/plans/WAHA_SYNC_PAGINATION_2026-12-14.md`.
- **Perubahan:**
  1. **Paginasi kanonis (`src/integrations/waha/chat-pagination.ts` baru):** `collectAllChats(fetchPage, options)` — paginasi sekuensial (`pageSize` default 200, diklem 1..1000), dedupe `id`, guard `added===0` anti-duplikat/anti-infinite-loop, `maxChats` 5.000, `shouldContinue` untuk pembatalan, `onPage` untuk progres, jeda antar halaman. `WahaClient.getChats({limit, offset})` kini selalu mengirim `limit`/`offset`/`sortBy=conversationTimestamp`/`sortOrder=desc` dengan normalisasi NaN aman; `WahaClient.getAllChats` memakai `this.getChats` sehingga mock lama tetap berfungsi; kegagalan jaringan di tengah paginasi dilempar lewat `collectAllChatsStrict` agar sync berstatus `failed` (bukan `completed` palsu), dan batas `maxChats` yang tercapai memberi peringatan log. Mode mock `getChats` kini juga menghormati `limit/offset`. Kapabilitas `whatsapp.chat_pagination` terdaftar di `scripts/module-registry.json` (+ `docs/MODULE_INDEX.md` 62 modul).
  2. **Background full sync (`src/services/waha-history-sync.service.ts`):** daftar chat diambil penuh via `getAllChats`; `totalChats` di banner bertahap naik mengikuti halaman; bila token run berubah saat fetch, loop tutup dengan `cancelled` tanpa lanjut memproses. `syncChats`, `src/services/migration.service.ts`, dan `src/cli/scrape-all.ts` juga dimigrasikan dari `getChats()` ke `getAllChats({ pageSize: 200 })`.
  3. **Dokumentasi:** `FEATURE_INVENTORY.md` (paginasi penuh), `KNOWN_ISSUES.md` #387 (resolved in source, menunggu deploy; limitasi `FULLSYNC=false` ±3 bulan dan 100 pesan/chat dicatat terpisah).
- **Verifikasi:** `npm run typecheck` + `npm run build` hijau; `check:reuse` 0 baru; test baru `waha-chat-pagination` 13/13 (1.052 chat, kelipatan pas, provider abaikan offset, cancel, maxChats, parameter WAHA, response rusak, gagal jaringan halaman ke-2 → reject, mock menghormati limit/offset) + `waha-history-sync` 6/6 (mock paging jujur + regresi 201 chat background + gagal di tengah → status failed) + `live-chat-reply` 15/15 + `module-registry` 9/9 hijau. Full suite `npm test`: 8.918 passed / 3 failed / 28 skipped — ketiga kegagalan (`report-reuse`, `architecture-gate` 2 pelanggaran, `reuse-gate` durasi >60 dtk) dibuktikan **pre-existing** via revert-and-rerun di HEAD bersih (`git diff HEAD -- src/` kosong, ketiga test yang sama tetap gagal).

#### 2026-12-12 - Refactor [AG]: Unifikasi Jadwal Harian LiveChat - Satu Mesin Layout, Satu Hook Data, Satu Komponen Kartu (Sidebar = Modal)

- **Konteks:** Tab "Jadwal Harian Bidan" (sidebar kanan) dan modal jadwal harian terbukti menulis ulang tiga lapis yang sama: mesin clustering/lane (`utils/staffTimeline.ts` vs inline di `DayScheduleGrid.tsx`), fetch reservasi per tanggal + geser tanggal + filter bidan (tab vs `DailyScheduleModal.tsx`), dan markup kartu. Perilakunya sudah mulai menyimpang (tie-break lane, klamp jendela jam, filter modal tidak kenal bidan dari reservasi & tidak urut beban). Plan: `docs/plans/UNIFIKASI_JADWAL_HARIAN_2026-12-12.md`.
- **Perubahan:**
  1. **Satu mesin layout (`utils/staffTimeline.ts`):** `DayScheduleGrid` kini memakai `buildDayGridEvents` (clustering inline ±80 baris dihapus); konversi menit→px disatukan di `toDayGridRect`; tambah `shiftDateKey`, `filterEventsByStaff`, `selectCardLabels`; tie-break kanonik `startMin asc → endMin desc → id asc`; event yang seluruhnya di luar jendela 06:00–22:00 tidak lagi diklamp menempel di tepi grid; opsi `includeCancelledRejected` menjaga perilaku lama halaman Reservations (cancelled tetap tampil saat filter status=cancelled) sementara sidebar/modal tetap menyembunyikannya.
  2. **Satu hook data (`hooks/useDaySchedule.ts` baru):** fetch reservasi per tanggal (abort + silent-refresh), jam operasional tenant, event, dan opsi filter bidan terurut beban dipakai bersama modal & sidebar. Chip filter di modal kini urut beban dan memuat bidan yang hanya muncul di reservasi hari itu.
  3. **Satu komponen kartu (`components/calendar/DayEventCard.tsx` baru, terdaftar di `ui-registry.json`):** varian `rail` (padat, nama bidan pojok kanan atas) dan `grid` (LOD compact/standard, ikon kategori, badge sesi, ikon status+bayar, jarak) dalam satu kontrak data; kartu grid kini aksesibel keyboard (`role=button`, Enter/Space).
  4. **Label jam & konstanta grid:** tambah `formatHourLabelPlain()` untuk gutter sidebar (`6..21`); daftar jam `DayScheduleGrid` & `WeekScheduleGrid` kini diturunkan dari `GRID_START_HOUR`/`GRID_END_HOUR` (tidak ada lagi literal `length: 16`).
  5. **Registri:** kapabilitas `ui.day_schedule_layout` ditambahkan ke `scripts/module-registry.json` (+ `docs/MODULE_INDEX.md` digenerate ulang, 61 modul); `FEATURE_INVENTORY.md` diperbarui.
  6. **Ditunda tercatat:** Fase 5 (jam operasional grid dari tenant, hapus hardcode `8..17 && !==12`) dicatat sebagai `KNOWN_ISSUES.md` #390 (nomor diperbaiki 2026-12-23; #386 = insiden replay job queue) — butuh persetujuan visual terpisah.
- **Verifikasi:** test terkait 68/68 hijau (`staff-timeline-slots`, `day-grid-layout`, `day-event-card-model`, `timeline-card-labels`, `calendar-hour-label`, `calendar-card-lod`, `calendar-time-position`, `panel-resize`) + kalender/registry 35/35; `npm run typecheck` hijau (root + dashboard); build dashboard hijau; `check:reuse` 0 baru; `check:ui-reuse` 0 pelanggaran (43 komponen terdaftar); `check:a11y` tanpa pelanggaran baru dari file yang diubah. Fetch reservasi tersisa selain hook hanya di `CreateReservationModal` (cek bentrok slot saat buat reservasi — tujuan berbeda, di luar cakupan).

#### 2026-12-12 - Fix [AG]: Kartu Jadwal - Nama Bidan di Pojok Kanan Atas; Composer LiveChat Responsif Kontainer (Label Internal/Kirim Jadi Ikon-Saja)

- **Konteks:** Dua penyesuaian lanjutan panel jadwal: (1) nama bidan pada kartu jadwal dipindah kembali ke pojok kanan atas sebaris dengan jam (bukan baris tersendiri); (2) setelah panel kanan dapat digeser, pane chat bisa sangat sempit sehingga textbox terdesak — label tombol "Internal" dan "Kirim" sebelumnya hanya responsif terhadap lebar *viewport* (`sm:`), bukan lebar kontainer chat.
- **Perubahan:**
  1. **Kartu jadwal (`LiveChatStaffTimelineTab.tsx`):** baris atas kartu menjadi jam rentang (kiri, `shrink-0`) + nama bidan (kanan); baris alamat tampil mulai tinggi kartu 36px (sebelumnya 48px karena ada baris terapis tersendiri).
  2. **Composer responsif kontainer (`LiveChatComposer.tsx`):** `ResizeObserver` pada `composerWrapperRef` menetapkan mode kompak saat lebar kontainer < 560px; pada mode kompak label "Internal/Catatan" dan "Kirim/Mengirim..." disembunyikan sehingga tombol menjadi ikon-saja berukuran tetap 40px (tombol Internal kini juga memiliki `aria-label`).
- **Verifikasi:** `npm --prefix packages/admin-dashboard run build` hijau; `check:ui-reuse` 0 pelanggaran; `check:a11y` tanpa pelanggaran baru dari file yang diubah; test `panel-resize` + `timeline-card-labels` + `staff-timeline-slots` (21/21) hijau.

#### 2026-12-12 - Feat [AG]: Panel Jadwal Harian Bidan - Lebar Geser, Jam Ringkas, Kartu Padat, Filter Bidan Terurut Beban

- **Konteks:** Panel kanan "Jadwal Harian Bidan" di LiveChat lebarnya dipaku 320px, gutter jam memakan ruang dengan label `06.00`, filter bidan berupa chip yang meluber tanpa urutan beban, kartu jadwal menampilkan treatment tetapi tidak alamat, dan nama customer ditulis penuh (`Bunda X`) sehingga padat dan sulit dipindai. Plan: `docs/plans/PANEL_JADWAL_LIVECHAT_2026-12-12.md`.
- **Perubahan:**
  1. **Panel dapat digeser (`utils/panelResize.ts` baru + `LiveChatRightSidebar.tsx`):** handle drag tepi kiri dengan rentang 280-560px (default 320px, dibatasi 55% viewport), tersimpan di `localStorage liveChat:rightSidebarWidth`; dobel-klik/`Home` reset 320px, panah kiri/kanan +/-16px. Modul terdaftar sebagai `ui.panel_resize` di `scripts/module-registry.json` (+ regenerate `docs/MODULE_INDEX.md`, 60 modul).
  2. **Gutter jam ringkas (`LiveChatStaffTimelineTab.tsx`):** label jam menjadi angka polos 24 jam (`6` s.d. `21`, tanpa nol depan/`:00`) dan gutter menyempit 44px -> 24px. Jam pada kartu tetap rentang `07.30-08.30`.
  3. **Kartu padat (`staffTimeline.ts`, `patientName.ts`, `customerMapUtils.ts`, `reservationAddress.ts`):** isi kartu menjadi jam -> nama singkat gelar (`Bunda -> B.`, `Pak -> P.`, `Ibu -> I.`, `Mama -> M.`, `Kak -> K.`) -> terapis -> `kecamatan, kota-singkat (sby/sda/gsk)`; treatment dihapus dari kartu dan tetap tersedia pada tooltip. Data wilayah membaca seam kanonis `resolveReservationRegion()` (kartu alamat menang atas profil) — tanpa perubahan backend/API.
  4. **Dropdown bidan terurut beban (`buildStaffFilterOptions` di `staffTimeline.ts`):** chip diganti `<select>` native berisi `Semua (N)` lalu bidan urut jumlah jadwal tanggal terpilih terbanyak -> tersedikit (seri A-Z); bidan aktif tanpa jadwal tetap muncul di bawah, bidan nonaktif tanpa jadwal disembunyikan (F-35), seleksi basi otomatis kembali ke `Semua`. Warna kartu tetap diturunkan dari daftar staff penuh.
  5. **Dokumentasi:** `docs/FEATURE_INVENTORY.md` diperbarui; keterbatasan penyederhanaan dicatat sebagai `docs/KNOWN_ISSUES.md` #385.
- **Verifikasi:** `panel-resize.test.ts` (7/7) + `timeline-card-labels.test.ts` (10/10) + `staff-timeline-slots.test.ts` (4/4) + `module-registry.test.ts` (9/9) hijau; `npm run typecheck` hijau; `npm --prefix packages/admin-dashboard run build` hijau; `npm run check:reuse` 0 baru; `npm run check:ui-reuse` 0 pelanggaran; `check:dates` OK; pelanggaran a11y baru dari handle resize diperbaiki (tetap `outline-none` + `focus-visible` sebaris). Full suite (`npm test`): tersisa kegagalan **pre-existing** yang terbukti bukan regresi — `report-reuse` parse error (#315), `reuse-gate` durasi (#315), `architecture-gate` 2 pelanggaran Prisma di `reservation-crud.route.ts` dari commit loyalty (`git diff HEAD -- src/` kosong), serta `check:design` tokens/dark-parity/contrast pada file analytics/loyalty yang tidak disentuh (#316; contrast dibuktikan sama pada HEAD via revert-and-rerun).

#### 2026-12-11 - Fix [AG]: Grafik Akumulasi MTD — Seri Baru vs Repeat Tidak Lagi Ditumpuk

- **Konteks:** Di halaman Analitik Finansial (live, branch `feat/financial-mtd-forecast`), garis "Reservasi Repeat" selalu terlihat identik dengan garis Total Desember. Audit data live membuktikan angkanya benar dan terpisah (Total 71 = Baru 30 + Repeat 41; nilai booking 7.545.000 = 3.420.000 + 4.125.000), jadi cacatnya ada di lapisan render: kedua seri memakai `stackId="cum"` yang sama sehingga area repeat ditumpuk di atas area baru dan garis atasnya jatuh tepat di nilai total. Nilai seri juga berubah-ubah tergantung toggle seri lain (mis. repeat = 41 saat sendirian, tetapi tampil 71 saat baru ikut aktif).
- **Perubahan:**
  1. **Kontrak Seri Kanonis (`packages/admin-dashboard/src/lib/cumulativeSeries.ts`):** modul baru `buildCumulativeBreakdownSeries()` memetakan metrik (`bookings`/`revenue`) ke kolom akumulasi baru/repeat dengan `stackId: null` (seri independen).
  2. **Render Grafik (`CumulativeTrendChart.tsx`):** breakdown baru/repeat dirender sebagai `Area` tanpa stacking (`stackId` dari kontrak, selalu kosong) dengan `fill="none"`, sehingga tiap garis menampilkan nilainya sendiri; total tetap `Area` saat sendirian dan menjadi `Line` tebal saat breakdown aktif.
  3. **Label & Warna (`FinancialAnalytics.tsx`, `CumulativeComparisonTooltip.tsx`):** label "Pasien Baru" dikoreksi menjadi "Reservasi Baru" (basisnya reservasi `is_repeat_order=false`, bukan pasien unik) dan titik warna tooltip baru/repeat disamakan dengan warna garis (`--c-d3` / `--c-d7`).
- **Verifikasi:** `tests/unit/cumulative-series.test.ts` (7 kasus, termasuk invariant `baru + repeat = total` dan pagar anti-`stackId`), `dashboard-metrics.test.ts` (13 kasus), `npm --prefix packages/admin-dashboard run build`, dan `npm run typecheck` hijau.

#### 2026-12-09 - Feat [AG]: Integrasi Panduan Artikel KalaWeb Berbasis Usia Anak & Tahap Ibu ke Kartu Loyalty

- **Konteks:** Customer di halaman `/loyalty/:phone` membutuhkan panduan edukatif yang relevan dengan usia si kecil atau tahap ibu (bukan artikel marketing/akuisisi umum yang terasa seperti spam). Kedua layanan (`wa-clinic-bot-app-1` & `kala-cms-app`) sudah berada dalam jaringan Docker internal `wa-clinic-bot_default`.
- **Perubahan:**
  1. **KalaWeb CMS (`/opt/kalaweb/apps/cms`):** Menambahkan field opt-in `showInLoyaltyGuidance`, `minAgeMonths`, `maxAgeMonths`, dan `targetMomStage` pada `Articles.ts` beserta migrasi `20261209_144500_add_article_loyalty_guidance.ts`.
  2. **Config & Domain Matcher (`tenant-settings.config.ts`, `src/domain/loyalty-guidance.ts`):** Menambahkan setelan `guidanceEnabled`, `guidanceCmsUrl`, `guidancePublicBaseUrl`, `guidanceMaxArticles` serta `selectGuidanceArticles()` dengan *Strict Relevance Gate* (hanya artikel opt-in yang cocok usia anak / `mom_stage`; mengembalikan `[]` jika tidak ada yang cocok).
  3. **CMS Fetcher & UI (`src/services/loyalty-guidance.service.ts`, `src/services/loyalty.service.ts`, `src/landing/public/loyalty.html`):** Mengambil artikel dari `http://kala-cms-app:3000/api/articles` dengan cache memori 15 menit (fail-safe `[]`) dan merender maksimal 2 kartu panduan berlabel alasan personal di halaman loyalty (tersembunyi otomatis bila kosong).
- **Verifikasi:** `loyalty-guidance.test.ts` (5/5), `loyalty-calculator.test.ts` (12/12), `loyalty-service.test.ts` (5/5), `loyalty-route.test.ts` (3/3), `tenant-settings-endpoint.test.ts` (21/21), `npm run build`, `npm run docs:modules`, dan `npm run check:reuse` hijau.

#### 2026-12-09 - Feat [AG]: Sistem Loyalty Program (Ke-4/8/12 + Diskon Ultah 30%), Halaman Tracking Mobile-First (`/loyalty/:phone`), Sisip Invoice & Integrasi Dashboard/AI

- **Konteks:** Mengdigitalisasi sistem kartu loyalty offline klinik (diskon 10%/20%/30% di treatment ke-4, ke-8, dan ke-12) beserta aturan diskon ulang tahun anak 30% (minimal mulai treatment ke-4 dalam siklus berjalan; jika 30% terambil saat ultah, sisa pool bergeser urut naik ke `10%` lalu `20%`), plus halaman tracking URL *mobile-first* untuk customer.
- **Perubahan:**
  1. **Konfigurasi Tenant & Skema DB (`tenant-settings.config.ts`, `prisma/schema.prisma`, `migrations/20261209000000_add_loyalty_program`):** Menambahkan setelan `loyalty` opt-in (`enabled: false` default) pada `Tenant.settings`, kolom `Customer.loyalty_offset` / `loyalty_notes`, metadata `Reservation.loyalty_discount_pct` / `loyalty_redemption_type`, serta ledger append-only `LoyaltyRedemption` dengan kunci unik `active_claim_key` (anti-over-redemption) dan FK `onDelete: SetNull` agar aman terhadap arsip reservasi.
  2. **Domain Calculator & Service (`src/domain/loyalty-calculator.ts`, `src/services/loyalty.service.ts`):** Perhitungan deterministik siklus per `1` reservasi `completed`, evaluasi bulan ulang tahun anak berbasis WIB (`"-"` jika `birth_date` null), mekanisme geser pool urut naik, klaim atomik saat booking (`PENDING`), konfirmasi idempoten pada `reservation-lifecycle.service.ts`, void append-only pada `follow-up-lifecycle.service.ts`, dan pelestarian payload di `reservation-archive.service.ts`.
  3. **Halaman Tracking Publik Mobile-First (`src/routes/loyalty.route.ts`, `src/landing/public/loyalty.html`):** Route terpisah (plus `'loyalty'` di `RESERVED_SLUGS`), rate limit per IP, `no-store`, `noindex`, CSP nonce, `503` jujur saat DB offline, serta UI responsif *mobile-first* (roadmap 4×3, sticky CTA WA, nol PII sensitif). Risiko enumerasi A-001 dicatat di `docs/KNOWN_ISSUES.md` (#392). (nomor diperbaiki 2026-12-23; #384 = insiden drift DDL pin percakapan)
  4. **Invoice Manual & Tool AI (`paymentInvoiceFormatter.ts`, `InvoiceGeneratorModal.tsx`, `ReservationDetailModal.tsx`, `src/v3/tools/get-loyalty-status.tool.ts`):** Menyisipkan link tracking `/loyalty/<phone>` ke invoice manual tanpa template WABA, serta menambah tool read-only `get_loyalty_status` untuk Bot AI.
  5. **Admin Dashboard (`useCustomerLoyalty.ts`, `LoyaltyDiscountBanner.tsx`, `CustomerLoyaltyCard.tsx`, `CustomerDetailPanel.tsx`, `CreateReservationModal.tsx`):** Ringkasan kartu loyalty, salin link tracking, penyesuaian baseline + voucher kartu fisik lama, dan tombol 1-klik terapkan diskon ke `discount_amount`.
- **Verifikasi:** `loyalty-calculator.test.ts` (11/11), `loyalty-service.test.ts` (5/5), `loyalty-route.test.ts` (3/3), `npm run typecheck`, `npm --prefix packages/admin-dashboard run build`, `npm run build`, `npm run docs:modules`, `npm run check:reuse`, dan `npm run check:ui-reuse`.

#### 2026-12-08 - Feat [AG]: Soft-Delete & Bubble Abu-Abu "Pesan Ini Telah Dihapus" di LiveChat (Customer & Admin)

- **Konteks:** Admin sebelumnya tidak bisa menghapus pesan dari customer (`INBOUND`), catatan internal, maupun pesan non-WAHA di LiveChat; selain itu bubble `is_revoked` masih memakai latar `bg-fill-1` yang samar dengan teks `"Pesan ini telah ditarik"`, serta event `message.any` revoke dari WAHA belum tertangkap di webhook.
- **Perubahan:**
  1. **Webhook & Ekstraksi ID (`src/routes/webhook.route.ts`, `src/integrations/waha/message-candidates.ts`):** Memperluas `isRevokeEvent` agar menangkap `event.event === 'message.any'` dengan `protocolMessage` / `type === 'revoked'`, dan menambah fallback `_data?.key?.id` / `before?._data?.key?.id` pada `parseWahaRevokePayload`.
  2. **Soft-Delete Customer & Admin (`src/services/live-chat.service.ts`, `src/routes/admin/livechat.subroute.ts`, `src/services/message.service.ts`):** `liveChatService.revokeMessage` kini mendukung hapus lokal di LiveChat (`scope: 'local'`) untuk pesan `INBOUND` (customer) maupun `localOnly=true` (`?mode=local` untuk catatan internal / non-WAHA / tanpa `wa_message_id`) tanpa memanggil `gateway.deleteMessage`; pesan `OUTBOUND` WAHA tetap ditarik ke WhatsApp (`scope: 'whatsapp'`). `markMessageDeleted` mempertahankan teks asli `content` (tidak ditimpa) serta menyertakan `revokedBy` di event SSE `message.updated`.
  3. **UI Bubble Abu-Abu, Teks Asli & Label Kecil (`LiveChatMessagePane.tsx`, `LiveChatMessageActions.tsx`, `useLiveChatMessageOperations.ts`, `useLiveChatSse.ts`, `StaffChatBubble.tsx`, `StaffToday.tsx`, `types/livechat.ts`):** Mengaktifkan tombol hapus untuk pesan customer maupun admin (`canRevoke = !isRevoked`), merender bubble `isRevoked` dengan latar abu-abu (`bg-slate-200/85 dark:bg-slate-800/85`), **tetap menampilkan teks/media asli** (dengan fallback `payload_raw.original_content` untuk data yang sempat tertimpa), serta menambahkan label kecil `"Pesan ini dihapus"` di bagian bawah bubble.
- **Verifikasi:** `tests/unit/message-actions-vertical.test.ts` & `tests/unit/live-chat-pin-hide.test.ts` (28/28 lulus), `npm run typecheck` hijau, dan `npm --prefix packages/admin-dashboard run build` hijau.

#### 2026-12-08 - Feat [AG]: Isolasi Menyeluruh Staf Internal (`is_internal_staff`) dari Fitur Pasien + Pemisahan Konteks LiveChat

- **Konteks:** Nomor HP staf (`Staff`) yang berkomunikasi dengan owner/admin via WhatsApp/LiveChat sebelumnya masih diproses oleh sebagian pipeline pasien (auto-reservasi, GPS pin/enrichment, Vision bukti transfer, CAPI/atribusi iklan, follow-up, Google Contacts sync, dan statistik CRM).
- **Perubahan Fondasional:**
  1. **Kontrak `ContactPolicy` Tunggal (`src/utils/customer-bypass.ts`, `src/services/ingress/inbound-guard.service.ts`):** Menambahkan `resolveContactPolicy()` dan `isInternalStaffContact()` untuk memisahkan `INTERNAL_STAFF` dari `PATIENT`, serta menyertakan `is_internal_staff` pada `hasInboundBypassFlag()` dan `checkCustomerBypass()`.
  2. **Sinkronisasi Otomatis & Cache Nomor Staf (`src/services/customer.service.ts`, `src/routes/admin/staff-management.subroute.ts`):** Menambahkan `isStaffPhoneInTenant()` (cache TTL 60 detik, fail-open saat DB offline), `syncInternalStaffCustomerFlag()`, dan `reconcileAllStaffCustomerFlags()`; `getOrCreateCustomer()` otomatis menandai `is_internal_staff = true` dan melewati pembuatan follow-up, sementara `POST`/`PATCH`/`DELETE /api/admin/staff` menyinkronkan perubahan nomor atau status nonaktif.
  3. **Isolasi Ingress & Outbound (`webhook.route.ts`, `waba-webhook.route.ts`, `src/state-machine/machine.ts`, `src/services/live-chat.service.ts`):** Mematikan auto-reservasi, GPS choke point/enrichment, Vision bukti transfer, CAPI/CTWA attribution, abuse detection, dan AI bot untuk staf internal sambil tetap menjaga pesan masuk/keluar tampil normal di LiveChat.
  4. **Deep Seam & Background Jobs (`reservation-core.service.ts`, `reservation-lifecycle.service.ts`, `purchase-detection.service.ts`, `ad-attribution.service.ts`, `customer-payment-proof.service.ts`, `follow-up-lifecycle.service.ts`, `follow-up-engine.service.ts`, `google-contacts.service.ts`, `chat-export.service.ts`, `copilot-tools.ts`, `daily-invariant-monitor.service.ts`, `staff-notification*.service.ts`):** Menambahkan guard `is_internal_staff` sebagai benteng terakhir dan mengecualikan staf dari statistik CRM.
  5. **Pemisahan Konteks UI LiveChat (`live-chat.serializer.ts`, `live-chat.types.ts`, `conversation.service.ts`, `livechat.subroute.ts`, `livechatSourceFilter.ts`, `useLiveChatThreads.ts`, `LiveChatThreadList.tsx`, `LiveChatMessagePane.tsx`):** Mengekspos `isInternalStaff`, menambah filter tab **Staf**, badge **Staf**, dan banner informasi di LiveChat.
- **Verifikasi:** `tests/unit/contact-policy-staff.test.ts` (6/6 lulus), `npm run build` & dashboard build hijau, `npm run check:reuse` (0 pelanggaran baru), dan full suite `npm test`.

#### 2026-12-08 - Feat [AG]: Sidebar Kanan Desktop Bertab di Live Chat Monitor (Detail Customer & Timeline Bidan)

- **Konteks:** Pada layar desktop (`xl`), panel kanan Live Chat sebelumnya hanya terisi saat ada perjalanan OTW bidan (`LiveChatDispatchWidget`), sehingga kosong di kondisi normal dan memaksa CS membuka modal berulang untuk melihat detail customer atau jadwal bidan.
- **Perubahan:**
  1. **Fungsi Murni Timeline Bidan (`packages/admin-dashboard/src/utils/staffTimeline.ts`):** `buildStaffTimelineGroups()` mengelompokkan jadwal per bidan (WIB), memakai `durationCalculator.ts` (`resolveReservationDuration`), membaca `operationalHours` tenant-aware dari `/api/admin/tenant-settings`, dan menyelaraskan aturan kapasitas `slot-overlap.service.ts` (`pending` tampil sebagai info tanpa mengunci celah slot).
  2. **Ekstraksi Komponen Bersama (`CustomerDetailPanel.tsx`):** Memisahkan isi detail customer dari `LiveChatCustomerModal.tsx` agar dipakai bersama oleh Modal dan Sidebar Kanan tanpa duplikasi UI.
  3. **Auto-Sync Detail Customer (`useLiveChatReservations.ts`):** Mengekstrak `loadCustomerDetail(chat)` untuk sinkronisasi otomatis saat berpindah percakapan ketika tab `Customer` aktif (tetap dijaga `customerDetailRequestRef` anti-*race condition*).
  4. **Tab Timeline Bidan (`LiveChatStaffTimelineTab.tsx`) & Sidebar Bertab (`LiveChatRightSidebar.tsx`):** Panel kanan desktop menggunakan **Vertical Icon Rail (`44px`)** permanen di tepi kanan + panel konten `320px` collapsible (`localStorage`) agar skalabel ke banyak tool tanpa slider; tab `Timeline Bidan` berbentuk jadwal harian vertikal (WIB, warna per bidan, lane side-by-side) dengan garis penanda **waktu sekarang** (`computeNowTopPx`) + auto-scroll + keep-alive saat pindah tab + background auto-refresh via SSE (`timelineRefreshKey`), serta mempertahankan `LiveChatDispatchWidget` di bagian atas saat ada trip OTW aktif.
  5. **Perapian Redundansi Desktop (`LiveChatMonitor.tsx` & `useLiveChatReservations.ts`):** Di layar desktop (`xl`), klik header nama customer dan menu "Cek Jadwal Harian" diarahkan langsung ke tab Sidebar Kanan (tanpa modal duplikat; `< xl` tetap membuka modal), `savedAddressCount` dilengkapi guard anti-*race condition*, dan `onRefreshFollowUp` disatukan lewat `loadCustomerDetail`.
- **Verifikasi:** `tests/unit/staff-timeline-slots.test.ts` (3/3 lulus), `npm run check:ui-reuse` (0 pelanggaran), build & typecheck dashboard hijau.

#### 2026-12-02 - Fix: Upgrade WAHA NOWEB ke `2026.11.1` + `auto-web` (Atasi Loop `Stream Errored (ack)` #2346 & Inbound Mati)

- **Konteks:** Insiden `WAHA_INBOUND_SILENCE` kembali berulang pada 2026-12-02 (inbound berhenti sejak ±10:24 WIB hingga 18:38 WIB / 472+ menit sunyi, `presence: "offline"`, pesan uji `6288235780925` masuk di WhatsApp Web tetapi tidak masuk WAHA/LiveChat, sedangkan outbound normal).
- **Akar masalah:** Bug upstream `devlikeapro/waha#2346` / `WhiskeySockets/Baileys#2858` pada image `noweb-2026.7.2`: WhatsApp mulai menggulirkan top-level `<status>` stanza per akun yang tidak memiliki handler `ack` di Baileys lama → server WhatsApp menahan antrean inbound dan memutus koneksi tepat setiap 50 menit (`Error: Stream Errored (ack)` pada `ack class="status"`), membuat sesi tetap `WORKING` namun tuli inbound meski baru re-pair QR.
- **Perbaikan:**
  1. Upgrade image WAHA di `docker-compose.yml` dari `devlikeapro/waha:noweb-2026.7.2` ke `devlikeapro/waha:noweb-2026.11.1@sha256:64aa714ae0c25441e2e94f2bcc91ad2174656c5598d7861be4052c9fe5b53022` (rilis resmi 2026-12-02 yang menutup `#2346` dengan handler `CB:status` & proto `2.3000.1056179073`).
  2. Mengaktifkan `WAHA_NOWEB_WA_VERSION=auto-web` (`WAHA_NOWEB_WA_VERSION_FORCE=false`) di `docker-compose.yml` dan `.env` live server (efektif fetch versi `2.3000.1056908692`).
  3. Update test guard `tests/unit/f7-image-digest-pinning.test.ts` agar memvalidasi tag `noweb-2026.11.1` beserta digest sha256.
- **Verifikasi Live Server (2026-12-02 ~18:38 WIB):** Backup `.env` & volume `waha_sessions` (9,2 MB) + prune 7,97 GB Docker build cache (disk `/` 96% → 90%); recreate **hanya container `waha`** tanpa scan ulang QR → `status: WORKING`, `presence: online`, **95 pesan inbound** tertunda (10:25–18:22 WIB, termasuk pesan uji `6288235780925`) langsung masuk LiveChat dengan timestamp asli (`drift_over_60s = 0`). Test lokal `tests/unit/f7-image-digest-pinning.test.ts` lulus (6/6).

#### 2026-12-09 - Fix: Audit UI Blok Akumulasi MTD & Proyeksi (Live Des 2026)

- **Konteks:** audit lanjutan di `app.kalababyspa.online/admin/financial-analytics` (Desember 2026, asOfDay 9) menemukan tombol/angka yang masih tidak sinkron: kartu target menyembunyikan seluruh angka proyeksi saat target belum diatur, toggle "Total" tampak aktif tetapi tidak berefek, label metrik tidak sesuai seri, dan lebar halaman meluber 284px di viewport 1440.
- **Perbaikan UI:**
  1. **Proyeksi tidak lagi hilang saat target kosong:** blok "Target Bulanan & Proyeksi Risiko" kini tetap menampilkan Proyeksi Tutup Bulan + skenario konservatif/base/optimis (basis baseline × pace), dengan banner terpisah yang menjelaskan bahwa capaian target belum bisa dihitung.
  2. **Toggle "Total" berfungsi:** klik "Total" saat breakdown aktif mengembalikan grafik ke mode total (mematikan Pasien Baru & Repeat) alih-alih menjadi tombol disabled tanpa umpan balik.
  3. **Target Pace hanya di metrik rupiah:** item toggle tidak lagi muncul pada mode Reservasi (Pax) karena garisnya memang tidak dirender.
  4. **Label metrik jujur:** "Nilai Booking (Rp)"/"Treatment (Pax)" → "Nilai (Rp)"/"Reservasi (Pax)"; tooltip & catatan kaki memakai satuan "reservasi".
  5. **Metrik default = rupiah:** halaman tidak lagi terbuka di mode PAX sehingga KPI rupiah dan grafik PAX tidak lagi tampak bertentangan.
  6. **Pace per metrik:** `ForecastSummaryDto.pacingFactorBookings` baru (dihitung dari `actualBookings ÷ baselineBookings`); catatan kaki, ringkasan, dan tooltip tidak lagi memakai pace rupiah untuk proyeksi jumlah reservasi.
  7. **KPI "Total bulan" diperjelas:** label menjadi "Tercatat (+ terjadwal)" + catatan bahwa angka belum termasuk proyeksi sisa hari.
  8. **Judul dinamis:** "Target Bulanan & Proyeksi Risiko (Desember 2026)" memakai nama bulan terkapitalisasi.
- **Perbaikan layout & sumbu (seluruh grafik halaman):**
  1. **Overflow horizontal 284px** di `/financial-analytics` diperbaiki dengan `min-w-0` pada kolom konten `Layout.tsx` (akar masalah: flex item tidak boleh menyusut di bawah lebar tabel).
  2. Sumbu Y grafik akumulasi, harian, pertumbuhan bulanan, dan profil tanggal diberi lebar tetap + formatter rupiah ringkas agar label tidak terpotong ("Rp 16,5 jt", bukan "1000k").
  3. Label garis rata-rata di grafik Growth digambar setelah `<Bar>` dan diposisikan `insideTopLeft` agar tidak tertutup batang.
- **Pengujian:** `tests/unit/daily-baseline-cumulative.test.ts` +1 kasus (`pacingFactorBookings` terpisah dari pace rupiah); ekspektasi formatter sumbu di `dashboard-analytics-profiles.test.ts` diselaraskan ke format rupiah ringkas. Backend & dashboard typecheck hijau, build dashboard hijau, 54 test analytics hijau, `check:ui-reuse` 0 pelanggaran baru, `check:architecture` 58 (baseline, 0 baru).

#### 2026-12-08 - Fix: Kontrak Angka & Tombol Transaksi/Pendapatan (Lanjutan #378, P0+P1)

- **Konteks:** Audit marketing & business development menemukan tiga angka "omset" berbeda di satu layar tanpa penjelasan (KPI = realisasi + jadwal masa depan, kurva = realisasi s/d hari ini, proyeksi = estimasi), serta tombol/legenda blok "Akumulasi MTD & Proyeksi" yang tidak mencerminkan logika render. Perbaikan ini menyatukan definisi tanpa mengubah skema DB.
- **P0 — Kepercayaan angka:**
  1. **KPI realisasi vs pipeline (`src/services/financial-analytics.service.ts`):** `MonthlyKpiSummary` diperluas dengan `realizedRevenue`, `scheduledRevenue`, `realizedServiceRevenue`, `serviceRevenue`, `discountTotal`, `realizedLunasRevenue`/`realizedPendingRevenue`, `nonCancelledBookings`, `realizedBookings`, `scheduledBookings`, dan `overdueBookings`. "Sudah terjadi" memakai batas hari WIB yang sama dengan `isPastOrToday`.
  2. **Partisi status kanonis:** `completed + upcoming + overdue + cancelled = totalBookings`; `upcomingBookings` kini hanya jadwal masa depan, reservasi lampau-belum-selesai dipindah ke `overdueBookings`.
  3. **AOV:** nilai layanan bersih (setelah diskon, tanpa ongkir) ÷ reservasi realisasi non-batal — tidak lagi memakai penyebut yang memuat reservasi batal.
  4. **Metode Pembayaran:** item diberi `kind: 'INSTRUMENT' | 'STATUS'`; reservasi belum lunas tidak lagi dihitung sebagai instrumen Transfer/QRIS/Cash.
  5. **Top Layanan:** diberi `basis: 'ITEM' | 'BOOKING'`, nominal memakai nilai layanan (bukan `totalFee` yang memuat ongkir), dan diurut kontribusi omset.
  6. **Diskon transparan:** `TransactionLedgerItem.discountAmount`/`netFee` tampil di tabel, modal rincian, dan CSV (kolom Diskon + Nilai Layanan Bersih) sehingga `Layanan − Diskon + Ongkir = Total` balance.
  7. **Export CSV:** memakai `apiFetchRaw` (tenant header + cookie sesi) dan label tombol diperbaiki dari "Export Excel" menjadi "Export CSV".
- **P1 — Tombol & logika blok Akumulasi MTD:**
  1. **Disabled state eksplisit:** toggle Proyeksi (bulan lampau/masa depan/hari terakhir), Bulan Lalu (M-1 kosong), dan Total (saat breakdown Baru/Repeat aktif) memakai `disabled` + `disabledReason` yang sudah ada di `ChartSeriesToggle`.
  2. **Warna & zona:** Total vs Reservasi Repeat tidak lagi berbagi warna; garis proyeksi memakai warna berbeda + `ReferenceArea` abu-abu untuk sisa bulan.
  3. **Judul & konteks dinamis:** "Akumulasi MTD & Proyeksi" hanya untuk bulan berjalan; bulan lampau → "Akumulasi Penuh", bulan depan → "Belum Berjalan"; nama bulan dikapitalisasi; `method`, `pacingFactor`, `scheduledFutureRevenue`, `asOfDay`, dan sisa hari ditampilkan.
  4. **Tooltip:** "Terjadwal hari ini" → "Terjadwal pada tanggal ini"; "Estimasi Tutup Bulan" dipindah ke header (tidak berulang di setiap titik); badge MoM tersedia di titik proyeksi; footer menampilkan data s/d tanggal & sisa hari.
  5. **Konsistensi metrik harian:** `mapDailyTrendToChart` men-`null`-kan `bookings` untuk hari mendatang, sama seperti `revenue`, sehingga metrik Reservasi tidak menampilkan jadwal masa depan sebagai realisasi.
  6. **Cache:** kunci bulanan memuat `mode`, `smoothingWindowDays`, dan `minMonths` agar perubahan setelan baseline tidak tertahan cache 30 detik.
- **Pengujian & Kualitas:** `tests/unit/financial-analytics-kpi-contract.test.ts` (9 kasus kontrak) + perluasan `dashboard-metrics.test.ts`; typecheck backend & dashboard, build dashboard, dan `check:ui-reuse` hijau. `check:design` hijau pada berkas yang disentuh; dua kartu profil dari commit live (`DayOfMonthProfileCard`, `MultiMonthGrowthCard`) — lihat catatan: gagal `check:tokens`/`check:dark-parity` dan dicatat sebagai debt pre-existing di `docs/KNOWN_ISSUES.md` §316. Kontrak AOV baru diselaraskan dengan `tests/unit/analytics-daily-baseline-service.test.ts` (150k → 140k). Kesenjangan keputusan komersial (target/quota, kanal akuisisi + CAC/ROAS, aging piutang, no-show KPI) tetap tercatat OPEN di `docs/KNOWN_ISSUES.md` §378(g).

#### 2026-12-01 - Fix: Label Kontak LID di LiveChat & Perbaikan Test Time-Bomb

- **Konteks:** menindaklanjuti 48 chat LID berisi pesan yang dipertahankan dari insiden #383. Nomor LID (14–16 digit, bukan nomor HP) sebelumnya tampil mentah di LiveChat sehingga terlihat seperti nomor rusak.
- **Perbaikan:**
  1. Helper murni `packages/admin-dashboard/src/utils/whatsappIdentity.ts` (`isLikelyLidPhone`, `formatWhatsAppIdentity`) → chat LID ditampilkan sebagai `Kontak LID • <6 digit terakhir>`; nomor HP normal tidak berubah.
  2. Dipakai di daftar thread, header percakapan, context menu pesan, dan subtitle modal customer LiveChat.
  3. Test `tests/unit/dashboard-whatsapp-identity.test.ts` (6 kasus: 62 valid, LID 14/15/16 digit, suffix `@lid`, fallback).
- **Perbaikan test time-bomb:** `tests/unit/reservation-series-address.test.ts` memakai tanggal fixture tetap `2026-12-01T09:00Z` yang sudah lewat → `PAST_SESSION_DATE`. Diganti tanggal relatif (H+1/H+2) agar tidak kedaluwarsa.
- **Runbook:** `docs/plans/PLAN_UPGRADE_WAHA_2026-12-01.md` (staging 24 jam, 2-step, backup volume, rollback).
- **Verifikasi:** dashboard `npm run build` sukses; 9 test terarah hijau.

#### 2026-12-01 - Fix: Ketahanan Sinkronisasi WAHA — Anti Customer LID Palsu, Guard Chat Kosong, Alarm Inbound-Silence & Toleransi Drift LiveChat

- **Konteks (insiden live 2026-12-01):** sesi WAHA `WORKING` dan outbound tetap jalan, tetapi **inbound berhenti pukul 13:23 WIB** tanpa notifikasi. Pemicu berlapis: `WAHA_NOWEB_WA_VERSION_FORCE=true` (versi WA Web lama) → disconnect 07:18 & stuck `STARTING`, lalu burst `Bad MAC`/`No matching sessions` pukul 13:20 merusak kunci Signal perangkat. Restart sesi & recreate container tidak menyembuhkan; **re-pair QR** (identitas + kunci baru) memulihkan inbound. Setelah itu `sync-full` mengimpor 959/961 chat (371 pesan), tetapi memunculkan efek samping data.
- **Temuan pasca-sync:** 238 customer LID palsu (190 tanpa pesan, 48 berisi 51 pesan nyata) dan health `false` karena 110 drift `last_message_at` berselisih hanya **0–0,1 menit** (bukan pesan hilang).
- **Akar masalah:**
  1. `waha-history-sync.service.ts` memakai **digit LID sebagai nomor HP** bila `getPhoneNumberFromLid()` gagal, dan membuat customer/conversation **sebelum** memastikan ada pesan valid.
  2. Tidak ada alarm yang mendeteksi inbound berhenti saat sesi masih `WORKING` (hanya STARTING/FAILED yang dipantau).
  3. `sync-health` memakai perbandingan `last_message_at` **harus persis sama** dengan `MAX(created_at)`, sehingga selisih beberapa detik menandai sistem tidak sehat.
- **Perbaikan fondasional:**
  1. **Kontrak identitas chat** (`src/domain/waha-chat-identity.ts`): LID yang gagal dipetakan → `skip` eksplisit (tanpa fallback digit), grup/broadcast/newsletter/dummy ditolak, target JID LID dipertahankan bila resolusi berhasil.
  2. **Dua jalur sync memakai kontrak yang sama** (`waha-history-sync.service.ts` — `syncChats` & `startBackgroundFullSync`): skip LID tak terpetakan dan skip chat tanpa pesan valid **sebelum** `getOrCreateCustomer`/`getOrCreateConversation`, sehingga tidak ada lagi customer/conversation kosong.
  3. **Alarm inbound-silence tenant-aware** (`src/domain/waha-inbound-silence.ts`, `waha-monitor.service.ts`, `alert.service.ts`): `WAHA_INBOUND_SILENCE` hanya menyala bila sesi `WORKING`, ada baseline inbound, dalam jam operasional tenant, **outbound masih aktif ≤60 menit**, dan inbound sunyi melewati ambang; cooldown per tenant mencegah spam.
  4. **Setelan tenant baru** (`tenant-settings.config.ts`): `wahaMonitor.inboundSilenceMinutes` (5–1440, default 60) divalidasi ketat dan dapat di-PATCH admin tanpa migrasi DB.
  5. **Toleransi drift** (`livechat.subroute.ts`): health hanya menandai selisih >60 detik, bukan selisih detik akibat waktu update.
- **Tindakan data:** 190 customer + 190 conversation LID kosong dihapus dalam transaksi dengan backup `_backup_lid_junk_customers_20261201` / `_backup_lid_junk_conversations_20261201`; 48 LID berisi pesan nyata dipertahankan (tidak ada pemetaan PN).
- **Verifikasi:** `npm run typecheck` 0 error; 60 test terarah hijau (`waha-chat-identity` 7, `waha-inbound-silence` 8, `waha-monitor-settings` 4, `waha_stuck_alert` 10, `tenant-settings-endpoint` 21, `waha-history-sync` 4, `live-chat-sync-health` 2, `waha-sync-tenant` 4).

#### 2026-12-01 - Fix: Integritas Timestamp Catch-Up WAHA/WABA, Monotonisitas Urutan LiveChat & Skrip Backfill (#383)

- **Konteks:** Menindaklanjuti audit sinkronisasi WAHA vs PostgreSQL vs LiveChat: seluruh isi pesan lengkap (0 hilang), namun **30 percakapan (160 pesan hari ini + 6 historis)** mengalami pergeseran `messages.created_at` ke waktu server (sehingga **18 chat** mengalami urutan bubble terbalik di LiveChat), **19 percakapan** berstatus `unread = 0` palsu akibat auto-read `isHistorical: true` meski belum dibalas, serta **303 percakapan** mengalami drift `conversations.last_message_at`.
- **Akar Masalah:**
  1. `LogInboundWithoutReplyInput` & `logInboundWithoutReply` (`src/services/ingress/inbound-guard.service.ts`) belum meneruskan `createdAt`/`readAt`; jalur `[STALE MESSAGE GUARD]` / `[STALE IMAGE]` (`webhook.route.ts`, `waba-webhook.route.ts`) serta jalur bypass/legacy/blocked/human-handling/`ai-scope-gate`/`burst-coalesce`/`machine` fallback tidak meneruskan timestamp kirim asli WhatsApp.
  2. `messageService.logMessage` (`src/services/message.service.ts`) menimpa `conversations.last_message_at` langsung via `update` tanpa penjagaan monotonik; `conversationService.updateLastCustomerMessageAt` (`src/services/conversation.service.ts`) juga selalu menulis `new Date()` tanpa guard monotonik.
  3. Frontend SSE `useLiveChatSse.ts` hanya men-dedupe pesan tanpa mengurutkan ulang `(created_at, id)` dan menimpa `lastMessageAt` / `lastMessages` sidebar dengan pesan catch-up yang lebih tua.
  4. Jalur catch-up stale memakai `isHistorical: true` yang selalu mengisi `read_at = effectiveMsgDate` meski belum ada balasan admin/bot setelahnya.
- **Perbaikan Fondasional:**
  1. **Parser & Catch-Up Unread Seam (`src/services/ingress/inbound-guard.service.ts`):** Menambahkan `parseProviderTimestamp` kanonis (dipakai bersama oleh `webhook.route.ts`, `waba-webhook.route.ts`, dan `waha-history-sync.service.ts`) dan `resolveCatchUpReadAt` — pesan catch-up `< 24 jam` tetap berstatus `read_at = null` (unread) bila belum ada balasan `OUTBOUND` pada `>= createdAt`, dan otomatis ditandai terbaca bila sudah ada balasan `OUTBOUND` lebih baru atau berusia `> 24 jam`.
  2. **Penerusan Timestamp Asli Menyeluruh:** Meneruskan `createdAt` dari timestamp provider di semua jalur `logInboundWithoutReply` (WAHA & WABA, termasuk stale guard dengan `preserveUnreadIfUnreplied: true`), `enforceAiScopeGate`, `burstCoalesceService.logInbound`, dan fallback `machine.ts`.
  3. **Monotonisitas `last_message_at` & `last_customer_message_at` (`message.service.ts`, `conversation.service.ts`, `live-chat.service.ts`):** Mengganti `conversation.update` menjadi `updateMany` tenant-scoped yang menjaga `last_message_at` tidak pernah mundur (kecuali bila percakapan baru hanya memiliki pesan tersebut), menyinkronkan memory store monotonik, menambah guard monotonik pada `updateLastCustomerMessageAt`, menyertakan `readAt` di payload SSE `message.created`, serta menambah tie-breaker `id` pada query preview SQL LiveChat.
  4. **Pengurutan & Preview Monotonik SSE Frontend (`packages/admin-dashboard/src/utils/livechatThread.ts`, `useLiveChatSse.ts`):** Menambahkan helper murni `mergeThreadMessagesChronologically` dan `mergeConversationPreview` agar bubble catch-up SSE ditempatkan pada posisi kronologis sebenarnya tanpa menggeser urutan/preview percakapan di sidebar atau memicu badge unread palsu bila sudah terbaca.
  5. **Skrip Backfill Idempoten (`scripts/repair-stale-message-timestamps.ts`):** Mengekstrak timestamp asli dari `messages.payload_raw` (mode default `--dry-run`, `--apply` transaksional), memperbaiki `read_at` catch-up yang belum dibalas, serta menyelaraskan `conversations.last_message_at` dan `last_customer_message_at`.
- **Verifikasi Lokal:** 10 file test targeted hijau (`75` test lulus); `npm run typecheck` 0 error; `npm run build:all` sukses; `npm run check:reuse` 189 baseline / 0 baru; `npm run check:architecture` 58 baseline / 0 baru; `npm run check:ui-reuse` 0 pelanggaran; `scripts/verify-livechat-viewport.mjs` 11/11 PASS.

#### 2026-12-01 - Fix: Ketahanan Cron Leader, Readiness, Alert WAHA & Backup V2 (Insiden Live 2026-12-01)

- **Konteks:** Pasca-insiden live server (commit `a3073247`) ditemukan enam akar masalah: (A-001) sesi WAHA `FAILED` tanpa alert, (A-002) worker OOM lalu container "Up" tetapi seluruh cron mati (zombie standby) sehingga `/ready` 503 berjam-jam, (A-003) cron watchdog tidak pernah berjalan, (A-004) log `premature close` dari SSE, (A-005) utilisasi kode tracking, (A-006) disk 85%.
- **Akar Masalah Fondasional:**
  1. `startBackgroundCrons()` hanya mencoba lease cron SEKALI saat boot; lease 60 dtk membuat worker yang restart <60 dtk selalu kalah dan tidak pernah mencoba lagi.
  2. `/ready` menganggap job "stuck" bila `last_started_at > last_finished_at`; satu baris heartbeat *in-flight* pasca-crash menjaga status DEGRADED sampai jadwal berikutnya. Rekonsiliasi yang hanya menulis `last_status` tidak memperbaikinya.
  3. Upsert heartbeat fire-and-forget (start vs success) dapat commit tidak berurutan pada pool > 1 koneksi → baris "stuck" permanen tanpa crash.
  4. `NODE_OPTIONS=--max-old-space-size=512` dengan limit cgroup `512M` menyisakan nol ruang memori non-heap.
  5. Dump backup programatik memuat 12 tabel sekaligus + `JSON.stringify(..., null, 2)` dua kali + `Buffer.from` + `gzipSync`.
  6. Redireksi cron membuka `cron.log` sebelum direktori state dibuat; monitor WAHA hanya memantau `STARTING`; tiga endpoint SSE mencatat penutupan klien sebagai error.
- **Perbaikan:**
  - **Leader cron self-healing** (`src/lifecycle/background-crons.ts`): retry standby tiap 20 dtk (`CRON_LOCK_RETRY_MS`), registrasi idempoten, alert `CRON_LEADER_STANDBY` bila standby >5 menit, dan gerbang kepemimpinan pada `createExclusiveCronTask` yang menghentikan cron saat lease hilang (anti eksekusi ganda). `CronAdvisoryLock.onLeaseLost()` mendeteksi lease diambil proses lain (UPDATE 0 baris) atau heartbeat gagal 3x (produksi).
  - **Heartbeat & readiness** (`src/lifecycle/cron-health.ts`, `src/routes/health.route.ts`): denyut leader virtual `__cron_runner__` (30 dtk) + `getCronRunnerLivenessAsync()`; `/ready` hanya NOT_READY bila leader mati/basi; rekonsiliasi in-flight saat leader boot menulis `last_finished_at`; tulis heartbeat diantrekan per job + guard monotonik `updateMany`.
  - **Alert WAHA** (`waha-monitor.service.ts`, `alert.service.ts`): `WAHA_SESSION_FAILED` untuk FAILED/STOPPED (transisi + pengulangan tiap 30 menit) dan reset timer STARTING.
  - **Backup V2** (`backup.service.ts`): serialisasi per tabel (kompak), hash SHA-256 inkremental, gzip streaming, format `JSON_GZIP_ENCRYPTED_V2` (`compactJson: true`); restore tetap menerima V1 pretty-print.
  - **Deploy/config**: worker `memory: 1024M` + heap 640; pin `WAHA_NOWEB_WA_VERSION` dengan `WAHA_NOWEB_WA_VERSION_FORCE` default `false` (FORCE=true berisiko downgrade); `mkdir -p ... &&` pada baris cron watchdog; SSE `logLevel: 'silent'` + seam kanonis `src/utils/sse-lifecycle.ts` (`createSseCleanup`) dan handler admin dipindah ke `src/routes/admin/livechat-events.route.ts`.
- **Verifikasi:** `npm run typecheck` 0 error; `npm run build` sukses; `check:reuse` 189 baseline / 0 baru; `check:architecture` 58 baseline / 0 baru; `docker compose config --no-interpolate` exit 0. Test baru: `cron-leadership-selfheal` (3), `cron-heartbeat-reconcile` (7), `sse-lifecycle` (3), `backup-format-v1-v2` (3); perluasan `waha_stuck_alert` (4 kasus), `readiness-probe` (2 kasus), `backup-restore-drill` (format V2). Full suite `npm test`: **8.782 lulus / 1 gagal** dari 8.811 (1.121 file lulus). Satu-satunya kegagalan **terbukti environmental, bukan regresi**: `tests/unit/reuse-gate.test.ts` #10 mengukur durasi gate < 60 dtk sedangkan gate butuh ~96–112 dtk di mesin ini (dibuktikan dengan mengukur `node scripts/reuse/check-reuse.mjs` langsung: 112 dtk, dan gate sendiri 189/189 tanpa pelanggaran baru). Flake `media-watermark-autoprune` (Known Issue #381) tidak muncul pada run ini dan lulus 15/15 saat diisolasi.
- **Belum dieksekusi (menunggu keputusan owner):** pemangkasan `/opt/backups/hermes` (milik layanan Hermes, bukan bot ini), upgrade WAHA ≥2026.8.1 + `auto-web`, auto-restart sesi WAHA, dan deploy ke live server. Detail: `docs/KNOWN_ISSUES.md` #382.

#### 2026-11-29 - Feat: Peningkatan Visualisasi Baseline Overview, Switcher Metrik & Profil Kepadatan Harian (#382)


- **Konteks:** Menjawab laporan pengguna bahwa garis rata-rata 6 bulan (*baseline*) pada grafik harian Overview tampak mendatar sehingga sulit melihat dinamika hari ramai dan sepi.
- **Akar Masalah & Diagnostik Server (Fase 0, read-only, jendela 2026-05-01 s/d 2026-10-31 WIB):**
  1. **Kompresi Skala Sumbu Y:** `Tenant.settings.analyticsBaseline` kosong sehingga mode efektif `weekday`. Rata-rata hari sepekan (API live, basis `bookingValue`) hanya bergerak Rp 258.148 (Jumat) s/d Rp 318.442 (Kamis) — selisih Rp 60.294 — sementara nilai harian bulan berjalan memuncak Rp 910.000. Koridor Rp 60.294 hanya menempati ~6,6% tinggi kanvas (±19 px dari 288 px) sehingga terlihat mendatar.
  2. **Ketiadaan Switcher Pax di Overview:** Overview sebelumnya terkunci pada nominal Rupiah saja dan tidak memiliki opsi beralih ke satuan Reservasi (Pax).
  3. **Pola Kepadatan Riil pada Sumbu Tanggal (1–31):** Rata-rata per tanggal bergerak Rp 158.333 (tgl 18) s/d Rp 402.500 (tgl 13) dan 1,7 pasien (tgl 15) s/d 3,7 pasien (tgl 6). Agregat periode: awal 1–10 = 2,82 pasien/hari, tengah 11–20 = 2,43 (−14%), akhir 21–31 = 2,81. Pola "tengah bulan lebih sepi" terkonfirmasi pada volume; angka proxy `purchase_value` (diagnostik, bukan `bookingValue` final) **tidak** menemukan lonjakan khusus tanggal 25–31.
- **Perbaikan Fondasional & Arsitektur (Fase 1 s/d Fase 4):**
  1. **Domain Baseline Backend (`src/domain/daily-baseline.ts`):** Mengimplementasikan `buildAnalyticsProfiles()` yang secara mode-independent menghasilkan agregat `AnalyticsProfiles`: (a) `weekday` (Senin s/d Minggu), dan (b) `dayOfMonth` (tanggal 1 s/d 31 lengkap dengan jumlah sampel bulan historis). Diuji dengan test baru `tests/unit/analytics-profiles-domain.test.ts`.
  2. **API & Service Wiring (`src/services/financial-analytics.service.ts`):** Mengekspos `baselineProfiles` pada payload `MonthlyAnalyticsResponse` tanpa mencemari `BaselineMeta`. Diuji di `tests/unit/analytics-daily-baseline-service.test.ts`.
  3. **Helper Murni Dashboard (`packages/admin-dashboard/src/lib/`):** Menyediakan `analyticsProfiles.ts` (`mapAnalyticsProfiles`, `pickProfileExtremes`, `bucketDayOfMonthByWeek`, `formatProfileValue`) dan `dailyChartSeries.ts` (`resolveDailyComparisonKeys`). Diuji di `tests/unit/dashboard-analytics-profiles.test.ts`.
  4. **Komponen Bersama & UI (`MetricTypeSwitch.tsx`, `WeekdayProfileCard.tsx`, `DayOfMonthProfileCard.tsx`):**
     - Ekstraksi `MetricTypeSwitch` yang dipakai bersama oleh `Overview.tsx` dan `FinancialAnalytics.tsx`.
     - `Overview.tsx`: Mengganti dual-axis menjadi **satu sumbu Y adaptif** dengan switcher metrik `Nilai Booking (Rp)` vs `Reservasi (Pax)`. Pada mode Pax, kurva rata-rata `avg6mBookings` tampil dinamis dan berlekuk jelas.
     - Menyematkan 2 kartu profil analitik: **Profil Kepadatan Hari (Senin–Minggu)** dengan badge otomatis "Paling Ramai" & "Paling Sepi", serta **Profil Rata-Rata per Tanggal (1–31)** interaktif dengan strip 31 batang horizontal scrollable, detail on-click, dan ringkasan 5 pekan.
  5. **Tata Kelola & Registrasi Komponen:** Ketiga komponen baru terdaftar resmi di `ui-registry.json`.
- **Verifikasi & Kualitas:** 51 tes targeted hijau (5 file: domain profil, helper dashboard, service wiring, `module-registry`, `daily-baseline`); full suite `npm test` = **8.711 lulus / 2 gagal** dari 8.741 (1.109 file lulus, 3 gagal, 1 skip). Dua kegagalan **terbukti pre-existing, bukan dari perubahan ini** (dibuktikan revert-and-rerun pada dua file `src/` yang berubah → kegagalan identik): (a) `tests/unit/reuse-gate.test.ts` #10 mengukur durasi gate <60 dtk sedangkan gate berjalan ~105 dtk di mesin ini; (b) `tests/unit/followup-date-and-milestone.test.ts` *time-bomb* tanggal (29 Nov → `new Date(y, 1, 29)` bergulir ke 1 Mar). Satu file `tests/unit/report-reuse.test.ts` gagal parse di Vite padahal `node --check` valid dan file tidak diubah. typecheck 0 error; build dashboard & server sukses; `check:reuse` 189 baseline / 0 baru; `check:design` & `check:ui-reuse` 0 pelanggaran.
- **Koreksi Pasca-Audit (2026-11-29):** (a) angka per-hari-sepekan/per-tanggal pada narasi Fase 0 awal **tidak tereproduksi** dari database (hanya total jendela 495 reservasi / Rp 48.236.500 yang cocok) dan sudah diganti angka terverifikasi di atas beserta tabel bukti di `docs/plans/PLAN_OVERVIEW_PROFIL_HARIAN_DAN_BASELINE_2026-11-29.md` §3.1; (b) badge "Ramai" memakai `text-warning-ink` yang tidak ada di token — diganti `text-on-solid` (kontras light/dark sebelumnya gagal AA); (c) `MODULE_INDEX.md` diregenerasi via `npm run docs:modules` (edit manual memutus test `module-registry`); (d) kartu profil kini tetap tampil dengan state kosong saat riwayat belum tersedia, bukan hilang tanpa penjelasan.

#### 2026-11-28 - Fix: Remediasi CSP Nonce Duplikat & SSR Hydration Pricelist (#381)

- **Konteks:** Menuntaskan laporan bug kritis di mana halaman pricelist live (`/pricelist`) tidak terbuka dengan sempurna (daftar layanan, chip kategori, dan tarif ongkir kosong total) akibat script terblokir oleh Content Security Policy (CSP).
- **Akar Masalah:**
  1. **Duplikasi Atribut Nonce:** Pemanggilan berantai `.replace(/<script>/g, '<script nonce="...">').replace(/<script /g, '<script nonce="..." ')` di `src/routes/landing.route.ts` memicu penambahan atribut ganda `<script nonce="..." nonce="...">`. Browser Chromium mendiskualifikasi nonce duplikat dan menolak eksekusi inline script katalog.
  2. **Placeholder Mentah SSR:** `__CLINIC_NAME__` di header wordmark dan footer note belum disubstitusi di level server, menyebabkan teks mentah terlihat jika client-side JS gagal/terhambat.
- **Perbaikan Fondasional:**
  1. **Helper Kanonis Idempotent (`injectScriptNonce`):** Mengimplementasikan fungsi injeksi nonce dengan regex lookahead `/<script(?![^>]*\bnonce=)([\s>])/gi` di `src/routes/landing.route.ts` yang menjamin 100% idempotensi dan anti-duplikasi atribut nonce.
  2. **Server-Side Hydration Nama Klinik:** Menyubstitusi `__CLINIC_NAME__` secara langsung dengan nama klinik tenant saat server merender HTML template pricelist.
  3. **Adversarial & Anti-Regression Testing:** Menambahkan unit test di `tests/unit/landing-script-injection.test.ts` dan integrasi di `tests/integration/pricelist-dynamic.test.ts` untuk menguji ketiadaan atribut nonce ganda serta ketiadaan placeholder mentah.
- **Verifikasi & Deployment:** 25 tes targeted lulus 100%, typecheck bersih 0 error, build produksi sukses.

#### 2026-11-27 - Feat: Sentralisasi & Penyelarasan Seluruh Dashboard Analytics (#379)

- **Konteks:** Menyelaraskan seluruh surface analitik (Overview, Financial Analytics, Meta Performance, Customer Database, Heatmap Treatment, Staff Scorecard, Copilot, dan Telegram Daily Report) agar memiliki satu definisi kanonis per metrik, basis tanggal & status eksplisit, denominator rasional (AOV & Repeat berbasis reservasi non-cancelled), serta eliminasi kata "Omset" tanpa kualifikasi basis.
- **Kontrak Kanonis & Service Agregasi (Fase 0 & Fase 1):**
  1. **Dokumentasi & ADR (`docs/METRIC_DEFINITIONS.md` & `docs/adr/ADR-001-canonical-revenue-contract.md`):** Matriks 13 definisi metrik kanonis pada 11 dashboard surface dan ADR keputusan arsitektur revenue multi-basis.
  2. **Domain Contract (`src/domain/analytics-contract.ts`):** Tipe kanonis `RevenueBasis`, `RevenueStatusFilter`, `RevenueQuery`, `RevenueAmounts`, `RevenueBasisMeta`, dan predikat filter `isRevenueStatusIncluded`. Terdaftar di `scripts/module-registry.json` (`analytics.revenue_contract`).
  3. **Service Agregasi Kanonis (`src/services/revenue-analytics.service.ts`):** `resolveRevenueAmounts`, `createRevenueAccumulator`, dan `addRevenueAmounts` sebagai satu-satunya seam kalkulasi pendapatan dari reservasi (termasuk diskon, ongkir, paid vs pending).
- **Penyelarasan Dashboard Surface (Fase 2, 3, & 4):**
  1. **Financial Analytics & Overview (`financial-analytics.service.ts`, `FinancialAnalytics.tsx`, `Overview.tsx`):** AOV dan Rasio Repeat dihitung menggunakan denominator `activeBookings` (non-cancelled: `totalBookings - cancelledBookings`). Label diubah menjadi "Total Nilai Booking" dan "Rasio Reservasi Repeat". Menyertakan komponen `MetricBasisBadge.tsx`.
  2. **Copilot & Daily Report (`copilot-tools.ts`, `copilot.service.ts`, `daily-report.service.ts`):** `queryRevenue` mengembalikan `bookingValue` resmi dan breakdown multi-seam. Laporan Telegram harian menyaring reservasi `created_at` non-cancelled dan menandai estimasi katalog secara transparan.
  3. **Meta Performance & Atribusi (`meta-performance-analytics.service.ts`, `KpiGrid.tsx`, `CohortRetentionTable.tsx`):** Menandai metrik sebagai "Nilai Booking Cohort (Created At)" dan "Revenue Repeat Cohort (LTV)".
  4. **Heatmap, Customer DB, & Retensi Staf (`treatment-heatmap.service.ts`, `CustomerDatabase.tsx`, `RetentionTab.tsx`, `StaffScorecard.tsx`):** Label diselaraskan menjadi "Omzet Kunjungan Selesai" (`completed_only`), "Total Belanja Pasien (All-Time)" (`purchase_value`), dan "Retensi Pasien per Bidan (60 hari)".
- **Navigasi & Cross-Link Dua Arah (Fase 5):**
  1. **Menu Sidebar (`Layout.tsx` & `App.tsx`):** Label menu `Meta Click Catcher` diperbarui menjadi `Marketing Performance` dengan rute backward-compatible `/admin/marketing-performance`. Header diubah menjadi `Marketing Performance & Attribution`.
  2. **Cross-Link UI:** Tombol *"CAC/ROAS & Cohort →"* di `FinancialAnalytics` mengarah ke Meta Click Catcher, dan link *"Detail Nilai Booking →"* di `MetaPerformancePanel` mengarah ke Financial Analytics.
- **Target Bulanan & Risk-Adjusted Forecast (Fase 6):**
  1. **Konfigurasi Target Tenant-Aware (`src/config/financial-targets.ts` & `src/config/tenant-settings.config.ts`):** Target disimpan di `Tenant.settings.financialTargets` (`monthlyRevenueTarget`, `monthlyBookingTarget`) dengan cache 5 menit dan invalidasi saat PATCH `/api/admin/tenant-settings`. Terdaftar di `scripts/module-registry.json` (`analytics.financial_targets`).
  2. **Forecasting Berbasis Risiko (`src/domain/daily-baseline.ts` & `src/services/financial-analytics.service.ts`):** Menghitung skenario konservatif (disesuaikan dengan persentase `historicalCancellationRate`), base, dan optimis, serta gap target dan kebutuhan laju harian (`requiredDailyRevenue` & `requiredDailyBookings`) berbasis realisasi s/d hari ini.
  3. **Garis Target Pace & Modal UI (`CumulativeTrendChart.tsx`, `FinancialAnalytics.tsx`):** Menampilkan garis putus-putus linear `Target Pace` pada grafik akumulasi MTD, kartu ringkasan capaian & gap target, serta modal interaktif *"Atur Target"* dengan validasi form dan aksesibilitas lengkap.
- **Verifikasi & Kualitas:** 138 tes targeted hijau (12 test file), typecheck backend 0 error, build produksi admin dashboard sukses, `check:reuse` (189 baseline, 0 baru), `check:architecture` (58 baseline, 0 baru), `check:design` & `check:ui-reuse` lolos 100%.
- **Koreksi Pasca-Audit (2026-11-27):**
  1. **Target & Required Pace:** Progress target, `requiredDailyRevenue`, dan `requiredDailyBookings` kini memakai `revenueToDate`/`bookingsToDate` (realisasi s/d hari ini), bukan total booking sebulan yang masih memuat jadwal mendatang.
  2. **Risk-Adjusted Forecast:** Base forecast mengurangi `historicalCancellationRate` (3 bulan tertutup) dari seluruh booking terjadwal; skenario konservatif/base/optimis dihitung di domain; garis forecast chart = base risk-adjusted.
  3. **Label:** Sisa label "Omset" di metric switcher, tooltip chart, KPI marketing, channel/campaign, daily report panel, Copilot prompt, dan preview diganti "Nilai Booking".
  4. **Meta Performance:** KPI memakai `created_at`/non-cancelled; tabel kohort memakai `booking_date`/completed-only/treatment-only dengan badge terpisah.
  5. **Verifikasi:** 138 tes targeted hijau (12 file); build, `check:reuse`, `check:architecture`, `check:design`, `check:ui-reuse` hijau. **Catatan:** full suite masih memiliki kegagalan unrelated (`readiness-probe` deterministik, media flaky, `reuse-gate` timing) yang perlu ditangani terpisah.

#### 2026-11-26 - Feat: Grafik Akumulasi MTD, Forecasting Runway & Breakdown Repeat (#378)

- **Konteks:** Menjawab kebutuhan visualisasi performa kumulatif Month-to-Date (MTD) dengan kurva akumulasi berjalan (S-curve non-decreasing), perbandingan langsung terhadap garis bulan lalu dan baseline rata-rata historis (3, 6, 12 bulan), runway forecasting akhir bulan berbasis pace historis + komitmen booking terjadwal, serta visualisasi breakdown pasien baru vs reservasi repeat.
- **Perbaikan Fondasional & Bugfix (Fase 0):**
  1. **Timezone Bugfix `isPastOrToday` (`src/services/financial-analytics.service.ts`):** Mengoreksi off-by-7-jam tanggal berjalan WIB yang sebelumnya membandingkan UTC end-of-day dengan `now + 7h`, kini menggunakan `dayStartWibMs <= nowWibMs` sehingga tanggal hari ini aktif tepat sejak 00:00 WIB.
  2. **CSV Export Crash Fix (`src/services/financial-analytics.service.ts`):** Memperbaiki crash `TypeError` dereferensi null saat export CSV transaksi bulanan (`includeBaseline: false`), dengan menyematkan alasan `DISABLED` dan `effectiveSettings` yang aman.
  3. **Multi-Tenant Baseline Window Resolver (`src/config/analytics-baseline.ts`):** Fungsi kanonis `resolveBaselineSettingsForRequest` untuk mendukung jendela baseline 3, 6, dan 12 bulan tanpa memutasi konfigurasi tenant di database.
  4. **Metrik Repeat & Breakdown Harian (`src/services/financial-analytics.service.ts`):** Memperluas kontrak harian `DailyRevenuePoint` dengan `repeatRevenue`, `newRevenue`, `repeatBookings`, `newBookings`, dan `scheduledRevenue`.
- **Domain Engine & Forecasting (Fase 1 & Fase 2):**
  1. **Pure Function `computeCumulativeAndForecast` (`src/domain/daily-baseline.ts`):** Menghitung running total akumulasi bulan berjalan, bulan lalu, dan baseline historis. Menggaransi invarian non-decreasing ($y_d \ge y_{d-1}$), anchor mulus pada hari $T$, komitmen lantai booking terjadwal, dan kalkulasi forecasting pacing berbasis rata-rata profil harian baseline.
  2. **API Endpoint Subroute (`src/routes/admin/analytics.subroute.ts`):** Menambahkan query parameter `baselineMonths` (`3`, `6`, `12`) dengan validasi deterministik dan integrasi cache key multi-parameter.
- **Visualisasi & Frontend Dashboard (Fase 3 & Fase 4):**
  1. **Mapper & Adaptor Data (`packages/admin-dashboard/src/lib/dashboard-metrics.ts`):** `mapCumulativeTrendToChart` mentransformasikan DTO backend ke format chart Recharts dengan normalisasi nilai `null` untuk mencegah garis interpolasi palsu.
  2. **Komponen `CumulativeTrendChart.tsx`:** Visualisasi Recharts ComposedChart dengan area gradient untuk bulan berjalan, garis putus-putus untuk forecasting, garis baseline dan bulan lalu, serta stacked area untuk Pasien Baru vs Reservasi Repeat.
  3. **Tooltip Interaktif `CumulativeComparisonTooltip.tsx`:** Kartu perbandingan lengkap menyajikan capaian MTD, perbandingan MoM %, varians terhadap Baseline %, breakdown Baru vs Repeat, serta proyeksi akhir bulan.
  4. **Kontrol Interaktif (`FinancialAnalytics.tsx`):** Segmented control mode (Akumulasi MTD vs Harian, tersimpan di `localStorage`), toggle metrik (Omset vs Reservasi), selector jendela baseline (`Auto`, `3 Bln`, `6 Bln`, `12 Bln`), dan integrasi `ChartSeriesToggle`.
- **Pengujian & Kualitas:** 45 tes targeted hijau (domain baseline kumulatif, service baseline, config baseline, admin analytics subroute, mapper dashboard metrics), typecheck & dashboard build sukses, `check:reuse` bersih.

#### 2026-11-25 - Feat: Unifikasi Gestur Swipe & Optimalisasi Pull-to-Refresh (#343)

- **Konteks:** Pull-to-refresh terasa patah-patah karena `usePullToRefresh` memanggil `setDistance` pada setiap `touchmove` di halaman 3.787 baris; indikator punya dead zone 28 px dan dinding keras di kurva linear. Gestur swipe horizontal tersebar ad-hoc di tiga komponen dan state `slideDirection` tidak pernah dipakai.
- **Perbaikan Fondasional:**
  1. **Modul kanonis `gesture.swipe` (`swipeGesture.ts`):** `applyRubberBand` (redaman eksponensial tanpa dinding keras), `isDominantHorizontal` (rasio 1.8x/2.2x), `resolveSwipeDirection`, `slideClassFor`, dan konstanta tepi/ambang — terdaftar di `scripts/module-registry.json` + `MODULE_INDEX.md`.
  2. **PTR 0-render per frame (`usePullToRefresh.ts` + `PullToRefreshIndicator.tsx`):** jarak visual ditulis ke CSS custom property `--ptr-y`/`--ptr-progress` via ref DOM; React hanya re-render pada fase diskret. Indikator selalu ter-mount (`forwardRef`), transisi 220 ms `out-expo`, dan fase `done` tetap opak.
  3. **Hook `useSwipeGesture.ts`:** listener native passive (tidak memicu larangan `preventDefault` React 18), mengabaikan form/`[data-horizontal-scroll]`/`[data-no-swipe]`.
  4. **Tab directional (`StaffToday.tsx`):** `animate-slideInFromRight`/`Left` aktif dengan `key={activeTab}` di tiap cabang; guard modal, tepi kiri, dan area gulir horizontal dipertahankan.
  5. **Konsolidasi gestur (`Layout.tsx`, `LiveChatThreadList.tsx`, `LiveChatMonitor.tsx`):** edge swipe-back memakai `--sb-x` tanpa re-attach listener per frame; `data-swipe-menu-owner` mencegah dua drawer terbuka bersamaan; handler `preventDefault` mati di daftar thread dihapus.
- **Verifikasi:** 23 tes gestur hijau (`pull-to-refresh` 7 + `swipe-gesture` 16; 1 kasus duplikat dihapus), `npm run typecheck` 0, dashboard build sukses, `check:reuse` 189 baseline/0 baru, `check:tokens` 275/275. **Catatan:** `check:design` masih gagal pre-existing di `check:dark-parity` (3 file tak tersentuh, lihat #373); suite penuh 8.495/8.497 lulus dengan 2 kegagalan pre-existing (#368). Baseline Profiler/FPS perangkat belum diukur.

#### 2026-11-25 - Feat: Spesialisasi Notifikasi Keterlambatan Khusus Staff Terapis (#376)

- **Konteks:** Menindaklanjuti audit operasional bahwa Departure Watchdog sebelumnya menyerap seluruh jadwal tanpa filter peran, memicu alarm palsu "Bidan Belum Ditugaskan terlambat" dan menghitung keterlambatan untuk staf kantor non-lapangan (Admin CS, Advertiser, SPV).
- **Perbaikan Fondasional:**
  1. **Predikat Kanonis (`src/domain/staff-role.ts`):** `isStaffTherapistRole` sebagai penentu peran terapis lapangan dengan normalisasi case-insensitive dan **kontrak tertutup 9 kunci** (`THERAPIST`, `SENIOR_THERAPIST`, `JUNIOR_THERAPIST`, `TERAPIS`, `TERAPIS_SENIOR`, `TERAPIS_JUNIOR`, `BIDAN`, `BIDAN_SENIOR`, `BIDAN_JUNIOR`). Peran semu (`NON_THERAPIST`, `ADMIN_THERAPIST`, `EX_THERAPIST`) ditolak; custom role di luar daftar tidak dianggap terapis sampai didaftarkan sengaja.
  2. **Query & Filter Watchdog (`src/services/staff-departure-watchdog.service.ts`):** `listTodayDelayAlerts` menyaring `assigned_staff_id: { not: null }` (tanpa enum whitelist DB yang rentan mati senyap) dan memvalidasi `isStaffTherapistRole(r.assigned_staff?.role)`. Jadwal unassigned dan staf non-terapis dieliminasi 100% dari radar watchdog.
  3. **Hardening Gerbang Notifikasi Admin (`src/services/staff-departure-watchdog.service.ts`):** `notifyDelayToAdmin` menambahkan `role: true` pada select dan menolak reservasi berstaf non-terapis dengan kode `NOT_A_THERAPIST` dan audit failure.
  4. **PWA & Telemetry Guard (`src/services/staff-reservation.service.ts`, `src/services/staff-reservation-access.service.ts`, `src/routes/staff/today.subroute.ts`, `src/routes/admin/reservation-dispatch-trip.subroute.ts`):** Helper kanonis `loadAuthorizedReservation` menyertakan `role: true`; event `staff.trip_delay_warning` dan perhitungan itinerary `getTodayTasks` hanya menyematkan `delay` untuk Staff Terapis.
- **Hasil Pengujian:** 118 tes targeted hijau (unit & integrasi watchdog, role delivery, otw, telemetry, dispatch) + typecheck & check:reuse bersih (189 baseline, 0 baru) + build penuh sukses. **Full suite `npm test`:** 1.076 file (1.075 pass, 1 skip), 8.497 test (8.469 pass, 28 skip, **0 failure**) — flake #368 tidak muncul pada run ini.

#### 2026-11-24 - Fix: Live Chat iOS — Kompensasi Visual Viewport Saat Mengetik (#370)

- **Masalah:** Saat kolom ketik ("Tulis balasan...") difokuskan pada iPhone Safari / PWA standalone, keyboard iOS muncul dan visual viewport mengecil sekaligus bergeser ke bawah (`visualViewport.offsetTop` / `pageTop` ≈ 355 px). Aplikasi belum mengompensasi `offsetTop`, sehingga shell Live Chat tertinggal di atas dan meninggalkan area kosong (celah hitam) di atas keyboard. Selain itu, `onFocus` memanggil `window.scrollTo(0,0)` dan `messagesEndRef.scrollIntoView(...)`, memicu perebutan scroll dan lonjakan tampilan.
- **Perbaikan Fondasional (Fase 1 & Fase 2):**
  1. **Kompensasi Visual Viewport (`Layout.tsx` & `index.css`):** Event handler `visualViewport` menyimpan `vv.pageTop` ke custom property CSS `--vvt`. Shell root Live Chat (`data-livechat-shell`) diberi `top: isLiveChat ? 'var(--vvt, 0px)' : undefined` dengan fallback `--vvt: 0px` di `:root`.
  2. **Container-Only Scroll & Eliminasi Window Scroll (`LiveChatComposer.tsx`, `LiveChatMessagePane.tsx`, `useLiveChatActiveThread.ts`, `LiveChatMonitor.tsx`):** Menghapus `window.scrollTo(0, 0)` dari handler `onFocus` composer; mengganti `messagesEndRef.current.scrollIntoView` menjadi scroll container pesan murni (`container.scrollTop = container.scrollHeight`); mengubah scroll saat fokus/resize viewport menjadi instan (non-smooth) untuk mencegah pergeseran mendadak saat keyboard beranimasi.
  3. **PWA Cache Invalidation (`sw.js`):** Bump `CACHE_NAME` ke `admin-dashboard-v16` agar cache PWA di iPhone dibersihkan dan menyajikan bundle terbaru.
  4. **Kompak Bar Composer & Restorasi Ukuran Typefield (`LiveChatComposer.tsx`, `Layout.tsx`, `index.css`):** Mengembalikan padding vertikal teks input `chat-contenteditable` ke ukuran proporsional yang nyaman (`py-1.5 sm:py-2`, `min-h-[38px]`, `leading-relaxed`) dan menyelaraskan tinggi tombol aksi (`w-[38px] h-[38px]`); memangkas padding luar (`chat-composer-inner` & `chat-composer-container`) saat fokus/keyboard aktif lewat rule CSS `:focus-within` serta deteksi akurat `data-keyboard-open` via `window.screen.height - vv.height > 150` pada iOS standalone PWA/Safari sehingga tidak menyisakan ruang kosong/padding tebal di atas keyboard.
  5. **Hardening Lanjutan (2026-11-24):** `Layout.tsx` menambahkan listener `window.scroll` khusus Live Chat agar `--vvt` ikut mutakhir bila iOS menggeser dokumen; `utils/livechatScroll.ts` menambahkan helper container-only `centerElementInScrollContainer` yang dipakai `scrollToMessage` dan `LiveChatQuotedPreview` (menggantikan `scrollIntoView`); `LiveChatMessagePane.tsx` menandai container pesan dengan `data-chat-scroll-container`; `scripts/verify-livechat-viewport.mjs` menjadi guard statis 8 check.
- **Status verifikasi:** Core fix terverifikasi di iPhone Safari & PWA standalone. **Smoke test `/`, kirim pesan/auto-scroll, buka-tutup keyboard berulang, modal/drawer, serta regresi Android/iPad/desktop masih PENDING** — lihat `docs/KNOWN_ISSUES.md` #370.
- **Deploy:** App-only ke server produksi `43.173.11.79` pada 2026-11-24 11:37 WIB dari commit `7c730356` (termasuk `65cdbd62`); `docker compose build app && up -d --no-deps app`; container healthy; WAHA/worker/DB tidak disentuh.
- **Dokumentasi & Pelacakan:** Dicatat di `docs/KNOWN_ISSUES.md` (#370) dan `docs/FEATURE_INVENTORY.md`.

#### 2026-11-23 - Fix: Alur Logout Portal Staf Macet (Dual-Context Desync & Elevasi Dialog)

- **Konteks:** Terapis melaporkan klik "Keluar" harus 2x baru muncul modal, dan setelah dikonfirmasi akun tetap tidak keluar (harus mengulangi siklus 2x atau tutup aplikasi baru keluar).
- **Akar Masalah:**
  1. Login terapis via `/admin/login` mengaktifkan `user` di `AuthContext` dan `staff` di `StaffAuthContext`. Tombol logout lama hanya mengeksekusi `staffLogout()` (`staff = null`), sedangkan `user` di `AuthContext` masih utuh sehingga `StaffProtectedRoute` menolak redirect dan menahan pengguna di halaman.
  2. Ketiadaan mekanisme redirect/refresh eksplisit (`logout()` tidak di-`await` dan tanpa `window.location.replace`).
  3. Drawer menutup prematur (`setShowMenuDrawer(false)` dipanggil sebelum konfirmasi pengguna).
- **Perbaikan:**
  - `StaffToday.tsx`: Menyatukan seluruh alur logout ke satu fungsi kanonis `handleLogout` ber-guard `isLoggingOutRef`. Membersihkan kedua konteks secara paralel (`staffLogout({ server: false })` + `adminLogout({ awaitServer: true })`) dan mengeksekusi hard redirect `window.location.replace('/admin/login')`.
  - `AuthContext.tsx`: Mendukung opsi `{ awaitServer: true }` dengan `keepalive` pada `POST /api/admin/auth/logout`.
  - `StaffAuthContext.tsx`: Mendukung opsi `{ server: false }` untuk pembersihan lokal tanpa memanggil endpoint logout server duplikat.
  - `pushNotification.ts`: Deduplikasi panggilan `unsubscribeFromPushNotifications()` via `unsubscribeInFlight`.
  - `UiFeedback.tsx`: Hardening elevasi dialog konfirmasi ke `z-dialog-top` (12500) agar selalu berada mutlak di atas seluruh modal/lightbox bertumpuk.
- **Tes:** Guard statis baru di `tests/unit/staff-dashboard-hardening.test.ts` (19 passed) dan behavioral test di `tests/integration/staff-routes.test.ts` (POST /api/admin/auth/logout membersihkan kedua cookie dan sesi staf). Build Vite & typecheck hijau.


#### 2026-11-23 - GPS Staf: Banner Consent In-App Dihapus (S-06 Revisi)

- **Konteks:** Bidan menerima dua permintaan izin beruntun: banner aplikasi "Izinkan aplikasi memakai lokasi di latar…", lalu prompt izin native browser. Pemilik menilai redundan dan meminta banner dihapus permanen.
- **Frontend:** `StaffToday.tsx` tidak lagi merender banner/consent; state + `localStorage` `staff_gps_warmup_consent_v1` dihapus. Consent tunggal = prompt izin native saat Bidan menekan "Navigasi".
- **Warm-up tetap aman:** `isGeolocationPermissionGranted()` (`geoUtils.ts`) mengecek `navigator.permissions.query({name:'geolocation'})`; warm-up hanya start bila `granted`. Status `prompt`/`denied`/API tidak tersedia → fail-closed, aplikasi tidak pernah memunculkan modal izin sendiri.
- **Tes:** `gps-permission-gate.test.ts` (6 kasus adversarial: granted/prompt/denied/API throw/API absen/SSR) + guard `staff-dashboard-hardening.test.ts` S-06 diperbarui (memastikan banner & localStorage consent tidak kembali).
- **Gerbang:** evidence `S-06` (`backlog-evidence.json`, `EVIDENCE_LEDGER`, register) diperbarui ke kontrak baru; typecheck + build dashboard + `verify:backlog` hijau.
- **Kartu tugas staf (Departure Watchdog):** peringatan diringkas menjadi **satu baris** — "Potensi Terlambat ±N menit" (label "Dari …" dan baris "Estimasi tiba" dihapus). **Tombol manual "Infokan Keterlambatan!" dihapus**; notifikasi WA ke admin kini dikirim **otomatis oleh cron** saat keterlambatan mencapai ambang toleransi (default 30 menit), sekali per reservasi (`delay_notified_at` + gerbang `shouldAutoNotifyDelay`), dan hanya bila nomor admin sudah diisi. Border kartu: **amber** untuk `warning`, **merah + pulse** untuk `critical` (default 30+15 = 45 menit).
- **Pulse merah (bukan putih):** animasi eskalasi tidak lagi memakai `animate-pulse` (opacity membuat kartu tampak memutih), melainkan `animate-delay-pulse` — cincin/border merah yang berdenyut, tetap hormat `prefers-reduced-motion`.
- **Batas jam berangkat preventif:** payload delay kini membawa `departureDeadlineWib`; kartu menampilkan **"Berangkat sebelum HH:MM"** (atau "Target berangkat HH:MM" bila sudah lewat) agar bidan tahu kapan harus berangkat. Teks "Notifikasi admin otomatis" dihapus dari kartu.
- **Auto-notify saat belum berangkat:** admin kini juga otomatis diberi tahu ketika **jam berangkat minimal sudah lewat tetapi bidan belum menekan OTW** (`missedDeparture`), tanpa harus menunggu prediksi tiba 30 menit terlambat. Tetap sekali per reservasi.
- **Kartu tugas — biaya & aksi bayar:** baris biaya kini hanya ikon + nominal (label "Biaya:" dan rincian "(ongkir …)" dihapus); tombol "Catat Bayar (Rp …)" diringkas menjadi **"Bayar"** (nominal sudah tampil di sebelah kiri).
- **Sticky daftar tugas:** panel "Jadwal Kunjungan Hari Ini" + pencarian kini ikut ter-scroll; **hanya baris filter "Perlu Dikunjungi / Semua / Selesai"** yang sticky.
- **QRIS lightbox (audit z-index):** tombol QRIS di kartu dulu membuka modal "Catat Pembayaran" **dan** lightbox sekaligus, sementara lightbox memakai `z-[150]` sedangkan `Modal` memakai `--z-dialog: 12000` → lightbox tertimbun modal sehingga "Perbesar Layar" tidak pernah terlihat. Perbaikan: tombol QRIS membuka lightbox **langsung tanpa** modal pembayaran; lightbox QRIS & zoom foto naik ke `z-dialog-top` (12500); ukuran QR diperbesar (maks 58–68dvh) agar benar-benar bisa dipindai pasien.

#### 2026-11-20 - Fix: Gambar Live Chat Hilang (Operasi JSON Prisma Tidak Sah + Kuota Thumbnail)

- **Konteks:** Insiden Bidan Thabita 2026-11-20 12:23 WIB — foto rumah terkirim ke pasien (WAHA `sendImage` 201), tetapi hilang dari Live Chat 3 menit kemudian.
- **Akar masalah:** `data: { payload_raw: { unset/path/set } }` bukan operasi Prisma yang sah (hanya untuk filter) → seluruh `payload_raw` tertimpa `{"unset":["media","hdUrl"]}`. Dampak: 640 pesan + 55 `customers.preferences` rusak. Ditambah thumbnail ±90 KB yang tidak pernah dipangkas → kuota 200 MB habis, prune menghapus **semua** HD termasuk foto baru.
- **Perbaikan:** `patchMediaRefs()` + `updateMediaRefsAfterHdDelete()` read-modify-write (key lain selamat); `customer.preferences` ditulis utuh; guard `MEDIA_HD_MIN_AGE_HOURS=24`; `sweepOrphanMedia()` dengan gerbang anti-hapus saat payload masih rusak; thumbnail default 480px/q60 (`MEDIA_THUMB_MAX_WIDTH`, `MEDIA_THUMB_QUALITY`).
- **Pemulihan:** `scripts/backfill-house-photo-from-corrupt-pref.ts` dan `scripts/backfill-media-refs-from-orphan-thumbs.ts` (default dry-run + CSV; hanya kecocokan thumbnail tunggal).
- **Tes:** `media-refs-patch.test.ts` (6), `media-thumb-size.test.ts` (3), guard prune 24 jam (2), ekspektasi `media-watermark-autoprune`/`media-fallback-thumb` diperbarui ke kontrak baru.
- **Batasan:** HD yang sudah terhapus tidak dapat dipulihkan (hanya thumbnail); retensi pesan 120 hari tetap nonaktif.

#### 2026-11-20 - GPS Keberangkatan Tanpa Warm-up Latar (Opsi C) + Hapus Banner Izin Lokasi

- **Konteks:** Bidan melihat banner "Izinkan aplikasi memakai lokasi di latar hanya saat ada jadwal kunjungan?" setiap kali ada kunjungan dalam jendela waktu. Banner itu lapisan konfirmasi buatan aplikasi: Bidan harus menekan "Izinkan" dulu, baru prompt izin sistem muncul. Teksnya juga menjanjikan "lokasi di latar" yang tidak bisa ditepati PWA (browser membekukan halaman saat pindah ke Google Maps).
- **Keputusan:** warm-up lokasi latar dihapus seluruhnya (Opsi C). Koordinat keberangkatan hanya diambil **satu tembakan** saat Bidan menekan "Navigasi" — gestur pengguna, jadi prompt izin sistem tetap muncul andal, tanpa perekaman lokasi di latar.
- **Frontend:**
  - `StaffToday.tsx`: banner consent + state `staff_gps_warmup_consent_v1`, `hasDepartWindowTask`, dan effect warm-up dihapus; cache posisi dibersihkan saat unmount dan setelah OTW terkirim (`clearDepartPositionCache`).
  - `geoUtils.ts`: `startDepartGpsWarmup`, `stopDepartGpsWarmup`, `watchPosition`, `GPS_WARMUP_MINUTES`, dan `isWithinGpsWarmupWindow` dihapus; `getDepartPositionFast` tetap (cache 60 dtk + batas balapan 2 dtk, fail-open `null`).
- **Tes:** `depart-gps-cache.test.ts` ditulis ulang (11 tes adversarial: tanpa `watchPosition`, cache segar/basi, `clearDepartPositionCache`, izin ditolak, time-out, akurasi >100 m, geolocation rusak, koordinat NaN); guard `staff-dashboard-hardening.test.ts` S-06 diperbarui; blok `isWithinGpsWarmupWindow` di `depart-window.test.ts` dihapus. 33 tes hijau.
- **Verifikasi:** `npm run typecheck` bersih, `npm run build` dashboard hijau. `npm run check:reuse` menandai 1 pelanggaran baru `patchMediaRefs` (`src/services/media.service.ts:49`) yang **pre-existing** dari pekerjaan belum ter-commit (terbukti muncul sebagai baris `+` di `git diff`, bukan dari perubahan ini).
- **Dampak operasional:** klik "Navigasi" pertama bisa tertunda ±2 detik (GPS dingin). Tidak ada lagi perekaman lokasi latar, hemat baterai, dan tidak ada banner yang menghalangi daftar kunjungan.
- **Deploy (2026-11-20 13:47 WIB):** artifact `dist` disalin ke container `app` + restart (±6 detik, WAHA tidak disentuh; `/ready` → `waha: WORKING`). Karena bekerja dari working tree yang masih memuat pekerjaan lain, rilis ini belum lewat image — lihat `docs/KNOWN_ISSUES.md` #364 untuk syarat rilis penuh dan rollback.

#### 2026-11-20 - Raport Admin Sesuai Prototipe (F9)

- **Konteks:** Prototipe `docs/audit/2026-11-19/raport-bidan-v2.html` belum diimplementasikan; panel admin sebelumnya hanya tabel ringkas. Layout disesuaikan (hybrid): struktur prototipe, tetapi **grade tetap** sesuai keputusan D5.
- **Ringkasan:** kartu kunjungan/baru-ulang/cakupan/telat/tanpa bukti, tabel perbandingan dengan tiga sumber bukti terpisah, retensi kohort vs benchmark, dan daftar "perlu perhatian".
- **Per bidan:** split pasien baru vs ulang + pembanding bulan lalu, retensi kohort, tiga status bukti, **top 3 keterlambatan terburuk**, asal pasien ulang (sendiri/titipan), nomor kunjungan, grade & bobot, serta rekomendasi otomatis.
- **Data & Metode:** cara hitung, tiga status bukti, retensi, grade & batas data, sumber data.
- **Backend:** item raport menambah `visits` (baru/ulang/origin/nomor kunjungan/pembanding bulan lalu) dan `worstLate`; snapshot FINAL tidak mengarang rincian (`visits=null`, `worstLate=[]`).
- **Batas:** "Catatan & tindakan" masih **rekomendasi otomatis**, belum catatan tersimpan; dedup identitas pasien tetap keterbatasan metode.
- **Verifikasi:** 54 tes scorecard hijau (2 tes baru riwayat kunjungan), typecheck, dashboard build, `check:reuse` 0 pelanggaran baru.

#### 2026-11-20 - UX: Antrean Verifikasi Bukti Chat (Filter, Konteks, Pagination, Preview Dampak)

- **Konteks:** Setelah antrean dipakai, review 19–78 bukti satu per satu terasa lambat: hanya 1 kutipan pesan, tanpa filter, maksimal 50 item tanpa "muat lagi", dan tidak ada gambaran dampak ke nilai.
- **Backend:**
  - `listForReview` mendukung `onlyScored` (hanya staf aktif + `incentive_eligible`), `offset`, dan mengembalikan `{ items, total }`.
  - Setiap item menyertakan `conversationId` dan **konteks maksimal 3 pesan sebelum + 3 sesudah** pesan bukti. Kegagalan baca konteks tidak menghilangkan bukti (fail-soft).
  - Endpoint baru `GET /api/admin/staff-scorecard/evidence/impact?year=&month=` menghitung preview ketepatan, grade, dan cakupan bila seluruh kandidat disetujui — memakai policy/bobot yang sama dengan raport.
- **UI:** filter bidan + bulan/tahun, default hanya staf dinilai, pagination 15 dengan total, thread percakapan (label Customer/Bot/Admin-Bidan/Catatan internal), tombol **Buka chat**, dan panel **preview dampak** sebelum menyetujui. Keputusan tetap final dan wajib review manusia.
- **Revisi UI (2026-11-20):** **Buka chat** membuka modal percakapan di halaman yang sama (tidak pindah tab) dan modal itu punya tombol **Setujui/Tolak** langsung; **selisih waktu bisa dikoreksi** sebelum menyetujui (0–1440 menit, nilai sebelum/sesudah tercatat di audit); alasan cepat tersedia untuk **tolak maupun setujui** sehingga tidak perlu mengetik.
- **Deploy produksi (2026-11-20):** merge `origin/master` → build app+worker → recreate; `prisma migrate deploy` tanpa migrasi baru; `/health` OK dan `/ready` READY (DB `CONNECTED`, WAHA `WORKING`).
- **Verifikasi produksi:** antrean staf dinilai **19** (Thabita 18, Hanifah 1; Yusi 14 tidak dinilai disembunyikan default); setiap item memuat **7 pesan konteks** dan `conversationId`. Preview dampak: Thabita 18 menunggu → ketepatan **50% → 21,9%**, grade **D → E**, cakupan **36,8% → 84,2%**.
- **Gerbang:** `npm run typecheck`, dashboard build, `check:reuse` (189 baseline / 0 baru) hijau; **49 tes scorecard** hijau. `check:architecture` melaporkan 4 pelanggaran dari pekerjaan paralel delay watchdog (bukan scorecard).

#### 2026-11-20 - Fitur & Deploy: Raport Kinerja Bidan (F1–F8) + Gate Rollout

- **Konteks:** Menindaklanjuti audit #359 (raport lama memberi nilai A dari data kosong). Fitur dibangun bertahap F1–F8: skema + domain nilai, collector bukti kedatangan, policy admin, antrean verifikasi bukti chat, agregasi + snapshot FINAL, raport mobile, dan gate rollout.
- **Yang dikirim:**
  - Tabel `staff_scorecard_policies`, `visit_arrival_evidence`, `staff_scorecard_snapshots` + enum; domain murni `src/domain/staff-scorecard.ts` dan `src/domain/visit-evidence.ts`.
  - Agregasi: ketepatan (jam tiba + bukti chat `APPROVED`), volume prorata, retensi kohort bulan sebelumnya dari policy kanonis. Komponen `SKIPPED`/sampel kurang tidak dinilai; bobot dinormalisasi.
  - Endpoint admin `policy`, `evidence` (list/review), `report`, `recalculate`, `snapshot` (+ audit); endpoint staf `GET /api/staff/scorecard/me`.
  - Dashboard admin: `ScorecardReportPanel`, `ScorecardVerificationQueue`, `ScorecardPolicyPanel` di tab **Penilaian Bidan**.
  - Portal mobile bidan (`StaffScorecard.tsx`) **disembunyikan** di balik flag `SCORECARD_STAFF_UI_ENABLED` (default off); rute dialihkan dan endpoint staf menjawab `404 FEATURE_DISABLED`.
  - Alat verifikasi read-only `npm run verify:scorecard`.
- **Deploy produksi (2026-11-20):** merge `origin/master` ke branch server `deploy/2026-11-13-merged` tanpa konflik (`Caddyfile` server dipertahankan), tag rollback `pre-scorecard-deploy-20261120`, build app+worker, `prisma migrate deploy` (123 migrasi; seed scope `admin_cs` diterapkan), recreate app+worker. `/health` OK dan `/ready` READY (DB `CONNECTED`, WAHA `WORKING`, queue `CONNECTED`).
- **Validasi data:** `verify:scorecard` **PASS 0 selisih** untuk **Oktober 2026** (Bidan Thabita: 53 kunjungan; 16 tepat; 16 telat jam; 0 telat chat; 21 belum terbukti) dan **November 2026** (38; 7; 7; 0; 24). Saat verifikasi pertama, alat menemukan bug pada dirinya sendiri: bidan tanpa kunjungan dianggap selisih; diperbaiki dan diuji (7 tes).
- **Temuan pasca-deploy:** (1) belum ada `RetentionPolicy` aktif untuk `default-tenant`, raport memakai default kode; (2) collector bukti chat belum dijadwalkan — dry-run 1 Okt–20 Nov menemukan **78 kandidat chat** dari 232 kunjungan (54 terukur, 100 tanpa bukti); (3) drift `migrate diff` yang dilaporkan adalah **pre-existing** (tabel backup audit & default kolom), bukan dari migrasi scorecard.
- **Gerbang Regresi:** `npm run typecheck`, `check:reuse` (189 baseline / 0 baru), `check:ui-reuse` (0 pelanggaran), `check:architecture` (59 baseline / 0 baru). Full suite hijau **1046 file / 8199 tes** pada commit `6c29becb`; setelah perbaikan alat verifikasi, tes terkait 7/7 hijau. Full suite berikutnya terganggu oleh pekerjaan paralel (delay watchdog) di working tree yang sama.

#### 2026-11-19 - Ops: Eksekusi Data Historis P1 Meta CAPI di Produksi (D1 Redaksi PII + D2 Backfill `purchase_occurred_at`)

- **Konteks:** Melanjutkan remediasi P1 #356 setelah Fase 0–1 (kode) selesai. Eksekusi dijalankan pada server produksi `43.173.11.79` dengan backup penuh lebih dulu. Tidak ada deploy aplikasi dan tidak ada perubahan pada WAHA.
- **Backup:** `backups/pre_pii_20261119_193556.dump` (12 MB, `pg_dump -Fc`, sha256 `794b67e2…3e07ba`), dibuat sebelum perubahan.
- **D1 — Redaksi PII audit log (skrip baru `scripts/redact-audit-pii-history.mjs`):** 7.893 baris dipindai → **3.037 baris** diredaksi (997 phone, 107 phone-dalam-teks/JID, 1.049 nama pelanggan/anak, 1.087 teks bebas & alamat, 4 email). Dry-run akhir `changed=0` (idempoten). Verifikasi: 0 nomor HP mentah, 0 nama pelanggan tak tersamar, 0 alamat tak teredaksi, 0 lone-surrogate, 7.832/7.832 payload JSON valid `jsonb`.
  - Keputusan desain: `adminName`/`staffName` **tidak** disamarkan (identitas staf internal untuk akuntabilitas audit); seluruh PII pelanggan tetap disamarkan.
  - Dua bug ditemukan & diperbaiki saat eksekusi: (a) masking nama memotong emoji sehingga menghasilkan lone surrogate yang **ditolak `jsonb`** → masking kini berbasis code point + pembersihan lone surrogate; (b) nama yang sudah tersamar penuh (`*`) bertambah bintang setiap pass → kini idempoten.
  - `--apply` **wajib** menyertakan `--backup-ref`; tanpa itu skrip menolak jalan.
- **D2 — Backfill `purchase_occurred_at` (skrip `scripts/backfill-purchase-occurred-at.mjs` ditulis ulang):** **67** baris kosong (bukan 60) terisi seluruhnya: 52 dari `audit_log.payload.purchase_occurred_at` + 15 dari `purchase_event_sent_at`, 0 fallback `booking_date`, 0 unresolved. Setiap baris menulis audit `BACKFILL_PURCHASE_OCCURRED_AT` berisi sumbernya dalam transaksi yang sama. Dry-run ulang: 0 kandidat.
- **D4 — Verifikasi numerik (bukan mass update):** 322 baris terkirim, 54 berdiskon; 7 baris bersnapshot `purchase_event_value` **semuanya GROSS**, 0 NET, 0 menyimpang. 47 baris lain dikirim sebelum kolom snapshot ada sehingga NET/GROSS historisnya tidak terbukti dari DB; `receipt_amount` hanya cocok 12/54 karena memuat ongkir/DP. **Mass update dilarang** (risiko menggelembungkan nilai yang sudah GROSS) — koreksi hanya per baris dengan bukti chat/transfer.
- **Verifikasi & Gerbang Regresi:** `npm run typecheck` bersih; test baru `tests/unit/audit-pii-redactor.test.ts` (17) + `tests/unit/backfill-purchase-occurred-at.test.ts` (11) hijau; `npm run check:reuse` tanpa pelanggaran baru.

#### 2026-11-19 - Fix: Remediasi P1 Meta CAPI (#356) — Guard Nilai `warn`, Nilai GROSS, Prefix `returning_`, & Resend Dedup-Aware

- **Konteks:** Menindaklanjuti keputusan owner D1–D9 (2026-11-19) untuk sisa gap P1 audit Meta Funnel #356. Fase 0 (dokumentasi) + Fase 1 (kode) dieksekusi; **belum ada perubahan data produksi** (redaksi PII & backfill menunggu jendela produksi).
- **Keputusan owner yang dicatat (D1–D9):** D1 redaksi **semua** baris audit log lama (wajib backup); D2 backfill 60 `purchase_occurred_at` kosong dengan fallback `booking_date`; D3 guard hanya `warn` (nilai tetap boleh diubah); D4 nilai ke Meta = **GROSS**; D5 kebijakan repeat `DUAL_EVENT` final; D6 strict delivery tetap ketat tetapi dedup-aware; D7 matching hanya HP + nama (tidak ada email customer); D8 uji Meta Test Events menunggu test code; D9 #322 ditutup sebagai **ACCEPTED**.
- **Perbaikan Fondasional (Fase 1):**
  1. **Seam guard kanonis (`src/domain/purchase-value-guard.ts`):** `evaluatePurchaseValueMutation()` murni untuk mengevaluasi mutasi `purchase_value` pasca-pengiriman CAPI. Default `warn` (tidak memblokir); mode `block` hanya opt-in via env. Dipakai di route edit reservasi, approve Purchase, dan pembayaran staf — menggantikan tiga implementasi ad-hoc.
  2. **Kontrak nilai GROSS (`packages/admin-dashboard/src/utils/reservationCommercialPayload.ts`):** `buildReservationCommercialPayload()` mengirim `purchaseValue` **GROSS** + `discountAmount` terpisah. Memperbaiki jalur **multi-sesi series** yang sebelumnya mengirim NET sehingga diskon terpotong dua kali di invoice dan nilai CAPI tidak konsisten. Dipakai di payload create, edit, dan series.
  3. **Prefix repeat purchase (`src/services/capi.service.ts`):** prefix `returning_` tidak lagi dilewati saat `customEventId` dikirim, dan idempoten sehingga resend tidak menghasilkan `returning_returning_...`.
  4. **Resend dedup-aware (`reservation-dispatch-payment-proof.subroute.ts`):** HTTP 200 + `events_received=0` untuk `event_id` yang sudah pernah sukses diperlakukan sebagai deduplikasi Meta (HTTP 200, `alreadyDelivered: true`) dan **tidak** menimpa snapshot `purchase_event_value`/`purchase_event_sent_at`. Kegagalan non-200/5xx tetap 502. Berlaku juga untuk approve Lead dengan bukti audit `MQL_LEAD_EVENT_SENT`.
  5. **Teks menyesatkan dihapus:** pesan error `PURCHASE_VALUE_MUTATION_BLOCKED` tidak lagi menjanjikan "opsi override" yang tidak ada.
- **Dokumentasi:** `docs/KNOWN_ISSUES.md` (#356 keputusan D1–D9 + pembaruan status P1; #346 butir 8; #322 → ACCEPTED) dan `docs/FEATURE_INVENTORY.md` (guard kanonis, helper payload GROSS, dedup-aware resend).
- **Verifikasi & Gerbang Regresi:** test baru `purchase-value-guard` (7) + `reservation-commercial-payload` (6) + skenario dedup/idempoten di `purchase-idempotent` & `capi-repeat-purchase-policy`; seluruh cluster terkait **71/71 hijau**; `npm run typecheck`, `npm run build`, dashboard `tsc` + `vite build`, dan `npm run check:reuse` (189 baseline / 0 baru) **HIJAU**. Full suite: 1034 file lulus; 5 kegagalan terbukti **pre-existing** lewat revert-and-rerun (fase05/fase10 artefak audit berisi path mesin lain, `report-reuse` SyntaxError modul tak tersentuh, `rbac-livechat-contract` timeout 15 dtk, dan `reuse-gate` self-test 99 dtk > 60 dtk saat suite penuh).

#### 2026-11-19 - Fix: Audit `tenantId` pada Route/Service Lama (SEC-AUDIT A-015b)

- **Masalah:** `AuditService.logAdminAction` mewajibkan `tenantId`, tetapi banyak route/service lama belum mengirimkannya. Request yang seharusnya sukses berubah menjadi **500** (DELETE reservasi, landing admin, live-chat, WABA/QR, archive/restore, pembayaran & lokasi staf).
- **Perbaikan:** Menambahkan `tenantId` dari sesi/tenant record pada seluruh pemanggilan `logAdminAction` di 11 file (route + service). Tidak mengubah kontrak endpoint.
- **Verifikasi:** Cluster test terkait **109/109 hijau**; setelah seluruh perbaikan, full suite **8022 test — 7994 lulus, 0 gagal** (28 skipped).

#### 2026-11-19 - Fitur: Skema Repeat Follow-Up 25 Hari & Mode Libur Follow-Up (Holiday Mode)

- **Permintaan Pengguna:**
  1. Majukan jadwal pengingat repeat treatment (`NEXT_TREATMENT`) dari siklus 30 hari menjadi 25 hari (`[25, 50, 75]` hari pukul 09:00 WIB), dengan syarat jaminan non-retroaktif (antrean lama yang sudah terjadwal tidak disentuh, hanya berlaku untuk reservasi baru).
  2. Implementasi mekanisme jeda/pause follow-up (Mode Libur / Holiday Mode) saat klinik libur operasional, disertai skema pasca-libur yang aman dari lonjakan blasting (*anti-blasting smooth reschedule*).
- **Perubahan & Implementasi Fondasional:**
  1. **Skema Repeat Order 25 Hari (`src/config/followup-templates.ts`)**:
     - `NEXT_TREATMENT_STAGE_DAYS` dimutakhirkan menjadi `[25, 50, 75]`.
     - Ditambahkan helper kanonis `computeNextTreatmentAtWib0900(serviceDate, stageDays)` untuk perhitungan waktu deterministik pukul 09:00 WIB.
     - Penyelarasan template pesan default stage 1 menjadi narasi "hampir 1 bulan".
     - Non-retroaktif: baris yang dibuat sebelum `NEXT_TREATMENT_SCHEME_EPOCH` (default 2026-11-19) tidak digeser, dan reconciler hanya memindai kunjungan setelah epoch. Reservasi baru tetap memakai jadwal 25/50/75.
  2. **Kontrak & Konfigurasi Mode Libur (`src/config/followup-scheduling.ts`, `src/config/followup-quota.ts`)**:
     - Struktur config murni di `Tenant.settings.followUpHoliday` & `Tenant.settings.followUpQuota` (tanpa migrasi database Prisma).
     - Mendukung aktivasi fleksibel: mode manual (toggle ON/OFF dengan batas aman maks 30 hari) atau rentang tanggal kalender (`startDate` s/d `endDate`).
     - Kuota harian terukur (`maxPerDay`, default 40/hari di jam kerja 09:00–16:30 WIB) dan batas kesegaran (`staleCapDays`, default 14 hari).
  3. **Alokator Slot Cerdas & Smooth Reschedule (`src/services/followup-schedule-allocator.ts`, `src/services/followup-holiday.service.ts`)**:
     - `allocateFollowUpSlots`: membagi antrean tertahan secara bertahap dan merata, load-aware (menghitung beban existing di database agar tidak melebihi kuota harian).
     - Eksekusi transisi keluar libur (`runExitReschedule`) dilindungi idempotensi database via `adminNotificationLog` untuk mencegah eksekusi ganda antar-proses worker.
     - Item tertahan yang melampaui `staleCapDays` dibatalkan secara bersih dengan `CANCEL_REASON.HOLIDAY_STALE`.
  4. **Proteksi Generator & Worker (`follow-up-engine.service.ts`, `follow-up-lifecycle.service.ts`)**:
     - Selama mode libur aktif: background worker secara otomatis menghentikan pengiriman pesan keluar (`return 0`) dan membekukan pembatalan aturan 48 jam (`OVERDUE_48H`). Percakapan masuk dan respon AI tetap berjalan normal.
     - Generator baru (`NO_PURCHASE`, `NEXT_TREATMENT`, `REMINDER_H1`/`REVIEW_H1`) saat libur otomatis di-*clamp* ke hari kerja pertama pasca-libur.
  5. **Admin API & Guard (`src/routes/admin/follow-up.subroute.ts`)**:
     - `GET /api/admin/follow-ups/holiday-mode`: informasi status libur, rentang tanggal, ringkasan reschedule, dan jumlah backlog tertahan.
     - `POST /api/admin/follow-ups/holiday-mode`: update status libur dengan validasi parser ketat dan pencatatan audit log admin.
     - Tombol manual `POST /api/admin/follow-ups/reschedule-overdue` mengembalikan 409 Conflict bila dicoba saat mode libur sedang aktif.
  6. **UI Dashboard Admin (`FollowUpQueue.tsx`, `FollowUpHolidayModal.tsx`)**:
     - Dibuat komponen modal kontrol `FollowUpHolidayModal` (terdaftar di `ui-registry.json`).
     - Tombol akses `[Mode Libur]` di toolbar `FollowUpQueue.tsx` dengan badge animasi pulsing amber saat mode libur aktif.
     - Proteksi tombol `Majukan Overdue` di-disable dengan tooltip informatif saat mode libur aktif.
- **Verifikasi & Kepatuhan Gerbang:**
  - Seluruh test terkait hijau: `followup-holiday-state.test.ts`, `followup-holiday-mode.test.ts`, `followup-schedule-allocator.test.ts`, `follow-up-admin.test.ts`, `follow-up-repeat-schedule-25d.test.ts`.
  - `npm run check:reuse`: Lulus (189 baseline, 0 baru).
  - `npm run check:architecture`: Lulus (59 baseline, 0 baru, 0 circular import baru).
  - `npm run check:ui-reuse`: Lulus (62 halaman, 28 komponen, 0 pelanggaran).
  - `npm run build:all`: Lulus (backend `tsc` & frontend `vite build` bersih).

#### 2026-11-18 - Fix Fase 4 (#358): Modul Kanonis Layer 1 + Auto-Sync Transaksional Custom Role SaaS & CI Contract Matrix Anti-Drift

- **Perbaikan Fondasional SaaS (`H-04`, `CD-07`, `V-07`, `A-009`, `A-010`):**
  1. **Sumber Kebenaran Tunggal (`src/domain/role-module-scopes.ts` + `src/routes/admin.route.ts`):** Memusatkan seluruh konstanta pagar keras Layer 1 (`SUPER_ADMIN_ONLY_PREFIXES`, `SETTINGS_READ_ALLOWLIST`, `SUPER_ADMIN_WRITE_PREFIXES`, `SUPER_ADMIN_RESTRICTED_SUBPATHS`) bersama pemetaan kanonis `MODULE_PATH_TO_API_SCOPES` & fungsi murni `deriveApiScopesForAllowedPaths` / `isScopeFullyBlockedByLayer1` (terdaftar di `scripts/module-registry.json` & `docs/MODULE_INDEX.md`). `src/routes/admin.route.ts` kini mengimpor langsung daftar Layer 1 tersebut sehingga mustahil terjadi drift antara pagar kode dan derivasi scope (`A-009`). `/admin/overview` **tidak pernah** membocorkan `/api/admin/financial-analytics` (wajib opt-in lewat modul `/admin/financial-analytics`).
  2. **Auto-Sync Transaksional Custom Role (`src/routes/admin/roles.subroute.ts`):** `POST /api/admin/roles` kini membungkus `customRole.upsert` + `roleApiScope.deleteMany` + `roleApiScope.createMany` dalam `prisma.$transaction`, lalu memanggil `invalidateScopeCache(tenantId, cleanKey)` agar custom role baru langsung aktif tanpa terkunci 403 fail-closed. `DELETE /api/admin/roles/:key` menolak role sistem (`409 SYSTEM_ROLE_IMMUTABLE`) dan membersihkan `role_api_scopes` secara transaksional hanya bila `customRole` non-sistem benar-benar terhapus.
  3. **Full CI Contract Matrix (`tests/unit/rbac-route-contract-matrix.test.ts`):** Mengunci 4 invariant otomatis: (a) 1:1 antara seluruh modul di `packages/admin-dashboard/src/config/rolePermissions.ts` (`ALL_MODULES`) vs `MODULE_PATH_TO_API_SCOPES` / `SUPER_ADMIN_ONLY_MODULE_PATHS`; (b) 0 orphan & 0 kontradiksi Layer 1↔Layer 2 pada modul kanonis maupun hasil akhir seluruh migrasi SQL lintas 4 peran; (c) `/admin/overview` tidak menghasilkan `/api/admin/financial-analytics` (`A-009`); (d) end-to-end `POST`/`DELETE /api/admin/roles` auto-sync dan batas 403 endpoint sensitif.
- **Dokumentasi:** Diperbarui di `docs/FEATURE_INVENTORY.md`, `docs/MODULE_INDEX.md`, `docs/KNOWN_ISSUES.md` (`#358` → **RESOLVED** pasca-deploy Fase 5 ke produksi `43.173.11.79` pada 2026-11-18 22:31 WIB, commit `b8f55af6`: backup 12 MB + 3 migrasi `prisma@5.19.1` sukses, 0 orphan/kontradiksi, backfill `is_revoked` 156=156, `app` + `worker` rebuild bersih tanpa menyentuh `waha`), serta `docs/changelog/INDEX.md`.

#### 2026-11-18 - Fix Fase 2 & Fase 3 (#358): Hardening Operasi Pesan/Webhook WAHA, Backfill 156 Revoke, & Rekonsiliasi RBAC Lintas 4 Peran

- **Perbaikan Vertikal Fase 2 (`V-02`–`V-06`, `CD-04`, `CD-06`, `A-005`, `A-007`, `A-008`, `A-011`):**
  1. **Guard `INTERNAL_NOTE`, Sandbox & `wa_message_id` (`live-chat.service.ts`, `LiveChatMessagePane.tsx`, `LiveChatMessageActions.tsx`):** Menolak Edit/Tarik/Reaksi pada catatan internal & pesan yang sudah ditarik; menolak Edit/Tarik non-sandbox tanpa `wa_message_id` (anti fallback UUID ke WAHA); sandbox (`is_sandbox_test=true`) tetap melewati WAHA; `sendReaction` non-sandbox jujur mengembalikan `success: false` saat WAHA gagal tanpa menyimpan ke DB (`V-05`).
  2. **Deadline Budget 12s & Safe Fallback WAHA (`src/integrations/waha/client.ts`, modul baru `src/integrations/waha/message-candidates.ts`):** Mengekstrak helper terpusat kandidat pesan & parsing webhook WAHA (`extractWahaEventMessageId`, `parseWahaRevokePayload`, `buildWahaMessageCandidates`, `tryWahaMessageEndpoint`) agar `waha/client.ts` dan `webhook.route.ts` turun di bawah baseline ukuran file; menambahkan `outboundOnly: true` (membuang prefix `false_*` pada `editMessage`/`deleteMessage`), batas waktu total `12_000 ms` agar tidak menabrak timeout klien 15s maupun memblokir `runSerialized`, dan `break` HTTP `400`/`422` hanya keluar dari endpoint pertama sehingga fallback `POST /api/messages/delete|edit` tetap diberi 1 kesempatan (`A-005`, `A-011`).
  3. **Fix 100% Webhook `message.revoked` + Backfill 156 Historis (`webhook.route.ts`, `message-candidates.ts`, `message.service.ts`, `20261118153000_backfill_messages_is_revoked_column`):** Ekstraksi helper bersama `extractWahaEventMessageId` (anti `"[object Object]"`, dipakai `message.ack` & `message.revoked`), filter `@g.us`/`status@broadcast`, ekstraksi field WAHA NOWEB (`revokedMessageId`/`before.id`/`after.id`), delegasi penuh ke seam tunggal `messageService.markMessageDeleted` (dual-write kolom `is_revoked`/`revoked_at`/`revoked_by` + `payload_raw.is_revoked`, early-return `false` sebelum invalidasi cache/SSE saat pesan tidak ditemukan), serta migrasi backfill 156 pesan revoke historis agar raw SQL sidebar konsisten (`A-008`).
  4. **Sinkronisasi Preview Sidebar (`message.service.ts`, `useLiveChatSse.ts`):** `updateMessageContent` kini meng-invalidate cache `livechat:*`, dan listener SSE `message.updated` ikut memperbarui `chats[].lastMessages` di sidebar (`V-06`).
- **Perbaikan Rekonsiliasi RBAC Fase 3 (`H-02b`, `H-03`, `H-05`, `H-06`, `H-07`, `A-002`, `A-003`, `CD-01`, `CD-02`):**
  1. **Deny Deterministik Layer 1 (`src/routes/admin.route.ts`):** Memblokir `POST /api/admin/reservation/:id/{approve,reject,unreject}-purchase` & `POST /api/admin/live-chat/sync-full` bagi staf non-Super-Admin (`403 FORBIDDEN_STAFF_ROLE`) tanpa mencabut `DELETE /api/admin/reservation/:id` (`CD-01`); membuka baca `GET /api/admin/settings/{payment-info,pricelist-image}` (`H-02b`) sambil tetap memblokir `/settings/notifications` (`CD-02`); memindahkan `/api/admin/customer-service` ke `superAdminWritePrefixes` (GET via scope, POST Super Admin only — `K-3 Opsi C`).
  2. **Brand di `/api/admin/auth/me` & Guard `Overview` (`auth.subroute.ts`, `BrandContext.tsx`, `Overview.tsx`, `actionPermissions.ts`):** Menyertakan `brand: { businessName, botDisplayName }` non-rahasia pada `GET /api/admin/auth/me` agar `BrandContext` tidak memicu 403 bagi `THERAPIST` (`A-003`/`K-2`); menyembunyikan kartu omzet & skip fetch `/api/admin/financial-analytics` di `Overview.tsx` untuk `ADMIN_CS` (`K-1`).
  3. **Migrasi Rekonsiliasi (`prisma/migrations/20261118160000_reconcile_rbac_role_api_scopes/migration.sql`):** Menghapus 16 baris orphan (7 prefix fiktif) + 2 baris kontradiktif `settings/notifications`, men-seed scope terverifikasi untuk `admin_cs`, `spv_cs`, dan `advertiser` (`K-1`–`K-5`).
- **Verifikasi:** `npm run typecheck` (exit 0), `npm run build` (exit 0), `admin-dashboard` build (exit 0), `npm run check:reuse` (**0 pelanggaran baru** / baseline 189), serta **13 suite Vitest terkait (154/154 test lulus)** termasuk `message-actions-vertical.test.ts` (12/12) dan `rbac-livechat-contract.test.ts` (12/12 — invariant global 0-orphan lintas 4 peran).

#### 2026-11-18 - Fix Fase 0+1 (#358): Unblock Edit/Tarik/Aksi Live Chat, Dispatch Trip, Follow-Up & Hapus Alamat untuk ADMIN_CS/SPV_CS

- **Konteks:** Pasca-aktivasi fail-closed RBAC (`20261108000000_seed_system_role_scopes`), peran `ADMIN_CS` dan `SPV_CS` diblokir HTTP 403 (`FORBIDDEN_ROLE_SCOPE`) pada Edit Pesan, Tarik Pesan, Read/Unread, Pin Chat, Takeover/Release Live Chat (split-prefix `/conversations/*` & `/conversation/*` di luar `/live-chat`), widget `GET /api/admin/dispatch/trip/:id`, halaman Follow-Up, dan `DELETE /api/admin/customers/:id/addresses/:addressId`.
- **Perbaikan Fondasional (Fase 0 & Fase 1):**
  1. **Matcher `:param` Anti-Eskalasi & Cache Invalidation (`src/services/role-scope.service.ts`):** Menambahkan `matchApiScopePrefix` (segmen `:param` cocok tepat satu segmen non-kosong `[^/]+`, sehingga `DELETE /api/admin/customers/:id/addresses` tidak membocorkan `DELETE /api/admin/customers/:id`, CD-03) dan `invalidateScopeCache(tenantId?, roleKey?)` untuk produksi (V-07).
  2. **Kanonisasi 7 Rute Live Chat + Alias Backward-Compat (`src/routes/admin/livechat.subroute.ts`):** Mendaftarkan rute kanonis `/api/admin/live-chat/conversations/:id/{messages/:messageId, messages/:messageId/edit, read, unread, pin, release, takeover}` sekaligus mempertahankan seluruh alias lama `/api/admin/conversations/*` & `/api/admin/conversation/*` agar tab browser/PWA cache lama dan 6 suite test eksisting tidak putus (CD-05).
  3. **Migrasi Caller Frontend & Guard UI Global Bot (`useLiveChatMessageOperations.ts`, `useLiveChatThreads.ts`, `useLiveChatActiveThread.ts`, `actionPermissions.ts`, `LiveChatMonitor.tsx`, `LiveChatThreadList.tsx`, `LiveChatMessagePane.tsx`):** Seluruh 7 panggilan aksi Live Chat dipindah ke `/api/admin/live-chat/conversations/...`; tombol Toggle Global Bot (`PATCH /api/admin/settings`) dipagari `canDo(user?.role, 'toggle_global_bot')` (hanya `super_admin`, A-004).
  4. **Migrasi `role_api_scopes` Tenant-Aware (`prisma/migrations/20261118150000_seed_livechat_and_cs_operational_scopes/migration.sql`):** Men-seed idempoten untuk `admin_cs` & `spv_cs` pada seluruh tenant + `default-tenant`: `/api/admin/conversations` (`*`), `/api/admin/conversation` (`*`), `/api/admin/dispatch/trip` (`GET`), `/api/admin/follow-ups` (`*`), `/api/admin/follow-up-templates` (`*`), `/api/admin/customers/:id/addresses` (`DELETE`).
  5. **Contract Test Anti-Orphan & Fail-Closed (`tests/unit/rbac-livechat-contract.test.ts`):** Mengunci 19 rute operasional untuk `ADMIN_CS` & `SPV_CS`, fail-closed endpoint Super Admin + `DELETE /api/admin/customers/:id`, invalidasi cache, dan invariant zero-orphan pada migrasi Fase 1 (A-010).
- **Status `#358`:** Diperbarui menjadi `PARTIAL` (Fase 0 & Fase 1 selesai; Fase 2–5 tetap terbuka menunggu konfirmasi).

#### 2026-11-18 - Hotfix P0-2 s.d. P0-7: Integritas Atribusi AdClick, Dedup CAPI, Isolasi WA Landing, Strict Delivery & Deploy Caddy (#356)

- **Konteks:** Menutup sisa 6 regresi kritis P0 pasca-commit `55d71359` (#356) serta seluruh temuan audit pra-deploy (A-002, A-003, A-004, A-006, A-007, A-008, A-009, A-011) sebelum deploy ke produksi.
- **Perbaikan:**
  1. **Atribusi `AdClick` (P0-2 + A-003):** Relink repeat customer di `src/services/ad-attribution.service.ts` kini berjalan dalam `prisma.$transaction` dengan urutan hapus `incomingClick` lebih dulu → update `existingAdClick` (bebas `P2002 @@unique([tenant_id, trackingCode])`). Guard tag Direct CTWA kini membaca prefix dinamis dari `getTenantCapiFormats(tenantId).formatVisit` (tanpa hardcode `'Promo'`), tetap menolak kurung siku bebas seperti `[Pijat Bayi]`.
  2. **Dedup `event_id` Browser↔Server & Root `test_event_code` (P0-3 + P0-7 + A-011):** Event dengan browser Pixel counterpart (`AddToCart`, `Lead`, `InitiateCheckout`, `Contact`, `ViewContent`, `CompleteRegistration`, dll.) memakai `trackingCode` murni (`PageView` di cabang tersendiri). `test_event_code` ditaruh di root payload pada `testCapiConnection` maupun `sendCapiEvent` (mendukung camelCase `customData.testEventCode`) dan diteruskan eksplisit di `meta-manual-send`.
  3. **Strict Delivery Truth Seragam (P0-6 + A-006 + A-007 + A-008):** `isCapiStrictDelivery()` default `true` (opsi rollback `CAPI_STRICT_DELIVERY=false` di `.env.example`). HTTP 200 dengan `events_received: 0` dikembalikan `success: false, deliveryConfirmed: false` dan HTTP `502` pada approve Purchase, approve MQL Lead, dan `POST /api/admin/customers/:id/send-event`. `shouldStampSentAt` ketat `=== true`; default field audit `delivery_confirmed` seragam `?? false`.
  4. **Isolasi WA Multi-Tenant, `/cta` Fail-Closed 503 & Pixel Health (P0-4 + P0-5 + A-002 + A-004):** Seluruh fallback `DEFAULT_WHATSAPP_PHONE` (`/cta`, `renderLanding` `RAW_HTML` & `STRUCTURED_JSON`, `landing-content.service.ts`) dipagar hanya untuk `DEFAULT_TENANT_ID`. `/cta` tanpa nomor WA kini membalas **HTTP 503** (`Cache-Control: no-store`, header CSP + XFO tetap terpasang) alih-alih 200 `wa.me/?text=`. `MetaPixelHealthBot` ditambahkan ke `isBotOrCrawler()` (0 polusi DB); `isOk` mewajibkan `cspValid && xfoDeny && fbqInit && addToCart`.
  5. **Deploy Caddy Aman (A-009):** `scripts/deploy-to-server.js` memvalidasi `Caddyfile` secara fail-fast (`docker compose run --rm --no-deps --entrypoint caddy caddy validate --config /etc/caddy/Caddyfile`) dan hanya recreate `caddy` bila `Caddyfile` berubah atau `FORCE_RECREATE_CADDY=1` (WAHA tidak disentuh).
- **Status `#356`:** Dikoreksi jujur di `docs/KNOWN_ISSUES.md` menjadi `PARTIAL` (P1 & pasca-deploy A-001/A-005 tetap terbuka untuk batch berikutnya).

#### 2026-11-18 - Hotfix P0-1: Fix HTTP 500 Pasca-Kirim WA pada Live Chat & Fail-Soft Total AuditService

- **Konteks & Insiden Produksi:** Commit `55d71359` (#356) menambahkan `throw new Error` runtime di `AuditService.logAdminAction` saat `tenantId` kosong sementara tipe parameter `tenantId?: string` tetap opsional sehingga lolos `tsc`. Di produksi (`43.173.11.79`), hal ini memicu **3× HTTP 500 live** pada `POST /api/admin/live-chat/conversations/:id/reply` (`15:52:51`, `15:53:08`, `17:34:55 WIB` — pesan WA sudah terkirim & tersimpan ke DB, tetapi UI menampilkan error *"An internal server error occurred"* dan me-rollback pesan optimis) serta **21 pesan ADMIN tanpa jejak `audit_logs`**.
- **Perbaikan Fondasional (Klaster A — Audit P0-1):**
  1. **Kontrak Compile-Time + 58 Call-Site (`src/services/audit.service.ts` + 12 file route/service):** Parameter `tenantId: string` kini wajib di TypeScript dengan penjaga compile-time `_AssertAuditTenantRequired` di `src/services/audit.service.ts` (sehingga `tsc --noEmit` langsung gagal jika pernah dilonggarkan lagi). Seluruh **58 call-site** pada 12 file (`livechat`, `ctwa-catchers`, `export`, `follow-up`, `google-integration`, `landings`, `migration`, `reservation-crud`, `reservation-dispatch-crud`, `reservation-series`, `waba`, `reservation-archive`) kini memasok `tenantId` eksplisit; panggilan ganda `resolveSessionTenantId` di handler `POST /reply` dihilangkan.
  2. **Fail-Soft Total di `AuditService.logAdminAction` (`src/services/audit.service.ts`):** Seluruh badan method dibungkus outer `try/catch`, koersi aman `apiKey` non-string sebelum `crypto.hash`, fallback `DEFAULT_TENANT_ID` + log `[AUDIT_FAILURE]` saat `tenantId` kosong, serta proteksi `err instanceof Error ? err.message : String(err)` agar kegagalan audit tidak pernah menjatuhkan route operasional menjadi HTTP 500.
  3. **Hardening `sanitizeAuditPayload` (`src/services/audit-payload-sanitizer.ts`):** Guard circular reference berbasis ancestor-stack `WeakSet` (`add`/`delete` di `finally` agar shared object non-circular tidak salah ditandai `[CIRCULAR]`), rekursi penuh `BigInt` bersarang → string, `Date` → ISO string, `Error` → `{ name, code }` tanpa `message` PII, serta parsing JSON string khusus top-level untuk mencegah double-encode (menutup A-011) tanpa mengubah tipe string bersarang.
- **Dokumentasi & Utang Terbuka:** Dicatat di `docs/KNOWN_ISSUES.md` #357 (insiden 3× 500 + 21 audit hilang; utang terbuka A-008 observabilitas alert `[AUDIT_FAILURE]` dan A-010 flag `AUDIT_PII_REDACTION`).
- **Verifikasi:** `npm run typecheck` (exit 0), `npm run build` (exit 0), `npm run check:reuse` (0 pelanggaran baru / baseline 189), 3 suite terfokus (`audit-service-resilience`, `audit-payload-sanitizer`, `live-chat-reply` — **24/24 lulus**), full `npm test` (**1019/1025 file, 7923 lulus**; 4 failure pre-existing terkonfirmasi di file yang tidak tersentuh).
#### 2026-11-15 - Fix: Salinan Alert Watchdog Iklan via WhatsApp (Solusi Sementara)

- **Latar:** Alert `AD_FUNNEL_ANOMALY` sebenarnya sudah terkirim ke Telegram grup "Report kala" (thread 3) 8x sejak 14 Nov (status `SENT`), tetapi owner tidak melihatnya karena masuk topik laporan harian, `notification_channels` kosong, dan tidak ada kanal WhatsApp.
- **Perubahan:**
  1. `AdWatchdogSettingsSchema.whatsappRecipients: string[]` (default `[]`) — dibaca dari `Tenant.settings.adWatchdog`, tenant-aware, tanpa hardcode nomor di kode.
  2. `ad-watchdog.service.ts` mengirim **salinan** alert via WhatsApp dari nomor yang terkoneksi ke bot setelah Telegram sukses; **fail-soft** (WAHA down tidak menggagalkan alert Telegram).
  3. Setiap salinan dicatat di `admin_notification_logs` (`channel='WHATSAPP'`, key unik `:WA:<index>`) untuk audit & troubleshooting.
- **Sifat:** **sementara** (keputusan owner) — didokumentasikan di `docs/KNOWN_ISSUES.md #350` beserta utang teknisnya (UI pengaturan penerima, health-check `/cta` <30 menit, koreksi nomor staf).
- **Verifikasi:** `tests/unit/ad-watchdog-whatsapp-copy.test.ts` (4 test) + 31 test watchdog lain hijau; `npm run build` hijau.

#### 2026-11-15 - Fix KRITIS: Link CTA Iklan Tanpa Nomor Tujuan + Kode Tracking Kembali 2 Karakter

- **Masalah:** Sejak 13 Nov 2026 15:05 WIB, seluruh klik iklan menghasilkan tautan `https://wa.me/?text=...` **tanpa nomor tujuan**, sehingga calon pasien tidak bisa masuk WhatsApp. Bukti produksi: 29 klik (14 Nov) & 12 klik (15 Nov) menghasilkan **0 chat ber-tag `Promo[...]`**, 0 lead iklan, dan pixel browser memakai `mock_pixel_123`.
- **Akar masalah (multi-layer):**
  1. Landing page eksternal menembak `/cta?divisi=...` **tanpa `?slug=`**; `resolveLandingContent('default')` tidak menemukan tenant (slug riil = `default-tenant`) lalu jatuh ke `defaultLandingContent()` (konten contoh/dev) yang nomornya diambil dari env `DEFAULT_WHATSAPP_PHONE` — kosong di server produksi.
  2. `FB_PIXEL_ID` di server berisi `mock_pixel_123`, bukan pixel tenant `1465457801784141`.
  3. Greeting tenant tidak terambil karena lookup slug yang sama, sehingga pesan memakai teks cadangan.
- **Perbaikan (fondasional, tenant-aware):**
  1. `src/services/landing-content.service.ts` — helper `resolveDefaultTenantContact()`: nomor WA, pixel, dan greeting diambil dari **DB tenant** (single source of truth), bukan env/hardcode.
  2. `src/routes/landing.route.ts` (`GET /cta`) — resolusi konten fallback ke `DEFAULT_TENANT_ID`; prioritas nomor: konten landing → `?phone=` → DB tenant → env; prioritas pixel: konten → DB tenant → env; greeting: slug → DB tenant → teks cadangan.
  3. Guard baru: log **ERROR** `[CTA CRITICAL] Nomor WhatsApp tujuan KOSONG` bila nomor tetap kosong, supaya kegagalan ini tidak lagi senyap.
  4. `src/routes/tracking.route.ts` — kode tracking dikembalikan ke **2 karakter** (`Promo[xx]`) sesuai keputusan owner, dengan eskalasi insert-and-catch-conflict 2 → 3 → 4 karakter. Risiko brute-force atribusi dicatat di `docs/KNOWN_ISSUES.md #349`.
- **Verifikasi:** test regresi baru `tests/unit/cta-phone-fallback.test.ts` (nomor tujuan, pixel asli, greeting DB, kode 2 karakter) + pembaruan test eskalasi panjang kode; `npm run build` hijau.

#### 2026-11-14 - Fix: Kartu Alamat Ganda dari Teks Chat Ber-Link (Regresi 6285852555576)

- **Masalah:** Pelanggan `6285852555576` memiliki 2 kartu alamat untuk rumah yang sama. Kartu kedua lahir otomatis dari pesan berisi `maps.app.goo.gl` + teks alamat, tanpa koordinat/ongkir, dengan URL tersimpan sebagai teks alamat.
- **Akar masalah:** Link Maps gagal di-resolve menjadi koordinat (URL *place* + geocode teks tidak presisi) dan kegagalannya ditelan `catch {}`; fallback menulis teks mentah; dedup hanya membandingkan kartu primary dengan kesamaan teks **identik persis**.
- **Perbaikan (fondasional):**
  1. Domain baru `customer-address/identity.ts`: `stripUrlsFromAddress` (URL tidak pernah masuk kolom alamat), `streetIdentity` + `houseIdentityMatch` (normalisasi prefix `jl/gg/no/…`, buang keterangan non-angka dalam kurung, nomor rumah eksplisit wajib sama; tanpa aturan subset agar rumah beda nomor tidak tergabung).
  2. `addressesMatch` memakai identitas jalan/nomor sebagai gerbang terakhir, tetap menghormati pagar kecamatan/kelurahan/kota.
  3. `attachSpecificAddressText` membandingkan ke **seluruh kartu** (bukan primary saja), memperbarui kartu yang cocok tanpa menurunkan detail lama, menolak menulis untuk pesan yang hanya berisi link, dan **hanya melahirkan kartu baru bila ada bukti rumah** (angka/nomor atau penanda blok/perumahan) — obrolan biasa tidak lagi menjadi alamat.
  4. Observability: kegagalan resolve URL Maps kini di-log (tidak lagi senyap).
- **Data cleanup produksi:** kartu duplikat `25ac5f04…` dihapus (0 referensi) + entri `preferences.saved_addresses` dibersihkan; URL pada kartu `9d8fdd84…` dinormalisasi. Backup di `_backup_address_cleanup_20261114`.
- **Verifikasi:** 15 test baru hijau; 21 suite alamat hijau; `npm run build` hijau; full suite **7574 lulus / 4 gagal pre-existing** (2 artefak audit path mesin lain, 2 hybrid parser #287) — dibuktikan dengan revert-and-rerun. Sisa data (6281216792297, 62895339397003, 55 kartu alamat kosong) dicatat di `docs/KNOWN_ISSUES.md #348`.

#### 2026-11-14 - Fix: Form Reservasi — Alamat Display-Only, Bidan/Status Jujur, Validasi & Anti-Friksi

- **Permintaan admin**:
  1. Alamat/Patokan **tidak lagi berupa textfield** saat kartu alamat sudah dipilih — hanya display + tombol **Ubah Alamat Kartu** / **+ Tambah Alamat**. Input manual hanya muncul bila customer belum punya kartu, atau admin sudah mengetik sebelum kartu selesai dimuat (mode satu-kali dengan konfirmasi, fokus tidak hilang).
  2. **“Acak Bidan” dihapus** → `-- Pilih Bidan --` + badge “Belum ditugaskan”; tidak ada auto-acak.
  3. Label dipersingkat: **Bidan / Tanggal / Status**.
- **Perbaikan audit UX**:
  1. **Status create** hanya `Confirmed`/`Hold`; backend menolak status lain (400) — tidak lagi diam-diam menjadi `confirmed`. Mode edit tetap 5 status.
  2. **Tanggal lampau** dicegah (`min` hari ini) + konfirmasi backdate; teks tanggal WIB ditampilkan.
  3. **Error validasi** auto-scroll & fokus ke ringkasan; tidak lagi “tidak terjadi apa-apa”.
  4. **Pencarian customer** debounce 300 ms + AbortController; empty state jelas.
  5. **Ongkir** tidak tertimpa hidrasi kartu (`ongkirTouchedRef`).
  6. **Diskon** di-clamp ke subtotal di UI + backend create/merge.
  7. **Katalog**: pesan “tidak ada layanan cocok” vs katalog kosong; dropdown tutup saat klik luar/Escape.
  8. **Paket multi-sesi**: wajib centang “sudah memeriksa jadwal sesi”; centang batal otomatis jika jadwal diubah.
  9. **Multi-anak**: warning jika semua treatment ditujukan ke anak yang sama.
  10. **Duplikat same-day**: pilihan eksplisit **Tambah ke Jadwal Existing** / **Buat Jadwal Terpisah** (force), bukan 409 membingungkan.
  11. **A11y**: aria-label pada field utama & tombol tutup; label lebih pendek.
  12. **Rapi UI**: card **Pilih Alamat Rumah** menjadi satu-satunya tampilan alamat saat kartu dipilih (blok “Alamat/Patokan dari kartu” yang redundan dihapus; cukup warna terpilih). Baris **Bidan/Tanggal/Status** kini stack penuh di bawah 768px; teks tanggal & tombol “Terisi” dipindah ke baris ringkas agar tidak bertabrakan.
- **Catatan**: “Tambah Customer Baru” dari modal **belum diimplementasikan** karena belum ada endpoint create customer di backend (didokumentasikan di KNOWN #347).
- **Verifikasi**: `npm run build` backend & dashboard hijau; full suite **7559 lulus / 4 pre-existing / 28 skipped**; test baru status guard + clamp diskon hijau.

#### 2026-11-14 - Fix: Pembayaran Berdiskon Tidak Lagi Diblokir, Bukti Bayar Permanen, Form Reservasi Tidak “Mati 1 Huruf”

- **Masalah**:
  1. Bidan gagal menyimpan pembayaran reservasi berdiskon: layar mengirim Rp95.000, server menuntut Rp85.000 (selisih = diskon Rp10.000). Bukti transfer ikut hilang karena validasi berjalan sebelum penyimpanan.
  2. `83/88` tautan `reservation.proof_url` tidak punya file fisik: bukti disimpan di folder media chat yang ikut prune kuota/retensi 30 hari.
  3. Kolom Alamat/Patokan di modal reservasi berubah dari `<input>` menjadi tombol saat kartu alamat selesai dimuat → terasa “hanya bisa ketik 1 huruf”.
- **Perbaikan**:
  1. **Satu tagihan kanonis**: `resolveReservationBilling` kini mengurangkan `discount_amount` (`purchase_value - diskon + ongkir`); dipakai `getTodayTasks`, `getUpcomingSchedule`, `getCompletedTasks`, `sendPaymentInfo`, dan analitik. Select tugas staf menambah `delivery_fee`, `discount_amount`, dan `items.price` (KNOWN #328).
  2. **Bukti tidak boleh hilang**: `recordPayment` menyimpan bukti lebih dulu via `mediaService.savePaymentProof` ke folder permanen `storage/media/payment-proofs/<tenant>/` (di luar scope prune/retensi, route privat ber-UUID). Nominal tidak cocok → `AWAITING_VERIFICATION` (bukti + metode tersimpan, `purchase_occurred_at` tidak diisi, audit `STAFF_PAYMENT_MISMATCH`), bukan `400`.
  3. **`purchase_value` tetap GROSS** saat pembayaran (tidak lagi ditimpa net) sehingga diskon tidak terhitung dua kali.
  4. **S-07 tidak memakai `reservation_items`** sebagai otoritas (item bisa basi karena PATCH tidak menyinkronkan item); otoritas = snapshot `purchase_value` + diskon + ongkir.
  5. **Form**: Alamat/Patokan selalu `<input>` (tidak pernah di-unmount); `touchedRef` menghentikan hidrasi async menimpa ketikan; catatan tidak diisi ulang setelah diedit; form anak tetap terbuka saat diketik; `pushState` hanya sekali per buka modal (bukan per huruf). Gate eksplisit “Pakai hanya untuk reservasi ini” mencegah alamat hibrida.
  5b. **Pencarian Reservations**: `setSearchParams` tidak lagi dipanggil per huruf; state lokal langsung dipakai dan URL disinkronkan setelah 400 ms. Mencegah history berubah tiap karakter (keyboard mobile tertutup) dan tombol X mencuri fokus.
  5c. **Akar fokus lompat ke X**: `Modal` menjalankan effect fokus awal setiap `onClose` berubah; arrow `onClose` baru per keystroke membuat fokus dilempar ke tombol X. Effect fokus kini hanya bergantung pada `[open, initialFocusRef]`; listener Escape/Tab memakai `onCloseRef`; modal reservasi memakai `handleModalClose` stabil.
  6. **Idempotensi**: `POST /api/admin/reservation` meneruskan `requestId`; ref direset saat modal ditutup.
  7. **Upload HEIC**: `StaffPaymentModal` & `TodayPaymentModal` memakai `prepareChatImage` (pesan actionable, bukan gagal senyap).
- **Verifikasi**: `tests/unit/staff-payment-validation.test.ts` (4), `reservation-billing.test.ts` (+3 diskon), `staff-send-payment-info.test.ts` (+1 diskon), `payment-proof-storage.test.ts` (4) hijau; `npm run build` backend & dashboard hijau; full suite 7556 lulus / 4 gagal pre-existing (2 artefak audit path mesin lain, 2 hybrid parser #287) — gate bukti backlog diperbarui dan hijau.
- **Belum**: rekonsiliasi historis 57 reservasi berdiskon / 39 event Meta / 46 baris Sheets (keputusan: jangan rewrite), kolom `amount_collected` (ditunda), uji perangkat fisik.

#### 2026-11-14 - Fix: Peta Pelanggan Kembali Tampil — Leaflet Di-vendor Lokal (#344)

- **Masalah**: tab Sebaran Peta menampilkan “Peta gagal dimuat — Pustaka peta (CDN) tidak dapat diakses” karena CSP `script-src 'self'` memblokir Leaflet dari `unpkg.com`.
- **Perbaikan**: aset Leaflet 1.9.4 + MarkerCluster 1.5.3 (JS/CSS/gambar + lisensi) di-vendor di `public/vendor/leaflet/`, loader memakai URL same-origin (`import.meta.env.BASE_URL`), dan panel error mendapat tombol **“Coba Lagi”** yang memuat ulang tanpa refresh halaman.
- **Verifikasi**: `tests/unit/leaflet-assets.test.ts` (3) hijau; dashboard build menyalin aset ke `dist/vendor/leaflet/`; CSP tidak diubah; `package.json` tidak berubah.
- **Catatan**: tile peta tetap butuh internet; hanya pustaka peta yang kini mandiri.

#### 2026-11-14 - Feat: Pull-to-Refresh Terkontrol di LiveChat Monitor & Halaman Staf

- **Konteks**: browser native “tarik ke bawah = reload” dimatikan global (`overscroll-behavior: none`), tetapi beberapa perangkat masih bisa memicu reload sporadis di grid kalender. Daripada mengandalkan gestur native, disediakan pull-to-refresh eksplisit di halaman yang membutuhkan data segar.
- **Perubahan**:
  1. Hook `usePullToRefresh` + `PullToRefreshIndicator`: swipe-down dengan ambang 64 px, hambatan 0.55, hanya aktif bila kontainer scroll terdekat di paling atas, mengabaikan gestur horizontal, tidak aktif saat modal/body scroll terkunci, dan menghormati `data-ptr-ignore` (lightbox gambar).
  2. **Indikator hanya ikon** (tanpa teks): ikon reload berputar mengikuti progress → berputar penuh saat siap → spinner saat memuat → **centang hijau singkat** saat selesai.
  3. **Anti-refresh berulang**: setelah selesai ada fase `done` (±1,1 dtk) + cooldown 2 dtk sebelum gestur berikutnya diterima.
  4. Animasi diperhalus: transisi transform `240ms cubic-bezier(0.22,1,0.36,1)`, tanpa transisi saat jari masih menempel (`isDragging`), sehingga gerakan tidak “kaku”.
  5. Dipasang **hanya** di `LiveChatMonitor` dan `StaffToday` (juga `StaffSchedule`).
  6. Logika murni `pullToRefresh.ts` (resistensi, ambang, progress, cooldown, label a11y) dikunci `tests/unit/pull-to-refresh.test.ts` (6 kasus).
- **Catatan**: halaman lain tetap tanpa pull-to-refresh; tombol refresh manual tidak berubah.

#### 2026-11-14 - Fix: Peringatan Reservasi Aktif Palsu dari Riwayat `completed` (#342)

- **Masalah**: form reservasi memperingatkan “customer sudah punya reservasi aktif pada tanggal ini” padahal yang terdeteksi adalah kunjungan lama berstatus `completed` (tidak ada di daftar jadwal aktif).
- **Akar masalah**: `customerConflictsForDate` & guard bentrok memakai `bookedReservationsForDate` yang hanya mengecualikan `cancelled`/`rejected`; `completed` ikut dihitung.
- **Perubahan**: util `reservationConflicts` (`confirmed|en_route|hold|pending`); peringatan & guard hanya memakai status aktif; tampilan jadwal terisi tetap memuat semua status.
- **Verifikasi**: `tests/unit/reservation-conflicts.test.ts` (4) hijau; dashboard `tsc`/build/`check:design` hijau.

#### 2026-11-14 - Fix: Form Reservasi Berkedip & Tombol Tidak Bisa Diklik (#341)

- **Masalah**: saat modal “Buat Jadwal Reservasi Baru” dibuka dari Live Chat, tombol/select/date field kadang tidak merespons dan UI berkedip; pilihan tanggal bisa ter-reset.
- **Akar masalah**: parent mengirim prop objek/array baru setiap render (SSE), sedangkan effect form memakai identitas objek (`initialCustomer`, `initialSlotTarget`, `existingReservations`, `initialBabies`) sebagai dependency → effect auto-populate/prefill berjalan berulang dan me-reset state.
- **Perubahan**: util `reservationFormGuards` (kunci stabil ID/konten + `shouldRunGuard`); effect auto-populate memakai `initialCustomer?.id`; slot target memakai kunci `tanggal|jam|staf`; fetch reservasi memakai kunci `bookingDate|jumlahProp`; prefill anak memakai kunci konten nama+usia.
- **Verifikasi**: `tests/unit/reservation-form-guards.test.ts` (5) + suite reservasi terkait hijau; dashboard `tsc`/build/`check:design` hijau.

#### 2026-11-14 - Fix: Prefill Data Anak dari Profil Customer & Dedupe Tombol Alamat (#340)

- **Masalah**: form reservasi selalu meminta isi ulang nama/usia anak setiap booking; tombol “+ Tambah Alamat” muncul dua kali (header kartu + bawah kolom alamat).
- **Akar masalah**: `handleSelectCustomer` hanya membaca `c.children`, sedangkan endpoint daftar customer tidak meng-include `children` (hanya detail `GET /customers/:id`). Data anak sebenarnya sudah reusable di tabel `children` (`customer_id + name_norm`).
- **Perubahan**:
  1. Hidrasi detail customer sekali per customer di modal → merge `selectedCustomerInfo` + isi `babies` dari `children` (`current_age`).
  2. Chip **“Anak tersimpan (klik untuk pakai)”** — klik menambah/melepas anak (util `reservationChildPrefill`), tetap ada “+ Tambah Anak” untuk anak baru.
  3. Tombol “+ Tambah Alamat” duplikat dihapus (header saat kartu ada; tombol field saat belum ada kartu).
- **Verifikasi**: `tests/unit/reservation-child-prefill.test.ts` (5) + suite alamat/riwayat (25) hijau; dashboard `tsc`/build/`check:design` hijau.

#### 2026-11-14 - Fix: Alur Alamat Reservasi Kartu-First & Riwayat Live Chat Informatif (#337/#338/#339)

- **Masalah**: (1) Form reservasi mengisi kolom alamat dari teks chat/profil root sementara kartu primary terpilih otomatis → badge “teks alamat berbeda” selalu muncul; (2) tombol “Simpan Sebagai Rumah Baru” hanya flag tertunda sehingga tidak menyimpan apa pun, dan bila reservasi disimpan bisa membuat kartu alamat parsial (tanpa wilayah/ongkir); (3) riwayat reservasi di modal Live Chat menampilkan “Layanan” generik tanpa jam karena membaca field yang tidak ada (`treatment_name`, `booking_time`).
- **Perubahan Utama**:
  1. **Kartu = sumber kebenaran** (`reservationAddressSelection.ts`): saat kartu tersedia, alamat/landmark/ongkir mengikuti kartu; teks chat/root hanya dipakai bila customer belum punya kartu.
  2. **“+ Tambah Alamat” / “Ubah Alamat Kartu”** membuka `AddressBookDrawer` (field lengkap) dan menyimpan **seketika**, lalu otomatis terpilih. Flag `savedAsNewHouse`, badge mismatch, dan gate submit dihapus; kolom alamat read-only bila kartu ada.
  3. **Guard backend** (`reservation-lifecycle.service.ts`): tidak membuat kartu bila teks alamat sama dengan profil root, dan menolak kartu parsial tanpa wilayah.
  4. **Riwayat Live Chat**: util `buildReservationHistorySummary` (nama treatment bersih, tanggal + jam WIB, terapis · nominal).
  5. Pilihan kartu di-reset saat customer berganti; draft restore diselaraskan ke kartu.
- **Verifikasi**: test baru `reservation-address-selection` (7), `reservation-history-label` (7), `reservation-lifecycle-address-guard` (+3); dashboard `tsc`/build/`check:design` hijau; `verify:backlog` PASS.
- **Deploy**: termasuk migrasi RBAC `20261114160000_seed_staff_operational_read_scopes` (izin baca roles & tenant-settings) yang belum diterapkan.

#### 2026-11-14 - Fix: Izin Baca Operasional Staf — Daftar Role & Setelan Tenant (RBAC #324/#325)

- **Masalah**: (1) Setiap login/refresh dashboard, `AuthContext` memanggil `GET /api/admin/roles` dan ditolak `403 [RBAC SCOPE GUARD] Blocked 'ADMIN_CS'/'THERAPIST'`; (2) form reservasi staf CS memanggil `GET /api/admin/tenant-settings` untuk titik klinik dan ditolak `403 [RBAC GUARD]` karena prefix dikunci Super Admin, sehingga modal memakai koordinat darurat.
- **Akar Masalah**: Dua endpoint read-only belum masuk allowlist data-driven `role_api_scopes`, dan `/api/admin/tenant-settings` masih berada di blanket `superAdminOnlyPrefixes` (semua metode).
- **Perubahan Utama**:
  1. **Guard (`src/routes/admin.route.ts`)**: `/api/admin/tenant-settings` dikeluarkan dari blanket Super Admin dan dipindah ke `superAdminWritePrefixes` — READ dijaga scope per peran, WRITE (PATCH/POST/PUT) tetap Super Admin.
  2. **Migrasi `20261114160000_seed_staff_operational_read_scopes`**: seed `GET /api/admin/roles` untuk `admin_cs`, `spv_cs`, `therapist`, dan `GET /api/admin/tenant-settings` untuk `admin_cs` & `spv_cs` (tenant-aware, idempoten `ON CONFLICT DO NOTHING`).
  3. **Dokumentasi kontrak**: subroute tenant-settings menegaskan respons GET tanpa rahasia (`staffNotification` hanya `telegramEnabled`).
- **Verifikasi**: `tests/unit/admin-rbac-guard.test.ts` +5 kasus (CS/SPV boleh baca, PATCH 403, therapist hanya roles, tanpa scope row fail-closed); suite RBAC terkait 98 test hijau; SQL migrasi diuji 2× dalam transaksi `ROLLBACK` di DB produksi (5 baris, idempoten, tanpa efek permanen).
- **Catatan deploy**: migrasi harus dijalankan **sebelum** kode baru agar izin baca sudah tersedia saat guard baru aktif.

#### 2026-11-14 - Fitur: Paket Berseri — Billing Komersial & Unit Komersial Tunggal

- **Latar Belakang**: Paket berseri (mis. 4x/6x kunjungan) sebelumnya tidak menyimpan komponen komersial (ongkir, diskon, metode bayar, durasi, kartu alamat) dan setiap sesi dihitung sebagai transaksi terpisah — membuat repeat order dan omzet di Meta Performance/Sheets menggelembung palsu.
- **Perubahan Utama**:
  1. **Skema & migrasi**: `reservation_series` mendapat `delivery_fee`, `discount_amount`, `payment_method`, `duration_minutes`, `customer_address_id`, `request_id` (+ unique `(tenant_id, request_id)`, index `customer_address_id`). Migrasi `20261114120000_add_reservation_series_billing` + backfill `20261114130000_backfill_series_session_capi_status`.
  2. **Kontrak API**: `POST /api/admin/reservation-series` menerima payload komersial penuh, idempotensi `requestId` (anti klik-ganda), validasi `PAST_SESSION_DATE`/`INVALID_SESSION_DATE`, anti-overlap intra-paket, `CAPACITY_EXCEEDED` untuk sesi tanpa terapis, serta pemetaan error bentrok per sesi (`sessionNumber`).
  3. **Single-anchor CAPI**: sesi 1 = pembawa event komersial (`purchase_review_status = pending`), sesi 2..N = `not_applicable`; `maybeFirePurchaseEvent` menolak sesi non-anchor.
  4. **Unit komersial kanonis** `src/services/reservation-unit.ts`: paket dihitung 1 unit di Meta Performance dan Google Sheets (ordinal unit deterministik, bukan urutan baris).
  5. **Follow-up**: repeat reminder ditahan selama paket masih berjalan; reservasi `paused` menunda follow-up 3 hari (gate di `follow-up-engine.service.ts`).
  6. **Dashboard**: preset interval kunjungan, highlight sesi bentrok, tombol tambah/hapus sesi, dan invoice series di `paymentInvoiceFormatter`.
- **Verifikasi**: `tsc` root & dashboard 0 error, dashboard `check:design` hijau, full suite 7500 lulus (2 gagal pre-existing #287), migrasi PASS di Postgres ephemeral (`docs/audit/2026-11-14/MIGRATION_VERIFY_SERIES.md`).

#### 2026-11-14 - Fix: Pembukaan Cakupan Izin Operasional ADMIN_CS & SPV_CS (Katalog Treatment & Form Reservasi)

- **Masalah**: Staf dengan peran `ADMIN_CS` (seperti Bidan Yusi) mengalami kendala daftar treatment/layanan kosong saat hendak memilih treatment pada form reservasi dan live chat. Server menolak permintaan dengan status 403 Forbidden: `[RBAC SCOPE GUARD] Blocked 'ADMIN_CS' on GET /api/admin/services (no matching role_api_scopes row)`. Hal ini terjadi pasca pengetatan keamanan berbasis data-driven scope (fail-closed) di mana baris izin baca katalog layanan belum diikutsertakan.
- **Akar Masalah**: Migrasi `20261108000000_seed_system_role_scopes` belum mendaftarkan endpoint `/api/admin/services` dan beberapa dependensi form reservasi lainnya (`/api/admin/staff`, `/api/admin/delivery-tiers`, `/api/admin/geo/areas`, `/api/admin/labels`, `/api/admin/quick-replies`, dll.) untuk peran sistem non-Super Admin (`admin_cs` dan `spv_cs`).
- **Perubahan Utama**:
  1. **Migrasi Database (`20261114000000_add_admin_cs_spv_cs_operational_scopes`)**: Menambahkan baris cakupan izin baca (`GET`) untuk peran `admin_cs` dan `spv_cs` pada endpoint katalog treatment (`/api/admin/services`), tarif pengiriman (`/api/admin/delivery-tiers`), daftar staf (`/api/admin/staff`), wilayah (`/api/admin/geo/areas`), antrean CAPI (`/api/admin/capi-queue`), kapabilitas gateway (`/api/admin/gateway-capability`), health status (`/api/admin/health`), artikel knowledge base (`/api/admin/knowledge`), serta izin penuh (`*`) untuk `reservation-series`, `labels`, dan `quick-replies`.
  2. **Eksekusi Langsung di Live Server**: Menjalankan penambahan izin ke tabel `role_api_scopes` dan mencatat migrasi di database server produksi. Verifikasi langsung dengan sesi autentikasi Bidan Yusi mengembalikan status HTTP 200 dengan 41 katalog layanan aktif.
  3. **Unit Test Regresi (`tests/unit/rbac-scope-fail-closed.test.ts`)**: Menambahkan pengetesan untuk memastikan peran `admin_cs` diizinkan mengakses resource operasional harian.
- **Verifikasi**: `npm run build` (`tsc`) lolos (exit 0); pengujian Vitest unit test scope lulus; pengujian langsung endpoint via staff session Bidan Yusi di live server mengembalikan HTTP 200 dan 41 data katalog layanan.

#### 2026-11-13 - Fitur: Heatmap Kepadatan Treatment (Analitik Keuangan Tab 3)

- **Latar Belakang**: Manajemen klinik butuh melihat pola kepadatan kunjungan (hari × jam), kalender harian, dan tren multi-bulan untuk mengatur kapasitas bidan. Data mentah reservasi tersedia, tetapi belum ada visualisasi yang membedakan kunjungan *selesai* dari jadwal mendatang.
- **Perubahan Utama**:
  1. **Domain murni** `src/domain/treatment-heatmap.ts`: agregasi scope `weekly` (pola Senin–Minggu × jam operasional), `monthly` (kalender), dan `multi` (3/6/12 bulan). Metrik warna = jumlah reservasi `completed`; omzet & jumlah item hanya di tooltip. Seluruh batas hari/bulan memakai WIB.
  2. **Service** `src/services/treatment-heatmap.service.ts`: satu query `findMany` (status `completed`, index baru `(tenant_id, status, booking_date)`) + hitung reservasi non-completed yang dikecualikan, jam operasional dari `getOperationalHours(tenantId)`, cache 30 detik per tenant/periode/scope, dan fallback aman saat DB offline.
  3. **Seam tagihan bersama** `src/services/reservation-billing.service.ts`: formula `purchase_value → items[].price → katalog` + ongkir (`delivery_fee` snapshot → `Customer.ongkir`) kini dipakai bersama oleh analitik bulanan dan heatmap (resolve katalog ikut tenant-aware).
  4. **Endpoint** `GET /api/admin/financial-analytics/heatmap` (`year`, `month`, `scope`, `months`) dengan validasi 400 dan isolasi tenant header.
  5. **UI** `TreatmentHeatmapTab.tsx` sebagai tab ke-3 `FinancialAnalytics.tsx`: ringkasan KPI, heatmap jam, kalender bulanan, grid multi-bulan, legenda intensitas, tombol muat ulang, serta peringatan kualitas data (jam default 09:00 / tanggal kosong).
- **Verifikasi**: `npm run build` backend + dashboard hijau; 60 test pada 5 file terkait hijau (`wib-month-bounds`, `treatment-heatmap`, `reservation-billing`, route & service heatmap).
- **Catatan**: Index baru perlu diterapkan via `npx prisma migrate deploy` (migration `20261113120000_add_reservation_heatmap_index`). Keterbatasan jam default 09:00 dicatat di `docs/KNOWN_ISSUES.md` #327.

#### 2026-11-10 - Release: Penutupan Remediasi 16 Modul (Fase F1–F6) & Kesiapan Produksi (Gate F4 & F5 Pass)

- **Latar Belakang**: Menyelesaikan seluruh rencana kerja master (`PLAN_FINISH_ALL_2026-11-09.md`), mencakup 16 modul sistem (Track A, S4, Track B), remediasi audit mendalam, verifikasi pra-produksi, dan sertifikasi kelulusan Gate F4 & Gate F5.
- **Perubahan Utama**:
  1. **Fase F2 (Keamanan Kritis & Isolasi Multi-Tenant P0/P1)**: Redaksi kredensial historis, SSRF guard IPv4-mapped IPv6, pengamanan skema RBAC fail-closed, customer repository seam (`CustomerRepository.update(tenantId, patch)`), dan isolasi webhook multi-tenant.
  2. **Fase F3 (Stabilitas Operasional & Modularisasi God Object)**: Pemecahan modul raksasa (`message.service.ts` < 1.400 baris, `follow-up.service.ts` < 1.500 baris, `staff-notification.service.ts` < 600 baris, pemecahan admin settings subroutes), outbox Google Sheets atomic claim lease, dan CI workflow `build:all` + `audit-baseline-diff.mjs`.
  3. **Fase F4 (P2/P3 & Remediasi Resilience)**: OCC optimistic locking dengan versioning & retry pada `Tenant.settings` (`Cfg-008`), parser form pendaftaran multi-tenant data-driven (`SM-02`), fail-closed claim turn di produksi (`D-06`), TTL cache lokasi klinik 5 menit (`CFG-14`), interval & timeout registry tracking (`Ar-001`), pembersihan dead exports global persona (`CFG-03`), dan batch F4.5 adversarial multi-phrasing hardening tests.
  4. **Fase F5 (Kesiapan Produksi & Verifikasi Operasional)**: Verifikasi siklus backup/restore terenkripsi AES-256-GCM (`verify-backup-restore.ts`), simulasi dry-run seed katalog 42 layanan dan 7 tier ongkir per-tenant (`seed:catalog`), serta verifikasi runbook deploy produksi otomatis (`scripts/deploy-prod.sh`).
  5. **Gate F4 & Penutupan Register**: 268 temuan dari 16 modul sistem 100% berstatus (**242 FIXED**, **21 KNOWN by-design**, **5 DUPLICATE**, **0 OPEN**, **0 PARTIAL**).
- **Verifikasi**:
  - `npx tsc --noEmit`: 0 error.
  - `npm run build`: Exit 0 (backend build dan landing/config assets).
  - `npm run security:scan`: 2.129 file tracked dipindai, 0 kebocoran kredensial atau API key.
  - Multi-tenant E2E tests: 37/37 tests lulus (isolasi database pelanggan, media, settings, CAPI, persona, dan WhatsApp factory).
  - Full suite Vitest: 6.953 test (6.923 lulus / 2 pre-existing #287 parser / 28 skip) — 0 regresi baru.

#### 2026-11-10 - Fix: Tindak Lanjut Audit F0–F3.1 (D-02/D-03, FN-02, CFG-04, SM-03/07/14, CI, Backup, UTL-04)

- **Latar Belakang**: Audit eksekusi F0–F3.1 menemukan 2 regresi test dan 12 status `FIXED` yang belum tuntas. Perbaikan ini menutup temuan tersebut sebelum F3.2.
- **Perubahan Utama**:
  1. **Regresi test `customer-profile-edit-drift`**: test memock `CustomerRepository.update` (bukan `prisma.customer.update`); 11/11 lulus.
  2. **D-02/D-03**: 0 `prisma.customer.update` langsung di `customer.service.ts`; `CustomerRepository.update` mewajibkan `tenantId`; seluruh call site diperbarui.
  3. **FN-02**: `clearInFlightBotOutbound` dipanggil saat gateway gagal + test baru.
  4. **CFG-04**: `businessName` diteruskan ke seluruh call `getRollingFollowUpMessage` di follow-up service (termasuk WABA preview); fallback default dipertahankan untuk pemanggil langsung default-tenant.
  5. **SM-03**: `memoryConversations` dibatasi 1000 entri FIFO + test. **SM-07**: `MessageTransport.sendText` mengembalikan `{ success, messageId }`; WAHA memakai `sendTextDetailed`. **SM-14**: jalur pencarian juga memakai cache customer.
  6. **DEL-01**: CI memakai baseline-diff (`audit-baseline-diff.mjs`), bukan `npm test` polos. **DEL-07**: `scripts/backup.sh` mengenkripsi arsip dengan AES-256-GCM (`ENC1`) dan mewajibkan `BACKUP_ENCRYPTION_KEY`; utility baru `scripts/encrypt-backup.ts`.
  7. **UTL-04**: allowlist Google Maps eksplisit; `google.<tld>` asing ditolak.
  8. **Docs/register**: `KNOWN_ISSUES` #322, `REMAINING_BACKLOG` (Track B 122 status disinkronkan; total 54 FIXED / 7 PARTIAL / 7 DUPLICATE-KNOWN / 200 OPEN), dan plan F3.2 dikoreksi (2.898/1.101/10 baris).
- **Verifikasi**: `npm run build` + `npm run typecheck` + dashboard build exit 0; security scan 2.075 file bersih; full suite **6.837 test (6.807 lulus / 2 pre-existing #287 / 28 skip)** — **0 regresi baru**.
- **Sisa**: `SM-02` (parser literal) dan `SM-04` (reset belum transaksional) tetap PARTIAL; eksekusi F3.2 belum dimulai.

#### 2026-11-09 - Feat: Zipcode Anti-Loss (CAPI/Delivery) & Tautan Interaktif LiveChat

- **Latar Belakang**: Kode pos sering hilang saat form reservasi hanya memuat kecamatan/kota, sehingga advanced matching CAPI (`zp`) kosong. URL di bubble LiveChat juga tidak bisa diklik.
- **Perubahan Utama**:
  1. **Seam kanonis `CustomerService.updateCustomerZipcodeIfEmpty`**: non-destruktif (hanya mengisi bila kosong), tenant-scoped, validasi 5 digit, fallback memori saat test.
  2. **`calculate_delivery`** membawa `__internalZipcode` dari reverse geocode/gazetteer di semua jalur (alamat tersimpan, URL Maps, pin WhatsApp, kandidat lokasi, teks). `tool-pipeline` menyimpannya ke customer tanpa membocorkan field `__internal` ke payload LLM.
  3. **CAPI** memakai `raw_text` reservasi sebagai fallback wilayah; `reservation-lifecycle` mengisi zipcode saat reservasi dibuat; preview `GET /api/admin/capi-queue` menghitung zip tanpa menulis DB.
  4. **Human background enrichment** mengekstrak URL Maps dari kata pengantar dan mencoba semua kandidat.
  5. **LiveChat** merender URL `http(s)`/`www.` sebagai tautan aman (`target="_blank"`, `rel="noopener noreferrer"`) di bubble, caption video, dan modal riwayat; tanda baca akhir dipisahkan dari URL.
- **Verifikasi**: 42 targeted test PASS; build backend + dashboard & typecheck PASS; security scan 2.044 file, 0 kebocoran; full suite final **6.774 test (6.743 lulus / 3 gagal / 28 skip)** — 2 pre-existing #287 + 1 known flaky `production_edge_cases` #13; **0 regresi baru**. Artefak: `docs/audit/2026-11-09/after-s5-final.json`.

#### 2026-11-09 - Feat: S5.2 Katalog Data-Driven + Seed Eksplisit + S6 Verifikasi Lokal

- **Latar Belakang**: Menutup Fase 9 (S5.2) — katalog 42 layanan dan 7 delivery tier masih hardcoded di TypeScript dan di-auto-seed diam-diam ke DB. Perubahan ini menjadikan DB sebagai sumber kebenaran, menghapus auto-seed runtime, dan menyediakan seed eksplisit per tenant.
- **Perubahan Utama**:
  1. **Rebrand katalog generik**: 39 nama layanan "Kala ..." di `DEFAULT_CLINIC_SERVICES` diubah menjadi generik (`Baby/Kids/Mom/Newborn/Bundle/Terapi – ...`); `rg "Kala" src/services/treatment-catalog.service.ts` = 0. Brand tenant diterapkan lewat `--brand` saat seed.
  2. **Auto-seed runtime dihapus**: `loadServicesFromDb` dan `getDeliveryTiersFromDb` tidak lagi menulis ke DB saat kosong. Fallback in-memory hanya untuk tenant default; tenant non-default = state `unconfigured`.
  3. **Seed eksplisit**: `src/scripts/seed-tenant-catalog.ts` + `src/services/tenant-catalog-seed.service.ts` — dry-run default, `--commit`, `--brand`, upsert per `(tenant_id, service_id)`, replace delivery tier atomik.
  4. **Feature flag `USE_DB_CATALOG`**: default `true`; `false` = rollback darurat ke fallback file/default in-memory (hanya tenant default). Ditambahkan ke `.env.example`.
  5. **Onboarding & delivery**: tenant tanpa katalog = katalog kosong; tenant tanpa tier = pesan "belum dikonfigurasi" (tidak memakai coverage tenant lain).
  6. **Dokumentasi**: plan S5.2/S6, `KNOWN_ISSUES` #320, `FEATURE_INVENTORY`, `GUIDE_OPERASIONAL`, dan script `npm run seed:catalog`.
- **Verifikasi**:
  1. `npm run build` exit 0; `npm --prefix packages/admin-dashboard run build` exit 0; `npm run typecheck` exit 0.
  2. Unit S5.2 `tests/unit/s5-catalog-data-driven.test.ts` 12/12 lulus; targeted katalog/delivery 75/75 lulus.
  3. Full suite (worktree bersih `b45f9d46`): **6.738 test (6.707 lulus / 3 gagal / 28 skip)** — 2 pre-existing #287 (`hybrid-reservation-parser`) + 1 known flaky/LLM (`production_edge_cases` #13, lulus saat diisolasi); **0 regresi S5.2**. Artefak: `docs/audit/2026-11-09/after-s5-clean.json`.
  4. `npm run security:scan` — 2.035 file, 0 kebocoran.
- **Sisa**: seed `--commit` ke DB produksi (butuh backup + persetujuan operator) dan deploy staging → canary → produksi belum dijalankan.

#### 2026-11-09 - Fix & Audit: Hardening Docker Build Context + Koreksi Laporan S4 (Modul 06/12/15/16)

- **Latar Belakang**: Review pasca-eksekusi S4 menemukan `.dockerignore` belum mengecualikan `storage/` (berisi `vapid_keys.json` dan `live_clinic_services.sql`) serta `children-null-backup.csv`; `Dockerfile:13 COPY . .` membawa berkas tersebut ke builder stage/build context. Review juga menemukan beberapa klaim laporan audit S4 yang perlu dikoreksi (API-08, API-05, FN-11, FN-06, DEL-03, DEL-09, DEL-12) dan 2 temuan yang sudah known/by-design (API-04, DEL-04).
- **Perubahan Utama**:
  1. **Hardening `.dockerignore`**: Menambahkan `storage`, `storage/**`, `*.sql`, `*.csv`, `.watchdog.env`, `vapid_keys.json`, dan `children-null-backup.csv`. Final runner image tetap tidak menyalin `storage/`; hardening ini melindungi build context dan build cache/remote builder.
  2. **Koreksi laporan S4**: API-08 dikoreksi (rute alias memakai handler yang sama, bukan closure ganda; severity Sedang→Rendah); API-05 ditambah catatan mitigasi tenant-scoped `findFirst`; API-04 ditandai known/by-design; FN-11 dikoreksi ke `staff-chat-config.ts` 07:00–21:00; FN-06 menjadi tepat 15 method; DEL-03 path/remediasi diperbaiki; DEL-04 ditandai known #196a; DEL-09 dikoreksi (3 test utilitas dashboard di root); DEL-12 path aset diperbaiki; total baris Modul 16 menjadi 2.715.
  3. **Registrasi `KNOWN_ISSUES` #321**: 50 temuan S4 (48 baru + 2 known/by-design) dengan prioritas P1 dan tautan ke empat laporan.
  4. **Sinkronisasi plan**: Status S4, rincian 11 file/6.033 baris Modul 12, total 2.715 baris Modul 16, dan checklist Definition of Done S4.
- **Verifikasi**: `npm run build` dan `npm run typecheck` exit 0; line count Modul 06/12/15/16 diverifikasi ulang terhadap kode aktual.

#### 2026-11-09 - Feat: Hardening P1 (Echo Bot Dinamis S2.1, Error & 404 Handler S2.2, Readiness Provider-Aware S2.3, Tenant Bootstrap S2.4, Worker Shutdown Order S2.5) — Fase S2

- **Latar Belakang**: Eksekusi Fase S2 (P1 Hardening) dari `docs/plans/PLAN_FINISH_AUDIT_2026-11-09.md` untuk menghilangkan pola echo bot hardcoded, memasang centralized error handler dan 404 handler, membuat readiness probe `/ready` provider-aware, mengekstrak lifecycle inisialisasi tenant sebelum listen, dan menyelaraskan urutan shutdown worker.
- **Perubahan Utama**:
  1. **Echo Bot Dinamis Berbasis DB & Config (Task S2.1, `src/services/capi.service.ts`, `src/routes/webhook.route.ts`)**: Menghapus seluruh string literal hardcode ('Bunda, untuk kondisi darurat seperti ini', 'Bunda, untuk pertimbangan kondisi kesehatan', 'Pricelist', '[IMAGE: Pricelist', '[AUTOMATED]'). Menggantinya dengan `UNIVERSAL_BOT_ECHO_PREFIXES` ([AUTOMATED], [IMAGE:, [LOCATION:, dll.) dan `getTenantEchoPatterns` yang mengambil identitas tenant, teks salam, format kunjungan, serta suggested replies dari tabel `ClinicPolicy`. Balasan bot tenant B kini tidak lagi salah dianggap sebagai chat manual admin.
  2. **Fastify Central Error Handler & Structured 404 (Task S2.2, `src/app.ts`)**: Mendaftarkan `app.setErrorHandler` yang mencatat detail error (reqId, method, url, stack) ke log server, menstandarkan error validasi Fastify (400 `VALIDATION_ERROR`), dan menyembunyikan stack trace internal pada respon 500 di lingkungan production. Mendaftarkan `app.setNotFoundHandler` dengan payload JSON terstruktur `{ statusCode: 404, error: 'Not Found', code: 'ROUTE_NOT_FOUND', message: '...' }`.
  3. **Readiness Probe Provider-Aware (Task S2.3, `src/routes/health.route.ts`, `src/services/queue.service.ts`)**: Menambahkan fungsi `pingRedis()` pada `queueService`. Route `/ready` kini mendeteksi provider aktif dari konfigurasi tenant di DB; pemeriksaan WAHA hanya dijalankan bila terdapat tenant dengan provider WAHA (pada lingkungan WABA murni, kegagalan WAHA tidak memblokir probe). Pemeriksaan kredensial WABA dijalankan untuk tenant WABA. Memeriksa koneksi antrean Redis bila `SEPARATE_WORKER` atau `REDIS_URL` aktif. Setiap pemeriksaan dibatasi timeout 2–3 detik agar probe tidak menggantung.
  4. **Boot Tenant Runtime Sebelum Listen (Task S2.4, `src/lifecycle/tenant-bootstrap.ts`, `src/app.ts`, `src/worker.ts`)**: Mengekstrak logika inisialisasi tenant (katalog, delivery tiers, persona, model AI, scope rollout) ke `initializeTenantRuntime()` di `src/lifecycle/tenant-bootstrap.ts`. Di `src/app.ts`, runtime diinisialisasi sebelum `server.listen()` sehingga request HTTP pertama tidak pernah melihat cache kosong. Bila inisialisasi gagal di production, proses menolak listen dan keluar dengan exit 1; di development tetap listen dengan warning agar debugging lokal tidak terhambat. Menghapus duplikasi kode inisialisasi pada `src/worker.ts`.
  5. **Worker Shutdown Order Alignment (Task S2.5, `src/worker.ts`)**: Menyelaraskan urutan graceful shutdown pada dedicated worker agar identik dengan `shutdown.ts`: menghentikan cron intervals (`clearAllIntervals()`) -> flush burst buffer (`burstCoalesceService.flushAll()`) -> menutup antrean (`queueService.close()`) -> flush buffer audit LLM (`flushLlmAuditBuffer()`) -> melepas lock advisory -> memutuskan koneksi database (`prisma.$disconnect()`). Hal ini mencegah pesan burst gagal di-enqueue saat shutdown.
- **Verifikasi**:
  1. `npm run build` exit 0, `npm run typecheck` exit 0.
  2. 5 file suite unit baru untuk S2 (13 test) 100% lulus: `tenant-echo-filter.test.ts` (3 test), `central-error-handler.test.ts` (3 test), `readiness-probe.test.ts` (4 test), `tenant-bootstrap.test.ts` (2 test), `worker-shutdown-order.test.ts` (1 test).
  3. Regression suite S1 + S2 (7 file, 28 test) 100% lulus.

#### 2026-11-09 - Feat: Ingress Durability (W-005), Multi-Tenant WAHA Client (W-003) & Tenant-Aware Settings Mutation (Cfg-012) — Fase S1

- **Latar Belakang**: Eksekusi Fase S1 (P0 Ingress Durability & Tenant Isolation) dari `docs/plans/PLAN_FINISH_AUDIT_2026-11-09.md` untuk menutup 3 temuan P0 fundamental: W-005 (idempotensi prematur sebelum enqueue), W-003 (`wahaClient` global di webhook ingress), dan Cfg-012 (fallback diam-diam ke `DEFAULT_TENANT_ID` pada mutasi settings).
- **Perubahan Utama**:
  1. **Pemisahan Cek Duplikat & Klaim Idempotensi (W-005, `src/services/message.service.ts`, `src/routes/webhook.route.ts`, `src/routes/waba-webhook.route.ts`)**: `isDuplicateMessage` diubah menjadi murni read-only tanpa memutasi memory. Fungsi `claimMessageId` dan `releaseMessageClaim` ditambahkan untuk mengklaim ID hanya setelah persistensi dan enqueue ke antrean tahan banting (`queueService.enqueueMessage`) sukses. Di `webhook.route.ts`, guard nomor HP (`!phone`) dipindahkan sebelum cek idempotensi sehingga JID tak terurai tidak mengunci ID. Jika enqueue throw, pesan tidak diklaim dan retry dari WhatsApp dapat diproses dengan aman.
  2. **Isolasi Client WAHA per Tenant (W-003, `src/routes/webhook.route.ts`, `src/integrations/waha/client.ts`)**: Menghilangkan 13 titik pemanggilan `wahaClient` global pada ingress webhook dan menggantikannya dengan `const tenantWaha = await getWahaClientForTenant(resolvedTenantId)`. Seluruh panggilan resolve LID, contact pushname, download media, dan sinkronisasi label kini terikat ke session tenant masing-masing. Menambahkan method getter `getSessionName()` dan `getTenantId()` pada `WahaClient`.
  3. **Penghapusan Fallback Tenant pada Mutasi Settings (Cfg-012, `src/routes/admin/settings.subroute.ts`)**: Menambahkan `requireTenantId(request)` yang memvalidasi tenant dari sesi/header dan melempar error 400 `TENANT_REQUIRED` bila tidak disertakan. Seluruh 20 call-site mutasi (`POST/PUT/PATCH/DELETE`) yang sebelumnya jatuh ke `DEFAULT_TENANT_ID` atau `resolveTenantId` dialihkan ke `requireTenantId`, sementara operasi baca (`GET`) tetap aman menggunakan `resolveTenantId` untuk super-admin.
- **Verifikasi**:
  1. `npm run build` exit 0, `npm run typecheck` exit 0.
  2. 10 file suite unit terkait (82 test) 100% lulus: `fase5-ingress-durability.test.ts` (10 test), `settings-tenant-scope.test.ts` (5 test), `few-shot-api.test.ts` (13 test), `few-shot-reorder.test.ts` (3 test), `admin-persona-prompt-config.test.ts` (5 test), `ai-model-settings.test.ts` (13 test), `fase2-rbac-matrix.test.ts` (20 test), `pricelist-promo-admin.test.ts` (3 test), `capi-repeat-purchase-policy.test.ts` (9 test), `settings-conversation-behavior.test.ts` (1 test).
  3. `grep DEFAULT_TENANT_ID` pada handler mutasi `settings.subroute.ts` = 0.
  4. `wahaClient.` pada `webhook.route.ts` = 0.

#### 2026-11-09 - Audit: Rekonsiliasi Gate Full Suite S0 & Sinkronisasi Baseline f3c6a2c4

- **Latar Belakang**: Eksekusi Fase S0 dari `docs/plans/PLAN_FINISH_AUDIT_2026-11-09.md` untuk merekonsiliasi diskrepansi artefak `docs/audit/2026-11-07/after-fase10.json` (yang mencatat 14 gagal = 2 pre-existing + 12 baru) terhadap klaim `KNOWN_ISSUES.md` #320 (2 gagal pre-existing / 0 regresi).
- **Hasil Audit & Bukti Empiris**:
  1. **Investigasi Artefak Intermediate vs Final**: `after-fase10.json` terbukti merupakan snapshot intermediate pengujian sebelum penyesuaian assertions test suite pasca-fase 10 (seperti penyesuaian filter query `expires_at`, update assertion penghapusan rekening BCA fiktif di Fase 6, penyesuaian korpus hasil deduplikasi 48->45 di Fase 8, dan cookie HttpOnly staf di Fase 7).
  2. **Artefak Penutup Selesai**: Seluruh 12 kegagalan tersebut telah diselesaikan pada commit `f3c6a2c4` dan dibuktikan oleh artefak `docs/audit/2026-11-07/after-backup-expiry-fix.json` (6.724 test: 6.694 lulus, 2 gagal pre-existing #287, 28 skipped, 0 regresi).
  3. **Verifikasi Baseline Independen**: Pengujian ulang penuh Vitest pada working tree bersih menghasilkan `docs/audit/2026-11-09/baseline-f3c6a2c4.json`: 6.724 test (6.693 lulus, 3 gagal, 28 skipped). Ke-12 kegagalan dari `after-fase10.json` terbukti 100% lulus (green). Dari 3 kegagalan: 2 adalah pre-existing #287, dan 1 adalah load timeout pada `staff-auth-and-reservation.test.ts` saat konkurensi 820 file (lulus 100% 28/28 saat diisolasi).
- **Dokumentasi**: Memperbarui penjelasan di `docs/KNOWN_ISSUES.md` #320 dan mengubah status `docs/plans/FIXING_PLAN_AUDIT_2026-11-07.md` menjadi IMPLEMENTED.

#### 2026-11-08 - Fix: Verifikasi Backup SQL pg_dump & Penegakan Expiry Tracking Code (Remediasi Lanjutan)

- **Latar Belakang**: Verifikasi independen menemukan dua celah yang belum tertutup: (1) `pg_dump` plain-format menghasilkan SQL, tetapi verifikasi upload hanya menerima JSON sehingga backup produksi selalu ditolak; (2) kolom `ad_clicks.expires_at` sudah ditulis, tetapi pencocokan atribusi masih memakai `createdAt`.
- **Perubahan Utama**:
  1. **Backup SQL fail-closed (`src/services/backup.service.ts`)**: Mengganti pipeline shell `pg_dump | gzip` dengan `execFile('pg_dump', ['--file', ...])` + gzip/enkripsi di Node. Menambahkan validasi ukuran minimum (1 KB) dan header `PostgreSQL database dump`/`CREATE TABLE`/`COPY`. `getBackupFileCounts` kini mendukung payload SQL terenkripsi (sentinel `__format_sql`) selain JSON, sehingga upload Google Drive tidak lagi menolak dump SQL yang sah.
  2. **Penegakan expiry tracking (`src/services/ad-attribution.service.ts`)**: `updateMany` mencocokkan `expires_at > now`; baris legacy tanpa `expires_at` tetap memakai fallback `createdAt >= now - 7 hari`. Kode tracking yang kedaluwarsa tidak lagi dapat diatribusikan.
  3. **Test regresi**: Menambahkan test payload SQL terenkripsi di `backup-integrity.test.ts` dan test filter `expires_at` di `ad-attribution.test.ts`.
- **Verifikasi**: `npm run build` exit 0; `npm run typecheck` exit 0; `security:scan --all` 1.962 file bersih; 5 file test terkait (42 test) hijau; full suite **6.724 test (6.694 lulus / 2 gagal pre-existing #287 / 28 skipped)** — 0 regresi baru.

#### 2026-11-08 - RAG, Korpus, Prompt & Log PII: Fase 8 & 9 (Pembersihan Korpus Chat, Red Flag Batuk Kronis, Redaksi Log PII, Retensi 30 Hari & Isolasi Multi-Tenant)

- **Latar Belakang**: Eksekusi Fase 8 (RAG, Korpus, Prompt & Log PII - P1) dan Fase 9 (Data-Driven & Arsitektur - P2) dari `docs/plans/FIXING_PLAN_AUDIT_2026-11-07.md`. Memperbaiki celah retrieval leksikal dan kontaminasi korpus FAQ, menangani red-flag klinis batuk kronis ≥14 hari, menegakkan isolasi tenant pada prompt dan goal tracker, serta melindungi privasi log LLM at-rest dan retensi otomatis 30 hari.
- **Perubahan Utama**:
  1. **Pembersihan & Kurasi Korpus Knowledge (`src/cli/faq-corpus.ts`, `src/v3/tools/search-knowledge-faq.tool.ts`)**: Menghapus potongan canned chat "Nanti saya info lagi" ("Baik bunda, kami tunggu infonya"). Memperbaiki ejaan "Pijet" menjadi "Pijat" dan membuang pertanyaan balik sales push. Mendeduplikasi 2 pasang pertanyaan kembar (persiapan perlengkapan dan perbedaan ceria vs pulih ceria). Menghapus metadata statis "(47 artikel knowledge_chunks)" dari deskripsi tool FAQ. Menambahkan keywords lengkap pada artikel batuk pilek (bapil).
  2. **Red Flag Klinis Batuk Kronis ≥14 Hari (`src/v3/agent/pipeline/medical-signal-detector.ts`, `medical-keywords.ts`)**: `detectHighSeverityEmergency` dan `evaluateTriageGate` kini memvalidasi keluhan batuk berdurasi ≥14 hari (misal "batuk sudah 2 minggu") melalui `MedicalDetectionService.detectMedicalConcern`. Keluhan batuk kronis otomatis memicu aksi `ESCALATE` (rujukan evaluasi medis oleh dokter) sebelum menawarkan tindakan pemijatan.
  3. **Isolasi Tenant pada Prompt & Goal Tracker (`src/v3/state/goal-tracker.ts`, `conversation-summarizer.ts`, `prompt-composer.ts`)**: Meneruskan `tenantId` ke seluruh pemanggilan `recommendServiceBySymptoms`, `getDefaultRelaxationService`, dan `getAllServices(true, tenantId)` sehingga tenant kustom tidak lagi tercampur data katalog default tenant.
  4. **Redaksi Log PII At-Rest & Retensi Otomatis 30 Hari (`src/utils/llm-execution-logger.ts`, `cron.service.ts`, `background-crons.ts`)**: `LlmExecutionRecord` kini merekam `deliveredReply` (balasan pasca-guardrail) dan `guardrailActions`. Saat disimpan ke berkas `logs/llm-*.jsonl`, nomor telepon dan data PII pada `customerInput` disamarkan (`[PHONE_REDACTED]`). Background sweep mingguan menjalankan `pruneOldLlmLogs(30)` untuk memusnahkan log lama >30 hari.
- **Verifikasi**: `npm run build` (`tsc`) exit 0; `packages/admin-dashboard` `vite build` exit 0; `npm run security:scan -- --all` 0 kebocoran (1.962 file); 143 test unit pada 22 file test audit Fase 0–8 (`fase8-rag-prompt-log.test.ts`, `knowledge-search.test.ts`, `vaccine-screening-conflict.test.ts`, `tool-execution-authz.test.ts`, `commitment-user-only.test.ts`, `treatment-identity-contract.test.ts`, `fase5-ingress-durability.test.ts`, `code-generation.test.ts`, `tracking.test.ts`, `staff-auth-and-reservation.test.ts`, `staff-trip-tracking.test.ts`, `staff-trip-auto-close.test.ts`, `capi-tenant-isolation.test.ts`, `settings-conversation-behavior.test.ts`, `settings-tenant-scope.test.ts`, `fase1-perimeter-hardening.test.ts`, `fase2-rbac-matrix.test.ts`, `backup-integrity.test.ts`, `backup-restore-drill.test.ts`, `rate-limit-bucket.test.ts`, `rbac-scope-fail-closed.test.ts`, `security-secret-scan-all.test.ts`) 100% lulus.

#### 2026-11-08 - Staf & Marketing: Fase 7 (HttpOnly Cookie Sesi Staf, Pembersihan PII LocalStorage, Entropi Tracking Code 12 Karakter & Audit Spend CAPI)

- **Latar Belakang**: Eksekusi Fase 7 (Staf & Marketing - P1) dari `docs/plans/FIXING_PLAN_AUDIT_2026-11-07.md`. Memperbaiki celah keamanan sesi staf di browser, mencegah kebocoran data PII pasien pada perangkat bersama saat logout, meningkatkan entropi kode tracking dan batas kedaluwarsa 7 hari, mengisolasi endpoint CAPI debug per-tenant, serta mengaudit setiap perubahan spend bulanan marketing.
- **Perubahan Utama**:
  1. **Sesi Staf Murni HttpOnly Cookie (`src/routes/staff/auth.subroute.ts`)**: Endpoint `POST /api/staff/auth/login` tidak lagi mengembalikan JWT token di JSON response body. Token sesi murni dikelola lewat HttpOnly cookie `staff_session` (`sameSite: 'lax'`, `secure: isProd`), sehingga kebal dari pencurian token via serangan XSS di browser staf.
  2. **Pembersihan Menyeluruh PII di LocalStorage Saat Logout (`packages/admin-dashboard/src/contexts/StaffAuthContext.tsx`)**: Menghapus penyimpanan token JWT di `localStorage`. Pada fungsi `logout()`, seluruh draft percakapan LiveChat (`livechat_draft:*`), antrean pesan gagal terapis (`staff_failed_outbox_v1`), dan metadata sesi (`staff_*`, `last_admin_role`) dibersihkan secara total dari `localStorage` agar tidak tertinggal di gawai terapis atau perangkat bersama.
  3. **Peningkatan Entropi Tracking Code & Batas Kedaluwarsa 7 Hari (`src/routes/tracking.route.ts`, `src/services/ad-attribution.service.ts`)**: Panjang kode tracking ditingkatkan dari sebelumnya 2–4 karakter menjadi 12, 14, dan 16 karakter (Keputusan D5) dengan keyspace `32^12 = 1.15 x 10^18` kombinasi (kebal tebak-tebakan dan kolisi). Pencocokan atribusi menambahkan filter kedaluwarsa 7 hari (`gte: sevenDaysAgo` dan validasi usia in-memory cache) sehingga kode usang otomatis ditolak.
  4. **Isolasi Multi-Tenant Endpoint CAPI Debug (`src/routes/admin/meta-attribution.subroute.ts`)**: Endpoint `POST /api/admin/debug/meta-manual-send` dan `GET /api/admin/debug/meta-manual-history` tidak lagi menggunakan fallback hardcode `DEFAULT_TENANT_ID`, melainkan mengikat query pencarian customer dan parameter pengiriman CAPI ke `tenantOf(request)`. Histori event CAPI manual kini terisolasi penuh antar-tenant.
  5. **Audit Log Perubahan Spend Marketing (`src/routes/admin/meta-attribution.subroute.ts`)**: Endpoint `PUT /api/admin/meta-performance/settings` menambahkan pencatatan audit log `auditService.logAdminAction` dengan aksi `UPDATE_META_SPEND_SETTINGS` dan detail payload spend/margin per-tenant, memastikan setiap perubahan budget iklan tercatat dan dapat dipertanggungjawabkan.
- **Verifikasi**: `npm run build` (`tsc`) exit 0; `packages/admin-dashboard` `vite build` exit 0; `npm run security:scan -- --all` 0 kebocoran (1.962 file); 93 test unit pada 14 file test (`code-generation.test.ts`, `tracking.test.ts`, `staff-auth-and-reservation.test.ts`, `staff-trip-tracking.test.ts`, `staff-trip-auto-close.test.ts`, `capi-tenant-isolation.test.ts`, `settings-conversation-behavior.test.ts`, `fase5-ingress-durability.test.ts`, `backup-integrity.test.ts`, `rate-limit-bucket.test.ts`, `rbac-scope-fail-closed.test.ts`, `tool-execution-authz.test.ts`, `vaccine-screening-conflict.test.ts`, `treatment-identity-contract.test.ts`) 100% lulus.

#### 2026-11-08 - Ghost Config & Hardcode: Fase 6 (Persistensi Perilaku Chat, Hapus Rekening Fiktif, Anti Auto-Seed Diam-diam & Dinamisasi Alamat)

- **Latar Belakang**: Eksekusi Fase 6 (Ghost Config & Hardcode - P0/P1) dari `docs/plans/FIXING_PLAN_AUDIT_2026-11-07.md`. Memperbaiki celah konfigurasi semu (*ghost config*) pada perilaku percakapan, menghapus nomor rekening fiktif dari kode invoice dan dashboard, menghentikan auto-seed diam-diam ke tenant baru, serta menyingkirkan teks alamat dan nama klinik hardcode dari quick replies dan tool FAQ.
- **Perubahan Utama**:
  1. **Persistensi Perilaku Percakapan (`src/routes/admin/settings.subroute.ts`)**: Endpoint `GET` dan `PATCH /api/admin/conversation-behavior` kini mempersistensikan pembaruan `idleGreeting.enabled` dan `idleGreeting.minHours` langsung ke tabel `tenants` (kolom `idle_greeting_enabled` dan `idle_greeting_min_hours`) dengan penyimpanan per-tenant dan fallback in-memory yang lolos uji unit. Menghilangkan respons 200 palsu (echo tanpa simpan).
  2. **Penghapusan Rekening Fiktif (`src/services/staff-reservation.service.ts`)**: Menghapus seluruh nilai fallback rekening fiktif `BCA 1234567890`. Bila tenant belum mengonfigurasi informasi pembayaran di database/settings, fungsi mengembalikan `bankAccounts: []` (state "pembayaran belum diatur") dan mencegah pengiriman invoice dengan rekening palsu.
  3. **Pembersihan Hardcode di Admin Dashboard (`packages/admin-dashboard/src/components/settings/PaymentInfoPanel.tsx`, `packages/admin-dashboard/src/pages/tenant/QuickReplies.tsx`)**: Menghapus string rekening fiktif `BCA 8877665544 a.n PT Kala Sejahtera` dan `1234567890` dari template preview. Menghapus hardcode alamat `Jl. Rungkut Asri Timur No. 12` dan menggantikannya dengan penanda dinamis `(Alamat klinik belum diatur)`.
  4. **Penghapusan Auto-Seed Diam-diam (`src/services/treatment-catalog.service.ts`, `src/services/delivery.service.ts`)**: `loadServicesFromDb` dan `getDeliveryTiersFromDb` kini menegakkan aturan onboarding eksplisit untuk tenant baru (`tenantId !== DEFAULT_TENANT_ID`). Tenant baru tanpa data di DB tidak lagi secara otomatis disuntik data katalog Kala atau delivery tiers default, melainkan berstatus bersih "belum dikonfigurasi" sampai admin tenant melakukan inisialisasi resmi.
  5. **Dinamisasi Identitas & SOP di Tool FAQ (`src/v3/tools/clinic-faq.tool.ts`, `src/config/brand.ts`)**: Menghilangkan seluruh string literal "Kala Moms & Baby Spa" di deskripsi dan fallback jawaban `clinic-faq.tool.ts`, menggantikannya dengan `${brand.businessName}` dinamis. `getBrandIdentityAsync` kini mengutamakan kolom `tenant.name` dari tabel `Tenant` untuk tenant kustom.
  6. **Quick Reply Alamat Dinamis (`src/routes/admin/quick-replies.subroute.ts`)**: Template shortcut quick reply `lokasi` kini menggunakan tag dinamis `{address}` alih-alih teks statis `Jl. Raya Rungkut No. 45, Surabaya`.
- **Verifikasi**: `npm run build` (`tsc`) exit 0; `packages/admin-dashboard` `vite build` exit 0; `npm run security:scan -- --all` 0 kebocoran (1.962 file); seluruh 43 test pada 12 file test (`settings-conversation-behavior.test.ts`, `settings-tenant-scope.test.ts`, `fase5-ingress-durability.test.ts`, `sheets-sync.service.test.ts`, `rbac-scope-fail-closed.test.ts`, `backup-integrity.test.ts`, `rate-limit-bucket.test.ts`, `vaccine-screening-conflict.test.ts`, `tool-execution-authz.test.ts`, `commitment-user-only.test.ts`, `treatment-identity-contract.test.ts`, `security-secret-scan-all.test.ts`) 100% lulus.

#### 2026-11-08 - Durabilitas Ingress, Outbox & Cron: Fase 5 (Urutan Kanonis Webhook, Outbox Atomic Claim, Advisory Lock Leader, Replay Turn & 23 Workers)

- **Latar Belakang**: Eksekusi Fase 5 (Durabilitas Ingress, Outbox & Cron - P0/P1) dari `docs/plans/FIXING_PLAN_AUDIT_2026-11-07.md`. Memperbaiki celah kehilangan pesan inbound saat burst-coalesce restart, duplikasi baris Google Sheets akibat persaingan worker, eksekusi cron ganda pada lingkungan multi-container, dan turn percakapan yang macet tanpa alarm.
- **Perubahan Utama**:
  1. **Ingress Durability & Urutan Kanonis (`src/routes/webhook.route.ts`)**: Menerapkan urutan kanonis `persistInbound -> enqueueMessage -> logMessage`. Pesan hanya dicatat ke LiveChat (`logMessage`) jika proses `enqueueMessage` berhasil. Jika enqueue gagal, error dilempar (HTTP 500 ke WAHA agar retry) dan pesan tidak diklaim terkirim secara semu.
  2. **Durable Inbound Turn Buffer (`src/services/burst-coalesce.service.ts`)**: `maybeCoalesce` mencatat turn ke `turnRepository.persistInbound` secara langsung saat pesan diterima di buffer RAM, sehingga data turn tetap tersimpan di PostgreSQL dan tidak hilang bila worker restart sebelum batas timer coalescing (7.5 detik).
  3. **Outbound Kill-Switch TTL Cache (`src/services/whatsapp-provider.service.ts`)**: Memasang TTL 5000 ms (`CUTOFF_TTL_MS`) pada cache status cut-off outbound, serta sinkronisasi seketika pada `setOutboundCutOff`. Perubahan status cut-off di DB atau container lain otomatis terefleksi lintas proses/container dalam ≤5 detik.
  4. **Atomic Sheets Outbox Claim & Lease Expiry (`src/services/sheets/sheets-sync.service.ts`)**: `PrismaSheetsSyncStore.listPending` dirombak menggunakan klaim atomik (`status = 'processing'`, `next_retry_at = leaseExpiry` 5 menit). Mencegah dua worker paralel memproses dan meng-append baris reservasi yang sama dua kali di Google Sheets klinik.
  5. **PostgreSQL Advisory Lock untuk Cron Leader (`src/lifecycle/cron-advisory-lock.ts`, `background-crons.ts`, `shutdown.ts`, `worker.ts`)**: Registrasi background crons diproteksi menggunakan 64-bit session advisory lock PostgreSQL (`8820261108n`). Container standby otomatis berada dalam mode standby tanpa meregistrasi cron lokal, dan kunci otomatis dilepaskan saat graceful shutdown atau jika koneksi worker terputus.
  6. **Sweep Replay Turn Macet & Alarm Otomatis (`src/services/turn-recovery.service.ts`, `cron.service.ts`, `background-crons.ts`, `repositories/turn.repository.ts`)**: Background sweep setiap 2 menit memeriksa pesan inbound berstatus `PENDING` > 2 menit, me-replay pesan ke antrean, menandai status `FAILED` setelah 5 kali percobaan, dan membunyikan alarm kritis `AlertType.UNINTENDED_SILENT_DROP` jika akumulasi turn macet ≥ 10.
  7. **Jadwal Persisten Idempoten & Dokumentasi Worker (`src/services/cron.service.ts`, `docs/FEATURE_INVENTORY.md`)**: Penambahan klaim idempoten persisten di `AdminNotificationLog` untuk `runWeeklyBackup()`, melengkapi `runMorningJobs()`. Inventarisasi Section 8 di `docs/FEATURE_INVENTORY.md` diselaraskan menjadi 23 background workers mandiri (menambahkan Ad Funnel Watchdog dan Turn Recovery Sweep).
- **Verifikasi**: `npm run build` (`tsc`) exit 0; `npm run security:scan -- --all` 0 kebocoran; seluruh 35 test unit di 7 file test (`fase5-ingress-durability.test.ts`, `sheets-sync.service.test.ts`, `backup-integrity.test.ts`, `vaccine-screening-conflict.test.ts`, `tool-execution-authz.test.ts`, `commitment-user-only.test.ts`, `treatment-identity-contract.test.ts`) 100% lulus.

#### 2026-11-08 - Keselamatan Klinis & Kontrak AI: Fase 4 (Tri-State Triage, Single-Source Vaksin, Otorisasi Tool & Active Commitment)

- **Latar Belakang**: Eksekusi Fase 4 (Keselamatan Klinis & Kontrak AI - P0) dari `docs/plans/FIXING_PLAN_AUDIT_2026-11-07.md`. Memperbaiki celah keselamatan medis triase pasca-vaksinasi, inkonsistensi SOP vaksinasi di FAQ tool, kebocoran eksekusi tool di luar izin router, penguncian booking sepihak tanpa komitmen pesan pengguna, pembajakan nama layanan katalog, dan halusinasi SOP medis saat RAG-miss.
- **Perubahan Utama**:
  1. **Tri-State Clinical Triage (`src/v3/agent/pipeline/medical-signal-detector.ts`, `patient-extractor.ts`, `clinical-eligibility.service.ts`)**: Evaluasi penapisan pasca-vaksinasi beralih ke matriks tri-state (`{ safeTime, unsafeHealth, unknown }`). Status `unsafeHealth` (indikasi demam dari kata gejala non-angka via `PatientProfileExtractor.isFeverSuspected`) dan `unsafeTime` (<48 jam) menang atas klaim aman sepihak; `isSafe: true` HANYA diberikan jika waktu cukup (≥48 jam) DAN bebas demam. Booking diblokir deterministik bila `feverSuspected` tanpa konfirmasi penapisan.
  2. **SOP Vaksinasi Satu Sumber Bebas Kontradiksi (`src/v3/tools/clinic-faq.tool.ts`)**: Menghapus seluruh teks kontradiktif "boleh dijadwalkan langsung" pada topik `post_vaccine_rules` dan `triage_screen`; menyatukan seluruh jawaban SOP pasca-vaksinasi ke ketentuan kanonis: wajib tunda minimal 48–72 jam dan anak dalam kondisi sehat bebas demam. `rg "boleh langsung" src/v3` = 0.
  3. **Otorisasi Eksekusi Tool & DSML Anti-Bypass (`src/v3/tools/tool-registry.ts`, `tool-pipeline.ts`, `dsml-tool-salvage.ts`)**: `ToolExecutionContext` dan `executeToolByName` mewajibkan filter `allowedToolNames`. Tool yang dicabut fisiknya oleh `tool-masker` (seperti `save_reservation` saat belum komitmen) diblokir keras bila dicoba dieksekusi via Call 2 generation maupun DSML salvage.
  4. **Active User Commitment Mutlak (`src/v3/agent/pipeline/booking-commit-gate.ts`, `agent-runner.ts`, `tool-schemas.ts`, `src/utils/date-confirmation.ts`)**: Menjadikan `applyUserCommitmentSignal(session, text, llmSignal)` satu-satunya seam mutasi `bookingCommitConfirmed`. Menghapus properti `commitment` dari skema seluruh tool sehingga LLM tidak dapat mengunci jadwal secara sepihak. Menambahkan penanda pertanyaan prosedural (`PROCEDURAL_INQUIRY_TOKENS`: cara booking, bagaimana pesan, syarat booking) agar tidak disalahartikan sebagai komitmen booking.
  5. **Integritas Identitas Treatment & Anti-Hijacking (`src/v3/tools/save-reservation.tool.ts`, `tool-pipeline.ts`, `src/v3/state/cart-manager.ts`)**: `save_reservation` menolak keras (`success: false`) jika `treatmentName` berada di luar `verifiedTreatmentNames` sesi. Parameter katalog `specificTreatmentName` mewajibkan pencocokan seluruh token signifikan non-generik di pesan pengguna. `CartManager.syncCartItems` menyimpan `userConfirmedNames` ke dalam `session.verifiedTreatmentNames`.
  6. **RAG-Miss Refusal & Prompt 4-Section Overlay (`src/v3/tools/search-knowledge-faq.tool.ts`, `prompt-composer.ts`)**: Menghapus izin / fallback "jawab dari pengetahuan umum" saat RAG-miss (`chunks.length === 0`), digantikan refusal sopan ke tim Bidan. Jalur 4-Section DB dijadikan overlay di atas guardrail kode sehingga 21 Aturan Emas tetap utuh dan `tenantId` diteruskan tanpa kebocoran brand lintas tenant.
- **Verifikasi**: `npm run build` (`tsc`) exit 0; `npm run security:scan -- --all` 0 kebocoran; seluruh 57 test pada 13 file test Fase 0 hingga Fase 4 (`vaccine-screening-conflict.test.ts`, `tool-execution-authz.test.ts`, `commitment-user-only.test.ts`, `treatment-identity-contract.test.ts`, `vaccine-sop-flow.test.ts`, `v3/vaccine-safety.test.ts`, `backup-integrity.test.ts`, `backup-restore-drill.test.ts`, `rbac-scope-fail-closed.test.ts`, `fase2-rbac-matrix.test.ts`, `rate-limit-bucket.test.ts`, `fase1-perimeter-hardening.test.ts`, `security-secret-scan-all.test.ts`) 100% lulus.

#### 2026-11-08 - Security & Architecture Hardening: Fase 3 (Backup & Recovery Fail-Closed + AES-256-GCM)

- **Latar Belakang**: Eksekusi Fase 3 (Backup & Recovery - P0) dari `docs/plans/FIXING_PLAN_AUDIT_2026-11-07.md`. Mengamankan siklus hidup pencadangan dan pemulihan database dari risiko kebocoran plaintext ke Google Drive dan status sukses semu (fail-open) saat ekspor tabel gagal.
- **Perubahan Utama**:
  1. **Fail-Closed Backup Dump (`src/services/backup.service.ts`)**: `pg_dump` dan pembacaan tabel database secara programatik (`createProgrammaticDump`) kini menerapkan prinsip fail-closed (menghapus `.catch(() => [])` yang menelan error). Jika salah satu tabel gagal dibaca atau koneksi terputus, pencadangan seketika melempar error dan dibatalkan, mencegah terciptanya file cadangan kosong/parsial.
  2. **Enkripsi Binary AES-256-GCM (`src/utils/encryption.ts`, `src/utils/backup-file.ts`)**: Buffer dump gzip dienkripsi dengan kunci terdedikasi `BACKUP_ENCRYPTION_KEY` menggunakan header magic bytes biner `ENC1` (4 byte magic + 12 byte IV + 16 byte AuthTag + ciphertext). File cadangan di disk maupun di Google Drive terbukti tidak dapat diekstrak langsung tanpa kunci enkripsi.
  3. **Manifest Integritas & Checksum SHA-256 (`src/services/backup.service.ts`)**: Dump database menyertakan manifest standar (`schemaVersion: '2.0'`, `meta.tableCounts`, `meta.format: 'JSON_GZIP_ENCRYPTED_V1'`, dan checksum `meta.sha256`) untuk memvalidasi kelengkapan data.
  4. **Dekripsi Transparan pada Restore & Completeness Guard (`src/services/backup.service.ts`)**: `getBackupFileCounts()` dan `restoreDatabaseFromDump()` mendeteksi header `ENC1` dan mendekripsi buffer secara transparan sebelum dekompresi gzip, tetap kompatibel mundur dengan dump legacy, serta memblokir file korup atau salah kunci.
  5. **Verifikasi Pra-Unggah Google Drive (`src/services/backup.service.ts`)**: Upload ke Google Drive mewajibkan validasi ukuran file > 0 dan verifikasi dekripsi/integritas sebelum pengunggahan dimulai.
  6. **Script Restore Drill Otomatis (`scripts/verify-backup-restore.ts`, `tests/unit/backup-restore-drill.test.ts`)**: Skrip dan automated test uji coba pemulihan mandiri untuk memvalidasi siklus penuh dump terenkripsi, proteksi anti-gunzip langsung, dekripsi, verifikasi manifest, dan pemulihan tabel.
  7. **Alerting Kegagalan Backup di Cron (`src/services/cron.service.ts`, `src/services/alert.service.ts`)**: `runWeeklyBackup()` mencatat status riil `{ success: boolean; error?: string }` dan otomatis mengirimkan alert kritis `AlertType.BACKUP_FAILED` bila terjadi kegagalan pencadangan atau upload.
- **Verifikasi**: `npm run build` (`tsc`) exit 0; `npm run security:scan -- --all` 0 kebocoran; seluruh 49 test untuk Fase 1, Fase 2, dan Fase 3 (`backup.test.ts`, `backup-integrity.test.ts`, `backup-restore-drill.test.ts`, `fase1-perimeter-hardening.test.ts`, `rbac-scope-fail-closed.test.ts`, `settings-tenant-scope.test.ts`, `fase2-rbac-matrix.test.ts`) 100% lulus.

#### 2026-11-08 - Security & Architecture Hardening: Fase 1 (Perimeter & Kredensial) & Fase 2 (RBAC Allow-List & Isolasi Tenant)

- **Latar Belakang**: Eksekusi rencana perbaikan menyeluruh audit sistem `docs/plans/FIXING_PLAN_AUDIT_2026-11-07.md`. Memperkuat fondasi perimeter kredensial, proteksi akses, mitigasi brute-force, penegakan model otorisasi fail-closed, dan penguncian isolasi multi-tenant di seluruh endpoint admin dan webhook.
- **Fase 1 (Perimeter & Kredensial)**:
  1. **Isolasi Kunci Enkripsi (`src/utils/encryption.ts`)**: Fungsi `getBackupEncryptionKey()`, `encryptWithKey()`, `decryptWithKey()`. Dekripsi kompatibel mundur dengan derivasi kunci fallback; fail-closed di produksi bila kunci mandiri tidak didefinisikan.
  2. **Skrip Re-enkripsi Rahasia (`scripts/reencrypt-tenant-secrets.ts`)**: Skrip migrasi idempoten untuk memigrasikan secret tersimpan (`waba_access_token`, `meta_capi_access_token`, `telegram_bot_token`) ke kunci enkripsi mandiri sebelum rotasi API key.
  3. **Secret Scanner Menyeluruh (`scripts/scan-secrets.ts`)**: Penambahan mode `--all` dan script `npm run security:scan` untuk memindai 1.962 file tracked di repository tanpa ada kebocoran rahasia.
  4. **Proteksi Jaringan & Rate Limit (`src/app.ts`)**: Parsing CIDR aman `trustProxyConfig` (`TRUST_PROXY_CIDRS`), validasi exact IP/hostname pada SSE allow-list, dan validasi header `x-api-key` sebelum mengalokasikan memori bucket rate limiter guna mencegah exhaustion attack.
  5. **Mekanisme Account Lockout (`src/services/account-lockout.service.ts`)**: Penguncian akun staf & admin otomatis selama 15 menit setelah 5x percobaan password salah berturut-turut (HTTP 423 `ACCOUNT_LOCKED`).
  6. **Guard Super-Admin WhatsApp Provider (`src/routes/admin.route.ts`, `waba.subroute.ts`)**: Pembatasan ketat seluruh endpoint `/api/admin/whatsapp-provider/*` dan `/api/admin/waba-templates/*` hanya untuk Super Admin dengan pencatatan audit log terperinci.
- **Fase 2 (RBAC Allow-List & Isolasi Tenant)**:
  1. **Model RBAC Fail-Closed (`src/services/role-scope.service.ts`)**: Role tanpa entri izin di tabel `role_api_scopes` otomatis ditolak (`allowed: false`). Akses penuh hanya diizinkan untuk super-admin via bypass eksplisit.
  2. **Seed Scope Sistem (`prisma/migrations/20261108000000_seed_system_role_scopes`)**: Migrasi idempoten untuk seeding scope minimal role sistem `admin_cs`, `spv_cs`, dan `therapist`.
  3. **Anti-Wildcard Role Management (`src/routes/admin/roles.subroute.ts`)**: Menolak konfigurasi wildcard `*` pada pembuatan atau pembaruan role kustom non-super-admin (HTTP 400), serta validasi format path.
  4. **Penghapusan Hardcoded Tenant di Settings (`src/routes/admin/settings.subroute.ts`)**: Mengganti seluruh mutasi `DEFAULT_TENANT_ID` pada handler delivery tiers, few-shots, katalog layanan, persona, AI models, CAPI config, AI rollout scope, purchase moderation, telegram pairing, dan daily report dengan tenant sesi pemanggil (`(request as any).tenantId`).
  5. **Isolasi Tenant Sesi Staf (`src/routes/admin.route.ts`)**: Body request yang mencoba menyuntikkan `tenantId: 'tenant-b'` saat login sebagai staf `tenant-a` otomatis di-override secara deterministik menjadi tenant sesi staf.
  6. **Proteksi BOLA Knowledge Base (`src/routes/admin/knowledge.subroute.ts`)**: Seluruh mutasi chunk, resolusi FAQ, import dokumen, dan delete chunk dibatasi ketat ke tenant sesi pemanggil; percobaan akses lintas-tenant mengembalikan 404 Not Found.
  7. **Tenant-Aware Webhook Label Sync (`src/routes/webhook.route.ts`, `src/services/customer.service.ts`, `src/integrations/waha/client.ts`)**: Menjadikan `tenantId` parameter wajib pada `customerService.setLabelFlags` dan meneruskan `resolvedTenantId` dari webhook WAHA dan `WahaClient` sehingga label tidak mencemari tenant lain.
- **Verifikasi**: `npm run build` (`tsc`) exit 0 tanpa error; `npm run security:scan -- --all` 0 kebocoran; seluruh 33 test unit dan integrasi Fase 1 dan Fase 2 (termasuk 17 test pada `fase2-rbac-matrix.test.ts`) 100% lulus.

#### 2026-11-06 - Refactor & Polish: 7 Perbaikan Desktop UI, Follow-Up Queue & Operasional Admin Dashboard

- **Latar Belakang**: Permintaan pengguna untuk merapikan pengalaman desktop dan memperbaiki bug operasional pada Admin Dashboard (`packages/admin-dashboard`), meliputi redundansi logo, sidebar collapsible, alur logout lambat, konsolidasi tab greetings CTWA, reklasifikasi pengaturan, filter follow-up queue, dan penanganan jadwal di Treatment Hari Ini.
- **Perubahan Utama**:
  1. **Layout & Header**: Logo di header disembunyikan pada desktop (`flex md:hidden`) dan digantikan tombol toggle sidebar (`hidden md:flex`). Menambahkan state `desktopCollapsed` (`w-20` / `pl-20`) dengan icon-only dan tooltip untuk memaksimalkan area kerja desktop.
  2. **Single-Click Logout**: Menambahkan timeout 1.500 ms pada pembatalan Web Push (`pushNotification.ts`) untuk mencegah hang saat service worker belum siap; menambahkan feedback visual seketika (spinner & tombol dinonaktifkan) pada tombol Keluar di `Layout.tsx` dan langsung navigasi tanpa jeda.
  3. **Konsolidasi CTA & Greeting Catchers**: Menambahkan sistem tab di `/admin/customer-service`: Tab 1 (Generator & Format CTA WA) dan Tab 2 (Greeting Catchers CTWA). Menambahkan migrasi RBAC `20261106000000_allow_ctwa_catchers_for_advertiser` agar role advertiser memiliki akses penuh ke `/api/admin/ctwa-catchers`.
  4. **Reklasifikasi Operational Settings**: Memindahkan panel Broadcast & Quiet Hours ke rumpun Marketing (`META_MARKETING`), mengekstrak Retensi Media Live Chat ke komponen mandiri `MediaRetentionPanel` di `APP_OPS`, dan mengalihkan `subTab=cs` langsung ke `/admin/customer-service`.
  5. **Filter Follow-Up Queue**: Mengekstrak fungsi murni `buildScheduledAtRange()` di `follow-up.service.ts` dengan kalkulasi WIB tepat untuk `this_week` (mulai Senin 00:00 WIB) dan `this_month` (mulai tanggal 1 00:00 WIB). Menambahkan unit test adversarial (`tests/unit/follow-up-date-range.test.ts`). Di UI, menambahkan auto-switch ke `dateFilter='all'` saat status riwayat dipilih, debounce input pencarian 400 ms, dan tombol Reset Filter satu klik.
  6. **Treatment Hari Ini & Peta**: Mengubah default filter terapis menjadi `all` untuk akun supervisor/admin; memisahkan status DB `completed` dari jadwal yang jam kunjungannya telah lewat (`isOverdue`), sehingga jadwal yang sedang berjalan atau molor tetap tampil di tab "Akan Datang" dengan badge kuning "Jam Terlewat"; memperbarui modal peta (`FleetMapModal` dan `DispatchMapModal`) dengan banner status GPS bidan, tombol buka Google Maps, dan tombol salin koordinat.
- **Verifikasi**: `npm run build` root (Fastify) dan dashboard (Vite) exit 0; unit test `follow-up-date-range.test.ts` (8 test) 100% lulus.

#### 2026-11-06 - Kebijakan: Lint Shareloc pada Balasan Cepat (Quick Chat) Dicabut

- **Latar Belakang**: Admin tidak bisa menyimpan template Balasan Cepat yang menyebut "shareloct" (mis. *"…atau alamat lengkapnya? Atau mungkin bisa shareloct bund…"*). Gerbang `validateQuickReplyContent()` menolak semua kategori selain `Pasca Booking`, sementara dropdown dashboard tidak menyediakan kategori itu. Template Quick Reply adalah alat bantu **manusia (CS/Bidan)**, bukan output AI.
- **Keputusan Produk**: Lint shareloc pada penyimpanan Quick Reply **dicabut** dari `POST/PUT /api/admin/quick-replies`. Quick Reply tidak pernah disuntikkan ke prompt LLM (tidak ada pembacaan `quickReply` di `src/v3/`), sehingga tidak ada jalur kebocoran ke balasan bot.
- **Perubahan**:
  1. `src/routes/admin/quick-replies.subroute.ts` — hapus `validateQuickReplyContent()` beserta pemanggilan di POST (baris ~454) dan PUT (baris ~598) serta import yang tidak terpakai.
  2. `src/domain/shareloc-solicitation.ts` + guardrail output AI (`guardrail-pipeline.ts` blok 7f) **tetap utuh** — Aturan Emas 21 tetap berlaku untuk balasan BOT.
  3. `tests/unit/quick-reply-shareloc-lint.test.ts` dihapus; regresi baru di `tests/integration/quick-replies-media.test.ts` memastikan template shareloc tersimpan (termasuk typo `sharelock`/`shareloct`) dan validasi lain (isi kosong, shortcut invalid) tetap menolak 400.
- **Verifikasi**: `npm run build` exit 0; 5 suite terkait **56 test hijau** (`quick-replies`, `quick-replies-media`, `shareloc-solicitation`, `shareloc-solicitation-audit`, `persona-shareloc-anti-solicitation`). Deploy produksi belum dieksekusi.

#### 2026-11-06 - Audit Live Chat Fase 0–5: Ghost Error, Integritas Data, Isolasi Tenant & UX Mobile (#316)

- **Latar Belakang**: Audit 5 dimensi pada Live Chat (backend + `LiveChatMonitor.tsx` 7.900 baris + mobile) menemukan ghost error, pesan dobel, invoice fiktif, riwayat bolong, badge unread drift, kebocoran media lintas tenant, dan navigasi back yang rusak.
- **Perbaikan Utama**:
  1. **Pesan & error**: kegagalan pencatatan DB pasca-terkirim tidak lagi 500; `MESSAGE_SENT_NOT_PERSISTED`/`NO_ACTIVE_RESERVATION_TODAY` ditampilkan; gagal kirim tidak meninggalkan ghost bubble; error `{code,message}` tidak lagi `[object Object]`.
  2. **Uang**: invoice dari chat diblokir bila jadwal/layanan/jarak/ongkir tidak lengkap — fallback 3,0 km / ongkir 0 / "Pijat Ceria" dihapus (`utils/invoiceReadiness.ts`).
  3. **Data**: cursor paginasi komposit `created_at|id`; ghost read ditutup (`degraded` + tidak menyiarkan unread palsu); badge unread direkonsiliasi dari DB; filter/pencarian tidak ter-reset SSE; navigasi back satu entri + konsumsi entri modal.
  4. **Tenant**: seluruh mutasi conversation/message memakai `tenant_id` di WHERE; media inbound memvalidasi tenant sesi staff + `Cache-Control: private` + guard traversal; sync history memakai session WAHA per tenant + run-token; humanizer/typing per tenant.
  5. **UX mobile**: modal/sheet `dvh`, tap target diperbesar, paste gambar, hover tidak menempel, kontras dark, `theme-color` per skema, toggle AI di menu Tools thread.
  6. **Kualitas**: 50 test baru/regresi (cursor, ghost read, invoice readiness, tenant isolation, media, sync session, dedupe, quick-reply, navigasi); mock LLM "hijau palsu" diperbaiki.
- **Verifikasi**: `npm run build` backend & dashboard exit 0; full suite **6.590 lulus / 2 gagal pre-existing** (#287); detail di `docs/KNOWN_ISSUES.md` #316.
- **Sisa**: uji perangkat fisik & deploy staging/produksi (2-step verification karena menyentuh area WAHA).

#### 2026-11-06 - Fix: Badge & Teks "Butuh Shareloc" pada Pelanggan Terverifikasi (Audit #315)

- **Latar Belakang**: Tiga percakapan produksi menunjukkan teks/badge "butuh shareloc" masih muncul meski pelanggan sudah memberi alamat lengkap, diverifikasi staf, atau berulang kali dikunjungi. Audit menemukan empat lapis penyebab: badge hanya menerima `gps_pin`, sumber lokasi split-brain, prompt AI menyuruh shareloc, dan template DB/hardcode masih mengajak shareloc.
- **Perubahan Utama**:
  1. `src/domain/location-adequacy.ts` — sumber kebenaran tunggal: `gps_pin` > `manual_staff` pada titik sama (toleransi 150 m) > bukti lapangan (foto rumah + riwayat kunjungan + alamat lengkap) > `estimated_area`; `share_location_sent` tanpa koordinat valid tidak lagi dianggap presisi.
  2. `live-chat.service.ts` + `conversation.service.ts` — payload list/detail/SSE membawa `effectiveLocationSource`, `locationAdequacy`, `sharelocNeeded` (kolom `location_source` tetap untuk kompatibilitas).
  3. `sharelocCardStatus.ts` — badge memakai kontrak server dan menganggap `manual_staff` memadai; tidak lagi membaca kolom basi.
  4. `goal-tracker.ts` — provenance lokasi memakai resolver kanonik; status ESTIMASI **tidak lagi** memerintahkan "minta shareloc" di prompt.
  5. `src/domain/shareloc-solicitation.ts` + guardrail + lint Quick Reply — satu pola deteksi; template kategori selain **Pasca Booking** ditolak bila mengajak shareloc.
  6. `PATCH /api/admin/live-chat/conversations/:id/shareloc-requested` — cooldown 6 jam saat staf meminta titik presisi.
  7. `GET /api/staff/quick-replies` + `StaffToday`/`LiveChatMonitor` — draf shareloc diambil dari DB, bukan hardcode.
  8. Label form/invoice menjadi "Alamat Lengkap & Patokan" (parser lama tetap menerima "Alamat & Shareloc").
- **Data produksi**: `shareloct` → `shareloc` (kategori Pasca Booking, isi konteks persiapan treatment), `kelurahan` tanpa ajakan shareloc, `reservasi`/`format_reservasi` memakai label baru.
- **Verifikasi**: test baru `location-adequacy`, `conversation-location-adequacy`, `shareloc-solicitation`, `quick-reply-shareloc-lint`, `shareloc-solicitation-audit`; `npm run build` backend & dashboard exit 0; suite terkait 164 test hijau. Deploy produksi belum dieksekusi.


#### 2026-11-06 - Hardening: Reservasi & State Machine FSM (A-001–A-015, P1–P10)

- **Latar Belakang**: Audit menyeluruh modul reservasi menemukan 15 celah (A-001–A-015), lalu 10 celah lanjutan saat verifikasi (P1–P10): bypass FSM, cron hold tidak konsisten, series melewati seam inti, restore arsip kehilangan data, advisory lock fail-open, invoice memakai alamat profil, dan anaphora treatment dari pesan asisten.
- **Perubahan Utama**:
  1. `src/services/reservation-status.service.ts` — seam kanonis `assertTransition()` / `applyTransition()` dengan dukungan handle transaksi (`db`), guard prematur, dan `STAFF_REQUIRED`; `allowIllegal` dicabut.
  2. `reservation-dispatch.route.ts` — semua jalur status (complete, bulk, confirm, release hold, soft-cancel, PATCH edit) memakai seam; transisi ilegal → 409 `ILLEGAL_TRANSITION`, bukan 404.
  3. `cron.service.ts` — hold sweep memakai `ACTIVE_HOLD_WINDOW_MS` (2 jam), bukan tengah malam; hook LTV + follow-up dijalankan.
  4. `reservation-core.service.ts` — `ACTIVE_STATUSES` memakai domain (`pending` ikut; `in_progress` dihapus); advisory lock fail-closed di production + log `ADVISORY_LOCK_FALLBACK`.
  5. `reservation-series.service.ts` — create/pause/resume/cancel atomik dalam satu transaksi ber-advisory-lock; cek bentrok staf + customer; alamat + `reservationItem` ditautkan; error item tidak lagi ditelan.
  6. `reservation-archive.service.ts` — snapshot `schemaVersion: 2` (34 field + follow-up), restore me-relink/memulihkan follow-up, default `purchase_review_status` aman untuk arsip v1.
  7. `staff-reservation.service.ts` — `recordPayment` memakai `canTransition` + guard prematur; booking H+7/hold tercatat lunas tanpa completed prematur.
  8. `paymentInvoiceFormatter.ts` — invoice memakai seam `resolveReservationAddress()` (kartu-first).
  9. `tool-masker.ts` — anaphora treatment hanya dari pesan asisten terakhir dan tepat satu layanan.
  10. `POST /api/admin/reservation` + quick-hold menerima `requestId`; dashboard mengirim `submitRequestIdRef`.
  11. `chatScheduleExtractor.ts` — `isValidTreatmentLabel()` memecah multi-treatment per pemisah sebelum validasi (audit #301).
- **Bukti & Verifikasi**:
  - Test baru: `reservation-status-transition`, `reservation-status-service`, `expired-hold-sweep-window`, `reservation-series-core-gates`, `reservation-archive-restore-v2`, `advisory-lock-fail-closed`, `payment-invoice-address-card`.
  - `npm run build` backend & dashboard exit 0; 11 suite reservasi terkait lulus.
  - `scripts/audit/reservation-lock-probe.ts` + `npm run audit:reservation-lock` untuk probe serialisasi lock di staging (default dry-run).
  - Baseline diff: 0 regresi logika baru; kegagalan deterministik turun 11 → 2 setelah perbaikan parser multi-treatment, penghapusan fallback katalog, perbaikan harga add-on, SOP vaksin, dan eskalasi trauma/darurat. Satu test `staff-auth-and-reservation` flaky di bawah beban suite penuh (lulus saat diisolasi).
  - **Keputusan bisnis/klinis 2026-11-06:** fallback katalog dashboard dihapus (API/DB satu-satunya sumber); vaksin **boleh langsung, disarankan tunda 48–72 jam**; trauma/darurat **wajib eskalasi manusia**.
  - Detail: `docs/audit/2026-11-06/LAPORAN_AUDIT_RESERVASI.md`, `docs/plans/FIXING_PLAN_RESERVASI_2026-11-06.md`, `docs/KNOWN_ISSUES.md` #314 & #301.

#### 2026-11-06 - Fix: Detail Reservasi Menampilkan Alamat Kartu Terpilih (Bukan Rumah Utama)

- **Latar Belakang & Masalah**:
  - Lanjutan insiden Bunda Briella (`6283856165785`): reservasi sudah tertaut ke kartu **"Rumah Gunung Anyar"**, tetapi **Detail Reservasi** tetap menampilkan `Karangpoh, Tandes, Surabaya`, jarak `19,8 km`, dan ongkir profil rumah utama. Admin menyimpulkan perbaikan alamat sebelumnya "tidak bekerja" padahal datanya sudah benar.
- **Akar Masalah (multi-layer)**:
  1. **Baca (UI):** `ReservationDetailModal` membaca `customer.kelurahan/kecamatan/kota`, `customer.distance_km`, dan `customer.ongkir` langsung dari **profil induk**, bukan dari `customer_address` yang tertaut ke reservasi. Tidak ada proyeksi alamat efektif per-jadwal.
  2. **Payload:** `GET /api/admin/reservations` (kedua cabang query: cache & non-cache) tidak menyertakan `customer_address`, sehingga objek kartu tidak pernah sampai ke UI.
  3. **Gerbang hidrasi:** gate `hasLinkedCard` hanya memeriksa `customer_address_id` (yang selalu ada di payload list) → detail menganggap data sudah lengkap dan **tidak pernah** memanggil fetch detail kanonik yang membawa kartu.
  4. **Tulis (PATCH):** saat admin memilih kartu eksplisit, route tetap menulis `Customer.ongkir`, `kelurahan/kecamatan/kota`, dan `preferences.address` dari kartu pilihan → lahir **data hibrida** (jalan rumah kedua + wilayah rumah utama) yang membuat tampilan berikutnya tidak konsisten.
- **Perubahan Utama**:
  1. `packages/admin-dashboard/src/utils/reservationAddress.ts`:
     - Seam baru `resolveReservationRegion()`, `resolveReservationAddress()` (jalan, wilayah, jarak, ongkir, lat/lng, label & status primary kartu, `source`).
     - `resolveStreetAddress()`, `formatReservationArea()`, `formatReservationKelurahan()` kini **kartu-first** (kalender Bulanan/Mingguan/Harian ikut benar).
  2. `src/utils/reservation-address.ts`: paritas `resolveStreetAddress()` backend (kartu → raw_text → preferences) untuk seam yang sama.
  3. `src/routes/admin/reservation-crud.route.ts`: `customer_address: true` pada **kedua** cabang `findMany` daftar reservasi.
  4. `packages/admin-dashboard/src/components/modals/ReservationDetailModal.tsx`:
     - `hasLinkedCard` hanya lolos bila **objek kartu** ikut terkirim → fetch detail kanonik berjalan saat hanya ID yang tersedia.
     - Seluruh blok lokasi/jarak/ongkir memakai `resolvedAddress` (satu sumber), termasuk aksi edit lokasi & lihat bukti memakai `displayReservation` (bukan prop basi).
     - Badge kehamilan & daftar anak tidak lagi membaca prop `reservation` yang usang.
  5. `packages/admin-dashboard/src/components/calendar/CreateReservationModal.tsx`: prefill alamat mode edit memprioritaskan kartu tertaut.
  6. `src/routes/admin/reservation-dispatch.route.ts`: `hasExplicitCardSelection` — pilihan kartu eksplisit tidak lagi menulis `Customer.ongkir`, wilayah root, maupun `preferences.address/landmark` (kartu adalah otoritas per-jadwal; profil hanya berubah lewat jalur profil/alamat).
- **Bukti & Verifikasi**:
  - Test baru/revisi: `tests/unit/reservation-address-seam.test.ts` (11 — kartu menang atas raw_text/preferences, proyeksi wilayah+jarak+ongkir, fallback profil, paritas kalender) dan `tests/unit/reservation-address-card-selection.test.ts` (kartu eksplisit tidak menyentuh profil induk).
  - Suite terkait lulus: `reservation-address-seam`, `reservation-address-card-selection`, `admin-create-reservation`, `admin-update-reservation-safe-address` (41 test).
  - `npm run build` backend + dashboard exit 0.
  - Gate regresi suite penuh: **11 gagal / 6 file** (6441 lulus) — dibuktikan **pre-existing** via revert-and-rerun: `git stash` → suite di HEAD murni = **11 gagal / 6 file identik** (`chat-schedule-extractor`, `hybrid-reservation-parser`, `catalog-seed-drift`, `adversarial-reservation-resilience`, `v3-conversation-matrix`, `v3/agent-runner`).
- **Catatan**: profil root Bunda Briella (Tandes) sengaja **tidak** diubah — tampilan sudah membaca kartu, sehingga data historis boleh tetap apa adanya.
- **Deploy live (2026-11-06 07:39 WIB)**: `app` + `worker` di-rebuild, WAHA tidak disentuh, tanpa migrasi tertunda. Verifikasi: `/health` OK, `/ready` READY (DB CONNECTED, WAHA WORKING), `GET /api/admin/reservations?startDate=2026-11-06` mengembalikan `customer_address` = `Rumah Gunung Anyar` / `Gunung Anyar Lor` / `Gunung Anyar` / `5.2 km` / `ongkir 15000`.

#### 2026-11-06 - Deploy: Aktivasi Ad Funnel Watchdog di Produksi + Backtest 14 Hari

- **Yang dijalankan:** deploy produksi pertama memakai runbook baru 6 langkah (`build app worker` → `migrate deploy` one-shot → `up -d --no-deps app worker`), lalu seed tenant `default-tenant` (`settings.adWatchdog.enabled=true`) dan aktivasi `.env` server (`ENABLE_AD_WATCHDOG_CRON=true`, `AD_WATCHDOG_INTERVAL_MINUTES=30`, backup `.env` dibuat lebih dulu).
- **Verifikasi:** `/health` OK; `/ready` READY (DB CONNECTED, WAHA WORKING); `worker` running `RestartCount=0`; log `🎯 Ad Funnel Watchdog cron started (every 30m, staggered)`; `settings.adWatchdog` terkonfirmasi di DB. WAHA tidak disentuh.
- **Backtest produksi 14 hari (read-only):** 12 hari OK, 2 hari ALERT (`LOW_CTR` pada 2026-10-28 & 2026-10-29) — alert rate terukur **14,3%**, bukan klaim "0% false alarm". Hari insiden 6 November tidak memicu alert (konsisten dengan diagnosis drop-off WhatsApp).
- **Temuan baru:** pada 28–29 Oktober views di atas ambang tetapi klik CTA tercatat 0–1 sementara chat masuk tetap normal (20–22 pelanggan) → indikasi kegagalan pencatatan klik, bukan CTR riil. Watchdog masih melabelinya `LOW_CTR` karena `INSTRUMENTATION_SUSPECT` mensyaratkan ≥3 klik. Dicatat sebagai `docs/KNOWN_ISSUES.md` **#318** (OPEN, usulan `CLICK_TRACKING_SUSPECT` menunggu persetujuan).
- **Dokumentasi:** bukti lengkap di `docs/plans/EVIDENCE_AD_FUNNEL_2026-11-06.md` §3.

#### 2026-11-06 - Fix: Runbook Deploy Selalu Me-rebuild `worker` & Migrasi Sebelum Recreate

- **Latar Belakang & Masalah** (KNOWN_ISSUES #310): `scripts/deploy-prod.sh` hanya mem-build `app` dan menjalankan migrasi **setelah** app baru menyala. Karena `docker-compose.yml` menyetel `SEPARATE_WORKER=true`, seluruh cron/sweep hanya berjalan di container `worker` — sehingga setiap cron baru (termasuk Ad Watchdog) tidak akan pernah jalan bila deploy lewat runbook ini. Urutan lama juga membuka jendela error kolom-baru pada boot.
- **Perubahan Utama** (`scripts/deploy-prod.sh`, 5 → 6 langkah):
  1. `[2/6] docker compose build app worker` — image `worker` selalu ikut di-build.
  2. `[3/6] docker compose run --rm app npx prisma migrate deploy` — migrasi di container sekali pakai, `app` lama tetap melayani; log migrate ditangkap `mktemp` (tidak lagi menjalankan migrate dua kali untuk grep fallback `relation "children" already exists`).
  3. `[4/6] docker compose up -d --no-deps app worker` — recreate bersamaan setelah skema siap, dengan gate gagal-keras bila `worker` tidak RUNNING.
  4. `[5/6]` drift check, `[6/6]` health check + tail log `worker` untuk deteksi crash-loop.
- **Bukti & Verifikasi:** `bash -n scripts/deploy-prod.sh` → sintaks OK. Tidak ada perubahan kode runtime, tidak ada dependency atau migrasi baru.
- **Catatan:** efektivitas urutan baru baru terverifikasi saat deploy server berikutnya. Fitur Ad Watchdog sendiri **masih belum aktif** (`Tenant.settings.adWatchdog.enabled=false`, `ENABLE_AD_WATCHDOG_CRON` belum diset di server).

#### 2026-11-06 - Fitur: Funnel & Ad Delivery Watchdog (Deteksi Anomali Iklan & Pelacakan LPWA)

- **Latar Belakang & Masalah**:
  - Pertanyaan operasional: iklan Meta aktif berjalan namun tidak ada lead yang masuk. Perlu kroscek sistem internal klinik sebelum mengecek Meta Ads.
  - Audit empiris 14 hari membuktikan: drop-off terjadi di sisi pengguna antara membuka `wa.me` dan menekan kirim (p95 jeda kirim 2.8 menit, 97.2% chat tiba dalam < 5 menit). Sinyal anomali corong membutuhkan pemantauan otomatis (watchdog) tanpa menimbulkan alarm palsu (*false alarm*).
- **Perubahan Utama**:
  1. `src/services/ad-funnel-metrics.service.ts`:
     - Seam kanonis tunggal untuk menghitung metrik corong berbayar (`computeFunnelMetrics` & `computeBaselineWindow`).
     - Metrik terstandarisasi: `paidViews`, `uniquePaidClicks`, `ctr`, `paidMatchedLeads`, `paidAgedClicks` (>20m grace), dan `inboundChats` nyata (non-sandbox, non-internal).
     - Menjaga paritas 100% dengan `meta-performance-analytics.service.ts` tanpa mengubah output dashboard eksisting.
  2. `src/services/ad-watchdog.service.ts`:
     - Detektor anomali fungsi murni (`evaluate`, `listSignals`, `diagnose`, `formatMessage`).
     - 4 sinyal presedensi ketat: `INSTRUMENTATION_SUSPECT` (chat ada, klik ada, matched nol -> prioritas tertinggi, jangan matikan iklan) > `TOTAL_SILENCE` (klik ada, chat nol) > `LOW_TRAFFIC` (views <= 50% baseline 7 hari jam-sama) > `LOW_CTR` (CTR < 4%).
     - Gate jam operasional WIB (08:00 - 21:00 WIB), ambang dinamis via Zod schema.
     - Cooldown 180 menit dan idempotency record via `AdminNotificationLog` dengan penanganan P2002 collision.
  3. `src/services/alert.service.ts`:
     - Penambahan `AD_FUNNEL_ANOMALY` pada enum `AlertType` dengan dukungan `rawMessage: true` dan per-tenant Telegram topic.
  4. `src/lifecycle/background-crons.ts`:
     - Registrasi background cron `adWatchdog` dengan env flag `ENABLE_AD_WATCHDOG_CRON` (default OFF) dan interval `AD_WATCHDOG_INTERVAL_MINUTES || '30'` menggunakan jitter staggered.
  5. `src/scripts/seed-ad-watchdog-settings.ts` & `src/scripts/ad-watchdog-backtest.ts`:
     - CLI seed konfigurasi per-tenant `Tenant.settings.adWatchdog` (idempoten, dry-run default).
     - CLI backtest 14 hari untuk validasi historis dan audit false positive.
  6. Dokumentasi:
     - `docs/METRIC_DEFINITIONS.md` §7: Rumus matematis dan filter kanonis.
     - `docs/FEATURE_INVENTORY.md` §7: Pencatatan modul dan cron.
     - `docs/KNOWN_ISSUES.md` #317: Batasan desain untuk kampanye LPWA vs native CTWA.
- **Bukti & Verifikasi**:
  - Unit tests baru: `tests/unit/ad-funnel-metrics.test.ts`, `tests/unit/ad-funnel-parity.test.ts`, `tests/unit/ad-watchdog-config.test.ts`, `tests/unit/ad-watchdog-detectors.test.ts`, `tests/unit/ad-watchdog-cooldown.test.ts`, `tests/unit/ad-watchdog-db-offline.test.ts` (34 test lulus 100%).
  - `npm run build` (tsc) exit code 0.

#### 2026-11-05 - Fix: Pemilih Alamat di Edit Reservasi Selalu Muncul & Edit Lokasi Tidak Lagi Menimpa Rumah Utama

- **Latar Belakang & Masalah**:
  - Laporan lanjutan Bunda Briella (`6283856165785`): saat menekan **"Edit Reservasi"**, daftar kartu alamat tidak bisa dipilih sehingga ia menyimpulkan reservasi harus dihapus lalu dibuat ulang.
  - Empat akar masalah ditemukan (bukan sekadar tampilan):
    1. **Payload ramping**: `ReservationDetailModal` melewati fetch detail bila `customer.phone` dan `distance_km` ada; `CreateReservationModal` juga melewati hidrasi bila customer punya lokasi/anak/raw_text. Payload LiveChat/list bisa lolos kedua gate **tanpa** `preferences.saved_addresses` → pemilih alamat kosong.
    2. **Mode kartu tidak ada di form lokasi**: modal "Edit Panduan Lokasi & Foto Rumah" hanya punya teks alamat read-only dan menyimpan ke `PUT /customers/:id/location` (profil **root**), sehingga titik GPS rumah kedua menimpa koordinat rumah utama.
    3. **Tanpa validasi kepemilikan kartu**: `PATCH /api/admin/reservation/:id` menerima `customerAddressId` apa pun (termasuk kartu customer lain) dan **tidak menyelaraskan `delivery_fee`** dengan ongkir kartu terpilih.
    4. **Tombol pensil** di blok lokasi membuka modal foto/lokasi yang tidak punya pemilih kartu sama sekali.
- **Perubahan Utama**:
  1. `packages/admin-dashboard/src/components/calendar/CreateReservationModal.tsx`:
     - State `authoritativeAddresses` + hidrasi `GET /api/admin/customers/:id/addresses` saat payload tidak membawa kartu; daftar direset saat customer berganti (anti salah-orang).
     - Gate `needsFullFetch` kini menilai **kelengkapan buku alamat**, bukan hanya teks lokasi/anak.
  2. `packages/admin-dashboard/src/components/modals/ReservationDetailModal.tsx`:
     - Hidrasi detail kanonik bila buku alamat / kartu tertaut / jarak belum lengkap (heuristik `phone + distance_km` dihapus).
     - Tombol pensil pada blok lokasi kini membuka **`AddressBookDrawer`** (pilih/edit kartu, patokan, koordinat, primary) dan menyegarkan detail reservasi via `refreshCanonicalDetail`.
  3. `packages/admin-dashboard/src/pages/tenant/Reservations.tsx`:
     - Modal panduan lokasi memakai kartu tertaut (`customer_address_id`): landmark/GPS diinisialisasi dari kartu, dan `customerAddressId` dikirim saat menyimpan.
  4. `src/routes/admin/customers.subroute.ts`:
     - `PUT /customers/:id/location` menerima `customerAddressId` → menulis landmark/GPS ke **kartu** (profil root tidak disentuh), memakai baseline jarak kartu untuk guard 25 km, watermark memakai wilayah kartu.
     - Relink jadwal aktif diekstrak ke `relinkActiveReservationsForCard()` (dipakai PUT kartu & PUT lokasi mode kartu).
  5. `src/routes/admin/reservation-dispatch.route.ts`:
     - `customerAddressId` divalidasi terhadap buku alamat customer (tenant-scoped); kartu asing → `400 CUSTOMER_ADDRESS_NOT_FOUND`.
     - `delivery_fee` reservasi diselaraskan dengan `ongkir` kartu terpilih (sebelumnya hanya jalur RC-1 yang melakukannya).
- **Bukti & Verifikasi**:
  - Test baru `tests/unit/reservation-address-card-selection.test.ts` (5 kasus adversarial): kartu terpilih menang + ongkir ikut kartu, kartu asing ditolak tanpa penulisan, `null` = detach (RC-1 tidak jalan), mode kartu pada `/location` tidak menyentuh root, kartu hantu → 404.
  - Suite terkait (alamat, create-reservation RC-1, staff assignment, security, quick hold, detail payment): **8 file / 8 lulus**.
  - `npm run build` (backend + dashboard) exit 0.
  - Gate regresi suite penuh: 11 kegagalan baseline tetap sama + **1 flake timeout** `tests/integration/copilot-tenant-gate.test.ts` (lulus saat dijalankan sendiri; murni beban paralel, bukan regresi).

#### 2026-11-05 - Fix: Buku Alamat Satu Sumber Kebenaran & Alamat Kedua Tidak Lagi "Hilang"/Salah Wilayah

- **Latar Belakang & Masalah**:
  - Insiden pelanggan `6283856165785` (Bunda Briella): customer menyebut rumah kedua **"Gunung anyar lor no 94"**, tetapi kartu `customer_addresses` yang lahir dari alur edit reservasi justru mewarisi wilayah kartu lama (`Karangpoh/Tandes/Surabaya`) dan **tidak muncul** di `preferences.saved_addresses`. Akibatnya admin/AI hanya melihat satu alamat, dan reservasi 2026-11-06 tertaut ke kartu **Rumah Tandes** (bukan Gunung Anyar).
  - Tiga akar masalah lintas lapisan:
    1. **Tulis (RC-1, `reservation-dispatch.route.ts`)**: kandidat alamat baru selalu mewarisi `kelurahan/kecamatan/kota` dari kartu reservasi lama atau profil root; lalu seluruh objek `preferences` ditulis ulang dari snapshot awal request sehingga `saved_addresses` yang baru dibuat hilang (lost update).
    2. **Resolusi kartu (`reservation-core.service.ts`)**: `resolveCustomerAddressId` hanya mencocokkan via `addressesMatch`; kandidat tanpa koordinat lalu **meminjam koordinat root** milik rumah Tandes, sehingga kandidat Gunung Anyar "ditarik" ke kartu primary yang salah.
    3. **Baca (`customer.service.ts`)**: `getSavedAddresses` hanya membaca `preferences.saved_addresses`, padahal tabel `customer_addresses` adalah sumber operasional reservasi/staf. Kartu yang hanya ada di tabel menjadi tidak terlihat.
- **Perubahan Utama**:
  1. `src/domain/customer-address.ts`:
     - `normalizeAddressText()` — normalisasi teks alamat untuk **identitas rumah** (tanda baca/spasi), bukan gerbang intent.
     - `reconcileAddressLists()` — penggabungan murni kanonis ∪ cache: kanonis menang, dedup by `id` + `addressesMatch`, tepat 1 primary.
  2. `src/services/customer.service.ts`:
     - `getSavedAddresses` kini membaca **tabel kanonis ∪ cache** (`canonicalAddressListFor`), dengan fallback aman ke preferences saat DB tidak tersedia.
     - `upsertSavedAddress` / `setDefaultAddress` / `deleteSavedAddress` / `syncSavedAddressFromLocation` dijalankan di **lock per-customer** dan membaca state terbaru di dalam lock (anti lost-update).
     - `persistSavedAddresses` memakai **merge JSONB atomik** (`preferences || patch`) sehingga hanya kunci buku alamat yang diganti; kunci lain tidak tersentuh. Fallback read-merge-write untuk lingkungan non-Postgres.
     - Seam baru `mergeCustomerPreferences()` untuk patch parsial `preferences.address` / `landmark` tanpa menghapus `saved_addresses`.
  3. `src/routes/admin/reservation-dispatch.route.ts`:
     - RC-1 hanya mewarisi `kelurahan/kecamatan/kota` bila kandidat terbukti **rumah yang sama** (`sameHouse`); rumah berbeda dibiarkan `null` sampai diverifikasi.
     - Penggantian seluruh `preferences` diganti `mergeCustomerPreferences()` (patch parsial).
  4. `src/services/reservation-core.service.ts`:
     - `resolveCustomerAddressId` memprioritaskan **identitas teks alamat** yang persis sama sebelum fallback `addressesMatch`.
     - Warisan koordinat root hanya sah bila `sameStreetAsRoot` atau `addressesMatch` membuktikan rumah yang sama; rumah baru **dilarang meminjam** pin rumah lain.
  5. `src/routes/admin/reservation-crud.route.ts`:
     - Kartu kanonis diresolusi dari teks alamat lebih dulu; `customerAddressId` eksplisit dihormati.
     - Wilayah hanya diambil dari kartu yang cocok atau profil root saat teks sama dengan alamat root; rumah baru tidak dikaruniai wilayah palsu.
- **Bukti & Verifikasi**:
  - Test baru `tests/unit/address-book-single-source.test.ts` (9 kasus: rekonsiliasi domain, baca kanonis ∪ cache, merge parsial, kartu sekunder, anti-pinjam-koordinat).
  - Test baru di `tests/unit/admin-create-reservation.test.ts`: "rumah BEDA tanpa wilayah eksplisit → DILARANG mewarisi kelurahan/kecamatan/kota".
  - Suite alamat terkait: **128 test lulus**; `npm run build` exit 0.
  - Gate regresi suite penuh: **11 gagal / 6 file — identik dengan baseline pre-existing** (dibuktikan revert-and-rerun via stash), **0 regresi baru**.
- **Remediasi Data Produksi (2026-11-05, setelah `pg_dump` 1,4 MB)**:
  - Kartu `eb642bc1-…` diperbaiki menjadi `Rumah Gunung Anyar` / `Gunung Anyar Lor` / `Gunung Anyar` / `Surabaya`, `distance_km=5.2`, `ongkir=15000`, **koordinat tetap NULL** (customer akan mengirim shareloc).
  - Reservasi `b14afb4f-…` (2026-11-06 09:00 WIB) ditautkan ke kartu Gunung Anyar.
  - `preferences.saved_addresses` diselaraskan: **2 kartu, tepat 1 primary (Rumah Tandes)**, profil root tidak diubah.
  - Audit log `ADDRESS_REMEDIATION` dicatat; reservasi belum pernah tersinkron ke Sheet (`sheets_sync_status=pending`).

#### 2026-11-05 - Feature: Ikon Pembeda Pengirim Pesan di Daftar Live Chat (Pasien, Admin, Bot AI)

- **Latar Belakang & Masalah**:
  - Pada daftar percakapan Live Chat WhatsApp (`LiveChatMonitor.tsx`), setiap kartu percakapan menampilkan cuplikan teks dari pesan terakhir (*preview text*), namun tanpa penanda siapa pengirimnya. Admin harus membuka percakapan satu per satu untuk memastikan apakah pesan terakhir berasal dari pasien yang belum dibalas atau sudah dijawab oleh staf/bot.
- **Perubahan Utama**:
  1. `packages/admin-dashboard/src/utils/chatSenderIndicator.ts`:
     - Modul murni deterministik untuk mengekstrak arah dan jenis pengirim pesan terakhir:
       - `INBOUND` / `CUSTOMER` → Pasien (ikon `User`, tooltip "Pesan dari Pasien").
       - `OUTBOUND` + non-bot (`ADMIN`, `STAFF`, `HUMAN`) → Saya / Admin (ikon `CheckCheck` hijau khas WhatsApp, tooltip "Pesan dari Saya / Admin").
       - `OUTBOUND` + `BOT` / `SYSTEM` → Bot AI (ikon `Bot` ungu, tooltip "Pesan dari Bot AI").
  2. `packages/admin-dashboard/src/pages/tenant/LiveChatMonitor.tsx`:
     - Menampilkan ikon penanda pengirim tepat di depan teks cuplikan pesan pada kartu percakapan dengan layout inline-flex rapi (`flex items-center gap-1.5 min-w-0 truncate`).
  3. `tests/unit/live-chat-sender-indicator.test.ts`:
     - 7 unit test adversarial memverifikasi deteksi pengirim pesan masuk, pesan keluar staf, pesan bot, dan ketahanan terhadap data kosong/null.
- **Verifikasi**: Unit test 7 passed (100%), root build `tsc` exit 0, admin dashboard Vite build exit 0.

#### 2026-11-05 - Fix: Flash "Memuat..." Gambar Live Chat & Path Thumbnail Absolut (Pricelist Quick Reply)

- **Masalah:** setiap mengirim gambar/pricelist dari Live Chat (terutama quick reply `/pricelist`), bubble menampilkan overlay "Memuat..." jauh lebih lama dari seharusnya. Investigasi kode menemukan `src/services/live-chat.service.ts` menyimpan **path absolut filesystem** (`C:\...\storage\media\...`) sebagai `payload_raw.media.url`/`thumbUrl`; browser gagal memuatnya lalu jatuh ke file HD. Fallback thumbnail WABA juga tidak pernah aktif, dan log pricelist bot tidak menyertakan `thumbUrl`.
- **Perubahan fondasional:**
  1. `src/services/media.service.ts`: seam baru `resolveThumbRelativeUrl()` (lookup murni, **tanpa sharp**) mengembalikan URL relatif `/media/..._thumb.jpg`; `resolveThumbFallback()` direfaktor lewat helper privat yang sama (perilaku lama dipertahankan); cabang WABA `resolveOutboundForProvider()` diperbaiki.
  2. `src/services/pricelist-config.service.ts`: `getPricelistImageAssets()` + `toPricelistDisplayUrl()` sebagai kontrak aset pricelist tunggal (**tanpa migrasi DB**).
  3. `src/services/live-chat.service.ts` & `src/state-machine/machine.ts`: menyimpan `thumbUrl` relatif pada payload media (pricelist bot ikut memakai thumbnail 640px).
  4. Dashboard: `preloadChatImage()` + `optimisticMessageIdsRef` — pra-muat thumbnail sebelum bubble optimis (blob lokal) diganti versi server, sehingga overlay "Memuat..." tidak muncul.
- **Prinsip resource:** thumbnail tetap dibuat **sekali saat upload**; jalur kirim hanya melakukan `fs.existsSync` (tanpa sharp, tanpa file baru).
- **Verifikasi:** test baru `media-thumb-relative-url` (5) + `pricelist-image-assets` (5) + kasus integrasi `live-chat-reply` (`thumbUrl` relatif); regresi media/live-chat/pricelist hijau; `npm run build` & dashboard `npm run build` exit 0. Kegagalan full suite (11 test di 6 file: katalog/jadwal/parser/agent) terbukti **pre-existing** via revert-and-rerun (stash 4 file sumber → 11 failure identik).
- **Limitasi tersisa:** pricelist berupa URL eksternal `http(s)` tidak punya thumbnail lokal (memakai URL asli). Dicatat di `KNOWN_ISSUES.md` #308.

#### 2026-11-05 - Feat: Maternal Treatment Hardening (State Kehamilan Terstruktur, Gerbang Klinis Deterministik, Follow-Up Sadar Fase)

- **Latar Belakang:** audit menemukan layanan pregnant/Moms sudah ada di katalog, tetapi usia kehamilan hanya tersimpan sebagai teks `raw_text`, `contraindications`/`requires_screening` tidak pernah ditegakkan, ambang 34/37 minggu masih hardcode, dan follow-up `NO_PURCHASE` masih bernarasi bayi untuk prospek ibu.
- **Perubahan Fondasional (5 fase):**
  1. **Fase 1 — State maternal terstruktur:** kolom `reservations.gestational_weeks`, `mom_stage`, `hpl_date`; modul murni `src/services/maternal-state.service.ts` (kanonisasi `BREASTFEEDING`→`LACTATING`, ekstraksi label-first, HPL); seam kanonis `reservationCoreService.saveReservation` menulis state untuk semua saluran (bot/webhook/admin); skrip backfill `src/scripts/backfill-maternal-state.ts`.
  2. **Fase 2 — Mesin kelayakan klinis:** `src/services/clinical-eligibility.service.ts` (ELIGIBLE/BLOCKED/NEEDS_SCREENING) dipakai tool katalog & gerbang `save_reservation`; ambang gestasional + `clinical_family` pindah ke tabel `clinic_services` (menutup KNOWN_ISSUES #218); bundle diwarisi kelayakan anak-anaknya.
  3. **Fase 3 — Skrining & operasional:** blokir klinis memicu handoff durable ke Bidan; kartu bidan menampilkan usia kehamilan/HPL dari state; API + UI katalog admin dapat mengatur `eligible_life_stages`, `contraindications`, `requires_screening`, ambang minggu, dan keluarga klinis.
  4. **Fase 4 — Follow-up sadar fase:** kolom `follow_ups.mom_stage`; template `NEXT_TREATMENT_MOMS_*` memakai narasi hamil/nifas/menyusui; keluarga baru `NO_PURCHASE_MOMS_1..3` + mapping WABA `followup_no_purchase_moms_*`; kontrak placeholder MOMS diperluas.
  5. **Fase 5 — Konsistensi:** tahap ibu dikanoniskan sebelum filter katalog (menutup celah `BREASTFEEDING` lintas kategori); referensi layanan nonaktif `moms-relaksasi` dihapus.
- **Keputusan produk:** induksi/perineum di bawah ambang kini **diblokir + dieskalasi** (bukan hanya disaring dari katalog). Pengingat HPL ditunda dan dicatat di `KNOWN_ISSUES.md`. Rekonsiliasi harga katalog menunggu keputusan pemilik klinik.
- **Verifikasi:** `npm run typecheck` bersih; test baru `maternal-state`, `reservation-maternal-state`, `clinical-eligibility`, `save-reservation-clinical-gate`, `follow-up-maternal-stage`; regresi katalog/booking/follow-up hijau. Kegagalan `v3-conversation-matrix` CM-07/CM-08 & `catalog-seed-drift` terbukti pre-existing (KNOWN_ISSUES #273/#148).
- **Migrasi:** `20261105120000_add_maternal_state`, `20261105121000_add_clinical_service_thresholds`, `20261105122000_add_followup_mom_stage` (wajib `npx prisma migrate deploy` saat DB tersedia).

#### 2026-11-04 - Feature: Skill Rekonsiliasi & Audit Treatment Harian (`reconcile-daily-treatment`)

- **Latar Belakang & Masalah**:
  - Pelayanan klinik homecare melibatkan koordinasi dinamis antara chat WhatsApp (laporan jadwal & bukti bayar lapangan), database PostgreSQL (`reservations`, `customers`, `children`), dan rekapan Google Sheets klinik (tab bulanan aktif).
  - Terdapat potensi celah operasional di mana treatment selesai di lapangan namun belum dibuatkan reservasi di database, reservasi berstatus `confirmed` yang belum diselesaikan sehingga gagal tersinkron ke Google Sheets, atau ketidaksesuaian nama bidan penanggung jawab.
- **Perubahan Utama**:
  1. Pembuatan Skill `.agents/skills/reconcile-daily-treatment/SKILL.md`:
     - Menetapkan SOP investigasi 3-arah (*3-Way Reconciliation*): WhatsApp Livechat/WAHA ↔ Database PostgreSQL ↔ Google Sheets tab bulanan aktif.
     - Penegakan gerbang konfirmasi manusia (*Confirmation Gate*): wajib menampilkan daftar temuan pasien dan nominal biayanya sebelum melakukan mutasi data.
     - Menyediakan skrip teruji untuk pembuatan reservasi kanonis via `reservationCoreService.saveReservation`, pengaitan data anak (`Child`), penanganan pembayaran, dan pemicu sinkronisasi instan via `sheetsSyncService.syncReservation`.
  2. Registrasi Mandat Skill di `AGENTS.md` & `docs/FEATURE_INVENTORY.md`:
     - Menambahkan rute otomatis untuk skill `reconcile-daily-treatment` saat ada kata kunci audit/rekonsiliasi treatment harian.
     - Mencatat skill dalam inventarisasi fitur sistem operasional & integrasi.

#### 2026-11-04 - Feature: Skema Insentif Retensi Bidan 60 Hari (Pool 6 Bulan Bergulir & Benchmark 34,6%) + Remediasi Audit Keras

- **Latar Belakang & Masalah**:
  - Model lama bagi hasil bidan klinik bersifat flat 50:50 tanpa mengaitkan performa layanan terhadap retensi pasien.
  - Pasien homecare membutuhkan kontinuitas perawatan; klinik membutuhkan sistem insentif terstruktur yang transparan, data-driven, dan aman dari sengketa rotasi pasien.
  - Implementasi mengacu pada dokumen rencana formal `docs/plans/PLAN_INSENTIF_RETENSI_BIDAN_2026-11-04.md` dan `PLAN_REMIDIASI_INSENTIF_RETENSI_2026-11-04.md` mencakup 8 fase remediasi menyeluruh.
- **Perubahan Utama**:
  1. `prisma/schema.prisma` & Migrasi (`20261104000000_add_staff_retention`, `20261104010000_add_downgrade_streak_to_snapshots`):
     - Menambahkan kolom `incentive_eligible`, `incentive_scheme`, dan `employment_started_at` ke `model Staff`.
     - Menambahkan `model RetentionPolicy` (`retention_policies`) untuk konfigurasi multi-tenant dinamis.
     - Menambahkan `model StaffRetentionSnapshot` (`staff_retention_snapshots`) beserta kolom `downgrade_streak Int @default(0)` (B1) untuk mencatat streak penurunan tier secara persisten.
     - Menambahkan `model ReservationStaffAssignmentLog` (`reservation_staff_assignment_logs`) untuk log audit pergantian staf.
     - Penambahan filter `AND tenant_id = 'default-tenant'` pada statement update seed (L13).
  2. `src/domain/staff-retention.ts` (Kalkulator Domain Murni):
     - Fungsi murni tanpa I/O atau dependensi Prisma: `buildVisits`, `selectCohort`, `calculateRetention`, `resolveFinalTier`, dan `applySoftLanding`.
     - Atribusi first-touch & deduplikasi 1 tanggal unik per customer WIB (+7 jam).
     - Perbaikan matematika tanggal `subtractMonths` dengan clamping hari kalender target (M11) mencegah overflow tanggal akhir bulan (contoh: 31 Mar - 1 bln menjadi 28 Feb, bukan 3 Mar).
  3. `src/services/staff-retention.service.ts` (Service I/O):
     - Evaluasi riwayat `downgradeStreak` dari snapshot periode sebelumnya (B1).
     - Kueri agregasi SQL kanonis dengan window function `MIN(visit_date) OVER (PARTITION BY customer_id)` (M12) untuk mendeteksi kunjungan pertama seumur hidup tanpa batas buffer 14 bulan.
     - Evaluasi masa kerja presisi kalender `asOfDate` terhadap `employment_started_at` (M10).
     - Fail-hard pada pembekuan snapshot `FINAL` (H6): menolak menelan error penyimpanan data payroll dengan `console.warn`.
     - Propagasi error kueri DB secara eksplisit untuk mencegah laporan kosong palsu 200 (H7).
     - Masking nomor telepon pasien di server pada endpoint `getDrilldown` (M8).
  4. `src/services/staff-reservation.service.ts` (Penutupan Gate 6.1 di PWA Staf - B3):
     - Menutup celah bypass `assigned_staff_id &&` di `recordPayment` dan `completeTask`.
     - Penyelesaian reservasi atau pencatatan pelunasan di PWA lapangan DILARANG dilakukan tanpa bidan penanggung jawab terdaftar.
  5. `src/routes/admin/reservation-dispatch.route.ts` (Data Hygiene & Audit Trail - H5, B2):
     - Gate 6.1: Menolak penyelesaian reservasi tanpa penugasan bidan (`400 STAFF_ASSIGNMENT_REQUIRED`).
     - Pencatatan audit trail otomatis `RESERVATION_UNASSIGNED_COMPLETION_BYPASS` (H5) jika admin menggunakan bypass `allowUnassignedStaff: true`.
     - Gate 6.3: Log pergantian staf otomatis ke `ReservationStaffAssignmentLog`.
  6. `src/routes/admin/staff-retention.subroute.ts`:
     - Menghilangkan efek samping write dari `GET /api/admin/staff-retention` (H4); pembekuan snapshot HANYA dapat dipicu lewat `POST /snapshot` dengan proteksi RBAC superadmin/admin.
     - Validasi ketat parameter periode `year` (2020..2050), `month` (1..12), dan konfigurasi policy `PUT /policy` (tier1 < tier2, split bertingkat, min_sample positif) (M9).
  7. `packages/admin-dashboard`:
     - `RetentionTab.tsx`: Tab UI analitik retensi dengan banner status periodik, tombol freeze snapshot, dialog konfirmasi `useUiFeedback`, tabel peringkat staf, badge status, drawer rincian kohort pasien, catatan metodologi, dan tombol ekspor CSV. Paritas dark mode 100%.
  8. Pemulihan Pengujian (B2) & Penguatan Suite:
     - Memperbarui mock test lama di `reservation-bulk-complete.test.ts` dan `reservation-complete-single.test.ts` agar menyertakan `assigned_staff_id`, serta menambahkan test eksplisit penolakan `STAFF_REQUIRED` dan `400 STAFF_ASSIGNMENT_REQUIRED`.
     - Menambahkan test T21 pada kalkulator untuk verifikasi clamping tanggal akhir bulan `subtractMonths`.
  9. Remediasi Regresi Full Suite & Penguatan RBAC (R1–R6):
     - Anti-500 Log Penugasan Staf: Membungkus pemanggilan `prisma.reservationStaffAssignmentLog.create` dalam try/catch defensif dan `void Promise.resolve(p).catch(...)` di `src/routes/admin/reservation-dispatch.route.ts` (mencegah crash unhandled TypeError saat mock mengembalikan stub undefined).
     - Supervisor Override di PWA Staf: Memberikan pengecualian di `staff-reservation.service.ts` agar staf dengan peran supervisor (`isSupervisor: true`) tetap dapat menyelesaikan atau mencatat pembayaran reservasi darurat/walk-in tanpa bidan terisi.
     - Resolusi Tabrakan Prefix RBAC di `admin.route.ts`: Memperbaiki pengecekan prefix `/api/admin/staff` agar menggunakan `urlPath === '/api/admin/staff' || urlPath.startsWith('/api/admin/staff/')` sehingga pemanggilan `/api/admin/staff-retention` oleh `TENANT_ADMIN` tidak tertabrak middleware akun staf.
     - Proteksi Role Terapis (R1): Menolak akses peran `THERAPIST` pada `GET /api/admin/staff-retention` dengan 403 `FORBIDDEN_STAFF_ROLE`, dan membatasi `GET /api/admin/staff-retention/drilldown` agar terapis hanya bisa mengakses pasien kohort miliknya sendiri (`staffId === currentStaffId`).
     - Fail-Safe Policy Kosong (R4): Memberikan log peringatan jika tabel `retention_policies` kosong, dan menolak pembekuan snapshot `FINAL` dengan 422 `RETENTION_POLICY_NOT_CONFIGURED` bila tabel kebijakan belum dikonfigurasi.
     - Pemulihan 5 Test File Regresi: Memperbarui fixture mock `res-complete-1` di `admin-complete-reset-session.test.ts`, `existingApproved` di `capi-queue-first-workflow.test.ts`, dan `futureRes` di `repeat-customer-scope-and-collision.test.ts`.
  10. Audit Trail Supervisor Override (penutup celah R3):
      - `recordPayment` dan `completeTask` di `src/services/staff-reservation.service.ts` kini menyisipkan `supervisorOverrideUnassigned: true` + `overrideBy` ke payload audit `STAFF_RECORD_PAYMENT` / `STAFF_COMPLETE_VISIT` ketika supervisor menyelesaikan reservasi tanpa bidan.
      - Tanpa flag ini, satu-satunya jalur penyelesaian tanpa bidan (supervisor override) tidak meninggalkan jejak, sehingga Gate 6.5 tidak bisa ditelusuri saat banding payroll.
      - Menambahkan 2 regression test di `tests/unit/sheets-seam-lifecycle.test.ts`: non-supervisor ditolak, dan supervisor diizinkan tetapi wajib terekam di audit.
  11. Dokumentasi:
      - `docs/KNOWN_ISSUES.md` #306 mencatat 6 file uji pre-existing yang gagal di baseline HEAD (bukan regresi fitur) agar tidak tertukar dengan regresi baru.
- **Verifikasi**:
  - `npm run build` exit code 0.
  - `npm --prefix packages/admin-dashboard run build` exit code 0.
  - Regression Gate: Full suite Vitest (768 test files, 6.351 tests) lulus 100% dengan persis 6 file / 11 test pre-existing baseline HEAD. Seluruh 7 test regresi baru pulih sepenuhnya.
  - Dark mode parity check lulus 100% pada `RetentionTab.tsx`.

#### 2026-11-04 - Fix: F14 Admin Copilot (Ambiguitas Nama Terapis, Batas Ambil Data, Tautan Yatim, Deploy & Uji Terima)

- **Masalah:** Ambiguitas nama terapis ditentukan dari `mappedRows.length === 0`, sehingga filter tanggal/status/bayar yang menghasilkan 0 baris pada nama yang sah (mis. semua pasien Bidan Yusi sudah lunas) berubah menjadi pertanyaan klarifikasi palsu. Batas ambil data mentah juga masih berupa angka literal. Ditemukan pula daftar tautan "Buka Chat" yatim tanpa nama yang berulang ke pasien yang sama.
- **Perbaikan:**
  - `src/services/copilot/copilot-tools.ts`: ambiguitas dihitung dari resolusi nama staf aktif (cocok tunggal = tidak ambigu; cocok ganda/tidak dikenal = `ambiguous: true` + `candidates`), terlepas dari hasil filter reservasi.
  - `MAX_FETCH_ROWS = 200` sebagai konstanta bernama + metadata `fetchTruncated` pada hasil tool.
  - `src/services/copilot/copilot.service.ts`: `stripOrphanChatLinks` membuang baris tautan tanpa nama pasien (anti salah chat).
- **Verifikasi:** `tests/unit/copilot-staff-ambiguity.test.ts` (4 test) + suite Copilot 26 file / 228 test hijau; `npm run build` exit 0; **deploy produksi 2026-11-04 12.05 WIB** + uji terima 16 pertanyaan (jam WIB, katalog lahap, status bayar, omzet SSOT, tanpa jawaban terpotong).

#### 2026-11-04 - Fix: Hardening Admin Copilot V1–V12 & F13 (Urutan Antrean, Peringkat Katalog, Kontrak Waktu WIB, Integritas Tautan & Jawaban Terpotong, Fakta Terhitung Kode, Deteksi Bentrok Interval & Slot Kosong Data-Driven, SSOT Pembayaran, dan Anti-Duplikasi Presisi)

- **Latar Belakang & Masalah**:
  - Validasi produksi membuktikan 12 anomali operasional pada AI Copilot Admin:
    1. V1: Antrean follow-up dibaca terbalik dari masa depan terjauh (Jan-Feb 2027) alih-alih yang paling mendesak (5 Nov 2026) akibat `orderBy: { scheduled_at: 'desc' }`.
    2. V2: Katalog layanan "pijat lahap" dinyatakan tidak ditemukan karena `take: 8` memotong hasil sebelum dilakukan pemeringkatan relevansi di antara 15+ layanan berpola "pijat".
    3. V3: Jam reservasi ditampilkan salah karena membaca ISO UTC mentah (10:00Z dibaca jam 10 pagi, padahal jam 17:00 WIB).
    4. V4: Jawaban terpotong di tengah jalan pada 38% kasus karena batasan token 700 tanpa mekanisme auto-continuation atau pembersihan kalimat gantung.
    5. V5: Tautan live-chat rusak dengan karakter `U+00B7` atau memuat ID karangan model yang tidak ada di baris data.
    6. V6: Pertanyaan ambigu "Terapis A" dijawab data kosong tanpa klarifikasi.
    7. V7: Rekap chat aktif tidak konsisten dengan baris data karena model menghitung sendiri.
    8. V8: Perbedaan definisi keuangan antara Copilot (`receipt_amount` kuitansi) dengan SSOT analitik finansial resmi (`purchase_occurred_at` lunas vs pending).
    9. V9: Pertanyaan "siapa belum bayar / tagihan menggantung" salah rute ke antrean follow-up karena ketiadaan field status pembayaran per reservasi.
    10. V10: Tabrakan jadwal alarm palsu (dua jadwal terapis berbeda dinyatakan bertabrakan).
    11. V11, N1, N2: Model menghitung durasi dan celah slot kosong secara keliru; jam kerja awalnya di-hardcode 08:00–18:00 WIB mengabaikan konfigurasi tenant (N1); serta slot awalnya dihitung dari 20 baris terpotong (N2).
    12. V12, N3: Tool yang sama dipanggil ganda dengan argumen ekuivalen; gerbang awal sempat memblokir nama tool secara global sehingga argumen berbeda tertolak (N3).
- **Perubahan Fondasional (Fase 0 s/d Fase 13)**:
  1. `src/services/copilot/copilot-tools.ts`:
     - `queryFollowups`: Mengubah pengurutan antrean menjadi `orderBy: { scheduled_at: 'asc' }`, menyertakan `totalQueued`, penanda `truncated`, serta rentang tanggal `rangeEarliest` dan `rangeLatest`.
     - `queryReservationsByFilter`:
       - Kontrak Waktu & Durasi: Menghasilkan field kanonis `bookingDateWib`, `bookingTimeWib`, `durationMinutes`, dan `bookingEndTimeWib`.
       - Jam Operasional & Durasi Slot Data-Driven (N1): Mengimpor `getOperationalHours(tenantId)` (default 08:00–17:00 WIB, mendukung override `Tenant.settings.operationalHours` atau `ClinicPolicy`) dan batas jeda minimum dari `Tenant.settings.copilot.minSlotDurationMinutes`.
       - Perhitungan Slot dari Data Utuh (N2): Query database mengambil hingga 200 baris untuk reservasi hari/filter terkait sehingga `scheduleCollisions` dan `freeSlots` dihitung dari dataset lengkap hari tersebut; baris yang ditampilkan ke konteks LLM tetap dipotong tepat 20 (`MAX_ROWS`) dengan metadata `totalCount` dan `truncated: true`.
       - Status Pembayaran (V9): Menambahkan parameter `paymentStatus: 'unpaid' | 'paid' | 'all'`, field kanonis `paymentStatus` (`LUNAS`, `TAGIH_DI_TEMPAT`, `SELESAI_BELUM_VERIFIKASI`), `isPaid`, `totalFee`, `unpaidAmount`, serta fakta agregat `summaryFacts.unpaidCustomers` dan `totalUnpaidAmount`.
       - Deteksi Bentrok Interval (V10, V11): Menggunakan evaluasi irisan interval durasi nyata (`startA < endB && startB < endA`) pada terapis yang SAMA. Beda terapis diproteksi 100% non-tabrakan.
       - Celah Slot Kosong (`freeSlots`, V11): Menghitung celah waktu luang per terapis secara deterministik berbasis jam buka-tutup tenant dinamis.
       - Klarifikasi Ambigu (V6): Mengembalikan `ambiguous: true` + daftar `candidates` staf aktif bila pencarian nama staf menghasilkan 0 baris reservasi.
     - `lookupCatalogAndPolicy`: Memperbesar pengambilan kandidat (`take: 60`), menerapkan algoritma pemeringkatan deterministik `rankCatalogAndPolicyRows` (frasa persis > jumlah token cocok > posisi judul), dan memberi penanda `matchQuality: exact|partial|none`.
     - `queryRevenue` (N4): Diselaraskan 100% dengan SSOT `FinancialAnalyticsService` (`isLunas = Boolean(purchase_occurred_at)`, `totalFee = purchase_value + delivery_fee`, `lunasRevenue = sum(isLunas ? totalFee : 0)`, `pendingRevenue = sum(!isLunas ? totalFee : 0)`), dengan label kanonis terpisah antara `totalRevenue` (kotor) dan `netRevenue` (setelah diskon).
     - `queryUnrepliedChats`: Mengembalikan `summaryFacts` terhitung di kode (`totalUnreplied`, `waitingOver15Min`).
  2. `src/services/copilot/copilot.service.ts`:
     - `normalizeToolSignature` & Anti-Duplikasi Presisi (V12, N3): Mengurutkan keys parameter dan membuang nilai kosong/undefined/null untuk memblokir pemanggilan tool ekuivalen berulang (`seenSignatures.has(signature)`). Pemanggilan tool yang sama dengan argumen berbeda (misal tanggal berbeda) diizinkan secara penuh.
     - Aliran Fakta Deterministik: Meneruskan `summaryFacts`, `ambiguous`, `candidates`, `totalQueued`, dan `truncated` dari hasil eksekusi tool ke `buildLabeledToolRows`.
     - `repairCopilotChatLinks`: Hanya mengizinkan ID yang ada di `validConvIds`, memetakan token nama pasien, membersihkan fragmen link ganda dan karakter rusak `U+00B7`/`U+FFFD`.
     - `trimHangingSentence` & `stitchCopilotAnswer`: Menangani respons terpotong (`finish_reason === 'length'`) dengan auto-continuation E2E dan pemangkasan deterministik kalimat menggantung. `max_tokens` dinaikkan menjadi 1200.
     - `buildSummarizePrompt`: Instruksi tegas panduan waktu WIB, pelaporan antrean terpotong, larangan tabrakan beda terapis, kewajiban menggunakan `freeSlots`, klarifikasi nama ambigu, larangan menghitung angka sendiri di luar `summaryFacts`, dan kepatuhan status pembayaran kanonis.
- **Verifikasi**:
  - 9 test suite unit baru & diperbarui: `copilot-duration-and-slots.test.ts` (5 test), `copilot-unpaid-reservations.test.ts` (2 test), `copilot-anti-duplicate-calls.test.ts` (3 test), `copilot-continuation-e2e.test.ts` (1 test), `copilot-output-integrity.test.ts` (4 test), `copilot-wib-contract.test.ts` (4 test), `copilot-followup-order.test.ts` (2 test), `copilot-catalog-rank.test.ts` (1 test), `copilot-ambiguous-and-facts.test.ts` (7 test).
  - Seluruh 25 test file suite Copilot: **223/223 test Copilot hijau (100% lulus)**. `npm run build` exit 0 (0 error TypeScript).

#### 2026-11-03 - Fix: Rekonsiliasi Buku Alamat JSON <-> Tabel `customer_addresses` (A-002)

- **Latar Belakang & Masalah**:
  - Audit double-alamat menemukan **16 baris yatim** di `customer_addresses` (tidak ada di `preferences.saved_addresses`) yang justru dipakai **reservasi**, serta **8 kartu JSON-only** yang tidak ada di tabel. Total **24 pelanggan drift**.
  - Tanpa rekonsiliasi, admin tidak bisa melihat/mengedit kartu yang dipakai terapis, dan `resolveCustomerAddressId` bisa mengembalikan ID yang tidak ada di tabel (risiko FK).
- **Perubahan Utama**:
  1. `src/domain/address-reconciliation.ts` (fungsi murni `buildReconciliationPlan`):
     - Baris tabel yatim yang **dipakai reservasi** → diadopsi ke JSON (riwayat aman).
     - Baris tabel yatim **tanpa reservasi** → dihapus.
     - Kartu JSON-only → di-upsert ke tabel.
     - Primary mengikuti **tabel** (sumber operasional staf/reservasi), fallback JSON, lalu `lastUsedAt`; invarian tepat 1 primary.
  2. `src/scripts/reconcile-customer-addresses.ts`: eksekutor idempoten, default **dry-run**, `--commit` dalam `$transaction`, tenant-scoped, mendukung `--tenant=`/`--customer=`.
- **Verifikasi**:
  - `tests/unit/address-reconciliation.test.ts`: 7 kasus adversarial (R1–R7) lulus 100%.
  - `npm run build` exit 0.
  - Dry-run/commit dijalankan di produksi setelah backup `pg_dump`.
  - **Hasil produksi (2026-11-03):** 25 customer diproses — **adopt 16, hapus 0, upsert 8**. Audit ulang: **drift 0, orphan 0, primary anomaly 0** (166 baris). Backup: `backups/pre-reconcile-*.dump`.
  - Label kosmetik "Rumah X 2" pada 3 kartu hasil merge dirapikan (tabel `customer_addresses` + JSON `saved_addresses`).
  - **Remediasi data tambahan (2026-11-03):** Bunda Gina (`6285194925518`) — kartu `Rumah Driyorejo` (salah, 20.000) dihapus, `Rumah Gunung Anyar` (5.000, 2 reservasi) dijadikan primary; profil/JSON diselaraskan. Kartu sampah `628980707299` (`Rumah Wonocolo 2` berisi teks chat) dihapus. Keduanya tercatat di `audit_logs`. **Babyspanisa sengaja dilewati** (menunggu keputusan ongkir).

#### 2026-11-03 - Fix: Disambiguasi Wilayah Perbatasan Gazetteer & Write Seam Label Guard (Kasus Grand Pakuwon Adelaide Tandes vs Asemrowo)

- **Latar Belakang & Masalah**:
  - Pelanggan di wilayah perbatasan (misal Bunda Pamela `6281230755794` di Grand Pakuwon Adelaide, Kec. Tandes) secara salah divonis masuk ke Tambak Sarioso, Kec. Asemrowo oleh *reverse geocoding* lokal.
  - Investigasi ground truth (OSM Nominatim & Google Maps) membuktikan koordinat tersebut berada di Kelurahan Manukan Wetan/Buntaran, Kecamatan Tandes (bukan Asemrowo). Kesalahan terjadi karena fungsi `findNearestSubdistrict` hanya mengukur jarak garis lurus ke titik tengah (*centroid*) gazetteer: centroid Tambak Sarioso (Asemrowo) berada di 1.753 km sementara Manukan Wetan (Tandes) 1.814 km (selisih hanya 61 meter).
  - Saat tombol "Refresh Lokasi" admin ditekan atau saat ingest shareloc, nama kecamatan yang sudah dinyatakan oleh pelanggan (`Tandes`) ditimpa secara membabi-buta oleh hasil tebakan centroid, dan melahirkan kartu alamat split-brain (`Rumah Asemrowo` vs `Rumah Tandes`).
- **Perubahan Utama**:
  1. `src/utils/gazetteer.ts`:
     - Menetapkan toleransi perbatasan deterministik `GAZETTEER_BORDER_MARGIN_KM = 0.5` (500 meter) dan `GAZETTEER_MAX_BORDER_DIST_KM = 4.0` km.
     - Memperbarui `findNearestSubdistrict(lat, lng, maxDist, hint)` dengan hirarki ranking: `kelurahan exact > kecamatan exact (centroid terdekat) > nearest centroid murni`. Petunjuk teks customer/profil diprioritaskan di dalam radius toleransi 500 meter.
  2. `src/integrations/google-maps/geocoding.ts`:
     - Menambahkan kontrak `labelSource: 'boundary' | 'centroid'` dan `isEstimatedCentroid: boolean` pada `ResolvedLocation`.
     - Reverse geocode mendukung Tier 1 (Boundary API via Google Maps bila API key aktif) dan Tier 2 (Offline local gazetteer fallback dengan semantic anchoring).
  3. `src/services/customer.service.ts`:
     - Gerbang proteksi tulis di `updateCustomerLocation`: Label administratif hasil estimasi centroid (`isEstimatedCentroid: true`) DILARANG menimpa nama kecamatan profil yang sudah valid dan berbeda, kecuali terjadi perpindahan eksplisit (`forceUpdateGps: true`). Perbedaan dicatat ke `preferences.address_label_conflict`.
     - `refreshCustomerLocationAndOngkir`: meneruskan hint teks/wilayah customer ke `reverseGeocode` dan mencegah penimpaan kecamatan oleh estimasi centroid.
  4. `src/services/location-ingest.service.ts` & `src/services/location-resolver.service.ts` & `src/v3/tools/calculate-delivery.tool.ts`:
     - Meneruskan hint petunjuk wilayah pada seluruh pemanggilan `reverseGeocode`.
  5. `src/scripts/heal-shareloc-split-cards.ts`:
     - Menggabungkan kartu split historis dengan **pemenang = kartu pemegang teks/identitas** dan **koordinat selalu bersumber dari kartu `gps_pin`** (anti downgrade presisi). Reservasi dialihkan ke pemenang, baris tabel pemenang di-`upsert`, tepat 1 primary, dan seluruh operasi tenant-scoped.
     - DILARANG membuat tombstone saat merge: identitas alamat tetap hidup di pemenang (teks + koordinat), sehingga tidak ada kartu yang perlu dicegah lahir kembali.
  6. **Pembersihan Data Produksi**:
     - Data customer `6281230755794` berhasil diremediasi di server: kartu usang `Rumah Asemrowo` dihapus, tombstone dicatat, reservasi dialihkan ke kartu tunggal `Rumah Tandes` (`kelurahan: Banjar Sugihan`, `kecamatan: Tandes`).
- **Revisi pasca-audit (2026-11-03)** — menutup cacat yang ditemukan saat verifikasi implementasi:
  1. **Kritis — pemenang/korban terbalik**: logika lama menjadikan kartu `gps_pin` primary sebagai pemenang, lalu menyalin koordinat korban (estimasi/null) ke pemenang → GPS bisa bergeser ±4 km atau menjadi null. Kini `pickHealingWinner()` (`src/domain/address-healing.ts`) menjamin teks alamat tidak hilang dan koordinat selalu dari kartu GPS.
  2. **Jalur tabel-saja (snake_case)**: `resolveCustomerAddressId` menormalkan baris `customer_addresses` ke kontrak domain sebelum seleksi; `upsertSavedAddress` mempertahankan label/teks kartu lama.
  3. **Multi-kartu ambigu**: `selectEnrichmentTarget` tidak lagi menebak primary saat >1 kandidat; hanya memilih bila ada bukti tunggal (kelurahan unik / jarak ≤150 m), selain itu menyerahkan ke `addressesMatch`.
  4. **Skrip healing**: klausa `singleOldInKec` dihapus (hanya same-address / same-coords / ≤15 menit), semua tulis tenant-scoped, dan baris tabel pemenang di-`upsert`.
  5. **Urutan relink FK-safe**: baris pemenang di-`upsert` SEBELUM `reservations.updateMany`, sehingga pemenang yang hanya ada di JSON tidak memicu `reservations_customer_address_id_fkey`.
- **Verifikasi**:
  - Unit test `tests/unit/gazetteer-border-anchoring.test.ts` (7 kasus: no hint, hint Tandes, hint Banjar Sugihan, hint Rungkut jauh, invalid coords, write seam guard) lulus 100%.
  - `npm run build` lulus tanpa error (exit 0).
  - Regresi `shareloc-enrichment-single-card.test.ts` & `nearest-neighbor-geocoding.test.ts` lulus 100%.
  - Test revisi pasca-audit: `tests/unit/address-healing-winner.test.ts` (6 kasus) + S11–S13 di `shareloc-enrichment-single-card.test.ts` (total 13) lulus 100%; 116 test pada 10 suite alamat/gazetteer hijau.

#### 2026-11-03 - Fix: Shareloc Pertama Memperkaya Kartu Tunggal (Anti-Alamat Kedua)

- **Latar Belakang & Masalah**:
  - Pelanggan yang memasukkan alamat teks pada intake awal kemudian membagikan shareloc WhatsApp native justru mendapatkan kartu alamat baru ("Rumah X 2"), sementara kartu pertama tetap tanpa koordinat GPS asli.
  - Hal ini terjadi karena reverse-geocode pin GPS native menghasilkan nama kelurahan yang berbeda dari kelurahan hasil geocoding teks (mis. `Darmo` vs `Sonokwijenan` di Sukomanunggal pada Bunda Agnes; `Bringin` vs `Bringinbendo` di Taman pada Bunda Nandawulan). Karena beda kelurahan, fungsi `addressesMatch` menganggapnya rumah yang berbeda.
- **Perubahan Utama**:
  1. `src/domain/customer-address.ts`:
     - Menambahkan fungsi murni `isRegionCompatible()` untuk memverifikasi kompatibilitas wilayah (kecamatan sama / token-match / typo Levenshtein <= 2 / cross kelurahan-kecamatan).
     - Menambahkan fungsi seleksi `selectEnrichmentTarget()`: pin GPS native masuk memprioritaskan memperkaya kartu lama yang belum memiliki GPS presisi se-wilayah, mempertahankan teks jalan lama dan mencegah split kartu.
  2. `src/services/customer.service.ts`:
     - `syncSavedAddressFromLocation`: memanggil `selectEnrichmentTarget()` sebelum memperbarui buku alamat.
     - `updateCustomerLocation`: mengambil teks jalan dari kartu tunggal jika payload shareloc tidak membawa teks jalan.
  3. `src/services/reservation-core.service.ts`:
     - `resolveCustomerAddressId`: memeriksa `selectEnrichmentTarget()` sebelum membuat entri Rumah 2 baru.
  4. `src/scripts/heal-shareloc-split-cards.ts`:
     - Skrip migrasi/healing data historis idempoten dengan mode default `--dry-run` dan `--commit` dalam transaksi per-customer.
- **Verifikasi**:
  - 10 unit & integration test adversarial di `tests/unit/shareloc-enrichment-single-card.test.ts` (S1–S10) lulus 100%.
  - `npm run build` lulus (exit 0).
  - Regresi 7 suite buku alamat & reservasi lulus 100% (67 test).

#### 2026-11-03 - Fix: Korektnes AI Copilot (Statistik Terpotong, Enum Follow-up, Pembatalan Nyata)

- **Latar Belakang & Masalah**:
  - `query_chat_stats` memakai `take: 2000`. Produksi mencatat ±9.700 pesan/31 hari, sehingga pertanyaan "berapa chat bulan ini" dilaporkan ±20% dari angka sebenarnya tanpa error.
  - `query_followups` meneruskan `status`/`type` mentah ke Prisma. Satu nilai di luar enum (mis. `"gagal"`) memicu `PrismaClientValidationError` dan mematikan seluruh turn ("Copilot sedang tidak tersedia").
  - Tombol "Batal" hanya menghentikan UI: request LLM tetap berjalan dan semaphore per-tenant ditahan sampai selesai (hingga 5 menit → 429 `COPILOT_BUSY`).
  - Tool baru belum memfilter customer sandbox/test, dan bucket statistik memotong data terbaru (bukan terlama).
- **Perubahan Utama**:
  1. `src/services/copilot/copilot-tools.ts`: paginasi penuh (cursor, 20 × 5.000) untuk pesan & percakapan; rentang efektif dibatasi ke kapasitas bucket; bucket TERBARU yang dipertahankan; filter `is_sandbox_test=false` pada statistik, omzet, dan follow-up.
  2. `query_followups`: normalisasi enum + sinonim Indonesia (`gagal→FAILED`, `terkirim→SENT`, dst). Nilai tak dikenal diabaikan, tidak lagi melempar.
  3. `query_revenue`: menambahkan penanda `basis: 'booking_date'` agar ringkasan tidak menyebutnya "uang diterima".
  4. `src/integrations/llm/model-fallback.ts` + `src/services/copilot/copilot.service.ts` + `src/routes/admin/copilot.subroute.ts`: `AbortSignal` diteruskan sampai axios; klien menutup SSE → LLM berhenti, semaphore cepat dilepas, audit mencatat `aborted`.
  5. `packages/admin-dashboard/src/pages/tenant/LiveChatMonitor.tsx`: aksi hapus reservasi disamakan dengan `CustomerDatabase` (`?soft=true`).
- **Verifikasi**:
  - `npm run typecheck` exit 0; `npm run build` exit 0; build admin dashboard exit 0.
  - 123 test (9 file) lulus: config, heartbeat, status, fixing, abort, 3 tool, model-fallback timeout/signal.
  - Full suite tetap 11 kegagalan pre-existing (identik pada commit induk `816efc2d`; 0 regresi baru).


- **Latar Belakang & Masalah**:
  - AI Copilot di Admin Dashboard sering mengalami timeout (cap 25s hardcoded di `model-fallback.ts`) dan status UI mentok di 50 detik.
  - Model menimpa konfigurasi Copilot menjadi DeepSeek yang lambat untuk routing multi-step dan rentan timeout.
  - Admin belum dapat menanyakan statistik chat (`query_chat_stats`), laporan omzet (`query_revenue`), dan status follow-up gagal (`query_followups`) secara dinamis.
- **Perubahan Utama**:
  1. **Plumbing Model & Timeout Cap**:
     - `src/integrations/llm/model-fallback.ts`: Menambahkan `attemptTimeoutCapMs` agar panggilan LLM berdurasi panjang (seperti Copilot) dapat menetapkan batas timeout per attempt yang lebih tinggi dari cap default 25 detik.
     - `src/services/copilot/copilot.service.ts`: Menambahkan `resolveCopilotConfig()` (model default `glm-5.3-flash`, budget turn 300s / 5 menit, call timeout 90s, max 5 iterasi, max 60 baris data).
     - Menghubungkan router dan summarize Copilot ke model SumoPod `glm-5.3-flash` dengan `attemptTimeoutCapMs: cop.callTimeoutMs`.
  2. **Streaming SSE, Heartbeat & Concurrency Control**:
     - `src/routes/admin/copilot.subroute.ts`: Menambahkan heartbeat SSE `: keepalive\n\n` tiap 15 detik untuk mencegah proxy/browser drop koneksi.
     - Membatasi giliran per tenant secara serial menggunakan semaphore `activeTenantTurns` (menolak paralel dengan HTTP 429 `COPILOT_BUSY`).
     - Menaikkan batas panjang pesan masuk dari 1.000 ke 2.000 karakter dan rate limit menjadi 6 req/menit.
  3. **Visual Progress di Admin Dashboard**:
     - `packages/admin-dashboard/src/components/copilot/AdminCopilotPanel.tsx`: Menambahkan timer berjalan (`elapsed`), indikator langkah (`Langkah X/Y`), penghitung baris ditemukan (`rowsFound`), tombol Batal (`AbortController`), serta ringkasan turn.
     - `packages/admin-dashboard/src/utils/copilotStatus.ts`: Menyesuaikan tangga status progresif untuk durasi 300 detik.
     - Menaikkan fallback timeout `/chat` menjadi 305 detik.
  4. **Tiga Tool Analitik Baru**:
     - `src/services/copilot/copilot-tools.ts`: Mengimplementasikan `query_chat_stats` (inbound/outbound, percakapan aktif/baru, human handling), `query_revenue` (omzet per hari/layanan/staf), dan `query_followups` (follow-up pending/failed). Total katalog tool Copilot menjadi 10 tool.
  5. **Observabilitas Biaya & Audit**:
     - Mencatat audit LLM Copilot ke `llm_audit_logs` dengan `task_type = 'AI_COPILOT_CHAT'` untuk setiap router dan summarize call.
     - Mencatat event audit admin terstruktur dan log terminal satu baris `COPILOT_TURN` (`tenantId`, `toolsUsed`, `rowCounts`, `llmCalls`, `elapsedMs`, `degraded`).
- **Verifikasi**:
  - `npm run build` dan `npm run build --prefix packages/admin-dashboard` keduanya lolos (exit 0).
  - 120 unit & integration tests pada 9 file test copilot lolos 100%.

#### 2026-11-03 - Fix: Fase A — Calendar Rot & Mock Gap (11 Test Residual #301, Tanpa Regresi)

- **Latar Belakang**: Verifikasi ulang menemukan 22 test gagal di luar cakupan gate fase (#301). Triase membuktikan 11 di antaranya **bukan bug produk**, melainkan cacat ketahanan test: tanggal absolut yang sudah lewat, mock Prisma yang tidak lengkap, dan ekspektasi field yang sudah pindah lapisan.
- **Perubahan (test-only, tidak menyentuh kode runtime)**:
  - `tests/unit/conversation-filter.test.ts`: `beforeEach` kini me-mock `prisma.conversation.count` (selain `findMany`). Sebelumnya `count` menolak ("Database offline") sehingga service jatuh ke jalur fallback in-memory dan `where` Prisma tak pernah dibangun — guard kontrak query mati. (5 test)
  - `tests/unit/reservation-security-and-integrity.test.ts`: helper `nextSaturdayText()` menghasilkan "Sabtu terdekat" (format `id-ID`) menggantikan literal `'Sabtu, 10 Oktober 2026'` yang sudah lewat; asersi IDOR `tenant_id` diselaraskan dengan kontrak `src/routes/admin/route-helpers.ts` (route diuji tanpa plugin auth → `x-tenant-id` yang dipakai). (4 test)
  - `tests/unit/staff-otw-chat-poison.test.ts`: tanggal pesan memakai `new Date().toISOString()` agar label relatif "Hari ini" tetap valid sepanjang waktu. (1 test)
  - `tests/unit/reservation-idempotency-request-id.test.ts`: `pendingScheduleCheck` adalah state sesi V3 (`src/v3/domain/types.ts`), bukan kolom Reservation → asersi diubah menjadi `undefined` dan diberi komentar kontrak. (1 test)
- **Verifikasi**:
  - Suite penuh `after7.json`: **754 file / 6.254 test / 6.215 lulus / 11 gagal** (dari 22 gagal).
  - `audit-baseline-diff.mjs baseline-stable.json after7.json` → **New failures 0, Fixed failures 16, exit 0**.
  - `audit-phase-gates.mjs` → 11 fase, 87 file, 822 test, 0 gagal, exit 0 (keempat file yang diperbaiki memang di luar gate).
- **Sisa (#301 masih OPEN)**: 11 test — drift harga katalog (4), aturan ekstraksi treatment >5 kata (2), kontrak nama parser free-form (2), CM-07/CM-08 & eskalasi darurat `agent-runner` (3). Rincian + rencana ada di `docs/KNOWN_ISSUES.md` #301.

#### 2026-11-03 - Fix: Portabilitas Test RBAC & Gate Audit yang Benar-Benar Bisa Gagal

- **Latar Belakang & Akar Masalah** (temuan verifikasi ulang pasca-eksekusi plan `FIXING_PLAN_AUDIT_INTEGRITY_2026-11-02.md`):
  - **Test RBAC tidak portabel**: `tests/integration/admin-staff-authz-matrix.test.ts` membaca snapshot `docs/audit/2026-11-02/fase-00/routes-tree.txt` (file untracked). Di checkout bersih file itu tidak ada, dan cabang cadangan memakai `app.printRoutes()` **default** yang memecah path menjadi fragmen radix (`└── /`, `├── a`, `├── dmin`, ...) sehingga parser menemukan **0 rute** dan test gagal (`expected 0 to be greater than 50`). Test juga berisiko menguji snapshot basi bila rute baru ditambahkan.
  - **Gate fase tidak bisa gagal**: `scripts/audit-phase-gates.mjs` menangkap kegagalan vitest lalu hanya mencetak `console.warn`, sehingga exit code selalu 0 walau ada test merah — pola "hijau palsu" yang sama dengan #299.
  - **Flaky hook**: `hookTimeout` vitest masih bawaan 10.000 ms, sehingga hook `beforeAll` berat gagal (`Hook timed out in 10000ms` pada `reservation-silent-failure-audit.test.ts`) saat suite paralel.
- **Perubahan**:
  - `tests/integration/admin-staff-authz-matrix.test.ts`: memakai `app.printRoutes({ commonPrefix: false })` (path lengkap per baris), tanpa ketergantungan file snapshot; rute di-dedupe; ambang asersi dinaikkan ke **> 250 pasangan method+path** (baseline riil 313).
  - `scripts/audit-phase-gates.mjs`: membaca `numFailedTests` dari artefak JSON dan menetapkan `exit 1` bila ada test gagal / eksekusi vitest gagal / artefak tidak terbaca; ringkasan akhir mencetak jumlah fase gagal. Ditambah guard `isDirectRun` agar skrip tidak ikut tereksekusi saat diimpor (mis. untuk membaca `PHASE_FILES`).
  - `vitest.config.ts`: `hookTimeout: 30000` (menyelaraskan dengan `testTimeout: 15000`).
- **Verifikasi**:
  - Test RBAC lulus **baik dengan maupun tanpa** artefak `routes-tree.txt` (dibuktikan dengan menghapus sementara file artefak lalu memulihkannya; hash file identik).
  - Mekanisme gate diuji dengan test sengaja gagal: vitest `exit 1` + `numFailedTests = 1` → gate menandai GAGAL (sebelumnya lolos).
  - `node scripts/audit-phase-gates.mjs --list` = 11 fase, 0 missing; impor modul tidak mengeksekusi test.
  - `npx tsc --noEmit` exit 0.
- **Penyelesaian Sisa Temuan Verifikasi (2026-11-03)**:
  - `src/routes/admin/reservation-dispatch.route.ts`: blok handler `DELETE` (baris 1953–2127) dinormalkan dari LF menjadi **CRLF** agar konsisten dengan seluruh file, dan indentasi JSDoc `/**` dikoreksi (sempat 4 spasi).
  - `src/routes/admin/reservation-dispatch.route.ts`: JSDoc `POST /:id/approve-purchase` yang **terduplikasi** (blok komentar kedua dibuka tanpa menutup blok pertama — cacat lama sejak HEAD) dihapus, dan **18 karakter em dash rusak** (`ΓÇö`, mojibake UTF-8) dipulihkan menjadi `—`. Murni komentar: tidak ada perubahan perilaku; `tsc` tetap exit 0.
  - `tests/unit/age-calculator.test.ts`: asersi lemah `daysBetweenDates(...).toBeGreaterThan(0)` diganti asersi eksak — `"10 bulan kurang 6 hari"` = **298 hari** dan **9 bulan penuh**; nilai 298 hanya mungkin dari jalur hari (10 × 30,44 − 6), sedangkan jalur kalender akan menghasilkan 304 → test ini sekarang benar-benar membedakan kedua jalur.
  - Klaim "150+ rute" pada `CHANGELOG.md` dan `docs/KNOWN_ISSUES.md` #299 dikoreksi menjadi **313 pasangan method+path / 266 path unik** (angka yang terverifikasi).
  - `docs/audit/2026-11-02/LAPORAN_VERIFIKASI_ULANG.md` §4 diperbarui: hasil regresi diverifikasi **tiga kali** (`after3`, `after4`, `after5`) dengan angka identik.
- **Gerbang Regresi Akhir (2026-11-03)**:
  - Full suite `after6.json` (saat itu): **754 file / 6.254 test / 6.204 lulus / 22 gagal** — identik dengan `after3`/`after4`/`after5`. Angka ini kemudian turun ke **11 gagal** pada Fase A (lihat entri paling atas).
  - `node scripts/audit-baseline-diff.mjs docs/audit/2026-11-02/baseline-stable.json after6.json` → **New failures 0, Fixed failures 5, exit 0**.
  - `node scripts/audit-phase-gates.mjs` → **11 fase, 87 file, 822 test, 0 gagal, exit 0** (meng-overwrite artefak `fase-XX-recheck.json` dengan hasil run terbaru).
  - `npm run build` (`tsc` + copy landing assets) exit 0.
- **Catatan #301**: triase 22 kegagalan residual menunjukkan **3 kelompok** — (i) *calendar rot* (test mengunci tanggal absolut Oktober 2026 yang kini sudah lewat), (ii) drift harga katalog backend vs fallback dashboard (regenerasi `npm run catalog:seed` **dibatalkan/revert** karena mengubah harga riil → keputusan bisnis), (iii) dugaan bug eskalasi darurat (`v3-conversation-matrix` CM-07/CM-08, `agent-runner`). Kelompok (i) + gap mock **sudah dibereskan di Fase A** (lihat entri di atas, 22 → 11 gagal); sisa 11 menunggu keputusan bisnis/medis. Rincian ada di `docs/KNOWN_ISSUES.md` #301.

#### 2026-11-03 - Database: Eksekusi Migrasi Live #298 (reservation_archives) di Server Produksi

- **Latar Belakang & Akar Masalah**:
  - Menyelesaikan temuan kritis #298 di server produksi live `klinik-server-baru` (`43.173.11.79:1403`) di mana tabel `reservation_archives` belum dibuat di PostgreSQL, menyebabkan worker background `ReservationArchivePurge` dan `DailyInvariantMonitor` mencatat error berulang.
- **Eksekusi Sesuai Protokol Server Update Gate**:
  - **Pratinjau Status**: `npx prisma migrate status` mengonfirmasi 1 pending migration: `20261101000000_add_reservation_archive`.
  - **Backup Penuh Database**: Database live `wa_clinic_db` dibackup via `pg_dump -Fc` ke file `/tmp/pre_archive_migration_.dump` (ukuran 9,3 MB).
  - **Penerapan Migrasi**: Menjalankan `docker compose exec -T app npx prisma migrate deploy` secara aman tanpa menyentuh container WAHA atau Meta Pixel CAPI.
  - **Verifikasi**: Skema tabel fisik `reservation_archives` aktif beserta seluruh indeks; `prisma migrate status` menyatakan `Database schema is up to date!` (100 migrations applied); pemindaian log container worker mengonfirmasi 0 error.
  - **Verifikasi Independen (2026-11-03, baca-saja via SSH)**: tabel `reservation_archives` ada dengan 5 indeks; migrasi `20261101000000_add_reservation_archive` tercatat `finished_at = 2026-11-03 01:05:29 UTC`; 100 migrasi terpasang; `prisma migrate status` = up to date; dump 9,3 MB terkonfirmasi **di dalam container postgres** (`/tmp` container, bukan host — hilang bila container di-recreate); log worker memuat 0 error `reservation_archives does not exist` dalam 30 menit dan 24 jam terakhir.
- **Status Isu**:
  - `docs/KNOWN_ISSUES.md` isu **#298** resmi ditandai **`RESOLVED`** (dengan bukti verifikasi independen).
  - `docs/audit/2026-11-02/LAPORAN_VERIFIKASI_ULANG.md` diperbarui dengan hasil eksekusi Fase 5 + §6.1 verifikasi independen dan §8 batas verifikasi.

#### 2026-11-02 - Fix: Remediasi Integritas Audit Sistem (#299 & #300), Stabilisasi Baseline & Matriks Otorisasi RBAC

- **Latar Belakang & Akar Masalah**:
  - Menyelesaikan temuan #299 (laporan audit mengklaim PASS padahal gate regresi gagal karena flakiness timeout dan cakupan test fiktif) dan #300 (error koneksi database pada `DELETE /api/admin/reservation/:id` menipu klien menjadi 404 "Reservation not found").
  - Menstabilkan baseline pengujian vitest di lingkungan eksekusi paralel ribuan test dan memastikan validitas 100% kontrak endpoint admin/staf.
- **Perubahan & Perbaikan Arsitektur**:
  - **Stabilisasi Baseline & Test Suite (Fase 0)**: Menambahkan `testTimeout: 15000` di `vitest.config.ts`. Mengonsolidasikan 3× eksekusi baseline identik (`baseline-run1..run3.json`) menjadi `docs/audit/2026-11-02/baseline-stable.json` dengan tepat 27 kegagalan pre-existing stabil (0 flaky test).
  - **Kontrak DELETE Reservasi Anti-Silent-Failure (Fase 1, #300)**:
    - `src/routes/admin/reservation-dispatch.route.ts:1953-2098`: Menegaskan default DELETE = ARSIP (snapshot 60 hari di `reservation_archives` + hapus baris aktif), `?soft=true` = SOFT-CANCEL (status `cancelled`, baris dipertahankan).
    - Memperbaiki penanganan error DB: database offline kini mengembalikan `503 Service Unavailable` (`DB_UNAVAILABLE`), bukan menipu klien menjadi 404. 404 hanya dikembalikan bila data benar-benar tidak ditemukan di database maupun in-memory fallback store.
    - Menyelaraskan 4 test lama (`follow-up-schedule.test.ts`, `google-calendar.test.ts`, `admin-reservation-cancel-followups.test.ts`, `reservation-silent-failure-audit.test.ts`) dan dashboard `CustomerDatabase.tsx`.
    - Menambahkan test adversarial `tests/unit/reservation-delete-contract.test.ts` (5/5 PASS).
  - **Presisi Usia Kalender (Fase 2, #299-C)**:
    - `src/utils/age-calculator.ts:180-185`: Input usia satuan bulan/tahun dihitung menggunakan aritmetika kalender (`addMonths(refDate, -months)`), menghilangkan rounding off-by-one ("8 bulan" menjadi 7 bulan) dan menjaga presisi desimal 1 angka (`Math.round(...) / 10`).
    - Menyelaraskan ekspektasi di `tests/unit/child-service.test.ts:52` menjadi 6 bulan.
  - **Koreksi Dokumen & Inventaris (Fase 3, #299-D, #299-E)**:
    - `docs/FEATURE_INVENTORY.md` diperbarui menjadi 292 endpoint unik (343 pasangan method+path), 47 model Prisma, 16 enum.
    - Mengoreksi path `tool-masker.ts` di laporan Fase 3 menjadi `src/v3/tools/tool-masker.ts`, mengoreksi status laporan Fase 12 menjadi `PASS DENGAN CATATAN (lihat KOREKSI 2026-11-02)`, serta memperbarui catatan migrasi live di ringkasan audit.
  - **Cakupan Gate Kanonis & Matriks Otorisasi RBAC (Fase 4, #299-F)**:
    - Membuat skrip kanonis `scripts/audit-phase-gates.mjs` berdasar Master Plan §E; seluruh 11 fase lolos 100% (822 test lulus, 0 gagal).
    - Membuat test integrasi baru `tests/integration/admin-staff-authz-matrix.test.ts` memverifikasi 100% dari **313 pasangan method+path** (266 path unik) di bawah `/api/admin/*` dan `/api/staff/*` menolak panggilan tanpa kredensial dengan `401 Unauthorized` atau `403 Forbidden` (dipindai langsung via `app.printRoutes`, tanpa artefak eksternal).
    - Menerbitkan `docs/audit/2026-11-02/LAPORAN_VERIFIKASI_ULANG.md`.
  - **Penutupan Isu (Fase 6)**:
    - Status `docs/KNOWN_ISSUES.md` #299 dan #300 diperbarui menjadi `RESOLVED`.
- **Hasil Terukur & Verifikasi**:
  - Full test suite (`after3.json`, 6.254 tests dalam 754 file) membuktikan kegagalan berkurang dari 27 menjadi 22 (5 fixed pre-existing) dengan **0 regresi baru** (`exit 0`).
  - `npx tsc --noEmit` exit 0 (typecheck bersih).
  - `cd packages/admin-dashboard && npm run check:design && npm run build` exit 0.

#### 2026-11-02 - Audit: Verifikasi Ulang Laporan Audit Fase 0-12 — Status PASS Diturunkan, #299 & #300 Dicatat

- **Latar Belakang & Akar Masalah**:
  - Hasil eksekusi Master Audit Plan v2 (`docs/audit/2026-11-02/`) mengklaim seluruh 13 fase **PASS** dan "0 kegagalan test baru". Verifikasi read-only ulang terhadap artefak (bukan narasi) menemukan klaim tersebut tidak sah.
  - Gate resmi `scripts/audit-baseline-diff.mjs` membandingkan `baseline.json` (31 test gagal) dengan `after.json` (35 test gagal) dan **exit 1** dengan 6 nama test baru, tetapi hasil gate itu tidak pernah ditampilkan di laporan fase maupun ringkasan.
- **Temuan Verifikasi (tanpa mengubah kode runtime)**:
  - **Cakupan per fase tidak sesuai plan**: dari 77 path test yang ditulis di laporan fase, **32 path tidak ada**. Fase 3 hanya menjalankan 3 dari 16 file yang diklaim (13 path fiktif, termasuk `guardrail-pipeline`, `tool-schemas`, `agent-tools`, `persona-rules`); Fase 5 hanya menjalankan `staff-colors.test.ts` (1 dari 7). Ini mengulang cacat A-001 yang seharusnya sudah ditutup Plan v2.
  - **Baseline naik 22 -> 31 tanpa investigasi**: 9 file gagal di luar daftar `KNOWN_ISSUES` #287. Diuji ulang terisolasi, **5 test gagal konsisten** (4x `DELETE /api/admin/reservation/:id` -> 404 vs harap 200, dan `smart-age-matcher` 8 bulan -> 7 bulan).
  - **Klaim "empty migration" tidak dapat dibuktikan**: PostgreSQL lokal & Docker Desktop tidak berjalan, sehingga `prisma migrate diff --from-url` tidak mungkin dieksekusi; sementara #298 menunjukkan skema live justru tidak sinkron.
  - **`docs/FEATURE_INVENTORY.md` bagian 11 belum diperbarui**: masih menulis 117 endpoint / 43 model, sedangkan angka terverifikasi adalah 292 path unik (343 pasangan method+path) / 47 model / 16 enum / 21 worker.
  - **Yang terbukti benar**: `npx tsc --noEmit` exit 0; `npm run security:scan` bersih (8 file); `npm run check:design` + dark parity sesuai baseline; jumlah route/model/enum/worker akurat; `parallel_tool_calls: false` benar berada di Call 1 (`generation-stage.ts:657`); dan gate plan yang sebenarnya (tidak dipakai eksekutor) hijau saat dijalankan ulang - 124 test (fase 3 + 8), 159 test (fase 5 + 6), 85 test (fase 9 + 11).
- **Dokumen yang diperbarui**:
  - `docs/KNOWN_ISSUES.md`: entri **#299** (integritas laporan audit - OPEN/HIGH) dan **#300** (error DB pada DELETE reservasi menyamar jadi 404 - OPEN/MEDIUM).
  - `docs/plans/FIXING_PLAN_AUDIT_INTEGRITY_2026-11-02.md`: rencana perbaikan bertahap Fase 0-6 (baseline stabil, kontrak DELETE, presisi usia, koreksi dokumen, cakupan gate, migrasi live).
  - `docs/changelog/INDEX.md`: diregenerasi.
- **Status**: Laporan audit 2026-11-02 diturunkan dari **PASS** menjadi **PASS DENGAN CATATAN / PARSIAL** sampai gate plan dijalankan ulang dan temuan #299/#300 ditutup. Tidak ada deploy, migrasi, atau perubahan kode runtime pada sesi ini.

#### 2026-11-02 - Audit: Pelaksanaan Tuntas Master Audit Fitur Sistem Fase 0–12, Penemuan #298, dan Rekonsiliasi Inventaris

- **Latar Belakang & Akar Masalah**:
  - Melanjutkan mandat audit menyeluruh terhadap 10 modul sistem bisnis di `docs/FEATURE_INVENTORY.md` sesuai Master Audit Plan v2 (`docs/plans/MASTER_AUDIT_PLAN_FITUR_REVISI_2026-11-02.md`).
  - Memerlukan audit berlapis (arsitektur multi-tenant, gateway WhatsApp, AI V3 pipeline, reservasi homecare, web app staf, live chat CS, marketing CTWA, background crons, integrasi eksternal, dan RBAC keamanan) dengan pembuktian kode nyata (`file:line`), verifikasi unit test, dan inspeksi aman ke server live (`43.173.11.79`).
- **Pelaksanaan & Temuan Utama (Tanpa Perubahan Kode Runtime)**:
  - **Audit Tuntas 13 Fase (Fase 00–12)**: Menghasilkan 13 laporan artefak di `docs/audit/2026-11-02/fase-XX/LAPORAN_FASE_XX.md` dan ringkasan eksekutif `docs/audit/2026-11-02/RINGKASAN_AKHIR_AUDIT_SISTEM.md`.
  - **Temuan Kritis Live Server (KNOWN_ISSUES #298)**: Migrasi skema database `20261101000000_add_reservation_archive` belum dieksekusi di PostgreSQL produksi live, mengakibatkan worker `ReservationArchivePurge` dan `DailyInvariantMonitor` di container live `wa-clinic-bot-worker-1` mencatat error berulang `table public.reservation_archives does not exist`.
  - **Penyelarasan Inventaris Sistem (`FEATURE_INVENTORY.md`)**: Memperbarui angka kuantitatif sistem menjadi 47 Model Prisma, 16 Enum Prisma, 21 Background Worker (15 aktif default, 6 opt-in), 292 Endpoint Unik (343 deklarasi method+path), dan memperbaiki 20 path file yang mengalami drift lokasi (terverifikasi 0 missing path via `scripts/audit-inventory-report.mjs`).
  - **Verifikasi Integritas Arsitektur**:
    - AI Pipeline V3 terbukti atomic routing Call 1 & Call 2 generator (`parallel_tool_calls: false`), dynamic tool masking fisik (`tool-masker.ts`), dan 9 hard code-level guards.
    - Web App Staf dan Live Chat CS 100% patuh `no-native-confirm-alert` via `useUiFeedback`, dan lolos `npm run check:design`.
    - Keamanan RBAC terbukti memproteksi 100% endpoint admin/staff, pemindaian `npm run security:scan` bersih (0 kebocoran), dan skema migrasi drift terbukti berstatus "empty migration".
- **Hasil Terukur & Verifikasi**:
  - Seluruh rangkaian unit test per-fase (Fase 1–11) lulus 100% tanpa regresi baru (`audit-baseline-diff.mjs` PASS).
  - Skema database dan kode runtime dipertahankan aman read-only tanpa modifikasi sembrono di lingkungan produksi.

#### 2026-11-02 - Docs: Revisi Master Plan Audit Fitur ke v2 (Baseline-Diff, Protokol Keselamatan, Fase Keamanan)

- **Latar Belakang & Akar Masalah**:
  - Audit read-only terhadap draf "Master Implementation Plan: Audit Menyeluruh Fitur Sistem" menemukan 15 masalah pada rencana, bukan pada aplikasi. Empat yang kritis: (1) 8 file test di gerbang regresi tidak ada; (2) `npm run check:design` hanya ada di `packages/admin-dashboard`, bukan root; (3) syarat "full suite hijau" mustahil karena 22 kegagalan pre-existing & flaky (#287); (4) protokol "read-only" bertabrakan dengan tugas uji live sementara `.env` lokal memakai `WAHA_MOCK=false`.
  - Rencana juga dibangun di atas inventaris yang sudah drift: 43 model (aktual 47), 117 endpoint (aktual 343 deklarasi route), 4 path guardrail salah folder, dan 5 background worker default mati karena flag env tidak diset.
- **Perubahan Fondasional (dokumen, bukan kode runtime)**:
  - Menambahkan `docs/plans/MASTER_AUDIT_PLAN_FITUR_REVISI_2026-11-02.md` — plan v2 dengan 13 fase (0–12), setiap tugas memiliki ID, kriteria PASS/FAIL, dan bukti; gate regresi memakai nama test riil; DoD memakai *baseline-diff* (`gagal(after) ⊆ gagal(baseline)`) alih-alih "full suite hijau".
  - Menambahkan **Protokol Keselamatan Audit** (M1 statis / M2 bangku uji `WAHA_MOCK=true` / M3 inspeksi server read-only), aturan QA `is_sandbox_test=true`, dan daftar perintah terlarang.
  - Menambahkan **Fase 11 Keamanan & Ketahanan** (matriks otorisasi, secret scan, media access, drift migrasi, restore drill) dan kewajiban memperbarui `docs/KNOWN_ISSUES.md` di DoD.
  - Mencatat temuan baseline sebagai `docs/KNOWN_ISSUES.md` **#297** (OPEN — MEDIUM): drift inventaris, 5 cron default mati, humanizer menyimpang (`WPM=500`, cap 700 ms), dan kontradiksi komentar `BURST_COALESCE_MS`.
- **Hasil Terukur & Verifikasi**:
  - Seluruh klaim plan v2 dirujuk ke `file:line` nyata (mis. `src/app.ts:217-248`, `src/app.ts:136-164`, `src/lifecycle/shutdown.ts:42-89`, `src/v3/agent/pipeline/generation-stage.ts:657`).
  - Daftar test gate divalidasi terhadap 752 file `tests/**/*.test.ts` yang ada.
  - Tidak ada kode runtime, skema, atau konfigurasi produksi yang diubah; tidak ada build/deploy yang dijalankan pada sesi ini.

#### 2026-11-01 - Fix: Koreksi Baris Awal Tab Bulan Baru Google Sheets dan Eliminasi Gap Baris Kosong

- **Latar Belakang & Akar Masalah**:
  - Pada pembukaan bulan November 2026 di Google Spreadsheet tab `Nov`, data pasien pertama (Hidayatus Sholikhah) dan kedua (Bunda Ananda) terinput melompat ke baris 97 dan 98, meninggalkan baris 2 s/d 96 kosong melompong (gap 95 baris kosong di bawah header).
  - Investigasi akar masalah menemukan bahwa metode `appendRow` sebelumnya mengandalkan API bawaan Google Sheets `spreadsheets.values.append` dengan `insertDataOption: 'INSERT_ROWS'`. Karena tab `Nov` diduplikasi dari tab `okt` yang memiliki riwayat 96 baris terformat, API Google Sheets mendeteksi baris 1 s/d 96 sebagai bounding box "tabel yang sudah ada" (karena adanya sisa formatting/border sel), sehingga menempelkan baris baru setelah baris 96 yaitu di baris 97.
- **Perubahan Fondasional & Arsitektur**:
  - **Relokasi Data Tab `Nov`**: Data baris 97 (Hidayatus Sholikhah) dipindahkan ke baris 2, dan data baris 98 (Bunda Ananda) dipindahkan ke baris 3 lengkap dengan rumus hyperlink bukti bayar dan nilai numeriknya. Baris 97–98 dibersihkan.
  - **Sinkronisasi Database**: Mengupdate penunjuk baris di PostgreSQL (`Reservation.sheets_row_index`) untuk kedua reservasi menjadi 2 dan 3, menjaga konsistensi sinkronisasi masa depan.
  - **Algoritma Penambahan Baris Deterministik (`sheets-client.ts`)**: Mengganti pemanggilan `values.append` dengan pemindaian Kolom A (Tanggal) untuk menemukan baris kosong pertama nyata (mulai dari baris 2). Penulisan data dilakukan langsung ke baris target menggunakan `values.update` (`A${targetRow}:P${targetRow}`). Sistem kini kebal terhadap sisa metadata formatting/border pada sheet hasil duplikasi template, menjamin data pasien selalu mengisi rapat mulai dari baris 2, 3, 4, dst.
- **Hasil Terukur & Verifikasi**:
  - `npm run build` exit 0 (TypeScript kompilasi 100% bersih).
  - Vitest `sheets-rekapan-formatter.test.ts` & `sheets-sync.service.test.ts`: 59 tests passed 100% green.
  - Verifikasi langsung pada Google Sheets API mengonfirmasi tab `Nov` baris 2 & 3 terisi sempurna, dan baris 95–100 kosong.
  - File kompilasi terdeploy dan aktif di container live `wa-clinic-bot-app-1` dan `wa-clinic-bot-worker-1`.

#### 2026-10-31 - Fix: Penuntasan Fondasional Split-Brain Alamat Customer, Dual-Write Kelurahan/Kecamatan, dan Cluster Healing Pass 4

- **Latar Belakang & Akar Masalah**:
  - Pada kasus reservasi customer Bunda Haniyyah (`6287788800765`), terjadi duplikasi kartu alamat (split-brain) di buku alamat customer (`customer_addresses`). Satu kartu kosong tanpa jalan terbuat saat parsing form teks awal (`Kec : pacar Keling, Tambaksari`), dan kartu kedua terbuat saat customer mengirimkan shareloc GPS.
  - Investigasi akar masalah menemukan 4 kelemahan sistemik:
    1. Input teks kecamatan majemuk (`pacar Keling, Tambaksari`) ditelan mentah tanpa dekomposisi hierarki kelurahan/kecamatan.
    2. Celah dual-write pada seam update lokasi (`CustomerService.updateCustomerLocation`): kolom `customers.kelurahan` diperbarui menggunakan hasil pemisahan komposit, namun penulisan entri buku alamat (`customer_addresses`) dan memori fallback masih menggunakan nilai mentah `data.kelurahan` (menghasilkan inkonsistensi data).
    3. Parser reservasi WhatsApp membuang nilai `kelurahan` hasil ekstraksi form teks karena pemanggil di `machine.ts` dan `webhook.route.ts` masih mengoper `kelurahan: undefined`.
    4. Pencocokan alamat lama (`addressesMatch`) mensyaratkan token kecamatan yang kaku, sehingga kartu kosong historis dengan kecamatan majemuk gagal di-merge saat pin GPS masuk.
- **Perubahan Fondasional & Arsitektur**:
  - **Dekomposisi Wilayah Komposit & Token Matching (`splitWilayahComposite` & `wilayahTokenMatch`)**: Menambahkan fungsi pemecah wilayah komposit cerdas yang memilah kelurahan dan kecamatan resmi, serta pencocokan token simetris berbasis delimiter koma/garis-miring pada domain `customer-address.ts` dan cermin frontend `addressMatch.ts`.
  - **Integritas Dual-Write Seam Lokasi (`CustomerService`)**:
    - Mengeliminasi dynamic `require` rapuh dalam try-catch, digantikan top-level import `splitWilayahComposite`.
    - Menjamin nilai bersih `safeKelurahan`, `safeKecamatan`, dan `safeKota` tertulis konsisten baik ke tabel `Customer`, `CustomerAddress` (`writeLoc`), `location_history`, maupun fallback in-memory test runner.
    - Menjaga sinkronisasi field legacy `preferences.full_address` berdampingan dengan `preferences.address`.
  - **Penerusan Parameter Parser (`reservation-text-parser.ts`, `machine.ts`, `webhook.route.ts`)**:
    - Memperbaiki urutan pemeriksaan label komposit (label `kec` diproses sebelum pencocokan longgar `kel`).
    - Meneruskan `parsed.kelurahan || undefined` pada state-machine dan webhook intake form WhatsApp.
  - **Healing Alamat Pass 4 (`heal-customer-addresses-split-brain.ts`)**:
    - Menambahkan Pass 4 untuk mendeteksi dan menggabungkan kartu hantu (kartu tanpa jalan/GPS namun cocok secara wilayah) ke kartu GPS valid.
    - Mengekstrak fungsi klaster murni `clusterAddressesWithPass4` dengan pengujian unit komprehensif.
  - **Sinkronisasi Landing Route & Docker Worker**:
    - Menyelaraskan perbaikan sanitasi tracking prefix di `src/routes/landing.route.ts` ke git master.
    - Menghapus stale `stash@{0}` dan memastikan keselarasan kontainer worker dengan image terbaru.
- **Hasil Terukur & Verifikasi**:
  - `npm run build` exit 0 (TypeScript kompilasi 100% bersih).
  - 38/38 unit tests hijau di 4 suite pengujian alamat: `wilayah-composite-split.test.ts` (10 tests), `heal-address-pass4.test.ts` (4 tests), `customer-saved-addresses-enrichment.test.ts` (7 tests), `dashboard-address-match-parity.test.ts` (17 tests).
  - Data Bunda Haniyyah di database produksi diverifikasi rapi dan tepat memiliki 1 kartu alamat primer terintegrasi.

#### 2026-10-30 - Feat: Catatan Sel (Cell Note) Otomatis di Kolom Total Rekapan Spreadsheet saat Nominal Transfer Mismatch

- **Latar Belakang & Akar Masalah**:
  - Pengguna membutuhkan indikator catatan ketika nominal transfer yang dikirim customer berbeda dengan total tagihan resmi (layanan + ongkir - diskon).
  - Namun, penulisan teks langsung di dalam sel Kolom I (Total) akan merusak tipe data angka menjadi teks dan mematahkan rumus kalkulasi klinik seperti `=SUM(I2:I)` atau formula rekap keuangan lainnya.
- **Perubahan Fondasional & Arsitektur**:
  - **Cell Note Google Sheets API (`setCellNote`)**: Menambahkan method `setCellNote` pada `SheetsGateway` dan implementasi `GoogleSheetsGateway` menggunakan `spreadsheets.batchUpdate` dengan perintah `updateCells` yang dibatasi hanya pada `fields: "note"`. Nilai data sel (`userEnteredValue`) tetap berupa angka numerik murni (`numberValue`) tanpa tersentuh sedikit pun, sehingga rumus `=SUM()` aman 100%.
  - **Format Keterangan Selisih (`resolveTotalCellNote`)**:
    - Kurang bayar: `⚠️ Nominal transfer: Rp X (Kurang Rp Y)`
    - Lebih bayar: `Nominal transfer: Rp X (Lebih Rp Y)`
    - Tepat / tanpa nominal transfer: string kosong (catatan dikosongkan/dibersihkan).
  - **Integrasi Otomatis Outbox Sync (`sheets-sync.service.ts`)**: Sinkronisasi reservasi (baik saat insert maupun update) kini otomatis memeriksa `receipt_amount` vs total kalkulasi dan menempelkan/membersihkan note pada Kolom I.
  - **Backfill Tab `okt`**: 9 baris reservasi di tab `okt` yang memiliki perbedaan transfer vs total berhasil diberi catatan sel secara otomatis (Row 110, 111, 112, 114, 116, 126, 129, 142, 143).
- **Hasil Terukur & Verifikasi**:
  - `npm run build` exit 0 (TypeScript kompilasi 100% bersih).
  - Vitest `tests/unit/sheets-rekapan-formatter.test.ts` (40 tests) & `tests/unit/sheets-sync.service.test.ts` (19 tests) = 59 tests passed 100% green.
  - Verifikasi langsung via Google Sheets API pada sel `okt!I110`, `I111`, `I142`, `I143`: `userEnteredValue: { numberValue: 90000 }`, `formattedValue: Rp90.000`, `note: ⚠️ Nominal transfer: Rp ...`. Nilai numerik 100% terjaga utuh.
  - Container `wa-clinic-bot-app-1` dan `wa-clinic-bot-worker-1` di-restart dengan sukses dan berjalan normal di live server.

#### 2026-10-30 - Feat: Hyperlink Bukti Pembayaran Otomatis di Kolom Metode Bayar Google Spreadsheet

- **Latar Belakang & Akar Masalah**:
  - Pengguna membutuhkan akses cepat untuk memeriksa foto bukti bayar/transfer langsung dari rekapan Google Spreadsheet tanpa harus mencari manual di riwayat chat atau database.
  - Foto bukti pembayaran dari WhatsApp tersimpan di folder privat `/media/inbound/` yang menuntut cookie sesi login admin (`401 Unauthorized` jika dibuka langsung tanpa login dari tautan luar).
- **Perubahan Fondasional & Arsitektur**:
  - **Endpoint Publik Bukti Bayar (`GET /proof/:reservationId`)**: Dibuatkan route aman publik di `src/routes/media.route.ts` yang melayani stream foto bukti transfer hanya untuk file yang sah tercatat di `Reservation.proof_url`. Akses gambar langsung terbuka di tab baru tanpa login, menjaga privasi file WhatsApp lainnya tetap terlindungi.
  - **Formula Hyperlink Otomatis Kolom L (`row-formatter.ts`)**: Kolom L (Metode Bayar) kini otomatis diformat dengan `=HYPERLINK("https://app.kalababyspa.online/proof/{id}"; "{label}")` jika reservasi memiliki bukti bayar. Menghormati format locale Indonesia (`in_ID`) dengan pemisah titik-koma (`;`), serta meng-escape tanda kutip ganda. Jika tidak ada bukti, tetap teks polos tanpa formula.
  - **Backfill Tab `okt`**: 54 baris reservasi di tab `okt` yang memiliki bukti bayar di database berhasil diperbarui menjadi tautan aktif melalui batchUpdate Google Sheets API.
- **Hasil Terukur & Verifikasi**:
  - `npm run build` exit 0 (TypeScript kompilasi 100% bersih).
  - Vitest `tests/unit/sheets-rekapan-formatter.test.ts` & `tests/unit/sheets-sync.service.test.ts`: 53 tests passed (100% green).
  - Uji curl live endpoint `https://app.kalababyspa.online/proof/:id` mengembalikan HTTP/2 200 `content-type: image/jpeg` dengan cache HTTP.

#### 2026-10-30 - Refactor & Polish: Header Sticky 1 Baris Bersih & Eliminasi Kontrol Zoom pada Kalender Hari

- **Latar Belakang & Akar Masalah**:
  - Pada iterasi awal, header kalender harian di DayScheduleGrid.tsx memuat baris kedua berisi tombol zoom dan tombol redundan + Tambah di Tanggal Ini. Pengguna meminta baris kedua dihilangkan, tombol + dihapus, serta seluruh kontrol zoom in / zoom out dihilangkan agar kanvas kalender murni dan bersih tanpa widget yang menghalangi.
- **Perubahan Fondasional & Arsitektur**:
  - **Header Sticky 1 Baris Murni**: Header sticky disederhanakan menjadi 1 baris bersih (~38px - 40px) tanpa baris kedua. Sisi kiri menampilkan tulisan tanggal (Jum, 30 Okt 2026 di mobile, Jumat, 30 Oktober 2026 di desktop), dan sisi kanan menampilkan kontrol view hari itu (< Hari Ini > [📅]).
  - **Hapus Tombol & Kontrol Redundan**: Menghapus tombol + Tambah di Tanggal Ini serta mengeliminasi seluruh kontrol zoom in/out (baik dari header maupun floating widget) sehingga tampilan kalender harian menjadi minimalis, bersih, dan bebas distraksi.
- **Hasil Terukur & Verifikasi**:
  - 
pm --prefix packages/admin-dashboard run check:design exit 0 (hex 287/287, paritas dark: bgWhite=1, palette=0).
  - 
pm --prefix packages/admin-dashboard run build exit 0 (13,22 detik). Bundle size DayScheduleGrid menyusut signifikan ke 21,93 kB.
  - Unit tests 	ests/unit/calendar-*.test.ts (27 tests) 100% passed.

#### 2026-10-30 - Feat: Sticky Floating Day & Date Navigation pada Tampilan Hari Kalender Reservasi (Mobile)

- **Latar Belakang & Akar Masalah**:
  - Pada tampilan hari (*Day View*) di halaman Reservations & Calendar (/admin/reservations), tombol navigasi tanggal (< Hari Ini > [📅]) berada di kartu header paling atas dan hanya menampilkan bulan/tahun, sedangkan tulisan hari dan tanggal lengkap berada di dalam kanvas kalender harian DayScheduleGrid.tsx.
  - Pada layar mobile, saat pengguna men-scroll ke bawah untuk memeriksa jadwal jam (misal 10:00, 13:00, 16:00), seluruh header terdorong hilang ke atas layar sehingga pengguna kehilangan konteks tanggal dan kesulitan berpindah hari tanpa harus men-scroll balik ke puncak halaman.
  - Selain itu, wrapper DayScheduleGrid.tsx memiliki kelas overflow-hidden yang memblokir position: sticky anak untuk mengambang terhadap scrolling container halaman di browser mobile.
- **Perubahan Fondasional & Arsitektur**:
  - **Sticky Floating Navigation Bar**: DayScheduleGrid.tsx kini memiliki header sticky (sticky top-[calc(3rem+env(safe-area-inset-top,0px))] md:top-[calc(3.25rem+env(safe-area-inset-top,0px))] z-30) dengan latar g-surface/95 dark:bg-surface/95 backdrop-blur-md border-b border-divider shadow-xs.
  - **Satu Kesatuan Informasi & Kontrol**: Sisi kiri menampilkan tulisan hari & tanggal yang proporsional dan responsif (	ext-xs sm:text-lg text-ink font-extrabold capitalize, disingkat otomatis di HP sempit), sedangkan sisi kanan menyematkan kontrol navigasi < (kemarin), Hari Ini, > (besok), dan [📅] (datepicker lompat tanggal instan).
  - **Eliminasi Redundansi**: Di Reservations.tsx, kontrol navigasi tanggal di kartu header paling atas kini otomatis disembunyikan di mobile saat iewMode === 'day' (hidden sm:flex), sehingga tidak muncul dobel sebelum layar di-scroll.
  - **Koreksi CSS Boundary**: Mengubah overflow-hidden pada wrapper DayScheduleGrid menjadi overflow-visible sm:overflow-hidden sehingga sticky floating berfungsi 100% mulus di Safari iOS dan Chrome Android.
- **Hasil Terukur & Verifikasi**:
  - 
pm --prefix packages/admin-dashboard run check:design exit 0 (hex 287/287, paritas dark: bgWhite=1, palette=0).
  - 
pm --prefix packages/admin-dashboard run build exit 0 (12,49 detik).
  - Unit tests 	ests/unit/calendar-*.test.ts (27 tests) 100% passed.

#### 2026-10-29 - Refactor: Konsolidasi Komponen Input Kanonis, Adopsi StatusChip, dan Ekstraksi Komponen Bersama VoiceNotePlayer (Penutupan Utang #290 & #288)

- **Latar Belakang & Akar Masalah**:
  - Setelah migrasi Design System v2, tersisa utang desain di Issue #290: (1) kelas styling input form diulang manual puluhan kali tanpa Single Source of Truth; (2) komponen primitif `StatusChip` belum memiliki konsumen aktif di antarmuka tabel reservasi/kunjungan; (3) komponen audio player `VoiceNotePlayer` (155 baris) terduplikasi identik antara dua file raksasa `LiveChatMonitor.tsx` dan `StaffToday.tsx`.
- **Perubahan Fondasional & Arsitektur**:
  - **Konsolidasi Komponen Input**: `src/components/ui/Fields.tsx` kini mengekspor kelas kanonis `FIELD_INPUT_BASE`, `FIELD_INPUT_SURFACE`, `FIELD_TEXTAREA_BASE`, `FIELD_SELECT_BASE`, serta menambahkan prop `variant: 'surface' | 'surface-2'` pada `<Input>`, `<Select>`, `<Textarea>`. Modul form (seperti `CustomerEditForm`) mengadopsi konstanta kanonis ini sebagai Single Source of Truth.
  - **Adopsi Kanonis `StatusChip`**: `StatusChip` kini resmi dikonsumsi aktif oleh `Reservations.tsx` (pada fungsi `getStatusBadge` terhubung dengan `reservationStatusToTone`) dan `TodayTreatments.tsx` (pada status task selesai, otw, dan akan datang).
  - **Ekstraksi Komponen Bersama `VoiceNotePlayer`**: Menghapus duplikasi kode (155 baris) dari `LiveChatMonitor.tsx` dan `StaffToday.tsx` menjadi satu komponen terpusat di `src/components/common/VoiceNotePlayer.tsx`.
- **Hasil Terukur & Verifikasi**:
  - `npm run check:design` exit 0 (hex 287/287, paritas dark: bgWhite=1, palette=0).
  - `npm run build` (packages/admin-dashboard) exit 0 (12,48 detik).
  - Bundle size `LiveChatMonitor` menyusut dari 296,56 kB ke 293,56 kB; `StaffToday` menyusut dari 175,62 kB ke 172,83 kB; `Reservations` menyusut dari 70,54 kB ke 69,62 kB.
  - `tests/unit/status-tone.test.ts`, `tests/unit/staff-colors.test.ts`, `tests/unit/customer-map-utils.test.ts`, `tests/unit/typing.test.ts` 100% lulus.
  - Issue #290 resmi ditutup (**CLOSED**).

#### 2026-10-29 - Fix: Kontras WCAG AA Dipenuhi, Warna Status Jadi Satu Sumber, dan CSS Legacy Dibersihkan (Fase 3)

- **Latar Belakang & Akar Masalah**:
  - Tiga utang visual tersisa setelah Fase 1 & 2. Pertama, **kontras mode terang gagal WCAG AA**: `--c-ink-3` hanya **3,05:1** di atas `surface` (2,72:1 di atas `app`) dan `--c-accent` hanya **4,37:1** di atas `--c-accent-soft` — ambang teks normal 4,5:1. Teks sekunder (1.156 pemakaian `text-ink-3`) praktis tidak terbaca bagi pengguna low-vision.
  - Kedua, **warna status punya dua sumber kebenaran**: `src/utils/statusTone.ts` memetakan status → tone, tetapi `ReservationStatusIcon` punya peta kelas warnanya sendiri (`pillClass`) yang ditulis ulang dari nol. Satu status bisa tampil beda warna antar komponen.
  - Ketiga, **layer CSS `.wa-*` (44 baris, 11 kelas)** masih menyimpan nilai hex arbitrer; 9 di antaranya sudah tidak dipakai sama sekali.
- **Arsitektur & Perubahan Fondasional**:
  - **Token kontras (light saja — dark sudah lulus 4,68–15,79)**:
    - `--c-ink-3`: `134 150 160` → `95 111 121` → **3,05 → 5,20:1** (surface), 4,97:1 (surface-2), 4,64:1 (app).
    - `--c-ink-2`: `84 101 111` → `71 85 94` → 7,70:1. Digelapkan agar hierarki tiga tingkat `ink` / `ink-2` / `ink-3` tetap terpisah jelas setelah `ink-3` digelapkan (tanpa ini keduanya nyaris menyatu).
    - `--c-accent-soft`: `232 245 242` → `238 249 246` → `accent` di atasnya **4,37 → 4,55:1**. Dipilih mencerahkan latar chip, bukan mengubah warna brand `--c-accent`, agar tombol utama tidak berubah.
  - **Satu sumber warna status**: berkas baru `src/lib/statusTones.ts` memuat tipe `StatusTone`, peta `TONE_STYLES` (bg/text/line/ring/dot per nada), serta `toneChipClass()` dan `toneRingClass()`. `StatusChip` dan `ReservationStatusIcon` kini hanya **menerima** tone — tidak lagi mendefinisikan warna. Tipe `StatusTone` dipindah ke sini untuk menghapus impor melingkar.
  - **`ReservationStatusIcon` memakai `reservationStatusToTone`**: warna seluruh pill status kalender (harian & mingguan) kini berasal dari seam kanonis. Sekaligus memperbaiki 3 perilaku yang dulu salah: `en_route`/`otw` dulu tampil sebagai ikon peringatan dengan label mentah `"en_route"` (kini ikon navigasi + "Menuju lokasi pasien"), status kapitalisasi campur dulu jatuh ke `default` (kini dinormalisasi), dan `rejected` dulu tampil kuning (kini `danger`).
  - **Semantik `paid` dibuat tri-state**: `true` = lunas, `false` = sistem yakin belum lunas, `undefined` = tidak diketahui. `DayScheduleGrid`/`WeekScheduleGrid` sekarang mengirim `undefined` saat `purchase_occurred_at` kosong — karena **kolom kosong bukan bukti "belum lunas"**; mengirim `false` akan memunculkan tuduhan "Belum lunas" pada data lama.
  - **CSS legacy dihapus**: layer `.wa-input`, `.wa-select`, `.wa-textarea`, `.wa-modal-*`, `.wa-badge-*` dibuang. Dua pemakaian terakhir (`CustomerLabels.tsx`) dimigrasikan ke pola kelas input kanonis bertoken yang sudah dominan di kode.
  - **Keputusan D-5 (opsi c)**: `StitchShowcase.tsx` dikecualikan **permanen dengan nama** (`EXCLUDED_FILES` di `check-dark-parity.mjs`) + alasan tertulis, bukan dengan menaikkan angka baseline. Gerbang juga memverifikasi pengecualian tidak basi (gagal bila file sudah tidak ada).
- **Hasil Terukur**:
  - Kelas palet tanpa `dark:`: **98 → 0** (baseline paritas kini 0 di semua file).
  - Hex hardcode dashboard: **340 → 287** (baseline token diperbarui).
  - Kontras light: `ink-3` 3,05 → **5,20:1**; `ink-2` 7,70:1; `accent`/`accent-soft` 4,37 → **4,55:1** — semua lulus AA.
  - `npm run build` exit 0 · `npm run check:design` exit 0 (hex 287/287, paritas bgWhite=1 palette=0) · `tests/unit/status-tone.test.ts` lulus (10 kasus, termasuk invarian `TONE_STYLES` anti-hex/palet).
  - Dokumen rusak akibat find-replace `order` → `border` (2 baris) diperbaiki; klaim usang #288 item 3–4 diverifikasi ulang (kini 0 temuan).

#### 2026-10-29 - Test: Kontrak Test Design System Diperbarui ke Token + `paid` di `statusTone` Diaktifkan (Fase 2)

- **Latar Belakang & Akar Masalah**:
  - Setelah migrasi semantik 1.971 kelas palet (Fase 1), dua file test masih mengunci **nilai hex lama** dan satu utilitas menyimpan parameter yang tidak pernah dibaca. Akibatnya suite tidak pernah bisa hijau meski kode sudah benar: `tests/unit/staff-colors.test.ts` menuntut setiap tema punya `dark:bg-`, `tests/unit/customer-map-utils.test.ts` menuntut `#008069`/`#ffffff`/`#94a3b8`/`#2563eb` — total **7 assertion** gagal.
  - Ini bukan regresi baru, melainkan **kontrak test yang basi**: test menguji *implementasi* (nilai warna), bukan *invarian* (warna wajib bertoken dan aman di dua mode).
- **Perubahan**:
  - **`tests/unit/customer-map-utils.test.ts`**: ekspektasi hex diganti konstanta token (`rgb(var(--c-ink-3))`, `rgb(var(--c-accent))`, `rgb(var(--c-info))`, `rgb(var(--c-surface))`). Dua invarian baru: (a) `markerColor` tidak boleh mengembalikan hex dan wajib salah satu dari tiga token status; (b) semua `borderColor` dari `locationVisual` wajib berformat `rgb(var(--c-*))`. Assertion `borderColor` untuk `estimated_area` (`rgb(var(--c-ink-2))`) ditambahkan — sebelumnya tidak diuji.
  - **`tests/unit/staff-colors.test.ts`**: klaim "wajib ada `dark:bg-`" diganti invarian sebenarnya — (a) tanpa hex, (b) setiap kelas latar wajib punya `bg-*`, (c) **jika** memakai hue palet mentah **maka** wajib berpasangan `dark:bg-`. Token semantik (`bg-fill-1`, `bg-strong`) lolos tanpa perlu `dark:`.
  - **`src/utils/statusTone.ts`**: parameter `paid` yang sebelumnya diabaikan kini berfungsi — `completed` + lunas → `success`, `completed` + belum lunas → `caution` (perlu penagihan), `completed` tanpa info pembayaran → `neutral`. Status non-`completed` tidak terpengaruh.
  - **`tests/unit/status-tone.test.ts` (baru)**: 7 kasus — status kanonik, variasi penulisan/alias legacy (`OTW`, `on_the_way`, `  CONFIRMED `), status kosong/tak dikenal, tiga semantik `paid`, dan pembuktian `paid` tidak boleh mengubah status lain.
- **Temuan Audit yang Ditutup dengan Bukti Empiris**:
  - Kekhawatiran "`var()` tidak resolve di atribut presentasi SVG" (Leaflet `L.circleMarker`, Recharts) **terbukti tidak benar**. Diuji di Chromium: `<circle fill="rgb(var(--c-accent))">` → `getComputedStyle().fill === "rgb(0, 168, 132)"`, identik dengan jalur inline `style`. Tidak diperlukan jalur resolusi token → hex saat runtime.
  - `reservationStatusToTone` ternyata **belum punya konsumen** (`git grep` = 0). Seam-nya kini benar & teruji, tetapi belum tersambung ke UI — dicatat di KNOWN_ISSUES #289 sebagai pekerjaan Fase 3.
- **Hasil Verifikasi**:
  - `npx vitest run tests/unit/staff-colors.test.ts tests/unit/customer-map-utils.test.ts tests/unit/status-tone.test.ts` → **3 file lulus, 0 gagal**.
  - `npm run build` (dashboard) exit 0 · `npm run build` (root, `tsc`) exit 0.
  - `npm run check:design` exit 0 — hex 340/340, paritas bgWhite=1 palette=98 (tidak berubah).

#### 2026-10-29 - Fix: Paritas Mode Gelap Dipulihkan — Migrasi Semantik 1.971 Kelas Palet & 362 `bg-white`

- **Latar Belakang & Akar Masalah**:
  - Audit pasca-eksekusi design system v2 menemukan regresi kritis: 201 aturan `.dark` di `index.css` sudah dihapus, tetapi migrasi kelasnya belum selesai. Terukur **390 baris** `bg-white` tanpa `dark:` dan **1.005 baris** kelas palet mentah (`emerald/amber/rose/sky/slate/...`) tanpa pasangan mode gelap di 65 file.
  - Dampak terukur (WCAG): `text-emerald-800` di atas permukaan gelap `#111b21` = **2,27:1**, `text-amber-800` = 2,46:1, `text-slate-600` = 2,30:1 — jauh di bawah ambang 4,5:1. Tema gelap praktis tidak terbaca di modul yang belum termigrasi.
  - Penambalan `dark:` per baris ditolak karena hanya menduplikasi kosakata warna. Dipilih solusi fondasional: **menghapus kosakata palet paralel** dengan memetakannya ke token semantik.
- **Temuan Kunci yang Memungkinkan Solusi Fondasional**:
  - Token status di `index.css` ternyata **identik** dengan palet Tailwind pada mode terang: `--c-success-soft` = `emerald-50`, `--c-success-line` = `emerald-200`, `--c-warning-soft/line` = `amber-50/200`, `--c-info-*` = `blue-50/200`, `--c-danger-*` = `rose-50/200`, `--c-caution-*` = `orange-50/200`. Karena itu pemetaan tidak mengubah tampilan mode terang sama sekali, sekaligus benar di mode gelap.
- **Arsitektur & Perubahan**:
  - **Token baru — State Interaksi Semantik**: `--c-{success,info,warning,caution,danger,violet}-hover` (light + dark). Tanpa ini, pemetaan `bg-amber-600 hover:bg-amber-700` akan kolaps menjadi satu warna dan menghapus umpan balik hover pada 214 varian state.
  - **Token baru — `violet`**: `--c-violet{,-soft,-line,-hover}` menutup 98 kemunculan `purple/violet` yang sebelumnya tidak punya token (hue gap).
  - **Token baru — `on-solid`**: `--c-on-solid` = putih di light, `#0b141a` di dark. Dipakai untuk konten di atas permukaan warna solid, karena token solid di mode gelap justru terang dan `text-white` di atasnya hanya mencapai ~2,5:1. Menggantikan `text-white` di 61 baris (25 file).
  - **Migrasi 1A (`bg-white` → `bg-surface`)**: 362 penggantian. Light mode tidak berubah (surface = `#ffffff`), dark mode kini ikut tema. Sisa 1 kemunculan disengaja: thumb `ToggleSwitch.tsx` memang harus putih di kedua mode.
  - **Migrasi 1B (palet → token)**: 1.971 penggantian di 66 file (125 file tersentuh total). Aturan pemetaan tunggal: `bg-{hue}-50/100` → `-soft`, `bg-{hue}-200` → `-line`, `bg-{hue}-500+` → DEFAULT; `border-{hue}-<=300` → `-line`; `text-{hue}` → DEFAULT; varian `hover/active/focus` shade ≥600 → `-hover`. Hue netral (`slate/gray/zinc/stone`) dipetakan ke `surface-2`/`fill-1`/`fill-2`/`divider`/`strong`/`ink-2`/`ink-3`.
  - **Koreksi salah-petakan yang terdeteksi sebelum commit**: 3 tombol abu-gelap (`bg-slate-700`/`bg-gray-700` + `text-white`) sempat kolaps ke `bg-fill-2` (terang) sehingga teks putih tak terbaca. Diperbaiki menjadi `bg-ink-2` + `text-on-solid` yang berinversi benar di dua mode. Umpan balik hover yang melemah (`bg-warning hover:bg-warning/90`) juga dibetulkan ke `-hover`.
- **Gerbang Regresi Baru**:
  - `scripts/check-dark-parity.mjs` (`npm run check:dark-parity`): menghitung per file `bg-white` tanpa `dark:` dan kelas palet tanpa `dark:`, membandingkan ke `scripts/dark-parity-baseline.json` yang **hanya boleh turun** (ratchet). Sudah diuji negatif: file probe dengan pelanggaran → exit 1; file probe bersih → exit 0.
  - `check-design-tokens.mjs` diperluas memindai `src/index.css` (komentar di-strip) — sebelumnya 71 nilai hex di CSS sama sekali tidak terjaga.
  - `npm run check:design` menjalankan kedua gerbang sekaligus.
- **Hasil Terukur**:
  - `bg-white` tanpa `dark:`: **390 → 1** (sengaja).
  - Kelas palet tanpa `dark:`: **1.005 baris → 98 kemunculan di 1 file** (`StitchShowcase.tsx`, menunggu keputusan D-5 — lihat KNOWN_ISSUES #289).
  - `npm run build` exit 0 tanpa warning CSS; `npm run check:tokens` exit 0; `npm run check:dark-parity` exit 0.
  - Catatan angka token: baseline hex naik dari 269 → 340 **bukan karena warna baru ditambahkan**, melainkan karena `src/index.css` (71 hex non-komentar, mayoritas layer `.wa-*` legacy) kini ikut dipindai.

#### 2026-10-29 - Feat: Tuntas Migrasi Seluruh UI ke Design System Kanonis v2 (Batch B1 s.d. B9 & Pembersihan CSS Legacy)

- **Latar Belakang & Akar Masalah**:
  - UI frontend sebelumnya memiliki 13.579 kemunculan warna hex hardcoded di 105 file, 201 aturan override .dark rapuh di index.css, serta inkonsistensi kontras (hitam pekat #000 di beberapa view dark mode).
  - Tanpa sistematisasi, perubahan warna atau tema memicu regresi visual dan bug tampilan tidak seragam antar modul.
- **Arsitektur & Perubahan Fondasional**:
  - **Batch B1 (Single Source of Truth Recharts & Common)**: Menghadirkan src/lib/chartTheme.ts untuk unifikasi palette Recharts (--c-d1..--c-d8, axis, grid, tooltip).
  - **Batch B2 (Kalender & Staff Colors)**: Migrasi src/utils/staffColors.ts dan 10 modal/grid kalender (CreateReservationModal, DailyScheduleModal, DayScheduleGrid, WeekScheduleGrid, MonthScheduleGrid, QuickHoldModal, StaffColorLegend, dll.) ke semantic tokens.
  - **Batch B3 (Modals)**: Migrasi seluruh modal transaksi (InvoiceGeneratorModal, CustomerEditForm, ReservationDetailModal, ChatHistoryModal, ExternalIntegrationModal) ke bg-surface, bg-content, bg-bubble-*.
  - **Batch B4 (Settings Panels)**: Migrasi 12 panel pengaturan di src/components/settings/ (AiModelSettingsPanel, AiRouterPanel, AppearancePanel, DailyReportPanel, GoogleIntegrationPanel, InstallAppPanel, MetaCapiPanel, MqlSettingsPanel, PaymentInfoPanel, PricelistImagePanel, PricelistPromoPanel, WhatsAppProviderPanel).
  - **Batch B5 (Halaman Tenant)**: Migrasi 20 halaman operasional klinik (AiPersona, ClinicServices, KnowledgeBase, StaffManagement, Debug, AiSandbox, FollowUpQueue, MetaCapiQueue, MetaClickCatcher, ChatExport, ChatMigration, CustomerService, DeliveryTiers, FollowUpTemplates, LandingPage, QuickReplies, Settings, TelegramIntegration, CustomerLabels).
  - **Batch B6 (Data & Transaksi Utama)**: Migrasi CustomerDatabase, Reservations, TodayTreatments, FinancialAnalytics, serta subkomponen CustomerFollowUpSection, AddressBookDrawer, dan CustomerMapTab.
  - **Batch B7 (Suite LiveChat)**: Migrasi LiveChatMonitor, LiveChatComposer, LiveChatDispatchWidget, DispatchMapModal, MessagePinBanner, HiddenMessageStrip, dan AiOffStrip.
  - **Batch B8 (Portal Staf Bidan)**: Migrasi StaffToday, StaffLogin, OtwConfirmModal, NavigationPreflightModal, dan StaffProtectedRoute.
  - **Batch B9 (Shell, Auth, Copilot, Maps & Meta-Performance)**: Migrasi Layout.tsx, Login.tsx, AdminCopilotPanel, FleetMapModal, App.tsx, 7 komponen common/*, serta 11 komponen analitik di meta-performance/*.
  - **Fase 5 (Pembersihan Override Legacy & Optimasi Bundle)**: Menghapus 318 baris aturan .dark .bg-[#...] manual dari src/index.css. Ukuran CSS berkurang 18 kB (dari 188 kB ke 170 kB) dan JS berkurang.
  - **Kepatuhan Kontrak Nol Hex**: Seluruh modul operasional di .tsx kini bebas hex hardcode; sisa 269 hex hanya berada di kanvas referensi StitchShowcase.tsx, palet dinamis DB CustomerLabels.tsx, canvas watermark JPEG imageWatermark.ts, dan meta theme color di ThemeContext.tsx.
- **Gerbang Regresi**:
  - npm run check:tokens --prefix packages/admin-dashboard lulus exit 0 (baseline turun dari 13.579 ke 269 hex di 5 file terkontrol).
  - npm run build --prefix packages/admin-dashboard lulus bersih (tsc && vite build dalam 12,70s).
  - npm run build root lulus bersih (tsc && copy-landing-assets.js exit 0).
  - npx vitest run tests/unit/typing.test.ts 12/12 lulus hijau.

#### 2026-10-29 - Feat: Eksekusi Fase 0 s.d. 3 Design System Kanonis v2 (Kanal RGB, Primitif UI, Shell & Tema)

- **Latar Belakang & Akar Masalah**:
  - Ditemukan 13.579 kemunculan kode warna hex hardcoded di 105 file frontend.
  - Dark mode sebelumnya masih mendefinisikan hitam pekat (`#000000`) di konfigurasi canvas dan `dark:bg-black` di Layout, melanggar prinsip anti-kontras ekstrem.
  - Modifier opasitas Tailwind (seperti `bg-surface/50`) tidak dapat dikompilasi bila menggunakan `var(--hex)` mentah.
  - Ditemukan bug CSS minifier warning `Expected identifier but found "-"` akibat scanner Tailwind salah mendeteksi karakter regex `[-:.,\s]`.
- **Arsitektur & Perubahan**:
  - **Fase 0 (Kontrak, Gerbang & Baseline)**:
    - Menulis spesifikasi arsitektur kanonis di `docs/QUEUE_DESIGN_SYSTEM_V2.md`.
    - Menghadirkan gerbang regresi zero-dependency `packages/admin-dashboard/scripts/check-design-tokens.mjs` (`check:tokens`) dengan file baseline `design-token-baseline.json`.
    - Mencatat teknikal debt terisolasi di `docs/KNOWN_ISSUES.md` (Issue 288).
  - **Fase 1 (Token CSS Kanal RGB & Tailwind)**:
    - Menginjeksi token CSS kanonis berbasis kanal RGB (`--c-app`, `--c-surface`, `--c-ink`, `--c-accent`, status semantik) di `src/index.css`.
    - Mengonfigurasi `tailwind.config.js` dengan helper `rgb(var(--c-[name]) / <alpha-value>)` dan font stack native Apple.
    - Menghilangkan CSS syntax warning dan memperbaiki bug tooltip di `JourneyHistogram.tsx:27`.
  - **Fase 2 (Koleksi Komponen Primitif Lapis 3 & Pilot Adoption)**:
    - Menghadirkan komponen primitif: `Button.tsx`, `Fields.tsx` (`Input`, `Textarea`, `Select`), `StatusChip.tsx`, `Tag.tsx`, `Card.tsx`, `KpiCard.tsx`, `Table.tsx`, `Modal.tsx`.
    - Seam pemetaan status reservasi: `src/utils/statusTone.ts`.
    - Pilot adoption berhasil: `Pagination.tsx`, `ToggleSwitch.tsx`, dan `Overview.tsx` dimigrasikan ke token dan komponen primitif, memangkas hardcode hex sebesar 170 poin.
  - **Fase 3 (Shell & Tema)**:
    - `index.html`: Membersihkan link Google Fonts eksternal (menggunakan font stack native), merampingkan `<meta name="theme-color">`, dan anti-flicker script.
    - `ThemeContext.tsx`: Mengonversi nilai triplet RGB token secara dinamis ke hex untuk sinkronisasi `meta[name="theme-color"]`.
    - `Layout.tsx`: Migrasi sidebar, toast notifikasi, quick controls, footer, dan eliminasi `#000` di container utama menjadi `bg-app`.
- **Gerbang Regresi**:
  - `npm run check:tokens --prefix packages/admin-dashboard` lulus exit 0 (baseline turun dari 13.579 ke 13.307 hex).
  - `npm run build --prefix packages/admin-dashboard` lulus (tsc && vite build exit 0) bebas dari CSS syntax warning.
  - `npm run build` root lulus (tsc exit 0).
  - `npx vitest run tests/unit/typing.test.ts` 12/12 lulus hijau.

#### 2026-10-29 - Fix: Seam Pemilih Mode Kalender & Eliminasi Reset Status Duplikat (F-46, F-47)

- **Latar Belakang & Akar Masalah**:
  - **F-46 (View Bulan hilang di tablet)**: Tombol `Bulan` di `Reservations.tsx` dibatasi kelas `hidden md:flex`, sedangkan container induknya `hidden sm:flex` dan dropdown mobile `sm:hidden`. Pada rentang layar 640–767px (tablet/iPad mini portrait), tidak ada akses menuju view Bulan sama sekali.
  - **F-47 (Duplikasi aturan reset status filter)**: Logika transisi filter status ditulis berulang 5 kali di inline handler (`all -> upcoming` saat ke tabel, `upcoming -> all` saat ke kalender). Inkonsistensi juga tampak pada label pertama di mobile ("List") vs desktop ("Tabel").
- **Arsitektur & Perubahan**:
  - `packages/admin-dashboard/src/utils/calendarViewMode.ts`: Menambahkan tipe generic pada `nextStatusForView<S extends string>(mode, currentStatus): S` agar tipe union status filter (`CalendarFilterState['status']`) tetap presisi tanpa type narrowing error.
  - `packages/admin-dashboard/src/pages/tenant/Reservations.tsx`:
    - Mengintegrasikan `VIEW_MODE_OPTIONS` dan `nextStatusForView` dari seam kanonis `calendarViewMode.ts`.
    - Mengganti seluruh 5 duplikasi inline click/change handler dengan `handleViewModeChange(mode)`.
    - Menghilangkan pembatas `hidden md:flex` pada tombol Bulan sehingga mode Bulan tersedia penuh di tablet (`>= sm`).
    - Menyelaraskan opsi mobile dropdown dengan `VIEW_MODE_OPTIONS` (label "Tabel").
  - `docs/KNOWN_ISSUES.md`: Menandai entri F-46 dan F-47 sebagai RESOLVED.
- **Gerbang Regresi**:
  - `npm --prefix packages/admin-dashboard run build` lulus (tsc && vite build exit 0).
  - `npm run build` lulus (tsc exit 0).
  - `npx vitest run tests/unit/calendar-view-mode.test.ts` 9/9 lulus hijau.

#### 2026-10-29 - Feat: Kalender Full-Bleed di HP + Gutter Jam Ramping 28px (Fase A & B queue / F-39, F-44)

- **Latar Belakang & Akar Masalah**:
  - **Gutter boros**: label jam masih memakai padding kiri 4px + kanan 6px, dan gutter 40px (HP) / 60px (desktop) — padahal isinya hanya dua digit (`08`, `13`, `21`). Di layar 360px itu ruang yang sangat mahal.
  - **Jebakan F-39 (ruang geser hantu)**: lebar kanvas mingguan adalah `TIME_GUTTER + 7 × lebar kolom`, dan angka itu ditulis **tiga kali terpisah** (konstanta, spacer scroll atas, `min-w`). Bila gutter diubah tanpa mengubah spacer, kalender bisa digeser melewati kolom Minggu.
  - **Kalender terkurung container**: sumber insetnya bukan komponen kalender (sudah `w-full`), melainkan padding halaman di `Layout.tsx` — `p-4 sm:p-5 md:p-7` = 16/20/28px tiap sisi.
- **Arsitektur & Perubahan**:
  - `utils/calendarLayout.ts` (baru): **`GRID_MIN_WIDTH`** dan **`GRID_TEMPLATE_COLUMNS`** diturunkan dari `TIME_GUTTER + 7 × DAY_COL_MIN_WIDTH` (28 + 980 = **1008**). Spacer, `minWidth`, dan `gridTemplateColumns` kini memakai nilai turunan itu — ketidakcocokan mustahil, bukan dijaga ingatan. `TIME_GUTTER` pindah ke seam yang sama sehingga `revealDayColumn()` otomatis ikut.
  - Label jam: `py-1 sm:py-2 pl-0 pr-0.5` (kiri 0, kanan 2px) di kedua grid. Gutter Harian `[28px_1fr] sm:[44px_1fr]`; Mingguan `28px`. Efek: kolom kartu **+12px** di HP.
  - **Full-bleed**: `<main>` memakai `[--page-pad:1rem] sm:[--page-pad:1.25rem] md:[--page-pad:1.75rem] p-[var(--page-pad)]`; blok kalender `-mx-[var(--page-pad)] sm:mx-0`; tepi `rounded-none border-y border-x-0 sm:rounded-2xl sm:border-x`. Tidak ada `-mx-4` yang bisa basi. Nilai padding identik dengan sebelumnya, jadi halaman lain tidak berubah. Kartu filter sengaja **tidak** ikut full-bleed.
- **Gerbang Regresi**: `tsc && vite build` hijau; `tests/unit/calendar-layout.test.ts` **6 kasus** (aritmetika 1008, template kolom, angka lama 1020/1050 mustahil muncul, label 2 digit tetap muat, gutter HP < desktop).

#### 2026-10-29 - Fix: Seam Rentang Minggu (F-43) + Invoice Tanpa Regex Wilayah (F-29, F-45)

- **Latar Belakang & Akar Masalah**:
  - **F-43**: rentang minggu dihitung di **tiga tempat** dengan cara berbeda — parameter API (`getCalendarDateRange`), kolom grid (`weekDays`), dan label header. Ketiganya bisa menyimpang (awal minggu, batas tengah malam, zona waktu perangkat), sehingga API bisa diminta rentang yang tidak sama dengan yang digambar. Gejalanya halus: **jadwal hari Minggu hilang** atau kolom kosong di ujung minggu.
  - **F-29**: `paymentInvoiceFormatter.cleanBundaName()` menyisipkan nama kecamatan/kota langsung ke `new RegExp(...)`. Wilayah bermuatan karakter regex (`(`, `+`, `*`, `[`, `?`, `\`) bisa melempar `SyntaxError` dan menggagalkan nama invoice.
  - **F-45 (ditemukan saat menulis test F-29)**: label wilayah tertinggal di nama — `Bunda Sari Kec. Wonokromo` menjadi `Sari Kec.`, karena hanya *nama* wilayah yang dibuang, bukan labelnya.
- **Arsitektur & Perubahan**:
  - `utils/calendarWeekRange.ts` (baru): **`getWeekRange(date)`** (Senin–Minggu, tanggal acuan dibaca sebagai **tanggal WIB**, 7 hari dibangun pukul 12:00 lokal — pola sama dengan `getTodayWibDate()`) + **`getWeekDateRange(date)`**. Dipakai parameter API **dan** `weekDays` di `WeekScheduleGrid`.
  - `paymentInvoiceFormatter.ts`: **regex dihapus sama sekali** untuk pencocokan akhiran wilayah. Diganti `stripTrailingRegion()` berbasis `trim`/`toLowerCase`/`endsWith`/`slice` + penjaga batas kata, ditambah `stripDanglingRegionLabel()` untuk membuang label administratif tetap (`kec`, `kel`, `kab`, `kota`, …) dengan pengaman tidak pernah mengosongkan nama.
- **Gerbang Regresi**: `tsc && vite build` hijau; `tests/unit/calendar-week-range.test.ts` **11 kasus** (Minggu, Senin, lintas bulan/tahun, 29 Feb, input rusak, idempoten, rentang API = kolom grid) + `tests/unit/invoice-clean-bunda-name.test.ts` **14 kasus adversarial** (wilayah `(Baru)`, `Surabaya+Barat`, `Sidoarjo*Utara`, `[X]`, `A\B`, `Daerah?`, batas kata, nama = wilayah, label tertinggal).

#### 2026-10-29 - Fix: Filter Status Kalender Mati (F-42) + Seam Tunggal Parameter Reservasi

- **Latar Belakang & Akar Masalah**:
  - Chip **Terjadwal / Pending / Hold / Selesai** di atas kalender (Bulanan, Mingguan, Harian) **tidak menyaring apa pun**. Bukti: `loadReservations()` menyusun parameter di **dua blok `if` terpisah** — cabang `viewMode === 'table'` mengirim `status`, cabang kalender hanya mengirim `staffId`, `category`, `search`, `startDate`, `endDate`. API sendiri sudah mendukung `status` bersama rentang tanggal, jadi ini murni kelalaian kontrak di sisi klien.
  - Risikonya bukan kosmetik: admin bisa mengira sedang melihat "hanya Hold" padahal semua status tampil, lalu menjadwalkan pasien di slot yang sebenarnya ditahan.
  - **Temuan tambahan (deep link)**: membuka `?date=...` langsung memakai view Harian dengan status default `upcoming`. API memotong `booking_date >= now-3j`, sehingga tanggal lampau tampil **kosong palsu** walau datanya ada.
- **Arsitektur & Perubahan**:
  - `utils/reservationQuery.ts` (baru): seam murni **`buildReservationsQuery()`** menjadi **satu-satunya** penyusun parameter `GET /api/admin/reservations` untuk kedua mode. Perbedaan antar mode kini eksplisit dan bisa diuji; celah "satu cabang lupa mengirim parameter" tidak bisa terulang tanpa membuat test gagal. Tanpa React, tanpa `fetch`.
  - `status` berlaku di **kedua mode**; `staffId: 'unassigned'` tetap dipertahankan sebagai filter sah; `search` dipangkas dan yang hanya spasi dibuang; mode kalender tetap `pageSize=500` (`CALENDAR_FETCH_LIMIT`); mode tabel tetap mengirim `sortBy`/`sortOrder`.
  - `Reservations.tsx`: blok `if` ganda diganti satu pemanggilan seam; status awal `all` bila halaman dibuka lewat deep link `?date=`.
- **Gerbang Regresi**: `tsc && vite build` hijau; `tests/unit/reservation-query.test.ts` **14 kasus adversarial** (semua status chip, `all`/kosong/spasi, `unassigned`, encoding `&`/`+`, jendela 500 vs pageSize tabel, rentang tanggal separuh, mode tabel tidak diregresikan).

#### 2026-10-29 - Feat: Kalender Hemat Ruang — Jam Dua Digit, Gutter 40px, Now-Indicator, Header HP Ramping (Fase 2-3 queue / F-27, F-38…F-41)

- **Latar Belakang & Akar Masalah**:
  - **F-38 (label jam am/pm)**: `6 am` / `12 pm` / `1 pm` memakan 4–5 karakter untuk informasi yang cukup 2 angka. Gutter 70px di layar 360px = **~19% lebar layar** hanya untuk label.
  - **F-39 (spacer tidak sinkron)**: anggaran lebar nyata `70 + 7×140 = 1050`. Bila gutter dikecilkan tanpa mengubah spacer & `min-w`, muncul **ruang geser hantu** (kalender bisa digeser melewati kolom Minggu).
  - **F-40 (tidak ada penanda waktu)**: view Harian tidak menunjukkan "sekarang" — admin harus menebak posisi waktu saat melihat jadwal hari ini.
  - **F-41 (header boros)**: subtitle selalu tampil + tombol teks panjang + padding `p-3.5` → header memakan ~35% layar HP.
  - **F-27 (properti scroll usang)**: view Harian masih memakai `WebkitOverflowScrolling` (deprecated, memaksa scroll di main thread) + `overscroll-contain`, sementara view Mingguan sudah bersih.
- **Arsitektur & Perubahan**:
  - `utils/calendarHourLabel.ts` (baru): **`formatHourLabel()`** (dua digit 24 jam, `padStart`) untuk gutter + **`formatHourLabelLong()`** (`13:00`) untuk `title`/`aria-label`. Fungsi murni, tahan `NaN`/string/angka di luar 0–23. Dipakai kedua grid (satu seam, bukan dua salinan).
  - `WeekScheduleGrid.tsx`: `TIME_GUTTER 70→40`, spacer `1050px→1020px`, `min-w-[1050px]→min-w-[1020px]`, grid `[70px_repeat(7,minmax(140px,1fr))]→[40px_...]` (2 tempat), label jam `p-1 pr-1.5 text-[10px] sm:text-xs font-mono tabular-nums` + `title` panjang, teks `GMT+7` → ikon `Clock` dengan `title`/`aria-label` "Waktu Indonesia Barat (WIB)".
  - `DayScheduleGrid.tsx`: gutter `70/90px→40/60px`, label jam sama polanya, **`WebkitOverflowScrolling` dihapus** + `overscrollBehaviorY: 'auto'` (F-27), **now-indicator** memakai `computeNowTopPx()` (posisi terikat `hourHeight`, ticker 1 menit dengan `clearInterval`, jam WIB, digambar di dalam kolom hari `z-30 pointer-events-none`, hanya untuk hari ini), header `p-2.5 sm:p-4` + subtitle `hidden sm:block` + tombol `px-2.5 py-1 min-h-9 text-[11px]` dengan `aria-label`.
  - `utils/calendarTimePosition.ts` (baru): `GRID_START_HOUR`/`GRID_END_HOUR` + `computeNowTopPx(hours, minutes, hourHeight)` — `null` di luar 06:00–22:00 dan untuk input rusak, sehingga pemanggil tidak perlu guard tambahan.
  - **`minmax(140px,1fr)` sengaja TIDAK diubah ke 130px** — kartu mingguan justru menyempit.
- **Gerbang Regresi**: `tsc && vite build` hijau; 2 file test baru (15 kasus: label dua digit untuk 0–23 jam, input rusak, posisi now-indicator di 3 level zoom, batas 06:00/22:00).

#### 2026-10-29 - Fix: Legenda Hanya Bidan Aktif + Nama Pasien Kanonis & Sel Bulanan Padat (Fase 1 queue / F-35…F-37)

- **Latar Belakang & Akar Masalah**:
  - **F-35 (legenda menampilkan "bidan" yang bukan bidan)**: `GET /api/admin/staff` mengembalikan **seluruh** staff tenant tanpa filter `active` (`orderBy created_at desc`). Akun uji nonaktif (`Bidan Testing Yusi`, `active=false`) ikut tampil di legenda, dan karena warna diturunkan dari **indeks urutan daftar**, akun nonaktif juga memakan slot palet.
  - **F-36 (nama pasien tidak konsisten)**: view Bulanan memakai `customer.name` **mentah**, sedangkan Harian & Mingguan memakai regex inline yang **diduplikasi persis** di dua file. Produksi: **276/1001** customer bergelar → pill 390px menampilkan "Bunda Annisa…" yang terpotong jadi "Bu…".
  - **F-37 (sel Bulanan boros ruang)**: tinggi sel 105px, padding 6-8px, tanggal 24×24px, dan hanya 3 pill — nama pasien terpotong walau selnya tinggi.
- **Arsitektur & Perubahan**:
  - `utils/staffColors.ts`: seam baru **`isActiveStaff()`** + **`filterActiveStaff()`**. `active === false` dibuang; field `active` yang tidak dikirim dianggap aktif (payload parsial/endpoint lama tidak mengosongkan legenda). **Urutan tidak diubah** saat menyaring — warna kartu tetap dihitung dari daftar penuh (`getStaffColor(id, staffList)`), sehingga warna legenda identik dengan warna kartu.
  - `components/calendar/StaffColorLegend.tsx`: memakai `filterActiveStaff()` (bukan filter ad-hoc di komponen).
  - `utils/patientName.ts` (baru): **`stripHonorific()`** — satu seam untuk ketiga grid. Gelar hanya dipotong bila diikuti spasi + sisa nama (`Bundaku`, `Bunda2`, `Ani Bunda` aman); nama yang seluruhnya gelar → `''` → pemanggil memakai fallback jujur `'Pasien'`. **Sengaja bukan `cleanBundaName()`** karena fungsi itu juga memotong nama wilayah di ekor nama.
  - `MonthScheduleGrid.tsx`: tata letak sel dirapatkan di lapis model (bukan kosmetik) — `min-h-[96px] sm:min-h-[120px] p-0.5 sm:p-1.5 gap-0.5 sm:gap-1`, tanggal `w-4 h-4 sm:w-5 sm:h-5 text-[10px] sm:text-xs`, counter `text-[9px] sm:text-[10px]`, pill `px-1 py-0.5 rounded-[2px] sm:rounded`, dan **kapasitas pill 3 → 4** (`slice(0,4)`, sisa `- 4`).
  - `DayScheduleGrid.tsx` / `WeekScheduleGrid.tsx`: regex nama inline dihapus, memakai `stripHonorific()`.
- **Gerbang Regresi**: `tsc && vite build` hijau; 2 file test baru (17 kasus adversarial — 6 baris staff produksi asli, 4 nama pasien produksi, nama berkarakter khusus `Nur'aini`/`Siti-Nurhaliza`, input tipe salah).

#### 2026-10-29 - Fix: Kartu Kalender Bebas Teks Berlebih + Nama Bidan Kanonis (Fase 5–9 / F-31…F-34)

- **Latar Belakang & Akar Masalah**:
  - **F-31 (nama bidan hilang)**: legenda warna & baris bawah kartu memakai `name.split(' ')[0]`. Seluruh nama staff produksi diawali gelar — `Bidan Hanifah`, `Bidan Testing Yusi`, `Staff Bidan`, `Bidan Yusi F`, `Bidan Thabita`, `Admin` — sehingga yang tampil hanya kata **"Bidan"**. Legenda menjadi "Bidan · Bidan · Bidan" dan warna per bidan (Fase 4) tidak berguna karena tidak bisa dibedakan.
  - **F-32 (baris bidan terpotong)**: tinggi kartu Harian dihitung dari durasi × `hourHeight` (slot 60 menit = 86px pada zoom normal), sedangkan isinya (nama + 5 chip + detail + area + chip bidan ≈ 100–120px) lebih tinggi. Kombinasi `justify-between` + `overflow-hidden` memotong dari bawah — tepat di elemen terakhir, yaitu nama bidan. Padding bukan akar masalahnya.
  - **F-33 (kartu penuh teks)**: kategori ditulis `BABY`/`MOMS`/`BOTH`/`KIDS`, status ditulis `Terjadwal`/`Pending`, dan rentang jam `12:30 - 13:30` + `60m` ditulis penuh padahal gutter jam sudah menunjukkan waktu. Markup status diduplikasi persis di view Harian & Mingguan.
  - **F-34 (legenda memakan layar)**: legenda selalu terbuka (6 bidan = 2 baris) dan hanya ada di 2 dari 3 view.
- **Arsitektur & Perubahan**:
  - `utils/resolveStaffName.ts`: seam baru **`staffDisplayName()`** (buang gelar/jabatan di depan nama, aman untuk staff yang memang bernama "Admin" dan untuk nama yang seluruhnya gelar seperti "Staff Bidan") + **`staffShortName()`**. `staffColors.shortStaffLabel()` kini mendelegasikan ke seam ini (tidak ada logika ganda). Dipakai legenda, baris bawah kartu Harian, dan kartu Mingguan.
  - `components/calendar/StaffColorLegend.tsx`: diubah menjadi **dropdown default tertutup** (pola `useState` + `ChevronDown/Up` yang sudah dipakai dashboard). Baris tertutup ≤28px berisi pratinjau 4 titik warna + `+N`; panel terbuka memakai `flex-wrap` (bukan `overflow-x-auto`) agar tidak bentrok dengan gestur geser kalender.
  - `utils/treatmentCategoryIcon.ts` (baru): pemetaan enum DB `TreatmentCategory` → ikon (`Baby`/`Smile`/`Heart`/`Users`) + label aksesibilitas. Memakai `hasOwnProperty`, bukan `in`, agar `constructor`/`toString` tidak lolos.
  - `components/calendar/ReservationStatusIcon.tsx` (baru): satu sumber tampilan status untuk kedua grid. `confirmed` → centang, `confirmed` + lunas → centang ganda, `pending` → peringatan, **`hold` tetap teks "HOLD"**. Semua bentuk ikon membawa `title` + `aria-label` berisi teks aslinya.
  - `utils/calendarCardLod.ts` (baru): fungsi murni `computeDayCardLod(heightPx)` yang menentukan kapan baris detail/area dibuang. **Baris bidan sengaja tidak punya flag LOD** — wajib selalu tampil (dijaga test).
  - `DayScheduleGrid.tsx`: isi kartu disusun vertikal (bukan `justify-between` dua kolom), prioritas bertahan = nama → jam mulai → **bidan** → area → detail; rentang jam & durasi dibuang; area memakai `formatReservationKelurahan` (kelurahan saja); padding `p-1.5 sm:p-2.5`.
  - `reservationAddress.ts`: tambah `formatReservationKelurahan()` dengan cadangan kecamatan (produksi: hanya 337/1001 customer punya kelurahan). `formatReservationArea()` tidak diubah agar view Bulanan/Mingguan tetap menampilkan gabungan.
- **Gerbang Regresi**: `tsc && vite build` hijau; 4 file test baru (36 kasus adversarial: nama produksi nyata, nama yang seluruhnya gelar, prototype pollution, tinggi kartu tidak wajar) + 2 test lama disesuaikan. Test `shortStaffLabel('Bidan Ani Suryani')` yang dulu mengunci hasil `'Bidan'` diperbaiki menjadi `'Ani'`.

#### 2026-10-29 - Feat: Warna Kartu Kalender per Bidan (Fase 4)

- **Latar Belakang & Akar Masalah**:
  - Warna kartu kalender mengikuti `treatment_category` (MOMS/KIDS/BABY/BOTH/BUNDLE), sehingga dua bidan berbeda di jam yang sama tampak sewarna bila kategorinya sama — admin tidak bisa membaca pembagian beban kerja sekilas.
  - Tidak ada seam pembacaan ID terapis: pola `assigned_staff_id || assignedStaffId || staffId` diduplikasi di 5 tempat, dan `staffList` yang sudah dimuat `Reservations.tsx` tidak diteruskan ke grid mana pun (lookup nama FK pun tidak pernah aktif).
- **Arsitektur & Perubahan**:
  - `utils/resolveStaffName.ts`: tambah `resolveStaffId()` sebagai seam tunggal (prioritas relasi join → FK), sejajar dengan `resolveStaffName()`.
  - `utils/staffColors.ts` (baru): palet 10 warna aman dark mode. Warna diturunkan dari **indeks urutan daftar staff tenant**, bukan hash — dijamin berbeda antar bidan sampai 10 orang. Reservasi tanpa bidan memakai warna netral. Tanpa migrasi DB, tanpa dependency baru.
  - `components/calendar/StaffColorLegend.tsx` (baru): legenda "Bidan → warna" ringkas (satu baris, bisa digeser) di view Mingguan & Harian.
  - Ketiga grid (`Week`/`Day`/`Month`) memakai `getStaffColor(resolveStaffId(res), staffList)`; fungsi tema kategori lama dihapus. `staffList` diteruskan dari `Reservations.tsx`, sekaligus mengaktifkan `resolveStaffName(res, staffList)`.
  - Perbaikan kecil: kelas Tailwind tidak valid `dark:border-amber-800/40/60` (garis miring ganda) pada pill HOLD view Bulanan.
- **Gerbang Regresi**: `tsc && vite build` hijau (2508 modul); `tests/unit/staff-colors.test.ts` 16 kasus adversarial lulus; hex palet terverifikasi ada di CSS hasil build (Tailwind memindai `staffColors.ts`).

#### 2026-10-29 - Fix: UI/UX Kalender Reservasi Mobile (Fase 1–3: Gestur, Reveal Hari, Konten Kartu)

- **Latar Belakang & Akar Masalah**:
  - Audit 20 temuan (`docs/KNOWN_ISSUES.md` entri #286) menunjukkan view Mingguan tidak bisa digeser horizontal di HP: selector global `.overflow-y-auto { touch-action: pan-y !important }` memblokir pan horizontal pada container kalender yang punya dua sumbu scroll.
  - Setelah pan native dibuka, muncul gejala getar karena `handleTopScrollbar` menulis `container.scrollLeft` (elemen yang sedang dipegang jari) memakai nilai penggaris atas yang tertinggal beberapa frame dari compositor — grid ditarik mundur tiap frame.
  - Navigasi hari tidak pernah me-reveal kolom tujuan: chevron header tidak memanggil scroll sama sekali, lebar kolom di-hardcode 140px padahal grid memakai `minmax(140px,1fr)`.
- **Arsitektur & Perubahan**:
  - **Fase 1 (gestur)**: `index.css` — selector global `.overflow-y-auto` dicabut dari aturan `touch-action`, diganti kelas opt-in `.touch-scroll-y`; kelas `.cal-2d` baru (`touch-action: pan-x pan-y`) dipasang di container grid. Pull-to-refresh global di `Layout.tsx` dihapus total karena tidak ada area yang membutuhkannya.
  - **Fase 1b (anti-getar)**: Sinkronisasi scroll dijadikan satu arah + penjaga gema 300ms (`lastTopWriteRef`) dan penjaga sentuh (`topTouchingRef`). `-webkit-overflow-scrolling` dihapus (deprecated, memaksa scroll di main thread). `overscroll-behavior-x: contain`, `overscroll-behavior-y: auto`.
  - **Fase 2 (reveal hari)**: `revealDayColumn()` mengukur posisi kolom via `getBoundingClientRect` relatif container, bukan konstanta. Effect `[selectedDateKey]` me-reveal kolom hari terpilih setiap tanggal berubah (termasuk lompat seminggu dari chevron header) dan memusatkan pill hari aktif.
  - **Fase 3 (konten kartu)**: Seam baru `formatReservationArea()` di `utils/reservationAddress.ts` (reuse file eksisting) yang membaca field terstruktur `customer.kelurahan/kecamatan/kota` dengan peleburan duplikasi. View Bulanan kini menampilkan **nama saja** (jam tetap tersedia di `title`); view Mingguan menampilkan **daerah** + ikon `MapPin` menggantikan detail treatment; view Harian memakai seam yang sama sekaligus memperbaiki bug "(0 km)" saat `distance_km` null.
- **Gerbang Regresi**: `npm --prefix packages/admin-dashboard run build` (tsc + vite) hijau; `tests/unit/reservation-area-format.test.ts` 13 kasus adversarial lulus. Deploy live per fase tanpa menyentuh WAHA.

#### 2026-10-29 - Fix & Feat: Remediasi Fondasional Pasca-Audit Menyeluruh (Phase 1–8)

- **Latar Belakang & Akar Masalah (Audit 2026-10-29)**:
  - Audit sistem menemukan celah keamanan multi-tenant, inkonsistensi formula tagihan di FE/BE, hardcode periode analitik, estimasi ongkir tanpa batas kedaluwarsa, merge alamat longgar, bypass penulisan nama master, dan potensi balapan race condition identitas anak.
- **Arsitektur & Perubahan (Solusi Fondasional Berdasarkan Mandat Staged-Phase)**:
  - **Phase 1 (Keamanan Tenant)**: Mengganti seluruh `DEFAULT_TENANT_ID` hardcode di `customers.subroute.ts` dengan `tenantOf(request)` dan me-resolve ID customer selalu berpasangan dengan `tenantId` (A-013).
  - **Phase 2 (Seam Tagihan & Evaluasi Pembayaran)**: Menyatukan logika tagihan ke fungsi domain murni `resolveExpectedPayment` dan `evaluatePaymentProof`. Menghidupkan `discount_amount` di API & Prisma. Menghapus regex parsing `parseReceiptAmountFromRawText` di FE dan BE (A-002, A-014).
  - **Phase 3 (Konfigurasi Analitik per Tenant)**: Memindahkan hardcode periode kohort (`2026-01`, `2025-08`) dan kapasitas slot harian (`4`) ke `Tenant.settings.metaPerformanceSettings` yang dapat dikonfigurasi dinamis per tenant (A-001).
  - **Phase 4 (Estimasi Ongkir Ber-TTL & Terikat Alamat)**: Estimasi ongkir chat diperkaya dengan `address_key` (5 digit desimal GPS + alamat) dan `expires_at` (TTL dari tenant, default 14 hari). Pola rapuh `addrs[0]` dieliminasi total (A-004).
  - **Phase 5 (Merge Alamat Eksplisit)**: Penyatuan kartu alamat lintas kecamatan diperketat hanya bila memiliki penanda nomor/blok/RT-RW eksplisit berangka (A-005).
  - **Phase 6 (Konvergensi Penulis Nama Customer)**: Menambahkan kolom `name_source` dan `whatsapp_push_name` pada tabel `customers`. Seluruh jalur tulis dialihkan ke seam kanonis `updateCustomerName` berbasis *Hierarchy of Truth* (A-012).
  - **Phase 7 (Identitas Anak Atomik)**: Menambahkan kolom `name_norm`, `first_reservation_id`, `last_reservation_id` serta unique compound index `[customer_id, name_norm]` pada tabel `children`. Dedup anak menggunakan `prisma.child.upsert` atomik tanpa balapan race condition (A-006).
  - **Phase 8 (Dokumentasi & Standar Metrik)**: Pembuatan `docs/METRIC_DEFINITIONS.md`, pembaruan retroaktif changelog, serta standarisasi ID di `docs/KNOWN_ISSUES.md`.

#### 2026-10-28 - Refactor & Polish: Eliminasi AI Slop Dark Mode & Harmonisasi WhatsApp Authentic Elevation System

- **Latar Belakang & Akar Masalah**:
  - Setelah perombakan dark mode awal, antarmuka mode gelap terasa seperti "AI Slop" (datar, kaku, tanpa kedalaman visual alami).
  - Akar masalah ditemukan pada 6 pola:
    1. Kanvas dasar dipaksa menjadi hitam legam pekat (`#000000`), menyebabkan bayangan hilang dan memicu efek halation (teks putih berpendar silau di latar hitam).
    2. Efek lempengan abu-abu mati (*Flat Muddy Blob*) akibat penimpaan CSS global `.dark .bg-white { background-color: #202c33; }`, sehingga kartu induk, kartu anak, dan kolom formulir menyatu tanpa hirarki visual.
    3. Pengebiri warna aksen (*Color Castration*), di mana warna ungu dan biru diubah secara sepihak menjadi abu-abu semen (`#aebac1`), membuat ikon kalender dan kategori layanan tampak seperti tombol mati/rusak.
    4. Knob tombol geser (*ToggleSwitch*) ikut tertimpa menjadi abu-abu gelap, menghilangkan kontras tactile status aktif/mati.
    5. Silau mendadak (*Flashbang*) pada peta raster OpenStreetMap dan badge pastel yang belum terpetakan (seperti badge kehamilan ibu `bg-pink-50` dan saluran `bg-teal-50`).
    6. Gelembung pesan bot AI di LiveChat disamakan warnanya dengan pesan masuk customer (`#202c33`), merusak ritme percakapan keluar WhatsApp.
- **Arsitektur & Perubahan (Solusi High-Craft WhatsApp Design System)**:
  - `packages/admin-dashboard/src/index.css`:
    - Mengubah kanvas dasar global dari `#000000` menjadi `#111b21` (otentik WhatsApp Web).
    - Menyesuaikan header kartu/modal default ke `#1c272e` untuk menjaga fisika elevasi cahaya alami.
    - Mengembalikan warna aksen semantik teduh: ungu lavender `#c084fc`, biru sejuk `#38bdf8`, hijau WhatsApp `#00a884`, merah mawar `#f87171`.
    - Menambahkan dukungan dark mode untuk pastel `bg-pink-50`, `bg-teal-50`, `bg-cyan-50`, dan `text-[#00695c]`.
    - Mengunci knob putih bulat `ToggleSwitch` di dark mode (`.dark button[role="switch"] span.bg-white { background-color: #ffffff !important; }`).
    - Menambahkan filter malam raster otomatis pada peta OpenStreetMap/Leaflet (`dark:invert dark:hue-rotate-180 dark:brightness-[0.82] dark:contrast-[0.92]`).
  - `Layout.tsx`, `index.html`, `ThemeContext.tsx`:
    - Menyelaraskan latar belakang dan `theme-color` meta tag menjadi `#111b21`.
  - `ToggleSwitch.tsx`:
    - Memperbaiki bug kelas Tailwind `dark:bg-rose-950/40/20` dan `dark:border-rose-800/40/40` menjadi `/40`, serta mengkalibrasi teks hijau aktif ke `#00a884`.
  - `LiveChatMonitor.tsx`:
    - Mengubah gaya gelembung pesan bot AI di kanan menjadi warna hijau botol outbound WhatsApp (`dark:bg-[#005c4b]/80` dengan aksen border kiri `#00a884`), selaras dengan pesan staf dan membedakannya dari pesan customer di kiri (`#202c33`).
  - `AdminCopilotPanel.tsx`:
    - Menghilangkan duplikasi kelas border dan mengkalibrasi teks Quick Prompts ke `#00a884`.
  - `CustomerMapTab.tsx` & `FleetMapModal.tsx`:
    - Mengaktifkan filter peta malam pada kontainer Leaflet dan ubin raster OpenStreetMap.
  - `ReservationDetailModal.tsx`, `CreateReservationModal.tsx`, `TodayTreatments.tsx`, `Settings.tsx`:
    - Menambahkan kelas dark mode eksplisit pada badge kehamilan, badge status, header modal pembayaran, dan kontainer landmark.
- **Verifikasi**:
  - `npm run build` di packages/admin-dashboard dan root lulus 100% tanpa error.
  - Uji unit `tests/unit/typing.test.ts` 100% hijau (12 tests passed).


#### 2026-10-28 - Refactor: Eliminasi 420 Warna Neon di Dark Mode & Harmonisasi Anti-Neon WhatsApp Design System

- **Latar Belakang & Akar Masalah**:
  - Setelah perombakan dark mode awal, ditemukan 420 titik warna neon/stabilo berkroma tinggi yang tersebar di 37 file dashboard.
  - Akar masalah teridentifikasi dari 5 pola desain: (1) pemakaian stop kecerahan `-300` yang berpendar di latar hitam, (2) border tingkat 500 yang menyala seperti kawat neon, (3) angka statistik raksasa (2xl font-black) diberi warna neon, (4) sindrom pelangi badge langkah AI (violet, fuchsia, cyan, teal), dan (5) pemetaan CSS global hex neon (`#4ae3b5`, `#fcd34d`, `#fda4af`) di `index.css`.
- **Arsitektur & Perubahan (Solusi Anti-Neon WhatsApp)**:
  - `packages/admin-dashboard/src/index.css`: Menghapus seluruh hex neon dan menggantinya dengan palet teduh WhatsApp (`#00a884`, `#f59e0b`, `#f87171`), serta meredam border kalender jadwal menjadi 35% opacity.
  - `TodayTreatments.tsx`: Mengubah angka metrik raksasa (`completedCount`, `otwCount`, `lunasCount`) menjadi putih bersih `#e9edef`, serta meredam badge status.
  - `LiveChatMonitor.tsx`: Meredam banner HOLD dan JADWAL, membersihkan border-500, dan menenangkan teks status.
  - `Debug.tsx`: Menstandarisasi badge alur AI (NLU, Routing, Generation, FAQ) dari pelangi neon menjadi *slate pill badges* netral WhatsApp (`bg-[#202c33] text-[#8696a0]`).
  - `AiSandbox.tsx`, `MetaCapiQueue.tsx`, `ClinicServices.tsx`, `Layout.tsx`, dan 30 file lainnya: Mengeliminasi 100% kelas neon `dark:text-*-300`, `dark:border-*-500`, dan `dark:bg-*-500`.
- **Verifikasi**:
  - Pemindaian regex/AST membuktikan penurunan kelas neon dari 420 menjadi **0** titik.
  - `npm run build` di dashboard dan root sukses (0 error). Uji unit `tests/unit/typing.test.ts` 100% hijau.

#### 2026-10-28 - Refactor & Feature: Remediasi Menyeluruh UI/UX, Eliminasi Flashbang & Standardisasi Dark Mode (WhatsApp Design System)

- **Latar Belakang & Akar Masalah**:
  - Berdasarkan audit mendalam terhadap seluruh modul antarmuka (28 halaman utama, 34 modal dialog mandiri, 5 drawer samping, 12 panel pengaturan, dan komponen chat/kalender), ditemukan 64 file mengalami kebutaan tema gelap (*dark mode blindness*), memicu efek silau (*flashbang*) saat admin atau bidan lapangan membuka modul di kondisi redup/malam.
  - Terdapat benturan spesifisitas CSS pada `index.css` di mana penimpaan selektor tag menimpa kelas utilitas Tailwind.
  - Tombol tutup dialog modal publik (`.cta-close` di `pricelist.html`) memiliki ukuran sentuh di bawah standar ergonomi jempol mobile (di bawah 44x44px).
- **Arsitektur & Solusi Bertahap (Fase 0 s/d Fase 4)**:
  - **Fase 0 — Fondasi Token Desain & Komponen Primitif**:
    - `packages/admin-dashboard/index.html`: Body disetel ke `dark:bg-[#0b141a] dark:text-[#e9edef]`.
    - `packages/admin-dashboard/src/index.css`: Menambahkan utilitas kelas primitif kanonis (`.wa-input`, `.wa-select`, `.wa-textarea`, `.wa-modal-surface`, `.wa-modal-header`, `.wa-modal-footer`, `.wa-badge-*`) serta memetakan 46 warna background pastel legacy ke 4 tingkat elevasi WhatsApp Design System (`#0b141a` canvas, `#111b21` surface, `#202c33` card/bubble, `#2a3942` border).
  - **Fase 1 — Remediasi Modul Kritis Operasional & CRM (P1)**:
    - `CustomerDatabase.tsx` & `CustomerLabels.tsx`: Seluruh kontainer, tabel, pencarian, sub-modal CAPI, dan detail pelanggan diadaptasi ke tema gelap.
    - `InvoiceGeneratorModal.tsx` & `AddressBookDrawer.tsx`: Bingkai dialog modal, form input, live preview teks WA, dan kartu alamat tersimpan diadaptasi penuh.
    - `ReservationDetailModal.tsx` & `CustomerEditForm.tsx`: Dialog detail reservasi dan form edit pasien/anak diadaptasi ke elevasi WhatsApp.
    - `StaffToday.tsx` & `DailyScheduleModal.tsx`: Portal mobile bidan lapangan (kartu tugas hari ini, drawer menu, modal kasir pembayaran, navigasi, dan bubble percakapan) diadaptasi ke tema malam tanpa elemen silau.
  - **Fase 2 — Analitik, Pemasaran Meta, & Pengaturan (P2)**:
    - 11 Komponen Meta Performance (`MetaPerformancePanel`, `KpiGrid`, `SpendCalculator`, `FunnelBars`, `CampaignTable`, `ChannelTable`, `CohortRetentionTable`, `JourneyHistogram`, `LeakageGrid`, `TherapistUtilizationCard`, `CtwaCatchersTab`): Diadaptasi ke tema gelap.
    - `FinancialAnalytics.tsx`: Adaptasi kartu KPI omset, grafik tren bulanan Recharts (tooltip dark mode), donut breakdown, dan ledger transaksi.
    - `QuickReplies.tsx` & `FollowUpTemplates.tsx`: Adaptasi kartu template, skenario pesan, chip variabel, dan modal editor.
    - 12 Panel Pengaturan di `Settings.tsx` & `components/settings/` (`WhatsAppProviderPanel`, `AiRouterPanel`, `DailyReportPanel`, `GoogleIntegrationPanel`, `InstallAppPanel`, `MetaCapiPanel`, `MqlSettingsPanel`, `PaymentInfoPanel`, `PricelistImagePanel`, `PricelistPromoPanel`, `CustomerService.tsx`, `TelegramIntegration.tsx`): Diadaptasi penuh.
  - **Fase 3 — Modul Peta, Autentikasi, & Halaman Publik (P3)**:
    - Modal Peta & Chat: `LocationPickerModal.tsx`, `DispatchMapModal.tsx`, `FleetMapModal.tsx`, `ChatHistoryModal.tsx`, `NavigationPreflightModal.tsx`, `OtwConfirmModal.tsx` diadaptasi penuh.
    - Autentikasi: `Login.tsx` dan `StaffLogin.tsx` diadaptasi ke background `#0b141a` dan kartu `#111b21`.
    - Ergonomi Mobile Web: `pricelist.html` (`.cta-close`) diperbesar menjadi minimum 44x44px.
  - **Fase 4 — Verifikasi Menyeluruh & Regenerasi Indeks**:
    - Pemindaian AST membuktikan kemunculan kelas `dark:` meningkat dari 2.400 menjadi 5.340+ kemunculan di 84+ file komponen.
    - `npm run build` di root dan dashboard lulus 100% tanpa error. Seluruh test unit hijau.

#### 2026-10-28 - Feat: Perbaikan Saringan Kohort Semua Pasien & Perhitungan Repeat Order M+5 (8c1dd757)

- **Latar Belakang & Perubahan**:
  - Penyesuaian rentang tanggal kohort untuk mengevaluasi repeat order pelanggan hingga 5 bulan pasca kunjungan pertama (M+0 s/d M+5).
  - Sinkronisasi saringan pasien aktif agar mencakup seluruh kohort valid.

#### 2026-10-27 - Refactor: UI Dashboard Cleanup & Catatan Perubahan Kontrak Backend (c9cbf1e1)

- **Latar Belakang & Catatan Operasional (A-007)**:
  - Pembersihan AI slop pada dashboard admin dan komentar kode.
  - *Catatan Penting*: Commit ini juga menyertakan modifikasi kontrak backend pada `src/routes/admin/analytics.subroute.ts`, `src/routes/admin/livechat.subroute.ts`, `src/routes/admin/reservation-crud.route.ts`, `src/services/conversation.service.ts`, dan `src/services/live-chat.service.ts` (tenant-aware analytics, total livechat, dan kontrak `/reservations/count`).
  - *Aturan Kebijakan Baru*: Mulai 2026-10-29, commit berlabel `refactor` dilarang mengubah fungsionalitas `src/` selain komentar atau formatting.

#### 2026-10-27 - Feat: Overhaul Retensi Repeat Order Kohort Bulanan & LTV Matang (ffece481)

- **Latar Belakang & Perubahan**:
  - Perhitungan analitik performa Meta Ads, agregasi spend kanal bulanan (CTWA/LPWA), serta estimasi LTV matang berbasis riwayat transaksi riil.

#### 2026-10-26 - Fix: Penanganan Duplikasi Alamat Split-Brain & Dedup Case-Insensitive Anak (aacd9cd3)

- **Latar Belakang & Perubahan**:
  - Implementasi deduplikasi nama anak case-insensitive via `findFirst(mode: 'insensitive')`.
  - Penanganan split-brain alamat pada penyimpanan riwayat kartu alamat customer.

#### 2026-10-25 - Feat: Validasi Nominal Bukti Transfer & Deteksi Mismatch Pembayaran (e2ae2b86)

- **Latar Belakang & Perubahan**:
  - Ekstraksi nominal transfer dari bukti pembayaran (struk OCR/vision) dan perbandingan awal terhadap nilai reservasi.

#### 2026-10-24 - Fix: SSOT Auto-Fill Ongkir Promo di Admin Modal & Sinkronisasi Kanonis Sheets (d3b9c816)

- **Latar Belakang & Perubahan**:
  - Penyelarasan pengisian otomatis nilai ongkir promo pada modal admin dan sinkronisasi baris spreadsheet Google Sheets.

#### 2026-10-28 - Fix: Penyempurnaan Integritas Penamaan Master Customer (Anti-Locking Pushname Non-Manusia & Otoritas Form Reservasi)


- **Latar Belakang & Akar Masalah**:
  - Pada kasus nomor `6285856479479`, nomor masuk pertama kali via iklan dengan pushname WhatsApp mentah bernilai `A_31`.
  - Sistem validator lama `isGenericCustomerName` hanya memeriksa leksikon generik (`bunda`, `ibu`, `pelanggan`) dan tidak memeriksa karakter teknis seperti underscore (`_`), percampuran angka (`\d`), atau emoji.
  - Akibatnya, `A_31` (dan varian handle seperti `ay719`, `Si_5174`, `salsabilazahra2608`, `😊`, `⭐️`) dikira sebagai nama manusia sah definitif. Ketika pelanggan mengirim formulir reservasi resmi dengan `Nama Bunda: azima`, sistem menolak menimpa nama secara diam-diam (*silent rejection*).
- **Arsitektur & Perubahan (Solusi Fondasional & Seam Kanonis)**:
  - `src/utils/name-sanitizer.ts`:
    - Memperkaya `isGenericCustomerName`: mendeteksi nama non-manusia / handle teknis yang mengandung underscore (`_`), simbol username (`@#|\/=~+<>`), angka/digit (`\d`), atau tidak menyisakan minimal 2 huruf alfabet asli setelah sapaan dibuang sebagai generic/non-definitif (`true`).
    - Memperkaya `sanitizeCustomerNameForStorage`: mengekstrak nama di dalam kurung, membuang nomor telepon dalam kurung (mis. `(0812...)`), membuang emoji, dan jika nama tersisa tergolong generic/non-manusia, otomatis dikosongkan (`''`) agar profil kontak baru di DB tidak terkontaminasi handle teknis.
  - `src/services/customer.service.ts`:
    - Menambahkan logging diagnostik transparan `[CUSTOMER NAME SHIELD]` pada gerbang proteksi master agar keputusan penolakan penimpaan nama terpantau jelas di log.
  - `scripts/audit/heal-non-human-customer-names.ts`:
    - Menyediakan skrip audit self-healing untuk memindai database dan memulihkan nama-nama pelanggan lama yang terkontaminasi handle/simbol non-manusia.
- **Pengujian & Validasi**:
  - `tests/unit/customer-name-protection.test.ts`: Menambahkan Skenario 8, 9, dan 10 untuk menguji handle non-manusia, transisi pushname `A_31` -> `Bunda azima`, pemulihan record terkontaminasi lama, serta jaminan proteksi nama Bunda pada repeat order dengan anak berbeda.
  - Verifikasi: 64 pengujian di 4 test suites 100% hijau.


#### 2026-10-27 - Refactor & Audit: Pembersihan Menyeluruh AI Slop UI/UX, Backend Contracts & Comment Hygiene

- **Latar Belakang & Akar Masalah**:
  - Berdasarkan audit menyeluruh standar anti-slop (miqdadbadjuber/anti-slop: antislop-ui, antislop-code, antislop-copywriting, antislop-layoutmobile), ditemukan sejumlah artefak AI slop:
    1. Overview Dashboard memuat angka-angka karangan statis (incomingChats: 142, revenue: Rp 3.600.000, +14.2% dari kemarin, dan chart jam dummy) alih-alih data riil.
    2. Rasio conversion rate dihitung dari pembilang harian dibagi penyebut sepanjang waktu (tidak valid).
    3. Endpoint analitik /api/admin/financial-analytics menggunakan DEFAULT_TENANT_ID statis (kerentanan isolasi tenant).
    4. Penggunaan berlebihan ikon berkilau Sparkles di 70+ lokasi teknis/operasional (jadwal perawat, tagihan, antrean CAPI, database).
    5. Animasi denyut animate-pulse yang berkedip tanpa henti pada status badge dan banner peringatan permanen.
    6. Kondisi kosong (empty states) pasif tanpa konteks dan tombol aksi.
    7. Penggunaan h-screen pada layout mobile yang memicu layout shifts saat address bar browser bergerak.
    8. Komentar kode backend memuat garis spanduk dekoratif (===, ---) dan emoji berlebihan (antislop-code).
- **Arsitektur & Perubahan (Solusi Fondasional & Bertahap)**:
  - Backend Contracts (Phase 0):
    - `src/routes/admin/analytics.subroute.ts`: Isolasi tenant wajib via `tenantOf(request)` (fail-closed 401 saat kredensial tidak ada).
    - `src/routes/admin/reservation-crud.route.ts`: Endpoint `/api/admin/reservations/count` mendukung filter `?date=YYYY-MM-DD` (WIB) dan bypass cache `?refresh=1`.
    - `src/services/conversation.service.ts` & `src/services/live-chat.service.ts` & `src/routes/admin/livechat.subroute.ts`: Mengembalikan field `total` percakapan riil (bukan ukuran page).
  - Kejujuran Metrik Overview (Phase 1):
    - `packages/admin-dashboard/src/pages/tenant/Overview.tsx`: Menghubungkan metrik ke API riil (`health`, `reservations/count?date=&refresh=1`, `financial-analytics`, `live-chat/conversations`), mengganti conversion rate dengan AOV bulanan, dan merender grafik harian bulanan riil `dailyTrend`.
    - `packages/admin-dashboard/src/lib/dashboard-metrics.ts`: Helper kanonis parsing dan pemformatan metrik.
  - Standardisasi Ikon Medis & Klinis (Phase 2):
    - Membersihkan lebih dari 70 pemanggilan `Sparkles` di 28 file dashboard (menggantinya dengan ikon fungsional: `CalendarDays`, `Tag`, `Activity`, `Heart`, `Bot`, `Clock`, `Crosshair`, `Eye`, `ZoomIn`, `Wand2`, `Database`, `Code2`, `Baby`, `FileText`, `RotateCcw`, `HelpCircle`, `CheckCheck`, `Headphones`, `Send`). Ikon `Sparkles` hanya diizinkan di canvas desain `StitchShowcase.tsx`.
    - `src/config/persona.ts`: Menghapus emoji `✨` dari palet prompt karakter Bidan (template pesan tetap dijaga utuh).
  - UX Informatif & Mobile Resilience (Phase 3):
    - Menghilangkan `animate-pulse` tak berujung pada banner peringatan dan badge status statis di `ReservationDetailModal`, `Reservations`, `LiveChatMonitor`, `StaffToday`, dsb.
    - Menambahkan actionable empty states pada `MetaPerformancePanel`, `LeakageGrid`, dan `LiveChatMonitor`.
    - Mengganti `h-screen` dengan `h-[100dvh] min-h-[100dvh]` pada `App.tsx`, `ProtectedRoute.tsx`, dan `StaffProtectedRoute.tsx`.
  - Penertiban Landing Page Multi-Tenant (Phase 4):
    - `src/landing/public/go.html`: Meredam bulatan cahaya radial gelap menjadi background halus `#008069`, mengganti badge statis dengan placeholder dinamis `__CLINIC_NAME__`, dan merapikan catatan kaki keamanan.
  - Pembersihan Komentar Program (Phase 5 - antislop-code):
    - Membersihkan banner spanduk dekoratif `===` dan `---` di `persona.ts`, `telegram-webhook.route.ts`, dan `calculate-delivery.tool.ts`.
    - Membersihkan emoji bising pada komentar mesin state di `machine.ts`.
- **Pengujian & Validasi**:
  - Uji unit baru:
    - `tests/unit/admin-analytics-tenant.test.ts` (4 uji tenant isolation & 401 gate)
    - `tests/unit/reservation-count-date.test.ts` (3 uji WIB date filtering & refresh bypass)
    - `tests/unit/livechat-total.test.ts` (2 uji total conversation count)
    - `tests/unit/dashboard-metrics.test.ts` (6 uji format & kalkulasi metrik)
  - Regression gate:
    - `tests/unit/typing.test.ts` (12 uji) LULUS
    - `tests/integration/live-chat-reply.test.ts` (11 uji) LULUS
    - Backend build (`npm run build`) exited 0
    - Admin dashboard build (`cd packages/admin-dashboard; npm run build`) exited 0 (2506 modules transformed, 0 type errors)

#### 2026-10-25 - Fix: Proteksi Fondasional Integritas Penamaan Master Customer (Anti-Mutasi Liar & Anti-Pembajakan Nama Bayi)

- **Latar Belakang & Akar Masalah**:
  - Ditemukan anomali di mana nama master customer di database (dan Google Contacts) sering berganti secara liar:
    1. Pembajakan nama anak di parser form: Saat form reservasi dikirim dengan Nama Bunda kosong/placeholder dan Nama Bayi terisi, parser menduplikasi nama bayi menjadi nama Bunda, sehingga master contact tersimpan sebagai "Bunda {NamaAnak}".
    2. Kerentanan penimpaan multi-anak: Customer yang mendaftarkan anak kedua dengan nama anak berbeda akan menimpa nama profil master Bunda karena alur reservasi tidak memiliki gerbang proteksi status nama definitif.
    3. Bug logika sinkronisasi riwayat WAHA: Kondisi pengecekan customerName !== customer.name menyebabkan PushName WhatsApp lama (seperti nama olshop/toko) menimpa nama resmi customer.
    4. Amputasi gelar pemesan pria: Alur pasca-reservasi selalu memaksakan prefix "Bunda" meskipun pemesan mencantumkan "Ayah {Nama}".
- **Arsitektur & Perubahan (Solusi Fondasional & Seam Kanonis Tunggal)**:
  - `src/utils/name-sanitizer.ts`:
    - Memperkaya `GENERIC_NAME_PLACEHOLDERS` dengan sebutan sapaan pria/keluarga: 'ayah', 'pak', 'bapak', 'bu'.
    - Mengimplementasikan helper kanonis `isGenericCustomerName(name)` untuk membedakan nama placeholder/sapaan tunggal vs nama definitif sah.
  - `src/services/customer.service.ts`:
    - Menambahkan gerbang proteksi identitas master pada `updateCustomerName`: jika nama customer di DB sudah sah (bukan generic) dan panggilan tidak menyertakan `{ force: true }`, penulisan ditolak secara aman untuk mencegah data-loss identitas.
  - `src/v3/tools/save-reservation.tool.ts`:
    - Mengimpor dan mere-export `isGenericCustomerName` kanonis dari `name-sanitizer.ts` (menghapus duplikasi leksikon lokal).
  - `src/routes/admin/reservation-crud.route.ts`:
    - Meneruskan opsi `{ force }` pada endpoint admin `/api/admin/reservation/quick-hold` agar penimpaan hanya terjadi atas kehendak eksplisit admin.
  - `src/utils/reservation-text-parser.ts`:
    - Menghapus blok fallback pembajakan nama bayi ke nama Bunda (L424-430 & L989-990). Jika Nama Bunda kosong/placeholder, nama dibiarkan kosong dan data anak tetap hidup terisolasi pada entitas `babies`.
  - `src/services/waha-history-sync.service.ts`:
    - Memperbaiki kondisi backfill menjadi *true empty backfill* (`isCurrentGeneric && !isGenericCustomerName(customerName)`).
  - `src/services/reservation-lifecycle.service.ts` & `src/state-machine/machine.ts` & `src/routes/admin/reservation-dispatch.route.ts`:
    - Menambahkan guard `!isGenericCustomerName(customerName)` sebelum mencoba memperbarui nama, dan mendeteksi gender/sapaan pria (`Ayah Rudi` alih-alih `Bunda Rudi`).
- **Pengujian & Validasi**:
  - `tests/unit/customer-name-protection.test.ts`: 11 uji unit adversarial mencakup 7 skenario (anti-pembajakan nama bayi, proteksi nama lintas reservasi, backfill nama generic, anti-penimpaan WAHA, admin force override, gelar ayah, helper kanonis).
  - `tests/unit/capi-payload-sanitizer.test.ts`: Menyelaraskan ekspektasi uji dengan aturan proteksi identitas (nama bunda tetap falsy, nama bayi ada di `babies[0].name`).
  - Verifikasi: `npm run build` (zero error) dan 96 uji unit terkait 100% hijau.


#### 2026-10-22 - Feat: Tabel Tarif Ongkir Homecare Terklasifikasi Dinamis pada Halaman Pricelist Publik (/pricelist)

- **Latar Belakang & Kebutuhan**:
  - Halaman publik `/pricelist` sebelumnya hanya menyajikan daftar paket layanan dan harga treatment, tanpa informasi biaya transportasi / ongkir homecare.
  - Sesuai arahan pengguna, tabel ongkir menampilkan tarif standar normal secara bersih tanpa embel-embel promo/coret/diskon, dan tier jarak diklasifikasikan/dikelompokkan sesuai kesamaan tarif ongkir di posisi paling bawah halaman.
- **Arsitektur & Perubahan (100% Data-Driven & SaaS-Ready)**:
  - `src/services/pricelist.service.ts`:
    - Mengintegrasikan `getDeliveryTiersFromDb(tenantId)` ke dalam `getPricelistPayload()`.
    - Menambahkan `deliveryTiers: DeliveryTier[]` ke antarmuka `PricelistPayload` secara dinamis dari tabel `delivery_tiers` (fallback file saat DB offline).
  - `src/landing/public/pricelist.html`:
    - Menambahkan fungsi pengelompokan kontigu `groupTiersByFee(tiers)`: menggabungkan tier jarak berurutan yang memiliki nominal tarif sama (misal 5–7 km & 7–10 km menjadi `> 5 – 10 km: Rp 15.000`; 10–15 km & 15–20 km menjadi `> 10 – 20 km: Rp 25.000`; 20–25 km & 25–30 km menjadi `> 20 – 30 km: Rp 35.000`; dan `0 – 5 km: GRATIS`).
    - Merender kartu responsif tabel ongkir di posisi paling bawah halaman (`#sec-ongkir`) sebelum footer trust badges, lengkap dengan catatan rute Google Maps dan tombol CTA WhatsApp *"Cek Ongkir Alamat Saya"*.
    - Menambahkan tab navigasi `🛵 Ongkir` pada bilah atas yang otomatis melakukan smooth scroll ke tabel ongkir.
    - Menghubungkan kata kunci pencarian (*"ongkir"*, *"jarak"*, *"biaya kirim"*, *"delivery"*) agar menampilkan tabel ongkir.
  - `tests/integration/pricelist-dynamic.test.ts`:
    - Menambahkan uji integrasi test #13 untuk memvalidasi penyajian tabel ongkir terklasifikasi, hidrasi data `deliveryTiers`, dan urutan penempatan elemen di paling bawah halaman.

#### 2026-10-22 - Fix: Tahap B Post-Audit CAPI — Hardening Export, event_id Purchase Deterministik, action_source per Event & Matching Geo Tenant-Aware

- **Akar Masalah (Tahap A audit A-001…A-012, disetujui user untuk eksekusi Tahap B test-first)**:
  1. Export Audience CSV PII tanpa audit log, tanpa rate limit, dan dapat diakses role staff (risiko exfil massal nomor pasien).
  2. `event_id` Purchase memakai `Date.now()` pada trigger manual → force-resend membuat event duplikat di Meta (dedup gagal).
  3. `action_source` semua event `'chat'` — salah semantik utk PageView (Line of Business messaging), mengganggu optimasi & burdensome di Events Manager.
  4. `hashedState`/`hashedCountry`/domain fallback hardcode ke satu klinik → melanggar mandat SaaS multi-tenant.
- **Perubahan**:
  - `src/services/capi.service.ts`: `DEFAULT_CAPI_MATCHING_GEO` + `getTenantCapiMatchingGeo()` (override via `Tenant.settings.capiMatchingGeo`), `buildDeterministicPurchaseEventId()` (`pur_{tenantId}_{reservationId}`) dengan seed timestamp dari eventTime/adClick/created_at (bukan `Date.now`), `action_source` dinamis (`website` untuk PageView, `chat` untuk messaging, `business_messaging` via `useBusinessMessaging`), guard dummy/sandbox di-skip untuk PageView, domain fallback hardcode dihapus (tanpa konfigurasi → undefined).
  - `src/routes/admin/customers.subroute.ts`: rate limit 5/menit, RBAC super_admin/tenant_admin (staff 403), audit log `CUSTOMER_AUDIENCE_EXPORT`, header `X-Total-Rows`, persist `metaAudienceLastExportAt/Count` (fail-open), endpoint meta `GET .../audience-export/meta`.
  - `src/routes/admin.route.ts`: prefix `audience-export` masuk `superAdminOnlyPrefixes`.
  - `src/routes/admin/reservation-dispatch.route.ts`: force-resend kini memakai ulang `event_id` pengiriman pertama (`legacyEventIdForResend`) bila `purchase_event_sent_at` sudah terisi.
  - `packages/admin-dashboard/src/pages/tenant/CustomerDatabase.tsx`: gate tombol export per role, toast 403/429, info "Terakhir export" dari endpoint meta.
- **Test**: unit `purchase-event-id-stability` (4), `capi-action-source` (3), `capi-matching-geo` (3); integrasi `customer-audience-export` (6, termasuk rate limit & audit); RBAC guard diperluas. Suite CAPI terkait 42 test hijau.
- **Dokumentasi**: klaim `order_id` "Meta Blueprint" dikoreksi (docs Meta menaruh `order_id` di keluarga Original Event Data; `custom_data` dipertahankan sementara sebagai keputusan sadar). Utang email (A-009) dicatat di KNOWN_ISSUES #272. Verifikasi efektif di Events Manager Meta masih OPEN.

#### 2026-10-22 - Fix: Default Meta Purchase Policy ke Dual Event, Penguncian Dedup event_id & Export Audience Meta

- **Akar Masalah & Koreksi Audit (Tindak Lanjut Entri 2026-10-21)**:
  1. `SUPPRESS_REPEAT` sebagai default membuang sinyal repeat order dari Meta. Meta tidak membedakan pembeli baru vs lama secara otomatis; menahan event justru menghilangkan sinyal LTV yang berguna. Praktik yang dianjurkan: kirim event terpisah dan jadikan event pasien baru sebagai target optimasi akuisisi.
  2. `ALL_WITH_TAG` (`opt_out: true`) tidak menyelesaikan keluhan angka purchase di laporan. Dokumentasi resmi Meta (Server Event Parameters, 12 Feb 2026): "If set to `true`, we only use the event for attribution" — event tetap dihitung di atribusi, hanya dikeluarkan dari optimasi delivery. Copy UI/CHANGELOG sebelumnya menyesatkan dan sudah dikoreksi.
  3. Deduplikasi Meta memakai pasangan `event_name` + `event_id`. Implementasi Purchase sudah deterministik (`{trackingCode}_pur_{reservationId}_{originalEventTime}`), tetapi belum ada test yang mengunci stabilitas retry dan keunikan antar-reservasi.
  4. Klaim "16 test gagal pre-existing" diverifikasi ulang: pada HEAD `6db62612` dan baseline `55420e0f` hasilnya identik **15 test gagal di 8 file** (bukan 16, angka berfluktuasi seperti dicatat).
  5. Akar masalah atribusi tetap di exclusion/attribution Ads Manager (identitas WA vs FB/IG, view-through, Advantage Audience) — belum terbukti, masih hipotesis operasional.

- **Perubahan yang Dilakukan**:
  - **Default kebijakan `DUAL_EVENT`**: `src/services/capi.service.ts` (fallback service), `.env.example`, `Settings.tsx`, `MetaCapiPanel.tsx`, dan endpoint GET settings. Repeat order kini dikirim sebagai `ReturningCustomerPurchase` (sinyal LTV tetap ada) sementara `Purchase` tetap murni untuk optimasi akuisisi.
  - **Koreksi copy & label**: opsi `SUPPRESS_REPEAT` tidak lagi berlabel "Disarankan"; `ALL_WITH_TAG` menjelaskan bahwa event tetap dihitung di laporan atribusi.
  - **Penguncian dedup `event_id`**: test baru menegaskan retry reservasi yang sama menghasilkan `event_id` identik, reservasi berbeda menghasilkan ID berbeda, dan event repeat berprefix `returning_` (Meta dedup memakai `event_name` + `event_id`).
  - **Export Audience Meta (akar masalah exclusion)**: endpoint `GET /api/admin/customers/audience-export` menghasilkan CSV kolom `phone` berformat internasional `62…` (tanpa `0`/`+`), dinormalisasi via `normalizePhoneID`, di-dedupe, mengecualikan soft-deleted/sandbox/staf internal, dan fail-closed saat DB offline. Tombol **Export Audience** ditambahkan di header modul Database Customer (bukan halaman baru).

- **Dampak & Verifikasi**:
  - Test CAPI: `capi-repeat-purchase-policy` 14 test + `capi-repeat-order` 8 test hijau; total suite CAPI 31+ hijau.
  - Test baru `tests/integration/customer-audience-export.test.ts` (3 test) hijau: normalisasi+dedupe, fail-closed DB offline, tolak request tanpa API key.
  - Verifikasi pre-existing: 9 file terkait tetap **15 gagal / 80 lulus** identik dengan baseline sebelum commit CAPI.

- **Utang Teknis Tercatat**: tipe `MetaRepeatDecision` belum terpakai. **Koreksi 2026-10-22**: klaim `order_id` "sesuai Meta Blueprint" TIDAK dapat dipertanggungjawabkan — dokumentasi resmi Meta menaruh `order_id` di keluarga parameter **Original Event Data** (bukan `custom_data`); struktur JSON lengkap `original_event_data` belum terverifikasi (halaman docs mengembalikan HTTP 400). `order_id` TETAP dikirim di `custom_data` hingga diverifikasi via Payload Helper/test_event_code (lihat #270).

#### 2026-10-21 - Feat: Isolasi Atribusi Repeat Purchase Meta CAPI & Proteksi Metrik CAC Iklan

> **Koreksi 2026-10-22**: default kebijakan diubah menjadi `DUAL_EVENT`; klaim bahwa `ALL_WITH_TAG` melindungi metrik CAC perlu dibaca sebagai "melindungi optimasi delivery" saja — event tetap dihitung di laporan atribusi Meta.

- **Akar Masalah & Kebutuhan (Audit Transkrip & Evaluasi Kampanye Iklan)**:
  1. Pelanggan repeat order (Bunda Retno & Bunda Nurul Hidayati) yang melakukan pemesanan pada 18–21 Oktober teratribusi ke kampanye prospecting dingin (#LPWA Kala Purchase Campaign v15), menghasilkan pencatatan 4 website purchase senilai Rp 385.000 di Meta Ads Manager (padahal pasien baru riil hanya 2 orang senilai Rp 325.000).
  2. Daftar eksklusi Custom Audience di Meta Ads Manager bocor karena ketidaksesuaian identitas (nomor WA klinik vs email/nomor FB/IG), jendela atribusi 1-day view-through, dan ekspansi otomatis Advantage Audience.
  3. Belum adanya pemisahan deterministik di Conversions API (CAPI) antara transaksi pasien baru (CAC prospecting) vs pasien lama (LTV retensi), sehingga optimizer Meta terdistorsi oleh konversi repeat order.

- **Perubahan yang Dilakukan (Sesuai Final Plan: Isolasi Atribusi Repeat Purchase Meta CAPI)**:
  - **Fase 0 (Verifikasi Sumber Event)**:
    - Memverifikasi bahwa browser pixel landing page tidak menembak event `Purchase` (100% server-side via CAPI), sehingga gerbang CAPI backend menjadi satu-satunya otoritas pengiriman konversi.
  - **Fase 1 (Kontrak Kebijakan Tenant & Endpoint Settings)**:
    - Di `src/services/capi.service.ts`: Mengekspor tipe `MetaPurchasePolicy` (`SUPPRESS_REPEAT` | `DUAL_EVENT` | `ALL_WITH_TAG`), `MetaRepeatDecision`, dan fungsi `getTenantMetaPurchasePolicy()`. Membaca `Tenant.settings.metaPurchasePolicy` dengan fallback fail-safe ke `SUPPRESS_REPEAT` saat DB offline / nilai tidak valid (zero migrasi DB).
    - Di `src/routes/admin/settings.subroute.ts`: Menambahkan endpoint `GET /api/admin/settings/meta-purchase-policy` dan `PUT /api/admin/settings/meta-purchase-policy` dengan validasi enum serta pencatatan audit log admin.
  - **Fase 2 (Hardening Payload & Gerbang Deterministik)**:
    - Di `src/services/capi.service.ts`: Memperbarui payload `Purchase` CAPI: menambahkan `custom_data.customer_segmentation` (`new_customer_to_business` vs `existing_customer_to_business`) dan `custom_data.order_id`. **Koreksi 2026-10-22**: `customer_segmentation` di `custom_data` sesuai contoh resmi dokumentasi Meta; penempatan `order_id` di `custom_data` TIDAK didukung dokumentasi resmi (dokumen menaruhnya di keluarga Original Event Data) — dibiarkan sementara dan dicatat sebagai utang verifikasi di #270.
    - Mengintegrasikan evaluasi kebijakan sebelum circuit breaker: jika repeat order dan kebijakan `SUPPRESS_REPEAT`, fungsi langsung mengembalikan `{ success: true, skipped: true, policy }` tanpa koneksi jaringan ke Graph API. Opsi `DUAL_EVENT` mengubah nama event menjadi `ReturningCustomerPurchase`, sedangkan `ALL_WITH_TAG` menyematkan parameter resmi Meta `opt_out: true`.
    - Menyediakan escape hatch `customData.force_send_repeat_purchase` untuk kebutuhan pengiriman paksa oleh staf/admin dengan audit log terisolasi.
  - **Fase 3 (Penanganan Skipped di Jalur Kirim Admin & Recovery)**:
    - Di `src/routes/admin/reservation-dispatch.route.ts` (`POST /reservations/:id/approve-purchase`): Jika skipped, memperbarui reservasi `purchase_review_status: 'approved'`, mempertahankan `purchase_event_sent_at` tetap null, mengembalikan status HTTP 200 dengan note transparan, serta mencatat `capi_suppressed: true` di audit log.
    - Menambahkan field `capi_policy` dan `will_suppress_capi` pada endpoint review queue agar staf mengetahui status CAPI sebelum melakukan approval.
    - Memperbarui `customers.subroute.ts`, `meta-attribution.subroute.ts`, dan `scripts/recover-blocked-capi-events.ts` untuk menangani respons skipped secara elegan.
  - **Fase 4 (Visibilitas UI Admin Dashboard)**:
    - Di `packages/admin-dashboard/src/components/settings/MetaCapiPanel.tsx` & `Settings.tsx`: Menambahkan radio group konfigurasi 3 opsi kebijakan Repeat Purchase Policy dengan penjelasan awam konsekuensi optimizer.
    - Di `packages/admin-dashboard/src/pages/tenant/MetaCapiQueue.tsx`: Menambahkan badge visual `🔁 Repeat Order • CAPI Filtered` pada daftar antrean serta notifikasi toast informatif saat transaksi repeat di-approve tanpa transmisi CAPI.
  - **Fase 5 (Pengujian Unit & Integrasi Adversarial)**:
    - Membuat suite pengujian komprehensif `tests/unit/capi-repeat-purchase-policy.test.ts` (12 pengujian) mencakup: pasien baru, repeat order suppress, dual event, all with tag, bypass force_send, fallback DB offline, riwayat reservasi batal/hold yang tidak dihitung repeat, sanitasi SHA-256 PII, endpoint GET/PUT, alur approve skipped, dan akurasi badge `will_suppress_capi` pada baris riwayat terkirim (post-audit).
    - Menjaga integritas suite `tests/unit/capi-repeat-order.test.ts` (8/8 lulus) dan total seluruh 27 pengujian CAPI (4 suite: `capi-repeat-order`, `capi-repeat-purchase-policy`, `capi-queue-attribution`, `capi-queue-integrity`) lulus 100% tanpa regresi.

- **Dampak & Verifikasi**:
  - `npm run build` root backend berhasil 0 error.
  - `npm run build` di `packages/admin-dashboard` berhasil 0 error.
  - Seluruh 27 test CAPI (4 suite) lulus 100%.
  - Full suite (`npm test`) berstatus MERAH, tetapi SELURUH kegagalannya bersifat **pre-existing** (bukan dari fitur ini; bukti revert-and-rerun 7 file CAPI ke HEAD pada 2026-10-21 menghasilkan kegagalan yang sama). Pengukuran terakhir pasca-hardening post-audit: **16 test gagal di 9 file** (5804 lulus). File terkait: `copilot-tenant-gate`, `v3-conversation-matrix` (2), `agent-runner`, `adversarial-reservation-resilience`, `catalog-seed-drift` (3), `chat-schedule-extractor` (2), `reservation-idempotency-request-id`, `reservation-security-and-integrity` (4), `staff-otw-chat-poison`. Daftar ini berfluktuasi antar-run (mis. `production_edge_cases` gagal pada baseline awal, kini hijau); tidak ada file kegagalan baru akibat perubahan ini.


#### 2026-10-20 - Fix: Penyelarasan Gerbang OTW H-2, Penghapusan Bypass Peta Senyap, & Idempotensi Endpoint OTW

- **Akar Masalah & Kebutuhan (Gate-0 Terkunci)**:
  1. Ketidakselarasan batas jendela OTW frontend vs backend: frontend sebelumnya memakai `DEPART_WINDOW_MINUTES = 60` sementara backend menerapkan gerbang H-2 jam (H-120 s/d toleransi H+15), menimbulkan drift batas waktu dan penolakan 400.
  2. Adanya tautan bypass peta senyap (`<a href={navUrl}>Peta</a>`) pada mode jam tiba langsung (H-10) yang membuka navigasi Google Maps tanpa mengirimkan notifikasi OTW ke pasien.
  3. Endpoint `POST /api/staff/reservations/:id/otw` belum memiliki proteksi idempotensi sisi server: dua klik cepat, dua tab bersamaan, atau panggilan dari entry point berbeda berisiko mengirim pesan WhatsApp ganda ke customer.
  4. Keputusan aksi UI tombol di kartu tugas staf (`StaffToday.tsx`) sebelumnya dilakukan via rentetan ekspresi boolean inline tanpa pemisahan logika murni yang dapat diuji tanpa dependensi render DOM.

- **Perubahan yang Dilakukan (Sesuai Final Plan: Penyelarasan Gerbang OTW H-2 & Penghapusan Bypass Peta Senyap)**:
  - **Fase 1 (Satu Kontrak Gerbang Waktu)**:
    - Di `packages/admin-dashboard/src/utils/geoUtils.ts`: Mengganti konstanta lama dengan `OTW_OPEN_MINUTES_BEFORE = 120`, `OTW_GRACE_MINUTES_AFTER = 15`, memisahkan pre-warm GPS ke konstanta mandiri `GPS_WARMUP_MINUTES = 60`, serta mengekspor `getOtwGate()` (membandingkan milidetik mentah identik dengan backend) dan `isWithinGpsWarmupWindow()`.
    - Di `packages/admin-dashboard/src/pages/staff/StaffToday.tsx`: Memperbarui `isOtwAllowed` menggunakan `getOtwGate(task.bookingDate).allowed`, `hasDepartWindowTask` menggunakan `isWithinGpsWarmupWindow`, menambahkan guard `if (sendingOtwId) return;`, dan menyatukan penanganan toast informatif/peta pada `handleUnifiedDepart`.
  - **Fase 2 (Penghapusan Bypass Peta Senyap)**:
    - Di `StaffToday.tsx`: Menghapus tautan senyap `<a href={navUrl}>Peta</a>` pada H-10 dan menggantinya dengan tombol `<button onClick={(e) => requestNavigation(task, e)}>OTW</button>`, sehingga pada H-10 tombol "Sampai" tetap aksi utama (primary) dan tombol kedua adalah "OTW" yang memicu alur kirim OTW + buka peta.
  - **Fase 3 (Idempotensi Endpoint OTW)**:
    - Di `src/routes/staff/today.subroute.ts`: Menyisipkan guard idempotensi setelah validasi status terminal. Jika reservasi sudah memiliki `otw_sent_at` dan bukan `forceResend` oleh supervisor, endpoint mengembalikan HTTP 200 `{ success: true, data: { alreadySent: true, otwSentAt, status } }` tanpa mengirim pesan WhatsApp ulang atau memutasi database. Menambahkan dukungan `forceResend: true` untuk peran supervisor.
    - Di `StaffToday.tsx` & `TodayTreatments.tsx`: Menangani respons `alreadySent: true` dengan sinkronisasi state lokal dan menampilkan toast info bahwa pesan sudah pernah dikirim.
  - **Fase 4 (Ekstraksi Resolver Aksi UI)**:
    - Membuat modul logika murni baru `packages/admin-dashboard/src/pages/staff/taskAction.ts` (`resolveTaskAction`) yang mengembalikan `{ primary: 'complete'|'arrive'|'otw'|'map', secondary: 'otw'|null, showExtraNav }` tanpa efek samping DOM.
    - Mengintegrasikan `resolveTaskAction` ke dalam IIFE tombol aksi kartu tugas di `StaffToday.tsx`.
  - **Fase 5 (Pengujian Unit & Integrasi Adversarial)**:
    - Memperbarui `tests/unit/depart-window.test.ts` (19 test) mencakup batas jendela H-121, H-120, H-90, H-5, H+15, H+16, milidetik mentah 15m30s, dan pre-warm GPS 60 menit.
    - Membuat `tests/unit/task-action.test.ts` (9 test) mencakup seluruh 7 skenario transisi state aksi UI.
    - Menambahkan pengujian idempotensi, supervisor forceResend, dan batas jendela H-121/H+16 di `tests/integration/otw-depart-endpoint.test.ts` (total 17 test lulus).
  - **Fase 6 (Dokumentasi & Known Issues)**:
    - Memperbarui `docs/KNOWN_ISSUES.md`: Menyelesaikan entri #165a, memperbarui #217 terkait retensi `OtwConfirmModal` dan pemisahan `GPS_WARMUP_MINUTES`, serta mencatat utang SaaS konstanta global OTW.

- **Dampak & Verifikasi**:
  - `npm run build` root backend berhasil 0 error.
  - `npm run build` di `packages/admin-dashboard` berhasil 0 error.
  - Seluruh 45 test pada 3 suite terkait lulus 100% tanpa regresi.


#### 2026-10-19 - Fix: Resolusi Fondasional Quick Hold & Kontrak Data purchase_review_status (Opsi A)

- **Akar Masalah & Insiden Nyata**:
  1. Fitur Quick Hold (`POST /api/admin/reservation/quick-hold`) di server produksi mengalami HTTP 500 `DATABASE_ERROR` saat admin mencoba menahan slot jadwal.
  2. Audit commit `8c763f2` menemukan bahwa `reservation-core.service.ts` mengirim `purchase_review_status: null` untuk reservasi berstatus non-confirmed (hold/intake tanpa tanggal). Namun, di skema PostgreSQL live kolom `reservations.purchase_review_status` didefinisikan sebagai `character varying NOT NULL DEFAULT 'pending'`.
  3. Prisma runtime Client menolak input `null` pada kolom NOT NULL dan memicu kegagalan validasi bertingkat (`Argument 'customer' is missing`).
  4. Selain itu, ditemukan field ilegal `pendingScheduleCheck` yang dikirim ke Prisma `createData` pada reservasi tanpa tanggal (bukan kolom model `Reservation`), yang memicu error `Unknown argument pendingScheduleCheck`.

- **Perubahan yang Dilakukan (Sesuai Plan Resolusi Fondasional Quick Hold Opsi A)**:
  - **Fase 0 & 1 (Kontrak Data & Core Service)**:
    - Di `src/services/capi-review-status.ts`: Menambahkan konstanta `PURCHASE_REVIEW_NOT_APPLICABLE = 'not_applicable'`, daftar eksklusi `CAPI_QUEUE_EXCLUDED_RESERVATION_STATUSES = ['cancelled', 'rejected', 'hold']`, memperbarui `resolveNextPurchaseReviewStatus` agar fallback pada `not_applicable`, dan menambahkan `resolvePurchaseReviewOnConfirm`.
    - Di `src/services/reservation-core.service.ts`: Mengganti penulisan `null` dengan sentinel `PURCHASE_REVIEW_NOT_APPLICABLE` (baris 805 & 1012), menghapus field ilegal `pendingScheduleCheck` (baris 814 & 1024), dan mengetikkan `createData: Prisma.ReservationUncheckedCreateInput` untuk mencegah field liar di masa depan.
  - **Fase 2 (State Machine: hold/intake -> confirmed)**:
    - Di `src/routes/admin/reservation-dispatch.route.ts`: Pada 3 endpoint (`PATCH /confirm`, `PATCH /:id`, dan `PATCH /:id/status`), saat status reservasi berubah menjadi `confirmed`, kolom `purchase_review_status` dimutasi secara deterministik via `resolvePurchaseReviewOnConfirm(existing)` menjadi `pending` (atau mempertahankan `approved`/`ignored_outlier`). Paritas fallback in-memory store disamakan.
  - **Fase 3 (Gerbang Antrean CAPI Kanonis)**:
    - Di `src/routes/admin/reservation-dispatch.route.ts`: Menyaring status hold/cancelled/rejected (`status: { notIn: [...CAPI_QUEUE_EXCLUDED_RESERVATION_STATUSES] }`) dari query `/api/admin/capi-queue` dan fallback memory store, serta mensyaratkan `booking_date: { not: null }` untuk status `pending`.
  - **Fase 4 (Audit Produksi Read-Only)**:
    - Menjalankan audit SQL langsung di PostgreSQL server produksi (`43.173.11.79:1403`): `hold_tercemar = 0`, `intake_tercemar = 0`. Tidak ada data historis yang rusak di database produksi karena seluruh request hold yang gagal terhenti di level 500 tanpa ter-commit.
  - **Fase 5 (Adversarial Unit Tests)**:
    - Menyelaraskan dan menambahkan 3 pengujian di `tests/unit/capi-queue-first-workflow.test.ts` (resolver payment, transisi konfirmasi, dan filter isolasi tenant antrean CAPI memory fallback).
    - Menambahkan 2 pengujian di `tests/unit/admin-quick-hold.test.ts` (verifikasi hold menulis `not_applicable` & bebas `pendingScheduleCheck`, serta transisi `/confirm` mengubah `purchase_review_status` menjadi `pending`).

- **Dampak & Verifikasi**:
  - `npm run build` sukses 0 error.
  - Seluruh test terkait (admin-quick-hold, capi-queue-first-workflow, customer-address-book, dashboard-slot-recommendation) 100% lulus (58 test passed). Zero migrasi database (schema tetap utuh).


#### 2026-10-19 - Feat & Fix: Penyempurnaan Alamat ke-2 & Pengalaman Admin (Buku Alamat v2, Edit Mode, Komitmen Booking Modal, Rekomendasi Slot Murni & Detail Reservasi)

- **Akar Masalah & Kebutuhan**:
  1. Pengeditan kartu alamat tersimpan belum memiliki antarmuka edit lengkap di admin dashboard maupun route PUT di backend (hanya terbatas ubah label/hapus), sehingga perbaikan alamat atau titik GPS pelanggan multi-rumah memerlukan penulisan ulang manual.
  2. Isolasi tenant pada `src/routes/admin/customers.subroute.ts:474` masih memakai hardcoded `DEFAULT_TENANT_ID` alih-alih `tenantId` dari sesi request.
  3. Pada modal pembuatan reservasi (`CreateReservationModal.tsx`), pemilih kartu alamat hanya muncul jika alamat >= 2 (sehingga pelanggan ber-1 kartu tidak bisa memilih secara eksplisit), dan perubahan teks alamat secara manual berisiko mengalami ghost-shadowing (teks diganti tapi `customerAddressId` kartu lama tetap terkirim tanpa konfirmasi).
  4. Logika rekomendasi slot pada modal booking bercampur dengan state UI React dan belum menggunakan koordinat kartu alamat terpilih (D-4 chain).
  5. Modal detail reservasi (`ReservationDetailModal.tsx`) belum memprioritaskan kartu reservasi terpilih (`card.lat`, `card.lng`, `card.location_source`) untuk rute Google Maps dan badge akurasi GPS.

- **Perubahan yang Dilakukan (Sesuai docs/plans/PLAN_BUKU_ALAMAT_V2_REVISI_2026-10-19.md)**:
  - **Fase 1 (Backend Seam & TDD)**:
    - Memperbaiki kebocoran isolasi tenant di `src/routes/admin/customers.subroute.ts:474` menggunakan `tenantId` dari request.
    - Mengimplementasikan endpoint kanonis `PUT /api/admin/customers/:id/addresses/:addressId` via seam `customerService.upsertSavedAddress`, validasi IDOR deterministik, validasi panjang label (maks 60 karakter), dan gate `coordsChanged` untuk memanggil `syncActiveReservationsForCustomer` non-throwing saat koordinat kartu berubah.
    - Memperluas `upsertAddressIntoList` di `src/domain/customer-address.ts` agar mendukung pencocokan kartu berbasis `input.id` (kunci kanonis V2).
    - Menambahkan 5 uji unit TDD di `tests/unit/customer-address-book.test.ts` (`describe('PUT: edit alamat lengkap')`), total 33 uji lulus 100%.
  - **Fase 2 (AddressBookDrawer Edit Mode & Alat Lokasi Cerdas)**:
    - Menambahkan form edit lengkap di `AddressBookDrawer.tsx` (`editingAddress`, `initialEditingCardId`) untuk label, alamat lengkap, landmark, kelurahan, kecamatan, kota, koordinat, dan ongkir kartu.
    - Mengintegrasikan alat lokasi: resolver shortlink Google Maps (`useMapsShortlinkResolver`), geocoding Nominatim, kalkulasi Haversine dari koordinat klinik (`CLINIC_COORDS`), dan tiering ongkir dinamis dari `/api/admin/delivery-tiers`.
    - Menambahkan touch-target aksesibel `min-h-[44px]` dan konfirmasi perubahan koordinat terhadap jadwal aktif.
  - **Fase 3 (Integrasi WhatsApp LiveChat)**:
    - Memasang `AddressBookDrawer` di `LiveChatMonitor.tsx` berdampingan dengan form edit pelanggan dengan layer overlay yang tepat.
    - Menambahkan badge interaktif `📍 {n} alamat tersimpan` di bawah detail alamat lengkap pasien dan tombol footer `Buku Alamat`.
    - Cache hitungan kartu per-customer tanpa polling ganda.
  - **Fase 4 (Alur Booking Modal & Rekomendasi Slot Murni)**:
    - Mengaktifkan pemilih alamat pada `CreateReservationModal.tsx` untuk `savedAddresses.length >= 1` dan tombol "+ Alamat Baru Untuk Jadwal Ini".
    - Mencegah mismatch teks alamat vs kartu terpilih: menambahkan submit blocker dengan toast peringatan injak dan chip status persisten, serta tombol "Perbarui Kartu Ini" untuk membuka drawer edit kartu langsung (`correctingCardId`).
    - Mengekstrak fungsi rekomendasi slot murni tanpa state `recommendSlots` ke `packages/admin-dashboard/src/utils/slotRecommendations.ts` dengan rantai koordinat D-4 (`selectedCard?.lat ?? selectedCustomerInfo?.lat ?? CLINIC_COORDS.lat`), penjaga travel time 15 menit, sorting dan deduplikasi multi-staf.
    - Menambahkan 4 uji unit baru di `tests/unit/dashboard-slot-recommendation.test.ts` (100% lulus).
  - **Fase 5 (Integritas Detail Reservasi)**:
    - Menyelaraskan `ReservationDetailModal.tsx` agar memprioritaskan data koordinat & alamat kartu reservasi (`card.lat`, `card.lng`, `card.address`, `card.location_source`) untuk navigasi Google Maps dan badge akurasi GPS, serta kartu ongkir (`card?.ongkir ?? customer?.ongkir`).

- **Dampak & Verifikasi**:
  - Root build dan packages/admin-dashboard build exit code 0.
  - Unit tests terkait alamat (`customer-address-book.test.ts`, `dashboard-slot-recommendation.test.ts`, `admin-create-reservation.test.ts`) 100% lulus tanpa regresi.


#### 2026-10-18 - Fix: Resolusi Fondasional Split-Brain Alamat (Fuzzy Toponimi, Paritas Cermin FE, Elevasi Primary GPS-Safe & Eliminasi Alarm Palsu Shareloc)

- **Akar Masalah**:
  1. Typo toponimi ("morokrembangab" vs "morokrembangan", variasi penulisan kelurahan/kecamatan intake) menyebabkan `addressesMatch` gagal mengenali rumah yang sama, melahirkan kartu duplikat split-brain (terbukti pada kasus Bunda Novi Hariyanti).
  2. Alur intake shareloc/lokasi belum menaikkan kartu alamat ber-GPS menjadi primary secara deterministik saat data diperbarui via profil.
  3. Dashboard livechat dispatch widget memunculkan banner & tombol "Minta Shareloc" secara palsu pada alamat yang berstatus `manual_staff` atau saat reservasi aktif sudah ber-GPS namun fallback chain membaca estimasi profil lama.
- **Domain (`src/domain/customer-address.ts` & cermin FE `packages/admin-dashboard/src/utils/addressMatch.ts`)**:
  - Menambahkan similarity checker toponimi fuzzy berbasis Levenshtein (ambang edit distance <= 2 atau relasi substring) yang di-guard ketat oleh `sameStreet === true`, kompatibilitas kota (`sameKota`), dan jarak spasial sentroid <= 3.000 meter.
  - Mempertahankan invarian anti-over-merge: dua rumah berbeda jalan atau jarak >3.000m tetap dievaluasi sebagai rumah berbeda.
  - `upsertAddressIntoList`: menjamin pemenang ber-`isPrimary: true` menurunkan kartu lain menjadi non-primary via `ensureSinglePrimary`.
- **Service (`src/services/customer.service.ts`)**:
  - `updateCustomerLocation`: menerima parameter `address`, menyimpannya ke `preferences.address`, dan menandai `isPrimary: true` pada `writeLoc` jalur root profil sehingga titik pin presisi GPS otomatis menjadi kartu alamat utama yang sah.
- **Frontend Dashboard (`packages/admin-dashboard`)**:
  - `LiveChatDispatchWidget.tsx`: membatasi trigger alarm shareloc hanya untuk `locationSource === 'estimated_area'` (status `manual_staff` dan `gps_pin` dianggap terverifikasi, mengeliminasi alarm palsu).
  - `LiveChatMonitor.tsx`: memperkaya chain fallback `dispatchLocationSource` dengan menyertakan `selectedChat?.locationSource`.
- **Skrip Healing (`src/scripts/heal-customer-addresses-split-brain.ts`)**:
  - Mendukung filter `--customer=<id>`, meningkatkan bobot pemenang untuk `location_source === 'gps_pin'` (+15) di atas estimasi lama, dan mewariskan koordinat GPS dari ghost ke winner.
- **Pengujian & Regresi**:
  - `tests/unit/address-match-toponimi.test.ts` (5 tests adversarial): uji typo toponimi 680m, swap kelurahan/kecamatan, anti-over-merge beda jalan/kota/>3km.
  - `tests/unit/dashboard-address-match-parity.test.ts`: diperluas 5 vektor baru (total 15 tests) memastikan paritas 1:1 antara BE dan FE.
  - `tests/unit/customer-address-gps-elevation.test.ts` (2 tests): memvalidasi elevasi kartu GPS ke primary tanpa merusak isolasi rumah kedua.
  - Gerbang regresi lokal: 80 unit test terkait alamat 100% hijau; `npm run build` root dan dashboard exit 0.


#### 2026-10-18 - Feat: Logo Tenant-Aware & Floating Promo Diskon Interaktif pada Halaman Pricelist Publik

- **Akar Masalah & Kebutuhan Arsitektur**:
  - Halaman publik `/pricelist` sebelumnya menyajikan markup SVG logo Kala secara statis dan kaku di template HTML, melanggar prinsip multi-tenant (SaaS-readiness).
  - Belum tersedia mekanisme penawaran promosi diskon interaktif yang fleksibel dan data-driven untuk mengonversi pengunjung landing page pricelist menjadi chat prospek di WhatsApp tanpa hardcode data bisnis.
- **Model Data & Seam Config (`src/config/pricelist-promo.ts` & `src/config/brand.ts`)**:
  - Konfigurasi promo disimpan secara tenant-aware pada kolom JSON `Tenant.settings.promo` (**tanpa migrasi schema DB**), dengan default netral & nonaktif (`enabled: false`).
  - Menyediakan sanitizer & boundary clamp: `discountPercent` (0..100%), `delaySeconds` (0..60 detik), strip `@` pada akun Instagram, pembersihan whitespace, serta validasi rules array.
  - Memperluas `BrandIdentity` dengan `logoUrl?: string` yang dibaca secara dinamis dari `Tenant.settings.brand.logoUrl` dengan in-memory caching per-tenant.
  - Menghubungkan promo ke payload server-side di `src/services/pricelist.service.ts` (`getPricelistPayload` -> `promo`).
  - Menambahkan aset logo resmi `/assets/kala-logo.svg` dengan warna `#FFBE9C` konsisten palet warm `--peach`, disajikan via endpoint statis `/assets/:filename` dengan header MIME `image/svg+xml`.
- **Backend Admin API (`src/routes/admin/settings.subroute.ts`)**:
  - Endpoint `GET /api/admin/settings/pricelist-promo`: mengambil konfigurasi promo pricelist, logo brand aktif, dan default value.
  - Endpoint `PUT /api/admin/settings/pricelist-promo`: memvalidasi URL logo (wajib http/https atau path `/assets/*`), melakukan sanitasi promo, merge atomik ke `Tenant.settings`, membersihkan in-memory cache, dan mencatat audit log `UPDATE_PRICELIST_PROMO_SETTINGS`.
- **Frontend Dashboard (`packages/admin-dashboard`)**:
  - Komponen baru `PricelistPromoPanel.tsx`: mengelola logo publik (dengan pratinjau langsung & opsi logo Kala), saklar promo (`ToggleSwitch`), delay detik, persentase diskon, akun Instagram, judul & subjudul badge, judul & deskripsi modal, editor syarat & ketentuan dinamis (tambah/hapus rule), serta template pesan klaim WhatsApp dengan variabel `{discount}` dan `{instagram}`.
  - Dimuat di halaman `Settings.tsx` pada kategori `META_MARKETING` (konsolidasi modul, tanpa bloat rute baru).
- **Template Publik (`src/landing/public/pricelist.html`)**:
  - Menghapus SVG Kala hardcoded; menggantikannya dengan `#brandLogo` dinamis yang merender `<img>` bila `brand.logoUrl` tersedia atau monogram inisial nama bisnis bila logo tidak diatur.
  - Floating Badge `#promoBadge`: muncul mengambang dengan animasi bob halus setelah `delaySeconds`, adaptif terhadap drawer pemilihan layanan (`body.drawer-open`), dan mendukung penutupan sesi via `sessionStorage`.
  - Pop-up Modal `#promoModal`: kartu penawaran rounded-3xl elegan dengan backdrop blur, nomor urut kontras tinggi, focus-trap keyboard (Tab terkurung & Escape untuk menutup), tombol klaim otomatis terhubung ke WhatsApp dengan pesan terinterpolasi, dan kepatuhan penuh `prefers-reduced-motion: reduce`.
- **Pengujian & Regresi**:
  - `tests/unit/pricelist-promo-config.test.ts` (7 tests): uji boundary clamp sanitizer, penanganan nilai anomali/null, pembersihan string, dan mekanisme in-memory caching.
  - `tests/integration/pricelist-promo-admin.test.ts` (3 tests): verifikasi GET/PUT endpoint admin, penolakan format URL logo tak valid (400), dan pembaruan pengaturan DB yang persisten.
  - `tests/integration/pricelist-dynamic.test.ts` (17 tests): verifikasi hidrasi promo aktif, fallback saat nonaktif/DB offline, isolasi multi-tenant antar slug klinik, proteksi adversarial XSS tag `</script>`, serta penyajian aset SVG `/assets/kala-logo.svg`.
  - Gerbang regresi: `npm run build` backend root exit 0; `npm run build` admin-dashboard exit 0; 27 tests terkait 100% hijau.
- **Dokumentasi**:
  - `docs/KNOWN_ISSUES.md`: menambahkan issue #268 mengenai ketiadaan rute/UI terdedikasi untuk `settings.brand` secara penuh (logo ditumpangkan di endpoint promo).
  - `docs/SAAS_READINESS_AUDIT.md`: memperbarui status kesiapan SaaS untuk modul promo pricelist dan brand logo tenant-aware.
  - `docs/changelog/INDEX.md`: diregenerasi via `node scripts/make-changelog-index.mjs --write`.


#### 2026-10-18 - Fix: Tindak Lanjut Audit Alamat (Flaky Test Timeout, Hardening API Buku Alamat, Konsistensi Chip Alamat Staf & Verifikasi Sheets F-7)

- **Akar masalah**: ronde audit pasca S-1..S-5 menyisakan 3 timeout flaky saat full-suite penuh (bukan regresi logika), route buku alamat menelan error tak terduga sebagai 500 generik sambil membocorkan `err.message`, `label` alamat tak berbatas panjang, chip provenance alamat tidak konsisten antar tab staf, dan klaim F-7 (Sheets basi) belum diverifikasi terhadap kode nyata.
- **Flaky test (deterministik, bukan masking)**: `tests/unit/media-mime-audio.test.ts` & `tests/unit/media-route-range.test.ts` mendapat `vi.setConfig({ testTimeout: 20000 })`; `tests/unit/customer-profile-edit-drift.test.ts` (Fase S-2) memindahkan impor/boot `buildApp()` ke `beforeAll` + `testTimeout 20000 / hookTimeout 30000`. Bukti: full suite kembali ke baseline **14 uji / 7 berkas** (189 dtk), trio flaky hilang.
- **Hardening API buku alamat (`src/routes/admin/customers.subroute.ts`)**: `POST /:id/addresses` & `PATCH .../:addressId/label` kini `console.error` internal + respons 500 generik ("Gagal menambahkan alamat. Silakan coba lagi." / "Gagal mengubah label alamat. Silakan coba lagi.") sehingga pesan internal tidak bocor.
- **Domain (`src/domain/customer-address.ts`)**: `MAX_ADDRESS_LABEL_LENGTH = 60` + `normalizeAddressLabel()` (trim + slice) dipakai `buildAutoLabel` (termasuk suffix) dan seam merge kartu; route menolak 400 "Label maksimal 60 karakter."; `AddressBookDrawer.tsx` menambah `maxLength` + guard toast (konstanta cermin).
- **Konsistensi provenance alamat staf (`packages/admin-dashboard/src/pages/staff/StaffToday.tsx`)**: chip `AddressUpdatedAtChip` ("Alamat diperbarui X jam lalu") sebelumnya hanya di tab "Hari Ini"; kini tampil juga di kartu tab upcoming (jadwal mendatang), kartu completed, dan modal detail tugas. Koreksi catatan audit: `StaffSchedule.tsx` bukan gap (proksi 13 baris ke `StaffToday defaultTab="upcoming"` yang memang sudah menampilkan alamat).
- **Verifikasi F-7 (Sheets) — LULUS tanpa perubahan kode**: `PrismaSheetsSyncStore.getReservation` (`sheets-sync.service.ts:389-418`) memang meng-`include` `customer_address`, `syncReservation:252` meneruskannya, dan `resolveLocation`/`resolveOngkir` memprioritaskan kartu di atas profil (sudah dikunci tes `customer-address-rumah-kedua.test.ts:248,275`). Yang tetap tertunda hanya override "profil lebih baru" (didokumentasikan di `KNOWN_ISSUES.md` #266.53).
- **Gerbang regresi**: `npm run build` root exit 0; `tsc --noEmit` dashboard exit 0; 7 berkas tes terkait hijau (35 tests); full suite `7 failed | 688 passed` = baseline pra-eksisting, **0 regresi baru**.
- **Dokumentasi**: `docs/KNOWN_ISSUES.md` #266 butir 1–3 & 5 ditandai FIXED/CLOSED + koreksi klaim U-4 + verifikasi F-7; INDEX changelog diregenerasi.
- **Verifikasi operasional Bunda Firda (Fase 2) — DIBATALKAN setelah dry-run produksi**: dry-run read-only pada reservasi `f9981d32` menunjukkan premis ghost-address TIDAK terpenuhi (reservasi berstatus `completed`, reservasi aktif pelanggan = 0; dua kartu berteks Sukolilo identik). `--commit` akan meng-upsert "Perumdos ITS" sebagai `isPrimary` dan menurunkan kartu primary Sukolilo tanpa bukti masalah → **tidak dieksekusi** atas keputusan user; temuan + catatan teknis (jalankan `node /app/dist/scripts/*.js`, backup di `/app/backups` ephemeral) dicatat di `KNOWN_ISSUES.md` #266.


#### 2026-10-18 - Feat: SSOT Media Balasan Cepat (/pricelist & /qris), Hardening bodyLimit 12MB & Kompresi Klien

- **Akar Masalah & Kebutuhan**:
  - Balasan cepat `/pricelist` sebelumnya belum mendukung resolusi gambar otomatis (SSOT) dari pengaturan tenant `pricelist_image_url`, sehingga staf harus mengunggah ulang brosur secara manual atau gambar tidak terlampir.
  - Unggah lampiran gambar kustom resolusi tinggi pada menu Balasan Cepat di dashboard kerap memicu error `Request body is too large` (HTTP 413) karena batas bawaan Fastify bodyLimit (~1MB) dan ketiadaan kompresi di sisi klien.
- **Backend (`quick-replies.subroute.ts`)**:
  - Menambahkan tipe media `PRICELIST` pada validator route POST dan PUT.
  - Helper deliverability `isDeliverableMediaRef`: memastikan hanya URL publik `http(s)` atau media outbound `/media/outbound/...` yang dikirim ke gateway; jika belum diunggah, `image_url` disetel `null` secara aman sehingga teks pesan tetap terkirim tanpa error.
  - Resolusi SSOT `resolveQuickReplyMedia`: secara dinamis membaca `getPricelistImageUrl(tenantId)` tanpa duplikasi storage (0 MB overhead).
  - Ensure-seed pada handler `GET /api/admin/quick-replies`: memastikan template default `/qris` dan `/pricelist` otomatis di-seed untuk tenant tanpa menghapus template kustom yang sudah ada.
  - Hardening rute `bodyLimit: 12 * 1024 * 1024` (12MB) pada POST dan PUT `/api/admin/quick-replies` untuk menampung data URL base64 gambar beresolusi tinggi.
- **Frontend Dashboard (`packages/admin-dashboard`)**:
  - `QuickReplies.tsx`: Kartu ke-4 "Pricelist Resmi" (SSOT Pricelist) lengkap dengan preview brosur dinamis dari `/api/admin/settings/pricelist-image` dan badge status di daftar kartu.
  - Kompresi gambar sisi klien di `QuickReplies.tsx` menggunakan `compressImageFile` profil `'chat'` (`imageCompressor.ts`), mereduksi ukuran file foto/brosur sebelum dikirim ke API.
  - `LiveChatMonitor.tsx` & `LiveChatComposer.tsx`: Menetapkan `fileName: 'pricelist-klinik'` saat `media_type === 'PRICELIST'` serta ikon `FileText` pada popover autocomplete quick reply.
- **Pengujian & Keamanan**:
  - `tests/unit/quick-replies.test.ts` (13 tests): pengujian `DEFAULT_QUICK_REPLIES` mencakup `/pricelist`, validasi ketat `isDeliverableMediaRef`, dan resolusi dinamis `resolveQuickReplyMedia` untuk PRICELIST (outbound terkirim, fallback lokal null, DB error fail-safe).
  - `tests/integration/quick-replies-media.test.ts` (4 tests): pengujian adversarial payload ~3MB lolos (bukan 413), penolakan tegas batas payload >12MB (413), keabsahan POST/PUT `media_type: PRICELIST`, dan penolakan validator `media_type` sembarang (400).
  - Gerbang regresi: `npm run build` root + dashboard 100% hijau; 17 tests terkait quick replies 100% hijau.


#### 2026-10-18 - Fix: Regresi Gerbang Recalc Jarak/Ongkir & Tulis Ganda (Audit Pasca S-1..S-5)

- **Akar masalah (fondasional, lintas lapisan)**: gerbang auto-recalc di `customer.service.ts`
  membandingkan nilai dengan hasil baca **SETELAH** `prisma.customer.update`
  (read-after-write). Akibatnya `coordsChanged` & `kecamatanDrift` **selalu false**:
  (a) edit koordinat eksplisit tidak lagi menghitung ulang jarak/ongkir; (b) koreksi
  drift wilayah (Suko→Waru) tidak lagi di-geocode ulang. Diperparah karena
  `getCustomerById` dapat mengembalikan **referensi objek cache memori** yang lalu
  dimutasi `Object.assign` pasca-tulis (retroaktif).
- **Fixed — snapshot PRA-TULIS**: `updateCustomer()` kini mengambil satu pembacaan
  `priorCustomer` sebelum tulis dan menyimpan **salinan primitif**
  (`priorLat/priorLng/priorKelurahan/priorKecamatan/priorKota/priorIsPrecise`).
  Seluruh gerbang (`coordsChanged`, `explicitCoords`, `preciseLocked`,
  `kecamatanDrift`, `hasCoords`, `needsGeocode`) dan fallback geocode memakai
  snapshot tersebut, bukan `finalCustomer`.
- **Removed — tulis ganda**: dua pemanggilan `repo.update()` di dalam
  `updateCustomer()` (tulis utama & recalc) dihapus; penulis kanonis tunggal adalah
  `prisma.customer.update` + sinkron cache memori (repo default
  `PostgresCustomerRepository` menulis ke tabel yang sama → duplikasi).
- **Changed — fail-visible**: kegagalan tulis hasil recalc tidak lagi ditelan
  `.catch(() => {})`; kini `console.error` menyertakan `customerId` + pesan error.
- **Tests**: `tests/unit/customer-profile-edit-drift.test.ts` — 4 uji regresi yang
  sebelumnya terhapus dipulihkan + 1 uji baru (koordinat eksplisit berubah dengan
  kecamatan sama → jarak & ongkir dihitung ulang). Bukti revert-and-rerun: uji
  tersebut GAGAL pada kode S-1..S-5 dan LULUS pada HEAD → regresi nyata.
- **Verifikasi**: `npm run build` exit 0; full suite 10 file gagal = 7 baseline
  pra-eksisting + 2 timeout media + 1 timeout S-2 (5178 ms) — himpunan yang sama
  terbukti pada kode HEAD (beban runner, bukan regresi logika).


#### 2026-10-18 - Fix: Penutupan Celah Seam Lokasi Tunggal, Relink Profil & Tombstone Anti-Rebirth (S-1..S-4, S-UX)

- **S-1 — Seam Relink Profil & Anti-Downgrade Koordinat (`customer.service.ts`)**:
  - `updateCustomer()`: menutup celah relink; saat profil customer mengalami modifikasi lokasi (`touchedLocation`), kini secara deterministik memanggil `syncSavedAddressFromLocation` dan `syncActiveReservationsAfterLocationChange` (dengan penanganan fail-safe anti-crash webhook chat).
  - Mengunci `location_source`: form yang mengirim kembali koordinat presisi tanpa perubahan (`coordsChanged === false`) tidak lagi mendowngrade `gps_pin` menjadi `manual_staff`.
- **S-2 — Gate Koordinat Benar-Benar Berubah (`customers.subroute.ts`)**:
  - `PUT /api/admin/customers/:id/location`: hanya memanggil `customerService.updateCustomerLocation` jika koordinat benar-benar berubah (`coordsChanged`). Mengedit landmark/catatan patokan tanpa mengubah titik koordinat tidak lagi memicu relink jadwal aktif ke rumah utama secara semena-mena.
- **S-3 — Tombstone Address Book Saat Hapus Kartu (Anti-Rebirth)**:
  - `src/domain/customer-address.ts`: menambahkan `AddressTombstone`, `parseAddressTombstones`, `pruneAddressTombstones` (max 20 entri FIFO, kedaluwarsa 90 hari), `matchesTombstone`, `removeMatchingTombstones`.
  - `customer.service.ts`: `deleteSavedAddress` merekam tombstone ke `Customer.preferences.address_tombstones`. `syncSavedAddressFromLocation` memeriksa tombstone sebelum membuat kartu baru (mencegah kartu terhapus bangkit kembali). `addSavedAddress` / `upsertSavedAddress` membersihkan tombstone yang cocok saat admin/user sengaja mendaftarkan kembali alamat tersebut.
  - `reservation-core.service.ts`: `resolveCustomerAddressId` memeriksa tombstone; kandidat alamat yang telah di-tombstone tidak akan dibuatkan kartu Rumah 2 baru melainkan fallback ke kartu utama.
- **S-UX — Aksesibilitas Drawer & Penambahan Alamat UI Admin**:
  - `AddressBookDrawer.tsx`: menambahkan listener tombol `Escape` untuk menutup drawer / membatalkan mode edit/tambah secara alami.
  - `AddressBookDrawer.tsx`: tombol dan form inline "+ Tambah Alamat" terpadu (label, jalan, kelurahan, kecamatan, kota, isPrimary) tanpa page-bloat.
  - `customers.subroute.ts`: route baru `POST /api/admin/customers/:id/addresses` dengan validasi label wajib dan respon 201.
  - `CustomerEditForm.tsx`: copy dialog konfirmasi diperjelas untuk memberitahu bahwa jika customer memiliki jadwal aktif, jadwal tersebut akan diselaraskan ke lokasi baru.
- **S-4 — Pengujian & Keamanan**:
  - `tests/unit/customer-profile-edit-drift.test.ts` (6 test): verifikasi relink jadwal aktif saat edit profil, fail-safe saat sync gagal, proteksi downgrade gps_pin, dan proteksi edit landmark tanpa ubah koordinat.
  - `tests/unit/customer-address-book.test.ts` (+9 test, total 27 test): verifikasi perekaman tombstone, anti-rebirth sync lokasi, pruning kedaluwarsa >90 hari, pembersihan tombstone saat re-add, fallback resolver, dan proteksi IDOR lintas-tenant (404).
  - Gerbang regresi: `npm run build` root + dashboard hijau; 9 test suites / 93 tests terkait alamat 100% hijau.


#### 2026-10-18 - Feat: Buku Alamat & Transparansi Alamat (R1–R4)

- **R1 — Backend buku alamat + Drawer admin**:
  - `src/domain/customer-address.ts`: helper murni `removeAddressFromList` (invarian tetap 1 primary; hapus primary → gelar pindah ke kartu `lastUsedAt` terbaru).
  - `src/services/customer.service.ts`: `deleteSavedAddress()` — **guard fail-closed**: kartu dipakai jadwal AKTIF DILARANG dihapus (`deleted:false + activeCount`, jendela `isActiveReservation` dihormati); hapus sukses membersihkan DUA sumber (preferences JSON + baris tabel `customer_addresses` via `deleteMany` → anti split-brain, event `ADDR_BOOK_DELETE_TABLE_FAILED` bila tabel gagal).
  - Routes admin baru (`customers.subroute.ts`): `PATCH .../addresses/:addressId/default` (jadikan utama), `PATCH .../addresses/:addressId/label` (rename via seam `upsertSavedAddress`, id & createdAt kartu tetap), `DELETE .../addresses/:addressId` (409 + `activeCount` saat dipakai jadwal aktif).
  - `packages/admin-dashboard/.../customer/AddressBookDrawer.tsx` (BARU): Drawer (mobile bottom-sheet) Jadikan Utama / Ubah Label / Hapus kartu, semua via `useUiFeedback` (tanpa `window.confirm/alert`), tombol ≥44px; dipanggil dari panel detail CustomerDatabase (tanpa page baru).
  - `tests/unit/customer-address-book.test.ts` (18 test adversarial): invarian primary, guard 409, jendela waktu ≥2 jam, dual-write cleanup, delegasi route 200/404/409/400.
- **R2 — Provenance alamat kartu terapis**:
  - `buildEffectiveTaskAddress` kini mengembalikan `address_source` (`card`|`profile`) + `address_updated_at` (waktu sumber terpilih terakhir diperbarui).
  - Tiga serializer kartu terapis (today/upcoming/completed) meneruskan kedua field; `StaffToday.tsx` menampilkan chip `📍 Alamat diperbarui Xj lalu` HANYA bila < 24 jam (server-driven, bukan tebakan klien).
  - Extensi `tests/unit/staff-task-effective-address.test.ts` (3 test provenance).
- **R3 — Util cermin FE + anti-drift**:
  - `packages/admin-dashboard/src/utils/addressMatch.ts` (BARU): cermin 1:1 semantik dedup `src/domain/customer-address.ts` untuk FE.
  - `tests/unit/dashboard-address-match-parity.test.ts` (10 vektor + simetri): backend domain vs FE mirror WAJIB identik — badge "rumah baru" FE tidak lagi menebak beda dengan dedup server (badge palsu "beda kartu" untuk kartu pin-only turun).
  - `CreateReservationModal.tsx`: cek mismatch memakai cermin + chip persisten "Akan disimpan sebagai rumah baru" (state, bukan toast sekali-lewat); reset saat kartu dipilih lagi.
- **R4 — Tracing kartu di detail reservasi**:
  - `GET /api/admin/reservation/:id` kini `include: { customer_address: true }`.
  - `ReservationDetailModal.tsx`: baris `Kartu Alamat: <label> (Utama/Kedua) · Ongkir Rp X` saat kartu ada (klinis & jujur, menghilang bila tak ada).
- **Gerbang regresi**: `npx tsc --noEmit` + build dashboard hijau; suite relevan F0 74/74; tes baru tersedia di 4 file; full-suite gate dijalankan pasca-fitur (baseline 14 pre-existing di KNOWN_ISSUES #266).


#### 2026-10-18 - Fixed: Hasil Audit Sistem Berlapis atas Implementasi Alamat Kedua (A-010..A-018)

- **Audit read-only** (`audit-sistem-berlapis` Tahap 0–6) menemukan 4 bug TERBUKTI + 2 risiko di implementasi Fase RC-1..RC-5. Semua fix menyentuh akar lapisan kode/state, bukan tambal prompt:
  - **A-010 (bug, RPN 168)**: blok RC-1 di `src/routes/admin/reservation-dispatch.route.ts` membaca field camelCase dari baris Prisma (snake_case) → koreksi teks alamat pada kartu SEKUNDER selalu mempromosikannya jadi primary (dan `distanceKm`/`locationSource` salah sumber). Kini membaca `is_primary`/`distance_km`/`location_source` dengan fallback camelCase. Test adversarial baru: fixture `is_primary:false` → tetap sekunder.
  - **A-012 (privasi, RPN 168)**: fallback `areaLine` di pre-visit brief Telegram (`staff-notification.service.ts`) memotong alamat jalan pada koma → alamat tanpa koma membocorkan jalan + no rumah (melanggar kontrak G2=B). Fallback DIHAPUS: bila kelurahan/kecamatan kosong, baris Area Kunjungan dihilangkan. 2 test baru.
  - **A-013 (performa, RPN 63)**: seam sinkronisasi jadwal di `goal-tracker.ts` berjalan SETIAP turn berlokasi walau tak ada perubahan → kini gated `locationChanged` (sudah tersedia di scope). Test baru `tests/unit/goal-tracker-address-sync-gate.test.ts` (4 skenario, terbukti merah pre-fix).
  - **A-011 (edge, RPN 70)**: `customerAddressId: null` EKSPLISIT kini dihormati sebagai niat detach (RC-1 tidak jalan); field absen tetap auto-resolve. Test baru.
  - **A-016 (observabilitas)**: kegagalan per-reservasi kini mencetak event terstruktur `ADDR_SYNC_RESERVATION_FAILED` (reservationId + targetAddressId) di `reservation-address-sync.service.ts`, bukan warn generik.
  - **A-014 (hardcode)**: `heal-firda-active-address.ts` tidak lagi menyimpan default ID reservasi — `--reservation=<id>` WAJIB.
  - **A-017 (test hygiene)**: mock `prisma.customer.update` di describe RC-1 kini di-restore ke kontrak setup (`afterEach`), mencegah bocor ke test masa depan.
  - **A-015 (desain)**: keputusan pengguna = **status quo** (relink otomatis saat rumah baru; hanya audit log sistem). Tercatat di KNOWN_ISSUES #266.
  - **A-018**: 14 kegagalan full-suite pre-existing didaftarkan di KNOWN_ISSUES #266.
- **Gerbang regresi**: build hijau; full suite `npm test` 2× rerun konsisten = 5673 lulus / 14 gagal (semua pre-existing yang telah terdaftar; delta +8 test dari test baru audit). Satu anomali run pertama (15 gagal) tidak reprodusibel 2× rerun → dicatat sebagai observasi flaky, bukan regresi.

#### 2026-10-18 - Fix: Arsitektur Alamat Kedua & Sinkronisasi Jadwal Aktif (RC-1..RC-5, Fase 1-5)

- **Fase 1 — Seam kanonis sinkronisasi jadwal aktif**:
  - `src/services/reservation-address-sync.service.ts` (BARU): `syncActiveReservationsForCustomer({ tenantId, customerId })` — menyelaraskan seluruh reservasi AKTIF pelanggan ke kartu alamat kanonis (via `resolveCustomerAddressId`) + snapshot `delivery_fee`; idempoten, best-effort, tenant-aware, tulis hanya lewat seam (DILARANG `prisma.customerAddress.*` langsung).
  - Wiring seam di **tiga rezim penulis lokasi**: `customer.service.ts` (`updateCustomerLocation`, jalur DB & memori), `v3/state/goal-tracker.ts` (mirror durable V3), `staff-reservation.service.ts` (`updateCustomerLocation` lapangan).
  - RC-1 anti ghost-shadowing: `POST/PATCH /api/admin/reservation/:id` — edit teks alamat tanpa ID kartu eksplisit kini me-resolve kartu kanonis via seam (rumah SAMA → perbarui teks; rumah BEDA → kartu sekunder tanpa relink otomatis, tanpa mencampur koordinat presisi lama) + snapshot `delivery_fee`.
  - `tests/unit/reservation-address-sync.test.ts`: 8 skenario (status kanon hold/pending/future, completed/cancelled diabaikan, 2 rumah tidak mencampur, idempoten, audit, customer hilang).
  - `tests/unit/admin-create-reservation.test.ts`: 4 skenario RC-1 (rumah sama/beda, ID eksplisit menang, primary pertama).
- **Fase 2 — Pemulihan data operasional**:
  - `src/scripts/heal-firda-active-address.ts` (BARU): dry-run/commit idempoten, menulis lewat seam (`upsertSavedAddress` + `syncActiveReservationsForCustomer`), backup JSON pra-commit.
- **Fase 3 — Attachment teks alamat (RC-4/A-004)**:
  - `human-background-enrichment.service.ts`: guard `already_has_location` & `gps_pin_guard` kini menempelkan teks jalan SPESIFIK ke kartu rumah yang benar (rumah sama → teks; rumah beda → kartu sekunder) TANPA menimpa pin presisi (anti data hibrida).
  - `v3/state/goal-tracker.ts`: cap `location_updated_at` HANYA bila lokasi benar-benar berubah (bukan tiap turn).
- **Fase 4 — Read-side unification (RC-3/A-005) + Pre-visit brief (RC-5/A-008)**:
  - `buildEffectiveTaskAddress` (staff-reservation.service.ts): rumah SAMA + koreksi profil lebih baru (`location_updated_at`) → pakai profil; rumah BEDA → kartu reservasi; tanpa timestamp → byte-identik (anti-regresi).
  - `staff-notification.service.ts`: notifikasi Telegram (assign + itinerary) & pre-visit brief memakai seam yang sama; brief menambah baris **Area Kunjungan** ringkas (kelurahan/kecamatan), tetap tanpa alamat lengkap/no HP.
  - `sheets/row-formatter.ts`: komentar cermin kanon (lihat KNOWN_ISSUES #266 untuk batasan).
- **Fase 5 — UI**:
  - `packages/admin-dashboard/.../CreateReservationModal.tsx`: badge `⚠️ Teks alamat berbeda dengan kartu terpilih` + tombol `[+ Simpan Sebagai Rumah Baru]` (memakai `useUiFeedback`, tanpa `window.confirm/alert`), tanpa page baru.
- **Gerbang regresi**: `npm run build` (root + dashboard) hijau; full suite `npm test` = 5665 lulus / 14 gagal (semua **pre-existing**, dibuktikan revert-and-rerun ke HEAD). Zero migrasi skema, zero dependency baru.


#### 2026-10-18 - Feat: Quick Chat Berbasis Gambar & QRIS Terintegrasi (Fase 1 - 4)

- **Fase 1 — Database, Backend Seam & Smart Caption Splitter**:
  - `prisma/schema.prisma` & migrasi `20261018010000_add_quickreply_media`: Menambahkan kolom `media_type` (`NONE` | `CUSTOM_IMAGE` | `QRIS`) dan `image_url` ke model `QuickReply`.
  - `src/routes/admin/quick-replies.subroute.ts`:
    - Mengganti template `/rek` lama yang di-hardcode dengan `/qris` yang terhubung secara SSOT ke `Tenant.settings.paymentInfo`.
    - Menambahkan fungsi resolver dinamis `resolveQuickReplyMedia` untuk mengganti `{bank_accounts}` dan `{petunjuk}` secara runtime saat fetch, serta resolusi `image_url` QRIS resmi dan deteksi `mime_type`.
    - Menambahkan dukungan `media_type`, `image_url`, `imageB64` pada endpoint POST dan PUT quick-replies.
    - Menyelaraskan auto-seed di GET, `seed-defaults`, dan fallback in-memory (`initMemoryDefaults`).
  - `src/routes/admin/livechat.subroute.ts`: Menambahkan dukungan `mediaUrl` pada body request endpoint `/reply` dan meneruskannya ke `liveChatService.sendAdminReply`.
  - `src/services/caption-splitter.ts`: Mengekstrak util bersama `splitImageCaption` (threshold 1000 char) untuk membagi caption media WhatsApp dan sisa pesan lanjutan.
  - `src/services/staff-reservation.service.ts`: Merefaktor pemanggilan pengiriman QRIS menggunakan util bersama `splitImageCaption`.
  - `src/services/live-chat.service.ts`: Mengintegrasikan `splitImageCaption` pada pengiriman gambar di `sendAdminReply`, dengan pengiriman teks lanjutan sekuensial.

- **Fase 2 — Quick Replies Manager (Frontend Dashboard)**:
  - `packages/admin-dashboard/src/pages/tenant/QuickReplies.tsx`:
    - Menambahkan pemilih tipe media (Teks Saja, QRIS Resmi Klinik, Upload Gambar Kustom).
    - Menghubungkan preview live barcode QRIS resmi klinik dari Settings Pembayaran.
    - Menambahkan dropzone gambar kustom (≤ 8 MB) dengan preview thumbnail.
    - Menampilkan badge indikator media (`[QRIS]`, `[GAMBAR]`) dan thumbnail pada grid kartu template.

- **Fase 3 — Live Chat Composer & Monitor (Frontend Dashboard)**:
  - `packages/admin-dashboard/src/components/livechat/LiveChatComposer.tsx`: Menambahkan ikon indikator media (`<QrCode />`, `<ImageIcon />`) pada daftar popover quick replies `/shortcut`.
  - `packages/admin-dashboard/src/pages/tenant/LiveChatMonitor.tsx`:
    - Memperluas tipe state `selectedImage` agar mendukung `mediaUrl`.
    - Di `applyQuickReply`: otomatis melampirkan gambar/QRIS ke state `selectedImage` saat template dipilih.
    - Di `handleSendReply`: memisahkan jalur `body.mediaUrl` (tanpa upload ulang base64) vs `body.imageB64`.

- **Fase 4 — Pengujian & Gerbang Regresi**:
  - `tests/unit/caption-splitter.test.ts`: 4 skenario pengujian batas panjang caption, pemisahan paragraf, dan penanganan null/empty.
  - `tests/unit/quick-replies.test.ts`: 10 skenario pengujian CRUD in-memory, resolusi dinamis SSOT dari `paymentInfo`, pengujian adversarial saat data bank kosong, dan sanitasi ekstensi ke MIME type.
  - `tests/integration/live-chat-reply.test.ts`: Verifikasi pengiriman balasan admin dengan `mediaUrl` ke gateway WhatsApp.
  - Validasi build: `npm run build` (bot engine) dan `npm run build` (`admin-dashboard`) lulus 100%.

#### 2026-10-18 - Fixed: Triase Klinis Deterministik, Pencegahan Kontaminasi Subjek, Metadata Kelayakan Katalog & Perampingan Call 1 Router (Fase 0 - 7)

- **Fase 0 — Kunci Regresi Track 1**:
  - Memverifikasi pencabutan `stripNominalAges` dan keabsahan `hasAgeQuestion` di guardrail pipeline.
  - Memastikan teks rentang usia ("usia 7 - 24 bulan") tidak terpotong oleh pemotong kalimat.
  - Menambahkan pengujian parafrase konsultatif tanpa tanda tanya ("maaf untuk pulih ceria itu gmna ya" -> cart tetap kosong).
  - Berkas uji: `tests/unit/v3-catalog-age-text.test.ts`, `tests/unit/v3-consultative-detection.test.ts`.

- **Fase 1 — Pencegahan Kontaminasi Subjek & MomStage UNKNOWN**:
  - `src/v3/agent/pipeline/tool-pipeline.ts`: Menghentikan fallback penulisan gejala ke anak bila subjek ambigu atau berkonteks ibu. Mengaktifkan `session.pendingSubjectClarification: true`.
  - `src/v3/agent/pipeline/guardrail-pipeline.ts`: Menambahkan pertanyaan subjek deterministik ("Boleh tahu keluhannya untuk Bunda sendiri atau untuk si kecil ya? 😊") saat `pendingSubjectClarification` aktif dan belum ternilai.
  - `src/v3/state/patient-extractor.ts`: `MomStage` default ke `'UNKNOWN'` (bukan `'GENERAL'`) jika tanpa bukti teks klinis eksplisit. `syncMomProfile` kini membaca hingga 6 riwayat pesan user terakhir untuk mendeteksi usia kehamilan atau status kehamilan secara persisten.
  - `src/v3/state/goal-tracker.ts`: Render `formatGoalSessionForPrompt` tidak lagi menyematkan label `'Ibu (Relaksasi Umum)'` saat `MomStage` adalah `'UNKNOWN'`.
  - Berkas uji: `tests/unit/v3-subject-contamination.test.ts` (6 tests lulus 100%).

- **Fase 2 — Evaluasi Klinis Emas (Track 2A)**:
  - Menyusun dan memperluas pengujian deterministik di `tests/eval/golden-conversations.eval.test.ts` untuk memverifikasi 39 kasus validasi klinis (active user commitment, multi-opsi ambigu, bumil aterm, bundle cukur + pulih ceria) dan 9 kasus skenario abu-abu (`gray`) yang dicatat untuk tinjauan Bidan Fase B.

- **Fase 3 — Matriks Triase Klinis (Track 2B)**:
  - Menyusun dokumen resmi `docs/clinical-triage-matrix.md` mencakup 13 skenario triase klinis (TR-01 s/d TR-13) dengan klasifikasi aksi (`ESCALATE`, `SCREEN`, `ASK_STAGE`, `SAFE`), batasan red-flags, dan template teks resmi dari Bidan Yusi (versi 1.0.0).

- **Fase 4 — Metadata Kelayakan Katalog Berbasis Database (Track 2C)**:
  - `prisma/schema.prisma` & migrasi `20261018000000_add_service_clinical_eligibility`: Menambahkan kolom `eligible_life_stages String[]`, `contraindications String[]`, `requires_screening Boolean` ke model `ClinicService`.
  - `src/services/treatment-catalog.service.ts`: Helper `inferEligibleLifeStages` untuk inferensi data-driven life-stages. Di `recommendServiceBySymptoms`, jika `momStage === 'UNKNOWN'`, layanan stage-spesifik diblokir dan sistem mengembalikan `askStage: true`.
  - `src/v3/tools/get-catalog.tool.ts`: Meneruskan `momStage` & `gestationalWeeks`, serta menambahkan `askStage` pada output tool saat layanan tertahan oleh ketidakpastian fase ibu.
  - Berkas uji: `tests/unit/v3-catalog-stage-filter.test.ts` (9 tests lulus 100%).

- **Fase 5 — Triage Gate Deterministik (Track 2D)**:
  - `src/v3/agent/pipeline/medical-signal-detector.ts`: Menambahkan detektor trauma fisik kepala/jatuh (`detectPhysicalTraumaSignal`), kegawatdaruratan medis berat (`detectHighSeverityEmergency`), evaluasi skrining pasca-vaksin (`evaluateScreeningAnswer`), ambiguitas tahap ibu (`detectMaternalStageAmbiguity`), dan fungsi evaluator gerbang triase utama (`evaluateTriageGate`).
  - `src/v3/tools/clinic-faq.tool.ts`: Mendaftarkan topic kebijakan baru: `triage_escalate`, `triage_ask_stage`, `triage_screen` dengan template terstandarisasi.
  - `src/v3/agent/agent-runner.ts`: Menyisipkan Tahap 3c Triage Gate tepat setelah Stage 1b context grounding. Turn darurat medis atau skrining jeda waktu dibalas langsung deterministik via template kebijakan resmi tanpa membuang token LLM router/generator.
  - Berkas uji: `tests/unit/v3-triage-gate.test.ts` (18 tests lulus 100%).

- **Fase 6 — Kalibrasi RAG & Perampingan Call 1 Router (Track 2E)**:
  - `src/v3/agent/pipeline/context-grounder.ts`: Menaikkan ambang rank RAG pre-retrieval dari 0.25 menjadi 0.35. Menghilangkan label kaku `[WAJIB DIPATUHI]` dan menyediakan fallback blok netral jika tidak ditemukan chunk yang relevan.
  - `src/v3/agent/prompt/prompt-composer.ts`: Mengeluarkan blok `[KONFIGURASI PERSONA TENANT (DASHBOARD...)]` dari `composeRouterPromptAsync` Call 1 (tetap utuh untuk Call 2 di `composeSystemPromptAsync`).
  - `src/v3/agent/agent-runner.ts`: Menghapus penempelan artikel RAG `preGroundingBlock` ke `messages[0]` prompt Call 1 router. Ukuran prompt router Call 1 menyusut drastis ke ~800-1200 token.
  - Berkas uji: `tests/unit/v3/dynamic-router-prompt.test.ts` (3 tests lulus 100%).

- **Fase 7 — Pagar Sanitizer & Pengecualian Trimmer Keselamatan (Track 2F)**:
  - `src/v3/guardrails/sanitizer.ts`:
    - `isSafetyOrTriageContent`: Mendeteksi pesan rujukan darurat, skrining tanda bahaya, dan jeda protokol medis.
    - `trimToMaxSentencesPreservingGreetingHeader`: Mengecualikan secara penuh pesan keselamatan, skrining, dan triase medis dari pemotongan batas 3 kalimat.
    - `sanitizeMedicalAffirmation`: Mencegah pembuka ceroboh sembrono ("Boleh banget/Bisa banget") saat customer menanyakan kelayakan medis, dan mentransformasikannya menjadi pembuka santun & netral secara deterministik.
  - `src/v3/agent/pipeline/medical-signal-detector.ts`: Menambahkan `isMedicalSafetyQuery` untuk mendeteksi pertanyaan izin/keamanan medis.
  - `src/v3/agent/pipeline/guardrail-pipeline.ts`: Mengintegrasikan sanitasi afirmasi medis dan pengecualian trimmer.
  - Berkas uji: `tests/unit/v3-safety-sanitizer.test.ts` (10 tests lulus 100%).

#### 2026-10-17 - Feat: Penyelarasan Katalog Layanan, Tarif Promo & Aset Poster Pricelist Resmi Kala Moms and Baby Spa

- **Penyelarasan Data Bisnis & Katalog (Data-Driven SSOT)**:
  - Mengaudit dan menyelaraskan katalog database dan fallback lokal terhadap poster brosur resmi cetak terbaru Kala Moms and Baby Spa.
  - Penyesuaian tarif promo & durasi:
    - `baby-massage-pulih-ceria-newborn`: 40 mnt, Rp 65.000 (orig: Rp 85.000)
    - `bundle-laktasi-oksitosin`: 60 mnt, Rp 70.000 (orig: Rp 200.000)
    - `add-on-nebulizer`: 20 mnt, Rp 80.000 (orig: Rp 100.000)
    - `add-on-nebulizer-obat`: 20 mnt, Rp 110.000 (orig: Rp 130.000)
    - `moms-oksitosin-fullbody`: 60 mnt, Rp 110.000 (orig: Rp 140.000)
    - `moms-postpartum-massage`: Dinonaktifkan (`is_active = false`) karena tidak tercantum pada flyer resmi.
- **Aset & Skrip Sinkronisasi**:
  - `assets/pricelist_spa.jpg`: Diperbarui dengan poster JPEG resmi beresolusi optimal.
  - `scripts/sync_catalog.sql`: Di-regenerate via `generate-sync-sql.ts` untuk sinkronisasi database SQL.
  - Memverifikasi konsistensi data live server dan memastikan seluruh suite test katalog (4 files / 40 tests) lulus 100%.
- **File Dimodifikasi**: `assets/pricelist_spa.jpg`, `services_custom.json`, `src/services/treatment-catalog.service.ts`, `scripts/sync_catalog.sql`, `CHANGELOG.md`.

#### 2026-10-17 - Fixed: Resolusi Deadlock Auto-Pruning Media (Video, Audio & Corrupt Files) via Sniffing Magic Bytes & Pruning Sadar-Konten (Fase 1-5)

- **Akar Masalah (Audit Multi-Lapisan):**
  - **Save-Time Mislabeling & Default .jpg**: `extFromMime` di `media.service.ts` memberikan default `.jpg` untuk semua mime tak dikenal atau `application/octet-stream`. Di samping itu, `webhook.route.ts` memakai fallback `application/${heavyMediaType}` sehingga audio/video yang tidak menyertakan mimetype eksplisit tersimpan di disk sebagai file berekstensi `.jpg` (misal 6 file `.jpg` produksi yang sebenarnya berisi stream audio `OggS`).
  - **Type-Blindness Sharp Thumbnailing**: `ensureThumbForHd` mengasumsikan seluruh file di folder penyimpanan adalah gambar. Ia membaca buffer seluruh file ke RAM (`fs.readFileSync`) dan memaksakannya ke pustaka Sharp (`createBlurThumb`). Sharp menolak memproses audio `.ogg` dan video `.mp4` dengan error `Input buffer contains unsupported image format`.
  - **Pruning Deadlock & Sandera Kuota Disk**: `pruneToLowWatermark` dan `deleteExpiredMedia` membatalkan penghapusan file jika thumbnail gagal dibuat (`continue`). Karena video dan audio tidak bisa dibuatkan thumbnail visual, file-file terbesar ini tidak pernah terhapus sama sekali. Akibatnya, pemakaian penyimpanan menyentuh 100% kuota (207 MB dari kuota 200 MB), auto-prune gagal membebaskan disk, dan sistem mencetak ribuan baris warning loop setiap pesan WhatsApp baru masuk.
  - **Inkonsistensi Ekstensi Thumbnail**: Inbound thumbnail selalu disimpan sebagai `{stem}_thumb.jpg`. Namun `withThumbName()` pada gambar PNG/WebP mencari `{stem}_thumb.{ext}`, menyebabkan thumbnail eksisting tidak terdeteksi dan Sharp dipaksa re-encode ulang secara tidak perlu.
- **Fixed (Fondasional & Deterministik):**
  - **Fase 1 (Fondasi Klasifikasi Konten SSOT & Sniffing Magic Bytes)**:
    - Membuat modul mandiri `src/utils/media-kind.ts` (zero-dependency) untuk mendeteksi `MediaKind` (`image`, `audio`, `video`, `document`, `other`) melalui header magic bytes kanonis (`ffd8ff` JPEG, `89504e47` PNG, `GIF8`, `RIFF..WEBP`, `OggS` Ogg audio, `ftyp` MP4 video, `1A45DFA3` WebM, `%PDF`, `504b0304` ZIP/DOCX).
    - Menambahkan `resolveExtForSave(mime, buf)` yang mengutamakan magic bytes konten ril, fallback ke kelompok MIME, dan default aman `'bin'` (DILARANG default `'jpg'`).
    - Menyelaraskan fallback MIME media berat di `src/routes/webhook.route.ts` menjadi `audio/ogg` dan `video/mp4` bukannya `application/${type}`.
    - Mengintegrasikan `resolveExtForSave` pada `saveInboundMedia` dan `saveOutboundMedia` di `src/services/media.service.ts`.
  - **Fase 2 (Pipeline Prune & Retensi Sadar-Konten)**:
    - Menambahkan helper `isSharpAvailable()` dengan caching dan seam pembersih `clearUsageCache(tenantId?: string)`.
    - Merestrukturisasi `ensureThumbForHd` dengan return status terstruktur (`thumb`, `not-image`, `corrupt-image`, `engine-unavailable`).
    - Memeriksa eksistensi thumbnail dengan dua pola: `{stem}_thumb.{ext}` dan `{stem}_thumb.jpg`.
    - Menolak file non-gambar sebelum memanggil Sharp via pemeriksaan magic bytes dan regex ekstensi gambar `IMAGE_EXT_RE`.
    - Melindungi gambar asli dari penghapusan bila engine Sharp sedang tidak tersedia (`engine-unavailable`) guna mencegah *mass data-loss*.
    - Memisahkan kelas kegagalan thumbnail via `createBlurThumbDetailed`: `invalid` (header tak terbaca/tanpa dimensi → benar-benar korup, aman dibersihkan) vs `engine` (header valid namun encode gagal → gangguan mesin, HD dipertahankan). Menutup celah valid image ikut terhapus saat Sharp gagal transient.
    - Menghapus fungsi mati `extFromMime` (kini digantikan `resolveExtForSave`).
    - Loop `pruneToLowWatermark` dan `deleteExpiredMedia`: file 0-byte langsung dihapus; file non-gambar (video, audio, dokumen) langsung dihapus tanpa Sharp untuk memulihkan kuota; file korup dihapus demi kuota; gambar valid dihapus setelah memastikan thumbnail buram ada.
    - Memperbarui `updateMediaRefsAfterHdDelete` agar mendukung `thumbRelUrl: string | null` (meng-unset field `media.url` untuk media non-gambar).
  - **Fase 3 (Pembersihan Duplikat Thumbnail Inbound)**:
    - Menambahkan `cleanupLegacyInboundThumbDuplicate` di folder inbound untuk mendeteksi dan menghapus sibling thumbnail lama yang salah ekstensi (misal `_thumb.png` yang ber-magic JPEG `ffd8ff`) bila thumbnail kanonis `_thumb.jpg` sudah ada.
  - **Fase 4 & 5 (Test Adversarial & Edge Cases)**:
    - Unit test baru `tests/unit/media-kind.test.ts` (12 tests lulus 100%).
    - Skenario pengujian adversarial di `tests/unit/media-watermark-autoprune.test.ts` (4.2-4.11: pruning video `.mp4`, voice note `.ogg`, `mislabeled.jpg` berisi `OggS`, file 0-byte & corrupt, mock Sharp gagal anti data-loss, pembeda `engine` vs `invalid`, cross-extension thumbnail, retensi 35 hari, pembersihan duplikat thumbnail).
    - Seluruh suite test media (10 test files / 87 tests) lulus 100% dan `npm run build` lulus tanpa error.
- **File Dimodifikasi**: `src/utils/media-kind.ts` (baru), `src/services/media.service.ts`, `src/routes/webhook.route.ts`, `tests/unit/media-kind.test.ts` (baru), `tests/unit/media-watermark-autoprune.test.ts`, `docs/KNOWN_ISSUES.md`, `CHANGELOG.md`.

#### 2026-10-13 - Fixed: Resolusi Maps Shortlink, Plus Code Geocoding & Stabilisasi State Form Admin (Fase 0-5)

- **Akar Masalah (Audit Multi-Lapisan):**
  - **Timeout Singkat Shortlink Google Maps**: `resolveGoogleMapsUrl` memiliki default `timeoutMs = 2500` yang terlalu pendek untuk menangani rantai multi-hop redirect Google Maps (`maps.app.goo.gl` -> `goo.gl` -> `google.com/maps/place/...`), sehingga sering gagal timeout saat koneksi latensi tinggi.
  - **Kegagalan Parsing Teks Campuran / Preamble**: Admin menempel URL bersama teks pengantar (misal `"Ini alamatnya https://maps.app.goo.gl/xxx ya"`), yang ditolak oleh endpoint `resolve-location` karena memeriksa URL mentah tanpa ekstraksi regex awal.
  - **Polusi & Resolusi Plus Code pada Toponimi**: Tempat usaha di Google Maps menghasilkan Plus Code (seperti `"JP96+9WG Asian Conveksi, Bohar..."`), di mana token grid membingungkan parser gazetteer lokal bila tidak dibersihkan secara deterministik, dan sebelumnya fallback ke centroid desa Bohar bukannya mendecode titik presisi Plus Code tersebut.
  - **Disparitas Hyperlink Navigasi**: `getGoogleMapsDirectionUrl` dan `buildMapsUrls` mendeteksi teks non-presisi dan melempar `destination: fallbackText`. Ketika teks hanya berupa nama kelurahan (misal "Bohar"), link navigasi membuang angka koordinat dan Google Maps merutekan ke kantor desa Bohar (`destination=Bohar`), bukan titik fisik bangunan.
  - **Form State Wipeout via SSE Re-render**: `CustomerEditForm.tsx` memiliki `useEffect([customer])`. Parent passing objek inline baru setiap kali SSE heartbeat/message ack datang di LiveChat, menimpa formulir yang sedang diketik staf kembali ke data lama DB.
  - **Ketiadaan Indikator UX Resolving & Button Lock**: Input link tidak memiliki visual spinner loading, dan tombol simpan tidak dikunci saat background URL resolving berjalan, menyebabkan form disimpan sebelum koordinat selesai diurai.
  - **Disparitas Shortlink di 4 Modal**: 3 komponen lain (`LocationPickerModal`, `Reservations`, `TodayTreatments`) hanya memakai regex client sederhana dan gagal mengurai shortlink `maps.app.goo.gl`.
- **Fixed (Fondasional & Deterministik):**
  - **Fase 1 (Backend Hardening & Plus Code Decoder)**:
    - Default timeout `resolveGoogleMapsUrl` dinaikkan dari 2500 ms ke 6000 ms (`src/utils/google-maps-url-resolver.ts`).
    - Membuat modul mandiri `src/utils/open-location-code.ts` (zero-dependency) untuk mendecode full dan short Plus Codes (`JP96+9WG` -> `lat: -7.3816117`, `lng: 112.7122506`).
    - Integrasi decoding Plus Code pada `extractCoordinatesFromUrlString` (`src/utils/google-maps-url-resolver.ts`).
    - Endpoint `resolve-location` di `src/routes/admin/customers.subroute.ts` mengekstrak URL dengan `extractGoogleMapsUrls(url)[0] || url.trim()` sebelum parsing.
    - Normalisasi deterministik Plus Code di `generateCandidateSpans` (`src/integrations/google-maps/geocoding.ts`).
    - Unit test baru `tests/unit/open-location-code.test.ts` dan `tests/unit/geocode-pluscode.test.ts` (100% hijau).
  - **Fase 2 (Stabilisasi Form & Anti-Wipeout)**:
    - Menambahkan prop `resetKey` dan guard `lastSyncKeyRef` di `CustomerEditForm.tsx` agar form dirty tidak ter-reset oleh re-render SSE LiveChat.
    - Menambahkan `key={id}` dan `resetKey` di `CustomerDatabase.tsx` dan `LiveChatMonitor.tsx` untuk lifecycle remount yang bersih saat berganti customer.
  - **Fase 3 (UX Feedback & Single Shared Seam & Navigation Parity)**:
    - Membuat hook tunggal `useMapsShortlinkResolver` (`packages/admin-dashboard/src/hooks/useMapsShortlinkResolver.ts`) untuk dipakai bersama di 4 komponen: `CustomerEditForm`, `LocationPickerModal`, `Reservations`, dan `TodayTreatments`.
    - Helper `isSpecificStreetAddress` di `geoUtils.ts` dan `staff-reservation.service.ts` melarang nama kelurahan/desa umum (seperti "Bohar") membuang koordinat lat/lng pada link navigasi motor.
    - Menampilkan spinner status "Sedang mengurai tautan Google Maps...", tombol "Cek", dan menonaktifkan tombol simpan saat proses resolving berlangsung.
  - **Fase 4 (Healing Bunda Nurul via Seam Kanonis)**:
    - Baris DB Bunda Nurul diupdate via seam kanonis `customerService.updateCustomerLocation` ke titik presisi Asian Conveksi (`lat: -7.3816117`, `lng: 112.7122506`, Bohar, Taman, Sidoarjo, jarak 9.07 km, ongkir Rp 10.000, `location_source = 'gps_pin'`).
    - Tercatat di `audit_logs` dan riwayat `preferences.location_history`.
- **File Dimodifikasi**: `src/utils/open-location-code.ts`, `src/utils/google-maps-url-resolver.ts`, `src/routes/admin/customers.subroute.ts`, `src/integrations/google-maps/geocoding.ts`, `src/services/staff-reservation.service.ts`, `packages/admin-dashboard/src/utils/geoUtils.ts`, `packages/admin-dashboard/src/components/modals/CustomerEditForm.tsx`, `packages/admin-dashboard/src/components/common/LocationPickerModal.tsx`, `packages/admin-dashboard/src/pages/tenant/CustomerDatabase.tsx`, `packages/admin-dashboard/src/pages/tenant/LiveChatMonitor.tsx`, `packages/admin-dashboard/src/pages/tenant/Reservations.tsx`, `packages/admin-dashboard/src/pages/tenant/TodayTreatments.tsx`, `packages/admin-dashboard/src/hooks/useMapsShortlinkResolver.ts`, `tests/unit/open-location-code.test.ts`, `tests/unit/navigation-accuracy-preflight.test.ts`, `tests/unit/geocode-pluscode.test.ts`, `docs/KNOWN_ISSUES.md`, `CHANGELOG.md`.


#### 2026-10-13 - Fixed: Resolusi Anomali Atribusi CTWA Fuzzy, Paritas JSON Preview CAPI, dan Komparasi Kanal (Fase 1-5)

- **Akar Masalah (Audit Multi-Lapisan):**
  - Salah Label Atribusi Transaksi: Lead & Purchase yang tertangkap melalui greeting matcher CTWA (`ctwa_fuzzy_...`) dicap sebagai "Web LP" di `MetaCapiQueue.tsx` karena logika badge hanya mengecek `attribution.ctwa_clid`.
  - Injeksi Data Palsu ke Preview JSON CAPI: Payload preview di `MetaCapiQueue.tsx` menginjeksi fallback IP contoh (`114.122.34.56`), User-Agent iPhone contoh, dan FBP contoh ke transaksi iklan WhatsApp (yang berlangsung di aplikasi WhatsApp tanpa web browser), serta mensintesis FBC dari `ctwa_fuzzy_...` yang menurunkan integritas data Event Match Quality (EMQ).
  - Inkonsistensi Envelope CAPI: Backend `capi.service.ts` hanya memakai envelope `business_messaging` bila `ctwa_clid` resmi tersedia + WABA aktif, sedangkan traffic greeting catcher (fuzzy) memakai `action_source: 'chat'`.
  - Ketidaksinkronan Kamus Kanal Dashboard: `ChannelTable.tsx` dan `types.ts` belum mendaftarkan kanal `CTWA_FUZZY`, sehingga label kanal jatuh ke string mentah dan memicu peringatan kuning keliru ("CTWA Native bernilai 0...") padahal lead aktif mengalir lewat Greeting Catcher.
  - Distraksi Filter Bar di Tab Catchers: Tab Greeting Catchers (`MetaClickCatcher.tsx`) menampilkan filter bar tanggal yang tidak dikonsumsi oleh komponen tab tersebut.
- **Fixed (Fondasional & Deterministik):**
  - **Fase 1 (Badge & Eliminasi Data Palsu di MetaCapiQueue.tsx)**:
    - Fungsi murni `isCtwaFuzzyAttribution` memeriksa `ctwa_fuzzy_` dan `utm.medium === 'ctwa_fuzzy'` secara deterministik.
    - Badge toska "CTWA Fuzzy" ditampilkan pada tabel antrean dan card view moderasi.
    - Pemisahan flag `isCtwaNative`, `isCtwaFuzzy`, dan `isCtwaAny` pada `buildCapiJsonPayload`.
    - Eliminasi total sintesis FBC palsu dari tracking code fuzzy.
    - Meniadakan fallback IP/UA/FBP palsu untuk seluruh transaksi CTWA (native & fuzzy).
    - Paritas envelope: `action_source: 'business_messaging'` hanya diaktifkan untuk CTWA Native dengan WABA terkonfigurasi.
  - **Fase 2 (Kamus & Banner Info ChannelTable.tsx)**:
    - Pendaftaran label `CTWA_FUZZY: 'Click-to-WhatsApp (Greeting Fuzzy)'` pada `CHANNEL_LABEL` dan union tipe `types.ts`.
    - Banner info teal edukatif ditampilkan jika CTWA Native bernilai 0 namun lead CTWA Fuzzy aktif berjalan.
  - **Fase 3 (UX Tab Catchers MetaClickCatcher.tsx)**:
    - Bar filter tanggal disembunyikan secara bersih saat tab Greeting Catchers aktif (`activeTab !== 'catchers'`).
  - **Fase 4 (Pengujian Adversarial & Paritas)**:
    - Unit test komprehensif di `tests/unit/ctwa-fuzzy-attribution-dashboard.test.ts` memverifikasi skenario Bunda Narita (CTWA Fuzzy), CTWA Native dengan & tanpa WABA, serta Web LP.
- **File Dimodifikasi**: `packages/admin-dashboard/src/pages/tenant/MetaCapiQueue.tsx`, `packages/admin-dashboard/src/components/meta-performance/ChannelTable.tsx`, `packages/admin-dashboard/src/components/meta-performance/types.ts`, `packages/admin-dashboard/src/pages/tenant/MetaClickCatcher.tsx`, `tests/unit/ctwa-fuzzy-attribution-dashboard.test.ts`, `docs/KNOWN_ISSUES.md`.

#### 2026-10-13 - Fixed: Peringatan Titik Presisi (GPS Pin) & Pengingat Shareloc Otomatis (Fase 1-6)

- **Akar Masalah (Audit Multi-Lapisan):**
  - Bidan Tersasar ke Titik Tengah Kelurahan (Estimated Area): Customer yang memesan layanan homecare tanpa memberikan titik koordinat presisi (hanya nama jalan/kelurahan) menyebabkan Bidan diarahkan ke koordinat sentroid kelurahan karena admin lupa meminta shareloc setelah booking disepakati.
  - Ketiadaan Peringatan Visual di Dashboard: Tidak ada kartu visual khusus yang membedakan pelanggan yang sudah memiliki pin GPS vs yang masih area perkiraan saat booking berstatus confirmed/hold.
  - Risiko Shadow-ban & Template di Hardcode: Plan asli memiliki dependensi import salah (`dateWib` di backend), template di-hardcode di kode, menggunakan regex teks rapuh, dan rute gateway tidak sadar multi-tenant (hanya WAHA, mengabaikan WABA).
- **Fixed (Fondasional & Deterministik):**
  - **Fase 1 (Evaluator Murni & Background Sweep)**:
    - `src/services/shareloc-signal.service.ts`: Fungsi murni matematis `computeSharelocSignal` dan `isFriendlyHoursWib` (08:00 - 19:59 WIB via `getWibNow().getUTCHours()`). Same-day booking langsung ditandai `needed=true, urgent=true`; advance booking menunggu 3 jam; cooldown 6 jam pasca-permintaan.
    - `src/services/shareloc-reminder.service.ts`: Background sweep yang dilengkapi dedup persisten via `AdminNotificationLog.idempotency_key` (`${tenant}:SHARELOC:${customerId}:${wibDate}`), tenant-aware gateway (`resolveGatewayForTenant`), template dinamis dari DB (`QuickReply` shortcut `shareloc` / `ClinicPolicy topic='shareloc_request'`), pengecekan jam ramah, dan proteksi chat `is_human_handling`.
  - **Fase 2 (Kontrak Data Dashboard & SSE)**:
    - `src/services/live-chat.service.ts`: Menambahkan `locationSource`, `shareLocationSent`, dan `sharelocRequestedAt` pada payload `formatConversationItem`.
    - `src/services/conversation.service.ts`: Meneruskan ketiga field di atas dalam payload standar `conversation.updated` via `buildConversationUpdatedPayload`.
  - **Fase 3 (UI Kartu & Tombol 1-klik Human-in-the-Loop)**:
    - Helper murni `packages/admin-dashboard/src/utils/sharelocCardStatus.ts`: Menghitung status kartu tanpa keterikatan React.
    - `packages/admin-dashboard/src/pages/tenant/LiveChatMonitor.tsx`: Menampilkan border highlight (`border-l-4 border-l-orange-500` untuk same-day urgent, `border-l-4 border-l-amber-500` untuk advance), badge status `📍 Butuh Shareloc (Hari Ini)` / `📍 Butuh Shareloc`, dan tombol `[📍 Minta Shareloc]` di action bar percakapan yang mengisi composer balasan via `applyQuickReply` shortcut `shareloc` (human-in-the-loop, review sebelum kirim).
  - **Fase 4 (Cron Lifecycle & Worker Separation)**:
    - `src/services/cron.service.ts`: Menambahkan `runSharelocReminderSweep()` yang memproses seluruh tenant secara terisolasi.
    - `src/lifecycle/background-crons.ts`: Mendaftarkan interval cron setiap 15 menit secara bertingkat (`trackIntervalStaggered`), dikunci di belakang flag proteksi `ENABLE_SHARELOC_REMINDER_SWEEP=false` (G0-c) untuk mencegah shadow-ban.
  - **Fase 5 & 6 (Uji Adversarial & Regresi)**:
    - `tests/unit/shareloc-signal.test.ts`: 14 pengujian adversarial mencakup jam ramah WIB, deteksi presisi GPS, same-day vs advance booking, cooldown 6 jam, fail-open reservasi, dan kekebalan terhadap variasi teks chat.
    - `tests/unit/shareloc-reminder.test.ts`: 8 pengujian untuk template resolution DB, proteksi flag, skip human handling, gate same-day 1 jam bot, dan alur pengiriman sukses.
    - `tests/unit/shareloc-card-status.test.ts`: 6 pengujian mirror frontend.
    - 3 build hijau (`vitest`, `tsc`, `vite build`) tanpa regresi.
- **File Dimodifikasi**: `src/services/shareloc-signal.service.ts`, `src/services/shareloc-reminder.service.ts`, `src/services/live-chat.service.ts`, `src/services/conversation.service.ts`, `src/services/cron.service.ts`, `src/lifecycle/background-crons.ts`, `src/routes/admin/quick-replies.subroute.ts`, `packages/admin-dashboard/src/utils/sharelocCardStatus.ts`, `packages/admin-dashboard/src/pages/tenant/LiveChatMonitor.tsx`, `tests/setup.ts`, `tests/unit/shareloc-signal.test.ts`, `tests/unit/shareloc-reminder.test.ts`, `tests/unit/shareloc-card-status.test.ts`, `docs/KNOWN_ISSUES.md`, `CHANGELOG.md`.

#### 2026-10-13 - Fixed: Penjadwalan Staf vs Pasien (Pesan Tanpa Jam Opsi A) & Pengingat Foto Rumah HP Bidan (Fase 1-4)

- **Akar Masalah (Audit Multi-Lapisan):**
  - Diskrepansi Waktu Janji Pasien vs Target Internal Staf: Kolom tunggal `booking_date` digunakan bersama untuk target staf (yang dimajukan admin agar terapis bersiap/tiba tepat waktu) dan janji temu ke pasien.
  - Kebocoran Jam di Pesan Pasien: Template pesan WhatsApp `reservationConfirmed` di `persona.ts` serta template reminder rolling `REMINDER_H0` dan `REMINDER_H1` mencantumkan `jam {time}` sehingga membingungkan pasien jika jam internal staf dimajukan.
  - Ketiadaan Foto Depan Rumah Pasien Baru: Di lapangan, bidan sering kesulitan mengidentifikasi rumah pasien saat pertama kali berkunjung, sementara tombol perbarui lokasi di UI tersembunyi dan tidak ada pengingat ramah saat tiba/selesai.
- **Fixed (Fondasional & Deterministik - Opsi A):**
  - **Fase 1 (Pesan Pasien Bebas Jam)**:
    - `src/config/followup-templates.ts`: 3 varian `REMINDER_H0` dan 3 varian `REMINDER_H1` dibersihkan dari indikator jam/waktu (`jam {time}` / `pukul {time}`), dengan tetap menjaga penyebutan brand klinik dinamis per-tenant (`getBrandIdentity().businessName`).
    - `src/config/persona.ts`: Template `reservationConfirmed` menghapus `jam ${params.time}`, hanya mencantumkan tanggal kunjungan. Fungsi mati `morningReminder` ditandai `@deprecated` dan dibersihkan dari jam.
    - `src/scripts/backfill-reminder-no-time-templates.ts`: Skrip pembaruan DB per-tenant untuk template kustom di tabel `followUpTemplate`.
    - `packages/admin-dashboard/src/pages/tenant/FollowUpTemplates.tsx`: Label tipe diubah menjadi `Reminder Hari-H (Tanpa Jam)` dan chip placeholder `{time}` disembunyikan khusus untuk tipe `REMINDER_H0` dan `REMINDER_H1` agar admin tidak sengaja menyisipkan jam kembali.
    - Catatan Kebijakan: Antrean `REMINDER_H1` secara default berstatus postponed (`FOLLOWUP_CREATE_REMINDER_REVIEW !== 'true'`); template baru siap aktif saat flag diaktifkan.
  - **Fase 2 (Soft Guard Foto Rumah 3 Lapis)**:
    - Helper murni `packages/admin-dashboard/src/pages/staff/housePhotoGuard.ts`: Menyediakan `needsHousePhoto` dan `resolveLocModalMode` yang decoupled dan stateless.
    - Lapis 1 (Modal Langsung Siap Foto): Membuka modal lokasi pada tugas tanpa foto rumah langsung mengaktifkan mode `edit`, siap 1-tap kamera tanpa harus mencari tombol edit.
    - Lapis 2 (Tombol Mencolok di Kartu): Tombol di kartu kunjungan (`StaffToday.tsx` & `TodayTreatments.tsx`) diberi styling amber berdaya tarik tinggi: `📸 Butuh Foto Rumah • Ambil Foto Sekarang`.
    - Lapis 3 (Jaring Ramah Saat Tiba & Pulang): Notifikasi saat bidan menandai tiba ("Sudah Sampai") mengingatkan untuk mengambil foto rumah; dialog konfirmasi sebelum "Selesaikan Kunjungan" menawarkan opsi ambil foto sekarang atau lewati (soft guard, tidak memblokir penyelesaian darurat/hujan deras).
  - **Fase 3 (Uji Adversarial)**:
    - `tests/unit/patient-reminder-no-time.test.ts`: Uji 3 varian H0/H1 × ragam nama unik × ragam input jam menghasilkan pesan tanpa jam dengan brand identitas utuh, serta uji `reservationConfirmed`.
    - `tests/unit/staff-house-photo-guard.test.ts`: Uji unit kontrak helper `needsHousePhoto` dan `resolveLocModalMode`.
  - **Fase 4 (Dokumentasi & SOP)**:
    - `docs/SOP_ADMIN_RESERVASI.md`: Panduan Bagian 3.10 mengenai kebijakan penjadwalan staf vs pesan pasien, cara komunikasi CS menjawab estimasi jam kunjungan, dan SOP pengambilan foto rumah.
    - `docs/KNOWN_ISSUES.md`: Pencatatan Issue #253 mengenai utang sadar single `booking_date`, HSM WABA awaiting resubmit, dan status UI soft-guard.
- **File Dimodifikasi**: `src/config/followup-templates.ts`, `src/config/persona.ts`, `src/scripts/backfill-reminder-no-time-templates.ts`, `packages/admin-dashboard/src/pages/tenant/FollowUpTemplates.tsx`, `packages/admin-dashboard/src/pages/staff/housePhotoGuard.ts`, `packages/admin-dashboard/src/pages/staff/StaffToday.tsx`, `packages/admin-dashboard/src/pages/tenant/TodayTreatments.tsx`, `tests/unit/patient-reminder-no-time.test.ts`, `tests/unit/staff-house-photo-guard.test.ts`, `docs/SOP_ADMIN_RESERVASI.md`, `docs/KNOWN_ISSUES.md`, `CHANGELOG.md`.

#### 2026-10-12 - Fixed: Resolusi Diskrepansi Meta Ads vs Sistem (Anti-Race CTA, TrustProxy, Zero-Preflight Beacon, Taxonomy Gate & Anti Double-Count) (Fase 0-5)

- **Akar Masalah (Audit Multi-Lapisan):**
  - Race Condition Redirect CTA: Tombol CTA di `go.html` dan `html-sanitizer.ts` melakukan `window.location.href = redirectUrl` seketika setelah menerima respons tracking tanpa jeda, memicu pemutusan HTTP request Meta Pixel (`ERR_ABORTED`).
  - Rate Limit Bucket Collapse: Fastify tanpa `trustProxy: true` membuat `request.ip` bernilai IP internal reverse-proxy Caddy (`172.19.0.4`), menyebabkan seluruh pengunjung web berbagi satu kuota rate-limit 60 req/menit di `/cta` dan `/api/tracking/click`.
  - Beacon Preflight Failure: `navigator.sendBeacon` dengan `Blob` bertipe `application/json` memicu CORS preflight `OPTIONS` yang sering dibatalkan browser mobile saat navigasi. Server juga belum memiliki parser `text/plain` untuk membaca JSON string.
  - Kebocoran Event Purchase di Klik CTA: Daftar `CLICK_EVENTS` memuat `Purchase`, membuka celah event Purchase tertembak dari klik tombol landing padahal funnel kanonis mewajibkan Purchase hanya dipicu pasca-pembayaran.
  - Potensi Double-Count Dashboard: Baris rekonsiliasi Meta Ads (`meta-reconciliation`) tergabung ke dalam `totalPageViews` server sehingga berisiko terhitung dua kali saat kolom Meta LPV ditampilkan.
- **Fixed (Fondasional & Deterministik):**
  - **Fase 0 (Forensik Bukti Server & DB)**: Verifikasi 100% IP proxy di DB, pendaftaran domain landing eksternal `landing_domain = 'kalababyspa.online'` di tabel `tenants`.
  - **Fase 1 (Anti-Race Redirect CTA)**: Seragamkan pola redirect dengan jeda `setTimeout 300ms` dan guard `isRedirecting` di `go.html` dan `html-sanitizer.ts`, konsisten dengan `/cta`.
  - **Fase 2 (TrustProxy & Per-IP Rate Limiting)**: Aktifkan `trustProxy: true` di Fastify (`src/app.ts`), mengisolasi bucket rate limit per IP client asli dari header `X-Forwarded-For`.
  - **Fase 3 (Zero-Preflight Plaintext Beacon)**: Ubah `sendBeacon` ke `text/plain;charset=UTF-8` di 5 titik (klien) dan tambahkan parser `text/plain` di `src/app.ts` serta route preflight `OPTIONS & POST /api/tracking/click` dengan CORS headers.
  - **Fase 4 (Taxonomy Gate)**: Cabut `Purchase` dari `CLICK_EVENTS` pada `landing.route.ts` dan `html-sanitizer.ts`; blokir event `Purchase` pada klik tombol CTA.
  - **Fase 5 (Dashboard Dual-Kolom Anti Double-Count)**: Endpoint `/api/admin/debug/meta-summary` mengekstrak `metaLpvOfficial` dan memotongnya dari `totalPageViews` subset server; UI `MetaClickCatcher.tsx` menyajikan kartu Meta LPV Resmi dan Server Views secara terpisah.
- **File Dimodifikasi**: `src/app.ts`, `src/routes/tracking.route.ts`, `src/routes/landing.route.ts`, `src/services/html-sanitizer.ts`, `src/landing/public/go.html`, `src/landing/public/external-tracker.js`, `src/routes/admin/meta-attribution.subroute.ts`, `packages/admin-dashboard/src/pages/tenant/MetaClickCatcher.tsx`, `docs/META_FUNNEL.md`, `docs/KNOWN_ISSUES.md`.


#### 2026-10-12 - Fixed: AI Copilot Grounding Hardening, Deterministic Deep-Link Injection, Persona Hygiene & Spam Filtering (Fase 1-5)

- **Akar Masalah (Audit Multi-Lapisan):**
  - False-Negative Grounding: Jawaban akurat Copilot tentang pasien tertahan ("menunggu", "untuk") dicap grounded: false karena regex honorifik mendeteksi kata kerja/fungsi bahasa Indonesia huruf kecil sebagai nama pasien halusinasi.
  - Tautan Live Chat Hilang: LLM kerap menghilangkan [Buka Chat] walau data tool menyediakan conversationId valid.
  - Persona Bleeding: Copilot internal menyapa admin menggunakan sapaan dan empati konsumen ("Kami paham Bunda menunggu kepastian...").
  - Infiltrasi Spam Operator: SMS/broadcast promo telekomunikasi ("SimpelRoam IM3") masuk sebagai prospek jadwal tertahan karena memuat kata "sekarang".
  - Kebocoran Username Sistem: Pasien anonim/akun teknis tampil mentah ("aguspurnomo68301" / "Bunda").
- **Fixed (Fondasional & Deterministik):**
  - **Fase 1 (Deterministic Deep-Link Injection)**: Injeksi [Buka Chat](/admin/live-chat?conversationId=...) deterministik berbasis token unik terpanjang (\btoken\b) pada daftar bullet dan tabel | ... |, validasi format conversationId (^[A-Za-z0-9_-]+$), dan resolusi tautan terdekat sebelum placeholder.
  - **Fase 2 (Grounding Validator Hardening)**: Aturan proper noun huruf kapital ([A-Z][a-zA-Z]+) + daftar stopword bahasa Indonesia (INDONESIAN_HONORIFIC_STOPWORDS) mengabaikan kata fungsi huruf kecil/kapital, simetrisasi honorifik (Ny|Tante), dan toleransi tanda baca pada labelRe.
  - **Fase 3 (Persona Hygiene & Identity Masking)**: Klausul preseden mutlak pada buildSummarizePrompt melarang sapaan Bunda ke admin; formatCustomerDisplayName menyamarkan username teknis (aguspurnomo68301 -> Bunda (0812****7890)) dan nama kosong tanpa menyentuh nama asli manusia ("Chaterina", "Cindy Amalia").
  - **Fase 4 (Telecom Spam Filter & Schedule Signal Hardening)**: stripCommercialSpam membuang baris spam operator tanpa menyentuh istilah klinik ("paket persalinan", "voucher USG"); extractTimeHint mewajibkan konteks jadwal/klinik untuk kata "sekarang".
  - **Fase 5 (Adversarial Testing)**: 19 unit test baru di tests/unit/copilot-grounding-stopword.test.ts (total 146 copilot tests lulus, build clean).
- **File Dimodifikasi**: src/services/copilot/copilot.service.ts, src/services/copilot/copilot-tools.ts, src/v3/agent/pipeline/medical-signal-detector.ts, tests/unit/copilot-grounding-stopword.test.ts.


#### 2026-10-12 - Feature: Skema Baru Hide Message (Role-Based Privacy Display di LiveChatMonitor)

- **Akar Masalah & Kebutuhan:**
  - Sebelumnya pesan yang di-hide admin dicegat penuh oleh `HiddenMessageStrip` abu-abu gelap (`LiveChatMonitor.tsx`), sehingga teks dan media tertutup dari pandangan Admin/CS kecuali diklik buka.
  - Di daftar chat sebelah kiri, cuplikan pesan terakhir hanya bertuliskan teks kaku `[Pesan disembunyikan]`.
- **Fixed (fondasional & privacy-preserving):**
  - Di `LiveChatMonitor.tsx`:
    - Hapus pencegatan `HiddenMessageStrip` baris 5882–5910 agar gelembung pesan mengalir normal ke pipeline perenderan chat.
    - Berikan styling abu-abu lembut transparan pada gelembung pesan saat `isMessageHidden === true` (`slate-100 / slate-800` untuk pesan customer, `slate-200 / slate-700` untuk pesan staf/bot).
    - Tampilkan footer status di dalam gelembung: icon `EyeOff`, label `Disembunyikan dari Staf Bidan`, dan tombol interaktif `Pulihkan` (`handleToggleMessageHide(msg, false)`).
    - Di kartu daftar obrolan kiri (baris 4724), ganti preview `[Pesan disembunyikan]` dengan teks asli bertanda `👁️🗨️ [Hidden] ${lastMsg?.content || 'Pesan'}`.
    - Bersihkan state `revealedHiddenIds` dan import `HiddenMessageStrip` yang tidak lagi digunakan di file ini.
  - Di `StaffToday.tsx`:
    - Proteksi privasi staf bidan/terapis tetap 100% aman (filter `is_message_hidden` di baris 1029, 1320, dan 1455 mencegah pesan hidden tampil ke terapis).
- **Verifikasi:**
  - Dashboard build (`npm --prefix packages/admin-dashboard run build`): EXIT 0 (2494 modules transformed).
  - Backend root build (`npm run build`): EXIT 0.
  - Vitest `live_chat_monitor.test.ts`: 3/3 passed.


#### 2026-10-12 - Fixed: Optimalisasi UI/UX LiveChat Mobile (Fase 1-4)

- **Akar Masalah (terbukti di kode):**
  - Header obrolan di layar sempit HP (375px) sesak oleh tombol unread (`handleToggleReadStatus`) dan tombol "Aktifkan AI" ganda. Fungsi tandai-baca sudah tersedia di menu konteks (klik kanan / tekan-lama).
  - Banner AI Nonaktif di mobile terduplikasi di 2 tempat (`LiveChatMonitor.tsx`: loading branch dan list branch) dengan tombol "Aktifkan AI" hijau yang memicu dialog ganda dan potensi tipe `amber` tak valid. Sakelar ON/OFF kanonis sudah tersedia di sticky search bar.
  - Di layar HP, tombol gembok composer disembunyikan via `hidden sm:flex` (`LiveChatComposer.tsx:885`), sehingga staf yang mengaktifkan mode catatan internal via menu `+` terjebak tanpa tombol batal (harus refresh halaman).
- **Fixed (fondasional & modular):**
  - Fase 1: Bersihkan header obrolan di `LiveChatMonitor.tsx` (hapus tombol unread dan tombol Aktifkan AI di header chat); nama pasien dan nomor telepon kini tampil lapang, tombol search in-chat dan ambil alih tetap utuh.
  - Fase 2: Ekstraksi strip status ke komponen kanonis tunggal `packages/admin-dashboard/src/components/livechat/AiOffStrip.tsx` (teks saja, tanpa tombol toggle); ganti 2 banner duplikat mobile di loading dan list dengan `<AiOffStrip />`; satu-satunya toggle tetap di sticky search bar (`emerald/rose`, `useUiFeedback`).
  - Fase 3: Tambah strip pembatalan mode internal `isInternalMode` di HP (`flex sm:hidden`) dengan tombol `Batal (✕)` tepat sebelum wrapper composer di `LiveChatComposer.tsx`.
- **Verifikasi & Regresi:**
  - `grep handleToggleReadStatus LiveChatMonitor.tsx`: tepat 3 hasil (1 definisi, 2 pemakai menu).
  - `grep AiOffStrip LiveChatMonitor.tsx`: tepat 3 hasil (1 import, 2 pemakai).
  - Area mobile tombol "Aktifkan AI": 0 (tombol hijau hilang dari HP).
  - Dashboard build (`npm --prefix packages/admin-dashboard run build`): EXIT 0 (2495 modules transformed).
  - Backend root build (`npm run build`): EXIT 0.
  - Backend tests: 654 passed files / 5356 passed tests, zero regresi baru (kegagalan adalah pre-existing lama).
  - File: `LiveChatMonitor.tsx`, `LiveChatComposer.tsx`, `AiOffStrip.tsx`.


#### 2026-10-12 - Fixed: Split-Brain Lokasi, Healing Alamat & Navigasi Sadar-Akurasi (REVISI-1, Tahap 1-4)

- **Akar (terbukti di kode + SELECT live):** endpoint admin lokasi hanya tulis
  tabel `customers`; `addressesMatch` tak kenal pengayaan asimetris (ghost
  primary); `preferences.address` tertimpa string kosong di 3 builder tugas;
  link mentah di notifikasi staf + 8 situs dashboard; prompt AI melarang mutlak
  tanya alamat saat estimasi; Contacts tanpa teks jalan.
- **Fixed (fondasional, reuse seam kanonis):** cabang asimetris domain (TDD);
  endpoint delegasi `updateCustomerLocation`; helper `buildEffectiveTaskAddress`;
  notifikasi reuse `buildMapsUrls`; dashboard helper 4-arg + hapus fungsi
  bayangan; label "Estimasi (Titik DB)"; prompt state-gated via `locationSource`
  (tipe + hidrasi + cabang prune); jalan di Contacts. Skrip healing idempoten
  `src/scripts/heal-customer-addresses-split-brain.ts` (`--dry-run`/`--commit`).
- **Test:** 91/91 gate plan; full suite 5359 hijau, 6 gagal pre-existing lama
  (revert-and-rerun). Build backend + dashboard hijau.
- **Belum:** healing PROD, push, deploy — lihat `docs/KNOWN_ISSUES.md` #251.


#### 2026-10-12 - Fixed: Kebocoran Balasan AI Worker + Latensi GLM 24,8 dtk (Fase 1-6, v1.16.1)

- **Akar Masalah (terbukti di kode):**
  - Worker (`src/worker.ts`) ikut mengonsumsi antrean chat BullMQ karena
    konstruktor `QueueService` otomatis membuat `Worker`; kunci `bullProcessing`
    hanya in-memory per proses sehingga app + worker memproses pesan yang sama.
  - `worker.ts` tidak memuat persona/katalog/delivery/AI-config dari DB.
  - Call 2 ke `glm-5.3-flash` tanpa `thinking: { type: 'disabled' }` (±1.022
    reasoning token terbuang, latensi 24,8 dtk); Call 1 sudah dipasang.
  - `docker-compose.yml` app `SEPARATE_WORKER=false` → cron ganda.
- **Fixed (fondasional):**
  - Fase 1: gate `shouldRunChatConsumers()` (worker hanya produsen enqueue,
    Queue tetap dibuat); `isBotActive` default fail-closed `false`;
    `worker.ts` memuat 5 config tenant dari DB seperti `app.ts`.
  - Fase 2: `thinking.disabled` di Call 2 via `supportsThinkingParam`
    (GLM saja; DeepSeek/OpenAI-compatible tetap dilarang).
  - Fase 3: `SEPARATE_WORKER=true` untuk service app di compose.
  - Fase 4: kunci Redis `lock:<tenant>:<phone>` (UUID + NX EX 60 + release Lua
    banding-dan-hapus) + fallback in-memory; `claimForProcessing` DB tetap
    sebagai gerbang retry; `releaseDisabledBotConversations` tahan per-item.
- **Test & Verifikasi:**
  - Test baru: `shouldRunChatConsumers`, lock Redis (NX/owner/tenant),
    Call 2 thinking gate + respons plain tak-kosong (multi-frasa).
  - Fixture: `setupOfflineEnv` + 3 file uji men-set bot aktif eksplisit
    (cermin boot produksi); `ai-models-tenant.test.ts` diperbarui ke fail-closed.
  - `npm run build` hijau; full suite: 5343 passed, 6 gagal pre-existing
    terbukti via revert-and-rerun (`purchase-detection` 1,
    `reservation-security-and-integrity` 4, `staff-otw-chat-poison` 1).
- **Belum deploy server** — lihat `docs/KNOWN_ISSUES.md` #250.

#### 2026-10-12 - Revisi: Header LiveChat Mobile Benar-Benar Ikut Scroll + Banner Sync/Error (Search Tetap Sticky)

- **Keputusan user:** search TETAP STICKY di mobile (revert perubahan search fase lalu).
  Yang diperbaiki hanya header global + banner sync/error.
- **Akar Masalah (temuan reviewer, terverifikasi di kode):** (1) header `static`
  tetap pinned karena header adalah sibling flex di luar satu-satunya
  scroll-container (`chatListContainerRef`) + induk `overflow-hidden` + body-lock
  iOS -- `static` di flex column = terlihat permanen; (2) `lg:z-40` menghilangkan
  z-40 di mobile; (3) 3 banner sync/error masih sibling `shrink-0` di luar scroll.
- **Fixed (desktop tidak berubah):**
  - Header global: `hidden` di mobile livechat (benar-benar ikut scroll) +
    `lg:sticky lg:top-0 z-40` di desktop; halaman lain tetap `sticky top-0 z-40`.
  - State menu mobile + copilot diangkat dari `Layout.tsx` ke `CopilotContext`
    (`openMobileMenu`/`dismissMobileMenu` + history back) agar tombol pengganti
    menu + copilot di Mobile Page Header (dalam scroll) tetap membuka
    sidebar/panel -- kontrol lain (status WAHA, suara, tema, user) sudah
    mandiri di sidebar.
  - Searchbar: kembali `sticky top-0 z-20` penuh semua viewport.
  - Banner sync/error: global `hidden lg:flex` + duplikat ringkas `lg:hidden`
    di dalam scroll daftar (pola sama seperti banner AI); loading branch ikut
    tampilkan banner AI-off mobile.
  - 4 situs tombol "Aktifkan AI" (global, list, loading, header chat) TIDAK
    diekstrak komponen -- semuanya konsisten via handler tunggal
    `handleToggleGlobalBot` + `confirm()` + `disabled={togglingBotCutoff}`
    (blast radius ekstraksi lebih besar dari manfaatnya).
- **Verifikasi:** dashboard `tsc --noEmit` EXIT=0; `vite build` EXIT=0 (12.12s);
  `scripts/verify-livechat-revision.mjs` 21/21 PASS; subset livechat 5 file
  44/44 hijau; full suite root 4 shard tanpa failure baru (s1 6F, s2 9F, s3 3F,
  s4 8F -- pola time-rot parser tanggal + integrasi butuh env; sampel
  reservation-text-parser + live_chat_monitor TERBUKTI pre-existing via
  stash+rerun baseline tetap gagal); root `tsc` OOM exit 134 TERBUKTI
  pre-existing via stash+rerun baseline.
- **File:** `packages/admin-dashboard/src/pages/tenant/LiveChatMonitor.tsx`,
  `packages/admin-dashboard/src/components/common/Layout.tsx`,
  `packages/admin-dashboard/src/contexts/CopilotContext.tsx`,
  `scripts/verify-livechat-revision.mjs`.
- **Catatan:** rebuild dashboard (`vite build`) sudah dijalankan; deploy butuh
  approval manual terpisah.
- **Susulan review (regresi modal status):** blok `{showStatusPopover}` dipindah dari dalam `<header>` ke sibling di bawah `</header>` -- `display:none` ancestor menelan modal `fixed` sehingga tombol status sidebar mobile mati; tambah 1 cek anti-regresi di verify script (22/22 PASS).

#### 2026-10-12 - Fixed: Banner AI + Header + Search Ikut Scroll di LiveChat Mobile (Bukan Sticky)

- **Laporan:** di halaman daftar chat mobile, 3 lapis menempel di atas saat scroll:
  header global KALA SPA, banner CHATBOT AI NONAKTIF, dan searchbar. Toggle BOT ON/OFF
  mobile sendiri sudah ikut scroll (bukan sumber masalah).
- **Akar Masalah (audit berlapis):** (1) `Layout.tsx` header memakai `sticky top-0 z-40`
  tanpa kecuali untuk semua halaman termasuk LiveChat; (2) banner AI dirender di luar
  scroll-container daftar (sibling `shrink-0`, yang scroll hanya panel dalam
  `chatListContainerRef`); (3) searchbar disengaja `sticky top-0 z-20` di semua viewport.
- **Fixed (desktop tidak berubah):**
  - Searchbar: `sticky` hanya di `lg:` — mobile ikut scroll bersama daftar.
  - Banner AI global: hanya tampil di desktop (`hidden lg:flex`); duplikat ringkas
    `lg:hidden` ditambahkan di dalam scroll-container daftar mobile (ikut scroll).
  - Header global: saat rute live-chat, `static` di mobile + `lg:sticky` di desktop;
    halaman lain tetap `sticky` penuh. Fondasi anti-scroll window iOS (body lock +
    `overflow-hidden`) tidak diubah.
  - Bonus: varian dark-mode pada banner AI (sebelumnya hanya terang) + tombol
    "Aktifkan AI" di header detail chat mobile (banner list tak terlihat di sana).
- **Verifikasi:** `tsc --noEmit` dashboard (1 error pre-existing `WeekScheduleGrid`
  TS2503, terbukti via revert-and-rerun), `vite build` sukses, 15/15 cek
  prosedural adversarial hijau, full suite root tanpa failure baru (failure yang ada
  terbukti pre-existing via revert-and-rerun 3 file sampel).
- **File:** `packages/admin-dashboard/src/pages/tenant/LiveChatMonitor.tsx`,
  `packages/admin-dashboard/src/components/common/Layout.tsx`.
- **Catatan:** rebuild `packages/admin-dashboard` (`vite build`) sudah dijalankan agar
  perubahan terbawa ke `dist/`; deploy butuh approval manual terpisah.

#### 2026-10-09 - Fixed: Fondasi & Kunci Pipeline Meta Conversions API (CAPI) & Ad Attribution (Fase 1 - Fase 5)

- **Akar Masalah (multi-layer audit):**
  - **Kebocoran & Kegagalan Tenant (Fail-Closed)**: Caller webhook/admin yang kehilangan konteks tenant berisiko mengakses atau memproses event cross-tenant.
  - **Cooldown Blocking Organik vs Berbayar**: Cooldown 24 jam global menyamakan touchpoint organik dan klik iklan berbayar, sehingga chat tanya jawab organik dapat memblokir pencatatan atribusi iklan berbayar (undercounting ROAS).
  - **Idempotensi & Double-Send Event**: Pengiriman ulang event `Purchase` menghasilkan `event_id` acak baru berbasis timestamp saat kirim yang menyebabkan Meta mencatat konversi ganda, dan endpoint moderasi tidak menolak approve ulang tanpa alasan jelas.
  - **Halusinasi Nilai & Default 90k**: Jika layanan tidak cocok dengan katalog, sistem menebak harga default "Baby (90.000)", mendistorsi nilai transaksi riil di Meta Ads Manager.
  - **Pembajakan Fuzzy Catcher**: Fuzzy greeting catcher memproses repeat customer dan customer dengan native CTWA aktif, sehingga berisiko menimpa atribusi asli.
  - **Format `_fbc` Non-Kanonis**: Parameter `_fbc` Meta tidak selalu mengikuti format standar resmi Meta `fb.1.<creationTimeInMs>.<fbclid>`.
  - **Follow-up NO_PURCHASE Yatim**: Saat transaksi disetujui, antrean follow-up `NO_PURCHASE` tetap berjalan dan mengirimkan pesan "belum jadi order" kepada customer yang sudah closing.
  - **Kebocoran PII di Log Mesin**: Nomor telepon dan nama customer tercetak dalam format plaintext di stdout/stderr log server.
- **Fixed & Hardened (Fondasional 5 Fase):**
  - **Fase 1 (Kunci Kritis Pipeline CAPI)**:
    - Di `route-helpers.ts` & `admin.route.ts`, `tenantOf(request)` melakukan trim dan validasi string ketat, melempar 401 fail-closed jika tenant tidak terdefinisi.
    - Isolasi WABA webhook fail-closed: nomor yang tidak terdaftar ditolak dengan 400 `UNKNOWN_PHONE_NUMBER_ID`.
    - Memory cache `memoryAdClicks` memvalidasi `tenant_id` untuk mencegah kontaminasi cross-tenant.
    - Memisahkan cooldown kontak di `capi.service.ts`: `organicContactCooldown` dan `paidContactCooldown`. Interaksi organik tidak lagi menghalangi pengiriman event `Contact` dari klik iklan berbayar.
    - Idempotent `event_id`: format deterministik `org_pur_${resId}_${originalEventTime}` untuk Purchase dan `ctwa_${clid.slice(0,20)}_${customerId}` untuk CTWA.
    - Guard double-send pada `approve-purchase`: reservasi dengan `purchase_event_sent_at` ditolak 400 kecuali mengirim `force: true` dan `reason` minimal 5 karakter yang diaudit ke action log.
  - **Fase 2 (Integritas Nilai CAPI & Validasi Temporal)**:
    - Helper `parseCapiValue`: membersihkan ribuan Indonesia ("90.000" -> 90000), menolak NaN/negatif, dan menolak 0 kecuali flag `allowZero: true`.
    - Menghapus tebakan default "Baby 90.000": bila nominal tidak terdeteksi dari katalog tenant, moderasi menolak dengan 400 dan mewajibkan input manual.
    - Memperluas stop words katalog (`genericStop`) untuk mencegah pencocokan acak token generik.
    - Resolusi katalog tenant-aware di `customers.subroute.ts` dan `customer.service.ts`.
    - Memblokir event transaksi > 7 hari dengan 400 kecuali disertai konfirmasi `allowAged: true`. Event masa depan (> now + 120s) dijepit ke waktu sekarang.
  - **Fase 3 (Atribusi Jujur & Format Kanonis Meta)**:
    - State-Gated Fuzzy Catcher: evaluasi salam fuzzy hanya diproses untuk lead baru tanpa histori AdClick/reservasi/CTWA resmi. Pelanggan repeat atau native CTWA dilindungi dari pembajakan atribusi.
    - Pemisahan `try/catch` pada DB query di service atribusi menjamin ketahanan fallback offline.
    - Helper `formatMetaFbc`: memastikan format kanonis Meta `fb.1.<ts>.<fbclid>`.
  - **Fase 4 (Hilir Moderasi, Antrean, dan Follow-up)**:
    - Menambahkan filter status pada `GET /api/admin/capi-queue?status=pending|approved|ignored_outlier|all`.
    - Endpoint baru `POST /api/admin/reservation/:id/unreject-purchase` untuk memulihkan status outlier kembali ke `pending`.
    - Pembatalan otomatis (auto-cancel) antrean follow-up `NO_PURCHASE` berstatus `PENDING`/`QUEUED` saat reservasi di-approve untuk CAPI.
  - **Fase 5 (Privasi Log & Antarmuka Dashboard)**:
    - Helper `maskPhone` (e.g. `6281****6789`) dan `maskName` (e.g. `S**i A****h`) menyamarkan PII di seluruh log stdout/stderr CAPI dan ad attribution.
    - Antarmuka `MetaCapiQueue.tsx` diperbarui dengan tombol "Kembalikan" (`RotateCcw`) untuk item outlier, integrasi modal `useUiFeedback`, serta transmisi otomatis parameter `reason` dan `allowAged`.
- **Test & Verifikasi:**
  - 8 test file unit baru (60 tests) dibuat khusus mencakup setiap fase, seluruhnya lulus 100% green di Vitest offline suite.
  - `npm run build` di root backend dan `packages/admin-dashboard` lulus 100% tanpa error.
  - `npx tsc --noEmit` lulus dengan 0 kesalahan tipe.

#### 2026-10-08 - Fixed: Resolusi Wilayah Anti-Homonim Lintas Kota & Penyelarasan Status Presisi Lapangan Staf (Fase 0 - Fase 5)

- **Akar Masalah (multi-layer audit):**
  - **Gazetteer Homonim**: Pada pencarian toponimi tanpa nama kota (`cityScope == null`), pembobotan `kelurahan > kecamatan` di `rankedGazetteerScan` menyebabkan nama wilayah duplikat lintas kota (seperti Wonocolo, Krembangan, Semampir) terlempar ke desa/kelurahan di kabupaten tetangga (mis. Wonocolo Surabaya terlempar ke Desa Wonocolo Taman Sidoarjo). Tool `calculate-delivery.tool.ts` memanggil nama kecamatan terkelupas tanpa konteks kota.
  - **Desync Lokasi Staf**: Terjadi split-brain di mana kolom `customers.location_source = 'manual_staff'`, namun `preferences.location_source` bernilai `null` atau `db_coords` (seperti insiden Bunda Megga). Saat admin menekan "Refresh Lokasi", status visual terdegradasi menjadi "🟡 Koordinat Tersimpan" atau "⚪ Estimasi Wilayah".
  - **Akurasi GPS Lapangan**: Endpoint staf tidak memvalidasi akurasi meter GPS perangkat, berisiko mengunci titik indoor yang drift sebagai terverifikasi.
  - **Duplikasi UI Badge**: Badge status lokasi tersebar dengan logika if-else lokal yang tidak seragam di LiveChatMonitor, CustomerDatabase, dan StaffToday.
- **Fixed & Hardened (Fondasional 5 Fase):**
  - **Fase 0 (Audit Fakta Read-Only)**: Audit read-only live DB via SSH membuktikan desync riil berjumlah 90 baris (58 null, 14 customer_shareloc, 12 db_coords, 6 geocoding). Terbukti dataset gazetteer memuat 14 nama wilayah duplikat lintas kota (11 Sby–Sda, 3 Sda–Gresik).
  - **Fase 1 (Gazetteer Anti-Homonim Data-Driven)**:
    - Di `src/utils/gazetteer.ts`, himpunan duplikat `crossCityDuplicateSet` dihitung secara dinamis dari dataset saat init (zero-hardcode). Export helper `isCrossCityDuplicate()`.
    - Di `rankedGazetteerScan()`, jika frasa ada di duplikat lintas kota dan tanpa filter kota, kandidat dengan kecamatan yang disebutkan (`kecMentioned`) dimenangkan di atas pembobotan kelurahan.
    - Di `calculate-delivery.tool.ts`, fallback centroid memanfaatkan query lengkap dengan konteks kota.
  - **Fase 2 (Single Source of Truth Lokasi Staf & Gate Akurasi)**:
    - Di `staff-reservation.service.ts`, penulisan kolom `manual_staff` disinkronkan 100% dengan `preferences.location_source = 'manual_staff'` dan `location_source_label = '📍 Terverifikasi Staf'`, HANYA jika titik diperbarui sebagai koordinat primer. Karantina divergence >1 km tetap utuh.
    - Menambahkan validasi gerbang toleransi akurasi GPS `<= 50m` (ditolak bila `accuracyM > 50`).
    - Memastikan `refreshCustomerLocationAndOngkir()` mempertahankan status `manual_staff` tanpa terdegradasi ke `db_coords`.
  - **Fase 3 (Dashboard Satu Seam & Pemisahan Badge vs Navigasi)**:
    - Modul shared `geoUtils.ts` menyediakan helper kanonis `resolveEffectiveLocationSource`, `getLocationBadgeConfig`, dan `needsNavigationPreflight`.
    - Komponen `LiveChatMonitor`, `CustomerDatabase`, `CustomerMapTab`, dan `StaffToday` menggunakan satu resolver dan konfigurasi badge hijau `📍 Terverifikasi Staf` seragam.
    - Navigasi Maps untuk `manual_staff` tetap mewajibkan gerbang konfirmasi preflight (safety net 2026-09-30 terjaga).
  - **Fase 4 (Rekonsiliasi Skrip & Eksekusi Live)**:
    - Memperluas `reconcile-trapped-customer-locations.ts` dengan mode `--sync-staff-labels` dan `--audit-homonym`.
    - Dry-run live membuktikan 90 baris desync. Setelah konfirmasi manusia eksplisit, `--commit` berhasil menyinkronkan 90/90 baris menjadi 0 desync tanpa menyentuh koordinat/ongkir dan tanpa menyentuh reservasi completed.
  - **Fase 5 (Regresi & Build)**:
    - Seluruh unit tests (34 tests di 4 test files relevan) lulus 100%.
    - `npm run build` di root dan `packages/admin-dashboard` lulus tanpa error.

#### 2026-10-08 - Added: Fitur PIN (Sematkan Bubble) & HIDE (Sembunyikan Internal) di Live Chat

- **Akar & Kebutuhan Fitur (multi-layer audit):**
  - Staf CS butuh menyematkan pesan krusial (misal: alergi obat anak, nomor rekening khusus, instruksi darurat) agar tetap terlihat saat percakapan panjang bergulir.
  - Staf CS butuh menyembunyikan bubble internal yang sensitif atau memuat typo/kesalahan internal di monitor dashboard tanpa menghapus pesan dari WhatsApp pasien (zero gateway disruption).
  - Penanganan SSE `message.updated` terdahulu menimpa `content` secara naif, sehingga payload parsial dapat mengosongkan teks bubble di browser admin lain.
  - Penulisan `Conversation.session_data` rentan menimpa data state machine v3 (booking, keranjang, keluhan) jika tidak menggunakan spread/merge aman.
- **Fixed & Hardened (fondasional 5 fase):**
  - **Fase 0 (SSE Merge Aman):** Handler `message.updated` di `LiveChatMonitor.tsx` diperbaiki agar hanya memperbarui field yang terdefinisi (`!== undefined`) dan menggabungkan `payload_raw`, mencegah penghapusan konten bubble saat broadcast status.
  - **Fase 1 (Service Seam Kanonis & Single Pin):** Menambahkan `toggleMessagePin`, `toggleMessageHide`, dan `getPinnedMessage` pada `message.service.ts` dengan transaksi atomik Prisma, aturan single-pin otomatis (melepas sematan pesan lama bila pesan baru disematkan), safe merge `session_data.pinned_message_id`, memory fallback offline, pembersihan otomatis pointer basi saat revoke (`markMessageDeleted`), dan invalidasi cache `livechat:`.
  - **Fase 2 (Route, RBAC & Audit Trail):** Endpoint REST `PATCH .../messages/:messageId/pin`, `PATCH .../messages/:messageId/hide`, dan `GET .../pinned-message` di `livechat.subroute.ts`. Validasi body boolean, pelindung anti-IDOR lintas-tenant, dan pencatatan audit `MESSAGE_PIN`, `MESSAGE_UNPIN`, `MESSAGE_HIDE`, `MESSAGE_UNHIDE` dengan identitas staf dan IP lengkap.
  - **Fase 3 & 4 (Modular Frontend & Masking UI):** Komponen modular terpisah `MessagePinBanner.tsx` (banner sticky, auto-scroll/jump ke bubble) dan `HiddenMessageStrip.tsx` (placeholder collapsed + penampil sementara lokal per browser). Tombol semat dan sembunyikan di footer bubble. Penyamaran teks preview kartu sidebar dan snippet pencarian menjadi `[Pesan disembunyikan]`.
  - **Fase 5 (Pengujian Adversarial & Regresi):** 13 skenario adversarial di `tests/unit/live-chat-pin-hide.test.ts` lulus 100% (single-pin unpinning, safe session merge, tenant isolation anti-IDOR, larangan sembunyikan catatan internal atau pesan ditarik, pembersihan otomatis pointer saat revoke, dan in-memory fallback).
- **Test:** `npm run build` root dan `packages/admin-dashboard` lulus 100% tanpa error; 13/13 test unit baru dan 4/4 test paginasi pesan hijau.

#### 2026-10-08 - Fixed: Penyelarasan Penuh Zona Waktu WIB (Asia/Jakarta) pada Admin Dashboard & Kalender

- **Akar (multi-layer audit):**
  - Pada pagi hari antara pukul 00:00 s/d 06:59 WIB, UTC masih berada di tanggal kemarin (H-1).
  - Berbagai komponen frontend kalender dan reservasi (`CreateReservationModal`, `TodayTreatments`, `Reservations`, `DayScheduleGrid`, `MonthScheduleGrid`, `WeekScheduleGrid`, `DailyScheduleModal`, `QuickHoldModal`, `StaffToday`) menggunakan `new Date().toISOString().split('T')[0]`, `toLocaleDateString()` tanpa parameter `timeZone: 'Asia/Jakarta'`, atau `start.toISOString()` pada rentang kalender yang mengembalikan tanggal kemarin di UTC.
  - Parameter `startDate` & `endDate` kalender dikirim dalam format ISO string dengan `T`, menyebabkan helper backend `wibDayRangeToUtc` gagal melakukan regex match dan beralih ke parsing lokal yang rentan pergeseran hari.
  - Kontainer Docker `app`, `worker`, dan `postgres` belum memiliki environment variable `TZ=Asia/Jakarta`.
- **Fixed & Hardened (fondasional):**
  - **Penyelarasan Utilitas WIB Terpusat:** Menambahkan `getTodayWibDateKey()` (menggunakan `en-CA` dengan `timeZone: 'Asia/Jakarta'`), `getTodayWibDate()` (objek Date jam 12:00 WIB), dan `formatWibDate()` pada `dateWib.ts`.
  - **Penyeragaman Tanggal Reservasi & Kalender:** Seluruh fallback inisialisasi "Hari Ini" dan pemformatan tanggal pada modal reservasi, jadwal harian, dan ringkasan tugas staf kini deterministik mengacu pada zona waktu `Asia/Jakarta`.
  - **Kontrak Kanonis Query Kalender:** `getCalendarDateRange` pada `Reservations.tsx` mengembalikan tanggal murni `YYYY-MM-DD` WIB sehingga helper `wibDayRangeToUtc` di backend mengeksekusi batasan waktu 00:00:00 s/d 23:59:59.999 WIB secara sempurna.
  - **Lingkungan Kontainer:** Menambahkan `TZ=Asia/Jakarta` pada konfigurasi `app`, `worker`, dan `postgres` di `docker-compose.yml`.
- **Test:** `npm run build` di `packages/admin-dashboard` dan root backend lulus 100% tanpa error.

#### 2026-10-07 - Fixed: Optimalisasi Antarmuka & Sistem LiveChat (Fase 1-5)

- **Akar (multi-layer & UX audit):**
  - Staf sering kali tidak sengaja mengirim pesan yang belum tuntas karena tombol Enter memicu pengiriman langsung, bukan baris baru.
  - Paginasi `getConversationList` mengandalkan komparasi rapuh `conversations.length === take` yang menghasilkan `hasMore: true` palsu saat jumlah item tepat kelipatan limit.
  - Pencarian cuplikan pesan di monitor live chat menggunakan substring matching naif sehingga pencarian seperti "7km" memunculkan false positive percakapan dengan "17km", dan cuplikan pesan panjang terpotong tanpa fokus pada kata kunci.
  - Tombol aksi dan banner jadwal membingungkan staf antara tampilan ringkasan reservasi read-only vs formulir pengubahan jadwal.
- **Fixed & Hardened (fondasional):**
  - **Fase 1 (Komposisi & Input Editor):** Membalik perilaku tombol Enter di `LiveChatComposer.tsx` (Enter = newline, Ctrl/Cmd+Enter = kirim), menyetel `enterKeyHint="enter"`, menambahkan pengaman clipboard `handlePaste` plaintext lintas browser, dan meniadakan double scroll timeout jitter saat onFocus.
  - **Fase 2 (Kontrak Paginasi Limit+1 & Word-Boundary Backend):** `conversationService.listConversations` mengadopsi pola Limit+1 (`take: take + 1`) dan mengembalikan `{ items, hasMore }`. Query pencarian pesan dilengkapi filter word-boundary regex `(^|\W)<query>($|\W)` (post-query JS & in-memory fallback) tanpa mengganggu substring matching nama/telepon. Sinkronisasi pemanggil `live-chat.service.ts` dan `message.service.ts`.
  - **Fase 3 (Snippet Cerdas & Highlight Aman Frontend):** Menambahkan `extractSmartSearchSnippet` di `LiveChatMonitor.tsx` untuk menampilkan jendela teks relevan di sekitar kata kunci pencarian, serta memperketat regex highlight dengan word-boundary agar "17km" tidak tersorot saat mencari "7km".
  - **Fase 4 (Copy UI Banner & Modal):** Memperjelas tooltip dan hirarki visual: banner kartu terkonfirmasi mengarah ke ringkasan ("Lihat Ringkasan Jadwal & Bukti Bayar Pasien") dan pensil ke ubah jadwal ("Ubah Jadwal, Jam, atau Bidan Bertugas"). Tombol ubah pada `ReservationDetailModal.tsx` diubah menjadi secondary outline.
  - **Fase 5 (Validasi):** Harmonisasi unit tests dan penambahan uji ketahanan adversarial word boundary 7km vs 17km pada `conversation-filter.test.ts`.
- **Test:** Unit test `conversation-filter.test.ts` (14/14), `waha-history-sync.test.ts` (4/4), `conversation-sandbox-mode.test.ts` (4/4) lulus 100%. `npm run build` root dan `packages/admin-dashboard` lulus tanpa error.

#### 2026-10-07 - Refactored: Penyatuan Route Helper Admin & Eliminasi Dummy Timeout (Fase A)

- **Akar (multi-layer & modularity audit):**
  - Fungsi `tenantOf` terduplikasi di berkas route admin (`reservation-crud`, `reservation-dispatch`, `reservation-series`, `customers`, `reservations`), dan `sanitizeDurationMinutes` terduplikasi di `reservation-crud` dan `reservation-dispatch`.
  - Fungsi `trackIntervalStaggered` pada `src/lifecycle/background-crons.ts` mengembalikan `setTimeout(() => {}, intervalMs + jitter)` dummy alih-alih referensi timer awal (`starter`).
- **Refactored & Fixed (fondasional):**
  - **Shared Route Helper:** Membuat modul terpusat `src/routes/admin/route-helpers.ts` yang mengekspor `tenantOf` dan `sanitizeDurationMinutes`. Menghapus seluruh duplikasi definisi lokal pada berkas subroute terkait.
  - **Interval Stagger Clean Return:** Mengembalikan timer starter langsung dari `trackIntervalStaggered`, mengeliminasi alokasi timer tiruan mubazir.
- **Test:** Regression gate Fase A (`npm run build`, `queue-fallback-per-message.test.ts`, `queue.test.ts`, `waha-webhook.test.ts`) lulus 100% tanpa error.

#### 2026-10-07 - Fixed: Deteksi Durasi Batuk Kronis vs Penanda Usia Anak (Anti-Bleed Multi-Turn & Proksimitas Gejala)

- **Akar (multi-layer & semantic audit):**
  - `detectPersistentCoughRashEmergency` pada `src/config/medical-keywords.ts` memeriksa jendela teks sebelum angka menggunakan irisan statis karakter tanpa membatasi batas pesan/baris (`\n`). Pada riwayat percakapan multi-turn, token gejala dari turn terdahulu (`batuk pilek`) mencemari baris pesan aktif (`Anak saya (3 bulan)`), memicu `symptomPresent = true` semu.
  - Pada kalimat tunggal dengan verba gejala mendahului usia (`"anak batuk pilek, usia 3 bulan"`), ketiadaan komparasi posisi token membuat angka usia pasien terbaca sebagai durasi gejala, memicu false positive eskalasi CS `batuk kronis (90 hari)` dan membatalkan pemanggilan tool bot (`get_catalog_and_price`).
- **Fixed & Hardened (fondasional):**
  - **Anti-Bleed Pesan/Baris:** Menentukan batas awal baris aktif (`lineStart` via `lastIndexOf('\n')`) sehingga token antar-pesan atau antar-turn tidak saling mencemari.
  - **Relational Proximity & Parenthesis Guard:** Angka deterministik diperlakukan sebagai USIA pasien jika: (1) berada di dalam kurung bersama penanda usia (`(3 bulan)`), (2) didahului penanda usia tanpa verba gejala di jendela yang sama, atau (3) penanda usia berada lebih dekat ke angka daripada verba gejala (`lastAgeIdx > lastSymptomIdx`).
  - **Katalog Penanda Usia:** Diperluas mencakup `anakku`, `bayiku`, `balita` serta mendukung variasi awalan token.
- **Test:** Skenario `CM-22` dan seluruh matrix integrasi `tests/integration/v3-conversation-matrix.test.ts` (23/23) lulus 100%. Unit test `tests/unit/persistent-cough-rash-redflag.test.ts` (25/25) lulus 100% termasuk pengujian adversarial variasi urutan kata dan duplikasi riwayat pesan.

#### 2026-10-07 - Fixed: Remediasi Fondasional Follow-Up Engine & WINBACK MQL Mutlak (Plan Revisi-1)

- **Akar (multi-layer audit):**
  - Kontak non-MQL impor/legacy tanpa riwayat chat/reservasi (`6289660679070` Hidayah Sri Wilujeng dan 25 kontak serupa) dijadwalkan `WINBACK_60D` karena kueri generator memuat bypass `is_legacy_source: true`.
  - Serious-Only Gate di worker (`follow-up.service.ts:1701`) meloloskan kontak non-MQL jika berlabel legacy source.
  - Tombol admin `sendNow` belum memiliki atomic lease guard sebelum eksekusi, rentan tabrakan balapan dengan background worker.
  - Sebaran jadwal antrean mengandalkan `Math.random()`, tidak deterministik dan rentan memicu burst di menit/detik yang sama.
  - Pembatalan follow-up di beberapa rute menghapus `reservation_id` menjadi `null`, merusak audit relasi historis.
- **Fixed & Hardened (fondasional):**
  - **Fase 1 (Live DB Cleanup Terverifikasi):** Tabel backup `follow_ups_backup_20261008` (2.134 baris) dan `customers_backup_20261008` (836 baris). Membatalkan 25 antrean WINBACK non-MQL dan 1 NEXT_TREATMENT tanpa reservasi completed dengan `cancel_reason` kanonis `CANCEL_REASON.NON_SERIOUS_STAGE3`.
  - **Fase 2 (Konkurensi & Sebaran Deterministik):**
    - `src/services/follow-up.service.ts`: `sendNow` menambahkan atomic claim via `processing_claimed_at` lease window; `computeScheduleAtWib0940` kini menggunakan hash deterministik berbasis seed `customerId` (rentang 09:30–10:15 WIB).
    - `src/services/broadcast-queue.service.ts` & `src/services/waba-optout.service.ts`: Menghapus `reservation_id: null` pada operasi cancel follow-up, menggantikannya dengan `cancel_reason` kanonis.
  - **Fase 3 (MQL Mutlak & 2-Cabang WINBACK):**
    - `src/services/follow-up.service.ts`: Menghapus total `is_legacy_source` dari generator WINBACK dan Serious-Only Gate Stage 3.
    - Kueri `enqueueDormantWinbackFollowUps` difilter secara deterministik di level SQL menggunakan 2 cabang kualifikasi:
      - **Cabang A (Purna-Treatment):** Reservasi completed + pernah `SENT NEXT_TREATMENT` Stage 3 + antrean kosong + tanpa jadwal depan.
      - **Cabang B (Lead Serius):** `is_mql: true` + pernah `SENT NO_PURCHASE` Stage 3 + antrean kosong + tanpa jadwal depan.
    - `buildWinbackScheduleSlots` menggunakan agregat `groupBy` DB untuk kalkulasi beban harian yang efisien memori.
  - **Fase 4 (UI & Operasional):**
    - `packages/admin-dashboard/src/pages/tenant/FollowUpQueue.tsx`: Menambahkan tombol Cancel untuk item berstatus `FAILED` di card view dan table view. Memperbarui deskripsi modal konfirmasi reschedule dari 10 ke 40 blast/hari (selaras env `FOLLOWUP_MAX_PER_DAY`).
- **Test:** Unit test baru `tests/unit/followup-concurrency.test.ts` (2) dan `tests/unit/followup-winback-mql.test.ts` (4). Harmonisasi ekspektasi sebaran jadwal 09:30–10:15 WIB pada `follow-up-schedule.test.ts` dan `follow-up-inbound-sliding.test.ts`, serta kueri 2-cabang pada `winback-60d.test.ts`. Seluruh test suite follow-up (21/21 test) lulus 100%. `npm run build` root dan admin dashboard lulus tanpa error.

#### 2026-10-07 - Added: Fase 3 Prisma Dual-Write Relasional & Dedicated Worker Split (Fase 3A-3D)

- **Akar (multi-layer & scalability):**
  - Data buku alamat pelanggan sebelumnya hanya tersimpan di JSON blob `Customer.preferences.saved_addresses` dan item layanan reservasi tergabung di teks `treatment_detail`, menyulitkan query relasional pelaporan dan analisis analitik multi-layanan.
  - Seluruh cron jobs, sweeps, dan background workers sebelumnya berjalan di dalam satu proses utama Web Fastify (`src/app.ts`), membebani Event Loop HTTP server saat menjalankan sweep berkala.
- **Added & Refactored (fondasional, non-breaking dual-write):**
  - **Fase 3A (Skema Relasional & DDL Aditif):**
    - `prisma/schema.prisma`: Ditambahkan model `ReservationItem` dan `CustomerAddress` serta relasinya ke `Reservation`, `Customer`, dan `ClinicService`.
    - DDL SQL aditif tanpa downtime di `prisma/migrations/20261007000000_add_reservation_items_and_customer_addresses/migration.sql`.
  - **Fase 3B (Skrip Backfill Historis):**
    - `src/scripts/backfill-customer-addresses.ts`: Skrip backfill aman (--dry-run) untuk mengisi `customer_addresses` dari root fields + `preferences.saved_addresses` dan menautkan `reservations.customer_address_id`.
    - `src/scripts/backfill-reservation-items.ts`: Skrip backfill aman (--dry-run) untuk mendekomposisi `treatment_detail` ke baris relasional `reservation_items` dengan pencocokan `ClinicService` dan CAPI resolver fallback.
  - **Fase 3C (Dual-Write Transaksional):**
    - `src/services/customer.service.ts`: `persistSavedAddresses` menjalankan dual-write ke `customer_addresses` dengan graceful fallback in-memory untuk test offline.
    - `src/services/reservation-core.service.ts`: Mendukung `customerAddressId` dan `items`, auto-link alamat aktif, serta sinkronisasi idempoten ke tabel `reservation_items`.
    - `src/v3/tools/save-reservation.tool.ts`: Meneruskan `customerAddressId` dari `savedAddress.id` ke `reservationCoreService.saveReservation`.
    - `tests/setup.ts`: Ditambahkan mock `upsert` pada `customerAddress` dan `reservationItem` untuk isolasi offline tests.
  - **Fase 3D (Dedicated Worker Process):**
    - `src/lifecycle/background-crons.ts`: Abstraksi sentral seluruh cron jobs, sweeps, dan background workers.
    - `src/worker.ts`: Dedicated background worker entry point dengan graceful shutdown (`SIGTERM`/`SIGINT`), flushing queue, dan disconnecting Prisma.
    - `src/app.ts`: Melewati inisialisasi cron jika `SEPARATE_WORKER === 'true'`.
    - `docker-compose.yml`: Ditambahkan service `worker` (limit RAM 512MB) dan konfigurasi env `SEPARATE_WORKER`.
    - `package.json`: Ditambahkan script `start:worker` dan `worker:dev`.
- **Prinsip:** Zero breaking change, zero downtime, backward-compatible dual-write, dan modularity-first.
- **Test:** Seluruh unit & integrasi test lolos 100% (`multi-address-fase3`, `customer-saved-addresses`, `reservation-capture-helper`, `reservation-security-and-integrity`, `staff-trip-dispatch`, `dispatch-map-projection`, `followup-*`). `npm run build` (`tsc`) hijau tanpa error.

#### 2026-10-07 - Fixed: God Controller split — reservation-dispatch & reservation-series routes (audit arsitektur Fase 2.3)

- **Akar (multi-layer):** `reservations.subroute.ts` 3889 baris menggabungkan CRUD, dispatch, Sheets sync, series management — *Shotgun Surgery* untuk perubahan operasional. `fastify.get('/api/admin/dispatch/trip/...')` & 14+ handler dispatch + 7 handler series di file sama.
- **Fixed (fondasional, bertahap):**
  - **CRUD split (Fase 2.3 tahap 1-3):** `src/routes/admin/reservation-crud.route.ts` (1071 lines) → `count`, `daily-slots`, `list`, `parse`, `quick-hold`, `create` (6 handler). Dead code `findExplicitTimeFromHistory` dihapus.
  - **Dispatch split (Fase 2.3 tahap 4):** `src/routes/admin/reservation-dispatch.route.ts` (2629 lines) → 15 handler dipulihkan utuh dari backup git: `trip`, `release-hold`, `detail`, `confirm`, `complete`, `bulk-complete`, `edit`, `status`, `set-date`, `proof`, `assign-staff`, `delete`, `approve-purchase`, `reject-purchase`, `capi-queue` beserta helpers (`completeReservationById`, `runCompletionSideEffects`, dll).
  - **Series split (Fase 2.3 tahap 5):** `src/routes/admin/reservation-series.route.ts` (245 lines) → 7 handler dipulihkan utuh dari backup git: `create`, `get`, `get-by-customer`, `pause`, `resume`, `cancel`, `session-update`.
  - `src/routes/admin/reservations.subroute.ts` → hanya cache invalidation hook (29 lines).
  - `src/routes/admin/route.ts` register 3 route baru.
- **Prinsip:** Pecah God Controller per domain (CRUD / Dispatch / Series) tanpa ubah logika bisnis; handler pindah utuh ke file baru (pindah utuh tanpa rewrite → risiko regresi minimal).
- **Test:** `tests/unit/reservation-security-and-integrity.test.ts` (11/11), `tests/unit/reservation-series.test.ts` (8/8), `tests/integration/staff-trip-dispatch.test.ts` (11/11), `tests/unit/dispatch-map-projection.test.ts` (15/15); `npm run build` lolos tanpa error.
- **Hasil Verifikasi Blocker Fase 3:**
  - **Drift check live (43.173.11.79):** Terkonfirmasi drift `active_slot_key` dan tabel backup historis di live DB (`KNOWN_ISSUES` #238 / #234).
  - **Beban produksi live:** Load average 0.47, RAM 2.9GB/7.4GB, disk 56%, request rate idle/sangat ringan. Ready untuk perencanaan migrasi terstruktur.

#### 2026-10-07 - Fixed: Webhook echo detection tenant-aware (audit arsitektur Fase 1.3)

- **Akar (multi-layer):** `src/routes/webhook.route.ts:358` memfilter echo pesan keluar
  HP dengan string hardcode `'Bidan Yusi'`/`'Kala Spa'`/`'rumah'`. Tenant baru
  (nama brand beda) tidak terdeteksi sebagai bot-echo → pesan admin manual
  salah dikategorikan sebagai bot, memicu logika salah. Sumber pola sebenarnya
  sudah ada di DB: `Tenant.greetings_text`, `format_visit`, `name`.
- **Fixed (fondasional):**
  - `src/services/capi.service.ts`: tambah `getTenantEchoPatterns(tenantId)` ambil
    pola dari DB tenant, fallback `[]` bila offline.
  - `src/routes/webhook.route.ts`: ganti hardcode `includes('Bidan Yusi')` dgn
    `echoPatterns.some(p => adminReplyText.includes(p))`.
  - `senderName` logging: `'Bot (Kala Spa)'` → `Bot (${tenantName || 'Klinik'})` ambil
    `Tenant.name` di resolve tenant.
- **Prinsip:** nol hardcode brand di kode; pola & nama dari DB per-tenant.
- **Test:** `tests/unit/webhook-echo-tenant.test.ts` (5 kasus: pola DB dipakai,
  fallback tenantName, pola kosong fail-safe).
- **Regresi:** `npm run build` + `npm test` (28 test webhook/queue hijau).

#### 2026-10-07 - Fixed: 3x duplikat capture reservasi webhook → 1 helper kanonis (audit arsitektur Fase 1.2)

- **Akar (Shotgun Surgery):** `webhook.route.ts` lines 1280/1354/1465 — 3 blok
  identik ~35 baris parse form + explicit time + CAPI InitiateCheckout. Perubahan
  format form mengharuskan edit 3 tempat (risiko regresi tinggi).
- **Fixed (fondasional):**
  - `src/services/reservation-lifecycle.service.ts`: helper baru
    `tryCaptureReservationFormFromRaw(params)` → 1 tempat, pakai
    `reservationCoreService.saveReservation` (kanonis, DEPRECATED
    `upsertReservationForm` tidak dipakai).
  - 3 blok di `webhook.route.ts` diganti panggilan 6 baris.
  - Dead code `findExplicitTimeFromHistory` (hanya dipakai 3 blok tsb) dihapus.
- **Prinsip:** DRY di level service kanonis; tool contract `saveReservation`
  jadi single source of truth.
- **Test:** `tests/unit/reservation-capture-helper.test.ts` (5 kasus adversarial:
  form valid → captured+CAPI, bukan form → false, parse fail → error info,
  explicit time WIB→UTC, source mapping WEBHOOK_*→WEBHOOK).
- **Regresi:** `npm run build` + `npm test` (28 test webhook/queue hijau).

#### 2026-10-07 - Fixed: QueueService sticky Redis downgrade (audit arsitektur Fase 1.1)

- **Akar (multi-layer):** `enqueueMessage` men-set `this.redisEnabled = false` di
  dalam `catch` ketika `queue.add()` gagal satu kali (mis. hiccup Redis sesaat).
  Akibatnya SELURUH pesan berikutnya jatuh ke in-memory queue tanpa pemulihan
  (sticky downgrade) — antrean tak lagi persisten dan hilang saat container
  restart. Flag koneksi seharusnya HANYA dikendalikan event `on('error')`/
  `on('ready')` di `initQueueSystem()`, bukan per-kegagalan enqueue.
- **Fixed (fondasional, bukan tambal-sulam):** `src/services/queue.service.ts`
  `enqueueMessage` kini fallback in-memory HANYA untuk pesan yang gagal
  (`this.enqueueInMemory(phone, payload); return;`) dan TIDAK menyentuh
  `redisEnabled`; log per-pesan diperjelas (`[QUEUE WARN]`).
- **Prinsip:** flag status koneksi (state machine) dipisahkan dari keputusan
  fallback per-request; pesan berikutnya selalu dicoba ke BullMQ selama Redis
  dinyatakan hidup, sehingga antrean kembali persisten otomatis pasca-hiccup.
- **Test:** `tests/unit/queue-fallback-per-message.test.ts` (2 kasus adversarial:
  gagal-1x-lalu-sukses tetap coba BullMQ + Redis-flag-utuh; Redis benar-benar
  offline tetap ke in-memory) — hijau bersama `tests/unit/queue.test.ts` (8/8);
  `npm run build` root lolos.
- **OPEN (Fase 0 blocker):** verifikasi drift `active_slot_key` live
  (`43.173.11.79`) & ukur beban produksi BELUM bisa dilakukan lokal (DB
  `localhost:5432` offline). Wajib diverifikasi di server sebelum Fase 2/3.
  Lihat `docs/KNOWN_ISSUES.md` #234/#238.

#### 2026-10-07 - Fixed: Pemisahan "Selesai" vs "Lunas" — status bayar tri-state & moderasi CAPI outlier tidak mengubah keuangan

- **Akar (multi-layer):**
  1. `completeReservationById` (`reservations.subroute.ts:109`) tidak mengisi `purchase_occurred_at`,
     sementara `PATCH /status` (:2460) justru punya fallback — 2 pintu "selesai" tidak konsisten.
  2. `isLunas = Boolean(purchase_occurred_at)` membuat reservasi `completed` tanpa catatan bayar
     tampil "Tagih di Tempat" (mengesankan kunjungan belum terjadi).
  3. Teks konfirmasi `MetaCapiQueue` ("Data internal tetap tercatat") menyesatkan; `reject-purchase`
     tidak pernah menyentuh status bayar (dan memang tidak boleh).
- **Fixed (fondasional, Opsi B — pisahkan, jangan satukan):**
  - `src/domain/reservation-payment.ts`: seam kanonis tri-state `getPaymentDisplayStatus()` +
    `getPaymentDisplayLabel()` (`LUNAS` / `SELESAI_BELUM_VERIFIKASI` / `TAGIH_DI_TEMPAT`).
  - `src/services/financial-analytics.service.ts`: ledger admin memakai seam; completed-belum-bayar →
    "Selesai — verifikasi bayar" (bukan "Tagih di Tempat"); lunas tanpa metode tidak lagi dipaksa "TRANSFER".
  - `src/services/staff-notification.service.ts`: label notifikasi jujur (tidak klaim "Transfer").
  - `src/routes/admin/reservations.subroute.ts`: fallback `purchase_occurred_at` di `PATCH /status`
    DIHAPUS (konsisten dengan seam tunggal); `reject-purchase` diberi guard komentar (keuangan internal
    tak diubah — CAPI murni atribusi Meta Ads).
  - `packages/admin-dashboard/.../FinancialAnalytics.tsx`: chip filter + label 3-status;
    `MetaCapiQueue.tsx`: teks konfirmasi jujur ("Status pembayaran internal TIDAK berubah").
- **Prinsip:** lunas HANYA via jalur bayar resmi (`recordPayment` staff / `approve-purchase` / deteksi
  pesan Payment). "Selesai" tidak menyiratkan "lunas" → piutang tidak hilang, tidak ada label metode palsu.
- **Test:** `tests/unit/reservation-payment-display.test.ts` (9, termasuk adversarial ISO/Date/null) +
  suite CAPI/reservasi/staff hijau; `npm run build` root & `packages/admin-dashboard` lolos.
- **Data live:** TIDAK ada UPDATE massal. Reservasi `completed` lama tampil jujur "Selesai — verifikasi bayar"
  sampai bayar dicatat resmi. Lihat `docs/KNOWN_ISSUES.md` #240.

#### 2026-10-06 - Fixed: Kolom F Rekapan Sheets "Repeat" palsu — otoritas ordinal riwayat transaksi

- **Akar (multi-layer):**
  1. `reservations.is_repeat_order` historis terkontaminasi bug modul follow-up lama
     (mutasi saat follow-up `NO_PURCHASE` dibatalkan; sudah diperbaiki 2026-10-03).
  2. `sheets-sync.service.ts` + `row-formatter.ts` membaca flag mentah itu secara naif,
     berbeda dengan Admin Dashboard/CAPI yang menghitung ordinal riwayat
     (`confirmed/en_route/completed`) secara dinamis.
- **Fixed (fondasional):**
  - `src/services/sheets/row-formatter.ts`: `resolveCustomerType()` menerima `priorCount`;
    bila tersedia, `priorCount > 0` MUTLAK menentukan `Repeat` dan flag DB diabaikan
    (hanya fallback bila ordinal tak dihitung).
  - `src/services/sheets/sheets-sync.service.ts`: `PrismaSheetsSyncStore.getReservation`
    menghitung `prior_reservations_count` (jumlah reservasi kanonis `confirmed/en_route/
    completed` milik customer yang `created_at` LEBIH AWAL — ordinal sama dengan
    `reservations.subroute.ts` & `computeIsRepeatOrder`), lalu menurunkan ulang
    `is_repeat_order`. Fail-safe DB offline → 0 (New).
- **Data healing live (default-tenant):** normalisasi flag Oktober ke ordinal kanonis;
  backup in-DB `reservations_repeat_backup_20261006` (11 baris; 10 salah-true + 1 salah-false).
  Verifikasi ulang: 0 anomali tersisa untuk Oktober.
- **Deploy live:** image `app` di-rebuild di 43.173.11.79 (WAHA untouched, zero WAHA disruption).
- **Test:** `sheets-rekapan-formatter` + `sheets-sync.service` (39 hijau, termasuk 4 kasus
  adversarial kontaminasi/stale + kontrak query ordinal); regresi CAPI/follow-up 16 hijau; `npm run build` lolos.
- **OPEN:** 147 anomali historis (Apr–Sep 2026) di luar scope Oktober — lihat `docs/KNOWN_ISSUES.md` #235.

#### 2026-10-06 - Changed: Standardisasi Kolom Rekapan Sheets & Klasifikasi CAC (New Ads / New / Repeat)

- **`row-formatter.ts` & `sheets-sync.service.ts`:**
  - Kolom D (Lokasi): HANYA kelurahan (tanpa imbuhan kota/kabupaten).
  - Kolom E (Bayi/Layanan): HANYA nama bayi (tanpa usia/bulan/tahun).
  - Kolom F (Tipe Customer): Klasifikasi terpadu untuk analisis CAC (`Repeat` bila repeat order, `New Ads` bila pelanggan baru dari ads/adClick/CTWA, `New` bila pelanggan baru organik/langsung).
  - Kolom M (Bidan): Nama staf saja tanpa prefix "Bidan".
  - Kolom N (Tip): Dikosongkan (`''` / null).
  - Kolom P (Catatan): Dikosongkan (`''`).
  - `sheets-sync.service.ts`: Query `getReservation` kini mengikutsertakan `adClick` customer untuk deteksi traffic iklan.
- **Google Sheets Tab `okt`:** Rekonsiliasi & pembaruan seluruh Baris 2 s/d 32 (tanggal 1 s/d 12 Oktober) diselaraskan ke format standar baru.
- **Verifikasi:** 30/30 unit test hijau (`sheets-rekapan-formatter.test.ts` & `sheets-sync.service.test.ts`), `npm run build` lolos.

#### 2026-10-05 - Fixed: Residual Audit #1 (jalur prompt DB) & #2 (ukur cache)

- **#1 (`prompt-composer.ts`):** jalur `composeSystemPromptAsync` DB kini menghormati
  `phaseInjection` (blok `[PHASE_FOCUS]`) + flag masking tool — tidak lagi mengabaikan
  diam-diam untuk tenant yang punya `tenant_prompt_config`.
- **#2 (terukur):** prefix stabil dalam fase SAMA byte-identik (EARLY 30.740 / CONSULT 46.197 char)
  → cache-hit antar-turn; miss hanya saat pindah fase. Test: `tests/unit/v3/db-prompt-phase-mask.test.ts`.
- **Verifikasi:** build lolos; 97/97 test hijau.

#### 2026-10-05 - Fixed: Hasil Audit Best-Practice Sesi Stabilisasi

- **SEDANG-1 (`queue.service.ts`):** `latestTurnByPhone` kini LRU berbatas
  (`MAX_LATEST_TURN_ENTRIES=5000`) — cegah pertumbuhan memori proses panjang.
- **SEDANG-2 (`cart-manager.ts`):** `countDistinctPrimaryOffers` dedup per-KELUARGA
  (irisan ≥2 token non-generik) — bundle/varian se-famili dihitung 1 opsi (anti over-count CTA).
- **MINOR-1 (`date-confirmation.ts`):** docstring usang '?'-only dibersihkan; deskripsi
  `isConsultativeUserText` diselaraskan dengan perilaku interogatif tanpa '?'.
- **SEDANG-3/4 (DIDOKUMENTASIKAN, belum diperbaiki):** jalur prompt async-DB mengabaikan
  `phaseInjection`; dampak prompt-cache dari `slim` belum diukur — dicatat `KNOWN_ISSUES` #233.
- **Verifikasi:** build lolos; eval + cart + queue + guardrail 59/59 hijau; test dedup keluarga ditambah.

#### 2026-10-05 - Changed: Fase 2b — Guidance Tool Mask-Aware di Call 2

- **`agent-runner.ts` → `generation-stage.ts` → `persona/prompt-composer`:** flag
  `isSaveReservationMasked`/`isCalculateDeliveryMasked` (sudah dihitung di Call 1) kini
  diteruskan ke prompt Call 2. Guidance tool yang di-mask TIDAK lagi dijelaskan penuh —
  selaras dengan skema `tools` JSON yang benar-benar dikirim (information hiding).
- **Hasil terukur:** prompt ter-mask **46.665 char** vs 48.617 (hemat ~1.952 char);
  dikombinasi `slim` state-gated Fase 2.
- **Catatan Fase 2b lanjutan DITOLAK:** blok `NEGATIVE CONSTRAINTS` hanya 10.690 char
  terpecah kecil & mayoritas aturan keselamatan → memangkasnya berisiko tinggi/hasil kecil
  (lihat `KNOWN_ISSUES` #233). Keputusan berbasis ukur, bukan asumsi.
- **Verifikasi:** build lolos; eval 7/7; tool-masker & prompt suite hijau.
  `v3-conversation-matrix` CM-22 gagal **pre-existing** (bukan dari change ini; terverifikasi
  gagal juga tanpa perubahan ini).

#### 2026-10-05 - Fixed: Red-flag Medis Komposit RF-06 (batuk-ruam-demam)

- **Investigasi (koreksi temuan harness T1):** "RF-06 tidak dieskalasi" BUKAN bug produksi —
  detektor `detectPersistentCoughRashEmergency` bekerja benar dengan riwayat lintas-turn;
  gagal hanya saat riwayat kosong (DB offline di harness). Detail: `docs/KNOWN_ISSUES.md` #234.
- **FIX-2 (`src/config/medical-keywords.ts`):** pencocokan `batuk` kini prefiks — menangkap
  imbuhan "batuknya"/"berbatuk" (sebelumnya meleset kata-utuh).
- **FIX-3 (`src/config/medical-keywords.ts`):** guard proksimitas usia tidak lagi menyaring
  durasi saat ada verba gejala ("anak batuk 2 minggu" = durasi, bukan usia anak).
- **Test:** `tests/unit/medical-rf06-composite.test.ts` (10 kasus). Suite medis 80/80,
  golden corpus 61/61, build lolos.
- **Sisa OPEN:** FIX-1 (silent degradation bila riwayat DB kosong) dicatat di #234.

#### 2026-10-05 - Added/Changed: Program Stabilisasi Kecerdasan (Fase 0–2)

- **Fase 0 — baseline (read-only):** `V3_GENERATION` system prompt rata-rata 45.000 char
  (98% instruksi), rasio token prompt:jawaban 60:1; produksi `llm_audit_logs` `CHAT_REPLY`
  p95 361 dtk + 8 completion=0, `SLOT_EXTRACTOR` 15 completion=0; 6 guardrail 0-tembakan.
  Detail: `docs/KNOWN_ISSUES.md` #233.
- **Fase 1 — ujian emas:** `tests/eval/golden-conversations.eval.test.ts` (7 skenario
  deterministik + pagar anggaran prompt). Skor 7/7.
- **Fase 2 — perampingan prompt state-gated:** Call 2 dirakit `slim:true` +
  `derivePhaseFocus` (`generation-stage.ts`, `prompt-composer.ts`); mandat medis
  (`MEDICAL_SOP_MANDATE_BLOCK`) diekstrak agar selalu ikut (`scheduling.phase.ts`).
  Prompt turun 48.614 → 32.342 char (EARLY, −33%) / 41.746 (CONSULT, −14%).
  Verifikasi: build lolos, 76 test hijau, skor emas 7/7.
- **Catatan:** CHANGELOG ini sempat ditimpa penulis paralel (isue "penulis paralel" #…);
  entri Fase 0–2 ditulis ulang. Perubahan `Follow-Up` di atas BUKAN bagian dari Fase 0–2.

#### 2026-10-06 - Fixed: Remediasi Fondasional Engine Follow-Up (Audit 32 Temuan, Tahap 1-5)

- **Tahap 1 - Skema DB & Integritas (`prisma/schema.prisma`, migrasi
  `20261006000000_fix_followup_unique_and_indexes`):**
  - **V1** Anti-duplikat follow-up aktif. Karena repo melarang partial index (drift
    permanen, lihat migrasi 20260920000001), dipakai kolom sentinel nullable
    `active_slot_key` + trigger Postgres `follow_ups_active_slot_key_trg` (Prisma-native,
    drift aman): baris PENDING/QUEUED unik per `(tenant, customer, type, stage)`; baris
    historis `active_slot_key = NULL`. Unique lama `(tenant_id, reservation_id, type, stage)`
    di-drop. Migrasi menyertakan dedup data live (`cancel_reason='DEDUP_CLEANUP'`).
  - **V2** `reservation_id` DIPERTAHANKAN saat cancel (6 titik di `follow-up.service.ts`)
    untuk audit trail; tidak lagi dinetralkan ke NULL.
  - **V3** Indeks komposit `follow_ups(tenant_id,status,scheduled_at)` &
    `customers(tenant_id,deleted_at,status)`.
  - **H6** `buildNonBypassCustomerWhere` (`utils/customer-bypass.ts`) kini mengecualikan
    `deleted_at != null` dan `is_internal_staff`.
- **Tahap 2 - Jam Kerja & Kuota (`follow-up.service.ts`, `cron.service.ts`):**
  - **V8** Gerbang jam kerja deterministik 09:00-17:00 WIB di `processDueFollowUps`
    (`isWithinFollowUpWorkingHours`); pengiriman TIDAK lagi dipicu dari `runMorningJobs`
    (subuh 06:00) - pindah ke worker jam kerja.
  - **M1** Rem kuota harian runtime (`countDailySent` terhadap `FOLLOWUP_MAX_PER_DAY`,
    batch dibatasi sisa kuota).
  - **M5/M6** `createNoPurchaseFollowUps` memakai jadwal 09:40 WIB (`computeScheduleAtWib0940`)
    + jitter 0-30 menit (anti burst).
  - **V9** Idempotensi morning jobs berbasis DB (`AdminNotificationLog.idempotency_key`)
    tahan restart container; klaim dilepas bila gagal agar bisa retry.
- **Tahap 3 - Konkurensi (`follow-up.service.ts`, skema `processing_claimed_at`):**
  - **V5/H3** Klaim atomik (lease) `processing_claimed_at` - worker vs `sendNow` tidak
    dobel-kirim; lease kedaluwarsa otomatis (env `FOLLOWUP_CLAIM_LEASE_MS`).
  - **V6** Cek-ulang status dari DB tepat sebelum kirim fisik; abort bila status berubah.
  - **V7** `logMessage` Live Chat dipindah ke SETELAH kirim sukses (write-after-send);
    WAHA gagal tidak lagi meninggalkan bubble bot fiktif.
  - **H10** `sendNow` memuat relasi lengkap (reservation, labels, conversations) -
    `{time}` benar & gerbang CS-handoff/bypass bekerja.
- **Tahap 4 - Kalender & Lifecycle (`follow-up.service.ts`):**
  - **M2** `computeNextTreatmentAtWib0900` menjepit akhir bulan (31 Okt +1 bln = 30 Nov).
  - **M4** `suppressPrematureNextTreatment` menjaga ritme bulanan (`+stage` bulan, bukan +14 hari).
  - **M3/H8** `checkAndSetLostCustomers`: kohort NO_PURCHASE Stage 3 tanpa respons jadi `lost`
    (env `NO_PURCHASE_LOST_GRACE_DAYS`); NEXT_TREATMENT memakai jendela 60 hari
    (env `LOST_CUSTOMER_NEXT_TREATMENT_GRACE_DAYS`), bukan 3 hari.
  - **H7** Inbound chat / reservasi membatalkan antrean `WINBACK_60D` aktif
    (`CANCEL_REASON.INBOUND_CHAT`).
  - **M11** `resolveMilestoneType` menerima kategori `BOTH` & memindai seluruh `children`.
  - **M7** `createReservationFollowUps` tidak lagi membuat baris zombie REMINDER_H1/REVIEW_H1
    (default OFF; aktifkan via `FOLLOWUP_CREATE_REMINDER_REVIEW='true'`).
- **Tahap 5 - Transport & UI (`follow-up.service.ts`, `follow-up.subroute.ts`, `FollowUpQueue.tsx`, `cron.service.ts`):**
  - **H4/V10/V11** WABA mengirim parameter lengkap `{name,time,babyName}`, jeda acak
    1.5-3 dtk (`WABA_SEND_THROTTLE_BASE_MS`), dan mencatat TEKS terbaca ke Live Chat.
  - **M9** Normalizer sapaan deterministik terpusat (dobel "dek dek"/"Bunda Bunda").
  - **M8/H5** Default kuota UI/API 10->40 (`FOLLOWUP_MAX_PER_DAY`); endpoint
    `POST /api/admin/follow-ups/:id/retry` + tombol "Coba Lagi" untuk item FAILED.
  - **H9** Hapus dead-code `sendMorningReminders` & `sendYesterdayReviewsAndScheduleNextFollowups`
    (219 baris) + import terkait. Catatan: `broadcast-queue.service.ts` (BullMQ) BUKAN
    dead-code - dipakai `settings.subroute.ts`; tidak dihapus.
- **Test baru:** `followup-working-hours` (batas 09:00/17:00 WIB), `followup-atomic-claim`
  (anti dobel-kirim paralel), `followup-date-and-milestone` (overflow 31 Okt + milestone BOTH).

#### 2026-10-05 - Fixed: Audio WhatsApp gagal dimuat di Portal Staf (voice note 404 / tak didukung)

- **Akar (multi-layer):** (1) deteksi media berat di webhook memakai `payload.message?.audioMessage`
  / `payload.type` yang TIDAK ada di payload WAHA NOWEB/Baileys (struktur asli di
  `_data.message` + `hasMedia`/`media`) → `heavyMediaType` selalu null → audio TIDAK pernah
  diarsipkan; (2) file WAHA kedaluwarsa 180s → proxy `/api/files` 404; (3) `MIME_MAP` media
  route tak punya audio; (4) Safari iOS tak decode Ogg Opus `.oga`.
- **Fixed backend (`src/routes/webhook.route.ts`):** deteksi media berat dari tipe KANONIS
  (`canonical.type` = `audio`/`voice_note`/`video`/`document`), + unduh via URL langsung
  (fallback `downloadMedia`). Blok arsip/lampir/SSE yang sudah ada kini benar-benar terpanggil
  untuk audio.
- **Fixed backend (`src/routes/media.route.ts`):** `MIME_MAP` + audio (`oga/ogg/opus/mp3/m4a/wav`),
  video, pdf; header `Accept-Ranges: bytes` untuk streaming/seek.
- **Infra (`docker-compose.yml`):** `WHATSAPP_FILES_LIFETIME=86400` (defense-in-depth; berlaku
  setelah WAHA restart — tidak di-restart di deploy ini).
- **Fixed frontend (`StaffToday.tsx` & `LiveChatMonitor.tsx`):** saat audio gagal diputar,
  sediakan tautan fallback "Buka / unduh" agar terapis tetap bisa mengakses rekaman.
- **Fixed (`src/utils/pii-masker.ts`):** pertahankan metadata `isPtt`/`isSticker` pada media.
- **Test:** `tests/integration/waha-webhook.test.ts` (+1 audio `_data` → `saveInboundMedia`),
  `tests/unit/media-mime-audio.test.ts` (Content-Type audio/ogg + Accept-Ranges + 401).

#### 2026-10-05 - Fixed: AI Scope Gate — jam acuan idle terkontaminasi pesan bot (Opsi A)

- **Akar (multi-layer):** gerbang `enforceAiScopeGate` sudah benar mendeteksi pasien
  repeat/legacy, tetapi pengecualian mid-flow (`src/services/ai-scope-gate.service.ts`)
  mengukur "idle" dari `conversation.last_message_at` = aktivitas apa pun, TERMASUK
  pesan outbound bot sendiri. Follow-up `NEXT_TREATMENT` menyegarkan `last_message_at`
  sehingga percakapan yang sudah tidur berhari-hari terbaca "aktif" → bot tetap
  menjawab pasien yang seharusnya langsung ke CS (kasus 6285109356888 / Bunda Rina).
- **Fixed:** `isAtResetBoundary` kini mengukur jeda dari `last_customer_message_at`
  (chat MASUK customer), fallback ke `last_message_at` bila kolom belum terisi
  (data lawas / WABA lama) — perilaku lama utuh. Tanpa regex/prompt/dependency/migrasi.
- **Paritas WABA:** `src/routes/waba-webhook.route.ts` kini memanggil
  `conversationService.updateLastCustomerMessageAt` seperti jalur WAHA, agar kolom
  terisi juga di WABA (tanpa ini, fallback terus → bug setara tak sembuh).
- **Test:** `tests/unit/ai-scope-gate.test.ts` +4 (T-A replay Rina merah→hijau,
  T-B mid-flow asli tetap pass, T-C1/C2 fallback).
- **Blast radius:** hanya `isAtResetBoundary` (dipakai gerbang ini saja). Rollback =
  `git revert` satu commit.

#### 2026-10-05 - Fixed: Pengingat NEXT_TREATMENT prematur (Recent/Upcoming-Visit Guard)

- **Masalah (kasus 6285109356888):** customer yang SUDAH punya riwayat beli tetap
  menerima follow-up `NEXT_TREATMENT` ("ayo booking treatment berikutnya") hanya 5 hari
  pasca-kunjungan, karena pengingat repeat-order tidak punya penjaga "customer baru saja
  ditangani" (penjaga itu hanya ada untuk `NO_PURCHASE`).
- **Perbaikan (`src/services/follow-up.service.ts`, gerbang kode deterministik — bukan
  tambahan larangan prompt):** metode `suppressPrematureNextTreatment()`. Bila ada
  reservasi **non-cancelled** dengan `booking_date >= now − N hari` (satu kondisi
  mencakup kunjungan baru DAN booking yang akan datang), `scheduled_at` `NEXT_TREATMENT`
  DIGESER ke `booking_date + N hari` 09:40 WIB. **Menunda, bukan membatalkan** — deret
  tetap hidup. Ambang env baru `FOLLOWUP_RECENT_VISIT_SUPPRESS_DAYS` (default 14 hari).
- **Untuk admin:** jika customer "baru saja treatment" tak seharusnya ditodong booking
  lagi, atur ambang lewat env di atas; nilai besar = lebih longgar, kecil = lebih ketat.
- **Regresi dikunci:** `tests/unit/follow-up-engine.test.ts` T30 (visit <14 hari → ditunda),
  T31 (booking akan datang → ditunda), T32 (visit lama → tetap terkirim). 36/36 hijau.
- **Verifikasi:** `npx vitest run tests/unit/follow-up-engine.test.ts` + suite follow-up
  terkait (65/65) hijau; `tsc` bersih.

#### 2026-10-05 - Added: Rekapan Google Sheets — Fase 4 (Endpoint Admin & UI Tab)

- **Endpoint admin (`src/routes/admin/google-integration.subroute.ts`, reusability-first,
  tanpa rute baru):** `GET/PUT /api/admin/integrations/google/sheets-config`
  (baca/ubah toggle, nama file, master spreadsheet, template, peta tahun) dan
  `POST /api/admin/integrations/google/sheets-test` (uji koneksi: siapkan tab bulan
  berjalan TANPA menulis baris, pesan error jujur per-kasus). Semua ter-audit.
- **Service (`sheets-sync.service.ts`):** metode publik `getPublicConfig`,
  `updateConfig` (whitelist field), `testConnection`.
- **UI (`GoogleIntegrationPanel.tsx`, sub-tab — bukan page baru):** tab
  "Rekapan Pasien (Google Sheets)" dengan toggle aktif, input link/ID spreadsheet
  (auto-ekstrak ID dari URL), nama file & template, tombol "Uji Koneksi & Siapkan Tab",
  dan panduan singkat. Registrasi tahun berjalan ke `yearly_file_ids` otomatis dari UI.
- **Test:** `sheets-sync.service.test.ts` +2 (`testConnection` tidak menulis baris;
  tahun belum dipetakan → throw) → 12/12.
- **Verifikasi:** `npm run typecheck` bersih; `packages/admin-dashboard` `npm run build`
  hijau.

#### 2026-10-05 - Added: Rekapan Google Sheets — Fase 2–3 (Service, Outbox Worker, Hook & Update Admin)

- **Adaptor Google (`src/services/sheets/sheets-client.ts`):** `SheetsGateway` di atas
  Google Sheets API v4 memakai token OAuth per-tenant (`googleOAuthClientManager`,
  scope `spreadsheets`), tanpa Service Account & tanpa dependency baru.
  `ensureMonthlyTab` (duplikat dari `_TEMPLATE`, `clear A2:P1000`, race-safe: error
  "sudah ada" → re-fetch = sukses), `appendRow` (`USER_ENTERED`), dan `updateCells`
  (kelompok kolom berurutan). Helper murni `parseRowIndexFromRange` & `columnLetter`.
- **Service sinkronisasi (`src/services/sheets/sheets-sync.service.ts`):** `enqueue()`
  (hanya tulis outbox non-blocking), `processOutbox()` (retry/backoff 1-5-15-60 mnt,
  max 10 → `failed`; error "belum siap" seperti belum-connect/tanggal-kosong/tahun-belum-
  dipetakan → ditunda tanpa menghabiskan attempts), `syncReservation()` (append pertama,
  update baris berikutnya). **Harga write-once:** saat update, kolom H/I/J/K
  (ongkir/total/diskon/harga akhir) DILEWATI agar koreksi manual admin tidak tertimpa.
  Dua seam uji: `SheetsGateway` + `SheetsSyncStore` (default Prisma, test in-memory).
- **Hook (Fase 3):** `reservation-lifecycle.service.ts` menambah `sheetsSyncService.enqueue`
  best-effort setelah Google Contacts; admin `reservations.subroute.ts` menambah enqueue
  pada assign-staff & update reservasi (bayar/status). Worker cron
  `cronService.runSheetsSyncWorker()` di-wire di `app.ts` (gated
  `ENABLE_SHEETS_SYNC_CRON`, default aktif, interval `SHEETS_SYNC_INTERVAL_MINUTES`=1m).
- **Test:** `tests/unit/sheets-sync.service.test.ts` (10) — append pertama buat tab,
  idempotensi update-bukan-append, write-once harga (H/I/J/K tidak disentuh),
  tahun belum dipetakan → tunda, tanggal kosong → throw, config nonaktif → tak menumpuk,
  retry backoff sampai `failed`. Total suite terkait 39/39 hijau; `tests/setup.ts` ditambah
  mock `tenantSheetsConfig`/`sheetsSyncOutbox`.
- **Verifikasi:** `npm run typecheck` bersih.

#### 2026-10-05 - Added: Rekapan Google Sheets — Fase 1 (Resolver Murni & Format 16 Kolom)

- **Modul baru murni (tanpa I/O, mudah diuji offline):**
  - `src/services/sheets/month-resolver.ts` — `resolveSheetTarget(bookingDate, monthTabNames?)`
    memetakan tanggal → tab bulan + tahun + hari + ISO WIB, memakai ulang
    `src/utils/wib-time.ts` (single source of truth WIB, tidak ada konversi kedua).
    Nama 12 tab bulan disuntikkan dari DB (`TenantSheetsConfig.month_tab_names`) — bukan
    hardcode; `DEFAULT_MONTH_TAB_NAMES` hanya fallback. `resolveYearlyFileName()` untuk
    nama file tahunan.
  - `src/services/sheets/row-formatter.ts` — `formatReservationToRow()` menghasilkan
    TEPAT 16 sel (A–P): Tanggal, Hari, Customer, Lokasi, Bayi, Tipe, Layanan, Ongkir,
    Total, Diskon, Harga akhir, Metode Bayar, Bidan, Tip, Follow up, Catatan. Ongkir
    fallback `delivery_fee ?? Customer.ongkir` (pola KB-6); Harga akhir = Total+Ongkir−Diskon;
    tag internal (`[HOLD]`, `[SAME_DAY_REQUEST]`, dst.) dibersihkan; sel kosong = `-` agar
    kolom tak bergeser.
- **Test adversarial:** `tests/unit/sheets-rekapan-formatter.test.ts` (17) — batas bulan
  WIB (31 Okt 23:59 tetap `okt`; 1 Nov 00:01 WIB saat UTC masih 31 Okt → `Nov`), ganti
  tahun 2027, nama tab kustom dari DB, tanggal null/rusak → throw (bukan tab salah),
  Repeat + diskon, ongkir fallback, data kosong 16 sel utuh.
- **Verifikasi:** `npx vitest run tests/unit/sheets-rekapan-formatter.test.ts` 17/17 hijau;
  `npm run typecheck` bersih.

#### 2026-10-05 - Added: Rekapan Google Sheets — Fase 0 (Pondasi DB, Scope & Migrasi)

- **Revisi fondasional** dari plan "Integrasi Google Sheets & Drive Otomatis": panggil
  API Google dari webhook chat diganti **antrean outbox** (webhook non-blocking), config
  nama file/12 tab bulan dari **DB per-tenant** (bukan hardcode TS), harga **write-once**
  agar koreksi manual admin di spreadsheet tidak tertimpa, dan update admin (bidan/bayar)
  memakai **baris yang sama** (anti duplikat).
- **Skema (`prisma/schema.prisma`):** model `TenantSheetsConfig` (file_base_name,
  master_spreadsheet_id, drive_folder_id, yearly_file_ids, month_tab_names[],
  template_sheet_name) + `SheetsSyncOutbox` (unique per `tenant_id+reservation_id`);
  kolom `Reservation.discount_amount`, `sheets_spreadsheet_id`, `sheets_tab_name`,
  `sheets_row_index`, `sheets_synced_at`, `sheets_sync_status`.
- **OAuth (`src/integrations/google-contacts/google-oauth.client.ts`):** tambah scope
  `spreadsheets`; scope `drive` ditunda demi least-privilege (ditambah menjelang ganti tahun).
- **Migrasi:** `prisma/migrations/20261005000000_add_sheets_sync_fondasional/migration.sql`
  (idempoten `IF NOT EXISTS`, seed config `default-tenant` dengan ID file user).
- **Verifikasi:** `prisma validate` hijau, `prisma generate` hijau, `npm run typecheck`
  hijau, `typing.test.ts` 12/12. Drift check DB live menunggu DB tersedia (catat di
  `docs/KNOWN_ISSUES.md` #228).
- **Belum dikerjakan (Fase 1–4):** resolver murni + row formatter, service Sheets,
  hook outbox + worker cron, UI Tab Sheets, dan test adversarial.

#### 2026-10-05 - Reservasi Aktif: Jendela Hari-H & Filter Bidan Bertugas

- **Akar masalah (3 lapis):** tab Reservasi Aktif menampilkan booking `confirmed`/
  `pending` dari zaman kapan pun (booking lampau berminggu-minggu tetap muncul);
  dropdown "Semua Label" berisi escalation reason (bukan label) sehingga di tab
  reservasi nyaris selalu kosong; `formatReservationItem` membuang `assigned_staff_id`/
  `assigned_staff` walau query sudah meng-`include` relasinya (kontrak berbohong).
- **Domain (`reservation-status.ts`):** `ACTIVE_TREATMENT_WINDOW_MS`,
  `activeTreatmentCutoff()`, `isTreatmentWithinActiveWindow()` (null/tanggal korup
  fail-open, lampau >2 jam gugur), `activeReservationWhere()` (builder query Prisma
  paritas), `en_route` disamakan dengan `confirmed` (via `CONFIRMED_FAMILY_STATUSES`),
  `isHoldActive` dipertahankan.
- **Backend (`conversation.service.ts`):** query `filter=reservation` pakai builder
  `activeReservationWhere()` + dukungan param `staffId` (`all|unassigned|{id}`,
  fail-closed); fallback in-memory memakai `isActiveReservation` + predikat staff.
- **Backend (`live-chat.service.ts`):** `hasUpcomingBooking`/`hasPendingBooking`/
  `hasActiveHold`/`activeConfirmedReservation`/`activePendingReservation` kini
  ter-gate jendela 2 jam; mapper meneruskan `assigned_staff_id` & `assigned_staff`.
- **Backend (`admin/livechat.subroute.ts`):** terima query `staffId` (khusus
  `filter=reservation`).
- **Frontend (`LiveChatMonitor.tsx`):** dropdown kontekstual — tab reservasi
  menampilkan filter bidan ("Semua Bidan"/"Belum Ada Bidan"/per-bidan THERAPIST
  aktif), tab lain tetap "Semua Label"; guard tanggal + staff di `filteredChats`;
  badge `👩‍⚕️ Bidan X` / `⚠️ Belum Ada Bidan`; param `staffId` diteruskan ke server.
- **Test (adversarial):** `conversation-filter.test.ts` (bentuk query + jendela +
  `staffId` pass-through), `livechat-payload-completeness.test.ts` (kontrak staff,
  confirmed lampau gugur, hari-H berjalan aktif, en_route lampau gugur, pending null
  aktif), `reservation-status-en-route.test.ts` (en_route lampau tak aktif).
- **Verifikasi:** `tsc` bersih; suite lulus; dashboard build hijau.

#### 2026-10-04 - Added: Balasan Statis Turn-0 Data-Driven (Revisi Plan — Fase 0–3)

- **Revisi fondasional** dari plan "Static Template Turn-0": pemakaian ulang
  guard/state yang ada, tanpa daftar frasa bisnis baru, tanpa `session.stage`.
- **Fase 1 (`lead-greeting-detector.ts`):** perluasan tata bahasa fungsional
  (bingkai tanya prosedural "bagaimana/gimana cara", kata aksi booking/order,
  partikel kata ganti "saya/aku", pemisah koma/titik, varian "hallo") + guard
  eksplisit `isSafeForStaticTurn0Reply` (re-use filter lokasi presisi &
  pertanyaan spesifik yang sudah ada). Filter bahaya jalan DULU.
- **Fase 2 (`greeting-template.service.ts`, BARU):** template sapaan dari
  `ClinicPolicy` topic `'greeting'` (tenant-aware), cache 5 menit + invalidasi
  via endpoint settings existing; fallback `TEMPLATES.greeting`. Interpolasi
  aman `{{greeting}}`/`{{nama}}` (default "Bunda"; DILARANG pushName mentah).
- **Fase 3 (`fast-response-gate.ts`):** filter bahaya → CTWA keyakinan tinggi
  (`effectiveScore ≥ 0.85` + anchor cocok, bukan bypass) ATAU sapaan generik →
  balasan statis; `nextState` tetap `deriveConversationState`.
- **Fase 4 DITAHAN** (butuh migrasi `reply_template` per kampanye) — Confirmation
  Gate terpisah. **Fase 5 DITUNDA** (swap kalimat merusak konten substantif).
- **Tests:** +4 suite (`turn0-safe-gate`, `greeting-template-service`,
  `v3-ctwa-greeting-fastgate`, `v3-sanitizer-cta-preservation`). Suite penuh
  **595 lolos / 0 gagal**; `npm run build` lolos.
- **Batasan jujur:** dicatat di `docs/KNOWN_ISSUES.md` #222 (cakupan % belum
  diukur, free-form phrasing sebagian masih ke LLM, Fase 4/5 tertunda).

#### 2026-10-04 - Fixed: Fondasi Keselamatan Bumil Lintas Kategori, Juri Paket Tunggal, Trimmer List-Safe, CTA Funnel & Anti Harga Ganda

- **Akar (read-only):** gerbang PREGNANT hanya `category==='MOMS'` (`get-catalog.tool.ts`)
  → bumil di kategori BOTH/kosong tetap bocor ke induksi pre-term; rekomendasi
  klinis dihitung sebelum gerbang; plumbing sesi bisa kehilangan `momStage` saat
  konteks turn sepi (`tool-pipeline.ts`); swap/agreed masih memilih nama terpanjang;
  pemotong karakter belum melindungi daftar bullet; CTA default buta audiens &
  bisa terpotong sebelum kirim; pricelist bisa dobel dengan teks harga.
- **Fase 1 (Keselamatan):** gerbang PREGNANT berlaku **lintas kategori**
  (`momStage==='PREGNANT'`), `momStage`/`gestationalWeeks` dari sesi selalu
  diteruskan. Tes: `tests/unit/v3-pregnant-both-category.test.ts`.
- **Fase 2 (Juri tunggal):** ekstrak `rankServiceByRelevance` (cart-manager) —
  dipakai jalur fuzzy DAN `resolveAffirmativeSwap` (bukan panjang nama). Jalur
  exact substring-overlap dipertahankan sengaja (anti "Induksi Massage" vs
  "Induksi Massage Fullbody") — dicatat di #221.
- **Fase 3 (Trimmer):** `findLastCompleteListItemEnd` + trigger `truncateToMaxChars`
  kini mencakup bullet (-/•/*), bukan hanya nomor titik.
- **Fase 4 (Anti harga ganda):** `pricelist-gate` skip POST_DELIVERY bila balasan
  sudah memuat total (`replyHasTotals`); permintaan eksplisit tetap dilayani.
- **Fase 5 (CTA funnel + audiens):** `buildScheduleCta` menerima `committed` &
  `audience` — belum committed → tanya minat (bukan todong jadwal); layanan ibu
  tidak ditutup "si kecil". Satu `buildCtaForSession()` dipakai di semua CTA guardrail.
- **Tests:** +3 suite. Suite penuh **588 lolos** (3 file gagal = timeout flaky
  pra-eksisting: reservation-silent-failure-audit / reservation-security-and-integrity /
  staff-auth-and-reservation). `npm run build` lolos.
- **Catatan:** jalur exact-match substring/longest & `detectAgreedTreatment`
  longest-name dipertahankan sengaja → `docs/KNOWN_ISSUES.md` #221.

#### 2026-10-04 - Added: Seed FAQ Aman (--dry-run/--only), Guardrail Radar + Koreksi #220

- **Koreksi misdiagnosis (#220):** `dist/cli/seed-faq.js` SEBENARNYA ADA di dalam
  container (ls pertama keliru jalan di HOST tanpa `dist/`). Seed memang bisa
  dijalankan via `node dist/cli/seed-faq.js`.
- **`src/cli/seed-faq.ts`:** opsi `--dry-run` (tanpa tulis DB) + `--only=<substr>`
  (update terarah 1 chunk tanpa menyentuh kurasi lain). Script npm baru:
  `seed:faq:prod`, `seed:faq:dry`. Caveat title-overwrite didokumentasikan.
- **`src/cli/guardrail-radar.ts` (baru):** merangkum event perbaikan-paksa
  guardrail (`*AMNESIA*`, `*REPROMPT*`, `*RECOVERY*`, `REPLY_CONTRACT_*`,
  `HOLISTIC_REVIEW_*`, `*SOLICITATION*`, `*_UNRESOLVED`) dari log JSON agar
  anomali terlihat lebih dulu. Script `radar:guardrail` / `radar:guardrail:dev`.
- **Tests:** +`guardrail-radar.test.ts`. Suite penuh **589 lolos / 0 gagal**;
  `npm run build` lolos.
- **Deploy:** app-only rebuild (WAHA tidak disentuh). Verifikasi seed `--dry-run`.

#### 2026-10-04 - Added: Lapis Kontrak Jawaban, Pemisahan Retrieval Induksi, Tes Parafrase, Reviewer AI Risiko & Eval Skrip (Fase 0–6)

- **Latar:** pasca audit, ditambahkan lapisan penjaga agar jawaban "nyambung"
  dengan kebutuhan customer TANPA daftar kata baru (anti-kaku) dan tanpa
  memblokir pengiriman.
- **Fase 1 — Lapis 1 kontrak jawaban (`guardrail-pipeline.ts`):** helper murni
  `replyMentionsRupiah`/`replyMentionsDay` (pakai seam `DAY_EVIDENCE_WORDS`
  existing) + `checkReplyContract(reply, ctx)` dengan `ctx` = bendera AI/status
  sesi (`priceAsked`, `priceDataAvailable`, `scheduleExpected`) — BUKAN pindai
  teks customer. Gagal → reprompt faktual existing (`REPLY_CONTRACT_PRICE_FIXED`)
  / tempel CTA state-aware (`REPLY_CONTRACT_SCHEDULE_CTA`); fail-soft.
- **Fase 2 — Pemisahan retrieval (`keyword-enrichment.service.ts`,
  `faq-corpus.ts`):** penanda aterm (induksi) tak lagi dicampur keluhan umum
  (lelah/ngilu/kaki bengkak); kata relaksasi dipindah ke rule ibu. Jawaban FAQ
  induksi tak lagi memetakan capek→Induksi Fullbody.
- **Fase 3 — Tes parafrase daftar lama (`tests/unit/legacy-wordlist-paraphrase.test.ts`):**
  mengunci perilaku `detectVisitTimeQuestion`, `hasBookingCommitSignal`,
  `isConsultativeUserText`, `isAvailabilityInquiryText`, `extractFastIntents`
  pada ragam nyata. Murni tes (kode lama tak diubah).
- **Fase 4 — Reviewer AI risiko (`guardrail-pipeline.ts`):** `isHighRiskTurn`
  (bumil+katalog / reservasi / eskalasi) + `shouldRunHolisticReview`
  (HANYA bila ada pelanggaran *unresolved*). Satu tulis-ulang terisolasi
  memakai teks pelanggaran; kosong → pakai asli.
- **Fase 5 — Eval skrip percakapan (`tests/eval/conversation-scripts.eval.test.ts`):**
  12 skenario deterministik (harga, ongkir, bumil, bundle, ambigu, addon,
  trimmer, CTA, kontrak) offline.
- **Tests:** +6 suite baru; suite penuh **588 lolos / 0 gagal**; `npm run build` lolos.
- **Catatan/batasan:** dicatat di `docs/KNOWN_ISSUES.md` #219 (reviewer AI
  terbatas, eval = lapis deterministik, kontrak harga bisa menambah 1 panggilan LLM).

#### 2026-10-04 - Fixed: Keselamatan Klinis Bumil, Presisi Cart, Trimmer Daftar, Anti-Amnesia Delivery & CTA Reprompt (Fase 1–5)

- **Akar masalah (audit read-only, terbukti `file:line`):** (1) `get-catalog.tool.ts:238` `void
  gestationalWeeks` + tak ada cabang `momStage==='PREGNANT'` → layanan induksi persalinan
  (perangsang kontraksi, label "Aterm 37+ Minggu") bisa muncul untuk bumil 20–30 minggu; (2)
  `cart-manager.ts:496` urut kandidat fuzzy by panjang nama → paket "+Mandi" menyingkirkan paket
  presisi; (3) `sanitizer.ts:655` bullet dianggap batas kalimat → daftar "nih:\n1. ..." terpotong;
  (4) template `persona.ts:353` menanyakan ulang "mau perawatan apa" setelah ongkir; (5) reprompt
  usia hanya menghapus larangan tanpa CTA → dead-end.
- **Fase 1 — Keselamatan Bumil (`get-catalog.tool.ts`, `tool-pipeline.ts`,
  `router-tool-routing.layer.ts`):** tambah `momStage`/`gestationalWeeks` ke `CatalogSessionContext`
  + teruskan dari `session.momProfile`; ambil efektif `input ?? sesi`. Gerbang deterministik PREGNANT:
  induksi dilarang <37 minggu, perineum <34 minggu, kecuali customer EKSPLISIT minta
  (`specificTreatmentName` semantic). Bumil umum → Pregnant Massage #1. Enum skema +BREASTFEEDING.
- **Fase 2 — Presisi Cart (`cart-manager.ts`):** ganti greedy panjang → `rankFuzzyByRelevance`
  (hit-count → rasio non-generik → penalti token ekstra → panjang tie-break). Reservasi slot add-on,
  dedup famili kecuali bundle-vs-komponen, simpan PRIMARY terbaik per-scope.
- **Fase 3 — Trimmer (`sanitizer.ts`):** bullet sesudah ":" bukan batas kalimat + perluas potong
  hingga akhir senarai (anti-amputasi daftar opsi), prosa biasa tetap 3 kalimat.
- **Fase 4 — Delivery anti-amnesia (`guardrail-pipeline.ts`):** bila `calculate_delivery` sukses +
  sesi punya konteks layanan, kalimat "mau perawatan apa" DITUKAR deterministik dengan CTA
  state-aware (`buildScheduleCta`).
- **Fase 5 — Kontinuitas reprompt (`guardrail-pipeline.ts`):** `ensureRepromptClosingCta` menempel
  CTA penutup bila balasan pasca-reprompt (usia/jam/shareloc) buntu tanpa pertanyaan.
- **Tests:** +5 suite (multi-frasa adversarial): `v3-pregnant-catalog-priority`,
  `v3-cart-fuzzy-ranking`, `v3-sanitizer-list-preservation`, `delivery-treatment-awareness`,
  `age-reprompt-cta`. Suite penuh **583 lolos / 0 gagal**; `npm run build` lolos.
- **Catatan:** ambang klinis (37/34) & ID katalog masih konstanta kode (tech debt SaaS) → dicatat
  di `docs/KNOWN_ISSUES.md` #218 (Confirmation Gate).

#### 2026-10-04 - Changed: Unifikasi Jalur OTW + Capture GPS Maksimal + Fallback Titik Berangkat (Fase 3–4)

- **Akar masalah (terbukti `file:line`):** ada DUA pengirim OTW — `handleStartNavigation`
  (`StaffToday.tsx:1599`) dan `handleSendOtw` (`:1439`, tanpa guard `otwSentAt`) — dipanggil dari
  kartu (`:3146`) & drawer (`:3340`). Saat POST masih in-flight / beda tombol, `otwSentAt` belum
  ter-set lokal → pesan OTW **terkirim dua kali** ke customer.
- **Changed — `StaffToday.tsx`:** SATU jalur kirim OTW via `handleUnifiedDepart` +
  `confirmOtwDepart`; `handleSendOtw`/`handleStartNavigation` dihapus. Alur: klik → rekam GPS
  (cache/balapan) → **modal konfirmasi** (draf DB-driven) → tombol modal membuka Google Maps
  SINKRON (anti pop-up block) lalu POST OTW. `sendingOtwId` mengunci semua tombol; guard
  `otwSentAt` dicek ulang tepat sebelum POST. Sudah OTW → hanya buka ulang peta (tanpa kirim).
- **Added — `components/staff/OtwConfirmModal.tsx`:** modal ringan menampilkan status titik awal
  (📍 terekam ±Xm / ⚠️ belum) + tombol "Coba rekam ulang" + pratinjau pesan. Presentational murni.
- **Added — fallback titik berangkat (`src/routes/staff/today.subroute.ts`):** bila GPS null,
  backend memakai rumah pasien yang baru diselesaikan Bidan ini (`status=completed`,
  `booking_date` sebelumnya) → trip CS tetap terisi + ETA. `staff-trip-tracking.service.ts`
  menambah field `originSource` (`gps`/`prev_patient`/`unknown`) pada `TripRecord` (in-memory,
  tanpa migrasi); diteruskan `reservations.subroute.ts:GET /dispatch/trip` + badge estimasi di
  `LiveChatDispatchWidget.tsx`.
- **Tests:** `staff-trip-tracking.test.ts` (+originSource), `depart-gps-cache.test.ts`,
  `dispatch-map-projection.test.ts`, `otw-depart-endpoint.test.ts`, `staff-trip-dispatch.test.ts`
  → 53/53 hijau. Build root + dashboard lolos.
- **Catatan:** batasan sisa (izin browser ditolak permanen, PWA beku di background, fallback klinik
  belum ada) dicatat di `docs/KNOWN_ISSUES.md` #217.

#### 2026-10-04 - Added: Silent Depart-Capture GPS — Titik Awal & ETA Bidan saat Klik Navigasi (Fase 1–2)

- **Akar masalah (terbukti `file:line`):** `handleStartNavigation` (`StaffToday.tsx:1564-1596`)
  membuka Google Maps DULUAN (sinkron), baru `getCurrentDeviceLocation(10000)` dengan
  `maximumAge: 0` (`geoUtils.ts:237`). Prompt izin lokasi tertinggal di tab background (Bidan
  sudah dilempar ke GMaps) → time-out 10 dtk → `departLat/Lng` null. Backend hanya mencatat
  trip bila koordinat ada (`today.subroute.ts:496`) → titik awal & ETA Bidan hilang di peta CS
  (SLA: Bidan OTW tanpa bisa diverifikasi posisinya).
- **Added — `packages/admin-dashboard/src/utils/geoUtils.ts`:** helper Silent Depart-Capture —
  cache GPS pasif (`startDepartGpsWarmup`/`stopDepartGpsWarmup`) + `getDepartPositionFast()`:
  pakai cache segar (≤60 dtk, 0 dtk) atau balapan one-shot ≤2 dtk; akurasi >100 m / izin ditolak
  / time-out → `null` (fail-open, tidak throw). Konstanta `DEPART_GPS_*`.
- **Changed — `StaffToday.tsx`:** urutan baru — kunci posisi keberangkatan (cache / balapan 2 dtk)
  → buka Google Maps (masih dalam jendela user-activation, anti pop-up block) → hitung ETA
  best-effort → kirim OTW menyertakan `accuracy`. Pre-warm hanya aktif saat ada tugas dalam
  jendela keberangkatan (`useMemo` + `useEffect`), dilepas saat tak ada/unmount (privasi).
  Perilaku "mode intip" (di luar jendela/sudah OTW) & seluruh teks toast tidak berubah.
- **Tests:** `tests/unit/depart-gps-cache.test.ts` (8 kasus adversarial: cache segar tanpa
  one-shot, fallback basi + timeout 2000, denied/timeout → null, akurasi buruk ditolak, warmup
  idempoten, tanpa geolocation). `vitest` 23/23 hijau (termasuk regresi `dispatch-map-projection`).
- **Catatan:** Fase 3 (peringatan jadwal berantai/cascade) belum dikerjakan. Batasan OS
  membekukan PWA saat pindah ke GMaps (tidak ada ping live selama berkendara) tetap berlaku.

#### 2026-10-04 - Fixed: Foto Chat Terapis — Kompresi Klien Instan, Hapus Batas 8 MB, Timeout 45s

- **Akar masalah (terbukti `file:line`):** composer chat terapis (`StaffToday.tsx`) dan admin
  (`LiveChatMonitor.tsx`) mengirim **Base64 foto mentah** (`fileToDataUrl` full-res) → payload
  ~8–11 MB; validasi kaku `file.size > 8 * 1024 * 1024` menolak foto kamera 50–108MP; POST
  memakai timeout default 15s (`api.ts:289`) → abort di 4G jalanan. Backend `bodyLimit 12 MB`
  nyaris tersentuh.
- **Fixed** `packages/admin-dashboard/src/utils/imageCompressor.ts`: helper terpusat baru
  `prepareChatImage()` — validasi → downscale Canvas JPEG 1280px/q0.75 (≈120–250KB) dalam satu
  langkah, dipakai bersama kedua composer (single source of truth, anti-case-by-case).
  "Attempt-first" untuk HEIC (Safari iOS native) dengan pesan arah jelas bila browser gagal decode.
- **Fixed** `StaffToday.tsx` & `LiveChatMonitor.tsx`: kompres saat pilih foto, buang batas 8 MB
  (guard aman 25 MB), hapus helper `fileToDataUrl`/`makeThumbnail` mati, lindungi `revokeObjectURL`
  hanya untuk blob URL, dan set `timeoutMs: 45000` pada balasan bergambar. Kamera-only
  (`capture="environment"`) dipertahankan.
- **Catatan:** HEIC dari galeri non-Safari masih bisa gagal decode (batas browser, bukan kode) —
  lihat `docs/KNOWN_ISSUES.md` #215.

#### 2026-10-04 - Fixed: Sinkronisasi Penugasan Terapis Lintas Lapisan (API → Form → Detail → List)

- **Akar masalah (multi-layer):**
  - **Kontrak API:** `PATCH /api/admin/reservation/:id` hanya membaca `assignedStaffId`
    (camelCase); `assigned_staff_id` (snake_case) dari endpoint tetangga `/assign-staff`
    diabaikan senyap. Fallback in-memory tidak menyertakan objek relasi `assigned_staff`.
  - **Form lifecycle:** efek hidrasi `CreateReservationModal` ter-run ulang saat katalog
    layanan live tiba → menimpa `setAssignedStaffId` yang sudah diedit admin (race).
    Tombol Force pada dialog konflik SELALU `POST` create → reservasi duplikat saat edit.
  - **Rantai props:** `ReservationDetailModal` mengoper `reservation` basi (bukan
    `displayReservation`) & `onSuccess={() => {}}` membuang payload update. Dropdown
    penugasan tak reaktif hingga refetch parent.
  - **Tampilan:** resolusi nama terapis single-layer (`assigned_staff.name`) di 7+ situs →
    "Belum ditugaskan" palsu saat join parsial; drift kontrak `assigned_staff_name` /
    `assignedStaffName`.
- **Changed — Backend (`src/routes/admin/reservations.subroute.ts`):**
  - Dual-casing generik pada PATCH full-edit (camel ∪ snake untuk `treatment_*`,
    `booking_date`, `payment_method`, `customer_*`, dst.); precedence camelCase bila keduanya dikirim.
  - Validasi FK staff tenant-scoped di PATCH full-edit (paritas `/assign-staff`) → 400
    bila `assigned_staff_id` tidak valid.
  - Paritas relasi memory: list & single GET melampirkan `assigned_staff` via peta staff
    tenant (tanpa hardcode nama).
  - `PATCH /api/admin/reservation-series/:id/session/:reservationId` dual-casing +
    pemetaan error `STAFF_COLLISION` → HTTP 409.
- **Changed — Series service (`src/services/reservation-series.service.ts`):**
  `updateSession` kini memeriksa bentrok staf (paritas jalur utama) sebelum update.
- **Changed — Frontend:**
  - `CreateReservationModal.tsx`: efek hidrasi dipecah — form utama sekali, remap harga
    katalog tanpa menimpa staff; `buildEditPayload` SSoT; `handleForceCreate` branch
    edit→PATCH `force:true` vs create→POST; `enrichResWithFormState` menyertakan
    `assigned_staff_id` + relasi staff dari `effectiveStaffList`.
  - `ReservationDetailModal.tsx`: oper `displayReservation` (terhidrasi), `onSuccess`
    menerapkan payload + `setActiveRes`; optimistic update pada `handleStaffChange`.
  - **Added** `packages/admin-dashboard/src/utils/resolveStaffName.ts` — resolver berlapis
    (relasi → FK lookup → flat name) dipakai di Reservations (tabel+kalender),
    LiveChatMonitor, CustomerDatabase (reservasi+series), CreateReservationModal,
    WeekScheduleGrid, DayScheduleGrid, QuickHoldModal, FinancialAnalytics.
- **Test:** `tests/unit/reservation-staff-assignment-sync.test.ts` (6 kasus adversarial:
  snake/camel/precedence, staff invalid → 400, unassign null, dual-casing `booking_date`) +
  `reservation-series.test.ts` kasus `updateSession` STAFF_COLLISION. Full suite: 577 passed.

#### 2026-10-04 - Fixed: Resolusi NEXT_TREATMENT (PENDING→QUEUED), Grace Auto-Cancel, Kuota 40/hari, & Filter Serius MQL

- **Akar masalah (multi-layer):** `createNextTreatmentFollowUps` (regresi commit `b708c2fc`)
  mengembalikan antrean repeat-order ke `status: 'PENDING'`, lalu worker `processDueFollowUps`
  membunuh PENDING begitu `scheduled_at < now` (menit ke-1 setelah 09:00 WIB) **tanpa**
  `cancel_reason`. Di live terbukti 333 NEXT_TREATMENT tertahan PENDING (masa depan) dan
  8 antrean (Bunda Gobii dkk) ter-cancel 09:01:36 WIB dengan alasan NULL.
- **Fixed** `src/services/follow-up.service.ts`:
  - Pembuatan `NEXT_TREATMENT` kembali `status: 'QUEUED'` (langsung masuk antrean kirim,
    konsisten dgn `NO_PURCHASE`) — gerbang approval admin per-baris dihapus sesuai keputusan pemilik.
  - Worker auto-cancel PENDING kini memakai **grace period akhir-hari WIB**
    (`scheduled_at < awal hari ini WIB`), bukan `< now`, dan menyematkan
    `cancel_reason: CANCEL_REASON.EXPIRED_PENDING` (anti-regresi "mati menit ke-1" & alasan NULL).
  - **Serious-Only Gate** (state-based): `NO_PURCHASE` stage 3 (pengingat hari ke-14) HANYA
    dikirim ke kontak `is_mql || is_legacy_source`; sisanya `SKIPPED` dgn alasan kanonis
    `NON_SERIOUS_STAGE3`. Jalur admin `sendNow` sengaja tidak digerbangi (override manual).
  - Kuota default harian `FOLLOWUP_MAX_PER_DAY` 25 → **40** (penyebaran jadwal & slot WINBACK).
- **Added** konstanta `CANCEL_REASON.EXPIRED_PENDING` & `CANCEL_REASON.NON_SERIOUS_STAGE3`.
- **Database (live):** enum `FollowUpType` ditambah nilai `WINBACK_60D` (fix error `22P02`).
- **Data healing (live):** promosi 333 NEXT_TREATMENT PENDING→QUEUED (tenant-scoped) dan
  restore 8 antrean ter-cancel hari ini, lalu dirapikan ke slot jam kerja via
  `POST /api/admin/follow-ups/reschedule-overdue` (`maxPerDay=40`).
- **Catatan (tech debt):** `FOLLOWUP_MAX_PER_DAY` = **sebaran jadwal**, BUKAN cap kirim keras.
  Belum ada penghitung (counter) harian di jalur `processDueFollowUps`; masih setting global
  `.env` (belum per-tenant). Dicatat di `docs/KNOWN_ISSUES.md` #214.
- **Test:** `tests/unit/follow-up-engine.test.ts` (27 kasus adversarial: NEXT_TREATMENT QUEUED,
  grace akhir-hari + alasan kanonis, serious-only gate non-MQL skip vs MQL kirim, stempel baru).

#### 2026-10-04 - Fixed: Radar OTW Live Chat & Tab "Treatment Hari Ini" Hilang saat Reservasi `en_route`

- **Akar masalah (multi-layer):** Tombol OTW Bidan memindahkan status reservasi DB
  `confirmed` → `en_route` (`src/routes/staff/today.subroute.ts`), namun:
  - `src/services/live-chat.service.ts` (`serialize`) masih membandingkan literal
    `status === 'confirmed'` untuk `hasUpcomingBooking` & `activeConfirmedReservation`.
    Reservasi `en_route` langsung tersingkir → payload LS `activeConfirmedReservation`
    `null` → `dispatchReservationId` di `LiveChatMonitor` ikut `null` → widget Radar
    OTW & peta perjalanan CS hilang total (bukan mode Standby).
  - `packages/admin-dashboard/src/pages/tenant/TodayTreatments.tsx` mengecek literal
    `status === 'otw'` (tab, count, badge kartu) padahal backend hanya memancarkan
    `en_route` → tab OTW selalu `(0)`, badge & tombol aksi tidak sinkron.
- **Perbaikan fondasional (kontrak domain, bukan tambalan literal):**
  - **Changed** `src/services/live-chat.service.ts` — `hasUpcomingBooking` &
    `activeConfirmed` kini memakai `CONFIRMED_FAMILY_STATUSES` (`['confirmed','en_route']`)
    dari SSoT `src/domain/reservation-status.ts`. `formatReservationItem` tetap
    mempertahankan `status` asli + `otw_sent_at` + `arrived_at`.
  - **Added** `packages/admin-dashboard/src/utils/reservationStatus.ts` — helper
    terpusat (`isEnRouteStatus`, `isConfirmedFamilyStatus`, `normalizeReservationStatus`)
    guna mencegah drift literal `otw` vs `en_route` di UI.
  - **Changed** `TodayTreatments.tsx` — filter tab OTW, `otwCount`, dan deteksi kartu
    `isOtw` memakai `isEnRouteStatus()` (null-safe, case-insensitive, termasuk alias
    `on_the_way`/`otw`).
  - **Changed** `packages/admin-dashboard/src/components/maps/FleetMapModal.tsx` —
    `bucketOf` memetakan alias `otw` ke bucket `en_route` (defensif).
- **Catatan:** Edit klaim rencana awal pada `LiveChatMonitor.tsx` (`:3227`) sudah benar
  di kode (sudah mendukung `en_route`) sehingga tidak diubah — root cause riil murni di
  backend `serialize`. `dispatchReservationId` sudah berbasis `otw_sent_at` sehingga
  pulih otomatis begitu payload chat kembali terisi; kasus OTW tanpa GPS (lat/lng null)
  ditangani widget sebagai "OTW tanpa telemetri", bukan hilang.
- **Test:** `tests/unit/live-chat-enroute-status.test.ts` (17 kasus adversarial:
  en_route aktif, OTW tanpa GPS, completed/cancelled/rejected negatif, pending vs
  hold aktif/kedaluwarsa, data reservasi kosong/null, case-sensitivity, helper UI).

#### 2026-10-04 - CTWA Greeting Catchers: Atribusi Multi-Template + Typing Similarity (Fuzzy Priority 3)

- **Akar masalah:** iklan Click-to-WhatsApp (CTWA) yang masuk ke WAHA dapat kehilangan
  metadata referral (`ctwa_clid`) di jalan; teks tombol iklan yang diubah (typo/slang
  WhatsApp) juga tidak terasosiasi ke kampanye → traffic tercatat organik
  (rujuk `KNOWN_ISSUES` #159 & #170).
- **Added — Data layer:** model `CtwaCampaignCatcher` (`prisma/schema.prisma`) +
  migrasi aman non-blocking `prisma/migrations/20261004000000_add_ctwa_campaign_catchers/`
  (tabel `ctwa_campaign_catchers`, tenant-scoped, `IF NOT EXISTS`). Data kampanye,
  multi-template sapaan, kata kunci jangkar, dan ambang sensitivitas 100% dari DB per-tenant
  (tanpa hardcode).
- **Added — Logic layer:** `src/services/ctwa-text-catcher.service.ts` — engine
  pencocokan berbasis DB: normalisasi generik, kemiripan gabungan (0.6×bigram-Dice +
  0.4×token-Jaccard), guard kata kunci jangkar (berbasis frasa/token, bukan substring),
  kredit anchor, cache per-tenant 5 menit + invalidasi, fallback in-memory saat DB offline.
  **Tanpa kamus slang hardcode** (anti-hafalan); toleransi typo/slang dari algoritma.
- **Added — Util:** `src/utils/similarity.ts` diperluas `normalizeForMatch`, `tokenJaccard`,
  `combinedSimilarity` (reuse, bukan modul duplikat).
- **Changed — Ingestion (`src/services/ad-attribution.service.ts`):** **Priority 3**
  CTWA Greeting Catcher setelah P1 native `ctwa_clid` & P2 `Promo[xx]`. Guard berbasis
  **STATE** (customer baru / belum ber-atribusi / idle >24 jam via `lastCustomerMessageAt`),
  bukan pencocokan teks. Menulis `AdClick` `utmMedium='ctwa_fuzzy'`, `utmCampaign=<kampanye>`.
  Teks asli TIDAK dimutilasi. CAPI Contact memakai guard debounce 10s/cooldown 24h existing
  + `customData.fuzzyScore/fuzzyCampaign`.
- **Changed — Caller wiring:** `src/routes/webhook.route.ts` & `src/routes/waba-webhook.route.ts`
  meneruskan `lastCustomerMessageAt` dari state conversation (WABA: conversation dibuat
  lebih awal agar state idle valid).
- **Changed — Analytics (`meta-performance-analytics.service.ts`):** kanal ketiga
  **`CTWA_FUZZY`** (sebelumnya fuzzy jatuh keliru ke `PROMO_CTA`).
- **Added — Admin API (`src/routes/admin/ctwa-catchers.subroute.ts`):** CRUD tenant-scoped
  + dry-run `POST /test` (read-only). Didaftarkan di `admin.route.ts`; CUD meng-invalidate cache.
- **Added — Dashboard:** fungsi API di `packages/admin-dashboard/src/services/api.ts` +
  tab ke-3 **`CtwaCatchersTab.tsx`** (nama, platform, chips template/anchor, slider 50–95%,
  simulator interaktif) di `MetaClickCatcher.tsx`. Tanpa page/rute baru (anti-bloat).
  Konfirmasi hapus via `useUiFeedback` (bukan `window.confirm`).
- **Test:** `similarity-ctwa-ext` (13), `ctwa-text-catcher` (17), `ad-attribution-ctwa-catch` (7),
  `admin-ctwa-catchers` (10). Regresi terdampak (105 test: ad-attribution*, webhook*, meta-*)
  hijau. `npm run build` (tsc) bersih, `prisma validate` valid, dashboard build hijau.
  Full suite: 4737 hijau; 11 kegagalan adalah flake kontensi paralel (timeout) yang
  seluruhnya lolos saat dijalankan terisolasi (5 file, 139 test) — bukan regresi.

#### 2026-10-03 - Pricelist Landing Page Dinamis (Data-Driven, Tenant-Aware & Server-Side Hydration)

- **Akar masalah:** `src/landing/public/pricelist.html` menyimpan nomor WhatsApp
  (`const PHONE`) dan seluruh katalog/tarif (`const SECTIONS`, 39 layanan) sebagai
  hardcode statis. Admin yang mengubah tarif/layanan via `POST/PUT /api/admin/services`
  tidak tersinkron ke landing page; nomor WA & brand terkunci 1 klinik.
- **Solusi fondasional (Single Source of Truth):**
  - **Added** `src/services/pricelist.service.ts` — transformer data-driven:
    `getPricelistPayload(tenantId)` menarik katalog aktif dari
    `treatmentCatalogService.getAllServices(true, tenantId)`, brand dari
    `getBrandIdentityAsync`, dan nomor WA dari `Tenant.whatsapp_number`
    (fallback LandingPage → env). Mengelompokkan per kategori (BABY/KIDS/MOMS/
    BUNDLE/ADD_ON/BOTH), **merge varian usia** (nama identik + prefix-age-suffix
    dengan guard label-unik, mis. Pijat Ceria 0–6 & 7–24 bulan), dan membersihkan
    prefix nama secara **generik** (turunan `brand.businessName` + kata kategori,
    bukan daftar string hafalan). Tanpa data bisnis/nama/tarif hardcoded.
  - **Changed** `src/routes/landing.route.ts` — `GET /pricelist` kini *server-side
    hydration*: template dibaca sekali (cache), payload katalog terbaru disuntik ke
    `<head>` sebagai `<script id="pricelist-data" type="application/json">` (escape
    `\u003c` cegah breakout XSS `</script>`), + judul brand dinamis. Ditambah
    endpoint publik **`GET /api/pricelist`** (`?slug=`, rate limit 60/menit/IP)
    mengembalikan `{ success, data }` tenant-aware.
  - **Changed** `src/landing/public/pricelist.html` — hapus `PHONE`/`SECTIONS`
    hardcode; baca payload terinjeksi, update wordmark/tagline/footer/bot name
    dinamis, dan *fallback* graceful `fetch('/api/pricelist')` bila dibuka statis.
    Fitur Opsi C (slide-up drawer, format harga, template WA kontekstual) tetap utuh.
- **Keamanan & Ketahanan:** nomor WA tidak lagi terkunci ke `6281390541340`;
  multi-tenant terisolasi (tenant tanpa seed → katalog kosong, tanpa bocor default);
  DB offline tetap menyajikan katalog in-memory tanpa 500.
- **Test:** `tests/integration/pricelist-dynamic.test.ts` (12 kasus: transformer unit,
  hidrasi HTML, API JSON, isolasi multi-tenant, adversarial XSS `</script>`, live
  mutability harga, regresi `/go` + redirect + `/health`). Regresi landing suite
  (37 test) & full suite (`4685 passed`) hijau; `npm run build` (tsc) bersih dan
  `dist/landing/public/pricelist.html` ter-update.

#### 2026-10-03 - Landing Page Pricelist Homecare: Implementasi Opsi C (Contextual Slide-Up Drawer)

- **UX & Flow Chatbot (Opsi C):** Mengimplementasikan alur interaktif berbasis konteks in-chat
  pada halaman pricelist `src/landing/public/pricelist.html` dan `pricelist-baru.html`:
  - Default state: Bottom bar tersembunyi 100%, memberikan area pandang leluasa tanpa elemen mengambang
    yang menutupi katalog saat scrolling di layar mobile.
  - Interactive selection: Mengetuk baris layanan mengaktifkan highlight visual lembut dan memicu
    animasi slide-up drawer kontekstual (`#ctaDrawer.active`).
  - Drawer detail: Menampilkan kategori, target sasaran/usia, nama layanan, tarif promo (dengan harga coret),
    durasi menit, tombol batal (`✕`), serta tombol CTA WhatsApp *"Lanjut Chat"*.
  - Template pesan WA kontekstual: Otomatis menyusun pesan reservasi spesifik:
    `Halo Bidan Yusi, saya mau ambil treatment *[Nama Layanan]* ([Sasaran], [Durasi] menit, [TarifPromo]) yaa. Boleh dibantu info jadwal kosong terdekat untuk homecare ke rumah? Terima kasih 🙏😊`
    yang langsung menyambung percakapan bot pasca-pengecekan ongkir.
  - Kartu konsultasi inline: Menambahkan kartu konsultasi ramah di atas footer bagi pelanggan yang membutuhkan
    rekomendasi tanpa memilih baris tertentu.
- **Routing & Servis:** Mendaftarkan endpoint publik `GET /pricelist` di `src/routes/landing.route.ts` beserta
  redirect alias `/pricelist.html` & `/pricelist-baru.html` dan menambahkan `pricelist` ke `RESERVED_SLUGS`.
- **Verifikasi & Test:** Menambahkan test case #11 di `tests/integration/landing-serving.test.ts` (11 test passing),
  `npx tsc --noEmit` bersih tanpa error.

#### 2026-10-03 - WINBACK_60D: re-engagement pelanggan dormant MQL/legacy (>60 hari)


- **Fitur baru:** antrean `WINBACK_60D` untuk menyapa kembali pelanggan MQL/legacy yang
  sudah >60 hari tidak berinteraksi, dengan 3 varian template rolling, auto-lost grace 7
  hari, dan pacing menyisip ke kuota harian global (tanpa kuota khusus).
- **Skema (migrasi aman):** `FollowUpType += WINBACK_60D` (append-only, non-blocking) —
  `prisma/schema.prisma:355-361` + `prisma/migrations/20261003000000_add_winback_60d_type/migration.sql`
  (satu statement `ALTER TYPE ... ADD VALUE IF NOT EXISTS`).
- **Template engine (`src/config/followup-templates.ts`):** tipe `WINBACK_60D` + 3 varian
  ringkas (2–3 kalimat, kata ganti "Bidan kami", maks 2× "Bunda", frasa "sudah lama" tanpa
  angka durasi). Sapaan `{name}`/`{babyName}` disanitasi lewat engine existing.
- **Eksekutor (`src/services/follow-up.service.ts`):** cabang `WINBACK_60D` di
  `executeFollowUp` (cegah fallback ke `NO_PURCHASE_1`); prioritas `WINBACK_60D = 3`
  (setelah NEXT_TREATMENT & NO_PURCHASE).
- **Generator antrean (`enqueueDormantWinbackFollowUps`, dipanggil dari
  `cron.service.ts` `runMorningJobs`):** kandidat AND = status `active`, bukan
  sandbox/internal/admin-held/bypass/dummy (seam `buildNonBypassCustomerWhere` +
  `isDummyOrTestContact`), `is_mql OR is_legacy_source`, dormant `last_message_at <= now-60h`,
  **antrean kosong** (tidak ada FollowUp PENDING/QUEUED tipe apa pun — guard anti-tumpang-tindih
  dengan rangkaian NEXT_TREATMENT), tanpa reservasi depan (`booking_date >= now` non-cancelled),
  dan belum ada WINBACK_60D non-cancelled dalam 60 hari. Status awal `QUEUED`, stage 1,
  jadwal 09:30–16:00 WIB disisipkan ke `FOLLOWUP_MAX_PER_DAY`.
- **Auto-lost 7 hari:** `checkAndSetLostCustomers` diperluas — WINBACK_60D SENT >7 hari tanpa
  respons inbound (`last_customer_message_at`) maupun reservasi baru → `customer.status='lost'`.
  Jalur NEXT_TREATMENT (grace 3 hari) tidak diubah.
- **Env baru (`.env.example`):** `WINBACK_DORMANT_DAYS=60`, `WINBACK_ENQUEUE_LIMIT=10`,
  `WINBACK_LOST_GRACE_DAYS=7`.
- **Dashboard (`packages/admin-dashboard`):** tab kategori "Re-engagement" + entri `TYPE_CONFIG`,
  badge amber, filter tipe, dan stage terkunci 1 di modal edit. Tanpa page/rute baru.
- **Test:** `tests/unit/winback-60d.test.ts` (9 kasus: 3 varian + fallback nama, bentuk query
  kandidat, filter dummy, dan auto-lost inbound/reservasi). Regresi suite follow-up: 76 test hijau.
  Verifikasi: `tsc` bersih, dashboard build hijau.
- **Catatan:** WABA sengaja tidak disertakan (tenant tidak memakai provider WABA).

#### 2026-10-03 - Fix duplikasi Meta CAPI Queue & status 'Repeat Order' palsu untuk pasien baru

- **Akar (multi-layer):**
  1. `followUpService.onReservationCreated` memutasi `Reservation.is_repeat_order = true`
     setiap kali pasien baru (yang punya follow-up `NO_PURCHASE` aktif) melakukan booking
     pertama → transaksi #1 salah ditandai repeat di DB.
  2. `GET /api/admin/capi-queue` memprioritaskan flag DB korup di atas ordinal transaksi.
  3. `sentMap` moderasi Lead mengiterasi log `created_at DESC` tanpa cek `has()` → log
     TERBARU tertimpa log TERTUA, sehingga aksi reject/outlier hilang dari tampilan.
  4. Lead tidak dide-duplikasi terhadap Purchase → customer closing tampil 2x (Lead + Purchase).
- **Fixed:**
  - `src/services/follow-up.service.ts`: hapus mutasi `is_repeat_order`; method HANYA
    membatalkan follow-up aktif (`CANCELLED` / `RESERVATION_CREATED`).
  - `src/routes/admin/reservations.subroute.ts`: otoritas `isRepeatOrder = orderNumber > 1`;
    ordinal diselaraskan ke kanonis `confirmed/en_route/completed`; `sentMap` newest-wins;
    query Lead (unsent & riwayat) mengecualikan customer yang sudah punya reservasi aktif
    (`reservations: { none: {...} }`) — deduplikasi Lead vs Purchase berbasis state DB.
  - `packages/admin-dashboard/.../MetaCapiQueue.tsx`: filter Tipe Event (Semua / Purchase / Lead).
- **Data healing live (default-tenant):** normalisasi deterministik `is_repeat_order = (seq > 1)`
  atas riwayat `confirmed/en_route/completed`. `UPDATE 142` (64 first-order salah `true`
  + 78 repeat salah `false`), backup CSV 142 baris, verifikasi ulang: 0 sisa salah dua arah.
- **Test:** 2 file baru (`follow-up-lead-repeat`, `capi-queue-attribution`, 8 test) + koreksi
  2 test lama yang mengunci perilaku bug (`follow-up-schedule`, judul `follow-up-engine`).
  Verifikasi: `tsc` bersih, dashboard build hijau, suite penuh **4.672 hijau** (28 skip).
- **OPEN:** audit log `Bunda Lady` (`8cb25bf5-…`) tidak memuat `MQL_LEAD_EVENT_REJECTED`
  (hanya 3× `SENT`) → tidak bisa tampil `ignored_outlier`; menunggu keputusan reject manual
  (lihat `docs/KNOWN_ISSUES.md` #211). Deploy fix ke server belum dilakukan (working tree
  memuat fitur WINBACK_60D/landing yang belum di-commit).

#### 2026-10-03 - Copilot SOP: pencarian kalimat-alami + seed prosedural + rekonsiliasi MANUAL_BOOK

- **Akar:** `lookup_catalog_and_policy` memakai `contains` kalimat utuh → pertanyaan bahasa alami
  selalu 0 baris, padahal data SOP ada (45 chunk + 9 policy + 39 layanan). Bukan data hilang,
  bukan salah Hermes — murni recall pencarian.
- **Fixed — tokenisasi generik (`copilot-tools.ts`):** `extractSearchTokens` (token huruf ≥4,
  unik, maks 8 — tanpa daftar kata hafalan) + `buildTextSearchOr` (frasa utuh + tiap token,
  per field) untuk ClinicService/ClinicPolicy/KnowledgeChunk.
- **Seed prosedural v1.1:** 5 KnowledgeChunk baru (status+transisi, same-day, manual/hold/bayar,
  assignment/GPS/reschedule/series, navigasi tabel/kalender). Idempoten berdasar judul.
- **MANUAL_BOOK 7-butir direkonsiliasi** ke v1.1 (status bayar DB, GCal mock, series+cancelled,
  pending qualified, demam 37.8°C, vaksin 48–72 jam, diagram legal, contoh fiktif) + banner
  pendamping non-seed; v1.1 + DB tetap kanonis (KNOWN_ISSUES #210).
- **Test:** 10 kasus baru (tokenisasi + 3 parafrase adversarial). Verifikasi: 4.655 test hijau
  (28 skip), `tsc` bersih.

#### 2026-10-03 - Manual Book Operasional Admin & Manajemen Reservasi (`docs/MANUAL_BOOK_ADMIN_RESERVASI.md`)

- **Dokumentasi resmi operasional & AI ingestion:** penyusunan manual book dwifungsi (admin CS & Hermes AI Copilot) untuk manajemen reservasi.
- **Cakupan SOP:** siklus 7 status reservasi (`pending`, `hold`, `confirmed`, `en_route`, `completed`, `cancelled`, `rejected`), guard buffer 20 menit antar-slot, buffer 5 menit notifikasi penugasan terapis, pre-visit brief Telegram H-30 menit, SOP same-day booking, verifikasi alamat/GPS watermark foto rumah, dan format chunk intent-action Hermes Copilot.
- **Koreksi status (Opsi A, KNOWN_ISSUES #210):** dokumen ini dinyatakan **SUPERSEDED** — mengandung 7 regresi faktual vs `SOP_ADMIN_RESERVASI.md` v1.1 (sumber kebenaran tunggal). Dilarang jadi acuan operasional/seed/prompt sebelum diperbaiki.

#### 2026-10-03 - AI Clinic Copilot 2.0 (single-tenant owner): gerbang tenant + tool penjelas + SSE (ADR-001)

- **Keputusan ADR-001:** fitur Copilot 2.0 KHUSUS tenant owner (`default-tenant`); tenant lain
  deprecated. Gerbang deterministik fail-closed di 3 lapis: route 403, guard service, UI
  sembunyikan. Query tool TETAP tenant-scoped (anti-IDOR) — single-tenant bukan alasan melepas filter.
- **Fase 1 — gerbang single-tenant:** `src/config/copilot-tenant.ts`
  (`parseCopilotAllowlist`/`isCopilotTenantAllowed`, wildcard `*` eksplisit, default owner-only),
  dipasang di `copilot.subroute.ts` (`/chat` + `/stream`) & `copilot.service.ts`; UI
  `AdminCopilotPanel` + tombol `Layout` via `user.copilotEnabled` (`/api/admin/auth/me`).
  Env baru `COPILOT_ALLOWED_TENANT_IDS`.
- **Fase 2 — Pilar 3 Explainability:** tool `explain_conversation_state` (+`buildConversationExplanation`)
  — status bot/CS diturunkan dari kolom RIIL `Conversation` (`is_human_handling`, `escalation_reason`,
  `current_state`, `session_data`) + 5 pesan terakhir; HP dimask (`maskPhoneNumber`), UUID dibuang,
  sandbox/dummy disaring. Plan awal menyebut kolom fiktif `metadata/medicalAlert/botInterruptedAt`
  → DIKOREKSI ke skema nyata (verifikasi `prisma/schema.prisma:172-212`).
- **Fase 2 — seed SOP owner:** `src/scripts/seed-copilot-sop-owner.ts` idempoten/non-destruktif
  (ClinicPolicy: `post_vaccine_rules` 48-72 jam, `fever_contraindication` 37.8°C,
  `reservation_status_rules`; KnowledgeChunk audit jadwal & stalled inquiry; `styleTone` di
  `Tenant.settings`). Angka bisnis dari DB, bukan hardcode TS. DP/reschedule SENGAJA tidak di-seed
  (belum ada angka resmi → dilarang mengarang; plan awal menulis 37.5°C, dikoreksi ke 37.8°C SOP v1.1).
- **Fase 3 — persona DB-driven:** gaya copilot disimpan di `Tenant.settings.copilot.styleTone`
  (bukan `SOUL.md` server — pelanggaran SaaS-readiness jika persona di file). Fallback Hermes→internal
  tetap teruji.
- **Fase 4 — streaming SSE:** `POST /api/admin/copilot/stream` (POST, BUKAN `GET ?q=` — anti-bocor
  PII di URL/access log). Event `tool_start`/`tool_result` dari pipeline nyata → `chunk` (jawaban
  SUDAH tervalidasi grounding) → `done`. UI konsumsi via fetch `ReadableStream`, fallback ke `/chat`.
- **Test:** `tests/unit/copilot-single-tenant-gate.test.ts`, `tests/unit/copilot-explainer.test.ts`,
  `tests/integration/copilot-tenant-gate.test.ts` (route inject). Registry tool diselaraskan 6→7.
  Verifikasi: 4.627 test hijau (28 skip), `tsc` bersih, dashboard build hijau.

#### 2026-10-03 - Fix Call 1 degenerasi intermiten: partial salvage + retry 1x + gate treatment (insiden "Waru")

- **Akar:** netra via SumoPod masih bisa gagap intermiten TANPA flag `thinking`
  (bukti `llm_1791021530410_783b04`: completion 2048 cap, `toolsCalled: []`,
  `locationText: "Waru"` lengkap tapi stream terpotong). `extractBalancedJson`
  butuh kurung seimbang → selalu gagal; tanpa retry → langsung fallback buntu.
- **Fixed — partial salvage (`dsml-tool-salvage.ts`):** `salvagePartialDsmlArgs`
  memungut pasangan `"key": value` utuh dari stream terpotong (dedup first-wins,
  batas 40 pasang/8 KB, tanpa rekonstruksi nilai hilang).
- **Fixed — gate treatment karangan (`tool-pipeline.ts`):** `isCandidateTreatmentVerbatim`
  membuang `candidateTreatmentName` yang tak disebut customer (cermin gate P1-3).
- **Fixed — retry Call 1 (`generation-stage.ts`):** `shouldRetryCall1` +
  `MAX_CALL1_RETRIES=1` → retry SEKALI dengan `tool_choice='auto'` hanya saat
  degenerasi (finish=length / completion ≥ cap−16 + nol tool + DSML); turn sehat
  tidak pernah retry. Log `CALL1_DEGENERATE_RETRIED`.
- **Test:** `call1-dsml-salvage` (8), `candidate-treatment-verbatim-gate` (5),
  `call1-retry-gate` (7). Verifikasi: typecheck bersih; suite penuh; sandbox live
  4 kasus (`Wonokusumo`, `Waru`, typo, konteks).

#### 2026-10-03 - Fix Call 1 netra: provider-aware thinking flag + salvage DSML + recovery state (insiden "Wonokusumo")

- **Akar (multi-layer):** `generation-stage.ts:567` mengirim `thinking: { type: 'disabled' }`
  UNCONDITIONAL ke Call 1. Flag dipasang 2026-09-22 untuk router GLM; setelah router
  dipindah ke `deepseek-v4-flash-0731:netra` (2026-10-02) flag tertinggal. Parameter asing
  pada DeepSeek via gateway memicu degenerasi grammar → model memuntahkan tag DSML mentah
  dan looping repetisi (`isDontKnow...`) hingga `max_tokens` habis → `tool_calls` gagal
  di-parse → `executedTools` kosong → guardrail jatuh ke kaleng buntu
  (`buildInvalidReplyFallback`) → customer "Wonokusumo" hanya dapat "Kami pastikan
  informasinya..." dan admin turun tangan manual.
- **Fixed — provider-aware capability gate (`src/config/ai-models.config.ts`):**
  `supportsThinkingParam(provider, modelName)` — HANYA keluarga GLM yang menerima
  `thinking`; DeepSeek/OpenAI-compatible/Qwen/MiniMax tidak; tak dikenal → fail-safe
  jangan kirim. Nilai model tetap dari `tenant_ai_config` (tenant-aware).
- **Fixed — `generation-stage.ts`:** flag `thinking` kini kondisional lewat resolver
  (Call 1 netra tidak dikirim). Call 2 tidak disentuh.
- **Fixed — deterministik DSML salvage (`src/v3/agent/pipeline/dsml-tool-salvage.ts`,
  baru):** bila Call 1 tak mengembalikan `tool_calls` terstruktur tetapi `content`
  memuat sintaks DSML, pulihkan invoke+args (JSON balanced-aware atau blok
  `<parameter>`); JSON terpotong → dibuang, bukan ditebak. Keamanan anti-halusinasi
  tetap di gerbang verbatim `tool-pipeline`.
- **Fixed — state-aware recovery (`guardrail-pipeline.ts`):** draf kosong + lokasi
  presisi sudah ada di sesi → jawab konfirmasi jangkauan dari data sesi + CTA
  state-aware (`buildScheduleCta`), bukan kaleng buntu; tanpa lokasi → tetap fallback
  (tidak mengarang).
- **Fixed — label dashboard (`AiModelSettingsPanel.tsx`):** fallback frontend
  diselaraskan backend (router→netra, chat→glm); badge statis "Latensi Kilat/Thinking
  Nonaktif" diganti `describeModelBehavior()` dinamis per model.
- **Test:** `tests/unit/v3/call1-provider-payload.test.ts` (4) +
  `call1-dsml-salvage.test.ts` (5, adversarial) + 2 kasus recovery di
  `guardrail-pipeline.test.ts`. Verifikasi: typecheck bersih; suite 4553 lulus
  (3 flaky timeout reservation/staff hijau terisolasi); dashboard build hijau.

#### 2026-10-03 - SOP Admin Reservasi v1.1 (revisi audit kesesuaian kode)

- **Added — `docs/SOP_ADMIN_RESERVASI.md` v1.1:** revisi SOP v1.0 berdasarkan audit read-only kode/DB (7 selisih dikoreksi, bukan tambah larangan prompt).
- **Fixed — status & transisi:** `pending` dikualifikasi (aktif administratif, dikecualikan overcapacity); hold expiry ganda (2 jam `created_at` + tengah malam WIB → `cancelled`); matriks `canTransition`; guard `completed` = tolak bila >24 jam ke depan + celah staf/series dicatat.
- **Fixed — pembayaran & series:** `purchase_review_status` dikoreksi `pending/approved/ignored_outlier` (bukan `verified`); Lunas = `purchase_occurred_at`; CAPI antrean moderasi; series `cancelled` dilengkapi; GCal masih mock.
- **Fixed — klinis & Copilot:** imunisasi rujuk `ClinicPolicy post_vaccine_rules` (48-72 jam + 3 hari batas aman operasional); demam 37.8°C; kapasitas = `Staff.active`; Bab 7 jadi spesifikasi seed `KnowledgeChunk` per-tenant (tanpa hardcode angka ke prompt); batasan Hermes/latensi diungkap.
- **Verifikasi:** read-only, tanpa ubah runtime; konsisten KNOWN_ISSUES #190/#191/#198.

#### 2026-10-03 - Fix Alamat/Anak Hilang di LiveChat Edit (F-A..F-D)

- **Akar:** payload banner LiveChat (`formatReservationItem`) memangkas `preferences`,
  `raw_text`, `children`, `purchase_value`; batch query conversation tanpa `include
  children`; auto-populate mode edit + prioritas chat menimpa data DB; fetch penyelamat
  dilewati karena guard truthiness.
- **F-A (backend):** `formatReservationItem` + subset `preferences`/`raw_text`/proof/ongkir;
  batch conversation `include children`; `active-reservations` + `purchase_value/delivery/
  raw/children/assigned_staff`; dispatch trip + alamat/patokan/anak/phone; respons PATCH
  confirm/complete/status/set-date + include relasi; interface `LiveChatReservationItem`
  jujur; `getConversationDetail` hidrasi relasi.
- **F-B (frontend):** hidrasi edit berbasis KELENGKAPAN → fetch `GET /reservation/:id`;
  auto-populate tak jalan di edit; prioritas DB/profil di edit; kunci prefill treatment
  hanya saat katalog live.
- **F-C (realtime):** SSE `conversation.updated` untuk chat terpilih memicu refetch
  snapshot reservasi (banner/HOLD/OTW tak basi).
- **F-D (test):** `tests/unit/livechat-payload-completeness.test.ts` (4 kasus, adversarial).
- **Verifikasi:** typecheck bersih; suite 548 lulus (1 flaky gazetteer hijau terisolasi);
  dashboard build hijau.

#### 2026-10-03 - Fix Alamat Hilang (W1-W5): Seam Tunggal + Anti-Kehilangan Jejak

- **Akar masalah:** field "Alamat Lengkap" kosong saat edit/detail karena (a) edit
  modal tak punya fallback `raw_text` (hanya baca `preferences.address`), (b)
  quick-hold & admin-manual menulis `raw_text` TANPA alamat, (c) persist lifecycle
  silent-fail `.catch(()=>{})`.
- **W1:** quick-hold (`reservations.subroute.ts`) & admin-manual create kini
  sertakan alamat ke `rawText` + teruskan `address` ke `saveReservation`.
- **W2:** seam baca tunggal `resolveStreetAddress` (`src/utils/reservation-address.ts`
  + `packages/.../utils/reservationAddress.ts`) dipakai DetailModal & CreateModal.
- **W3:** edit modal hidrasi alamat/patokan eksplisit (initialAddress → preferences →
  legacy → `raw_text`); DetailModal teruskan `initialAddress/initialLandmark`.
- **W4:** lifecycle log jujur saat `updateCustomer`/`updateCustomerLocation` gagal.
- **W5:** backfill produksi dijalankan (UPDATE 0 — semua customer dengan alamat di
  raw sudah punya `preferences.address`; sisanya memang tanpa sumber, perlu input manual).
- **Test:** `tests/unit/reservation-address-seam.test.ts` (7 kasus; paritas backend↔frontend).

#### 2026-10-03 - Overhaul Holistik Reservasi (Fase 0-8, fondasional)

- **Seams kanonis baru (Fase 0):** `isReservationPaid` (Lunas = murni
  `purchase_occurred_at`), `canTransition` + `isHoldActiveByCreated` +
  `SLOT_BUFFER_MIN=20` (`domain/reservation-status.ts`), `buildWibIso`
  (`utils/dateWib.ts`), `effectiveOf/totalOf` (`utils/money-contract.ts`),
  `normalizePhoneID` (`utils/phone-normalizer.ts`).
- **Lunas vs Terjadwal sistemik (Fase 1):** badge grid `confirmed` → `Terjadwal`
  (+ `Terjadwal • Lunas` hanya bila `purchase_occurred_at`); toast/tooltip modal &
  dialog LiveChat tak lagi menyamakan Confirm=Lunas; `financial-analytics` &
  `staff-notification` pakai `purchase_occurred_at` (bukan status).
- **Composer WIB (Fase 2):** save `booking_date` modal/create/QuickHold pakai
  `buildWibIso` (bukan zona browser); grid Day/Week pakai WIB; date-picker
  Reservations pakai `getWibDateKey`; dialog konfirmasi pakai TZ Asia/Jakarta.
- **Hold & status machine (Fase 3):** guard `canTransition` + expiry ganda
  (`booking_date` + `created_at`) di `PATCH confirm/status`; release-hold kini
  transisi `cancelled` (audit utuh) + LTV/follow-up hook; modal edit tak lagi
  auto-flip hold→confirmed.
- **Handoff LiveChat→Modal (Fase 4):** `ExtractedScheduleData.babies[]` (multi-anak
  tidak lagi terpotong); quickBooking kirim semua bayi; kategori BUNDLE/BOTH tidak
  lagi jatuh ke BABY; pre-fill anak juga di mode edit.
- **Integritas anak/customer (Fase 5):** `classifyPatientEntity` BOTH/BUNDLE + nama
  valid → CHILD; lifecycle meneruskan `treatment_category`; normalizer HP tunggal
  08/8/62.
- **Harga/invoice (Fase 6):** `treatmentParser` prioritaskan promo katalog (bukan
  timpa `initialPurchaseValue`); hapus phantom `'Pijat Bayi Ceria (Rileksasi)'` +
  `Total = totalVal || treatmentPrice`.
- **Keuangan (Fase 7):** CAPI queue hanya `purchase_occurred_at`; value fallback 0
  (tanpa throw); `needs_staff_verification` dibersihkan saat confirm; Google
  Contacts error dilog jujur.
- **Sandbox + docs (Fase 8):** jalur manual `POST /reservation` menandai
  `6289999*` sebagai `is_sandbox_test`; entri KNOWN_ISSUES #198; test
  `tests/unit/reservation-overhaul-p0.test.ts` (9 kasus, multi-frasa).
- **Verifikasi:** `npm run typecheck` bersih; `npm test` 4515 lulus / 28 skip;
  `vite build` dashboard (2450+ modul) hijau.

#### 2026-10-02 - Fase 4: Stabilisasi Router NLU (glm-5.3-flash → netra) di Produksi

- **Konteks:** audit transkrip live Bunda Chyntia (Krian, 6287883887456) di server
  produksi `43.173.11.79`. Dua turn gagal: task `INTENT_CLASSIFICATION`
  (Call 1 Router) memakai `glm-5.3-flash` dengan `completion_tokens` TEPAT 1024
  (cap) dan latensi 28–33 dtk → output kosong → fallback canned
  "Kami pastikan informasinya...". Bukti: `llm_audit_logs`.
- **Fixed (data/config, tenant-aware) — server produksi via Admin API**
  `PATCH /api/admin/ai-models/INTENT_CLASSIFICATION`:
  `glm-5.3-flash` → `deepseek-v4-flash-0731:netra` (model router kanonik,
  non-reasoning), `max_tokens` 1024 → 2048. Audit trail admin tercatat;
  `tenant_ai_config` terverifikasi. Tidak ada perubahan kode (default kode
  memang sudah netra — DB sempat drift).
- **Validasi sandbox** ("Tambak kemerakkan krian"): balasan memuat ongkir
  promo *Rp 25.000* (normal *Rp 35.000*), TANPA canned fallback kosong.
- **Catatan:** SumoPod/netra sempat timeout transien → circuit-breaker 25 dtk
  fallback `deepseek-chat` (hasil tetap benar). Latensi SumoPod = isu infra
  terpisah. Detail: KNOWN_ISSUES #194e/#194f.

#### 2026-10-02 - Restorasi Navigasi "CTA & Greetings WA" + Scope API Advertiser

- **Konteks:** refaktor `49f6bdde` (14 Sep 2026) mengubah `/admin/customer-service`
  menjadi redirect ke `/admin/settings?tab=cs` dan menghapus menu sidebar-nya tanpa
  pengganti, sehingga handler `subTab==='cs'` menjadi *orphaned* (hanya bisa dibuka
  via URL manual) dan `lazy(CustomerService)` di `App.tsx` menjadi *dead import*.
  Audit read-only membantah klaim plan lama ("rute masih berfungsi normal"): rute itu
  kini `Navigate` polos. Detail: KNOWN_ISSUES #197.
- **Fixed (routing) — `packages/admin-dashboard/src/App.tsx`:** `/admin/customer-service`
  dikembalikan sebagai halaman protektif langsung (`ProtectedRoute > Layout >
  CustomerService`, menghidupkan kembali lazy import), alih-alih redirect-only yang
  membuat `advertiser` mustahil lolos guard (`ProtectedRoute` menilai `pathname` tanpa
  query). Alias `/admin/cs` → `/admin/customer-service`.
- **Fixed (navigasi) — `components/common/Layout.tsx`:** menu "CTA & Greetings WA"
  (ikon `Headphones`, reuse import eksisting) dikembalikan di grup "Marketing & Ads".
- **Fixed (RBAC) — `config/rolePermissions.ts`:** tambah `/admin/customer-service` ke
  allowlist `advertiser` TANPA membuka `/admin/settings` (cegah kebocoran QR WAHA /
  token CAPI / AI scope). Kategori `ALL_MODULES` sengaja tidak diubah (kategori editor
  role ≠ grup sidebar).
- **Added (UI) — `pages/tenant/Settings.tsx`:** kartu gateway kontekstual di blok
  `META_MARKETING` (Impeccable, `setSearchParams({ tab: 'cs' })`, reuse
  `MessageCircle`/`ArrowRight`, tanpa native alert).
- **Added (DB, belum di-apply) — migrasi
  `20261002000001_allow_customer_service_for_advertiser`:** seed `role_api_scopes`
  advertiser `GET,POST` untuk `/api/admin/customer-service` (tenant-aware, idempoten).
  Wajib: role advertiser sudah "managed" → default-deny 403 sebelum seed ini.
- **Verifikasi:** root `npm run build` (`tsc`) exit 0; dashboard `vite build` hijau
  (chunk `CustomerService` 10.65 kB ter-split dari lazy import baru; tanpa dependency
  baru). Uji navigasi manual & scope API live tertunda ke deploy (lihat #197c/#197d).

#### 2026-10-02 - Meta Ads Performance & Sales Dashboard (CAC/LTV) — Fase 0–4

- **Konteks:** Modul analitik performa iklan Meta to Sales, dipisah tegas dari
  observability CAPI. Rencana: `docs/plans/META_PERFORMANCE_SALES_DASHBOARD_REVISI_PLAN.md`
  (revisi fondasional atas 7 cacat plan awal hasil audit kode nyata).
- **Added (backend) — `src/services/meta-performance-analytics.service.ts` (baru):**
  kontrak kanonis CAC vs LTV (first-ever = `MIN(created_at)` reservasi qualifying,
  BUKAN flag `is_repeat_order`), seam omzet kanonis `purchase_value`→katalog fallback
  (`resolveTreatmentValue`) + snapshot ongkir (`resolveDeliveryFeeSnapshot`, anti-#179),
  atribusi kanal `CTWA_NATIVE` vs `PROMO_CTA` via `ctwa_clid`, journey/lead-time WIB +
  bracket, leakage diagnostics, `tenantId` wajib, `SANDBOX_EXCLUDE`
  (`is_sandbox_test`/`is_internal_staff`), batas `take 5000` + flag `truncated`,
  cache `responseCacheService` 30s, degrade-silent offline (ZERO report).
  `MetaPerformanceQuerySchema` (zod).
- **Added (API) — `GET /api/admin/meta-performance`** di
  `src/routes/admin/meta-attribution.subroute.ts` (di luar prefix `/debug` yang
  Super-Admin only, agar advertiser dapat membaca); validasi 400 + fallback 200 ZERO.
- **Added (RBAC seed) — migrasi `20261002000000_allow_meta_performance_for_advertiser`:**
  `role_api_scopes` advertiser → GET prefix ini (tenant-aware, idempoten).
  **Belum di-apply** (lihat KNOWN_ISSUES #180a).
- **Added (frontend) — Tab "Performa Iklan & Penjualan"** di
  `packages/admin-dashboard/src/pages/tenant/MetaClickCatcher.tsx` (panel lazy-load) +
  komponen `components/meta-performance/*` (SpendCalculator, KpiGrid, FunnelBars,
  ChannelTable, CampaignTable, JourneyHistogram lazy-recharts, LeakageGrid).
  Reuse `StatCard`-pola, `Pagination`, `useUiFeedback`, preset tanggal. Tanpa rute baru,
  tanpa dependency baru.
- **Added (test) — `tests/unit/meta-performance-analytics.test.ts`** (9, adversarial):
  split CAC/LTV (termasuk order pertama cancelled tak dihitung new), sandbox/staff
  exclusion, isolasi tenant, fallback harga katalog, ROAS/CAC, journey/lead-time,
  offline ZERO report.
- **Verifikasi:** root `tsc`/build exit 0; dashboard `vite build` hijau (chunk
  MetaClickCatcher 43.4→45.3 kB, panel lazy); unit baru 9/9; full suite 4502 passed
  (3 timeout flaky saat run paralel padat — lulus 61/61 saat dijalankan terpisah).
- **Sisa:** KNOWN_ISSUES #180 (migrasi RBAC belum di-apply, drift check lokal terblokir
  DB offline, batas truncation & indeks analytics, `pending/hold` di luar revenue).

#### 2026-10-02 - Fase 0-3: Ongkir Transparan saat Kelurahan Typo + Tutup Kebocoran `message`

- **Konteks (audit Turn-3, Bunda Chyntia Krian):** bot hanya menjawab "masuk
  area jangkauan" tanpa ongkir. Investigasi read-only membantah diagnosis plan
  awal: gate ongkir BUKAN akar masalah. Akar sebenarnya = query typo dobel-k
  "Tambak kemerakkan krian" melewati gate kecamatan-luas (23 ambiguitas Krian)
  lalu memicu permintaan kelurahan ulang. Desa "Tambak Kemerakan" SUDAH ada di
  gazetteer (`surabaya_sidoarjo_subdistricts.json:3253`). Detail: KNOWN_ISSUES #194.
- **Fixed (fondasional) — `src/integrations/google-maps/geocoding.ts`:**
  (1) `hasAnyKelurahanInText` kini typo-aware (bandingkan tiap span n-gram kata
  query tanpa spasi vs nama kelurahan, Levenshtein ≤1) sehingga gate
  kecamatan-luas tidak membajak kelurahan riil yang beda 1 huruf.
  (2) `isBetterMatch` memakai margin 0.15 agar spesifisitas menang saat skor
  berdekatan: kelurahan "Tambak Kemerakan" (0.97, 2 kata) tidak lagi kalah dari
  token dual-admin "Krian" (kelurahan+kecamatan, skor 1.0) → tidak lagi memicu
  ambiguitas kelurahan-luas.
- **Fixed (fondasional) — `src/v3/tools/calculate-delivery.tool.ts`:** `message`
  (dibaca LLM Call 2) tidak disanitasi `applyFeeInformationHiding` (hanya field
  numerik di-omit). Nominal ongkir & jarak km kini HANYA masuk `message` bila
  `showFeeNominal` (gate kode); mode konsultasi tersembunyi = kalimat jangkauan
  murni tanpa angka. `showFeeNominal` TIDAK dilonggarkan ke level kecamatan
  (kontrak 779408 & test precise-fee dipertahankan).
- **Fase 2 (verifikasi, tanpa perubahan kode):** guard `!isEstimatedCentroid`
  pada lifecycle `ongkirStatus` DIPERTAHANKAN (estimasi sentroid tidak boleh
  mengunci QUOTED). Kelurahan sudah dipersist murni dari `toolResult` geocoder
  (bukan substring mentah) — `tool-pipeline.ts:580-593`. Test baru:
  `v3/tool-pipeline.test.ts` typo dobel-k → `location.kelurahan='Tambak Kemerakan'`
  & `ongkirStatus='QUOTED'`.
- **Fase 3.1 (`core-persona.layer.ts`):** Aturan Emas #2 diberi klausul
  PENGECUALIAN SAH — menyampaikan jarak & ongkir promo resmi `calculate_delivery`
  saat lokasi terkonfirmasi bukan pelanggaran; menebak harga paket tanpa tool
  tetap dilarang. Lapis sekunder saja; otoritas tetap gerbang kode.
- **Tests (+15):** `geocoding.test.ts` 4 kasus typo/urutan/ejaan-benar/"Krian"
  polos tetap ambigu; `calculate-delivery-precise-fee.test.ts` typo→ongkir
  terbuka; `calculate-delivery-centroid.test.ts` mode tersembunyi bebas `Rp`/`km`;
  `v3/tool-pipeline.test.ts` persist+QUOTED.
- **Verifikasi:** 139/139 test calculate-delivery+geocoding hijau; batch prompt/
  tool-pipeline 114/114 hijau; `npm run build` (tsc) exit 0. 3 suite lain
  (ai-model-settings/reservation-silent-failure/capi) merah HANYA pada full-suite
  paralel, lulus terisolasi (flakiness pra-eksisting).

#### 2026-10-02 - Staf PWA: Akses Bukti Pembayaran & Invoice Pasca Kunjungan Selesai

- **Konteks:** Tombol catat bayar / unggah bukti / kirim tagihan WA hilang setelah
  terapis memencet "Selesai" pada kunjungan `forceUnpaid` (tagih di tempat). Audit
  read-only membuktikan `getCompletedTasks` memaksa `status==='completed'` menjadi
  LUNAS, sehingga aksi pembayaran lenyap dari Riwayat Selesai & Detail.
- **Fixed (backend) — `src/services/staff-reservation.service.ts`:** invariant
  `isLunas` di `getCompletedTasks` kini murni `Boolean(purchase_occurred_at)`
  (sebelumnya `|| status==='completed'`, inkonsisten dengan `getTodayTasks`/
  `getUpcomingSchedule`). Kontrak `StaffTaskPricing` diperluas `paymentMethod` +
  `proofUrl` (select `payment_method`/`proof_url` ditambah di 3 mapper).
- **Fixed (backend) — `recordPayment`:** bukti bayar lama TIDAK lagi tertimpa NULL
  saat merekam ulang tanpa foto baru (`proofUrl` diinisialisasi dari
  `reservation.proof_url`).
- **Added (PWA) — `packages/admin-dashboard/src/pages/staff/StaffToday.tsx`:**
  tombol aksi pembayaran universal tanpa gate jendela chat: kartu Riwayat Selesai
  (`Catat Bayar` / `Kirim Tagihan` / `Bukti Bayar`), modal Detail Pasien, pill
  `Lunas` kini interaktif (pratinjau bukti / unggah ulang).
- **Fixed (PWA) — sinkron state:** `handleSubmitPayment` memperbarui `tasks` +
  `completedTasks` + `upcomingTasks` + `selectedTask` + `detailModalTask` serentak;
  cerminan `isLunas` di `handleSendPaymentInfo` tak lagi menganggap `completed` = lunas.
- **Test:** `staff-auth-and-reservation.test.ts` (+4: completed-unpaid→TAGIH,
  completed-paid→LUNAS+proof, COMPLETED kapital, preserve proof),
  `staff-send-payment-info.test.ts` (+1: invoice tetap terkirim pasca-completed).

#### 2026-10-02 - Navigasi Accuracy-Aware (re-apply) + Normalizer Link Copilot

- **Konteks:** fitur navigasi accuracy-aware (plan insiden Bidan tersasar) ternyata
  HILANG dari tree — hanya tes + modal untracked tersisa; `navigation-accuracy-preflight`
  merah 6/14. Kode di-apply ulang + ditambah normalizer link Copilot. Detail: KNOWN_ISSUES #192.
- **Backend — `buildMapsUrls`** (`staff-reservation.service.ts`): param
  `locationSource`+`fullAddress`; titik non-presisi (`manual_staff`/`estimated_area`) +
  alamat → `destination=<teks alamat>` via `URLSearchParams` (Google Maps memandu ke
  blok/klaster); NaN koordinat → `{null,null}`. 3 caller diperbarui.
- **Frontend — `geoUtils.ts`:** `needsNavigationPreflight(source)` baru +
  `getGoogleMapsDirectionUrl(...,locationSource)`. `StaffToday.tsx`: 4 tombol navigasi
  jadi CTA amber "Navigasi (Estimasi)" + `NavigationPreflightModal` untuk titik non-presisi
  (aksi: salin draf shareloc / tetap buka peta). `LiveChatDispatchWidget`: badge amber +
  tombol "Minta Shareloc" 1-klik (sisip ke composer, kirim manual).
- **Copilot — `repairCopilotChatLinks`** (`copilot.service.ts`): mengisi tautan
  `[Buka Chat]` kosong secara deterministik (1 conversationId unik / nama unik terdekat);
  ambigu → dibiarkan kosong. Menutup #191e-a.
- **Observabilitas** — event `COPILOT_PROMPT_SIZE`; temuan: overhead 16k token = framework
  Hermes (menu tool kita hanya ~2.5k char), bukan prompt repo (#191e-b, out-of-scope).
- **Tests:** navigasi 14/14; Copilot 128 hijau. `tsc` + dashboard build exit 0.

#### 2026-10-02 - Copilot: Indikator Progres + Anggaran Turn 120s (pasca-diagnosis Hermes)

- **Konteks:** investigasi live membuktikan integrasi Hermes SUDAH jalan
  (`engine:"hermes", hermesFallback:false`); keluhan "tidak pernah dipanggil" adalah
  red herring (grep log salah tempat). Akar sebenarnya = latensi turn (56,7 dtk) menembus
  anggaran 60 dtk → jawaban degradasi "batas waktu". Detail: KNOWN_ISSUES #191.
- **Changed — anggaran turn:** `DEFAULT_TOTAL_BUDGET_MS` 60.000 → **120.000**
  (`src/services/copilot/copilot.service.ts`); timeout POST frontend 70.000 → **125.000**
  (`packages/admin-dashboard/.../AdminCopilotPanel.tsx`); `.env.example` diselaraskan.
- **Added — indikator progres bergilir:** util murni `copilotStatus.ts`
  (`getCopilotStatus`/`formatElapsedSeconds`) memetakan elapsed → tahap
  (mencari→menganalisis→menyusun→merapikan→menunggu model) + ikon + detik; panel memakai
  `aria-live`. Mengganti teks statis "Menganalisis data..." agar proses panjang tidak
  terkesan error.
- **Tests:** `tests/unit/copilot-status.test.ts` (4, murni/offline). Copilot suite 86+ hijau;
  `tsc` app exit 0; dashboard build exit 0.

#### 2026-10-02 - Integritas AI Scope & Anti-Duplikasi Jadwal (fondasional)

- **Konteks:** pasien lama terjawab bot & jadwal dobel. Audit menemukan 4 akar:
  urutan gate vs auto-release salah, sewa 48 jam membuat pasien lama bocor ke
  bot, status `completed` prematur mematikan guard jadwal aktif, dan merge
  same-day berbasis string rapuh.
- **Changed — kunci permanen pasien lama** (`src/services/conversation.service.ts`):
  `EXISTING_PATIENT_MANUAL` / `LEGACY_CUSTOMER_MANUAL` / `LEGACY_AI_SCOPE_DISABLED`
  TIDAK PERNAH auto-release ke bot (keputusan permanen product owner). Sesi hanya
  dilepas manual oleh CS. (KNOWN_ISSUES #190.)
- **Changed — urutan pipeline** (`src/routes/webhook.route.ts`,
  `src/routes/waba-webhook.route.ts`): `checkAndApplyAutoRelease` dijalankan
  SEBELUM `enforceAiScopeGate` di kedua kanal; WABA sebelumnya tidak memanggilnya.
- **Changed — guard completed prematur** (`src/domain/reservation-status.ts`,
  `src/routes/admin/reservations.subroute.ts`): `PATCH .../complete`, `.../status`,
  `.../:id` menolak `completed` untuk jadwal > 24 jam ke depan dengan
  `400 PREMATURE_COMPLETION_BLOCKED`; `forceComplete:true` untuk darurat.
- **Changed — anti-duplikat slot** (`src/services/reservation-core.service.ts`):
  kanal BOT/AGENT/WEBHOOK pada hari kalender sama → UPDATE baris primer, bukan
  create kedua, walau redaksi treatment berbeda.
- **Test:** `tests/unit/repeat-customer-scope-and-collision.test.ts` (10) +
  regresi suite terkait. Build hijau.

#### 2026-10-02 - Slot Overlap A5 v2: Triase Fondasional + Dedup Persisten (fondasional)

- **Konteks:** audit fixing plan A5 (slot tumpang jadwal) menemukan 4 cacat
  arsitektural: partisi kaku `dayWib__staffId` (2 pesanan unassigned jam sama
  dilabeli "bentrok" palsu), blind spot duplikasi pasien lintas Bidan, spam alert
  tiap 3 menit (bypass throttle `DAILY_OPS_REPORT`), format pesan tanpa tanggal/nama.
  Revisi v2 menyentuh akar di Data/State/Dedup, bukan tambahan larangan prompt.
- **Changed — triase 4 kategori** (`src/services/slot-overlap.service.ts`):
  `STAFF_DOUBLE_BOOKED` (CRITICAL, 1 Bidan >1 pasien), `CUSTOMER_DOUBLE_BOOKED`
  (WARNING, 1 pasien >1 pesanan lintas Bidan — menutup blind spot),
  `UNASSIGNED_OVERCAPACITY` (CRITICAL, peak-concurrent sweep-line >
  `Staff.active=true`), `UNASSIGNED_PENDING_ACTION` (INFO, kuota cukup).
- **Changed — kuota dari DB** (`prisma.staff.count({ active: true })`, sumber
  tunggal, bukan angka hardcode); DB error → audit kapasitas dilewati (fail-safe).
- **Fixed — dedup alarm persisten** via `AdminNotificationLog.idempotency_key`
  (prefix `slot_overlap:v1:<fingerprint>:<severity>:`), cooldown 60m/240m/720m
  per CRITICAL/WARNING/INFO; Map memori hanya fallback offline. Menutup
  bypass throttle tanpa mengubah throttle global.
- **Fixed — `tenantId` keluaran** kini diisi tenant pemanggil (sebelumnya `''`).
- **Changed — pesan actionable:** tanggal WIB panjang (`Intl` id-ID), jam, kategori,
  daftar nama pasien dari DB, link `ADMIN_DASHBOARD_URL/...` (tanpa URL hardcode).
- **Changed — `pending`** dikecualikan dari audit kapasitas/Bidan (selaras #173e),
  tetap dihitung untuk duplikasi pasien.
- **Changed — interval cron** `SLOT_OVERLAP_SWEEP_INTERVAL_MINUTES` default 3→15.
- **Added — deep-link kalender:** `packages/admin-dashboard/.../Reservations.tsx`
  membaca `?date=YYYY-MM-DD` (`URLSearchParams` + validasi overflow) → buka mode
  `day` pada tanggal tumpang jadwal; Web Push `url` diselaraskan ke
  `/admin/reservations?date=<hari>`.
- **Tests:** `tests/unit/slot-overlap-sweep.test.ts` (19: triase, overcapacity,
  dedup, tenantId, format, deep-link URL). `tsc` + dashboard build exit 0; suite
  penuh 4416 pass (7 gagal pra-eksisting, lihat #182f).
- **Sisa (OPEN):** staf cuti belum dimodelkan; forensik log prod #183.

#### 2026-10-02 - Pricelist: Pemulihan Pengiriman Gambar Otomatis V3 (fondasional)

- **Konteks:** eksekutor gambar pricelist (STEP 1 `machine.ts`) terhapus pada housekeeping
  `b708c2fc`, dan sejak itu fitur mati (executor zombie tanpa setter). Diperbaiki dengan
  gerbang keputusan deterministik V3, bukan regex hafalan kalimat.
- **Added — intent semantik `ask_pricelist_image`:** `extractFastIntents`
  (`src/v3/agent/persona.ts`) mengenali permintaan FILE katalog/pricelist via token
  data-driven (`hasAnyWord`/`includes`), terpisah dari `ask_price` (nominal). Mendukung
  multi-frasa ("pricelist ga masuk kak", "katalog harganya ada?", "menu treatmentnya").
- **Added — modul gerbang murni `evaluatePricelistTrigger`**
  (`src/v3/agent/pipeline/pricelist-gate.ts`): zero LLM, zero regex. Trigger A post-delivery
  (`calculate_delivery.success && !isOutOfCoverage` + kuota `pricelist_sent=false`), Trigger B
  permintaan eksplisit (force-resend).
- **Restored — `resolvePricelistImageTarget`** (`pricelist-config.service.ts`): resolusi
  provider-aware (WAHA path lokal / WABA URL publik via `mediaService`), deteksi URL dengan
  `URL` API standar.
- **Wiring:** `AgentRunnerOutput.sendPricelistImage`/`forcePricelistResend` dihitung dari
  `preExtractedIntents` + `executedTools` + status customer; eksekusi fisik di `machine.ts`
  meniru `live-chat.service` (cut-off, sandbox guard, retry 2x, alert, log DB), dengan
  rate-limit force-resend 10 menit + brand tenant-aware `getBrandIdentityAsync`.
- **Tests:** `tests/unit/pricelist-trigger.test.ts` (11, adversarial multi-frasa +
  out-of-coverage + resolver WAHA/WABA). `tsc` exit 0; `state-machine.test.ts` hijau.

#### 2026-10-02 - Copilot Admin: Adapter Mode :8642 OpenAI-Compatible (Nonaktif Default)

- **Konteks:** temuan API `:8642` (KNOWN_ISSUES #185) — otak Hermes primer tanpa bridge.
  Detail prasyarat: KNOWN_ISSUES #186.
- **Added — mode `openai` di `hermes-adapter.ts` (`HERMES_BRAIN_MODE`, default `openai`):**
  router & summarize via `POST {HERMES_OPENAI_URL}/v1/chat/completions`
  (`HERMES_OPENAI_KEY` + `HERMES_OPENAI_MODEL`, fail-closed bila kosong).
  Mode `bridge` (/ask) dipertahankan sebagai cadangan.
- **Docs — `.env.example`:** `HERMES_BRAIN_MODE`/`HERMES_OPENAI_URL`/`HERMES_OPENAI_KEY`/
  `HERMES_OPENAI_MODEL` (tanpa nilai secret).
- **Tests:** `copilot-hermes-contract.test.ts` +6. Suite Copilot **105 hijau**;
  `npm run build` exit 0.

#### 2026-10-02 - Copilot Admin: Draf Adapter Hermes Tanpa-MCP (Nonaktif Default)

- **Konteks:** keputusan tanpa-MCP; Hermes sebagai otak (router + summarize) via kontrak
  `POST /ask`, tangan + satpam tetap di Fastify. Detail: KNOWN_ISSUES #184 (prasyarat
  aktivasi VPS masih OPEN).
- **Added — `src/services/copilot/hermes-adapter.ts`:** `resolveHermesConfig()`
  (`COPILOT_ENGINE` default `internal`), `requestHermesRouter`/`requestHermesSummarize`
  (Bearer + timeout + fail-closed tanpa secret, tanpa dependency baru).
- **Changed — `copilot.service.ts`:** bila `COPILOT_ENGINE=hermes`, router & summarize
  mencoba Hermes dulu lalu fallback per-panggilan ke LLM internal; grounding, budget,
  dan audit tidak berubah. Tanpa env = perilaku identik pra-Fase 4.
- **Docs — `.env.example`:** variabel `COPILOT_ENGINE`/`HERMES_BRIDGE_URL`/
  `HERMES_BRIDGE_SECRET` (tanpa nilai secret).
- **Tests:** `copilot-hermes-adapter.test.ts` (4) + `copilot-hermes-contract.test.ts` (8).
  Suite Copilot 99 hijau; `npm run build` exit 0.

#### 2026-10-02 - Copilot Admin: Pintu Penolakan, Analisa Chat Lebih Luas, Gaya To-The-Point (internal)

- **Konteks:** admin melaporkan AI Copilot "kaku, tidak menjawab maksud" (contoh nyata:
  "siapa yang saya tolak untuk besok" & "siapa yang besok ada omongan jadwal tapi belum
  masuk sistem"). Audit read-only menemukan 3 akar: menu status tool tak memuat `rejected`,
  jendela chat `query_stalled_inquiries` sempit (5 pesan), dan gaya ringkasan tak punya tuas
  tenant-aware + kontrak link salah. Rencana Hermes-as-pengganti DITOLAK (duplikasi tool,
  hilang grounding/deadline/audit); eksekusi internal-only. Detail: KNOWN_ISSUES #182.
- **Fixed — pintu penolakan:** `RESERVATION_STATUS_VALUES` + deskripsi `status`
  `query_reservations_by_filter` (`src/services/copilot/copilot-tools.ts`) kini memuat
  `rejected` & `en_route`. Router LLM dapat menjawab "siapa yang saya tolak".
- **Improved — analisa chat:** `query_stalled_inquiries` mengambil 8 pesan terakhir (dari 5)
  dan mengekspos `offeredTime` (jam yang pernah ditawarkan admin, reuse `extractTimeOfDayHint`).
  `buildDegradedAnswer` menampilkan `offeredTime` + `waitingMinutes` manusiawi.
- **Improved — gaya tenant-aware:** fungsi murni `buildSummarizePrompt` + `formatWaitTime` +
  `loadCopilotStyle` (`src/services/copilot/copilot.service.ts`) membaca nada dari
  `Tenant.settings.copilot.styleTone` (tanpa migrasi). Kontrak link dikoreksi ke kanonis
  `/admin/live-chat?conversationId=` (renderer `AdminCopilotPanel` hanya mengaktifkan kanonis).
  Angka SOP tidak dihardcode ke prompt.
- **Tests:** `tests/unit/copilot-fixing.test.ts` +11 (kontrak status, `offeredTime`,
  `buildSummarizePrompt`/`formatWaitTime`). `npm run build` exit 0.

#### 2026-10-01 - Navigasi: Gerbang Pra-Keberangkatan Sadar Akurasi (Insiden Bidan Tersasar)

- **Konteks:** insiden 2026-09-30 — Bidan Thabita tersasar karena titik koordinat
  pasien berstatus `manual_staff` (tebakan staf) namun tombol Navigasi tampil hijau
  seragam & langsung membuka Google Maps. Audit: `docs/plans/MAPS_NAVIGATION_INCIDENT_AUDIT_AND_FIXING_PLAN.md`.
- **Added — `buildMapsUrls(lat,lng,locationSource,fullAddress)` (`staff-reservation.service.ts`):**
  titik `estimated_area`/`manual_staff` + ada alamat → `destination=<teks alamat>`
  (via `URLSearchParams`) agar Google Maps memandu ke klaster/blok, bukan pin mati;
  `gps_pin`/data lama tetap koordinat (kompatibel mundur). 3 call site meneruskan
  `resolveLocationSource` + `buildAddressText`.
- **Added — `needsNavigationPreflight(locationSource)` + `getGoogleMapsDirectionUrl(...,locationSource)`
  (`geoUtils.ts`):** sinkron dengan backend; gerbang deterministik hanya `gps_pin` yang lolos.
- **Added — `NavigationPreflightModal.tsx`:** modal pengaman pra-navigasi titik estimasi
  (3 aksi: minta shareloc / tetap buka peta / batal), presentational murni.
- **Added — `StaffToday.tsx`:** CTA sadar akurasi (amber "Navigasi (Estimasi)" untuk non-presisi)
  di kartu/header/modal; `handleStartNavigation` memblokir pembukaan peta non-presisi hingga
  bidan melewati modal; `handleRequestShareloc` mengisi composer chat dari template DB.
- **Added — Template DB `STAFF_SHARELOC_REQUEST`** (`followup-templates.ts` + editor
  `FollowUpTemplates.tsx`) + `StaffReservationService.getSharelocRequestText` +
  endpoint `GET /api/staff/shareloc-template`. **Tanpa hardcode teks bisnis.**
- **Added — Widget CS (`LiveChatDispatchWidget.tsx`):** badge peringatan + tombol
  "Minta Shareloc" saat `locationSource !== 'gps_pin'`; endpoint dispatch mengirim
  `locationSource`, `customerAddress`, `sharelocText`.
- **Tests:** `tests/unit/navigation-accuracy-preflight.test.ts` (14, adversarial).

## Arsip & INDEX

Lihat riwayat lengkap di [docs/changelog/INDEX.md](docs/changelog/INDEX.md) dan arsip bulanan di `docs/changelog/archive-*.md`.
