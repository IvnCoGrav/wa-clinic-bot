import { describe, it, expect } from 'vitest';
import {
  buildPinTargetJids,
  normalizeWahaPinnedValue,
  resolveAuthoritativePinRow,
} from '../../src/domain/pin-state';

/**
 * Domain pin-state (Fase 3 plan 2026-12-15-pin-reverse-sync):
 * normalisasi nilai `pinned` WAHA + konstruksi JID target + prioritas baris.
 */

describe('normalizeWahaPinnedValue', () => {
  it('pinnedKnown=false → unknown (nilai berapa pun diabaikan)', () => {
    expect(normalizeWahaPinnedValue({ pinnedKnown: false, pinned: null })).toEqual({ known: false });
    expect(normalizeWahaPinnedValue({ pinnedKnown: false, pinned: 1734300000000 })).toEqual({ known: false });
    expect(normalizeWahaPinnedValue({ pinnedKnown: false, pinned: 0 })).toEqual({ known: false });
  });

  it('pinned null → unpin diketahui', () => {
    expect(normalizeWahaPinnedValue({ pinnedKnown: true, pinned: null })).toEqual({
      known: true,
      isPinned: false,
      pinnedAt: null,
    });
  });

  it('pinned 0 → unpin diketahui', () => {
    expect(normalizeWahaPinnedValue({ pinnedKnown: true, pinned: 0 })).toEqual({
      known: true,
      isPinned: false,
      pinnedAt: null,
    });
  });

  it('timestamp milidetik (>=1e12) → pinned dengan Date yang sama', () => {
    const r = normalizeWahaPinnedValue({ pinnedKnown: true, pinned: 1734300000000 });
    expect(r.known).toBe(true);
    if (r.known && r.isPinned) {
      expect(r.pinnedAt).toBeInstanceOf(Date);
      expect(r.pinnedAt?.getTime()).toBe(1734300000000);
    }
  });

  it('timestamp detik (1e9..1e12) → dikali 1000 menjadi milidetik', () => {
    const r = normalizeWahaPinnedValue({ pinnedKnown: true, pinned: 1734300000 });
    expect(r.known).toBe(true);
    if (r.known && r.isPinned) {
      expect(r.pinnedAt?.getTime()).toBe(1734300000000);
    }
  });

  it('tepat 1e9 dianggap detik; tepat 1e12 dianggap milidetik', () => {
    const at1e9 = normalizeWahaPinnedValue({ pinnedKnown: true, pinned: 1e9 });
    if (at1e9.known && at1e9.isPinned) expect(at1e9.pinnedAt?.getTime()).toBe(1e12);
    const at1e12 = normalizeWahaPinnedValue({ pinnedKnown: true, pinned: 1e12 });
    if (at1e12.known && at1e12.isPinned) expect(at1e12.pinnedAt?.getTime()).toBe(1e12);
  });

  it('ADVERSARIAL: nilai positif <1e9 → pinned diketahui tetapi pinnedAt null', () => {
    expect(normalizeWahaPinnedValue({ pinnedKnown: true, pinned: 999999999 })).toEqual({
      known: true,
      isPinned: true,
      pinnedAt: null,
    });
    expect(normalizeWahaPinnedValue({ pinnedKnown: true, pinned: 123456 })).toEqual({
      known: true,
      isPinned: true,
      pinnedAt: null,
    });
    expect(normalizeWahaPinnedValue({ pinnedKnown: true, pinned: 1 })).toEqual({
      known: true,
      isPinned: true,
      pinnedAt: null,
    });
  });

  it('ADVERSARIAL: negatif → unknown', () => {
    expect(normalizeWahaPinnedValue({ pinnedKnown: true, pinned: -1 })).toEqual({ known: false });
    expect(normalizeWahaPinnedValue({ pinnedKnown: true, pinned: -1734300000000 })).toEqual({ known: false });
  });

  it('ADVERSARIAL: NaN / Infinity → unknown', () => {
    expect(normalizeWahaPinnedValue({ pinnedKnown: true, pinned: NaN })).toEqual({ known: false });
    expect(normalizeWahaPinnedValue({ pinnedKnown: true, pinned: Infinity })).toEqual({ known: false });
    expect(normalizeWahaPinnedValue({ pinnedKnown: true, pinned: -Infinity })).toEqual({ known: false });
  });
});

