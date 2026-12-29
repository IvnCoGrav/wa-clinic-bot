import { vi, beforeEach } from 'vitest';
import { faqCacheService } from '../src/services/faq-cache.service';
import { setCustomerRepository, InMemoryCustomerRepository } from '../src/repositories/customer.repository';
import { setConversationRepository, InMemoryConversationRepository } from '../src/repositories/conversation.repository';
import { setMessageRepository, InMemoryMessageRepository } from '../src/repositories/message.repository';

// Isolasi environment antar-file test.
//
// process.env dipakai bersama oleh semua file test yang berjalan di worker yang
// sama. Tanpa pemulihan, file yang mengubah variabel (mis. mengosongkan
// KENARI_API_KEY atau FB_PIXEL_ID) dapat menggagalkan file berikutnya hanya
// karena urutan distribusi file — persis yang membuat hasil lokal berbeda dari
// CI. Snapshot diambil sekali per worker; setiap file berikutnya memulihkan
// variabel ke kondisi awal. Bila worker memang baru per file, blok ini menjadi
// no-op yang tidak berbahaya.
const ENV_SNAPSHOT_KEY = '__VITEST_ENV_SNAPSHOT__';
const existingSnapshot = process.env[ENV_SNAPSHOT_KEY];
if (!existingSnapshot) {
  process.env[ENV_SNAPSHOT_KEY] = JSON.stringify(process.env);
} else {
  try {
    const snapshot = JSON.parse(existingSnapshot) as Record<string, string>;
    for (const key of Object.keys(process.env)) {
      if (key !== ENV_SNAPSHOT_KEY && !(key in snapshot)) delete process.env[key];
    }
    for (const [key, value] of Object.entries(snapshot)) {
      if (key === ENV_SNAPSHOT_KEY) continue;
      process.env[key] = value;
    }
  } catch {
    // Snapshot rusak: jangan gagalkan seluruh suite, cukup mulai dari env apa adanya.
  }
}

// PLAN 8 FASE 5a/5b/5c: inject test double persistensi secara EKSPLISIT.
// - Level modul (di bawah): aktif sebelum beforeAll mana pun — karena beforeAll
//   berjalan SEBELUM beforeEach pertama, tanpa ini service fail-closed akan
//   melempar saat setup test (bukan bug, tapi konsekuensi fail-closed yang benar).
// - beforeEach: instance BARU per test agar store tidak bocor antar-test.
setCustomerRepository(new InMemoryCustomerRepository());
setConversationRepository(new InMemoryConversationRepository());
setMessageRepository(new InMemoryMessageRepository());

beforeEach(() => {
  faqCacheService.clearMemoryCache();
  setCustomerRepository(new InMemoryCustomerRepository());
  setConversationRepository(new InMemoryConversationRepository());
  setMessageRepository(new InMemoryMessageRepository());
});

// Matikan burst coalescing secara global supaya semua test deterministik:
// pesan text langsung diproses/di-enqueue, tidak tergantung nilai .env lokal
// (mis. BURST_COALESCE_MS=5000) yang membuat pesan ter-buffer selama window
// dan menggagalkan test yang mengharap state/enqueue per-pesan.
process.env.BURST_COALESCE_MS = '0';
// DISABLE_REDIS sengaja TIDAK di-set global: flag itu mematikan jalur Redis di
// live-chat-hub.service sehingga test mode Redis aktif ikut gagal. Test yang
// memang butuh fallback in-memory memanggil forceDisconnectRedis() atau
// men-set env sendiri secara eksplisit (opt-in per test).

// Force ORS & Google Maps to skip HTTP calls by clearing the API key before any module is loaded.
// calculateRoute() / calculateDistance() return null immediately when apiKey is falsy,
// which triggers the Haversine fallback in DeliveryService (deterministic, no network).
process.env.ORS_API_KEY = '';
process.env.GOOGLE_MAPS_API_KEY = '';

// Blank WAHA_WEBHOOK_SECRET so the /webhook route runs in no-auth mode during tests
// (deterministic, not dependent on the local .env value). Test files that intentionally
// verify the secret/401 path (e.g. waha-webhook.test.ts) set their own value explicitly.
process.env.WAHA_WEBHOOK_SECRET = '';
// Ar-008: route kini fail-closed tanpa secret; test perlu izin eksplisit.
process.env.WAHA_ALLOW_UNSIGNED_WEBHOOK = 'true';

