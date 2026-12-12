import { describe, it, expect } from 'vitest';
import {
  clampRightSidebarWidth,
  widthFromDrag,
  RIGHT_SIDEBAR_DEFAULT_WIDTH,
  RIGHT_SIDEBAR_MAX_WIDTH,
  RIGHT_SIDEBAR_MIN_WIDTH,
} from '../../packages/admin-dashboard/src/utils/panelResize';

describe('panelResize', () => {
  it('constanta sesuai kontrak plan', () => {
    expect(RIGHT_SIDEBAR_DEFAULT_WIDTH).toBe(320);
    expect(RIGHT_SIDEBAR_MIN_WIDTH).toBe(280);
    expect(RIGHT_SIDEBAR_MAX_WIDTH).toBe(560);
  });

  it('clampRightSidebarWidth: NaN -> default 320', () => {
    expect(clampRightSidebarWidth(Number.NaN)).toBe(320);
  });

  it('clampRightSidebarWidth: di bawah minimum -> 280', () => {
    expect(clampRightSidebarWidth(100)).toBe(280);
  });

  it('clampRightSidebarWidth: di atas maksimum -> 560', () => {
    expect(clampRightSidebarWidth(900)).toBe(560);
  });

  it('clampRightSidebarWidth: dibatasi 55% viewport', () => {
    expect(clampRightSidebarWidth(600, 1000)).toBe(550);
  });

  it('widthFromDrag: geser ke kiri memperlebar panel', () => {
    expect(widthFromDrag(320, 800, 750)).toBe(370);
  });

  it('widthFromDrag: geser ke kanan menyempit dan berhenti di minimum', () => {
    expect(widthFromDrag(320, 800, 900)).toBe(280);
  });
});
