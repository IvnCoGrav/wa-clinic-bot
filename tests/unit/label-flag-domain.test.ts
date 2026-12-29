import { describe, expect, it } from 'vitest';
import {
  classifyInternalLabelFlags,
  deriveLabelFlagsFromNames,
  resolveSystemFlagTargets,
} from '../../src/domain/label-flags';

describe('label-flags domain', () => {
  it('classify Hold/HoLd sebagai hold (case-insensitive)', () => {
    expect(classifyInternalLabelFlags('Hold')).toEqual({ isHold: true, isAdmin: false });
    expect(classifyInternalLabelFlags('HoLd')).toEqual({ isHold: true, isAdmin: false });
    expect(classifyInternalLabelFlags('  hold  ')).toEqual({ isHold: true, isAdmin: false });
  });

  it('classify Admin (CS)/Admin CS/Admin/Skip sebagai admin', () => {
    expect(classifyInternalLabelFlags('Admin (CS)')).toEqual({ isHold: false, isAdmin: true });
    expect(classifyInternalLabelFlags('Admin CS')).toEqual({ isHold: false, isAdmin: true });
    expect(classifyInternalLabelFlags('Admin')).toEqual({ isHold: false, isAdmin: true });
    expect(classifyInternalLabelFlags('Skip')).toEqual({ isHold: false, isAdmin: true });
  });

  it('classify Pending Payment/Favorites (termasuk LRM) bukan hold/admin', () => {
    expect(classifyInternalLabelFlags('Pending Payment')).toEqual({ isHold: false, isAdmin: false });
    expect(classifyInternalLabelFlags('Favorites')).toEqual({ isHold: false, isAdmin: false });
    expect(classifyInternalLabelFlags('Favorites\u200e')).toEqual({ isHold: false, isAdmin: false });
  });

  it('deriveLabelFlagsFromNames agregasi OR case-insensitive/unordered', () => {
    expect(deriveLabelFlagsFromNames([])).toEqual({ isHold: false, isAdmin: false });
    expect(deriveLabelFlagsFromNames(['Hold'])).toEqual({ isHold: true, isAdmin: false });
    expect(deriveLabelFlagsFromNames(['Skip', 'Admin (CS)'])).toEqual({ isHold: false, isAdmin: true });
    expect(deriveLabelFlagsFromNames(['favorites', 'hold', 'pending payment'])).toEqual({
      isHold: true,
      isAdmin: false,
    });
    expect(deriveLabelFlagsFromNames(['Admin (CS)', 'Hold'])).toEqual({ isHold: true, isAdmin: true });
  });

  it('resolveSystemFlagTargets memilih Hold & Admin (CS) bukan Skip; Favorites bukan target', () => {
    const targets = resolveSystemFlagTargets([
      { id: 'id-skip', name: 'Skip' },
      { id: 'id-admin-cs', name: 'Admin (CS)' },
      { id: 'id-hold', name: 'Hold' },
      { id: 'id-fav', name: 'Favorites' },
    ]);

    expect(targets.holdTargetId).toBe('id-hold');
    expect(targets.adminTargetId).toBe('id-admin-cs');
    expect(targets.holdLabelIds).toEqual(['id-hold']);
    expect(targets.adminLabelIds).toEqual(['id-admin-cs', 'id-skip']);
    expect(targets.holdLabelIds).not.toContain('id-fav');
    expect(targets.adminLabelIds).not.toContain('id-fav');
  });

  it('resolveSystemFlagTargets mendukung opts adminLabelId=Skip bila ada di daftar', () => {
    const targets = resolveSystemFlagTargets(
      [
        { id: 'id-skip', name: 'Skip' },
        { id: 'id-admin-cs', name: 'Admin (CS)' },
        { id: 'id-hold', name: 'Hold' },
      ],
      { adminLabelId: 'id-skip' }
    );

    expect(targets.adminTargetId).toBe('id-skip');
    expect(targets.holdTargetId).toBe('id-hold');
  });

  it('tenant tanpa label -> null/kosong; adversarial Holding/Pre-Hold/Administrasi', () => {
    const empty = resolveSystemFlagTargets([]);
    expect(empty).toEqual({
      holdLabelIds: [],
      adminLabelIds: [],
      holdTargetId: null,
      adminTargetId: null,
    });

    // Adversarial: bukan hold persis, jadi tidak boleh jadi hold flag.
    expect(classifyInternalLabelFlags('Holding')).toEqual({ isHold: false, isAdmin: false });
    expect(classifyInternalLabelFlags('Pre-Hold')).toEqual({ isHold: false, isAdmin: false });
    // "Administrasi" mengandung "admin" (perilaku classifier existing yang dipertahankan).
    expect(classifyInternalLabelFlags('Administrasi')).toEqual({ isHold: false, isAdmin: true });
  });
});