describe('buildPinTargetJids', () => {
  it('nomor polos → PN @s.whatsapp.net + @c.us, tanpa LID', () => {
    expect(buildPinTargetJids('6288235780925')).toEqual({
      digits: '6288235780925',
      isLidPhone: false,
      pnJids: ['6288235780925@s.whatsapp.net', '6288235780925@c.us'],
      lidJid: null,
    });
  });

  it('@c.us dinormalisasi ke digits yang sama (PN kedua format)', () => {
    const r = buildPinTargetJids('6288235780925@c.us');
    expect(r.digits).toBe('6288235780925');
    expect(r.isLidPhone).toBe(false);
    expect(r.pnJids).toEqual(['6288235780925@s.whatsapp.net', '6288235780925@c.us']);
    expect(r.lidJid).toBeNull();
  });

  it('@s.whatsapp.net dinormalisasi ke digits yang sama', () => {
    const r = buildPinTargetJids('6288235780925@s.whatsapp.net');
    expect(r.digits).toBe('6288235780925');
    expect(r.pnJids).toEqual(['6288235780925@s.whatsapp.net', '6288235780925@c.us']);
  });

  it('@lid → lidJid saja, pnJids kosong', () => {
    expect(buildPinTargetJids('65154721022180@lid')).toEqual({
      digits: '65154721022180',
      isLidPhone: true,
      pnJids: [],
      lidJid: '65154721022180@lid',
    });
  });

  it('string kosong / hanya spasi → digits kosong, tidak ada target', () => {
    expect(buildPinTargetJids('')).toEqual({ digits: '', isLidPhone: false, pnJids: [], lidJid: null });
    expect(buildPinTargetJids('   ')).toEqual({ digits: '', isLidPhone: false, pnJids: [], lidJid: null });
  });

  it('spasi di tepi dan format +62 dengan strip dibersihkan ke digits', () => {
    expect(buildPinTargetJids('  6288235780925@c.us  ').digits).toBe('6288235780925');
    expect(buildPinTargetJids(' 65154721022180@lid ').lidJid).toBe('65154721022180@lid');
    expect(buildPinTargetJids('+62 882-3578-0925').digits).toBe('6288235780925');
  });

  it('hanya suffix "@lid" tanpa digits → lidJid null', () => {
    const r = buildPinTargetJids('@lid');
    expect(r.digits).toBe('');
    expect(r.isLidPhone).toBe(true);
    expect(r.lidJid).toBeNull();
    expect(r.pnJids).toEqual([]);
  });
});

describe('resolveAuthoritativePinRow', () => {
  const PN_S = '6288235780925@s.whatsapp.net';
  const PN_C = '6288235780925@c.us';
  const LID = '65154721022180@lid';
  const TS = 1734300000000;

  it('baris LID ter-pin menang atas baris PN null', () => {
    const rows = new Map([
      [LID, { pinnedKnown: true, pinned: TS }],
      [PN_S, { pinnedKnown: true, pinned: null }],
      [PN_C, { pinnedKnown: true, pinned: null }],
    ]);
    const r = resolveAuthoritativePinRow(rows, { pnJids: [PN_S, PN_C], lidJid: LID });
    expect(r?.source).toBe('lid');
    expect(r?.row).toEqual({ id: LID, pinnedKnown: true, pinned: TS });
  });

  it('baris LID null (unpin) menang atas baris PN bertimestamp lama', () => {
    const rows = new Map([
      [LID, { pinnedKnown: true, pinned: null }],
      [PN_S, { pinnedKnown: true, pinned: TS }],
      [PN_C, { pinnedKnown: true, pinned: TS }],
    ]);
    const r = resolveAuthoritativePinRow(rows, { pnJids: [PN_S, PN_C], lidJid: LID });
    expect(r?.source).toBe('lid');
    expect(r?.row.pinned).toBeNull();
  });

  it('fallback PN: @s.whatsapp.net didahulukan atas @c.us', () => {
    const rows = new Map([
      [PN_S, { pinnedKnown: true, pinned: TS }],
      [PN_C, { pinnedKnown: true, pinned: null }],
    ]);
    const r = resolveAuthoritativePinRow(rows, { pnJids: [PN_S, PN_C], lidJid: LID });
    expect(r?.source).toBe('pn');
    expect(r?.row.id).toBe(PN_S);
    expect(r?.row.pinned).toBe(TS);
  });

  it('fallback PN: @c.us dipakai bila @s.whatsapp.net tidak dikenal', () => {
    const rows = new Map([
      [PN_S, { pinnedKnown: false, pinned: null }],
      [PN_C, { pinnedKnown: true, pinned: TS }],
    ]);
    const r = resolveAuthoritativePinRow(rows, { pnJids: [PN_S, PN_C], lidJid: null });
    expect(r?.source).toBe('pn');
    expect(r?.row.id).toBe(PN_C);
  });

  it('ADVERSARIAL: LID tidak ada di map → fallback ke PN', () => {
    const rows = new Map([[PN_S, { pinnedKnown: true, pinned: null }]]);
    const r = resolveAuthoritativePinRow(rows, { pnJids: [PN_S, PN_C], lidJid: LID });
    expect(r?.source).toBe('pn');
    expect(r?.row.id).toBe(PN_S);
  });

  it('ADVERSARIAL: LID ada tetapi pinnedKnown=false → fallback ke PN', () => {
    const rows = new Map([
      [LID, { pinnedKnown: false, pinned: null }],
      [PN_C, { pinnedKnown: true, pinned: TS }],
    ]);
    const r = resolveAuthoritativePinRow(rows, { pnJids: [PN_S, PN_C], lidJid: LID });
    expect(r?.source).toBe('pn');
    expect(r?.row.id).toBe(PN_C);
  });

  it('tidak ada baris dikenal → null', () => {
    expect(resolveAuthoritativePinRow(new Map(), { pnJids: [PN_S], lidJid: LID })).toBeNull();
    const unknownRows = new Map([
      [LID, { pinnedKnown: false, pinned: null }],
      [PN_S, { pinnedKnown: false, pinned: null }],
    ]);
    expect(resolveAuthoritativePinRow(unknownRows, { pnJids: [PN_S], lidJid: LID })).toBeNull();
  });

  it('tanpa lidJid (null) langsung memakai urutan PN', () => {
    const rows = new Map([[PN_C, { pinnedKnown: true, pinned: 0 }]]);
    const r = resolveAuthoritativePinRow(rows, { pnJids: [PN_S, PN_C], lidJid: null });
    expect(r?.source).toBe('pn');
    expect(r?.row.id).toBe(PN_C);
    expect(r?.row.pinned).toBe(0);
  });
});
