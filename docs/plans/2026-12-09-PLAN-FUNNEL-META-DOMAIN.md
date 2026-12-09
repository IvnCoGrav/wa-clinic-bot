# PLAN — Domain Tunggal Funnel Meta Pixel & CAPI (Revisi v2)

- **Tanggal:** 2026-12-09
- **Revisi:** 2 — hasil audit plan v1 (13 temuan), siap dieksekusi setelah Fase 0
- **Status:** `MENUNGGU KEPUTUSAN OWNER` (Fase 0.2 = domain kanonis). Belum ada perubahan kode.
- **Sumber audit:** `A-001` s.d. `A-013` (audit plan v1, 2026-12-09)
- **Cakupan:** `src/services/capi.service.ts`, `src/services/capi.helpers.ts`, `src/routes/landing.route.ts`, `src/landing/public/external-tracker.js`, `src/landing/public/go.html`, `src/services/html-sanitizer.ts`, `src/routes/tracking.route.ts`, `src/routes/admin/meta-attribution.subroute.ts`, `packages/admin-dashboard/src/pages/tenant/MetaClickCatcher.tsx`, dokumentasi.
- **Tidak termasuk cakupan:** WAHA/label, skema Prisma (tanpa migrasi), dependency runtime baru.

**Tujuan:** seluruh funnel Meta (PageView, AddToCart, Contact, InitiateCheckout, Lead, Purchase/ReturningCustomerPurchase) konsisten memakai **satu domain landing kanonis** sesuai `Tenant.landing_domain` + `AdClick.landingUrl`, dan browser Pixel **tidak lagi** dijalankan di host engine `app.*` untuk event AddToCart.

**Prinsip:** non-hardcode & tenant-aware; `trustLandingUrlForCapi` tetap menjadi gerbang anti-spoofing `event_source_url`; satu seam kanonis per operasi (`fireWebsiteAddToCart`); tanpa dependency baru; setiap fase ditutup gerbang regresi.

---

## 0. Ringkasan Temuan Audit Plan v1 (konteks untuk pelaksana)

| ID | Temuan | Perbaikan di plan v2 |
|---|---|---|
| A-001 | Snippet Fase 2.2 memakai `isBot`/`clickData`/`fullLandingUrl`/`tenantDomain` yang terkurung di dalam `try` → tidak bisa dikompilasi | Fase 2.1 (hoist state ke scope fungsi) |
| A-002 | LP internal (`go.html`, RAW_HTML via `html-sanitizer`) redirect langsung ke `wa.me` → tidak lewat `/cta`, AddToCart browser tetap di host `app.*` tanpa CAPI | Fase 3.3 + 3.4 (pemanggil kedua seam di `POST /api/tracking/click`) |
| A-003 | `isWebsiteEvent` memakai `phoneKey` pra-enrichment DB → AddToCart admin/manual ber-`id` salah label `website` | Fase 1.3 (`rawPhone` pasca-enrichment) |
| A-004 | Fallback `event_id = trackingCode` (2 karakter, 1024 kombinasi) → tabrakan dedup Meta lintas pengguna | Fase 1.1 (`atc_srv_<tc>_<ts36>`) |
| A-005 | Refactor guard mengubah perilaku PageView sandbox tanpa disengaja | Fase 1.2 (3 cabang eksplisit) |
| A-006 | `atc_event_id` bocor ke `event_source_url` lewat merge query `/cta` | Fase 2.2 (delete di 2 tempat) |
| A-007 | AddToCart anonim tanpa match key (fbc/fbp/ip+UA) | Fase 1.1 (gate fail-closed) |
| A-008 | Keputusan domain bukan config ringan; dokumentasi `.com` vs `.online` bertentangan; `.com` sedang direview Meta | Fase 0 (Confirmation Gate + query verifikasi) |
| A-009 | Probe kesehatan baru melemah & cek CSP jadi tak bermakna | Fase 4.1 (kontrak probe baru) |
| A-010 | `META_FUNNEL.md`, `INTEGRASI_LANDING_EXTERNAL.md`, rebuild `dist` dashboard belum masuk plan | Fase 4.2 |
| A-011 | `setTimeout 120ms` bukan gerbang deterministik | Fase 3.1 (tanpa jeda; CAPI = otoritas) |
| A-012 | Domain `app.*` masih hardcode di `external-tracker.js` | Fase 3.2 (inject server) |
| A-013 | Query DB sia-sia per klik (`customer.id = atc_...`) | Fase 1.1 (`customer: { phone: '' }` tanpa `id`) |

