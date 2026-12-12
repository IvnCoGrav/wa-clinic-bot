import { describe, it, expect } from 'vitest';
import { abbreviatePatientHonorific } from '../../packages/admin-dashboard/src/utils/patientName';
import { abbreviateCity } from '../../packages/admin-dashboard/src/utils/customerMapUtils';
import { formatReservationAreaShort } from '../../packages/admin-dashboard/src/utils/reservationAddress';
import {
  buildDayGridEvents,
  buildStaffFilterOptions,
} from '../../packages/admin-dashboard/src/utils/staffTimeline';

describe('abbreviatePatientHonorific', () => {
  it('menyingkat gelar sapaan menjadi 1 huruf', () => {
    expect(abbreviatePatientHonorific('Bunda Agnessa')).toBe('B. Agnessa');
    expect(abbreviatePatientHonorific('Pak Budi')).toBe('P. Budi');
    expect(abbreviatePatientHonorific('Ibu Sari')).toBe('I. Sari');
    expect(abbreviatePatientHonorific('Mama Rina')).toBe('M. Rina');
    expect(abbreviatePatientHonorific('Kak Dina')).toBe('K. Dina');
    expect(abbreviatePatientHonorific('Ny. Lestari')).toBe('N. Lestari');
  });

  it('tidak mengubah nama tanpa gelar, nama seluruhnya gelar, dan nama mirip gelar', () => {
    expect(abbreviatePatientHonorific('Rina')).toBe('Rina');
    expect(abbreviatePatientHonorific('Bunda')).toBe('Bunda');
    expect(abbreviatePatientHonorific('Bundaku')).toBe('Bundaku');
    expect(abbreviatePatientHonorific('Ani Bunda')).toBe('Ani Bunda');
  });

  it('menormalkan spasi ganda dan menangani null/kosong', () => {
    expect(abbreviatePatientHonorific('  Bunda   Sari  ')).toBe('B. Sari');
    expect(abbreviatePatientHonorific(null)).toBe('');
    expect(abbreviatePatientHonorific('')).toBe('');
  });
});

describe('abbreviateCity', () => {
  it('menyingkat 3 wilayah layanan', () => {
    expect(abbreviateCity('Kota Surabaya')).toBe('sby');
    expect(abbreviateCity('Sidoarjo')).toBe('sda');
    expect(abbreviateCity('Gresik Regency')).toBe('gsk');
    expect(abbreviateCity('sby')).toBe('sby');
  });

  it('kota di luar layanan tampil nama kanonik; kosong -> kosong', () => {
    expect(abbreviateCity('Lamongan')).toBe('Lamongan');
    expect(abbreviateCity('')).toBe('');
    expect(abbreviateCity(null)).toBe('');
  });
});

describe('formatReservationAreaShort', () => {
  it('kecamatan + kota singkat, kartu alamat menang atas profil', () => {
    expect(
      formatReservationAreaShort({
        customer: { kecamatan: 'ProfilKec', kota: 'Sidoarjo' },
        customer_address: { kecamatan: 'Wonokromo', kota: 'Kota Surabaya' },
      } as any)
    ).toBe('Wonokromo, sby');
  });

  it('kecamatan kosong -> fallback kelurahan', () => {
    expect(
      formatReservationAreaShort({
        customer: { kelurahan: 'Mulyorejo', kota: 'Surabaya' },
      } as any)
    ).toBe('Mulyorejo, sby');
  });

  it('semua kosong -> string kosong', () => {
    expect(formatReservationAreaShort({ customer: {} } as any)).toBe('');
  });
});

describe('buildDayGridEvents label kartu', () => {
  it('memuat customerLabel singkat, areaLabel, customerName penuh, treatmentLabel tetap ada', () => {
    const events = buildDayGridEvents({
      dateKey: '2026-12-13',
      staffList: [{ id: 'staff-1', name: 'Bidan Cindy' }],
      reservations: [
        {
          id: 'res-1',
          booking_date: '2026-12-13T09:00:00+07:00',
          status: 'confirmed',
          assigned_staff_id: 'staff-1',
          duration_minutes: 60,
          treatment_detail: 'Pijat Bayi',
          customer: { name: 'Bunda Agnessa', kecamatan: 'Wonokromo', kota: 'Surabaya' },
        } as any,
      ],
    });
    expect(events).toHaveLength(1);
    expect(events[0].customerLabel).toBe('B. Agnessa');
    expect(events[0].customerName).toBe('Bunda Agnessa');
    expect(events[0].areaLabel).toBe('Wonokromo, sby');
    expect(events[0].treatmentLabel).toBeTruthy();
  });
});

