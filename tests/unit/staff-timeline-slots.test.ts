import { describe, it, expect } from 'vitest';
import { buildStaffTimelineGroups, buildDayGridEvents } from '../../packages/admin-dashboard/src/utils/staffTimeline';

describe('buildStaffTimelineGroups', () => {
  const staffList = [
    { id: 'staff-1', name: 'Bidan Ayu' },
    { id: 'staff-2', name: 'Bidan Sari' },
  ];

  const operationalHours = { startHourWib: 8, endHourWib: 17 };
  const dateKey = '2026-12-08';

  it('mengelompokkan jadwal per bidan dan menghitung celah kosong sesuai operationalHours', () => {
    const groups = buildStaffTimelineGroups({
      dateKey,
      operationalHours,
      staffList,
      reservations: [
        {
          id: 'res-1',
          booking_date: '2026-12-08T09:00:00+07:00',
          status: 'confirmed',
          assigned_staff_id: 'staff-1',
          treatment_detail: 'Pijat Bayi [Total 60m + Buffer 15m = 75m]',
          customer: { name: 'Bunda Rina' },
        },
        {
          id: 'res-2',
          booking_date: '2026-12-08T13:00:00+07:00',
          status: 'en_route',
          assigned_staff_id: 'staff-1',
          duration_minutes: 60,
          treatment_detail: 'Laktasi',
          customer: { name: 'Bunda Maya' },
        },
      ],
    });

    const ayu = groups.find((g) => g.staffId === 'staff-1')!;
    expect(ayu).toBeDefined();
    expect(ayu.items).toHaveLength(2);
    expect(ayu.items[0].startLabel).toBe('09.00');
    expect(ayu.items[0].endLabel).toBe('10.15');
    expect(ayu.items[0].locksSlot).toBe(true);
    expect(ayu.items[1].startLabel).toBe('13.00');
    expect(ayu.items[1].endLabel).toBe('14.00');

    // Celah kosong: 08.00-09.00 (60m), 10.15-13.00 (165m), 14.00-17.00 (180m)
    expect(ayu.freeGaps.map((g) => `${g.startLabel}-${g.endLabel}`)).toEqual([
      '08.00-09.00',
      '10.15-13.00',
      '14.00-17.00',
    ]);

    const sari = groups.find((g) => g.staffId === 'staff-2')!;
    expect(sari.items).toHaveLength(0);
    expect(sari.freeGaps).toHaveLength(1);
    expect(sari.freeGaps[0]).toMatchObject({
      startLabel: '08.00',
      endLabel: '17.00',
      durationMin: 540,
    });
  });

  it('memperlakukan status pending sebagai non-blocking dan mengabaikan cancelled/rejected serta tanggal lain', () => {
    const groups = buildStaffTimelineGroups({
      dateKey,
      operationalHours,
      staffList,
      reservations: [
        {
          id: 'res-pending',
          booking_date: '2026-12-08T10:00:00+07:00',
          status: 'pending',
          assigned_staff_id: 'staff-1',
          duration_minutes: 60,
          treatment_detail: 'Pijat Bayi',
          customer: { name: 'Bunda Pending' },
        },
        {
          id: 'res-cancel',
          booking_date: '2026-12-08T12:00:00+07:00',
          status: 'cancelled',
          assigned_staff_id: 'staff-1',
          duration_minutes: 60,
          treatment_detail: 'Batal',
        },
        {
          id: 'res-reject',
          booking_date: '2026-12-08T14:00:00+07:00',
          status: 'rejected',
          assigned_staff_id: 'staff-1',
          duration_minutes: 60,
          treatment_detail: 'Ditolak',
        },
        {
          id: 'res-tomorrow',
          booking_date: '2026-12-09T09:00:00+07:00',
          status: 'confirmed',
          assigned_staff_id: 'staff-1',
          duration_minutes: 60,
          treatment_detail: 'Besok',
        },
      ],
    });

    const ayu = groups.find((g) => g.staffId === 'staff-1')!;
    // Hanya pending yang tampil, cancelled/rejected/besok diabaikan
    expect(ayu.items).toHaveLength(1);
    expect(ayu.items[0].id).toBe('res-pending');
    expect(ayu.items[0].locksSlot).toBe(false);
    // Karena pending tidak mengunci slot, seluruh jam operasional masih terbuka
    expect(ayu.freeGaps).toHaveLength(1);
    expect(ayu.freeGaps[0]).toMatchObject({ startLabel: '08.00', endLabel: '17.00' });
  });

  it('menggabungkan interval terkunci yang tumpang tindih dan mengelompokkan reservasi tanpa bidan ke unassigned', () => {
    const groups = buildStaffTimelineGroups({
      dateKey,
      operationalHours,
      staffList,
      reservations: [
        {
          id: 'res-a',
          booking_date: '2026-12-08T09:00:00+07:00',
          status: 'confirmed',
          assigned_staff_id: 'staff-2',
          duration_minutes: 90,
          treatment_detail: 'Treatment A',
        },
        {
          id: 'res-b',
          booking_date: '2026-12-08T10:00:00+07:00',
          status: 'hold',
          assigned_staff_id: 'staff-2',
          duration_minutes: 60,
          treatment_detail: 'Treatment B',
        },
        {
          id: 'res-unassigned',
          booking_date: '2026-12-08T11:00:00+07:00',
          status: 'confirmed',
          assigned_staff_id: null,
          duration_minutes: 60,
          treatment_detail: 'Belum Assign',
        },
      ],
    });

    const sari = groups.find((g) => g.staffId === 'staff-2')!;
    expect(sari.freeGaps.map((g) => `${g.startLabel}-${g.endLabel}`)).toEqual([
      '08.00-09.00',
      '11.00-17.00',
    ]);

    const unassigned = groups.find((g) => g.staffId === '__unassigned__')!;
    expect(unassigned).toBeDefined();
    expect(unassigned.items).toHaveLength(1);
    expect(unassigned.items[0].id).toBe('res-unassigned');
  });
});

