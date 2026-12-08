import { describe, it, expect, vi } from 'vitest';
import { ParamBuilder, PII_DATA_TYPE } from 'capi-param-builder-nodejs';
import { sanitizeCustomUserData } from '../../src/services/capi-user-data-contract';
import { normalizePhoneToE164 } from '../../src/utils/phone-normalizer';

const HASH_WITH_OPTIONAL_APPENDIX = /^[a-f0-9]{64}(\.[A-Za-z0-9_-]+)?$/;

describe('Kontrak Kanonis user_data Meta CAPI (capi-user-data-contract)', () => {
  it('1. ph plaintext lokal 08... dinormalisasi E.164 (628...) dan di-hash sebagai array', () => {
    const builder = new ParamBuilder();
    const expected = builder.getNormalizedAndHashedPII(
      normalizePhoneToE164('08123456789'),
      PII_DATA_TYPE.PHONE
    );

    const { userData, dropped } = sanitizeCustomUserData({ ph: '08123456789' }, builder);

    expect(dropped).toEqual([]);
    expect(Array.isArray(userData.ph)).toBe(true);
    expect(userData.ph[0]).toMatch(HASH_WITH_OPTIONAL_APPENDIX);
    expect(userData.ph[0]).toBe(expected);
  });

  it('2. fn plaintext dan sha256(fn) di-hash lowercase sebagai array tanpa pernah meloloskan plaintext', () => {
    const builder = new ParamBuilder();
    const expected = builder.getNormalizedAndHashedPII('Budi', PII_DATA_TYPE.FIRST_NAME);

    const { userData, dropped } = sanitizeCustomUserData(
      { fn: 'Budi', ln: 'sha256(Santoso)' },
      builder
    );

    expect(dropped).toEqual([]);
    expect(userData.fn).toEqual([expected]);
    expect(userData.fn[0]).toMatch(HASH_WITH_OPTIONAL_APPENDIX);
    expect(userData.ln[0]).toMatch(HASH_WITH_OPTIONAL_APPENDIX);
    expect(JSON.stringify(userData)).not.toContain('Budi');
    expect(JSON.stringify(userData)).not.toContain('Santoso');
  });

  it('3. client_ip_address privat/loopback di-drop, IP publik lolos utuh', () => {
    const builder = new ParamBuilder();

    const priv = sanitizeCustomUserData({ client_ip_address: '127.0.0.1' }, builder);
    expect(priv.userData.client_ip_address).toBeUndefined();
    expect(priv.dropped).toContain('client_ip_address');

    const rfc1918 = sanitizeCustomUserData({ client_ip_address: '192.168.1.5' }, builder);
    expect(rfc1918.userData.client_ip_address).toBeUndefined();
    expect(rfc1918.dropped).toContain('client_ip_address');

    const pub = sanitizeCustomUserData({ client_ip_address: '8.8.8.8' }, builder);
    expect(pub.userData.client_ip_address).toBe('8.8.8.8');
    expect(pub.dropped).toEqual([]);
  });

  it('4. external_id sintetis (pv_*, temp_*, synthetic_*) di-drop', () => {
    const builder = new ParamBuilder();

    const { userData, dropped } = sanitizeCustomUserData(
      { external_id: 'pv_999' },
      builder
    );
    expect(userData.external_id).toBeUndefined();
    expect(dropped).toContain('external_id');

    const temp = sanitizeCustomUserData({ external_id: 'temp_123' }, builder);
    expect(temp.userData.external_id).toBeUndefined();
    expect(temp.dropped).toContain('external_id');

    const syn = sanitizeCustomUserData({ external_id: 'synthetic_abc' }, builder);
    expect(syn.userData.external_id).toBeUndefined();
    expect(syn.dropped).toContain('external_id');
  });

  it('5. fbp, fbc, ctwa_clid tetap mentah (plain) dan tidak di-hash', () => {
    const builder = new ParamBuilder();

    const { userData, dropped } = sanitizeCustomUserData(
      {
        fbp: 'fb.1.1700000000000.123456',
        fbc: 'fb.1.1700000000000.AbCdEf',
        ctwa_clid: 'AfiAndhVXv11_raw_clid',
      },
      builder
    );

    expect(dropped).toEqual([]);
    expect(userData.fbp).toBe('fb.1.1700000000000.123456');
    expect(userData.fbc).toBe('fb.1.1700000000000.AbCdEf');
    expect(userData.ctwa_clid).toBe('AfiAndhVXv11_raw_clid');
  });

  it('6. key tak dikenal dan nilai non-string di-drop dengan log warn', () => {
    const builder = new ParamBuilder();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const { userData, dropped } = sanitizeCustomUserData(
      {
        foo: 'bar',
        ph_numeric: 812345,
        em: 12345 as any,
      },
      builder
    );

    expect(userData).toEqual({});
    expect(dropped).toEqual(['foo', 'ph_numeric', 'em']);
    expect(warnSpy).toHaveBeenCalledWith('[CAPI USER_DATA] dropped unknown key', 'foo');
    warnSpy.mockRestore();
  });

  it('7. hash hex 64-karakter polos maupun sha256(<hex64>) lolos lowercase tanpa di-hash ulang', () => {
    const builder = new ParamBuilder();
    const hex64 = 'A'.repeat(64);

    const { userData, dropped } = sanitizeCustomUserData(
      {
        ph: hex64,
        em: `sha256(${hex64})`,
      },
      builder
    );

    expect(dropped).toEqual([]);
    expect(userData.ph).toEqual(['a'.repeat(64)]);
    expect(userData.em).toEqual(['a'.repeat(64)]);
  });

  it('8. whatsapp_business_account_id beda tenant di-drop, milik tenant sama lolos', () => {
    const builder = new ParamBuilder();

    const mismatch = sanitizeCustomUserData(
      { whatsapp_business_account_id: 'waba-attacker' },
      builder,
      { tenantWabaId: 'waba-tenant-1' }
    );
    expect(mismatch.userData.whatsapp_business_account_id).toBeUndefined();
    expect(mismatch.dropped).toContain('whatsapp_business_account_id');

    const noWaba = sanitizeCustomUserData(
      { whatsapp_business_account_id: 'waba-attacker' },
      builder
    );
    expect(noWaba.userData.whatsapp_business_account_id).toBeUndefined();
    expect(noWaba.dropped).toContain('whatsapp_business_account_id');

    const match = sanitizeCustomUserData(
      { whatsapp_business_account_id: 'waba-tenant-1' },
      builder,
      { tenantWabaId: 'waba-tenant-1' }
    );
    expect(match.userData.whatsapp_business_account_id).toBe('waba-tenant-1');
    expect(match.dropped).toEqual([]);
  });
});
