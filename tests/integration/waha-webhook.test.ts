import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { buildApp } from '../../src/app';
import { conversationService } from '../../src/services/conversation.service';
import { customerService } from '../../src/services/customer.service';
import { queueService } from '../../src/services/queue.service';
import { messageService } from '../../src/services/message.service';
import { wahaClient } from '../../src/integrations/waha/client';
import { FastifyInstance } from 'fastify';
import { seedAiScopeAll } from '../helpers/seed-ai-scope';
import { DEFAULT_TENANT_ID } from '../../src/config/tenant';

// #142: timeout dinaikkan per-file (default 5s terlalu ketat saat full-suite paralel
// — cold-import app/cron + I/O media saat worker kelebihan beban). Bukan perubahan perilaku kode.
describe('WAHA Webhook & Guard Clause Integration Tests', { timeout: 20000 }, () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    process.env.HUMANIZER_ENABLED = 'false';
    process.env.LLM_API_KEY = 'mock_llm_key';
    process.env.WAHA_API_KEY = 'my_waha_api_key_secret';
    await queueService.forceDisconnectRedis();
    await seedAiScopeAll();
    app = buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await queueService.close();
  });

  it('POST /webhook: process WAHA event message and apply idempotency', async () => {
    const waMessageId = `waha_test_msg_${Date.now()}`;
    const payload = {
      event: 'message',
      session: 'default',
      payload: {
        id: waMessageId,
        from: '628999888777@c.us',
        fromMe: false,
        timestamp: 1700000000,
        body: 'Halo admin',
        _data: { notifyName: 'Customer WAHA' },
      },
    };

    // First Payload Request
    const res1 = await app.inject({
      method: 'POST',
      url: '/webhook',
      payload,
    });

    expect(res1.statusCode).toBe(200);
    expect(JSON.parse(res1.body)).toEqual({ status: 'EVENT_PROCESSED' });

    // Second Duplicate Request with SAME waMessageId
    const res2 = await app.inject({
      method: 'POST',
      url: '/webhook',
      payload,
    });

    expect(res2.statusCode).toBe(200);
    expect(JSON.parse(res2.body)).toEqual({ status: 'IGNORED_DUPLICATE' });
  });

  it('POST /webhook: Explicit Guard Clause prevents LLM/bot replies when is_human_handling is active', async () => {
    const phone = `628777${Date.now()}`;
    const customer = await customerService.getOrCreateCustomer(phone, 'Human Test Customer', DEFAULT_TENANT_ID);
    const conversation = await conversationService.getOrCreateConversation(customer.id, DEFAULT_TENANT_ID);

    // Update conversation state in conversationService memory map
    await conversationService.updateConversationState(
      conversation.id,
      {
        isHumanHandling: true,
        humanHandlingSince: new Date(),
      },
      DEFAULT_TENANT_ID
    );

    // Pasang label hold di mock WAHA agar terdeteksi masih dalam hold
    await wahaClient.addLabel(`${phone}@c.us`, 'hold');

    const payload = {
      event: 'message',
      session: 'default',
      payload: {
        id: `waha_human_msg_${Date.now()}`,
        from: `${phone}@c.us`,
        fromMe: false,
        timestamp: 1700000000,
        body: 'Halo apakah ada manusia?',
      },
    };

    const res = await app.inject({
      method: 'POST',
      url: '/webhook',
      payload,
    });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ status: 'HUMAN_HANDLING_ACTIVE_SILENT' });
  });

  it('POST /webhook: should verify X-Webhook-Secret signature security token', async () => {
    // Set secret token
    process.env.WAHA_WEBHOOK_SECRET = 'my_secret_token_abc';

    const payload = {
      event: 'message',
      session: 'default',
      payload: {
        id: `waha_secret_msg_${Date.now()}`,
        from: '628999111222@c.us',
        fromMe: false,
        timestamp: 1700000000,
        body: 'test webhook secret',
      },
    };

    // 1. Tanpa header -> 401
    const resNoHeader = await app.inject({
      method: 'POST',
      url: '/webhook',
      payload,
    });
    expect(resNoHeader.statusCode).toBe(401);

    // 2. Header salah -> 401
    const resWrongHeader = await app.inject({
      method: 'POST',
      url: '/webhook',
      headers: {
        'x-webhook-secret': 'wrong_token',
      },
      payload,
    });
    expect(resWrongHeader.statusCode).toBe(401);

    // 3. Header benar -> 200
    const resValidHeader = await app.inject({
      method: 'POST',
      url: '/webhook',
      headers: {
        'x-webhook-secret': 'my_secret_token_abc',
      },
      payload,
    });
    expect(resValidHeader.statusCode).toBe(200);

    // Cleanup env to blank so subsequent tests run in no-auth mode
    process.env.WAHA_WEBHOOK_SECRET = '';
  });

  it('POST /webhook: should bypass messages from numbers labeled as Admin', async () => {
    const adminPhone = `628111222333`;
    const chatId = `${adminPhone}@c.us`;

    // Pasang label Admin di mock WAHA
    await wahaClient.addLabel(chatId, 'Admin');

    const payload = {
      event: 'message',
      session: 'default',
      payload: {
        id: `waha_admin_msg_${Date.now()}`,
        from: chatId,
        fromMe: false,
        timestamp: 1700000000,
        body: 'Halo ini pegawai/admin',
      },
    };

    const res = await app.inject({
      method: 'POST',
      url: '/webhook',
      payload,
    });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ status: 'IGNORED_ADMIN' });

    // Hapus label Admin setelah pengujian
    await wahaClient.removeLabel(chatId, 'Admin');
  });

  it('POST /webhook: menyimpan gambar inbound (WAHA) ke storage/media/inbound dan melampirkan metadata media', async () => {
    const { mediaService } = await import('../../src/services/media.service');
    const saveSpy = vi.spyOn(mediaService, 'saveInboundMedia');
    const enqueueSpy = vi.spyOn(queueService, 'enqueueMessage');

    const phone = `628777${Date.now()}`;
    const waMessageId = `waha_img_msg_${Date.now()}`;
    const payload = {
      event: 'message',
      session: 'default',
      payload: {
        id: waMessageId,
        from: `${phone}@c.us`,
        fromMe: false,
        timestamp: 1700000000,
        type: 'image',
        caption: 'Foto hasil USG',
        message: {
          imageMessage: {
            mimetype: 'image/jpeg',
            caption: 'Foto hasil USG',
          },
        },
        _data: { notifyName: 'Customer Image' },
      },
    };

    const res = await app.inject({
      method: 'POST',
      url: '/webhook',
      payload,
    });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ status: 'EVENT_PROCESSED' });

    // 1. Media diunduh & disimpan via mediaService dengan buffer + mimeType.
    expect(saveSpy).toHaveBeenCalledTimes(1);
    const saveArg = saveSpy.mock.calls[0][0];
    expect(saveArg.tenantId).toBe(DEFAULT_TENANT_ID);
    expect(saveArg.mimeType).toBe('image/jpeg');
    expect(Buffer.isBuffer(saveArg.buffer)).toBe(true);

    // 2. Pesan di-enqueue membawa metadata media (hdUrl path inbound privat).
    expect(enqueueSpy).toHaveBeenCalledTimes(1);
    const queuedMedia = enqueueSpy.mock.calls[0][0].incomingMessage.media;
    expect(queuedMedia).toBeTruthy();
    expect(queuedMedia.hdUrl).toMatch(/^\/media\/inbound\/default-tenant\//);
    expect(queuedMedia.mimeType).toBe('image/jpeg');
    expect(queuedMedia.caption).toBe('Foto hasil USG');

    // 3. File benar-benar tersimpan di storage/media/inbound/<tenantId>.
    const filePath = mediaService.filePathFromRelativeUrl(queuedMedia.hdUrl)!;
    expect(fs.existsSync(filePath)).toBe(true);

    // 4. Tunggu worker memproses → pesan INBOUND tercatat dengan payload_raw.media.
    const customer = await customerService.getCustomerByPhone(phone, DEFAULT_TENANT_ID);
    const conversation = await conversationService.getOrCreateConversation(customer!.id, DEFAULT_TENANT_ID);
    await new Promise((resolve) => setTimeout(resolve, 700));
    const messages = await messageService.getRecentMessages(conversation.id, 5, DEFAULT_TENANT_ID);
    const inbound = messages.find((m) => m.direction === 'INBOUND');
    expect(inbound).toBeTruthy();
    expect(inbound.payload_raw?.media?.hdUrl).toMatch(/^\/media\/inbound\//);

    // Cleanup file media hasil test agar tidak mencemari storage.
    try {
      fs.unlinkSync(filePath);
    } catch { /* ignore */ }

    saveSpy.mockRestore();
    enqueueSpy.mockRestore();
  });

  it('POST /webhook: fromMe admin reply resets human handling auto-release timer', async () => {
    const phone = `628999${Date.now()}`;
    const customer = await customerService.getOrCreateCustomer(phone, 'Human Test Customer', DEFAULT_TENANT_ID);
    const conversation = await conversationService.getOrCreateConversation(customer.id, DEFAULT_TENANT_ID);

    // Aktifkan human handling dengan timer 5 jam yang lalu (mendekati batas auto-release 6 jam)
    await conversationService.updateConversationState(
      conversation.id,
      {
        isHumanHandling: true,
        humanHandlingSince: new Date(Date.now() - 1000 * 60 * 60 * 5),
        escalationReason: 'complex_query',
      },
      DEFAULT_TENANT_ID
    );

    const payload = {
      event: 'message',
      session: 'default',
      payload: {
        id: `waha_fromme_msg_${Date.now()}`,
        chatId: `${phone}@c.us`,
        fromMe: true,
        timestamp: 1700000000,
        body: 'Baik Bunda, nanti kami konfirmasi ya',
      },
    };

    const res = await app.inject({
      method: 'POST',
      url: '/webhook',
      payload,
    });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ status: 'IGNORED_OUTBOUND' });

    // Beri kesempatan fire-and-forget reset (DB offline -> memory store) selesai
    await new Promise((r) => setTimeout(r, 0));

    const refreshed = await conversationService.getOrCreateConversation(customer.id, DEFAULT_TENANT_ID);
    expect(refreshed.is_human_handling).toBe(true);
    expect(refreshed.human_handling_since).toBeTruthy();
    const since = new Date(refreshed.human_handling_since).getTime();
    expect(since).toBeGreaterThan(Date.now() - 5000);
  });

  it('POST /webhook: message.edited (payload resmi WAHA) meneruskan editedMessageId + body', async () => {
    const spy = vi
      .spyOn(messageService, 'updateMessageContent')
      .mockResolvedValue(true);

    const payload = {
      event: 'message.edited',
      session: 'default',
      payload: {
        id: 'false_628123456789@c.us_EDITACTIONKEY',
        editedMessageId: '3EB0ABCDEF123456',
        body: 'Teks yang sudah diedit admin',
      },
    };

    const res = await app.inject({ method: 'POST', url: '/webhook', payload });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ status: 'EDIT_PROCESSED' });
    expect(spy).toHaveBeenCalledWith(
      '3EB0ABCDEF123456',
      'Teks yang sudah diedit admin',
      expect.anything()
    );

    spy.mockRestore();
  });

  it('POST /webhook: GPS shareloc tetap diingest via choke point meski chat berlabel bypass (insiden #138)', async () => {
    // Kasus G1/G2 (KNOWN_ISSUES #138): dulu path bypass ADMIN mengembalikan
    // IGNORED_ADMIN TANPA sinkron GPS sama sekali — koordinat hilang diam-diam.
    // Choke point kini mengingest SEBELUM semua return path (bypass/blocked/scope/human).
    const phone = `628555${Date.now()}`;
    const customer = await customerService.getOrCreateCustomer(phone, 'GPS Choke Bypass', DEFAULT_TENANT_ID);
    await customerService.setLabelFlags(phone, { isAdminLabeled: true, isHoldLabeled: false }, DEFAULT_TENANT_ID);

    const ingestMod = await import('../../src/services/location-ingest.service');
    const ingestSpy = vi
      .spyOn(ingestMod.locationIngestService, 'ingestGpsPin')
      .mockResolvedValue({ status: 'saved', reason: 'gps_pin' });

    const payload = {
      event: 'message',
      session: 'default',
      payload: {
        id: `waha_gps_choke_${Date.now()}`,
        from: `${phone}@c.us`,
        fromMe: false,
        timestamp: Math.floor(Date.now() / 1000),
        body: '',
        type: 'location',
        location: { latitude: -7.3564516847907635, longitude: 112.78985794633627, address: 'Jl. Rungkut No. 1' },
        _data: { notifyName: 'GPS Choke Bypass' },
      },
    };

    const res = await app.inject({ method: 'POST', url: '/webhook', payload });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ status: 'IGNORED_ADMIN' });
    expect(ingestSpy).toHaveBeenCalledTimes(1);
    expect(ingestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: DEFAULT_TENANT_ID,
        customer: expect.objectContaining({ id: customer.id }),
        incomingMessage: expect.objectContaining({
          type: 'location',
          location: expect.objectContaining({
            latitude: -7.3564516847907635,
            longitude: 112.78985794633627,
            address: 'Jl. Rungkut No. 1',
          }),
        }),
      })
    );

    ingestSpy.mockRestore();
  });

  it('POST /webhook: live location meneruskan isLive + address + name + accuracy ke choke point', async () => {
    const phone = `628577${Date.now()}`;
    await customerService.getOrCreateCustomer(phone, 'GPS Live', DEFAULT_TENANT_ID);
    await customerService.setLabelFlags(phone, { isAdminLabeled: true, isHoldLabeled: false }, DEFAULT_TENANT_ID);

    const ingestMod = await import('../../src/services/location-ingest.service');
    const ingestSpy = vi
      .spyOn(ingestMod.locationIngestService, 'ingestGpsPin')
      .mockResolvedValue({ status: 'saved', reason: 'gps_pin' });

    const payload = {
      event: 'message',
      session: 'default',
      payload: {
        id: `waha_gps_live_${Date.now()}`,
        from: `${phone}@c.us`,
        fromMe: false,
        timestamp: Math.floor(Date.now() / 1000),
        body: '',
        type: 'live_location',
        _data: {
          notifyName: 'GPS Live',
          message: {
            liveLocationMessage: {
              degreesLatitude: -7.31,
              degreesLongitude: 112.75,
              accuracyInMeters: 9.5,
              address: 'Jl. Live No. 2',
              name: 'Live Bunda',
            },
          },
        },
      },
    };

    const res = await app.inject({ method: 'POST', url: '/webhook', payload });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ status: 'IGNORED_ADMIN' });
    expect(ingestSpy).toHaveBeenCalledTimes(1);
    expect(ingestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: DEFAULT_TENANT_ID,
        incomingMessage: expect.objectContaining({
          type: 'live_location',
          location: expect.objectContaining({
            latitude: -7.31,
            longitude: 112.75,
            isLive: true,
            accuracyM: 9.5,
            address: 'Jl. Live No. 2',
            name: 'Live Bunda',
          }),
        }),
      })
    );

    ingestSpy.mockRestore();
  });

  it('POST /webhook: meneruskan referral CTWA WAHA ke matchAdClickAndFireContact (Issue #119)', async () => {
    const attrMod = await import('../../src/services/ad-attribution.service');
    const attrSpy = vi
      .spyOn(attrMod, 'matchAdClickAndFireContact')
      .mockResolvedValue({ matched: true, strippedText: 'Halo' } as any);

    const phone = `628133${Date.now().toString().slice(-6)}`;
    const ctwaClid = 'AfiAndhVXv11SVsc5IxbflJRvrJOHBl2GoLULF8ZUcAyk7pBCPpmUOyoG7ttTwqKD7yX2w9TBCtAqBiHT77Hma1DafFvhNHY0lHzbF863EKfTz8ulGRtS8PYDBSQv5YQl0vc5tyimWW5b8tc_YFA7LG-acM5xRhwqS1hxgLyDaoqh0rQaa';
    const payload = {
      event: 'message',
      session: 'default',
      payload: {
        id: `waha_ctwa_msg_${Date.now()}`,
        from: `${phone}@c.us`,
        fromMe: false,
        timestamp: Math.floor(Date.now() / 1000),
        body: 'Hallo Bu Bidan, Saya mau booking home service. Bagaimana Caranya ?',
        _data: {
          notifyName: 'Wieda Endah Kelaswara',
          message: {
            extendedTextMessage: {
              text: 'Hallo Bu Bidan, Saya mau booking home service. Bagaimana Caranya ?',
              contextInfo: {
                externalAdReply: {
                  ctwaClid,
                  sourceId: '120250673996340235',
                  sourceApp: 'instagram',
                  sourceUrl: 'https://www.instagram.com/p/Dd0LihqAEmX/',
                  title: 'PROMO KHUSUS SURABAYA & SIDOARJO!',
                },
              },
            },
          },
        },
      },
    };

    const res = await app.inject({ method: 'POST', url: '/webhook', payload });
    expect(res.statusCode).toBe(200);

    expect(attrSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        isNewCustomerRecord: true,
        referral: expect.objectContaining({
          ctwaClid,
          sourceId: '120250673996340235',
          sourceApp: 'instagram',
          sourceUrl: 'https://www.instagram.com/p/Dd0LihqAEmX/',
        }),
      })
    );

    attrSpy.mockRestore();
  });

  it('POST /webhook: pesan organik tanpa externalAdReply TIDAK mengirim referral (fail-open)', async () => {
    const attrMod = await import('../../src/services/ad-attribution.service');
    const attrSpy = vi
      .spyOn(attrMod, 'matchAdClickAndFireContact')
      .mockResolvedValue({ matched: false, strippedText: 'Halo' } as any);

    const phone = `628134${Date.now().toString().slice(-6)}`;
    const payload = {
      event: 'message',
      session: 'default',
      payload: {
        id: `waha_organic_msg_${Date.now()}`,
        from: `${phone}@c.us`,
        fromMe: false,
        timestamp: Math.floor(Date.now() / 1000),
        body: 'Halo, mau tanya jadwal',
        _data: {
          notifyName: 'Organic Customer',
          message: { extendedTextMessage: { text: 'Halo, mau tanya jadwal' } },
        },
      },
    };

    const res = await app.inject({ method: 'POST', url: '/webhook', payload });
    expect(res.statusCode).toBe(200);

    expect(attrSpy).toHaveBeenCalledWith(
      expect.objectContaining({ referral: undefined })
    );

    attrSpy.mockRestore();
  });

  it('POST /webhook: chat bypass Admin DENGAN CTWA tetap meng-ingest ad click (isNewCustomerRecord=false)', async () => {
    const attrMod = await import('../../src/services/ad-attribution.service');
    const attrSpy = vi
      .spyOn(attrMod, 'matchAdClickAndFireContact')
      .mockResolvedValue({ matched: true, strippedText: 'Halo' } as any);

    const adminPhone = `628199${Date.now().toString().slice(-6)}`;
    const chatId = `${adminPhone}@c.us`;
    // Anti-Label WAHA: pakai mockLabels (DB-internal), bukan wahaClient.addLabel.
    wahaClient.mockLabels.set(chatId, ['Admin']);

    const ctwaClid = 'AfiAndhVXv11SVsc5IxbflJRvrJOHBl2GoLULF8ZUcAyk7pBCPpmUOyoG7ttTwqKD7yX2w9TBCtAqBiHT77Hma1DafFvhNHY0lHzbF863EKfTz8ulGRtS8PYDBSQv5YQl0vc5tyimWW5b8tc_YFA7LG-acM5xRhwqS1hxgLyDaoqh0rQaa';
    const payload = {
      event: 'message',
      session: 'default',
      payload: {
        id: `waha_admin_ctwa_${Date.now()}`,
        from: chatId,
        fromMe: false,
        timestamp: Math.floor(Date.now() / 1000),
        body: 'Hallo Bu Bidan, mau booking home service',
        _data: {
          notifyName: 'Admin Tester',
          message: {
            extendedTextMessage: {
              text: 'Hallo Bu Bidan, mau booking home service',
              contextInfo: {
                externalAdReply: {
                  ctwaClid,
                  sourceId: '120250673996340235',
                  sourceApp: 'instagram',
                },
              },
            },
          },
        },
      },
    };

    const res = await app.inject({ method: 'POST', url: '/webhook', payload });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ status: 'IGNORED_ADMIN' });

    expect(attrSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        isNewCustomerRecord: false,
        referral: expect.objectContaining({ ctwaClid }),
      })
    );

    wahaClient.mockLabels.delete(chatId);
    attrSpy.mockRestore();
  });

  it('POST /webhook: chat bypass Admin TANPA CTWA tidak memanggil attribution (anti-regex-dup)', async () => {
    const attrMod = await import('../../src/services/ad-attribution.service');
    const attrSpy = vi
      .spyOn(attrMod, 'matchAdClickAndFireContact')
      .mockResolvedValue({ matched: false, strippedText: 'Halo' } as any);

    const adminPhone = `628198${Date.now().toString().slice(-6)}`;
    const chatId = `${adminPhone}@c.us`;
    // Anti-Label WAHA: pakai mockLabels (DB-internal), bukan wahaClient.addLabel.
    wahaClient.mockLabels.set(chatId, ['Admin']);

    const payload = {
      event: 'message',
      session: 'default',
      payload: {
        id: `waha_admin_organic_${Date.now()}`,
        from: chatId,
        fromMe: false,
        timestamp: Math.floor(Date.now() / 1000),
        // Pesan membawa promo-code `[xx]` — DULU memicu ingest via regex duplikat,
        // kini TIDAK (promo-code adalah tanggung jawab matchAdClickAndFireContact
        // jalur normal, bukan gate bypass).
        body: 'Halo Promo[IG-BABYSPA]',
        _data: { notifyName: 'Admin Tester', message: { extendedTextMessage: { text: 'Halo Promo[IG-BABYSPA]' } } },
      },
    };

    const res = await app.inject({ method: 'POST', url: '/webhook', payload });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ status: 'IGNORED_ADMIN' });

    expect(attrSpy).not.toHaveBeenCalled();

    wahaClient.mockLabels.delete(chatId);
    attrSpy.mockRestore();
  });

  it('POST /webhook: voice note/audio WAHA (struktur di _data, tanpa payload.message) tetap diarsipkan via saveInboundMedia', async () => {
    const { mediaService } = await import('../../src/services/media.service');
    const saveSpy = vi.spyOn(mediaService, 'saveInboundMedia');
    const attachSpy = vi
      .spyOn(messageService, 'attachMediaToMessage')
      .mockResolvedValue(undefined as any);

    const phone = `628766${Date.now().toString().slice(-6)}`;
    const waMessageId = `waha_audio_msg_${Date.now()}`;
    const payload = {
      event: 'message',
      session: 'default',
      payload: {
        id: waMessageId,
        from: `${phone}@c.us`,
        fromMe: false,
        timestamp: Math.floor(Date.now() / 1000),
        hasMedia: true,
        media: {
          url: `http://localhost:3000/api/files/default/${waMessageId}.oga`,
          mimetype: 'audio/ogg; codecs=opus',
        },
        // Bentuk WAHA NOWEB/Baileys: struktur pesan di `_data.message`, BUKAN `payload.message`.
        _data: {
          notifyName: 'Customer Audio',
          type: 'ptt',
          message: { audioMessage: { mimetype: 'audio/ogg; codecs=opus', ptt: true, seconds: 5 } },
        },
      },
    };

    const res = await app.inject({ method: 'POST', url: '/webhook', payload });
    expect(res.statusCode).toBe(200);

    // Blok media berat (audio) = fire-and-forget → beri kesempatan selesai.
    await new Promise((r) => setTimeout(r, 500));

    expect(saveSpy).toHaveBeenCalledTimes(1);
    const saveArg = saveSpy.mock.calls[0][0];
    expect(saveArg.tenantId).toBe(DEFAULT_TENANT_ID);
    expect(String(saveArg.mimeType)).toContain('audio');
    expect(Buffer.isBuffer(saveArg.buffer)).toBe(true);
    expect(attachSpy).toHaveBeenCalled();

    saveSpy.mockRestore();
    attachSpy.mockRestore();
  });
});
