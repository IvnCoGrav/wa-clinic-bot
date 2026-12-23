import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app';
import { locationIngestService } from '../../src/services/location-ingest.service';
import { queueService } from '../../src/services/queue.service';

/**
 * 6F.3: pin lokasi OUTBOUND (dari HP staf/admin) tidak di-ingest otomatis oleh
 * choke point inbound. Perilaku itu WAJIB terlihat sebagai event log, bukan
 * dead code senyap.
 */
describe('6F.3: outbound location tidak di-ingest', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    process.env.HUMANIZER_ENABLED = 'false';
    await queueService.forceDisconnectRedis();
    app = buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await queueService.close();
  });

  it.each([
    ['location', { locationMessage: { degreesLatitude: -7.25, degreesLongitude: 112.75 } }],
    ['live_location', { liveLocationMessage: { degreesLatitude: -7.26, degreesLongitude: 112.76 } }],
  ])('outbound %s → event OUTBOUND_LOCATION_NOT_INGESTED, ingestGpsPin tidak dipanggil', async (kind, message) => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const ingestSpy = vi.spyOn(locationIngestService, 'ingestGpsPin');
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/webhook',
        payload: {
          event: 'message',
          session: 'default',
          payload: {
            id: `waha_out_${kind}_${Date.now()}`,
            fromMe: true,
            chatId: '628123456789@c.us',
            to: '628123456789@c.us',
            timestamp: 1700000000,
            _data: { message },
          },
        },
      });

      expect(res.statusCode).toBe(200);
      const line = logSpy.mock.calls
        .map((c) => String(c[0]))
        .find((l) => l.includes('OUTBOUND_LOCATION_NOT_INGESTED'));
      expect(line).toBeTruthy();
      expect(JSON.parse(line!)).toMatchObject({
        event: 'OUTBOUND_LOCATION_NOT_INGESTED',
        messageType: kind,
        status_ctx: 'webhook_outbound',
      });
      expect(ingestSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
      ingestSpy.mockRestore();
    }
  });
});