Bukti kode (verified 2026-12-09): `dummy-filter.ts:13`, `capi.service.ts:472-485 / 489 / 530-559 / 646-654 / 869`, `capi-event-id.ts:19-30 / 87-91`, `capi.helpers.ts:166-259`, `landing.route.ts:581-592 / 601-685 / 780 / 834-870 / 911-918`, `external-tracker.js:174-205 / 234`, `go.html:294-408`, `html-sanitizer.ts:120-146 / 281 / 337`, `tracking.route.ts:202-214 / 351-444 / 536`, `meta-attribution.subroute.ts:758-800`, `Caddyfile:18-24`, `customer-bypass.ts:150`.

---

## FASE 0 — Confirmation Gate Domain (BLOCKING, non-code)

**Blast radius:** konfigurasi DB tenant + keputusan owner. Tidak ada kode.

### 0.1 Verifikasi state riil (wajib, jangan percaya dokumen)

```bash
# di server live
docker compose exec -T db psql -U postgres -d wa_clinic_db -c \
"SELECT id, landing_domain, meta_pixel_id, waba_business_account_id FROM tenants WHERE id='default-tenant';"

docker compose exec -T db psql -U postgres -d wa_clinic_db -c \
"SELECT split_part(split_part(\"landingUrl\",'://',2),'/',1) AS host, count(*)
 FROM ad_clicks WHERE \"createdAt\" > now() - interval '30 days'
 GROUP BY 1 ORDER BY 2 DESC;"
```

**Acceptance:** hasil query dilampirkan; menyelesaikan kontradiksi `docs/KNOWN_ISSUES.md:1083` (`.com`) vs `:2949` (`.online`).

### 0.2 Keputusan owner tertulis (pilih satu, catat di `docs/KNOWN_ISSUES.md`)

- **Opsi A — kanonis `.online`:** update `tenants.landing_domain`. Konsekuensi: klik historis `.com` direwrite oleh `trustLandingUrlForCapi`; data source `.com` yang sedang direview Meta ditinggalkan.
- **Opsi B — kanonis `.com`:** iklan & LP dipindah ke `.com` (DNS/Caddy), `.online` diberi redirect 301. Konsekuensi: kerja infra + potensi downtime.
- **Opsi C — dataset terpisah:** DITOLAK untuk scope ini (LOC besar; lihat `docs/KNOWN_ISSUES.md:1095`).

### 0.3 (Opsional, hanya jika LP internal dipakai iklan)

Tambah site block Caddy untuk domain tenant agar `/go` dan `/:slug` benar-benar disajikan di domain kanonis. Tanpa ini, browser Pixel LP internal **selalu** berada di `app.*` (batasan melekat, lihat 3.3).

### 0.4 Verifikasi pemasangan `external-tracker.js`

Semua LP iklan wajib memuat:

```html
<script src="https://<APP_DOMAIN>/assets/external-tracker.js?tenant=default-tenant" defer></script>
```

**Acceptance:** `curl -s <LP_URL> | grep -c external-tracker.js` >= 1 dan `landing_page_views.landingUrl` host = `Tenant.landing_domain`.

> **Gate:** Fase 1 boleh paralel. **Fase 2 & 3 TIDAK BOLEH di-deploy** sebelum 0.2 selesai.

---

## FASE 1 — Seam kanonis + kontrak service

**Blast radius:** `src/services/capi.service.ts` (backward-compatible untuk seluruh event chat & admin).