describe('buildDayGridEvents', () => {
  const staffList = [
    { id: 'staff-1', name: 'Bidan Ayu' },
    { id: 'staff-2', name: 'Bidan Sari' },
  ];

  it('membagi lane side-by-side untuk jadwal bersamaan dan full-width untuk jadwal tunggal', () => {
    const events = buildDayGridEvents({
      dateKey: '2026-12-08',
      staffList,
      reservations: [
        {
          id: 'e1',
          booking_date: '2026-12-08T09:00:00+07:00',
          status: 'confirmed',
          assigned_staff_id: 'staff-1',
          duration_minutes: 60,
          treatment_detail: 'Pijat Bayi',
          customer: { name: 'Bunda A' },
        },
        {
          id: 'e2',
          booking_date: '2026-12-08T09:30:00+07:00',
          status: 'en_route',
          assigned_staff_id: 'staff-2',
          duration_minutes: 60,
          treatment_detail: 'Laktasi',
          customer: { name: 'Bunda B' },
        },
        {
          id: 'e3',
          booking_date: '2026-12-08T13:00:00+07:00',
          status: 'confirmed',
          assigned_staff_id: 'staff-1',
          duration_minutes: 60,
          treatment_detail: 'Solo',
          customer: { name: 'Bunda C' },
        },
        {
          id: 'e-cancel',
          booking_date: '2026-12-08T09:00:00+07:00',
          status: 'cancelled',
          assigned_staff_id: 'staff-1',
          duration_minutes: 60,
          treatment_detail: 'Batal',
        },
      ],
    });

    expect(events).toHaveLength(3);
    const e1 = events.find((e) => e.id === 'e1')!;
    const e2 = events.find((e) => e.id === 'e2')!;
    const e3 = events.find((e) => e.id === 'e3')!;

    expect(e1.laneCount).toBe(2);
    expect(e2.laneCount).toBe(2);
    expect(e1.laneIndex).not.toBe(e2.laneIndex);

    expect(e3.laneCount).toBe(1);
    expect(e3.laneIndex).toBe(0);
  });
});
