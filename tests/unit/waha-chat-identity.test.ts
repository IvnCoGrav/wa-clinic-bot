import { describe, it, expect } from 'vitest';
import { resolveChatIdentity, isGroupOrBroadcastChatId } from '../../src/domain/waha-chat-identity';

describe('waha-chat-identity — anti customer palsu dari LID', () => {
  it('melewati grup, broadcast, dan newsletter', () => {
    expect(isGroupOrBroadcastChatId('1203630@g.us')).toBe(true);
    expect(isGroupOrBroadcastChatId('status@broadcast')).toBe(true);
    expect(isGroupOrBroadcastChatId('123@newsletter')).toBe(true);

    expect(resolveChatIdentity({ chatId: '1203630@g.us' })).toEqual({
      action: 'skip',
      reason: 'group_or_broadcast',
    });
    expect(resolveChatIdentity({ chatId: 'status@broadcast' })).toEqual({
      action: 'skip',
      reason: 'group_or_broadcast',
    });
  });

  it('SKIP chat @lid yang gagal dipetakan ke nomor HP (jangan pakai digit LID)', () => {
    const decision = resolveChatIdentity({
      chatId: '181948521652234@lid',
      resolvedPhone: null,
    });
    expect(decision).toEqual({ action: 'skip', reason: 'unresolved_lid' });
  });

  it('sinkron chat @lid yang berhasil dipetakan, target tetap JID LID', () => {
    const decision = resolveChatIdentity({
      chatId: '181948521652234@lid',
      resolvedPhone: '6281234567890',
    });
    expect(decision).toEqual({
      action: 'sync',
      phone: '6281234567890',
      targetChatId: '181948521652234@lid',
    });
  });

  it('sinkron chat nomor biasa dan membentuk target @c.us', () => {
    const decision = resolveChatIdentity({
      chatId: '6281234567890@s.whatsapp.net',
    });
    expect(decision).toEqual({
      action: 'sync',
      phone: '6281234567890',
      targetChatId: '6281234567890@c.us',
    });
  });

  it('menolak hasil resolusi yang bukan digit murni', () => {
    expect(
      resolveChatIdentity({ chatId: '181948521652234@lid', resolvedPhone: '62abc' })
    ).toEqual({ action: 'skip', reason: 'invalid_phone' });
  });

  it('melewati nomor dummy sandbox/QA', () => {
    expect(resolveChatIdentity({ chatId: '6289999123456@s.whatsapp.net' })).toEqual({
      action: 'skip',
      reason: 'dummy',
    });
  });

  it('menolak chatId kosong', () => {
    expect(resolveChatIdentity({ chatId: '' })).toEqual({
      action: 'skip',
      reason: 'invalid_phone',
    });
  });
});