### 1.1 Tambah seam `fireWebsiteAddToCart` (setelah `fireCapiEvent`, setelah baris 420)

```ts
export const ATC_EVENT_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;

export interface WebsiteAddToCartParams {
  tenantId: string;
  eventId?: string | null;
  trackingCode?: string | null;
  landingUrl?: string | null;
  fbclid?: string | null;
  fbp?: string | null;
  fbc?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  source: 'cta' | 'landing-click';
}

/**
 * Seam kanonis AddToCart website (intent pra-chat). SATU pintu untuk:
 * `GET /cta` (LP eksternal) dan `POST /api/tracking/click` (LP internal).
 * Fail-closed: tanpa event_source_url atau tanpa identitas -> TIDAK dikirim.
 * event_id: `atc_event_id` klien (dedup browser<->server) atau id unik server.
 */
export function fireWebsiteAddToCart(params: WebsiteAddToCartParams): void {
  const eventSourceUrl = String(params.landingUrl || '').trim();
  const hasCookieIdentity = Boolean(String(params.fbc || '').trim() || String(params.fbp || '').trim());
  const hasNetworkIdentity = Boolean(
    String(params.ipAddress || '').trim() && String(params.userAgent || '').trim()
  );

  if (!eventSourceUrl) {
    console.warn(`[CAPI ATC SKIP] event_source_url kosong (tenant=${params.tenantId}, source=${params.source}) - isi Tenant.landing_domain.`);
    return;
  }
  if (!hasCookieIdentity && !hasNetworkIdentity) {
    console.warn(`[CAPI ATC SKIP] tanpa identitas fbc/fbp/ip+UA (tenant=${params.tenantId}, source=${params.source}).`);
    return;
  }

  const rawEventId = String(params.eventId || '').trim();
  const isBrowserDedup = ATC_EVENT_ID_RE.test(rawEventId);
  // DILARANG memakai trackingCode 2 karakter sebagai event_id (tabrakan dedup Meta).
  const eventId = isBrowserDedup
    ? rawEventId
    : `atc_srv_${String(params.trackingCode || 'anon')}_${Date.now().toString(36)}`;

  capiService.sendCapiEvent({
    eventName: 'AddToCart',
    customer: { phone: '' }, // tanpa id -> tanpa query customer & tanpa external_id sintetis
    adClick: {
      fbclid: params.fbclid || null,
      fbp: params.fbp || null,
      fbc: params.fbc || null,
      ipAddress: params.ipAddress || null,
      userAgent: params.userAgent || null,
      landingUrl: eventSourceUrl,
      trackingCode: params.trackingCode || undefined,
      utmSource: params.utmSource || null,
      utmMedium: params.utmMedium || null,
      utmCampaign: params.utmCampaign || null,
    },
    eventId,
    tenantId: params.tenantId,
    customData: {
      content_name: 'WhatsApp CTA',
      content_category: 'CTWA',
      source: isBrowserDedup ? `${params.source}-browser-dedup` : `${params.source}-server-only`,
    },
  }).catch((err) => logBestEffortError('capi.add_to_cart_website', err, { tenantId: params.tenantId, eventId }));
}
```

### 1.2 Guard — 3 cabang eksplisit (ganti blok `capi.service.ts:472-485`)

```ts
    // PageView: perilaku lama DIPERTAHANKAN (tidak pernah kena guard dummy-PH).
    // AddToCart website anonim: tanpa nomor WA -> hanya filter dummy-PH yang dilewati,
    //   sandbox/staff/bypass/internal TETAP memblokir.
    const isPageViewEvent = eventName === 'PageView';
    const isAnonymousWebsiteAddToCart =
      eventName === 'AddToCart' &&
      !String(customer?.phone || '').trim() &&
      !adClick?.ctwa_clid;
    if (
      !isPageViewEvent && (
      customer?.is_sandbox_test ||
      customer?.is_internal_staff ||
      (!isAnonymousWebsiteAddToCart && isDummyOrTestContact(customer?.phone, customer?.name, customer?.is_sandbox_test)) ||
      customer?.is_admin_labeled === true ||
      hasBypassLabel(customer) ||
      (await checkCustomerBypass({ customerId: customer?.id, phone: customer?.phone, tenantId }))
      )
    ) {
```

