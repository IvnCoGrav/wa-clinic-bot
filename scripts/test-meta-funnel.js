/**
 * Uji funnel Meta CAPI lengkap (PageView -> AddToCart -> Contact -> InitiateCheckout -> Lead -> Purchase)
 * memakai `test_event_code` dari Events Manager > Test Events.
 *
 * Fungsi:
 *  - Memakai kontrak PRODUKSI (bukan payload karangan):
 *      PageView/AddToCart  -> action_source 'website' + event_source_url + client_user_agent
 *      Contact/InitiateCheckout/Lead/Purchase -> action_source 'chat'
 *      event_id kontrak dedup browser<->server (trackingCode murni) + Purchase deterministik
 *  - Domain `event_source_url` bisa dipilih via --domain (default https://app.kalababyspa.com/).
 *  - PROBE dulu 1 event (PageView). Jika Meta membalas "does not match an active Test Events
 *    session", skrip BERHENTI (exit 3) dan TIDAK mengirim 5 event lain, supaya dataset riil
 *    tidak tercemar (insiden TEST26999/TEST53350 di docs/KNOWN_ISSUES.md).
 *
 * Pemakaian:
 *   node scripts/test-meta-funnel.js --test-event-code=TEST12345 \
 *     --domain=https://app.kalababyspa.com/ [--pixel=123] [--token=EAAG...] \
 *     [--phone=6200000000000] [--value=1000] [--tenant=default-tenant] [--dry-run]
 *
 * Kredensial (prioritas): flag CLI > env FB_PIXEL_ID / FB_CAPI_ACCESS_TOKEN.
 * Token TIDAK pernah dicetak.
 */

'use strict';

const crypto = require('crypto');

const args = Object.fromEntries(
  process.argv.slice(2)
    .map((a) => a.replace(/^--/, ''))
    .map((a) => {
      const i = a.indexOf('=');
      return i === -1 ? [a, true] : [a.slice(0, i), a.slice(i + 1)];
    })
);

const GRAPH_BASE = process.env.GRAPH_API_BASE_URL || 'https://graph.facebook.com';
const GRAPH_VER = process.env.GRAPH_API_VERSION || 'v26.0';

const pixelId = args.pixel || process.env.FB_PIXEL_ID;
const accessToken = args.token || process.env.FB_CAPI_ACCESS_TOKEN;
const testEventCode = String(args['test-event-code'] || '').trim();
const tenantId = String(args.tenant || 'default-tenant');
const dryRun = args['dry-run'] === true || args['dry-run'] === '1';