// buildApp() fail-closed bila ADMIN_API_KEY kosong. Nilai ini WAJIB ditetapkan
// di sini, bukan diwarisi dari .env lokal: di CI tidak ada .env, sehingga file
// test yang memanggil buildApp() di beforeAll hanya lolos bila kebetulan satu
// worker sudah diisi file lain lebih dulu. Akibatnya hasil berbeda antara mesin
// lokal dan CI, dan urutan distribusi file antar-worker menentukan lulus/gagal.
// Test yang memang menguji perilaku fail-closed mengosongkan nilai ini sendiri
// lalu memulihkannya (tests/unit/production_edge_cases.test.ts).
process.env.ADMIN_API_KEY = 'test-admin-api-key';

// Test environment label mocks
process.env.ENABLE_WAHA_HOLD_LABEL = 'true';
process.env.ENABLE_LIFECYCLE_LABELS = 'true';
process.env.BACKUP_ENCRYPTION_KEY = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';

// Kredensial Meta CAPI deterministik. Beberapa file test lama (capi-action-source,
// purchase-event-id-stability, meta-capi-guard-and-dedup, dst.) tidak menyetel
// FB_PIXEL_ID/FB_CAPI_ACCESS_TOKEN sendiri sehingga hanya lolos bila .env lokal
// menyediakannya — dan gagal di CI. Nilai dummy membuat hasil sama di mana pun.
// File yang menguji jalur fail-closed tetap menghapus/mengosongkannya sendiri
// (tests/integration/capi-config-admin.test.ts, meta-attribution-debug.test.ts).
process.env.FB_PIXEL_ID = 'test-pixel-id';
process.env.FB_CAPI_ACCESS_TOKEN = 'test-capi-access-token';

// Blank LLM keys so the AI Router (default ON) never hits the network during tests.// rawLlmCall() throws when apiKey is empty/mock, so the CircuitBreaker falls back to
// rule-based classification (deterministic, offline). Tests that exercise the LLM path
// set a mock key explicitly.
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
// ADR-001: wildcard test-wide agar suite lama (tenantId arbitrer) tidak terblokir
// gerbang single-tenant. Perilaku default (owner-only / fail-closed) diuji EKSPLISIT
// di tests/unit/copilot-single-tenant-gate.test.ts dengan raw allowlist sendiri.
process.env.COPILOT_ALLOWED_TENANT_IDS = '*';
process.env.AI_MODEL_ROUTER = '';
process.env.AI_MODEL_FALLBACK_CHAIN = ''; // blanking rantai fallback supaya test legacy (model-fallback) deterministik
process.env.LLM_FALLBACK_BASE_URL = ''; // pastikan test tidak mencoba tembak external API
process.env.LLM_FALLBACK_API_KEY = '';
process.env.ENABLE_SELF_LEARNING = 'false';
process.env.USE_V3_AGENT = 'false';
process.env.MAX_INBOUND_MESSAGE_AGE_SECONDS = '0'; // default 0 saat test agar timestamp fixture statis tidak ter-drop
process.env.HUMANIZER_TYPING_AVERAGE_WPM = '48';
process.env.HUMANIZER_MAX_TYPING_DELAY_MS = '6500';
process.env.HUMANIZER_TYPING_REACTION_MS = '300';