> `checkCustomerBypass` sudah early-return saat `!customerId && !phone` (`src/utils/customer-bypass.ts:150`) -> nol query untuk anonim.

### 1.3 Klasifikasi `action_source` (ganti baris `capi.service.ts:869`)

```ts
      // Ditentukan SETELAH enrichment DB: customer ber-ID saja yang nomornya ada di DB
      // tetap dihitung 'chat'. rawPhone = fullCustomer.phone || adClick.phone (baris 587).
      const hasResolvedPhone = Boolean(String(rawPhone || '').trim());
      const isWebsiteEvent =
        eventName === 'PageView' ||
        (eventName === 'AddToCart' && !hasResolvedPhone && !isCtwaBusinessMessaging);
```

### 1.4 Hardening `external_id` sintetis (baris `capi.service.ts:649-651`)

```ts
      const isSyntheticExternalId = rawExternalId
        ? rawExternalId.startsWith('pv_') || rawExternalId.startsWith('atc_') ||
          rawExternalId.startsWith('temp_') || rawExternalId.startsWith('synthetic_')
        : false;
```

### 1.5 Test (tambahkan ke `tests/unit/capi-action-source.test.ts`, bukan file baru)

Kasus wajib:

1. AddToCart anonim + `fbc` -> `action_source: 'website'`, `event_source_url` sesuai, `event_id` = `atc_...`, **tanpa** `external_id`.
2. AddToCart anonim tanpa identitas apa pun -> seam **tidak** memanggil `sendCapiEvent`.
3. AddToCart ber-phone -> `action_source: 'chat'`.
4. AddToCart `{ id }` dengan phone dari DB (mock `prisma.customer.findFirst`) -> `action_source: 'chat'` (regresi A-003).
5. AddToCart anonim `is_sandbox_test` -> di-skip.
6. `PageView` `is_sandbox_test` -> **tetap terkirim** (kontrak lama dipertahankan).
7. Fallback id cocok `/^atc_srv_/` dan **tidak** sama dengan `trackingCode`.

**Gate Fase 1:**

```bash
npx vitest run tests/unit/capi-action-source.test.ts tests/unit/attribution-integrity-fase4.test.ts tests/unit/capi-event-id-contract.test.ts
npm run typecheck
```

---

## FASE 2 — `/cta`: hapus browser Pixel, pindah ke seam

**Blast radius:** `src/routes/landing.route.ts`, `src/services/capi.helpers.ts`.

### 2.1 Hoist state (sebelum `try {` baris 590)

```ts
    // State lintas-blok (scope fungsi, BUKAN module-level agar tidak bocor antar-request).
    let isBot = false;
    let clickData: Record<string, any> | null = null;
    let fullLandingUrl = '';
    let tenantDomain = '';
```

Lalu di dalam `try`:

- `:592` -> `isBot = !isTest && isBotOrCrawler(ua);`
- `:601` -> hapus deklarasi `let tenantDomain = '';` (tetap assignment)
- `:615` -> `fullLandingUrl = query.landing_url || (`
- `:650` -> `clickData = {`

> `let trackingCode` (581) dan `isTest` (585) sudah di scope fungsi — tidak perlu diubah.

**Acceptance 2.1:** `npm run typecheck` hijau; grep memastikan tidak ada variabel `let` baru di level module.

### 2.2 Bersihkan `atc_event_id` dari URL

- `landing.route.ts:626-630`: tambahkan `rawParams.delete('atc_event_id');`
- `capi.helpers.ts:224-229`: tambahkan `parsed.searchParams.delete('atc_event_id');`

### 2.3 Hapus `pixelBlock` (834-846) & jeda 300ms

Ganti blok HTML `<script>` menjadi:

```ts
  <script nonce="${nonce}">
    window.location.replace(${JSON.stringify(waUrl)});
  </script>
```

