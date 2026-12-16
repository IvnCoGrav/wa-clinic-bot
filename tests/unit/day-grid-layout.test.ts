import { describe, expect, it } from 'vitest';
import {
  shiftDateKey,
  toDayGridRect,
} from '../../packages/admin-dashboard/src/utils/staffTimeline';

/**
 * Unifikasi jadwal harian: konversi menit→px dan geser tanggal adalah
 * fungsi murni bersama sidebar & grid. Test ini mengunci rumusnya,
 * termasuk kasus batas zoom dan input rusak.
 */
describe('toDayGridRect — menit ke piksel', () => {
  it('menghitung top dari jam mulai relatif terhadap awal grid', () => {
    // 09:00-10:00 pada grid mulai 06:00, hourHeight 90 (zoom normal)
    const rect = toDayGridRect(
      { startMin: 9 * 60, endMin: 10 * 60 },
      { hourHeight: 90, gridStartHour: 6, minHeightPx: 52, insetBottomPx: 4 }
    );
    expect(rect.topPx).toBe(270);
    expect(rect.heightPx).toBe(86);
  });

  it('aktivitas singkat tidak pernah lebih pendek dari minHeightPx', () => {
    const rect = toDayGridRect(
      { startMin: 9 * 60, endMin: 9 * 60 + 10 },
      { hourHeight: 52, gridStartHour: 6, minHeightPx: 26, insetBottomPx: 2 }
    );
    expect(rect.heightPx).toBe(26);
    expect(rect.topPx).toBe(156);
  });

  it('hourHeight tidak valid jatuh ke guard tanpa crash', () => {
    expect(
      toDayGridRect({ startMin: 540, endMin: 600 }, { hourHeight: 0, minHeightPx: 36 })
    ).toEqual({ topPx: 0, heightPx: 36 });
    expect(
      toDayGridRect({ startMin: 540, endMin: 600 }, { hourHeight: NaN, minHeightPx: 36 })
    ).toEqual({ topPx: 0, heightPx: 36 });
  });

  it('event yang melewati akhir jendela tetap berheight positif', () => {
    const rect = toDayGridRect(
      { startMin: 21 * 60 + 30, endMin: 22 * 60 + 30 },
      { hourHeight: 90, gridStartHour: 6, minHeightPx: 52, insetBottomPx: 4 }
    );
    expect(rect.heightPx).toBeGreaterThan(0);
    expect(rect.topPx).toBeGreaterThan(0);
  });

  it('topPx monoton naik terhadap startMin pada hourHeight mana pun', () => {
    for (const hourHeight of [52, 90, 150]) {
      let prev = -1;
      for (let startMin = 6 * 60; startMin <= 21 * 60; startMin += 30) {
        const rect = toDayGridRect(
          { startMin, endMin: startMin + 30 },
          { hourHeight, gridStartHour: 6, minHeightPx: 26, insetBottomPx: 2 }
        );
        expect(rect.topPx).toBeGreaterThan(prev);
        prev = rect.topPx;
      }
    }
  });

  it('default gridStartHour adalah 6', () => {
    const rect = toDayGridRect(
      { startMin: 6 * 60, endMin: 7 * 60 },
      { hourHeight: 52 }
    );
    expect(rect.topPx).toBe(0);
  });
});

describe('shiftDateKey — geser tanggal YYYY-MM-DD', () => {
  it('melintasi batas bulan dan tahun', () => {
    expect(shiftDateKey('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDateKey('2027-01-01', -1)).toBe('2026-12-31');
    expect(shiftDateKey('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('input rusak dikembalikan apa adanya', () => {
    expect(shiftDateKey('bukan-tanggal', 1)).toBe('bukan-tanggal');
    expect(shiftDateKey('', -1)).toBe('');
  });

  it('geser nol hari tidak berubah', () => {
    expect(shiftDateKey('2026-12-12', 0)).toBe('2026-12-12');
  });
});