// Mock Prisma client globally for all unit and integration tests to fail fast
// and trigger the in-memory fallback stores instantly when Postgres is offline.
vi.mock('../src/db/client', () => {
  return {
    prisma: {
      customer: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
        deleteMany: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      conversation: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockImplementation(() => {
          const p = Promise.reject(new Error('Database offline'));
          (p as any).catch = p.catch.bind(p);
          return p;
        }),
      },
      message: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        createMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        groupBy: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      knowledgeChunk: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        delete: vi.fn().mockRejectedValue(new Error('Database offline')),
        deleteMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      tenantPersona: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      tenantAiConfig: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      reservation: {
        delete: vi.fn().mockRejectedValue(new Error('Database offline')),
        deleteMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      reservationArchive: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        delete: vi.fn().mockRejectedValue(new Error('Database offline')),
        deleteMany: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      followUp: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        groupBy: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        createMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      followUpTemplate: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        createMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      adClick: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        delete: vi.fn().mockRejectedValue(new Error('Database offline')),
        deleteMany: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      // CTWA Greeting Catcher (tenant-aware). Default offline → service pakai
      // fallback memori; test jalur-DB memasang double sendiri via spyOn.
      ctwaCampaignCatcher: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        delete: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
        deleteMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      // Stage 5 (RC-04): durable turn inbox/outbox.
      inboundTurn: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      outboundAttempt: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      aiEvaluation: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
        aggregate: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      legacyStaging: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      tenant: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      landingPage: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        delete: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      wabaTemplate: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
        deleteMany: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      generalFaqStaging: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      medicalFaqStaging: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      staff: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        delete: vi.fn().mockRejectedValue(new Error('Database offline')),
        deleteMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      staffSession: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        deleteMany: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      // SEC-AUDIT-02: sesi admin kini di DB (hash). Default offline agar
      // service memakai fallback memori; test jalur-DB memasang double sendiri.
      adminSession: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        delete: vi.fn().mockRejectedValue(new Error('Database offline')),
        deleteMany: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      child: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
        delete: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      fewShotExemplar: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        deleteMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      tenantPromptConfig: {
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      clinicPolicy: {
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        deleteMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      clinicService: {
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        createMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
        deleteMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      deliveryTier: {
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        createMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        deleteMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      // Fase 1r: log notifikasi admin (default offline → service pakai fallback memori;
      // test jalur-DB memasang double sendiri).
      adminNotificationLog: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      // Google Sheets rekapan (Fase 0): default offline → service fail-closed
      // (tidak pernah menulis tanpa config); test jalur-DB pasang double sendiri.
      tenantSheetsConfig: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      sheetsSyncOutbox: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      customerAddress: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        createMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
        delete: vi.fn().mockRejectedValue(new Error('Database offline')),
        deleteMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      reservationItem: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        createMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
        delete: vi.fn().mockRejectedValue(new Error('Database offline')),
        deleteMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      quickReply: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
        delete: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      auditLog: {
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      retentionPolicy: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      staffRetentionSnapshot: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
        deleteMany: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      staffScorecardPolicy: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      staffScorecardSnapshot: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
        deleteMany: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      visitArrivalEvidence: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        createMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
        deleteMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        count: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      reservationStaffAssignmentLog: {
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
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
      customerLabel: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        createMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
        delete: vi.fn().mockRejectedValue(new Error('Database offline')),
        deleteMany: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      whatsappFavorite: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        createMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
        delete: vi.fn().mockRejectedValue(new Error('Database offline')),
        deleteMany: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      whatsappFavoriteSync: {
        findUnique: vi.fn().mockRejectedValue(new Error('Database offline')),
        findFirst: vi.fn().mockRejectedValue(new Error('Database offline')),
        findMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        create: vi.fn().mockRejectedValue(new Error('Database offline')),
        createMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        update: vi.fn().mockRejectedValue(new Error('Database offline')),
        updateMany: vi.fn().mockRejectedValue(new Error('Database offline')),
        upsert: vi.fn().mockRejectedValue(new Error('Database offline')),
        delete: vi.fn().mockRejectedValue(new Error('Database offline')),
        deleteMany: vi.fn().mockRejectedValue(new Error('Database offline')),
      },
      $transaction: vi.fn().mockRejectedValue(new Error('Database offline')),
      $queryRaw: vi.fn().mockRejectedValue(new Error('Database offline')),
      $queryRawUnsafe: vi.fn().mockRejectedValue(new Error('Database offline')),
      $connect: vi.fn().mockResolvedValue(undefined),
      $disconnect: vi.fn().mockResolvedValue(undefined),
    },
  };
});

// Mock Google Calendar service so migration tests don't hang waiting for OAuth/HTTPS
vi.mock('../src/services/google-calendar.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/google-calendar.service')>();
  return {
    ...actual,
    googleCalendarService: {
      createEvent: vi.fn().mockResolvedValue({ id: 'mock-calendar-event-id' }),
      updateEvent: vi.fn().mockResolvedValue({ id: 'mock-calendar-event-id' }),
      deleteEvent: vi.fn().mockResolvedValue(undefined),
      initialize: vi.fn().mockResolvedValue(undefined),
    },
  };
});