(Hapus `${pixelBlock}` dan `setTimeout`.)

### 2.4 Panggil seam (setelah `try/catch` tracking, setelah baris 780)

```ts
    // AddToCart server-side = satu-satunya wakil funnel klik CTA.
    // Browser Pixel TIDAK dimuat di /cta (host app.*).
    if (!isBot && !isTest && pixelId) {
      const { fireWebsiteAddToCart } = await import('../services/capi.service');
      fireWebsiteAddToCart({
        tenantId: content.tenant_id,
        eventId: query.atc_event_id || null,
        trackingCode: trackingCode || null,
        landingUrl: trustLandingUrlForCapi(fullLandingUrl, tenantDomain),
        fbclid: clickData?.fbclid ?? null,
        fbp: clickData?.fbp ?? null,
        fbc: clickData?.fbc ?? null,
        ipAddress: clickData?.ipAddress ?? null,
        userAgent: clickData?.userAgent ?? null,
        utmSource: clickData?.utmSource ?? null,
        utmMedium: clickData?.utmMedium ?? null,
        utmCampaign: clickData?.utmCampaign ?? null,
        source: 'cta',
      });
    }
```

> `isBot`/`isTest`/`pixelId` sudah tersedia di scope handler; `content` adalah konteks landing tenant yang sama.

### 2.5 Test

- `tests/unit/landing-url-attribution.test.ts` #1: hapus `expect(res.body).toContain("fbq('track', 'AddToCart'")`; ganti:
  ```ts
  expect(res.body).not.toContain('connect.facebook.net');
  expect(res.body).not.toContain("fbq(");
  ```
  Pertahankan `Promo%5B<trackingCode>%5D`. Tambahkan spy `capiService.sendCapiEvent` -> `event_name='AddToCart'`, `action_source='website'`, `event_id='atc_abc123'` saat `?atc_event_id=atc_abc123`.
- Test baru: `atc_event_id` tidak valid -> `event_id` cocok `/^atc_srv_/`; `event_source_url` **tidak** mengandung `atc_event_id`.
- `tests/integration/landing-csp.test.ts`: assertion CSP **tidak diubah** (CSP masih dipakai LP internal/`pricelist`); ubah hanya judul/komentar menjadi "CSP landing internal, bukan /cta".

**Gate Fase 2:**

```bash
npx vitest run tests/unit/landing-url-attribution.test.ts tests/integration/landing-csp.test.ts tests/unit/attribution-integrity-fase4.test.ts
```

---

## FASE 3 — Browser Pixel di LP + CAPI dari `tracking/click`

**Blast radius:** `external-tracker.js`, `go.html`, `html-sanitizer.ts`, `tracking.route.ts`, handler `/assets`.

### 3.1 `src/landing/public/external-tracker.js` — handler klik AddToCart

Sisipkan di akhir `applyToAnchor` (setelah baris 204):

```js
    // AddToCart browser-side di domain LP (bukan app.*) + eventID kembar untuk CAPI.
    if (!anchor.getAttribute('data-external-tracker-click-bound')) {
      anchor.setAttribute('data-external-tracker-click-bound', '1');
      anchor.addEventListener('click', function (ev) {
        try {
          if (ev.defaultPrevented) return;
          if (typeof ev.button === 'number' && ev.button !== 0) return;
          if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;

          var target;
          try { target = new URL(anchor.getAttribute('href'), window.location.href); } catch (e) { return; }

          var atcEventId = 'atc_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8);
          target.searchParams.set('atc_event_id', atcEventId);
          anchor.setAttribute('href', target.toString());

          if (typeof window.fbq === 'function') {
            window.fbq('track', 'AddToCart',
              { content_name: 'WhatsApp CTA', content_category: 'CTWA' },
              { eventID: atcEventId });
          }
        } catch (_) { /* fail-open: navigasi default tetap jalan */ }
      });
    }
```

**Tanpa** `preventDefault`/`setTimeout` — CAPI adalah otoritas; `fbevents` memakai `sendBeacon` saat unload.

