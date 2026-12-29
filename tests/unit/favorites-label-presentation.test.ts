import { describe, it, expect } from 'vitest';
import {
  filterPatientLabels,
  isFavoritesLabelName,
  isSystemManagedFavoriteLabel,
} from '../../packages/admin-dashboard/src/components/livechat/labelUtils';

describe('favorites-label-presentation (fase 3)', () => {
  it('mengenali Favorites case-insensitive dan toleran mark tak terlihat', () => {
    expect(isFavoritesLabelName('Favorites')).toBe(true);
    expect(isFavoritesLabelName('favorites')).toBe(true);
    expect(isFavoritesLabelName('  FAVORITES  ')).toBe(true);
    expect(isFavoritesLabelName('\u200eFavorites\u200f')).toBe(true);
    expect(isSystemManagedFavoriteLabel({ name: 'Favorites' })).toBe(true);
  });

  it('tidak over-match label kustom yang mirip Favorites', () => {
    for (const name of ['Favorit', 'Favorites 2', 'My Favorites', 'FAVORITE', '']) {
      expect(isFavoritesLabelName(name)).toBe(false);
      expect(isSystemManagedFavoriteLabel({ name })).toBe(false);
    }
  });

  it('filterPatientLabels membuang Favorites tapi mempertahankan label lain dengan urutan & referensi sama', () => {
    const hold = { id: 'l1', name: 'Hold', color: '#111111', description: 'hold' };
    const admin = { id: 'l2', name: 'Admin (CS)', color: '#222222' };
    const fav = { id: 'lf', name: 'Favorites', color: '#ff0000' };
    const pending = { id: 'l3', name: 'Pending Payment', color: '#333333' };
    const repeat = { id: 'l4', name: 'Repeat Order', color: '#444444' };
    const baru = { id: 'l5', name: 'New Customer', color: '#555555' };
    const input = [hold, fav, admin, pending, repeat, baru];

    const out = filterPatientLabels(input);

    expect(out).toEqual([hold, admin, pending, repeat, baru]);
    expect(out[0]).toBe(hold);
    expect(out[1]).toBe(admin);
    expect(out[2]).toBe(pending);
    // Input tidak termutasi
    expect(input).toHaveLength(6);
    expect(input[1]).toBe(fav);
  });

  it('aman untuk input null/undefined/[] dan entri null', () => {
    expect(filterPatientLabels(null)).toEqual([]);
    expect(filterPatientLabels(undefined)).toEqual([]);
    expect(filterPatientLabels([])).toEqual([]);

    const keep = { id: 'x', name: 'Medis' };
    const out = filterPatientLabels([null as any, undefined as any, keep, { name: 'favorites' } as any]);
    expect(out).toEqual([keep]);
    expect(out[0]).toBe(keep);
  });

  it('tidak memutasi array input', () => {
    const input = [{ name: 'A' }, { name: 'Favorites' }, { name: 'B' }];
    const snapshot = [...input];
    const out = filterPatientLabels(input);
    expect(out.map((l) => l.name)).toEqual(['A', 'B']);
    expect(input).toEqual(snapshot);
    expect(input.length).toBe(3);
  });

  it('mempertahankan properti tambahan label (id/color/description) utuh', () => {
    const label = { id: 'abc', name: 'Hold', color: '#008069', description: 'desc', extra: { nested: true } };
    const out = filterPatientLabels([label, { id: 'fav', name: 'FAVORITES' }]);
    expect(out).toHaveLength(1);
    expect(out[0]).toBe(label);
    expect((out[0] as any).extra).toEqual({ nested: true });
    expect((out[0] as any).description).toBe('desc');
  });

  it('membuang wrapper Favorites {label:{...}} dan menyisakan wrapper lain (regresi review)', () => {
    const fav = { label: { id: 'x', name: 'Favorites', color: '#f00' } };
    const hold = { label: { id: 'y', name: 'Hold', color: '#0f0' } };
    const out = filterPatientLabels([fav, hold]);
    expect(out).toEqual([hold]);
    expect(out[0]).toBe(hold);
  });

  it('mendukung bentuk campuran flat + wrapper + null tanpa salah filter', () => {
    const flatFav = { id: 'f1', name: 'favorites' };
    const flatKeep = { id: 'k1', name: 'Admin (CS)' };
    const wrappedFav = { label: { id: 'f2', name: '  FAVORITES  ' } };
    const wrappedKeep = { label: { id: 'k2', name: 'New Customer' } };
    const weirdKeep = { label: { id: 'k3', name: 'My Favorites' } }; // tidak boleh over-match
    const noName = { label: { id: 'k4' } }; // wrapper tanpa name: jangan dianggap Favorites
    const out = filterPatientLabels([flatFav, flatKeep, null as any, wrappedFav, wrappedKeep, weirdKeep, undefined as any, noName, { id: 'k5', name: 'Hold' }]);
    expect(out).toEqual([flatKeep, wrappedKeep, weirdKeep, noName, { id: 'k5', name: 'Hold' }]);
    expect(out[0]).toBe(flatKeep);
    expect(out[1]).toBe(wrappedKeep);
    expect(out[2]).toBe(weirdKeep);
  });

  it('wrapper dengan name kosong tidak diperlakukan sebagai Favorites', () => {
    const out = filterPatientLabels([{ label: { name: '' } }, { label: { name: 'Hold' } }]);
    expect(out).toHaveLength(2);
  });
});
