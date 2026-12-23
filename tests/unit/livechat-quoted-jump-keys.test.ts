import { describe, it, expect } from 'vitest';
import { resolveQuotedJumpKeys } from '../../packages/admin-dashboard/src/utils/quotedMessage';

/**
 * Fase 1 (ISU 4): kunci lompatan kutipan — ID internal DB (`id`) dulu
 * (cocok anchor bubble `msg-<id>`), lalu fallback `wa_message_id`;
 * trim, duplikat dibuang, kosong menghasilkan [].
 */
describe('resolveQuotedJumpKeys', () => {
  it('urutan: id dulu, lalu wa_message_id', () => {
    expect(
      resolveQuotedJumpKeys({ id: '11111111-2222-3333-4444-555555555555', wa_message_id: 'false_6281@c.us_3EB0X' }),
    ).toEqual(['11111111-2222-3333-4444-555555555555', 'false_6281@c.us_3EB0X']);
  });

  it('hanya wa_message_id (kutipan WAHA lama/SSE) -> [wa_message_id]', () => {
    expect(resolveQuotedJumpKeys({ wa_message_id: 'false_6281@c.us_3EB0X' })).toEqual(['false_6281@c.us_3EB0X']);
    expect(resolveQuotedJumpKeys({ id: null, wa_message_id: 'false_6281@c.us_3EB0X' })).toEqual(['false_6281@c.us_3EB0X']);
  });

  it('hanya id -> [id]', () => {
    expect(resolveQuotedJumpKeys({ id: 'uuid-1' })).toEqual(['uuid-1']);
  });

  it('trim spasi di kedua kunci', () => {
    expect(resolveQuotedJumpKeys({ id: '  uuid-1  ', wa_message_id: '  wa-1  ' })).toEqual(['uuid-1', 'wa-1']);
  });

  it('duplikat (id == wa_message_id, mis. fallback extractor) -> satu kunci', () => {
    expect(resolveQuotedJumpKeys({ id: 'false_6281@c.us_3EB0X', wa_message_id: 'false_6281@c.us_3EB0X' })).toEqual([
      'false_6281@c.us_3EB0X',
    ]);
    expect(resolveQuotedJumpKeys({ id: ' sama ', wa_message_id: 'sama' })).toEqual(['sama']);
  });

  it('kosong/null/undefined -> []', () => {
    expect(resolveQuotedJumpKeys({})).toEqual([]);
    expect(resolveQuotedJumpKeys({ id: null, wa_message_id: null })).toEqual([]);
    expect(resolveQuotedJumpKeys({ id: '', wa_message_id: '' })).toEqual([]);
    expect(resolveQuotedJumpKeys({ id: '   ', wa_message_id: '  ' })).toEqual([]);
    expect(resolveQuotedJumpKeys({ id: undefined, wa_message_id: undefined })).toEqual([]);
  });

  it('null/undefined sebagai objek (defensif runtime) -> []', () => {
    expect(resolveQuotedJumpKeys(null as any)).toEqual([]);
    expect(resolveQuotedJumpKeys(undefined as any)).toEqual([]);
  });

  it('id kosong tapi ada spasi -> jatuh ke wa_message_id saja', () => {
    expect(resolveQuotedJumpKeys({ id: '   ', wa_message_id: 'wa-1' })).toEqual(['wa-1']);
  });
});