### 3.2 Hapus hardcode domain — `external-tracker.js:217-235`

```js
  var TRACKING_API_BASE_URL = '__TRACKING_API_BASE_URL__';

  function getBaseApiUrl() {
    try {
      /* ... deteksi currentScript tetap ... */
      if (currentScript && currentScript.src) return new URL(currentScript.src).origin;
    } catch (_) {}
    return TRACKING_API_BASE_URL || '';
  }
```

Di `sendPageViewBeacon`: tambahkan `if (!baseUrl) return;`
Di `landing.route.ts:911-918`: tambahkan `.replace('__TRACKING_API_BASE_URL__', resolvePublicBaseUrl(request))`.

### 3.3 LP internal — eventID deterministik

- `landing.route.ts:366`: `fbq('track','${e}', {}, { eventID: atcEventId });`
- `go.html`: buat `const atcEventId = 'atc_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8);` **sebelum** `fetch`, tambahkan `eventID: atcEventId` ke `payload`, pindahkan `__EVENTS_ONCLICK__` ke sebelum `fetch` (hapus duplikat di `:396`).
- `html-sanitizer.ts:305-315`: tambahkan `eventID: atcEventId`; `:337`: `{ eventID: atcEventId }`; definisikan `atcEventId` di awal handler klik.

> Batasan melekat: browser Pixel LP internal tetap dieksekusi di host tempat LP disajikan. Jika LP internal dipakai iklan, selesaikan Fase 0.3 agar host = domain kanonis.

### 3.4 `src/routes/tracking.route.ts` — CAPI AddToCart (LP internal)

Sisipkan di dalam cabang setelah `trackingCode` tersedia (cabang sukses `:421-422` dan fallback `:431-441`), non-blocking:

```ts
      if (!isTestMode) {
        const rawEventId = typeof body.eventID === 'string' ? body.eventID.trim() : '';
        void (async () => {
          try {
            const { fireWebsiteAddToCart } = await import('../services/capi.service');
            const tenantLandingDomain = await resolveTenantLandingDomain(tenant_id);
            fireWebsiteAddToCart({
              tenantId: tenant_id,
              eventId: rawEventId,
              trackingCode,
              landingUrl: trustLandingUrlForCapi(landingUrl, tenantLandingDomain),
              fbclid, fbp, fbc, ipAddress, userAgent,
              utmSource, utmMedium, utmCampaign,
              source: 'landing-click',
            });
          } catch (_scErr) { logBestEffortError('tracking.click_atc_capi', _scErr); }
        })();
      }
```

**Gate Fase 3:**

```bash
npx vitest run tests/unit/external-tracker-pixel.test.ts tests/unit/meta-pixel-health.test.ts
```

Test baru: `POST /api/tracking/click` dengan `eventID` -> spy CAPI `AddToCart`, `event_source_url` host = tenant domain, `event_id` = `eventID` klien.

---

## FASE 4 — Probe, dashboard, dokumentasi

### 4.1 `src/routes/admin/meta-attribution.subroute.ts:758-800`

```ts
      const tenantId = tenantOf(request); // jangan hardcode 'default-tenant'
      const res = await fastify.inject({
        method: 'GET',
        url: '/cta',
        headers: { 'user-agent': 'MetaPixelHealthBot/1.0 (HealthCheck)' },
      });
      const tracker = await fastify.inject({
        method: 'GET',
        url: `/assets/external-tracker.js?tenant=${encodeURIComponent(tenantId)}`,
      });
      const body = res.body || '';
      const trackerBody = tracker.body || '';

      const noPixelOnCta = !body.includes("fbq('init'") && !body.includes('connect.facebook.net');
      const hasCtaRedirect = res.statusCode === 200 && body.includes('wa.me/');
      const xfoDeny = String(res.headers['x-frame-options'] || '').toUpperCase() === 'DENY';
      const trackerPixelConfigured = /var DEFAULT_PIXEL_ID = '\d{6,20}'/.test(trackerBody);
      const trackerAddToCart = trackerBody.includes("fbq('track', 'AddToCart'");
      const isOk = hasCtaRedirect && noPixelOnCta && xfoDeny && trackerPixelConfigured && trackerAddToCart;
```

