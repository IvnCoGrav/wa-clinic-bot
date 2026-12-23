/**
 * Presisi koordinat lokasi pada payload staf (D6) — pin 100% akurat.
 *
 * Regresi yang dijaga: `sanitizePayloadRawForStaff` pernah membulatkan lat/lng
 * ke 2 desimal (±1 km) sehingga pin di SSE berbeda dari nilai tersimpan di DB
 * dan bidan tidak bisa navigasi ke rumah pasien.
 */
import { describe, it, expect } from 'vitest';
import { sanitizeMessageForStaff, sanitizeStaffHubPayload, sanitizePayloadRawForStaff } from '../../src/utils/pii-masker';

// Nilai 8 desimal seperti yang tersimpan di kolom Float (double precision).
const STORED_LAT = -7.25747192;
const STORED_LNG = 112.75208833;

describe('presisi koordinat tersimpan → payload staf (muat awal DB)', () => {
  it('row DB tanpa location top-level: payload_raw.location identik dengan koordinat tersimpan', () => {
    const row = {
      id: 'msg-1',
      conversation_id: 'conv-1',
      content: '[LOCATION]',
      payload_raw: {
        location: { latitude: STORED_LAT, longitude: STORED_LNG },
        type: 'location',
      },
    };

    const out = sanitizeMessageForStaff(row);

    expect(out.payload_raw.location.latitude).toBe(STORED_LAT);
    expect(out.payload_raw.location.longitude).toBe(STORED_LNG);
    expect(out.payload_raw.location.lat).toBe(STORED_LAT);
    expect(out.payload_raw.location.lng).toBe(STORED_LNG);
    expect(out.payload_raw.location.degreesLatitude).toBe(STORED_LAT);
    expect(out.payload_raw.location.degreesLongitude).toBe(STORED_LNG);
  });

  it('row DB dengan _data.message.locationMessage: promosi presisi penuh', () => {
    const row = {
      id: 'msg-2',
      content: '[LOCATION]',
      payload_raw: {
        _data: { message: { locationMessage: { degreesLatitude: STORED_LAT, degreesLongitude: STORED_LNG } } },
      },
    };

    const out = sanitizeMessageForStaff(row);

    expect(out.payload_raw.location.latitude).toBe(STORED_LAT);
    expect(out.payload_raw.location.longitude).toBe(STORED_LNG);
  });
});

describe('presisi koordinat pada SSE (message.created)', () => {
  it('location top-level dan payloadRaw.location sama-sama identik penuh', () => {
    const payload = {
      conversationId: 'conv-1',
      content: '[LOCATION]',
      location: { latitude: STORED_LAT, longitude: STORED_LNG },
      payloadRaw: { location: { latitude: STORED_LAT, longitude: STORED_LNG } },
    };

    const out = sanitizeStaffHubPayload(payload, 'message.created');

    expect(out.location.latitude).toBe(STORED_LAT);
    expect(out.location.longitude).toBe(STORED_LNG);
    expect(out.payloadRaw.location.latitude).toBe(STORED_LAT);
    expect(out.payloadRaw.location.longitude).toBe(STORED_LNG);
  });
});

describe('perilaku lama yang dipertahankan', () => {
  it('koordinat (0,0) tetap dibuang', () => {
    const out = sanitizePayloadRawForStaff({ location: { latitude: 0, longitude: 0 } });
    expect(out.location).toBeUndefined();
  });

  it('koordinat NaN tetap dibuang', () => {
    const out = sanitizePayloadRawForStaff({ location: { latitude: NaN, longitude: STORED_LNG } });
    expect(out.location).toBeUndefined();
  });

  it('flag isLive eksplisit dipertahankan bersama koordinat penuh', () => {
    const out = sanitizePayloadRawForStaff({ location: { latitude: STORED_LAT, longitude: STORED_LNG, isLive: true } });
    expect(out.location.isLive).toBe(true);
    expect(out.location.latitude).toBe(STORED_LAT);
    expect(out.location.longitude).toBe(STORED_LNG);
  });

  it('liveLocationMessage: isLive ditandai dan koordinat tidak dibulatkan', () => {
    const out = sanitizePayloadRawForStaff({
      _data: { message: { liveLocationMessage: { degreesLatitude: STORED_LAT, degreesLongitude: STORED_LNG } } },
    });
    expect(out.location.isLive).toBe(true);
    expect(out.location.latitude).toBe(STORED_LAT);
    expect(out.location.longitude).toBe(STORED_LNG);
  });
});
