# Modul Kanonis & Registry Reuse

> **PERINGATAN — FILE INI DIBUAT OTOMATIS.**
> Jangan edit file ini secara manual. Sumber kebenaran adalah `scripts/module-registry.json`.
> Untuk memperbarui dokumen ini, jalankan: `npm run docs:modules`.
> Untuk mencari modul dari CLI sebelum membuat kode baru, jalankan: `npm run find:module -- "<kebutuhan>"`.

## 1. Daftar Kapabilitas Kanonis Aktif

Total kapabilitas terdaftar: **76 modul**.

| ID Kapabilitas | Judul & Deskripsi | Modul Kanonis | Ekspor Resmi | Test File |
|---|---|---|---|---|
| `address.active_location` | **Resolver alamat aktif treatment (kartu reservasi aktif -> primary -> root)**<br>Seam domain murni (tanpa I/O) untuk memilih reservasi treatment aktif paling relevan (OTW aktif, lalu prioritas status, booking_date terdekat, created_at terbaru, id) dan meresolusikan tampilan alamat yang dipakai treatment. Prioritas sumber: kartu alamat reservasi aktif, lalu kartu primary, lalu root customer/preferences. Dipakai panel detail customer (GET /customers/:id) dan dispatch trip. | [`src/domain/customer-address/active-location.ts`](../src/domain/customer-address/active-location.ts) | `resolveCustomerAddressView`, `selectActiveTreatmentReservation`, `CustomerAddressView`, `CustomerAddressSource` | [`active-location-resolver.test.ts`](../tests/unit/active-location-resolver.test.ts) |
| `address.root_projection` | **Proyeksi kartu alamat primary ke root Customer**<br>Fungsi domain murni (tanpa I/O) yang memproyeksikan kartu alamat primary (SSOT customer_addresses) ke kolom root Customer dan preferences alamat. Mencegah data hibrida: nilai kartu dipakai apa adanya (termasuk null). Jika titik kartu sama dengan root (toleransi 1e-6), distance_km/ongkir/location_source null pada kartu dipertahankan dari root. Hasil changed:false bila tidak ada perubahan (idempoten). | [`src/domain/customer-address/root-projection.ts`](../src/domain/customer-address/root-projection.ts) | `buildRootProjectionFromPrimary`, `RootProjectionColumns`, `RootProjectionPreferences`, `RootProjectionResult` | [`customer-address-root-projection.test.ts`](../tests/unit/customer-address-root-projection.test.ts) |
| `ai.copilot_quota` | **Kuota admission Copilot per principal**<br>Bucket 6 request/menit per principal (staf, sesi admin, atau API key) yang dipakai bersama oleh /chat dan /stream; identitas header klien tidak boleh menjadi principal. | [`src/services/copilot/copilot-quota.ts`](../src/services/copilot/copilot-quota.ts) | `checkCopilotQuota`, `copilotPrincipalKey`, `resetCopilotQuota` | [`f6-copilot-contract.test.ts`](../tests/unit/f6-copilot-contract.test.ts) |
| `ai.copilot_token_budget` | **Anggaran token Copilot per turn dan harian**<br>Plafon 20k token/turn dan 500k token/hari/tenant (env-overridable) dengan agregasi llm_audit_logs terbatas task_type AI_COPILOT_CHAT dan lantai in-memory saat buffer audit belum ter-flush atau DB offline. | [`src/services/copilot/copilot-budget.ts`](../src/services/copilot/copilot-budget.ts) | `assertCopilotDailyBudget`, `estimateTurnTokens`, `getCopilotDailyTokensUsed`, `maxTokensPerDay`, `maxTokensPerTurn`, `recordCopilotTokens`, `resetCopilotBudgetCache` | [`f6-copilot-budget.test.ts`](../tests/unit/f6-copilot-budget.test.ts) |
| `analytics.baseline_settings` | **Konfigurasi baseline analitik tenant-aware**<br>Pengaturan jendela bulan, mode weekday/kalender, dan moving average smoothing per tenant dengan normalisasi ketat dan cache memori 5 menit. | [`src/config/analytics-baseline.ts`](../src/config/analytics-baseline.ts) | `getAnalyticsBaselineSettings`, `normalizeAnalyticsBaselineSettings`, `resolveBaselineSettingsForRequest`, `ALLOWED_BASELINE_MONTHS` | [`analytics-baseline-config.test.ts`](../tests/unit/analytics-baseline-config.test.ts) |
| `analytics.daily_baseline` | **Perhitungan kurva baseline multi-bulan & profil kepadatan harian (domain murni)**<br>Perhitungan statistik baseline multi-bulan (weekday atau kalender moving average), komparasi bulan lalu, dan profil distribusi hari-sepekan (SeninÃ¢â‚¬â€œMinggu) serta per-tanggal (1Ã¢â‚¬â€œ31) untuk analitik tren tanpa I/O. | [`src/domain/daily-baseline.ts`](../src/domain/daily-baseline.ts) | `buildDailyBaseline`, `computeCumulativeAndForecast`, `daysInMonth`, `wibDateParts`, `AnalyticsProfiles`, `WeekdayProfileItem`, `DayOfMonthProfileItem` | [`daily-baseline.test.ts`](../tests/unit/daily-baseline.test.ts) |
| `analytics.financial_targets` | **Resolusi target finansial bulanan per-tenant**<br>Resolver target omset dan booking bulanan tenant-aware dari Tenant.settings dengan cache 5 menit dan fallback aman. | [`src/config/financial-targets.ts`](../src/config/financial-targets.ts) | `getFinancialTargets`, `clearFinancialTargetsCache`, `DEFAULT_FINANCIAL_TARGETS` | [`financial-targets-config.test.ts`](../tests/unit/financial-targets-config.test.ts) |
| `analytics.revenue_contract` | **Kontrak kanonis revenue dan analitik dashboard**<br>Definisi tipe RevenueBasis, RevenueStatusFilter, RevenueQuery, RevenueAmounts, RevenueBasisMeta, dan helper filter status serta metadata basis analitik. | [`src/domain/analytics-contract.ts`](../src/domain/analytics-contract.ts) | `RevenueBasis`, `RevenueStatusFilter`, `RevenueQuery`, `RevenueAmounts`, `RevenueBasisMeta`, `DEFAULT_REVENUE_QUERY`, `isRevenueStatusIncluded`, `describeRevenueBasis`, `buildRevenueBasisMeta` | [`analytics-contract.test.ts`](../tests/unit/analytics-contract.test.ts) |
| `capi.event_id` | **Kontrak kanonis event_id server Meta CAPI**<br>Satu rumus event_id untuk pengiriman CAPI dan preview antrean admin: deterministik Purchase, trackingCode murni untuk event browser, CTWA, dan bucket per jam untuk event organik (bukan created_at). | [`src/services/capi-event-id.ts`](../src/services/capi-event-id.ts) | `buildServerEventId` | [`capi-event-id-contract.test.ts`](../tests/unit/capi-event-id-contract.test.ts) |
| `capi.pure_helpers` | **Helper murni Meta Conversions API**<br>Transformasi deterministik nilai CAPI, format _fbc, hash SHA-256, decrypt token, kanonikalisasi landing URL, ekstraksi nominal template, dan event_id Purchase Ã¢â‚¬â€ tanpa I/O. | [`src/services/capi.helpers.ts`](../src/services/capi.helpers.ts) | `maskName`, `parseCapiValue`, `formatMetaFbc`, `sha256Hash`, `decryptCapiToken`, `resolveCanonicalLandingUrl`, `extractValueByFormat`, `normalizeCapiMatchingGeo`, `buildDeterministicPurchaseEventId`, `buildLegacyPurchaseEventId` | [`capi-value-guard.test.ts`](../tests/unit/capi-value-guard.test.ts) |
| `capi.user_data_contract` | **Kontrak sanitasi user_data Meta CAPI**<br>Sanitasi per-field customUserData untuk Meta CAPI: wajib hash SHA-256 + E.164 untuk field PII, tolak IP privat & external_id sintetis, validasi WABA tenant, dan drop key tak dikenal. | [`src/services/capi-user-data-contract.ts`](../src/services/capi-user-data-contract.ts) | `sanitizeCustomUserData` | [`capi-user-data-contract.test.ts`](../tests/unit/capi-user-data-contract.test.ts) |
| `child.display_selection` | **Pemilihan anak kanonis untuk tampilan (reservasi vs profil customer)**<br>Seam domain murni pemilihan anak: anak yang terdaftar pada reservasi menjadi sumber kebenaran, anak profil customer hanya fallback untuk reservasi lama tanpa tautan; dedupe ternormalisasi + current_age via computeCurrentAge. Dipakai kartu tugas staf, Sheets sync, dan dispatch trip tanpa siklus import service. | [`src/domain/child-display.ts`](../src/domain/child-display.ts) | `selectTaskChildren`, `StaffTaskChild`, `SelectableChild` | [`reservation-child-fallback.test.ts`](../tests/unit/reservation-child-fallback.test.ts) |
| `customer.search_contract` | **Kontrak pencarian customer kanonis (DB + LiveChat)**<br>Seam murni tokenisasi/normalisasi/escape LIKE + builder where Prisma untuk pencarian customer (nama, HP varian, nama anak, pushname, alamat root/pending, kartu customer_addresses, tracking iklan, ID pref alamat JSON) dan predikat in-memory setara. resolvePreferenceMatchedIds adalah helper SQL parameterized ($queryRaw, ESCAPE '!') satu seam untuk alamat JSON preferences (D7, tanpa migrasi). Dipakai customer.service dan conversation.service. | [`src/domain/customer-search.ts`](../src/domain/customer-search.ts) | `tokenizeCustomerSearch`, `phoneSearchVariants`, `escapeLikePattern`, `buildTokenFieldClauses`, `buildCustomerSearchWhere`, `matchesCustomerSearchInMemory`, `buildCustomerSearchWhereForConversation`, `resolvePreferenceMatchedIds` | [`customer-search-contract.test.ts`](../tests/unit/customer-search-contract.test.ts) |
| `data.spreadsheet_escape` | **Netralisasi formula spreadsheet**<br>Encoder sel CSV/Google Sheets yang menetralkan awalan formula (= + - @ TAB CR) untuk mencegah formula injection. | [`src/utils/spreadsheet-escape.ts`](../src/utils/spreadsheet-escape.ts) | `neutralizeFormula`, `escapeCsvCell`, `escapeSheetCell` | [`spreadsheet-escape.test.ts`](../tests/unit/spreadsheet-escape.test.ts) |
| `date.parse_indonesian` | **Parser tanggal bahasa Indonesia**<br>Parsing ekspresi tanggal bahasa alami Indonesia (hari, nama bulan teks/angka, relatif) menjadi objek Date standar. | [`src/utils/indonesian-date-parser.ts`](../src/utils/indonesian-date-parser.ts) | `parseIndonesianDate`, `parseHistoricalIndonesianDate`, `applyBookingTimeToDate` | [`indonesian-date-parser.test.ts`](../tests/unit/v3/indonesian-date-parser.test.ts) |
| `followup.holiday_scheduling` | **Kontrak & resolusi Mode Libur Follow-Up**<br>Parser konfigurasi libur tenant, resolver state (active/exit_pending/manual_expired), clamp jadwal ke hari buka pertama, dan epoch skema repeat 25/50/75 hari yang non-retroaktif. | [`src/config/followup-scheduling.ts`](../src/config/followup-scheduling.ts) | `parseFollowUpHolidayConfig`, `parseFollowUpHolidayInput`, `resolveFollowUpHolidayState`, `clampScheduledAtToPostHoliday`, `countWibDaysBetween`, `isRepeatSchemeEligible`, `NEXT_TREATMENT_SCHEME_EPOCH` | [`followup-holiday-state.test.ts`](../tests/unit/followup-holiday-state.test.ts) |
| `followup.provider_health` | **Kesehatan provider WhatsApp per tenant (suspend/probe follow-up)**<br>State persisten per tenant+provider (tabel whatsapp_provider_health) untuk kebijakan suspend/probe anti-flapping pengiriman follow-up: ALLOW/BLOCKED/PROBE, cooldown eksponensial, klaim probe atomik, dan alert transisi episode via last_alerted_at. Fail-open saat DB tidak tersedia. | [`src/services/whatsapp-provider-health.service.ts`](../src/services/whatsapp-provider-health.service.ts) | `WhatsappProviderHealthService`, `SendPermission`, `ProviderHealthSnapshot` | [`whatsapp-provider-health.test.ts`](../tests/unit/whatsapp-provider-health.test.ts) |
| `followup.schedule_allocator` | **Alokator slot follow-up beban-aware**<br>Membagi antrean follow-up ke slot jam kerja WIB secara deterministik, menghormati beban existing per hari, dan mengisi celah slot kosong untuk mencegah blasting. | [`src/services/followup-schedule-allocator.ts`](../src/services/followup-schedule-allocator.ts) | `allocateFollowUpSlots`, `loadFollowUpDailyLoad`, `loadFollowUpDailyLoadDetailed`, `getWibMinutes` | [`followup-schedule-allocator.test.ts`](../tests/unit/followup-schedule-allocator.test.ts) |
| `gesture.swipe` | **Fisika & klasifikasi gestur swipe kanonis**<br>Redaman eksponensial, dominansi sumbu, arah swipe, dan pemetaan kelas slide tab Ã¢â‚¬â€ murni tanpa DOM. | [`packages/admin-dashboard/src/utils/swipeGesture.ts`](../packages/admin-dashboard/src/utils/swipeGesture.ts) | `SWIPE_RATIO`, `EDGE_RATIO`, `TAB_SWIPE_MIN_PX`, `EDGE_OPEN_MIN_PX`, `EDGE_ZONE_PX`, `SWIPE_MAX_DURATION_MS`, `applyRubberBand`, `isDominantHorizontal`, `resolveSwipeDirection`, `slideClassFor` | [`swipe-gesture.test.ts`](../tests/unit/swipe-gesture.test.ts) |
| `infra.sse_lifecycle` | **Lifecycle koneksi Server-Sent Events (SSE)**<br>Seam tunggal pembuatan fungsi cleanup SSE yang idempoten: menghentikan heartbeat, melepas subscription hub, dan menutup socket hanya bila belum ditutup klien. Dipakai endpoint SSE admin Live Chat, staff Live Chat, dan Copilot. | [`src/utils/sse-lifecycle.ts`](../src/utils/sse-lifecycle.ts) | `createSseCleanup` | [`sse-lifecycle.test.ts`](../tests/unit/sse-lifecycle.test.ts) |
| `json.extract` | **Ekstraksi JSON dari output AI**<br>Mengekstrak blok JSON seimbang dari respons teks LLM yang mengandung markdown atau teks pelengkap. | [`src/utils/json-extract.ts`](../src/utils/json-extract.ts) | `extractBalancedJson`, `extractJsonContent`, `repairTruncatedJson` | [`json-extract.test.ts`](../tests/unit/json-extract.test.ts) |
| `landing.field_contract` | **Kontrak field landing**<br>Validasi dan sanitasi metaPixelId/whatsappNumber pada batas tulis dan render landing agar tidak masuk ke konteks script sebagai nilai bebas. | [`src/utils/landing-fields.ts`](../src/utils/landing-fields.ts) | `parseMetaPixelId`, `parseWhatsappNumber`, `sanitizePixelForRender`, `sanitizePhoneForRender` | [`landing-fields.test.ts`](../tests/unit/landing-fields.test.ts) |
| `livechat.serialize` | **Proyeksi DTO LiveChat**<br>Memetakan baris percakapan/kustomer/reservasi menjadi DTO LiveChat (badge reservasi, sumber lokasi, awaiting-reply) tanpa akses DB. | [`src/services/live-chat.serializer.ts`](../src/services/live-chat.serializer.ts) | `serializeLiveChatConversation`, `buildLiveChatLocationFields`, `buildLiveChatLocationOverrides` | [`livechat-payload-completeness.test.ts`](../tests/unit/livechat-payload-completeness.test.ts) |
| `livechat.thread_pagination` | **Paginasi dua arah thread pesan Live Chat**<br>Jendela fokus di sekitar pesan hasil pencarian dan paginasi dua arah (before/after) dengan penanda hasNewer/newestCursor, tenant-scoped dan tahan DB offline. | [`src/services/message-thread.service.ts`](../src/services/message-thread.service.ts) | `messageThreadService` | [`live-chat-paged-messages.test.ts`](../tests/unit/live-chat-paged-messages.test.ts) |
| `location.adequacy` | **Kecukupan, presisi, dan precedence lokasi tugas**<br>Resolver kanonis kecukupan/presisi/kepercayaan lokasi serta precedence titik tugas (pemilik koordinat) berbasis status; mencegah penurunan label & shareloc palsu. | [`src/domain/location-adequacy.ts`](../src/domain/location-adequacy.ts) | `resolveLocationAdequacy`, `resolveTaskLocationPrecedence`, `extractStaffVerifiedCoords`, `SAME_PLACE_TOLERANCE_M` | [`location-adequacy.test.ts`](../tests/unit/location-adequacy.test.ts) |
| `location.clinic_question` | **Klasifikasi pertanyaan lokasi klinik**<br>Mendeteksi apakah pesan customer menanyakan lokasi atau alamat klinik fisik. | [`src/utils/location-classifier.ts`](../src/utils/location-classifier.ts) | `isClinicLocationQuestion` | [`location-classifier.test.ts`](../tests/unit/location-classifier.test.ts) |
| `location.evidence_seam` | **Seam bukti lokasi (Maps URL, geo: URI, pin teks)**<br>Ekstraksi bukti lokasi sinkron tanpa jaringan dari teks bebas: link Google Maps, geo: URI (RFC 5870), dan pin koordinat teks, plus predikat anti-halusinasi/riwayat evidenceMatchesIncoming. Satu kontrak dipakai webhook, human enrichment, refresh lokasi, reservation lifecycle, dan calculate_delivery V3. | [`src/domain/location-evidence.ts`](../src/domain/location-evidence.ts) | `extractLocationEvidence`, `hasLocationEvidence`, `evidenceMatchesIncoming` | [`location-evidence-seam.test.ts`](../tests/unit/location-evidence-seam.test.ts) |
| `location.gps_tier` | **Pemilihan tier kandidat GPS**<br>Pemilih deterministik kandidat koordinat berdasarkan hierarki tier dan kebaruan dalam tier yang sama. | [`src/domain/gps-tier.ts`](../src/domain/gps-tier.ts) | `pickGpsTier` | [`location-ingest.test.ts`](../tests/unit/location-ingest.test.ts) |
| `location.heal_provenance` | **Healing provenance kartu lokasi (data)**<br>Skrip idempoten (default dry-run, tenant-scoped) untuk memperbaiki provenance 1-kartu yang cocok dengan pin WA pelanggan; audit trail, tanpa tulis last_used_at. | [`src/scripts/heal-single-card-provenance.ts`](../src/scripts/heal-single-card-provenance.ts) | `runHeal`, `hasWaGpsEvidence` | [`heal-single-card-provenance.test.ts`](../tests/unit/heal-single-card-provenance.test.ts) |
| `location.source_seam` | **Sumber & label lokasi kanonis (anti-siklus)**<br>Normalisasi sumber lokasi (gps_pin/manual_staff/estimated_area) dan label dinamis sebagai seam bersama domain/services untuk memutus siklus import (Plan Lokasi Kepercayaan v2.2). | [`src/domain/location-source.ts`](../src/domain/location-source.ts) | `resolveEffectiveLocationSource`, `resolveLocationSource`, `buildLocationSourceLabel`, `STAFF_VERIFIED_LOCATION_LABEL`, `FIELD_VERIFIED_LOCATION_LABEL` | [`staff-location-sync.test.ts`](../tests/unit/staff-location-sync.test.ts) |
| `location.task_navigation` | **Resolver navigasi tugas tunggal (pin GPS profil lebih baru)**<br>Satu resolver koordinat navigasi kartu tugas staf, itinerary berantai, dan departure watchdog: pin GPS profil terverifikasi yang lebih baru dari kartu boleh dipakai untuk NAVIGASI (penanda profile_newer_pin) tanpa me-relink alamat booking maupun tagihan (A-015). | [`src/domain/task-navigation.ts`](../src/domain/task-navigation.ts) | `resolveTaskNavCoords`, `TaskNavResolution`, `TaskAddressSource` | [`task-nav-pin-precedence.test.ts`](../tests/unit/task-nav-pin-precedence.test.ts) |
| `location.travel_duration` | **Estimasi durasi tempuh motor**<br>Estimasi durasi tempuh sepeda motor dari jarak km (kalibrasi + buffer) untuk kartu/itinerary staf. | [`src/utils/travel-duration.ts`](../src/utils/travel-duration.ts) | `estimateTravelDurationMinutes` | [`staff-location-sync.test.ts`](../tests/unit/staff-location-sync.test.ts) |
| `location.trip_progress` | **Rumus jarak, ETA, dan prediksi keterlambatan perjalanan**<br>Fungsi murni (tanpa I/O) untuk Haversine + ETA motor dan level keterlambatan; dipakai domain delay watchdog dan service trip tracking. | [`src/utils/trip-progress.ts`](../src/utils/trip-progress.ts) | `calculateTripProgress`, `calculateDelayStatus`, `isValidCoord`, `WIB_TIME_FORMATTER`, `DELAY_WARN_MIN`, `DELAY_CRITICAL_MIN` | [`staff-trip-arrival-and-delay.test.ts`](../tests/unit/staff-trip-arrival-and-delay.test.ts) |
| `location.trust_verification` | **Verifikasi lapangan lokasi (field_verified)**<br>Kontrak derivasi field_verified dari bukti GPS lapangan nyata (foto + GPS segar/valid + rumah sama) dan riwayat verifikasi. | [`src/domain/location-trust.ts`](../src/domain/location-trust.ts) | `deriveFieldVerification`, `hasFieldVerifiedGpsHistory` | [`staff-task-location-precedence.test.ts`](../tests/unit/staff-task-location-precedence.test.ts) |
| `log.date_key` | **Kunci tanggal nama file log harian**<br>Menghasilkan tanggal YYYY-MM-DD dari komponen lokal server untuk penamaan file log harian (llm-*.jsonl, app-*.log). | [`src/utils/log-date.ts`](../src/utils/log-date.ts) | `getLogDateString` | [`log-date.test.ts`](../tests/unit/log-date.test.ts) |
| `log.staff_rejection` | **Logging penolakan bisnis rute staf**<br>Logging terstruktur ke console.warn untuk penolakan bisnis (HTTP 400) rute staf agar otomatis diserap ke logs/app-YYYY-MM-DD.log. | [`src/utils/staff-rejection-log.ts`](../src/utils/staff-rejection-log.ts) | `logStaffRejection` | [`staff-rejection-log.test.ts`](../tests/unit/staff-rejection-log.test.ts) |
| `loyalty.calculator` | **Kalkulator domain murni Loyalty Program**<br>Perhitungan deterministik posisi siklus, sisa pool diskon [10, 20, 30], kelayakan ulang tahun anak (WIB), aturan geser pool urut naik, dan potongan khusus subtotal treatment. | [`src/domain/loyalty-calculator.ts`](../src/domain/loyalty-calculator.ts) | `computeLoyaltyState`, `calculateLoyaltyDiscountAmount`, `normalizeLoyaltyPhone` | [`loyalty-calculator.test.ts`](../tests/unit/loyalty-calculator.test.ts) |
| `loyalty.guidance` | **Pemilih Panduan Artikel KalaWeb Berbasis Usia**<br>Pencocokan murni artikel KalaWeb terhadap usia anak (bulan) dan tahap ibu dengan Strict Relevance Gate anti-spam. | [`src/domain/loyalty-guidance.ts`](../src/domain/loyalty-guidance.ts) | `computeChildAgeMonths`, `selectGuidanceArticles` | [`loyalty-guidance.test.ts`](../tests/unit/loyalty-guidance.test.ts) |
| `loyalty.service` | **Service Layer & Ledger Loyalty Program**<br>Orkestrasi ledger LoyaltyRedemption (PENDING/CONFIRMED/VOIDED), anti-over-redemption atomik, baseline kartu offline, dan query publik/admin loyalty. | [`src/services/loyalty.service.ts`](../src/services/loyalty.service.ts) | `loyaltyService` | [`loyalty-service.test.ts`](../tests/unit/loyalty-service.test.ts) |
| `migration.staging` | **Akses data staging migrasi & FAQ**<br>Query tenant-scoped untuk antrean staging migrasi legacy, LTV customer, serta staging FAQ medis/umum (termasuk batch chunk anti N+1). | [`src/services/migration-staging.service.ts`](../src/services/migration-staging.service.ts) | `listLegacyStaging`, `listLegacyStagingByStatus`, `updateLegacyStagingStatus`, `bulkApproveStagingPurchases`, `countTenantConversations`, `clearPendingFaqStaging`, `deleteAllFaqStaging`, `listFaqStaging`, `reviewMedicalFaqStaging`, `reviewGeneralFaqStaging` | [`migration-staging.test.ts`](../tests/unit/migration-staging.test.ts) |
| `phone.normalize` | **Normalisasi nomor telepon Indonesia**<br>Normalisasi nomor HP format Indonesia (08x, +628x, 628x) ke format 628x standar atau E164. | [`src/utils/phone-normalizer.ts`](../src/utils/phone-normalizer.ts) | `normalizePhoneID`, `normalizePhoneToE164` | [`security-and-parsing-helpers.test.ts`](../tests/unit/security-and-parsing-helpers.test.ts) |
| `pii.mask_phone` | **Masking nomor telepon (PII)**<br>Menyensor nomor HP untuk log internal, audit trail, dan tampilan staf. | [`src/utils/pii-masker.ts`](../src/utils/pii-masker.ts) | `maskPhoneNumber`, `maskPhoneInText`, `maskPhoneWithTenantSuffix` | [`staff-chat-pii-masker.test.ts`](../tests/unit/staff-chat-pii-masker.test.ts) |
| `queue.job_age_gate` | **Gerbang umur job antrean (anti-replay)**<br>Menentukan apakah job antrean pesan sudah kedaluwarsa dan harus dibuang tanpa diproses (insiden replay job test 2026-12-14, #386). Ambang default 6 jam via env QUEUE_JOB_MAX_AGE_MS; timestamp tidak valid/masa depan fail-safe ke memproses. | [`src/utils/queue-job-age.ts`](../src/utils/queue-job-age.ts) | `resolveQueueJobMaxAgeMs`, `isQueueJobStale` | [`queue-job-age-gate.test.ts`](../tests/unit/queue-job-age-gate.test.ts) |
| `rbac.role_module_scopes` | **Kebijakan Layer 1 RBAC & derivasi scope custom role**<br>Sumber kebenaran tunggal daftar batas keamanan Layer 1 RBAC (Super Admin only/write-only/restricted sub-paths) dan pemetaan deterministik modul UI ke role_api_scopes tanpa I/O. | [`src/domain/role-module-scopes.ts`](../src/domain/role-module-scopes.ts) | `SUPER_ADMIN_ONLY_PREFIXES`, `SETTINGS_READ_ALLOWLIST`, `SUPER_ADMIN_WRITE_PREFIXES`, `SUPER_ADMIN_RESTRICTED_SUBPATHS`, `SUPER_ADMIN_ONLY_MODULE_PATHS`, `BASELINE_STAFF_API_SCOPES`, `MODULE_PATH_TO_API_SCOPES`, `isScopeFullyBlockedByLayer1`, `deriveApiScopesForAllowedPaths` | [`rbac-route-contract-matrix.test.ts`](../tests/unit/rbac-route-contract-matrix.test.ts) |
| `regex.escape` | **Escape string untuk ekspresi reguler**<br>Meng-escape karakter khusus regex (.*+?^${}()|[\]) agar aman digunakan di RegExp dinamis. | [`src/utils/regex-escape.ts`](../src/utils/regex-escape.ts) | `escapeRegex` | [`regex-escape.test.ts`](../tests/unit/regex-escape.test.ts) |
| `reservation.legacy_payment_audit` | **Klasifikasi & rencana resolusi anomali pembayaran lama**<br>Domain murni klasifikasi anomali payment_verified_at/purchase_occurred_at legacy (VERIFIED_EVIDENCE/PROOF_PENDING_REVIEW/UNVERIFIED_LEGACY/CONFLICT), rekomendasi, validasi allowlist, dan evaluasi apply/rollback deterministik. Tanpa I/O. | [`src/domain/legacy-payment-audit.ts`](../src/domain/legacy-payment-audit.ts) | `classifyLegacyPaymentRow`, `evaluateLegacyApplyDecision`, `validateAllowlistFile`, `isLegacyPaymentAuditTarget`, `buildAllowlistRowHash`, `parseAuditPayload`, `buildCsv` | [`legacy-payment-audit.test.ts`](../tests/unit/legacy-payment-audit.test.ts) |
| `reservation.payment_evaluation` | **Evaluasi status pembayaran reservasi**<br>Menentukan status evaluasi pembayaran dan snapshot ongkir reservasi secara kanonis (murni, tanpa I/O). | [`src/domain/payment-expected.ts`](../src/domain/payment-expected.ts) | `resolveReservationPaymentEvaluation`, `resolveDeliveryFeeSnapshot` | *Belum ada (Fase lanjutan)* |
| `reservation.payment_response` | **Response wrapper evaluasi pembayaran reservasi**<br>Menyematkan hasil kalkulasi paymentEvaluation ke dalam payload respons reservasi admin. | [`src/routes/admin/shared/reservation-response.ts`](../src/routes/admin/shared/reservation-response.ts) | `withPaymentEvaluation` | [`reservation-payment-response.test.ts`](../tests/unit/reservation-payment-response.test.ts) |
| `reservation.payment_state` | **State pembayaran reservasi (verifikasi kasir)**<br>Seam kanonis state kasir reservasi: LUNAS_TERVERIFIKASI hanya bila payment_verified_at ada; bukti pending/anomali lama => PERLU_VERIFIKASI; selain itu TAGIH_DI_TEMPAT. Pure domain, tanpa I/O. | [`src/domain/reservation-payment.ts`](../src/domain/reservation-payment.ts) | `isReservationPaid`, `getPaymentDisplayStatus`, `getPaymentDisplayLabel`, `isPaymentVerified`, `hasSubmittedProofEvidence`, `isLegacyUnverifiedPayment`, `getReservationPaymentState` | [`reservation-payment-state.test.ts`](../tests/unit/reservation-payment-state.test.ts) |
| `reservation.payment_verification` | **Verifikasi bukti pembayaran reservasi**<br>Seam kanonis verifikasi pembayaran transfer/non-tunai: simpan bukti permanen, hitung tagihan kanonis (GROSS), catat pembayaran tanpa mengubah status kunjungan, audit tenant-aware Ã¢â‚¬â€ tanpa akses Prisma di route. | [`src/services/reservation-payment-verification.service.ts`](../src/services/reservation-payment-verification.service.ts) | `verifyReservationPayment` | [`admin-verify-payment.test.ts`](../tests/integration/admin-verify-payment.test.ts) |
| `schedule.overlap` | **Deteksi tumpang tindih slot jadwal**<br>Menghitung durasi efektif dan memeriksa tumpang-tindih interval reservasi atau janji temu. | [`src/services/slot-overlap.service.ts`](../src/services/slot-overlap.service.ts) | `effectiveDuration`, `intervalsOverlap` | [`slot-overlap-parity.test.ts`](../tests/unit/slot-overlap-parity.test.ts) |
| `security.inbound_event_dedup` | **Klaim sekali-pakai event inbound non-pesan**<br>Dedup idempoten untuk event webhook yang dimutasi sebelum jalur idempotensi pesan (reaction, ack): klaim SET NX di DistributedKv dengan fallback memori, TTL 10 menit. | [`src/services/inbound-event-dedup.service.ts`](../src/services/inbound-event-dedup.service.ts) | `inboundEventDedup` | [`f8-reaction-dedup.test.ts`](../tests/unit/f8-reaction-dedup.test.ts) |
| `security.script_escape` | **Escaping konteks script HTML**<br>Escaping nilai dinamis yang disisipkan ke dalam <script>: netralkan </script>, <, >, &, dan U+2028/2029 tanpa merusak JSON JavaScript. | [`src/utils/script-escape.ts`](../src/utils/script-escape.ts) | `escapeScriptText`, `jsStringLiteral`, `safeJsonForScript` | [`script-escape.test.ts`](../tests/unit/script-escape.test.ts) |
| `security.tenant_id` | **Validasi identitas tenant kanonik**<br>Pola tenant id kanonik dan guard untuk mencegah traversal/path injection saat tenant dipakai sebagai komponen path, kunci cache, atau filter query. | [`src/utils/tenant-id.ts`](../src/utils/tenant-id.ts) | `TENANT_ID_PATTERN`, `isValidTenantId`, `assertValidTenantId` | [`tenant-id.test.ts`](../tests/unit/tenant-id.test.ts) |
| `staff.delay_watchdog_config` | **Resolusi konfigurasi delay watchdog per-tenant**<br>Resolver konfigurasi delay watchdog tenant-aware dengan TTL cache 5 menit dan fallback deterministik ke StaffScorecardPolicy atau default 30 menit. | [`src/config/delay-watchdog-config.ts`](../src/config/delay-watchdog-config.ts) | `getDelayWatchdogSettings`, `clearDelayWatchdogCache`, `DEFAULT_DELAY_WATCHDOG_SETTINGS` | [`delay-watchdog-config.test.ts`](../tests/unit/delay-watchdog-config.test.ts) |
| `staff.delay_watchdog_domain` | **Prediksi keterlambatan dan deadline keberangkatan staf**<br>Domain murni untuk menentukan origin leg (rumah vs tugas sebelumnya), deadline keberangkatan, dan prediksi keterlambatan (on_time, warning, critical) tanpa I/O. | [`src/domain/delay-watchdog.ts`](../src/domain/delay-watchdog.ts) | `resolveLegOrigin`, `computeDepartureDeadline`, `etaMinutesTo`, `predictTaskDelay`, `computeItineraryDelays` | [`delay-watchdog-domain.test.ts`](../tests/unit/delay-watchdog-domain.test.ts) |
| `staff.departure_watchdog_service` | **Service watchdog keterlambatan & notifikasi admin**<br>Evaluasi jadwal hari ini untuk deteksi keterlambatan staf serta pengiriman notifikasi WhatsApp ke nomor admin resmi dengan audit trail. | [`src/services/staff-departure-watchdog.service.ts`](../src/services/staff-departure-watchdog.service.ts) | `StaffDepartureWatchdogService`, `staffDepartureWatchdogService` | [`staff-departure-watchdog.test.ts`](../tests/unit/staff-departure-watchdog.test.ts) |
| `staff.otw_departure` | **Kontrak keberangkatan OTW: kirim dulu, peta kemudian**<br>Urutan pengiriman OTW dengan batas tunggu 10 detik (bukan fire-and-forget), penyusunan payload ETA/GPS, keputusan kirim-ulang antrean pending berbasis jendela waktu server, dan kunci idempotensi per percobaan keberangkatan. Murni tanpa DOM/jaringan. | [`packages/admin-dashboard/src/pages/staff/otwDeparture.ts`](../packages/admin-dashboard/src/pages/staff/otwDeparture.ts) | `OTW_SEND_DEADLINE_MS`, `buildOtwPayload`, `sendOtwWithDeadline`, `resolveFlushDecision`, `createOtwRequestId`, `describeOtwError` | [`otw-departure.test.ts`](../tests/unit/otw-departure.test.ts) |
| `staff.payment_proof` | **Lampiran bukti bayar staf (tanpa mutasi kasir)**<br>Seam kanonis unggah bukti bayar oleh staf: validasi akses tenant/staf, tolak state TAGIH_DI_TEMPAT, izinkan LUNAS/ PERLU_VERIFIKASI, simpan bukti permanen, update hanya proof_url, audit STAFF_UPLOAD_PAYMENT_PROOF. | [`src/services/staff-payment-proof.service.ts`](../src/services/staff-payment-proof.service.ts) | `attachStaffPaymentProof` | [`staff-payment-proof-upload.test.ts`](../tests/integration/staff-payment-proof-upload.test.ts) |
| `staff.reservation_access` | **Guard akses reservasi staf (tenant + anti-IDOR)**<br>Memuat reservasi dan menegakkan isolasi tenant serta kepemilikan bidan sebelum rute staf memproses perjalanan. | [`src/services/staff-reservation-access.service.ts`](../src/services/staff-reservation-access.service.ts) | `loadAuthorizedReservation` | [`staff-delay-notify.test.ts`](../tests/integration/staff-delay-notify.test.ts) |
| `staff.scorecard_domain` | **Domain penilaian bidan (bobot, komponen, grade)**<br>Perhitungan deterministik ketepatan waktu, volume kunjungan, kelayakan retensi, komposisi bobot, dan grade A-E. Tanpa I/O; komponen yang sampelnya kurang dikeluarkan dan bobotnya dinormalisasi. | [`src/domain/staff-scorecard.ts`](../src/domain/staff-scorecard.ts) | `computePunctuality`, `computeVolume`, `evaluateRetentionEligibility`, `composeScore`, `gradeFromScore`, `validateWeights`, `DEFAULT_SCORECARD_WEIGHTS`, `DEFAULT_GRADE_THRESHOLDS` | [`staff-scorecard-domain.test.ts`](../tests/unit/staff-scorecard-domain.test.ts) |
| `staff.scorecard_policy` | **Policy penilaian bidan (versioned)**<br>Validasi dan penyimpanan policy bobot, ambang waktu, target kunjungan, dan grade. Fallback default saat basis data offline; setiap perubahan menjadi versi baru yang tercatat di audit. | [`src/services/staff-scorecard.service.ts`](../src/services/staff-scorecard.service.ts) | `validateStaffScorecardPolicy`, `StaffScorecardService` | [`staff-scorecard-policy.test.ts`](../tests/integration/staff-scorecard-policy.test.ts) |
| `staff.staff_role` | **Predikat peran staf dan gerbang isolasi alert**<br>Predikat supervisor dan gerbang penerimaan alert staf (fail-closed untuk alert tanpa pemilik) tanpa I/O. | [`src/domain/staff-role.ts`](../src/domain/staff-role.ts) | `isStaffSupervisorRole`, `canReceiveStaffAlert` | [`staff-role-alert-delivery.test.ts`](../tests/unit/staff-role-alert-delivery.test.ts) |
| `staff.visit_evidence` | **Kontrak bukti kedatangan kunjungan**<br>Jendela bukti deterministik (jadwal s.d. min(tiba, durasi+buffer)), penyusunan bukti TAP/OTW/PHOTO/CHAT, dan kandidat chat yang wajib direview. Tanpa menulis arrived_at. | [`src/domain/visit-evidence.ts`](../src/domain/visit-evidence.ts) | `resolveEvidenceWindow`, `buildVisitEvidence`, `hasVisitEvidence`, `DEFAULT_WINDOW_BUFFER_MINUTES` | [`visit-evidence.test.ts`](../tests/unit/visit-evidence.test.ts) |
| `tenant.resolve` | **Resolusi ID tenant admin**<br>Mendapatkan tenant_id dari request Fastify admin secara aman dengan fallback DEFAULT_TENANT_ID. | [`src/routes/admin/settings-helpers.ts`](../src/routes/admin/settings-helpers.ts) | `resolveTenantId`, `requireTenantId` | *Belum ada (Fase lanjutan)* |
| `tenant.scope` | **Isolasi tenant pembacaan baris**<br>Gerbang kanonis yang hanya mengembalikan baris milik tenant pemanggil (atau baris tanpa tenant_id/data lama), dan menolak baris milik tenant lain. | [`src/utils/tenant-scope.ts`](../src/utils/tenant-scope.ts) | `tenantScopedRow` | [`tenant-scope.test.ts`](../tests/unit/tenant-scope.test.ts) |
| `text.strip_edges` | **Pembersihan tepi token kata utuh**<br>Membuang karakter non-alfanumerik (a-z, 0-9) di awal dan akhir token hasil split spasi sebelum dicocokkan dengan himpunan kata. | [`src/utils/text-edge.ts`](../src/utils/text-edge.ts) | `stripNonAlnumEdges` | [`text-edge.test.ts`](../tests/unit/text-edge.test.ts) |
| `time.wib` | **Waktu Indonesia Barat (WIB)**<br>Operasi waktu dan tanggal berbasis WIB (UTC+7), offset milidetik, konversi UTC, dan batasan hari WIB. | [`src/utils/wib-time.ts`](../src/utils/wib-time.ts) | `WIB_OFFSET_MS`, `getWibNow`, `wibDayBoundsUtc`, `formatWibTime`, `wibDayRangeToUtc`, `formatWibDateYYYYMMDD`, `getWibDayName` | [`wib-time-consolidation.test.ts`](../tests/unit/wib-time-consolidation.test.ts) |
| `treatment.catalog_value` | **Resolusi nilai treatment dari katalog**<br>Mencari harga treatment (promo/original) dari katalog tenant dengan pencocokan alias, bundle, multi-item, dan fallback kategori Ã¢â‚¬â€ tanpa DB langsung. | [`src/services/treatment-value.service.ts`](../src/services/treatment-value.service.ts) | `resolveTreatmentValue` | [`capi-value-no-hardcode.test.ts`](../tests/unit/capi-value-no-hardcode.test.ts) |
| `ui.day_schedule_layout` | **Mesin layout jadwal harian kanonis (cluster, lane, menit ke piksel)**<br>Satu-satunya mesin penyusun event jadwal harian: clustering tumpang-tindih, pembagian lane side-by-side, konversi menit ke piksel, geser tanggal WIB, filter bidan, dan pilihan label kartu per varian - dipakai sidebar LiveChat, modal jadwal, dan halaman Reservations. Dilarang menulis ulang clustering/lane di komponen. | [`packages/admin-dashboard/src/utils/staffTimeline.ts`](../packages/admin-dashboard/src/utils/staffTimeline.ts) | `buildDayGridEvents`, `toDayGridRect`, `buildStaffFilterOptions`, `shiftDateKey`, `filterEventsByStaff`, `selectCardLabels` | [`staff-timeline-slots.test.ts`](../tests/unit/staff-timeline-slots.test.ts) |
| `ui.panel_resize` | **Geometri resize panel samping kanonis**<br>Batas minimum/maksimum lebar panel kanan, pembatasan terhadap viewport, dan konversi gerak drag ke lebar panel - murni tanpa DOM. | [`packages/admin-dashboard/src/utils/panelResize.ts`](../packages/admin-dashboard/src/utils/panelResize.ts) | `RIGHT_SIDEBAR_DEFAULT_WIDTH`, `RIGHT_SIDEBAR_MIN_WIDTH`, `RIGHT_SIDEBAR_MAX_WIDTH`, `clampRightSidebarWidth`, `widthFromDrag` | [`panel-resize.test.ts`](../tests/unit/panel-resize.test.ts) |
| `whatsapp.chat_pagination` | **Paginasi daftar chat WAHA**<br>Mengambil seluruh chat WAHA dengan limit/offset eksplisit (default WAHA hanya 20 chat per halaman) plus guard anti-infinite-loop, dedupe id, callback pembatalan/progres, batas aman maxChats, dan jeda antar halaman. Dipakai oleh WahaClient.getAllChats. | [`src/integrations/waha/chat-pagination.ts`](../src/integrations/waha/chat-pagination.ts) | `collectAllChats` | [`waha-chat-pagination.test.ts`](../tests/unit/waha-chat-pagination.test.ts) |
| `whatsapp.message_id` | **Validasi & klasifikasi format WhatsApp Message ID**<br>Leaf util murni tanpa I/O untuk validasi format message ID reply_to per provider (WAHA serialized vs WABA wamid) dan deteksi error format ID untuk fallback fail-open. | [`src/utils/whatsapp-message-id.ts`](../src/utils/whatsapp-message-id.ts) | `isValidReplyToForProvider`, `isReplyIdFormatError` | [`whatsapp-message-id.test.ts`](../tests/unit/whatsapp-message-id.test.ts) |
| `whatsapp.pin_state_domain` | **Normalisasi status pin WhatsApp (domain pin-state)**<br>Normalisasi nilai pinned WAHA (timestamp ms/detik, null/0 = lepas, kunci absen/negatif/NaN = tidak diketahui), konstruksi JID target PN/LID dari nomor customer, dan resolusi baris otoritatif dengan prioritas LID lalu PN. Murni tanpa I/O. | [`src/domain/pin-state.ts`](../src/domain/pin-state.ts) | `NormalizedWahaPin`, `normalizeWahaPinnedValue`, `buildPinTargetJids`, `resolveAuthoritativePinRow` | [`pin-state.test.ts`](../tests/unit/pin-state.test.ts) |
| `whatsapp.pin_sync_service` | **Sinkronisasi status pin WhatsApp targeted per percakapan**<br>Refresh & pre-check status pin satu percakapan dari WAHA secara targeted per tenant (getWahaClientForTenant, single-flight read, cache LID TTL): flag OFF/provider WABA = disabled tanpa panggilan WAHA; refresh menerapkan hasil lewat CAS conversationService.applyExternalPinState + grace lalu SSE conversation.updated; pre-check read-only tanpa grace/tulis/SSE. Tanpa scan daftar chat dan tanpa cron/polling. | [`src/services/pin-sync.service.ts`](../src/services/pin-sync.service.ts) | `PinSyncService`, `PinRefreshResult`, `PinPrecheckResult`, `pinSyncService` | [`conversation-pin-refresh.test.ts`](../tests/unit/conversation-pin-refresh.test.ts) |
| `whatsapp.send_failure` | **Klasifikasi kegagalan kirim WhatsApp kanonis**<br>Klasifier murni kegagalan kirim WAHA/WABA menjadi PROVIDER_DOWN/RATE_LIMIT/RECIPIENT_INVALID/CONTENT_REJECTED/CUTOFF/UNKNOWN dengan httpStatus & retryable Ã¢â‚¬â€ satu seam agar driver tidak membuang status HTTP dan worker follow-up dapat membedakan gangguan provider dari kesalahan item. | [`src/integrations/whatsapp/send-failure.ts`](../src/integrations/whatsapp/send-failure.ts) | `classifySendFailure`, `SendFailureKind`, `NormalizedSendFailure` | [`whatsapp-send-failure-classifier.test.ts`](../tests/unit/whatsapp-send-failure-classifier.test.ts) |

## 2. Rincian Modul & Aturan Guardrail

### `address.active_location` — Resolver alamat aktif treatment (kartu reservasi aktif -> primary -> root)

- **Deskripsi:** Seam domain murni (tanpa I/O) untuk memilih reservasi treatment aktif paling relevan (OTW aktif, lalu prioritas status, booking_date terdekat, created_at terbaru, id) dan meresolusikan tampilan alamat yang dipakai treatment. Prioritas sumber: kartu alamat reservasi aktif, lalu kartu primary, lalu root customer/preferences. Dipakai panel detail customer (GET /customers/:id) dan dispatch trip.
- **File Kanonis:** [`src/domain/customer-address/active-location.ts`](../src/domain/customer-address/active-location.ts)
- **Ekspor Kanonis:** `resolveCustomerAddressView`, `selectActiveTreatmentReservation`, `CustomerAddressView`, `CustomerAddressSource`
- **Simbol Terlarang di Luar Kanonis:** `resolveCustomerAddressView`, `selectActiveTreatmentReservation`
- **File yang Diizinkan:** `src/domain/customer-address/active-location.ts`, `src/domain/customer-address/index.ts`
- **File Test:** [`tests/unit/active-location-resolver.test.ts`](../tests/unit/active-location-resolver.test.ts)

### `address.root_projection` — Proyeksi kartu alamat primary ke root Customer

- **Deskripsi:** Fungsi domain murni (tanpa I/O) yang memproyeksikan kartu alamat primary (SSOT customer_addresses) ke kolom root Customer dan preferences alamat. Mencegah data hibrida: nilai kartu dipakai apa adanya (termasuk null). Jika titik kartu sama dengan root (toleransi 1e-6), distance_km/ongkir/location_source null pada kartu dipertahankan dari root. Hasil changed:false bila tidak ada perubahan (idempoten).
- **File Kanonis:** [`src/domain/customer-address/root-projection.ts`](../src/domain/customer-address/root-projection.ts)
- **Ekspor Kanonis:** `buildRootProjectionFromPrimary`, `RootProjectionColumns`, `RootProjectionPreferences`, `RootProjectionResult`
- **Simbol Terlarang di Luar Kanonis:** `buildRootProjectionFromPrimary`
- **File yang Diizinkan:** `src/domain/customer-address/root-projection.ts`, `src/domain/customer-address/index.ts`
- **File Test:** [`tests/unit/customer-address-root-projection.test.ts`](../tests/unit/customer-address-root-projection.test.ts)

### `ai.copilot_quota` — Kuota admission Copilot per principal

- **Deskripsi:** Bucket 6 request/menit per principal (staf, sesi admin, atau API key) yang dipakai bersama oleh /chat dan /stream; identitas header klien tidak boleh menjadi principal.
- **File Kanonis:** [`src/services/copilot/copilot-quota.ts`](../src/services/copilot/copilot-quota.ts)
- **Ekspor Kanonis:** `checkCopilotQuota`, `copilotPrincipalKey`, `resetCopilotQuota`
- **Simbol Terlarang di Luar Kanonis:** `checkCopilotQuota`, `copilotPrincipalKey`
- **File yang Diizinkan:** `src/services/copilot/copilot-quota.ts`
- **File Test:** [`tests/unit/f6-copilot-contract.test.ts`](../tests/unit/f6-copilot-contract.test.ts)

### `ai.copilot_token_budget` — Anggaran token Copilot per turn dan harian

- **Deskripsi:** Plafon 20k token/turn dan 500k token/hari/tenant (env-overridable) dengan agregasi llm_audit_logs terbatas task_type AI_COPILOT_CHAT dan lantai in-memory saat buffer audit belum ter-flush atau DB offline.
- **File Kanonis:** [`src/services/copilot/copilot-budget.ts`](../src/services/copilot/copilot-budget.ts)
- **Ekspor Kanonis:** `assertCopilotDailyBudget`, `estimateTurnTokens`, `getCopilotDailyTokensUsed`, `maxTokensPerDay`, `maxTokensPerTurn`, `recordCopilotTokens`, `resetCopilotBudgetCache`
- **Simbol Terlarang di Luar Kanonis:** `assertCopilotDailyBudget`, `getCopilotDailyTokensUsed`, `recordCopilotTokens`
- **File yang Diizinkan:** `src/services/copilot/copilot-budget.ts`
- **File Test:** [`tests/unit/f6-copilot-budget.test.ts`](../tests/unit/f6-copilot-budget.test.ts)

### `analytics.baseline_settings` — Konfigurasi baseline analitik tenant-aware

- **Deskripsi:** Pengaturan jendela bulan, mode weekday/kalender, dan moving average smoothing per tenant dengan normalisasi ketat dan cache memori 5 menit.
- **File Kanonis:** [`src/config/analytics-baseline.ts`](../src/config/analytics-baseline.ts)
- **Ekspor Kanonis:** `getAnalyticsBaselineSettings`, `normalizeAnalyticsBaselineSettings`, `resolveBaselineSettingsForRequest`, `ALLOWED_BASELINE_MONTHS`
- **Simbol Terlarang di Luar Kanonis:** `getAnalyticsBaselineSettings`
- **File yang Diizinkan:** `src/config/analytics-baseline.ts`
- **File Test:** [`tests/unit/analytics-baseline-config.test.ts`](../tests/unit/analytics-baseline-config.test.ts)

### `analytics.daily_baseline` — Perhitungan kurva baseline multi-bulan & profil kepadatan harian (domain murni)

- **Deskripsi:** Perhitungan statistik baseline multi-bulan (weekday atau kalender moving average), komparasi bulan lalu, dan profil distribusi hari-sepekan (SeninÃ¢â‚¬â€œMinggu) serta per-tanggal (1Ã¢â‚¬â€œ31) untuk analitik tren tanpa I/O.
- **File Kanonis:** [`src/domain/daily-baseline.ts`](../src/domain/daily-baseline.ts)
- **Ekspor Kanonis:** `buildDailyBaseline`, `computeCumulativeAndForecast`, `daysInMonth`, `wibDateParts`, `AnalyticsProfiles`, `WeekdayProfileItem`, `DayOfMonthProfileItem`
- **Simbol Terlarang di Luar Kanonis:** `buildDailyBaseline`
- **File yang Diizinkan:** `src/domain/daily-baseline.ts`
- **File Test:** [`tests/unit/daily-baseline.test.ts`](../tests/unit/daily-baseline.test.ts)

### `analytics.financial_targets` — Resolusi target finansial bulanan per-tenant

- **Deskripsi:** Resolver target omset dan booking bulanan tenant-aware dari Tenant.settings dengan cache 5 menit dan fallback aman.
- **File Kanonis:** [`src/config/financial-targets.ts`](../src/config/financial-targets.ts)
- **Ekspor Kanonis:** `getFinancialTargets`, `clearFinancialTargetsCache`, `DEFAULT_FINANCIAL_TARGETS`
- **Simbol Terlarang di Luar Kanonis:** `getFinancialTargets`, `clearFinancialTargetsCache`
- **File yang Diizinkan:** `src/config/financial-targets.ts`
- **File Test:** [`tests/unit/financial-targets-config.test.ts`](../tests/unit/financial-targets-config.test.ts)

### `analytics.revenue_contract` — Kontrak kanonis revenue dan analitik dashboard

- **Deskripsi:** Definisi tipe RevenueBasis, RevenueStatusFilter, RevenueQuery, RevenueAmounts, RevenueBasisMeta, dan helper filter status serta metadata basis analitik.
- **File Kanonis:** [`src/domain/analytics-contract.ts`](../src/domain/analytics-contract.ts)
- **Ekspor Kanonis:** `RevenueBasis`, `RevenueStatusFilter`, `RevenueQuery`, `RevenueAmounts`, `RevenueBasisMeta`, `DEFAULT_REVENUE_QUERY`, `isRevenueStatusIncluded`, `describeRevenueBasis`, `buildRevenueBasisMeta`
- **Simbol Terlarang di Luar Kanonis:** `isRevenueStatusIncluded`, `describeRevenueBasis`
- **File yang Diizinkan:** `src/domain/analytics-contract.ts`, `src/services/revenue-analytics.service.ts`
- **File Test:** [`tests/unit/analytics-contract.test.ts`](../tests/unit/analytics-contract.test.ts)

### `capi.event_id` — Kontrak kanonis event_id server Meta CAPI

- **Deskripsi:** Satu rumus event_id untuk pengiriman CAPI dan preview antrean admin: deterministik Purchase, trackingCode murni untuk event browser, CTWA, dan bucket per jam untuk event organik (bukan created_at).
- **File Kanonis:** [`src/services/capi-event-id.ts`](../src/services/capi-event-id.ts)
- **Ekspor Kanonis:** `buildServerEventId`
- **Simbol Terlarang di Luar Kanonis:** `buildServerEventId`
- **File yang Diizinkan:** `src/services/capi-event-id.ts`
- **File Test:** [`tests/unit/capi-event-id-contract.test.ts`](../tests/unit/capi-event-id-contract.test.ts)

### `capi.pure_helpers` — Helper murni Meta Conversions API

- **Deskripsi:** Transformasi deterministik nilai CAPI, format _fbc, hash SHA-256, decrypt token, kanonikalisasi landing URL, ekstraksi nominal template, dan event_id Purchase Ã¢â‚¬â€ tanpa I/O.
- **File Kanonis:** [`src/services/capi.helpers.ts`](../src/services/capi.helpers.ts)
- **Ekspor Kanonis:** `maskName`, `parseCapiValue`, `formatMetaFbc`, `sha256Hash`, `decryptCapiToken`, `resolveCanonicalLandingUrl`, `extractValueByFormat`, `normalizeCapiMatchingGeo`, `buildDeterministicPurchaseEventId`, `buildLegacyPurchaseEventId`
- **Simbol Terlarang di Luar Kanonis:** `maskName`, `parseCapiValue`, `formatMetaFbc`, `sha256Hash`, `decryptCapiToken`, `resolveCanonicalLandingUrl`, `extractValueByFormat`, `normalizeCapiMatchingGeo`, `buildDeterministicPurchaseEventId`, `buildLegacyPurchaseEventId`
- **File yang Diizinkan:** `src/services/capi.helpers.ts`
- **File Test:** [`tests/unit/capi-value-guard.test.ts`](../tests/unit/capi-value-guard.test.ts)

### `capi.user_data_contract` — Kontrak sanitasi user_data Meta CAPI

- **Deskripsi:** Sanitasi per-field customUserData untuk Meta CAPI: wajib hash SHA-256 + E.164 untuk field PII, tolak IP privat & external_id sintetis, validasi WABA tenant, dan drop key tak dikenal.
- **File Kanonis:** [`src/services/capi-user-data-contract.ts`](../src/services/capi-user-data-contract.ts)
- **Ekspor Kanonis:** `sanitizeCustomUserData`
- **Simbol Terlarang di Luar Kanonis:** `sanitizeCustomUserData`
- **File yang Diizinkan:** `src/services/capi-user-data-contract.ts`
- **File Test:** [`tests/unit/capi-user-data-contract.test.ts`](../tests/unit/capi-user-data-contract.test.ts)

### `child.display_selection` — Pemilihan anak kanonis untuk tampilan (reservasi vs profil customer)

- **Deskripsi:** Seam domain murni pemilihan anak: anak yang terdaftar pada reservasi menjadi sumber kebenaran, anak profil customer hanya fallback untuk reservasi lama tanpa tautan; dedupe ternormalisasi + current_age via computeCurrentAge. Dipakai kartu tugas staf, Sheets sync, dan dispatch trip tanpa siklus import service.
- **File Kanonis:** [`src/domain/child-display.ts`](../src/domain/child-display.ts)
- **Ekspor Kanonis:** `selectTaskChildren`, `StaffTaskChild`, `SelectableChild`
- **Simbol Terlarang di Luar Kanonis:** `selectTaskChildren`
- **File yang Diizinkan:** `src/domain/child-display.ts`
- **File Test:** [`tests/unit/reservation-child-fallback.test.ts`](../tests/unit/reservation-child-fallback.test.ts)

### `customer.search_contract` — Kontrak pencarian customer kanonis (DB + LiveChat)

- **Deskripsi:** Seam murni tokenisasi/normalisasi/escape LIKE + builder where Prisma untuk pencarian customer (nama, HP varian, nama anak, pushname, alamat root/pending, kartu customer_addresses, tracking iklan, ID pref alamat JSON) dan predikat in-memory setara. resolvePreferenceMatchedIds adalah helper SQL parameterized ($queryRaw, ESCAPE '!') satu seam untuk alamat JSON preferences (D7, tanpa migrasi). Dipakai customer.service dan conversation.service.
- **File Kanonis:** [`src/domain/customer-search.ts`](../src/domain/customer-search.ts)
- **Ekspor Kanonis:** `tokenizeCustomerSearch`, `phoneSearchVariants`, `escapeLikePattern`, `buildTokenFieldClauses`, `buildCustomerSearchWhere`, `matchesCustomerSearchInMemory`, `buildCustomerSearchWhereForConversation`, `resolvePreferenceMatchedIds`
- **Simbol Terlarang di Luar Kanonis:** `buildCustomerSearchWhere`, `tokenizeCustomerSearch`
- **File yang Diizinkan:** `src/domain/customer-search.ts`
- **File Test:** [`tests/unit/customer-search-contract.test.ts`](../tests/unit/customer-search-contract.test.ts)

### `data.spreadsheet_escape` — Netralisasi formula spreadsheet

- **Deskripsi:** Encoder sel CSV/Google Sheets yang menetralkan awalan formula (= + - @ TAB CR) untuk mencegah formula injection.
- **File Kanonis:** [`src/utils/spreadsheet-escape.ts`](../src/utils/spreadsheet-escape.ts)
- **Ekspor Kanonis:** `neutralizeFormula`, `escapeCsvCell`, `escapeSheetCell`
- **Simbol Terlarang di Luar Kanonis:** 
- **File yang Diizinkan:** `src/utils/spreadsheet-escape.ts`, `src/services/financial-analytics.service.ts`
- **File Test:** [`tests/unit/spreadsheet-escape.test.ts`](../tests/unit/spreadsheet-escape.test.ts)

### `date.parse_indonesian` — Parser tanggal bahasa Indonesia

- **Deskripsi:** Parsing ekspresi tanggal bahasa alami Indonesia (hari, nama bulan teks/angka, relatif) menjadi objek Date standar.
- **File Kanonis:** [`src/utils/indonesian-date-parser.ts`](../src/utils/indonesian-date-parser.ts)
- **Ekspor Kanonis:** `parseIndonesianDate`, `parseHistoricalIndonesianDate`, `applyBookingTimeToDate`
- **Simbol Terlarang di Luar Kanonis:** `parseIndonesianDate`
- **File yang Diizinkan:** `src/utils/indonesian-date-parser.ts`
- **File Test:** [`tests/unit/v3/indonesian-date-parser.test.ts`](../tests/unit/v3/indonesian-date-parser.test.ts)

### `followup.holiday_scheduling` — Kontrak & resolusi Mode Libur Follow-Up

- **Deskripsi:** Parser konfigurasi libur tenant, resolver state (active/exit_pending/manual_expired), clamp jadwal ke hari buka pertama, dan epoch skema repeat 25/50/75 hari yang non-retroaktif.
- **File Kanonis:** [`src/config/followup-scheduling.ts`](../src/config/followup-scheduling.ts)
- **Ekspor Kanonis:** `parseFollowUpHolidayConfig`, `parseFollowUpHolidayInput`, `resolveFollowUpHolidayState`, `clampScheduledAtToPostHoliday`, `countWibDaysBetween`, `isRepeatSchemeEligible`, `NEXT_TREATMENT_SCHEME_EPOCH`
- **Simbol Terlarang di Luar Kanonis:** `parseFollowUpHolidayConfig`, `parseFollowUpHolidayInput`, `resolveFollowUpHolidayState`, `clampScheduledAtToPostHoliday`, `isRepeatSchemeEligible`
- **File yang Diizinkan:** `src/config/followup-scheduling.ts`
- **File Test:** [`tests/unit/followup-holiday-state.test.ts`](../tests/unit/followup-holiday-state.test.ts)

### `followup.provider_health` — Kesehatan provider WhatsApp per tenant (suspend/probe follow-up)

- **Deskripsi:** State persisten per tenant+provider (tabel whatsapp_provider_health) untuk kebijakan suspend/probe anti-flapping pengiriman follow-up: ALLOW/BLOCKED/PROBE, cooldown eksponensial, klaim probe atomik, dan alert transisi episode via last_alerted_at. Fail-open saat DB tidak tersedia.
- **File Kanonis:** [`src/services/whatsapp-provider-health.service.ts`](../src/services/whatsapp-provider-health.service.ts)
- **Ekspor Kanonis:** `WhatsappProviderHealthService`, `SendPermission`, `ProviderHealthSnapshot`
- **Simbol Terlarang di Luar Kanonis:** `WhatsappProviderHealthService`, `SendPermission`, `ProviderHealthSnapshot`
- **File yang Diizinkan:** `src/services/whatsapp-provider-health.service.ts`, `src/services/follow-up-engine.service.ts`, `src/routes/admin/follow-up.subroute.ts`
- **File Test:** [`tests/unit/whatsapp-provider-health.test.ts`](../tests/unit/whatsapp-provider-health.test.ts)

### `followup.schedule_allocator` — Alokator slot follow-up beban-aware

- **Deskripsi:** Membagi antrean follow-up ke slot jam kerja WIB secara deterministik, menghormati beban existing per hari, dan mengisi celah slot kosong untuk mencegah blasting.
- **File Kanonis:** [`src/services/followup-schedule-allocator.ts`](../src/services/followup-schedule-allocator.ts)
- **Ekspor Kanonis:** `allocateFollowUpSlots`, `loadFollowUpDailyLoad`, `loadFollowUpDailyLoadDetailed`, `getWibMinutes`
- **Simbol Terlarang di Luar Kanonis:** `allocateFollowUpSlots`, `loadFollowUpDailyLoad`
- **File yang Diizinkan:** `src/services/followup-schedule-allocator.ts`
- **File Test:** [`tests/unit/followup-schedule-allocator.test.ts`](../tests/unit/followup-schedule-allocator.test.ts)

### `gesture.swipe` — Fisika & klasifikasi gestur swipe kanonis

- **Deskripsi:** Redaman eksponensial, dominansi sumbu, arah swipe, dan pemetaan kelas slide tab Ã¢â‚¬â€ murni tanpa DOM.
- **File Kanonis:** [`packages/admin-dashboard/src/utils/swipeGesture.ts`](../packages/admin-dashboard/src/utils/swipeGesture.ts)
- **Ekspor Kanonis:** `SWIPE_RATIO`, `EDGE_RATIO`, `TAB_SWIPE_MIN_PX`, `EDGE_OPEN_MIN_PX`, `EDGE_ZONE_PX`, `SWIPE_MAX_DURATION_MS`, `applyRubberBand`, `isDominantHorizontal`, `resolveSwipeDirection`, `slideClassFor`
- **Simbol Terlarang di Luar Kanonis:** `applyRubberBand`, `isDominantHorizontal`, `resolveSwipeDirection`, `slideClassFor`
- **File yang Diizinkan:** `packages/admin-dashboard/src/utils/swipeGesture.ts`
- **File Test:** [`tests/unit/swipe-gesture.test.ts`](../tests/unit/swipe-gesture.test.ts)

### `infra.sse_lifecycle` — Lifecycle koneksi Server-Sent Events (SSE)

- **Deskripsi:** Seam tunggal pembuatan fungsi cleanup SSE yang idempoten: menghentikan heartbeat, melepas subscription hub, dan menutup socket hanya bila belum ditutup klien. Dipakai endpoint SSE admin Live Chat, staff Live Chat, dan Copilot.
- **File Kanonis:** [`src/utils/sse-lifecycle.ts`](../src/utils/sse-lifecycle.ts)
- **Ekspor Kanonis:** `createSseCleanup`
- **Simbol Terlarang di Luar Kanonis:** `createSseCleanup`
- **File yang Diizinkan:** `src/utils/sse-lifecycle.ts`
- **File Test:** [`tests/unit/sse-lifecycle.test.ts`](../tests/unit/sse-lifecycle.test.ts)

### `json.extract` — Ekstraksi JSON dari output AI

- **Deskripsi:** Mengekstrak blok JSON seimbang dari respons teks LLM yang mengandung markdown atau teks pelengkap.
- **File Kanonis:** [`src/utils/json-extract.ts`](../src/utils/json-extract.ts)
- **Ekspor Kanonis:** `extractBalancedJson`, `extractJsonContent`, `repairTruncatedJson`
- **Simbol Terlarang di Luar Kanonis:** `extractBalancedJson`
- **File yang Diizinkan:** `src/utils/json-extract.ts`
- **File Test:** [`tests/unit/json-extract.test.ts`](../tests/unit/json-extract.test.ts)

### `landing.field_contract` — Kontrak field landing

- **Deskripsi:** Validasi dan sanitasi metaPixelId/whatsappNumber pada batas tulis dan render landing agar tidak masuk ke konteks script sebagai nilai bebas.
- **File Kanonis:** [`src/utils/landing-fields.ts`](../src/utils/landing-fields.ts)
- **Ekspor Kanonis:** `parseMetaPixelId`, `parseWhatsappNumber`, `sanitizePixelForRender`, `sanitizePhoneForRender`
- **Simbol Terlarang di Luar Kanonis:** `parseMetaPixelId`, `parseWhatsappNumber`, `sanitizePixelForRender`, `sanitizePhoneForRender`
- **File yang Diizinkan:** `src/utils/landing-fields.ts`
- **File Test:** [`tests/unit/landing-fields.test.ts`](../tests/unit/landing-fields.test.ts)

### `livechat.serialize` — Proyeksi DTO LiveChat

- **Deskripsi:** Memetakan baris percakapan/kustomer/reservasi menjadi DTO LiveChat (badge reservasi, sumber lokasi, awaiting-reply) tanpa akses DB.
- **File Kanonis:** [`src/services/live-chat.serializer.ts`](../src/services/live-chat.serializer.ts)
- **Ekspor Kanonis:** `serializeLiveChatConversation`, `buildLiveChatLocationFields`, `buildLiveChatLocationOverrides`
- **Simbol Terlarang di Luar Kanonis:** `serializeLiveChatConversation`, `buildLiveChatLocationFields`, `buildLiveChatLocationOverrides`
- **File yang Diizinkan:** `src/services/live-chat.serializer.ts`
- **File Test:** [`tests/unit/livechat-payload-completeness.test.ts`](../tests/unit/livechat-payload-completeness.test.ts)

### `livechat.thread_pagination` — Paginasi dua arah thread pesan Live Chat

- **Deskripsi:** Jendela fokus di sekitar pesan hasil pencarian dan paginasi dua arah (before/after) dengan penanda hasNewer/newestCursor, tenant-scoped dan tahan DB offline.
- **File Kanonis:** [`src/services/message-thread.service.ts`](../src/services/message-thread.service.ts)
- **Ekspor Kanonis:** `messageThreadService`
- **Simbol Terlarang di Luar Kanonis:** 
- **File yang Diizinkan:** `src/services/message-thread.service.ts`
- **File Test:** [`tests/unit/live-chat-paged-messages.test.ts`](../tests/unit/live-chat-paged-messages.test.ts)

### `location.adequacy` — Kecukupan, presisi, dan precedence lokasi tugas

- **Deskripsi:** Resolver kanonis kecukupan/presisi/kepercayaan lokasi serta precedence titik tugas (pemilik koordinat) berbasis status; mencegah penurunan label & shareloc palsu.
- **File Kanonis:** [`src/domain/location-adequacy.ts`](../src/domain/location-adequacy.ts)
- **Ekspor Kanonis:** `resolveLocationAdequacy`, `resolveTaskLocationPrecedence`, `extractStaffVerifiedCoords`, `SAME_PLACE_TOLERANCE_M`
- **Simbol Terlarang di Luar Kanonis:** `resolveLocationAdequacy`, `resolveTaskLocationPrecedence`
- **File yang Diizinkan:** `src/domain/location-adequacy.ts`
- **File Test:** [`tests/unit/location-adequacy.test.ts`](../tests/unit/location-adequacy.test.ts)

### `location.clinic_question` — Klasifikasi pertanyaan lokasi klinik

- **Deskripsi:** Mendeteksi apakah pesan customer menanyakan lokasi atau alamat klinik fisik.
- **File Kanonis:** [`src/utils/location-classifier.ts`](../src/utils/location-classifier.ts)
- **Ekspor Kanonis:** `isClinicLocationQuestion`
- **Simbol Terlarang di Luar Kanonis:** `isClinicLocationQuestion`
- **File yang Diizinkan:** `src/utils/location-classifier.ts`
- **File Test:** [`tests/unit/location-classifier.test.ts`](../tests/unit/location-classifier.test.ts)

### `location.evidence_seam` — Seam bukti lokasi (Maps URL, geo: URI, pin teks)

- **Deskripsi:** Ekstraksi bukti lokasi sinkron tanpa jaringan dari teks bebas: link Google Maps, geo: URI (RFC 5870), dan pin koordinat teks, plus predikat anti-halusinasi/riwayat evidenceMatchesIncoming. Satu kontrak dipakai webhook, human enrichment, refresh lokasi, reservation lifecycle, dan calculate_delivery V3.
- **File Kanonis:** [`src/domain/location-evidence.ts`](../src/domain/location-evidence.ts)
- **Ekspor Kanonis:** `extractLocationEvidence`, `hasLocationEvidence`, `evidenceMatchesIncoming`
- **Simbol Terlarang di Luar Kanonis:** `extractLocationEvidence`, `evidenceMatchesIncoming`
- **File yang Diizinkan:** `src/domain/location-evidence.ts`
- **File Test:** [`tests/unit/location-evidence-seam.test.ts`](../tests/unit/location-evidence-seam.test.ts)

### `location.gps_tier` — Pemilihan tier kandidat GPS

- **Deskripsi:** Pemilih deterministik kandidat koordinat berdasarkan hierarki tier dan kebaruan dalam tier yang sama.
- **File Kanonis:** [`src/domain/gps-tier.ts`](../src/domain/gps-tier.ts)
- **Ekspor Kanonis:** `pickGpsTier`
- **Simbol Terlarang di Luar Kanonis:** `pickGpsTier`
- **File yang Diizinkan:** `src/domain/gps-tier.ts`
- **File Test:** [`tests/unit/location-ingest.test.ts`](../tests/unit/location-ingest.test.ts)

### `location.heal_provenance` — Healing provenance kartu lokasi (data)

- **Deskripsi:** Skrip idempoten (default dry-run, tenant-scoped) untuk memperbaiki provenance 1-kartu yang cocok dengan pin WA pelanggan; audit trail, tanpa tulis last_used_at.
- **File Kanonis:** [`src/scripts/heal-single-card-provenance.ts`](../src/scripts/heal-single-card-provenance.ts)
- **Ekspor Kanonis:** `runHeal`, `hasWaGpsEvidence`
- **Simbol Terlarang di Luar Kanonis:** `runHeal`
- **File yang Diizinkan:** `src/scripts/heal-single-card-provenance.ts`
- **File Test:** [`tests/unit/heal-single-card-provenance.test.ts`](../tests/unit/heal-single-card-provenance.test.ts)

### `location.source_seam` — Sumber & label lokasi kanonis (anti-siklus)

- **Deskripsi:** Normalisasi sumber lokasi (gps_pin/manual_staff/estimated_area) dan label dinamis sebagai seam bersama domain/services untuk memutus siklus import (Plan Lokasi Kepercayaan v2.2).
- **File Kanonis:** [`src/domain/location-source.ts`](../src/domain/location-source.ts)
- **Ekspor Kanonis:** `resolveEffectiveLocationSource`, `resolveLocationSource`, `buildLocationSourceLabel`, `STAFF_VERIFIED_LOCATION_LABEL`, `FIELD_VERIFIED_LOCATION_LABEL`
- **Simbol Terlarang di Luar Kanonis:** `resolveLocationSource`, `STAFF_VERIFIED_LOCATION_LABEL`
- **File yang Diizinkan:** `src/domain/location-source.ts`
- **File Test:** [`tests/unit/staff-location-sync.test.ts`](../tests/unit/staff-location-sync.test.ts)

### `location.task_navigation` — Resolver navigasi tugas tunggal (pin GPS profil lebih baru)

- **Deskripsi:** Satu resolver koordinat navigasi kartu tugas staf, itinerary berantai, dan departure watchdog: pin GPS profil terverifikasi yang lebih baru dari kartu boleh dipakai untuk NAVIGASI (penanda profile_newer_pin) tanpa me-relink alamat booking maupun tagihan (A-015).
- **File Kanonis:** [`src/domain/task-navigation.ts`](../src/domain/task-navigation.ts)
- **Ekspor Kanonis:** `resolveTaskNavCoords`, `TaskNavResolution`, `TaskAddressSource`
- **Simbol Terlarang di Luar Kanonis:** `resolveTaskNavCoords`
- **File yang Diizinkan:** `src/domain/task-navigation.ts`
- **File Test:** [`tests/unit/task-nav-pin-precedence.test.ts`](../tests/unit/task-nav-pin-precedence.test.ts)

### `location.travel_duration` — Estimasi durasi tempuh motor

- **Deskripsi:** Estimasi durasi tempuh sepeda motor dari jarak km (kalibrasi + buffer) untuk kartu/itinerary staf.
- **File Kanonis:** [`src/utils/travel-duration.ts`](../src/utils/travel-duration.ts)
- **Ekspor Kanonis:** `estimateTravelDurationMinutes`
- **Simbol Terlarang di Luar Kanonis:** `estimateTravelDurationMinutes`
- **File yang Diizinkan:** `src/utils/travel-duration.ts`
- **File Test:** [`tests/unit/staff-location-sync.test.ts`](../tests/unit/staff-location-sync.test.ts)

### `location.trip_progress` — Rumus jarak, ETA, dan prediksi keterlambatan perjalanan

- **Deskripsi:** Fungsi murni (tanpa I/O) untuk Haversine + ETA motor dan level keterlambatan; dipakai domain delay watchdog dan service trip tracking.
- **File Kanonis:** [`src/utils/trip-progress.ts`](../src/utils/trip-progress.ts)
- **Ekspor Kanonis:** `calculateTripProgress`, `calculateDelayStatus`, `isValidCoord`, `WIB_TIME_FORMATTER`, `DELAY_WARN_MIN`, `DELAY_CRITICAL_MIN`
- **Simbol Terlarang di Luar Kanonis:** `calculateTripProgress`, `calculateDelayStatus`, `isValidCoord`
- **File yang Diizinkan:** `src/utils/trip-progress.ts`
- **File Test:** [`tests/unit/staff-trip-arrival-and-delay.test.ts`](../tests/unit/staff-trip-arrival-and-delay.test.ts)

### `location.trust_verification` — Verifikasi lapangan lokasi (field_verified)

- **Deskripsi:** Kontrak derivasi field_verified dari bukti GPS lapangan nyata (foto + GPS segar/valid + rumah sama) dan riwayat verifikasi.
- **File Kanonis:** [`src/domain/location-trust.ts`](../src/domain/location-trust.ts)
- **Ekspor Kanonis:** `deriveFieldVerification`, `hasFieldVerifiedGpsHistory`
- **Simbol Terlarang di Luar Kanonis:** `deriveFieldVerification`
- **File yang Diizinkan:** `src/domain/location-trust.ts`
- **File Test:** [`tests/unit/staff-task-location-precedence.test.ts`](../tests/unit/staff-task-location-precedence.test.ts)

### `log.date_key` — Kunci tanggal nama file log harian

- **Deskripsi:** Menghasilkan tanggal YYYY-MM-DD dari komponen lokal server untuk penamaan file log harian (llm-*.jsonl, app-*.log).
- **File Kanonis:** [`src/utils/log-date.ts`](../src/utils/log-date.ts)
- **Ekspor Kanonis:** `getLogDateString`
- **Simbol Terlarang di Luar Kanonis:** `getLogDateString`
- **File yang Diizinkan:** `src/utils/log-date.ts`
- **File Test:** [`tests/unit/log-date.test.ts`](../tests/unit/log-date.test.ts)

### `log.staff_rejection` — Logging penolakan bisnis rute staf

- **Deskripsi:** Logging terstruktur ke console.warn untuk penolakan bisnis (HTTP 400) rute staf agar otomatis diserap ke logs/app-YYYY-MM-DD.log.
- **File Kanonis:** [`src/utils/staff-rejection-log.ts`](../src/utils/staff-rejection-log.ts)
- **Ekspor Kanonis:** `logStaffRejection`
- **Simbol Terlarang di Luar Kanonis:** `logStaffRejection`
- **File yang Diizinkan:** `src/utils/staff-rejection-log.ts`
- **File Test:** [`tests/unit/staff-rejection-log.test.ts`](../tests/unit/staff-rejection-log.test.ts)

### `loyalty.calculator` — Kalkulator domain murni Loyalty Program

- **Deskripsi:** Perhitungan deterministik posisi siklus, sisa pool diskon [10, 20, 30], kelayakan ulang tahun anak (WIB), aturan geser pool urut naik, dan potongan khusus subtotal treatment.
- **File Kanonis:** [`src/domain/loyalty-calculator.ts`](../src/domain/loyalty-calculator.ts)
- **Ekspor Kanonis:** `computeLoyaltyState`, `calculateLoyaltyDiscountAmount`, `normalizeLoyaltyPhone`
- **Simbol Terlarang di Luar Kanonis:** `computeLoyaltyState`, `calculateLoyaltyDiscountAmount`
- **File yang Diizinkan:** `src/domain/loyalty-calculator.ts`
- **File Test:** [`tests/unit/loyalty-calculator.test.ts`](../tests/unit/loyalty-calculator.test.ts)

### `loyalty.guidance` — Pemilih Panduan Artikel KalaWeb Berbasis Usia

- **Deskripsi:** Pencocokan murni artikel KalaWeb terhadap usia anak (bulan) dan tahap ibu dengan Strict Relevance Gate anti-spam.
- **File Kanonis:** [`src/domain/loyalty-guidance.ts`](../src/domain/loyalty-guidance.ts)
- **Ekspor Kanonis:** `computeChildAgeMonths`, `selectGuidanceArticles`
- **Simbol Terlarang di Luar Kanonis:** `computeChildAgeMonths`, `selectGuidanceArticles`
- **File yang Diizinkan:** `src/domain/loyalty-guidance.ts`
- **File Test:** [`tests/unit/loyalty-guidance.test.ts`](../tests/unit/loyalty-guidance.test.ts)

### `loyalty.service` — Service Layer & Ledger Loyalty Program

- **Deskripsi:** Orkestrasi ledger LoyaltyRedemption (PENDING/CONFIRMED/VOIDED), anti-over-redemption atomik, baseline kartu offline, dan query publik/admin loyalty.
- **File Kanonis:** [`src/services/loyalty.service.ts`](../src/services/loyalty.service.ts)
- **Ekspor Kanonis:** `loyaltyService`
- **Simbol Terlarang di Luar Kanonis:** 
- **File yang Diizinkan:** `src/services/loyalty.service.ts`
- **File Test:** [`tests/unit/loyalty-service.test.ts`](../tests/unit/loyalty-service.test.ts)

### `migration.staging` — Akses data staging migrasi & FAQ

- **Deskripsi:** Query tenant-scoped untuk antrean staging migrasi legacy, LTV customer, serta staging FAQ medis/umum (termasuk batch chunk anti N+1).
- **File Kanonis:** [`src/services/migration-staging.service.ts`](../src/services/migration-staging.service.ts)
- **Ekspor Kanonis:** `listLegacyStaging`, `listLegacyStagingByStatus`, `updateLegacyStagingStatus`, `bulkApproveStagingPurchases`, `countTenantConversations`, `clearPendingFaqStaging`, `deleteAllFaqStaging`, `listFaqStaging`, `reviewMedicalFaqStaging`, `reviewGeneralFaqStaging`
- **Simbol Terlarang di Luar Kanonis:** `bulkApproveStagingPurchases`, `listLegacyStaging`, `listFaqStaging`
- **File yang Diizinkan:** `src/services/migration-staging.service.ts`
- **File Test:** [`tests/unit/migration-staging.test.ts`](../tests/unit/migration-staging.test.ts)

### `phone.normalize` — Normalisasi nomor telepon Indonesia

- **Deskripsi:** Normalisasi nomor HP format Indonesia (08x, +628x, 628x) ke format 628x standar atau E164.
- **File Kanonis:** [`src/utils/phone-normalizer.ts`](../src/utils/phone-normalizer.ts)
- **Ekspor Kanonis:** `normalizePhoneID`, `normalizePhoneToE164`
- **Simbol Terlarang di Luar Kanonis:** `normalizePhone`, `normalizePhoneID`, `normalizePhoneToE164`
- **File yang Diizinkan:** `src/utils/phone-normalizer.ts`
- **File Test:** [`tests/unit/security-and-parsing-helpers.test.ts`](../tests/unit/security-and-parsing-helpers.test.ts)

### `pii.mask_phone` — Masking nomor telepon (PII)

- **Deskripsi:** Menyensor nomor HP untuk log internal, audit trail, dan tampilan staf.
- **File Kanonis:** [`src/utils/pii-masker.ts`](../src/utils/pii-masker.ts)
- **Ekspor Kanonis:** `maskPhoneNumber`, `maskPhoneInText`, `maskPhoneWithTenantSuffix`
- **Simbol Terlarang di Luar Kanonis:** `maskPhone`, `maskPhoneNumber`, `maskPhoneInText`, `maskPhoneWithTenantSuffix`
- **File yang Diizinkan:** `src/utils/pii-masker.ts`
- **File Test:** [`tests/unit/staff-chat-pii-masker.test.ts`](../tests/unit/staff-chat-pii-masker.test.ts)

### `queue.job_age_gate` — Gerbang umur job antrean (anti-replay)

- **Deskripsi:** Menentukan apakah job antrean pesan sudah kedaluwarsa dan harus dibuang tanpa diproses (insiden replay job test 2026-12-14, #386). Ambang default 6 jam via env QUEUE_JOB_MAX_AGE_MS; timestamp tidak valid/masa depan fail-safe ke memproses.
- **File Kanonis:** [`src/utils/queue-job-age.ts`](../src/utils/queue-job-age.ts)
- **Ekspor Kanonis:** `resolveQueueJobMaxAgeMs`, `isQueueJobStale`
- **Simbol Terlarang di Luar Kanonis:** `resolveQueueJobMaxAgeMs`, `isQueueJobStale`
- **File yang Diizinkan:** `src/utils/queue-job-age.ts`
- **File Test:** [`tests/unit/queue-job-age-gate.test.ts`](../tests/unit/queue-job-age-gate.test.ts)

### `rbac.role_module_scopes` — Kebijakan Layer 1 RBAC & derivasi scope custom role

- **Deskripsi:** Sumber kebenaran tunggal daftar batas keamanan Layer 1 RBAC (Super Admin only/write-only/restricted sub-paths) dan pemetaan deterministik modul UI ke role_api_scopes tanpa I/O.
- **File Kanonis:** [`src/domain/role-module-scopes.ts`](../src/domain/role-module-scopes.ts)
- **Ekspor Kanonis:** `SUPER_ADMIN_ONLY_PREFIXES`, `SETTINGS_READ_ALLOWLIST`, `SUPER_ADMIN_WRITE_PREFIXES`, `SUPER_ADMIN_RESTRICTED_SUBPATHS`, `SUPER_ADMIN_ONLY_MODULE_PATHS`, `BASELINE_STAFF_API_SCOPES`, `MODULE_PATH_TO_API_SCOPES`, `isScopeFullyBlockedByLayer1`, `deriveApiScopesForAllowedPaths`
- **Simbol Terlarang di Luar Kanonis:** `deriveApiScopesForAllowedPaths`, `isScopeFullyBlockedByLayer1`
- **File yang Diizinkan:** `src/domain/role-module-scopes.ts`
- **File Test:** [`tests/unit/rbac-route-contract-matrix.test.ts`](../tests/unit/rbac-route-contract-matrix.test.ts)

### `regex.escape` — Escape string untuk ekspresi reguler

- **Deskripsi:** Meng-escape karakter khusus regex (.*+?^${}()|[\]) agar aman digunakan di RegExp dinamis.
- **File Kanonis:** [`src/utils/regex-escape.ts`](../src/utils/regex-escape.ts)
- **Ekspor Kanonis:** `escapeRegex`
- **Simbol Terlarang di Luar Kanonis:** `escapeRegex`, `escapeRegExp`
- **File yang Diizinkan:** `src/utils/regex-escape.ts`
- **File Test:** [`tests/unit/regex-escape.test.ts`](../tests/unit/regex-escape.test.ts)

### `reservation.legacy_payment_audit` — Klasifikasi & rencana resolusi anomali pembayaran lama

- **Deskripsi:** Domain murni klasifikasi anomali payment_verified_at/purchase_occurred_at legacy (VERIFIED_EVIDENCE/PROOF_PENDING_REVIEW/UNVERIFIED_LEGACY/CONFLICT), rekomendasi, validasi allowlist, dan evaluasi apply/rollback deterministik. Tanpa I/O.
- **File Kanonis:** [`src/domain/legacy-payment-audit.ts`](../src/domain/legacy-payment-audit.ts)
- **Ekspor Kanonis:** `classifyLegacyPaymentRow`, `evaluateLegacyApplyDecision`, `validateAllowlistFile`, `isLegacyPaymentAuditTarget`, `buildAllowlistRowHash`, `parseAuditPayload`, `buildCsv`
- **Simbol Terlarang di Luar Kanonis:** `classifyLegacyPaymentRow`, `evaluateLegacyApplyDecision`, `validateAllowlistFile`, `isLegacyPaymentAuditTarget`
- **File yang Diizinkan:** `src/domain/legacy-payment-audit.ts`
- **File Test:** [`tests/unit/legacy-payment-audit.test.ts`](../tests/unit/legacy-payment-audit.test.ts)

### `reservation.payment_evaluation` — Evaluasi status pembayaran reservasi

- **Deskripsi:** Menentukan status evaluasi pembayaran dan snapshot ongkir reservasi secara kanonis (murni, tanpa I/O).
- **File Kanonis:** [`src/domain/payment-expected.ts`](../src/domain/payment-expected.ts)
- **Ekspor Kanonis:** `resolveReservationPaymentEvaluation`, `resolveDeliveryFeeSnapshot`
- **Simbol Terlarang di Luar Kanonis:** `resolveReservationPaymentEvaluation`, `resolveDeliveryFeeSnapshot`
- **File yang Diizinkan:** `src/domain/payment-expected.ts`
- **File Test:** *Belum didefinisikan*

### `reservation.payment_response` — Response wrapper evaluasi pembayaran reservasi

- **Deskripsi:** Menyematkan hasil kalkulasi paymentEvaluation ke dalam payload respons reservasi admin.
- **File Kanonis:** [`src/routes/admin/shared/reservation-response.ts`](../src/routes/admin/shared/reservation-response.ts)
- **Ekspor Kanonis:** `withPaymentEvaluation`
- **Simbol Terlarang di Luar Kanonis:** `withPaymentEvaluation`
- **File yang Diizinkan:** `src/routes/admin/shared/reservation-response.ts`
- **File Test:** [`tests/unit/reservation-payment-response.test.ts`](../tests/unit/reservation-payment-response.test.ts)

### `reservation.payment_state` — State pembayaran reservasi (verifikasi kasir)

- **Deskripsi:** Seam kanonis state kasir reservasi: LUNAS_TERVERIFIKASI hanya bila payment_verified_at ada; bukti pending/anomali lama => PERLU_VERIFIKASI; selain itu TAGIH_DI_TEMPAT. Pure domain, tanpa I/O.
- **File Kanonis:** [`src/domain/reservation-payment.ts`](../src/domain/reservation-payment.ts)
- **Ekspor Kanonis:** `isReservationPaid`, `getPaymentDisplayStatus`, `getPaymentDisplayLabel`, `isPaymentVerified`, `hasSubmittedProofEvidence`, `isLegacyUnverifiedPayment`, `getReservationPaymentState`
- **Simbol Terlarang di Luar Kanonis:** `isReservationPaid`, `getPaymentDisplayStatus`, `getPaymentDisplayLabel`, `isPaymentVerified`, `hasSubmittedProofEvidence`, `isLegacyUnverifiedPayment`, `getReservationPaymentState`
- **File yang Diizinkan:** `src/domain/reservation-payment.ts`, `packages/admin-dashboard/src/utils/reservationPayment.ts`
- **File Test:** [`tests/unit/reservation-payment-state.test.ts`](../tests/unit/reservation-payment-state.test.ts)

### `reservation.payment_verification` — Verifikasi bukti pembayaran reservasi

- **Deskripsi:** Seam kanonis verifikasi pembayaran transfer/non-tunai: simpan bukti permanen, hitung tagihan kanonis (GROSS), catat pembayaran tanpa mengubah status kunjungan, audit tenant-aware Ã¢â‚¬â€ tanpa akses Prisma di route.
- **File Kanonis:** [`src/services/reservation-payment-verification.service.ts`](../src/services/reservation-payment-verification.service.ts)
- **Ekspor Kanonis:** `verifyReservationPayment`
- **Simbol Terlarang di Luar Kanonis:** `verifyReservationPayment`
- **File yang Diizinkan:** `src/services/reservation-payment-verification.service.ts`
- **File Test:** [`tests/integration/admin-verify-payment.test.ts`](../tests/integration/admin-verify-payment.test.ts)

### `schedule.overlap` — Deteksi tumpang tindih slot jadwal

- **Deskripsi:** Menghitung durasi efektif dan memeriksa tumpang-tindih interval reservasi atau janji temu.
- **File Kanonis:** [`src/services/slot-overlap.service.ts`](../src/services/slot-overlap.service.ts)
- **Ekspor Kanonis:** `effectiveDuration`, `intervalsOverlap`
- **Simbol Terlarang di Luar Kanonis:** `effectiveDuration`, `intervalsOverlap`
- **File yang Diizinkan:** `src/services/slot-overlap.service.ts`
- **File Test:** [`tests/unit/slot-overlap-parity.test.ts`](../tests/unit/slot-overlap-parity.test.ts)

### `security.inbound_event_dedup` — Klaim sekali-pakai event inbound non-pesan

- **Deskripsi:** Dedup idempoten untuk event webhook yang dimutasi sebelum jalur idempotensi pesan (reaction, ack): klaim SET NX di DistributedKv dengan fallback memori, TTL 10 menit.
- **File Kanonis:** [`src/services/inbound-event-dedup.service.ts`](../src/services/inbound-event-dedup.service.ts)
- **Ekspor Kanonis:** `inboundEventDedup`
- **Simbol Terlarang di Luar Kanonis:** `inboundEventDedup`
- **File yang Diizinkan:** `src/services/inbound-event-dedup.service.ts`
- **File Test:** [`tests/unit/f8-reaction-dedup.test.ts`](../tests/unit/f8-reaction-dedup.test.ts)

### `security.script_escape` — Escaping konteks script HTML

- **Deskripsi:** Escaping nilai dinamis yang disisipkan ke dalam <script>: netralkan </script>, <, >, &, dan U+2028/2029 tanpa merusak JSON JavaScript.
- **File Kanonis:** [`src/utils/script-escape.ts`](../src/utils/script-escape.ts)
- **Ekspor Kanonis:** `escapeScriptText`, `jsStringLiteral`, `safeJsonForScript`
- **Simbol Terlarang di Luar Kanonis:** `escapeScriptText`, `jsStringLiteral`, `safeJsonForScript`
- **File yang Diizinkan:** `src/utils/script-escape.ts`
- **File Test:** [`tests/unit/script-escape.test.ts`](../tests/unit/script-escape.test.ts)

### `security.tenant_id` — Validasi identitas tenant kanonik

- **Deskripsi:** Pola tenant id kanonik dan guard untuk mencegah traversal/path injection saat tenant dipakai sebagai komponen path, kunci cache, atau filter query.
- **File Kanonis:** [`src/utils/tenant-id.ts`](../src/utils/tenant-id.ts)
- **Ekspor Kanonis:** `TENANT_ID_PATTERN`, `isValidTenantId`, `assertValidTenantId`
- **Simbol Terlarang di Luar Kanonis:** `TENANT_ID_PATTERN`, `isValidTenantId`, `assertValidTenantId`
- **File yang Diizinkan:** `src/utils/tenant-id.ts`
- **File Test:** [`tests/unit/tenant-id.test.ts`](../tests/unit/tenant-id.test.ts)

### `staff.delay_watchdog_config` — Resolusi konfigurasi delay watchdog per-tenant

- **Deskripsi:** Resolver konfigurasi delay watchdog tenant-aware dengan TTL cache 5 menit dan fallback deterministik ke StaffScorecardPolicy atau default 30 menit.
- **File Kanonis:** [`src/config/delay-watchdog-config.ts`](../src/config/delay-watchdog-config.ts)
- **Ekspor Kanonis:** `getDelayWatchdogSettings`, `clearDelayWatchdogCache`, `DEFAULT_DELAY_WATCHDOG_SETTINGS`
- **Simbol Terlarang di Luar Kanonis:** `getDelayWatchdogSettings`, `clearDelayWatchdogCache`
- **File yang Diizinkan:** `src/config/delay-watchdog-config.ts`
- **File Test:** [`tests/unit/delay-watchdog-config.test.ts`](../tests/unit/delay-watchdog-config.test.ts)

### `staff.delay_watchdog_domain` — Prediksi keterlambatan dan deadline keberangkatan staf

- **Deskripsi:** Domain murni untuk menentukan origin leg (rumah vs tugas sebelumnya), deadline keberangkatan, dan prediksi keterlambatan (on_time, warning, critical) tanpa I/O.
- **File Kanonis:** [`src/domain/delay-watchdog.ts`](../src/domain/delay-watchdog.ts)
- **Ekspor Kanonis:** `resolveLegOrigin`, `computeDepartureDeadline`, `etaMinutesTo`, `predictTaskDelay`, `computeItineraryDelays`
- **Simbol Terlarang di Luar Kanonis:** `resolveLegOrigin`, `computeDepartureDeadline`, `etaMinutesTo`, `predictTaskDelay`, `computeItineraryDelays`
- **File yang Diizinkan:** `src/domain/delay-watchdog.ts`
- **File Test:** [`tests/unit/delay-watchdog-domain.test.ts`](../tests/unit/delay-watchdog-domain.test.ts)

### `staff.departure_watchdog_service` — Service watchdog keterlambatan & notifikasi admin

- **Deskripsi:** Evaluasi jadwal hari ini untuk deteksi keterlambatan staf serta pengiriman notifikasi WhatsApp ke nomor admin resmi dengan audit trail.
- **File Kanonis:** [`src/services/staff-departure-watchdog.service.ts`](../src/services/staff-departure-watchdog.service.ts)
- **Ekspor Kanonis:** `StaffDepartureWatchdogService`, `staffDepartureWatchdogService`
- **Simbol Terlarang di Luar Kanonis:** `StaffDepartureWatchdogService`, `staffDepartureWatchdogService`
- **File yang Diizinkan:** `src/services/staff-departure-watchdog.service.ts`
- **File Test:** [`tests/unit/staff-departure-watchdog.test.ts`](../tests/unit/staff-departure-watchdog.test.ts)

### `staff.otw_departure` — Kontrak keberangkatan OTW: kirim dulu, peta kemudian

- **Deskripsi:** Urutan pengiriman OTW dengan batas tunggu 10 detik (bukan fire-and-forget), penyusunan payload ETA/GPS, keputusan kirim-ulang antrean pending berbasis jendela waktu server, dan kunci idempotensi per percobaan keberangkatan. Murni tanpa DOM/jaringan.
- **File Kanonis:** [`packages/admin-dashboard/src/pages/staff/otwDeparture.ts`](../packages/admin-dashboard/src/pages/staff/otwDeparture.ts)
- **Ekspor Kanonis:** `OTW_SEND_DEADLINE_MS`, `buildOtwPayload`, `sendOtwWithDeadline`, `resolveFlushDecision`, `createOtwRequestId`, `describeOtwError`
- **Simbol Terlarang di Luar Kanonis:** 
- **File yang Diizinkan:** `packages/admin-dashboard/src/pages/staff/otwDeparture.ts`, `packages/admin-dashboard/src/pages/staff/otwPendingStore.ts`, `packages/admin-dashboard/src/pages/staff/otwFlush.ts`
- **File Test:** [`tests/unit/otw-departure.test.ts`](../tests/unit/otw-departure.test.ts)

### `staff.payment_proof` — Lampiran bukti bayar staf (tanpa mutasi kasir)

- **Deskripsi:** Seam kanonis unggah bukti bayar oleh staf: validasi akses tenant/staf, tolak state TAGIH_DI_TEMPAT, izinkan LUNAS/ PERLU_VERIFIKASI, simpan bukti permanen, update hanya proof_url, audit STAFF_UPLOAD_PAYMENT_PROOF.
- **File Kanonis:** [`src/services/staff-payment-proof.service.ts`](../src/services/staff-payment-proof.service.ts)
- **Ekspor Kanonis:** `attachStaffPaymentProof`
- **Simbol Terlarang di Luar Kanonis:** `attachStaffPaymentProof`
- **File yang Diizinkan:** `src/services/staff-payment-proof.service.ts`
- **File Test:** [`tests/integration/staff-payment-proof-upload.test.ts`](../tests/integration/staff-payment-proof-upload.test.ts)

### `staff.reservation_access` — Guard akses reservasi staf (tenant + anti-IDOR)

- **Deskripsi:** Memuat reservasi dan menegakkan isolasi tenant serta kepemilikan bidan sebelum rute staf memproses perjalanan.
- **File Kanonis:** [`src/services/staff-reservation-access.service.ts`](../src/services/staff-reservation-access.service.ts)
- **Ekspor Kanonis:** `loadAuthorizedReservation`
- **Simbol Terlarang di Luar Kanonis:** `loadAuthorizedReservation`
- **File yang Diizinkan:** `src/services/staff-reservation-access.service.ts`
- **File Test:** [`tests/integration/staff-delay-notify.test.ts`](../tests/integration/staff-delay-notify.test.ts)

### `staff.scorecard_domain` — Domain penilaian bidan (bobot, komponen, grade)

- **Deskripsi:** Perhitungan deterministik ketepatan waktu, volume kunjungan, kelayakan retensi, komposisi bobot, dan grade A-E. Tanpa I/O; komponen yang sampelnya kurang dikeluarkan dan bobotnya dinormalisasi.
- **File Kanonis:** [`src/domain/staff-scorecard.ts`](../src/domain/staff-scorecard.ts)
- **Ekspor Kanonis:** `computePunctuality`, `computeVolume`, `evaluateRetentionEligibility`, `composeScore`, `gradeFromScore`, `validateWeights`, `DEFAULT_SCORECARD_WEIGHTS`, `DEFAULT_GRADE_THRESHOLDS`
- **Simbol Terlarang di Luar Kanonis:** `computePunctuality`, `computeVolume`, `evaluateRetentionEligibility`, `composeScore`, `gradeFromScore`, `validateWeights`
- **File yang Diizinkan:** `src/domain/staff-scorecard.ts`
- **File Test:** [`tests/unit/staff-scorecard-domain.test.ts`](../tests/unit/staff-scorecard-domain.test.ts)

### `staff.scorecard_policy` — Policy penilaian bidan (versioned)

- **Deskripsi:** Validasi dan penyimpanan policy bobot, ambang waktu, target kunjungan, dan grade. Fallback default saat basis data offline; setiap perubahan menjadi versi baru yang tercatat di audit.
- **File Kanonis:** [`src/services/staff-scorecard.service.ts`](../src/services/staff-scorecard.service.ts)
- **Ekspor Kanonis:** `validateStaffScorecardPolicy`, `StaffScorecardService`
- **Simbol Terlarang di Luar Kanonis:** `validateStaffScorecardPolicy`
- **File yang Diizinkan:** `src/services/staff-scorecard.service.ts`, `src/routes/admin/staff-scorecard.subroute.ts`
- **File Test:** [`tests/integration/staff-scorecard-policy.test.ts`](../tests/integration/staff-scorecard-policy.test.ts)

### `staff.staff_role` — Predikat peran staf dan gerbang isolasi alert

- **Deskripsi:** Predikat supervisor dan gerbang penerimaan alert staf (fail-closed untuk alert tanpa pemilik) tanpa I/O.
- **File Kanonis:** [`src/domain/staff-role.ts`](../src/domain/staff-role.ts)
- **Ekspor Kanonis:** `isStaffSupervisorRole`, `canReceiveStaffAlert`
- **Simbol Terlarang di Luar Kanonis:** `isStaffSupervisorRole`, `canReceiveStaffAlert`
- **File yang Diizinkan:** `src/domain/staff-role.ts`
- **File Test:** [`tests/unit/staff-role-alert-delivery.test.ts`](../tests/unit/staff-role-alert-delivery.test.ts)

### `staff.visit_evidence` — Kontrak bukti kedatangan kunjungan

- **Deskripsi:** Jendela bukti deterministik (jadwal s.d. min(tiba, durasi+buffer)), penyusunan bukti TAP/OTW/PHOTO/CHAT, dan kandidat chat yang wajib direview. Tanpa menulis arrived_at.
- **File Kanonis:** [`src/domain/visit-evidence.ts`](../src/domain/visit-evidence.ts)
- **Ekspor Kanonis:** `resolveEvidenceWindow`, `buildVisitEvidence`, `hasVisitEvidence`, `DEFAULT_WINDOW_BUFFER_MINUTES`
- **Simbol Terlarang di Luar Kanonis:** `resolveEvidenceWindow`, `buildVisitEvidence`, `hasVisitEvidence`
- **File yang Diizinkan:** `src/domain/visit-evidence.ts`, `src/services/visit-evidence.service.ts`, `src/scripts/backfill-visit-evidence.ts`
- **File Test:** [`tests/unit/visit-evidence.test.ts`](../tests/unit/visit-evidence.test.ts)

### `tenant.resolve` — Resolusi ID tenant admin

- **Deskripsi:** Mendapatkan tenant_id dari request Fastify admin secara aman dengan fallback DEFAULT_TENANT_ID.
- **File Kanonis:** [`src/routes/admin/settings-helpers.ts`](../src/routes/admin/settings-helpers.ts)
- **Ekspor Kanonis:** `resolveTenantId`, `requireTenantId`
- **Simbol Terlarang di Luar Kanonis:** `resolveTenant`, `resolveTenantId`
- **File yang Diizinkan:** `src/routes/admin/settings-helpers.ts`
- **File Test:** *Belum didefinisikan*

### `tenant.scope` — Isolasi tenant pembacaan baris

- **Deskripsi:** Gerbang kanonis yang hanya mengembalikan baris milik tenant pemanggil (atau baris tanpa tenant_id/data lama), dan menolak baris milik tenant lain.
- **File Kanonis:** [`src/utils/tenant-scope.ts`](../src/utils/tenant-scope.ts)
- **Ekspor Kanonis:** `tenantScopedRow`
- **Simbol Terlarang di Luar Kanonis:** `tenantScopedRow`
- **File yang Diizinkan:** `src/utils/tenant-scope.ts`
- **File Test:** [`tests/unit/tenant-scope.test.ts`](../tests/unit/tenant-scope.test.ts)

### `text.strip_edges` — Pembersihan tepi token kata utuh

- **Deskripsi:** Membuang karakter non-alfanumerik (a-z, 0-9) di awal dan akhir token hasil split spasi sebelum dicocokkan dengan himpunan kata.
- **File Kanonis:** [`src/utils/text-edge.ts`](../src/utils/text-edge.ts)
- **Ekspor Kanonis:** `stripNonAlnumEdges`
- **Simbol Terlarang di Luar Kanonis:** `stripNonAlnumEdges`
- **File yang Diizinkan:** `src/utils/text-edge.ts`
- **File Test:** [`tests/unit/text-edge.test.ts`](../tests/unit/text-edge.test.ts)

### `time.wib` — Waktu Indonesia Barat (WIB)

- **Deskripsi:** Operasi waktu dan tanggal berbasis WIB (UTC+7), offset milidetik, konversi UTC, dan batasan hari WIB.
- **File Kanonis:** [`src/utils/wib-time.ts`](../src/utils/wib-time.ts)
- **Ekspor Kanonis:** `WIB_OFFSET_MS`, `getWibNow`, `wibDayBoundsUtc`, `formatWibTime`, `wibDayRangeToUtc`, `formatWibDateYYYYMMDD`, `getWibDayName`
- **Simbol Terlarang di Luar Kanonis:** `WIB_OFFSET_MS`, `getWibNow`, `wibDayBoundsUtc`, `formatWibTime`, `wibDayRangeToUtc`
- **File yang Diizinkan:** `src/utils/wib-time.ts`, `src/utils/time-wib.ts`
- **File Test:** [`tests/unit/wib-time-consolidation.test.ts`](../tests/unit/wib-time-consolidation.test.ts)

### `treatment.catalog_value` — Resolusi nilai treatment dari katalog

- **Deskripsi:** Mencari harga treatment (promo/original) dari katalog tenant dengan pencocokan alias, bundle, multi-item, dan fallback kategori Ã¢â‚¬â€ tanpa DB langsung.
- **File Kanonis:** [`src/services/treatment-value.service.ts`](../src/services/treatment-value.service.ts)
- **Ekspor Kanonis:** `resolveTreatmentValue`
- **Simbol Terlarang di Luar Kanonis:** `resolveTreatmentValue`
- **File yang Diizinkan:** `src/services/treatment-value.service.ts`
- **File Test:** [`tests/unit/capi-value-no-hardcode.test.ts`](../tests/unit/capi-value-no-hardcode.test.ts)

### `ui.day_schedule_layout` — Mesin layout jadwal harian kanonis (cluster, lane, menit ke piksel)

- **Deskripsi:** Satu-satunya mesin penyusun event jadwal harian: clustering tumpang-tindih, pembagian lane side-by-side, konversi menit ke piksel, geser tanggal WIB, filter bidan, dan pilihan label kartu per varian - dipakai sidebar LiveChat, modal jadwal, dan halaman Reservations. Dilarang menulis ulang clustering/lane di komponen.
- **File Kanonis:** [`packages/admin-dashboard/src/utils/staffTimeline.ts`](../packages/admin-dashboard/src/utils/staffTimeline.ts)
- **Ekspor Kanonis:** `buildDayGridEvents`, `toDayGridRect`, `buildStaffFilterOptions`, `shiftDateKey`, `filterEventsByStaff`, `selectCardLabels`
- **Simbol Terlarang di Luar Kanonis:** `buildDayGridEvents`, `toDayGridRect`, `shiftDateKey`, `filterEventsByStaff`, `selectCardLabels`
- **File yang Diizinkan:** `packages/admin-dashboard/src/utils/staffTimeline.ts`
- **File Test:** [`tests/unit/staff-timeline-slots.test.ts`](../tests/unit/staff-timeline-slots.test.ts)

### `ui.panel_resize` — Geometri resize panel samping kanonis

- **Deskripsi:** Batas minimum/maksimum lebar panel kanan, pembatasan terhadap viewport, dan konversi gerak drag ke lebar panel - murni tanpa DOM.
- **File Kanonis:** [`packages/admin-dashboard/src/utils/panelResize.ts`](../packages/admin-dashboard/src/utils/panelResize.ts)
- **Ekspor Kanonis:** `RIGHT_SIDEBAR_DEFAULT_WIDTH`, `RIGHT_SIDEBAR_MIN_WIDTH`, `RIGHT_SIDEBAR_MAX_WIDTH`, `clampRightSidebarWidth`, `widthFromDrag`
- **Simbol Terlarang di Luar Kanonis:** `clampRightSidebarWidth`, `widthFromDrag`
- **File yang Diizinkan:** `packages/admin-dashboard/src/utils/panelResize.ts`
- **File Test:** [`tests/unit/panel-resize.test.ts`](../tests/unit/panel-resize.test.ts)

### `whatsapp.chat_pagination` — Paginasi daftar chat WAHA

- **Deskripsi:** Mengambil seluruh chat WAHA dengan limit/offset eksplisit (default WAHA hanya 20 chat per halaman) plus guard anti-infinite-loop, dedupe id, callback pembatalan/progres, batas aman maxChats, dan jeda antar halaman. Dipakai oleh WahaClient.getAllChats.
- **File Kanonis:** [`src/integrations/waha/chat-pagination.ts`](../src/integrations/waha/chat-pagination.ts)
- **Ekspor Kanonis:** `collectAllChats`
- **Simbol Terlarang di Luar Kanonis:** 
- **File yang Diizinkan:** `src/integrations/waha/chat-pagination.ts`
- **File Test:** [`tests/unit/waha-chat-pagination.test.ts`](../tests/unit/waha-chat-pagination.test.ts)

### `whatsapp.message_id` — Validasi & klasifikasi format WhatsApp Message ID

- **Deskripsi:** Leaf util murni tanpa I/O untuk validasi format message ID reply_to per provider (WAHA serialized vs WABA wamid) dan deteksi error format ID untuk fallback fail-open.
- **File Kanonis:** [`src/utils/whatsapp-message-id.ts`](../src/utils/whatsapp-message-id.ts)
- **Ekspor Kanonis:** `isValidReplyToForProvider`, `isReplyIdFormatError`
- **Simbol Terlarang di Luar Kanonis:** `isValidReplyToForProvider`, `isReplyIdFormatError`
- **File yang Diizinkan:** `src/utils/whatsapp-message-id.ts`
- **File Test:** [`tests/unit/whatsapp-message-id.test.ts`](../tests/unit/whatsapp-message-id.test.ts)

### `whatsapp.pin_state_domain` — Normalisasi status pin WhatsApp (domain pin-state)

- **Deskripsi:** Normalisasi nilai pinned WAHA (timestamp ms/detik, null/0 = lepas, kunci absen/negatif/NaN = tidak diketahui), konstruksi JID target PN/LID dari nomor customer, dan resolusi baris otoritatif dengan prioritas LID lalu PN. Murni tanpa I/O.
- **File Kanonis:** [`src/domain/pin-state.ts`](../src/domain/pin-state.ts)
- **Ekspor Kanonis:** `NormalizedWahaPin`, `normalizeWahaPinnedValue`, `buildPinTargetJids`, `resolveAuthoritativePinRow`
- **Simbol Terlarang di Luar Kanonis:** `NormalizedWahaPin`, `normalizeWahaPinnedValue`, `buildPinTargetJids`, `resolveAuthoritativePinRow`
- **File yang Diizinkan:** `src/domain/pin-state.ts`
- **File Test:** [`tests/unit/pin-state.test.ts`](../tests/unit/pin-state.test.ts)

### `whatsapp.pin_sync_service` — Sinkronisasi status pin WhatsApp targeted per percakapan

- **Deskripsi:** Refresh & pre-check status pin satu percakapan dari WAHA secara targeted per tenant (getWahaClientForTenant, single-flight read, cache LID TTL): flag OFF/provider WABA = disabled tanpa panggilan WAHA; refresh menerapkan hasil lewat CAS conversationService.applyExternalPinState + grace lalu SSE conversation.updated; pre-check read-only tanpa grace/tulis/SSE. Tanpa scan daftar chat dan tanpa cron/polling.
- **File Kanonis:** [`src/services/pin-sync.service.ts`](../src/services/pin-sync.service.ts)
- **Ekspor Kanonis:** `PinSyncService`, `PinRefreshResult`, `PinPrecheckResult`, `pinSyncService`
- **Simbol Terlarang di Luar Kanonis:** `PinSyncService`, `PinRefreshResult`, `PinPrecheckResult`, `pinSyncService`
- **File yang Diizinkan:** `src/services/pin-sync.service.ts`
- **File Test:** [`tests/unit/conversation-pin-refresh.test.ts`](../tests/unit/conversation-pin-refresh.test.ts)

### `whatsapp.send_failure` — Klasifikasi kegagalan kirim WhatsApp kanonis

- **Deskripsi:** Klasifier murni kegagalan kirim WAHA/WABA menjadi PROVIDER_DOWN/RATE_LIMIT/RECIPIENT_INVALID/CONTENT_REJECTED/CUTOFF/UNKNOWN dengan httpStatus & retryable Ã¢â‚¬â€ satu seam agar driver tidak membuang status HTTP dan worker follow-up dapat membedakan gangguan provider dari kesalahan item.
- **File Kanonis:** [`src/integrations/whatsapp/send-failure.ts`](../src/integrations/whatsapp/send-failure.ts)
- **Ekspor Kanonis:** `classifySendFailure`, `SendFailureKind`, `NormalizedSendFailure`
- **Simbol Terlarang di Luar Kanonis:** `classifySendFailure`, `SendFailureKind`, `NormalizedSendFailure`
- **File yang Diizinkan:** `src/integrations/whatsapp/send-failure.ts`, `src/integrations/whatsapp/gateway.types.ts`, `src/integrations/whatsapp/waha.driver.ts`, `src/integrations/whatsapp/waba.driver.ts`, `src/services/typing.service.ts`, `src/services/follow-up-engine.service.ts`, `src/services/whatsapp-provider-health.service.ts`
- **File Test:** [`tests/unit/whatsapp-send-failure-classifier.test.ts`](../tests/unit/whatsapp-send-failure-classifier.test.ts)

---

## 3. Cara Menambah atau Mengubah Modul Kanonis

1. Pastikan kapabilitas baru benar-benar bersifat fondasional dan dipakai lintas modul.
2. Daftarkan entri baru di `scripts/module-registry.json`.
3. Jalankan `npm run docs:modules` untuk memperbarui dokumen ini.
4. Jalankan `npx vitest run tests/unit/module-registry.test.ts` untuk memastikan kepatuhan skema dan fakta disk.