describe('buildStaffFilterOptions', () => {
  it('menghitung beban, mengecualikan cancelled/tanggal lain via events, urut terbanyak lalu A-Z', () => {
    const staffList = [
      { id: 's-zeta', name: 'Bidan Zeta' },
      { id: 's-alpha', name: 'Bidan Alpha' },
      { id: 's-mid', name: 'Bidan Mid' },
      { id: 's-idle', name: 'Bidan Idle' },
      { id: 's-off', name: 'Bidan Off', active: false },
    ];
    const events = buildDayGridEvents({
      dateKey: '2026-12-13',
      staffList,
      reservations: [
        { id: 'a1', booking_date: '2026-12-13T08:00:00+07:00', status: 'confirmed', assigned_staff_id: 's-alpha', duration_minutes: 60, customer: { name: 'A1' } },
        { id: 'a2', booking_date: '2026-12-13T10:00:00+07:00', status: 'confirmed', assigned_staff_id: 's-alpha', duration_minutes: 60, customer: { name: 'A2' } },
        { id: 'z1', booking_date: '2026-12-13T09:00:00+07:00', status: 'confirmed', assigned_staff_id: 's-zeta', duration_minutes: 60, customer: { name: 'Z1' } },
        { id: 'z2', booking_date: '2026-12-13T11:00:00+07:00', status: 'confirmed', assigned_staff_id: 's-zeta', duration_minutes: 60, customer: { name: 'Z2' } },
        { id: 'm1', booking_date: '2026-12-13T13:00:00+07:00', status: 'pending', assigned_staff_id: 's-mid', duration_minutes: 60, customer: { name: 'M1' } },
        { id: 'x1', booking_date: '2026-12-13T14:00:00+07:00', status: 'cancelled', assigned_staff_id: 's-alpha', duration_minutes: 60, customer: { name: 'X1' } },
        { id: 'x2', booking_date: '2026-12-14T09:00:00+07:00', status: 'confirmed', assigned_staff_id: 's-mid', duration_minutes: 60, customer: { name: 'X2' } },
        { id: 'u1', booking_date: '2026-12-13T15:00:00+07:00', status: 'confirmed', duration_minutes: 60, customer: { name: 'U1' } },
        { id: 'g1', booking_date: '2026-12-13T16:00:00+07:00', status: 'confirmed', assigned_staff_id: 's-ghost', assigned_staff: { id: 's-ghost', name: 'Bidan Ghost' }, duration_minutes: 60, customer: { name: 'G1' } },
      ] as any[],
    });

    const options = buildStaffFilterOptions({ staffList, events });
    const ids = options.map((o) => o.id);

    // Alpha & Zeta sama-sama 2: seri -> A-Z (Alpha sebelum Zeta)
    expect(options[0]).toMatchObject({ id: 's-alpha', count: 2 });
    expect(options[1]).toMatchObject({ id: 's-zeta', count: 2 });
    expect(options.find((o) => o.id === 's-mid')?.count).toBe(1);
    // Bidan yang hanya muncul di reservasi tetap menjadi opsi
    expect(options.find((o) => o.id === 's-ghost')?.count).toBe(1);
    // Bidan aktif 0 jadwal tetap ada, di bawah yang berpengalaman
    expect(options.find((o) => o.id === 's-idle')).toMatchObject({ count: 0, isActive: true });
    expect(ids.indexOf('s-idle')).toBeGreaterThan(ids.indexOf('s-mid'));
    // Bidan nonaktif tanpa jadwal disembunyikan
    expect(ids).not.toContain('s-off');
    // Jadwal tanpa bidan tidak menjadi opsi filter
    expect(ids).not.toContain('__unassigned__');
    expect(ids).not.toContain(null as any);
  });
});
