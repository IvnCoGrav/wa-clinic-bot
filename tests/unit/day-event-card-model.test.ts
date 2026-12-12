import { describe, expect, it } from 'vitest';
import {
  buildDayGridEvents,
  selectCardLabels,
} from '../../packages/admin-dashboard/src/utils/staffTimeline';

/**
 * Model label kartu bersama: varian rail dan grid membaca event yang sama
 * tetapi menampilkan label berbeda. Test ini menguji pilihan labelnya
 * (bukan render DOM — environment test adalah node).
 */
function makeEvent(customerName: string) {
  const events = buildDayGridEvents({
    dateKey: '2026-12-08',
    staffList: [{ id: 'staff-1', name: 'Bidan Ayu' }],
    reservations: [
      {
        id: 'ev-1',
        booking_date: '2026-12-08T09:00:00+07:00',
        status: 'confirmed',
        assigned_staff_id: 'staff-1',
        duration_minutes: 60,
        treatment_detail: 'Pijat Bayi',
        customer: {
          name: customerName,
          kelurahan: 'Keputran',
          kecamatan: 'Tegalsari',
          kota: 'Kota Surabaya',
        },
        customer_address: {
          kelurahan: 'Wonokromo',
          kecamatan: 'Tegalsari',
          kota: 'Kota Surabaya',
          distance_km: 3.2,
        },
      } as any,
    ],
  });
  expect(events).toHaveLength(1);
  return events[0];
}

describe('selectCardLabels — label per varian kartu', () => {
  it('rail: gelar disingkat + kecamatan,kota singkat', () => {
    const ev = makeEvent('Bunda Agnessa');
    expect(selectCardLabels(ev, 'rail')).toEqual({
      nameLabel: 'B. Agnessa',
      areaLabel: 'Tegalsari, sby',
    });
  });

  it('grid: gelar dibuang + kelurahan dari kartu alamat tertaut', () => {
    const ev = makeEvent('Bunda Agnessa');
    expect(selectCardLabels(ev, 'grid')).toEqual({
      nameLabel: 'Agnessa',
      areaLabel: 'Wonokromo',
    });
  });

  it('ragam sapaan nyata: Pak, Ibu, Mama, tanpa gelar', () => {
    expect(selectCardLabels(makeEvent('Pak Budi'), 'rail').nameLabel).toBe('P. Budi');
    // `stripHonorific` kanonis memang tidak membuang "Pak" (daftar gelarnya
    // Bunda/Ibu/Mama/dst) — perilaku grid lama dipertahankan apa adanya.
    expect(selectCardLabels(makeEvent('Pak Budi'), 'grid').nameLabel).toBe('Pak Budi');
    expect(selectCardLabels(makeEvent('Ibu Sari'), 'rail').nameLabel).toBe('I. Sari');
    expect(selectCardLabels(makeEvent('Ibu Sari'), 'grid').nameLabel).toBe('Sari');
    expect(selectCardLabels(makeEvent('Mama Rina'), 'rail').nameLabel).toBe('M. Rina');
    expect(selectCardLabels(makeEvent('Rina'), 'rail').nameLabel).toBe('Rina');
    expect(selectCardLabels(makeEvent('Rina'), 'grid').nameLabel).toBe('Rina');
  });

  it('nama yang hanya gelar: rail mempertahankan, grid jatuh ke Pasien', () => {
    const ev = makeEvent('Bunda');
    expect(selectCardLabels(ev, 'rail').nameLabel).toBe('Bunda');
    expect(selectCardLabels(ev, 'grid').nameLabel).toBe('Pasien');
  });

  it('jarak ikut kartu alamat tertaut, bukan profil induk', () => {
    const ev = makeEvent('Bunda Agnessa');
    expect(ev.distanceKm).toBe(3.2);
  });
});