let domain = String(args.domain || 'https://app.kalababyspa.com/').trim();
if (!/^https?:\/\//i.test(domain)) domain = `https://${domain}`;
if (!domain.endsWith('/')) domain += '/';

if (!pixelId || !accessToken || !testEventCode) {
  console.error('Pemakaian: node scripts/test-meta-funnel.js --test-event-code=CODE [--domain=https://host/] [--pixel=ID] [--token=TOKEN] [--dry-run]');
  console.error('pixel, token, dan test_event_code wajib ada (CLI atau env FB_PIXEL_ID/FB_CAPI_ACCESS_TOKEN).');
  process.exit(1);
}

try {
  new URL(domain);
} catch {
  console.error(`--domain tidak valid: ${domain}`);
  process.exit(1);
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const normalizePhone = (raw) => {
  const digits = String(raw).replace(/[^0-9]/g, '');
  if (digits.startsWith('0')) return `62${digits.slice(1)}`;
  if (digits.startsWith('62')) return digits;
  return `62${digits}`;
};

// Nomor default SENGAJA tidak mungkin valid (62 lalu 0) agar tidak menabrak data riil.
const phone = String(args.phone || '6200000000000');
const hashedPhone = sha256(normalizePhone(phone));
const purchaseValue = Number(args.value || 1000);

const runId = `test_${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
// Simulasi trackingCode browser<->server (event_id murni untuk event yang punya counterpart browser).
const trackingCode = `tt_${crypto.randomBytes(4).toString('hex')}`;
const eventTime = Math.floor(Date.now() / 1000);
const userAgent = 'meta-funnel-test-script/1.0';
const fbc = `fb.1.${Date.now()}.funnel_${runId}`;
const fbp = `fb.1.${Date.now()}.funnel_${runId}`;

const userData = () => ({
  ph: [hashedPhone],
  client_user_agent: userAgent,
  fbp,
  fbc,
});

const events = [
  {
    event_name: 'PageView',
    action_source: 'website',
    event_id: `pv_${runId}`,
    event_source_url: domain,
    user_data: userData(),
    custom_data: { traffic_source: 'test' },
  },
  {
    event_name: 'AddToCart',
    action_source: 'website',
    event_id: trackingCode,
    event_source_url: domain,
    user_data: userData(),
    custom_data: { content_name: 'WhatsApp CTA', content_category: 'CTWA', traffic_source: 'test' },
  },
  {
    event_name: 'Contact',
    action_source: 'chat',
    event_id: trackingCode,
    event_source_url: domain,
    user_data: userData(),
    custom_data: { traffic_source: 'test' },
  },
  {
    event_name: 'InitiateCheckout',
    action_source: 'chat',
    event_id: trackingCode,
    event_source_url: domain,
    user_data: userData(),
    custom_data: { traffic_source: 'test' },
  },
  {
    event_name: 'Lead',
    action_source: 'chat',
    event_id: trackingCode,
    event_source_url: domain,
    user_data: userData(),
    custom_data: { traffic_source: 'test' },
  },
  {
    event_name: 'Purchase',
    action_source: 'chat',
    event_id: `pur_${tenantId}_${runId}`,
    event_source_url: domain,
    user_data: userData(),
    custom_data: {
      value: purchaseValue,
      currency: 'IDR',
      order_id: runId,
      is_repeat_order: false,
      customer_type: 'new',
      traffic_source: 'test',
    },
  },
].map((e) => ({ ...e, event_time: eventTime }));

const endpoint = `${GRAPH_BASE}/${GRAPH_VER}/${pixelId}/events?access_token=${accessToken}`;
const maskedEndpoint = `${GRAPH_BASE}/${GRAPH_VER}/${pixelId}/events?access_token=<TOKEN TERSEMBUNYI>`;

async function post(batch) {
  const payload = {
    data: batch,
    test_event_code: testEventCode,
  };
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

function isInactiveTestCode(body) {
  return (body?.messages || []).some((m) => /does not match an active Test Events session/i.test(String(m || '')));
}

function printBatch(title, batch) {
  console.log(`\n=== ${title} ===`);
  for (const e of batch) {
    console.log(
      `- ${e.event_name.padEnd(17)} action_source=${e.action_source.padEnd(8)} event_id=${e.event_id}`
    );
  }
  console.log(`event_source_url: ${domain}`);
}

(async () => {
  console.log('=== Uji Funnel Meta CAPI (Test Events) ===');
  console.log(`pixel          : ${pixelId}`);
  console.log(`test_event_code: ${testEventCode}`);
  console.log(`domain         : ${domain}`);
  console.log(`run_id         : ${runId}`);
  console.log(`trackingCode   : ${trackingCode}`);
  console.log(`dry-run        : ${dryRun ? 'YA (tidak mengirim apa pun)' : 'tidak'}`);

  if (dryRun) {
    printBatch('Dry-run: 6 event yang AKAN dikirim', events);
    console.log('\nPayload lengkap batch:');
    console.log(JSON.stringify({ data: events, test_event_code: testEventCode }, null, 2));
    return;
  }

  // --- LANGKAH 1: PROBE (1 event) agar kode test tidak aktif tidak mencemari dataset riil.
  const probe = [events[0]];
  printBatch('Langkah 1 — PROBE PageView', probe);
  console.log(`POST ${maskedEndpoint}`);

  let probeRes;
  try {
    probeRes = await post(probe);
  } catch (err) {
    console.error(`Gagal memanggil Graph API: ${err.message}`);
    process.exit(2);
  }

  console.log(`HTTP ${probeRes.status}`);
  console.log(JSON.stringify(probeRes.body, null, 2));

  if (isInactiveTestCode(probeRes.body)) {
    console.error('\n⚠️ test_event_code TIDAK aktif. PageView ini sudah DIPROSES NORMAL (masuk dataset riil).');
    console.error('   5 event berikutnya TIDAK dikirim untuk membatasi pencemaran data (khususnya Purchase).');
    console.error('   Buka tab Test Events yang masih terbuka di Events Manager, salin kode segar, lalu ulangi.');
    process.exit(3);
  }

  if (probeRes.status !== 200) {
    console.error('\n✘ Probe ditolak Meta. 5 event berikutnya TIDAK dikirim.');
    process.exit(4);
  }

  // --- LANGKAH 2: sisa funnel.
  const rest = events.slice(1);
  printBatch('Langkah 2 — Sisa funnel (AddToCart -> Purchase)', rest);
  console.log(`POST ${maskedEndpoint}`);

  let restRes;
  try {
    restRes = await post(rest);
  } catch (err) {
    console.error(`Gagal memanggil Graph API: ${err.message}`);
    process.exit(2);
  }

  console.log(`HTTP ${restRes.status}`);
  console.log(JSON.stringify(restRes.body, null, 2));

  if (isInactiveTestCode(restRes.body)) {
    console.error('\n⚠️ Kode test berubah tidak aktif di tengah jalan — 5 event ini masuk dataset riil.');
    process.exit(3);
  }

  const received = Number(restRes.body?.events_received ?? 0);
  if (restRes.status === 200 && received > 0) {
    console.log(`\n✔ ${received} event diterima Meta sebagai TEST EVENT.`);
    console.log('   Buka Events Manager > Test Events dan verifikasi:');
    console.log(`   - 6 event berurutan: PageView, AddToCart, Contact, InitiateCheckout, Lead, Purchase`);
    console.log(`   - kolom URL/domain menampilkan ${domain}`);
    console.log('   - action_source: website untuk PageView/AddToCart, chat untuk 4 event lainnya');
    console.log(`   - event_id Contact/InitiateCheckout/Lead sama (${trackingCode}) = kontrak dedup browser<->server`);
    console.log(`   - Purchase value ${purchaseValue} IDR, order_id ${runId}`);
  } else {
    console.log('\n✘ Sebagian/seluruh event ditolak. Periksa pesan error di atas.');
    process.exit(4);
  }
})();
