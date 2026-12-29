import { describe, expect, it } from 'vitest';
import {
  FAVORITES_LABEL_NAME,
  FAVORITES_MAX_ITEMS,
  isFavoritesLabelName,
  normalizeFavoriteJid,
  parseFavoritesList,
  phoneDigitsFromFavoriteJid,
} from '../../src/domain/favorites-list';

describe('favorites-list domain', () => {
  it('ekspos konstanta nama label Favorites', () => {
    expect(FAVORITES_LABEL_NAME).toBe('Favorites');
  });

  it('list kosong valid', () => {
    expect(parseFavoritesList([])).toEqual({ status: 'ok', ids: [], rejected: 0 });
  });

  it('menjaga urutan dan membuang duplikat dengan posisi pertama', () => {
    const res = parseFavoritesList([
      '628123456789@s.whatsapp.net',
      '628999999999@lid',
      '628123456789@s.whatsapp.net',
      '120363001122334455@g.us',
      '628999999999@lid',
    ]);
    expect(res).toEqual({
      status: 'ok',
      ids: [
        '628123456789@s.whatsapp.net',
        '628999999999@lid',
        '120363001122334455@g.us',
      ],
      rejected: 0,
    });
  });

  it('trim whitespace pada JID string', () => {
    expect(normalizeFavoriteJid('  628123456789@s.whatsapp.net  ')).toBe('628123456789@s.whatsapp.net');
  });

  it('normalisasi @c.us ke @s.whatsapp.net', () => {
    expect(normalizeFavoriteJid('628123456789@c.us')).toBe('628123456789@s.whatsapp.net');
  });

  it('menerima @lid valid', () => {
    expect(normalizeFavoriteJid('65154721022180@lid')).toBe('65154721022180@lid');
  });

  it('menerima @g.us valid', () => {
    expect(normalizeFavoriteJid('120363001122334455@g.us')).toBe('120363001122334455@g.us');
  });

  it('menolak device suffix phone JID (:12)', () => {
    expect(normalizeFavoriteJid('628123456789:12@s.whatsapp.net')).toBeNull();
  });

  it('menolak device suffix LID (:2)', () => {
    expect(normalizeFavoriteJid('65154721022180@lid:2')).toBeNull();
  });

  it('menolak @broadcast dan @newsletter', () => {
    expect(normalizeFavoriteJid('status@broadcast')).toBeNull();
    expect(normalizeFavoriteJid('12345@newsletter')).toBeNull();
  });

  it('menerima objek {id}', () => {
    expect(normalizeFavoriteJid({ id: '628123456789@s.whatsapp.net' })).toBe('628123456789@s.whatsapp.net');
    const res = parseFavoritesList([{ id: '628123456789@lid' }, { id: '628123456789@lid' }]);
    expect(res).toEqual({ status: 'ok', ids: ['628123456789@lid'], rejected: 0 });
  });

  it('input non-array / string → malformed', () => {
    expect(parseFavoritesList('628123456789@s.whatsapp.net')).toEqual({ status: 'malformed' });
    expect(parseFavoritesList({ ids: ['628123456789@s.whatsapp.net'] })).toEqual({ status: 'malformed' });
    expect(parseFavoritesList(null)).toEqual({ status: 'malformed' });
    expect(parseFavoritesList(undefined)).toEqual({ status: 'malformed' });
  });

  it('campuran valid/invalid menghitung rejected tanpa crash', () => {
    const res = parseFavoritesList([
      '628123456789@s.whatsapp.net',
      'not-a-jid',
      12345,
      { id: '65154721022180@lid' },
      'bad:2@lid',
      '120363001122334455@g.us',
      '',
      'status@broadcast',
    ]);
    expect(res).toEqual({
      status: 'ok',
      ids: [
        '628123456789@s.whatsapp.net',
        '65154721022180@lid',
        '120363001122334455@g.us',
      ],
      rejected: 5,
    });
  });

  it('phoneDigitsFromFavoriteJid hanya untuk PN', () => {
    expect(phoneDigitsFromFavoriteJid('628123456789@s.whatsapp.net')).toBe('628123456789');
    expect(phoneDigitsFromFavoriteJid('628123456789@c.us')).toBe('628123456789');
    expect(phoneDigitsFromFavoriteJid('65154721022180@lid')).toBeNull();
    expect(phoneDigitsFromFavoriteJid('120363001122334455@g.us')).toBeNull();
  });

  it('menolak JID phone/lid dengan digit terlalu pendek', () => {
    expect(normalizeFavoriteJid('123@s.whatsapp.net')).toBeNull();
    expect(normalizeFavoriteJid('123@lid')).toBeNull();
  });
});

describe('favorites-list domain (Phase 3 outbound helpers)', () => {
  it('ekspos FAVORITES_MAX_ITEMS = 100', () => {
    expect(FAVORITES_MAX_ITEMS).toBe(100);
  });

  it('isFavoritesLabelName cocok case-insensitive dan toleran spasi/mark', () => {
    expect(isFavoritesLabelName('Favorites')).toBe(true);
    expect(isFavoritesLabelName('favorites')).toBe(true);
    expect(isFavoritesLabelName(' Favorites ')).toBe(true);
    expect(isFavoritesLabelName('\u200eFavorites')).toBe(true);
  });

  it('isFavoritesLabelName menolak nama lain', () => {
    expect(isFavoritesLabelName('Favorite')).toBe(false);
    expect(isFavoritesLabelName('Hold')).toBe(false);
    expect(isFavoritesLabelName('')).toBe(false);
    expect(isFavoritesLabelName(null)).toBe(false);
    expect(isFavoritesLabelName(undefined)).toBe(false);
  });
});