`checks: { noPixelOnCta, xfoDeny, trackerPixelConfigured, trackerAddToCart }`.

Update `tests/unit/meta-pixel-health.test.ts` (assert body `/cta` tidak memuat `fbq(`) dan label `packages/admin-dashboard/src/pages/tenant/MetaClickCatcher.tsx:610-624` -> "Browser Pixel tidak di /cta".

> Probe memakai UA `MetaPixelHealthBot` yang sudah terdaftar di `isBotOrCrawler` (`tracking.route.ts:178`) sehingga tidak membuat AdClick dan tidak memicu seam.

### 4.2 Dokumentasi wajib

- `docs/META_FUNNEL.md:17,30` — AddToCart bukan lagi event browser di `/cta`.
- `docs/INTEGRASI_LANDING_EXTERNAL.md:251` — server `/cta` mengirim CAPI, bukan Pixel.
- `docs/FEATURE_INVENTORY.md` — kontrak baru + seam `fireWebsiteAddToCart`.
- `docs/KNOWN_ISSUES.md` — tutup temuan split domain; catat A-002/A-008 + keputusan Fase 0.2.
- Rebuild dashboard: `cd packages/admin-dashboard && npm run build`, lalu restart bot.
- `graphify update .` setelah edit kode.

---

## FASE 5 — Gerbang regresi & deploy

```bash
npm run typecheck
npm run build
npm run check:reuse
npm test
```

**Smoke test (staging / Meta Test Events):**

1. LP `?fbclid=test123` -> Network: PageView browser + beacon `eventID` sama.
2. Klik tombol WA -> `fbq AddToCart` dengan `atc_event_id`, URL `/cta?atc_event_id=...`.
3. HTML `/cta` **tanpa** `connect.facebook.net` / `fbq(`.
4. `docker compose logs app | grep '\[CAPI EVENT\]'` -> `AddToCart` `events_received: 1`, `event_source_url` = domain kanonis, **tidak ada** `app.*`.
5. Events Manager: AddToCart muncul **satu kali** per klik (dedup), PageView/Contact/Lead/Purchase di domain yang sama.

**Rollback:** `git revert <commit>` -> `docker compose up -d --build app`. Tidak ada migrasi DB, jadi rollback tidak butuh restore data.

---

## Peta blast radius

| File | Fase | Risiko |
|---|---|---|
| `src/services/capi.service.ts` | 1 | Semua event CAPI (chat/admin) — mitigasi: test kontrak guard |
| `src/routes/landing.route.ts` | 2 | `/cta` (funnel utama iklan) |
| `src/landing/public/external-tracker.js` | 3 | Semua LP eksternal |
| `src/landing/public/go.html` + `src/services/html-sanitizer.ts` | 3 | LP internal |
| `src/routes/tracking.route.ts` | 3 | Beacon PageView + klik LP internal |
| `meta-attribution.subroute.ts` + dashboard | 4 | Monitoring admin |

## Yang sengaja TIDAK dilakukan

- Tidak mengubah CSP global (`applyLandingSecurityHeaders`) — masih dipakai LP internal & `pricelist`.
- Tidak menambah dependency/flag runtime baru.
- Tidak membuat nama event Meta baru (`AddToCart` dipertahankan agar riwayat optimasi iklan tidak hilang).
- Tidak menyentuh WAHA/label.

## Keputusan yang masih dibutuhkan

1. **Fase 0.2:** domain kanonis `kalababyspa.online` atau `kalababyspa.com`? (menentukan seluruh isi `event_source_url`).
2. **LP internal dipakai iklan?** Jika ya, setujui Fase 0.3 (Caddy site block domain tenant). Jika tidak, catat sebagai limitation di `docs/KNOWN_ISSUES.md`.
