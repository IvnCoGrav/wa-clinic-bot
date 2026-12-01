import { describe, it, expect } from 'vitest';
import { buildServerEventId } from '../../src/services/capi-event-id';

describe('Kontrak kanonis event_id server (capi-event-id)', () => {
  it('1. Purchase dengan reservasi memakai ID deterministik bisnis', () => {
    expect(
      buildServerEventId({
        eventName: 'Purchase',
        tenantId: 'tenant-a',
        reservationId: 'res-1',
        customerId: 'cust-1',
        eventTimeSec: 1796000000,
      })
    ).toBe('pur_tenant-a_res-1');
  });

  it('2. customEventId / explicitEventId menang (approval & resend)', () => {
    expect(
      buildServerEventId({
        eventName: 'Purchase',
        tenantId: 't',
        reservationId: 'res-1',
        customEventId: 'locked-id',
      })
    ).toBe('locked-id');

    expect(
      buildServerEventId({
        eventName: 'Lead',
        customerId: 'c1',
        explicitEventId: 'explicit-id',
      })
    ).toBe('explicit-id');
  });

  it('3. Purchase tanpa reservasi mengikat ke eventTime, bukan waktu kirim', () => {
    const a = buildServerEventId({
      eventName: 'Purchase',
      customerId: 'cust-1',
      trackingCode: 'ab',
      eventTimeSec: 1796000000,
      nowSec: 1796000000 + 99999,
    });
    const b = buildServerEventId({
      eventName: 'Purchase',
      customerId: 'cust-1',
      trackingCode: 'ab',
      eventTimeSec: 1796000000,
      nowSec: 1796999999,
    });
    expect(a).toBe(b);
    expect(a).toBe('ab_pur_cust-1_1796000000');
  });

  it('4. Event dengan counterpart browser memakai trackingCode murni; server-only diberi suffix', () => {
    expect(
      buildServerEventId({ eventName: 'Lead', customerId: 'c1', trackingCode: 'ab' })
    ).toBe('ab');
    expect(
      buildServerEventId({ eventName: 'Contact', customerId: 'c1', trackingCode: 'ab' })
    ).toBe('ab');
    expect(
      buildServerEventId({ eventName: 'CustomServerSignal', customerId: 'c1', trackingCode: 'ab' })
    ).toBe('ab_customserversignal');
  });

  it('5. CTWA native memakai ctwa_clid, bukan customer.created_at', () => {
    expect(
      buildServerEventId({
        eventName: 'Lead',
        customerId: 'c1',
        ctwaClid: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
      })
    ).toBe('ctwa_ABCDEFGHIJKLMNOPQRST_c1_lead');
  });

  it('6. Organik idempoten dalam jam yang sama dan berbeda pada jam berikutnya', () => {
    const base = 1796000000;
    const sameHour = buildServerEventId({
      eventName: 'Contact',
      customerId: 'cust-1',
      eventTimeSec: base,
    });
    const sameHourRetry = buildServerEventId({
      eventName: 'Contact',
      customerId: 'cust-1',
      eventTimeSec: base + 120,
    });
    const nextHour = buildServerEventId({
      eventName: 'Contact',
      customerId: 'cust-1',
      eventTimeSec: base + 3600,
    });

    expect(sameHour).toBe(sameHourRetry);
    expect(nextHour).not.toBe(sameHour);
    expect(sameHour.startsWith('org_cust-1_contact_')).toBe(true);
  });

  it('7. Tanpa customerId tidak pernah menghasilkan org_undefined', () => {
    const id = buildServerEventId({
      eventName: 'Contact',
      eventTimeSec: 1796000000,
    });
    expect(id).toContain('org_anon_');
    expect(id).not.toContain('undefined');
  });

  it('8. Lead memakai mql_triggered_at bila tidak ada eventTime eksplisit', () => {
    const leadAnchor = 1796000000;
    const a = buildServerEventId({
      eventName: 'Lead',
      customerId: 'c1',
      leadAnchorSec: leadAnchor,
    });
    const b = buildServerEventId({
      eventName: 'Lead',
      customerId: 'c1',
      leadAnchorSec: leadAnchor,
    });
    expect(a).toBe(b);
    expect(a).toBe(`org_c1_lead_${Math.floor(leadAnchor / 3600)}`);
  });

  it('9. PageView mempertahankan ID browser murni', () => {
    expect(
      buildServerEventId({ eventName: 'PageView', customerId: 'c1', trackingCode: 'ab' })
    ).toBe('ab');
  });
});
