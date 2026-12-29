import { describe, it, expect, beforeEach, vi } from 'vitest';
import { staffNotificationService } from '../../src/services/staff-notification.service';
import { prisma } from '../../src/db/client';
import { telegramService } from '../../src/services/telegram.service';
import * as staffNotifConfig from '../../src/config/staff-notification-config';

describe('StaffNotificationService — Therapist Telegram Assignment Dispatch & Privacy', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    // Legacy suite menguji DISPATCH Telegram; aktifkan kanal eksplisit (default produksi = OFF).
    vi.spyOn(staffNotifConfig, 'getStaffNotificationConfig').mockResolvedValue({ telegramEnabled: true });
  });

  it('getStaffPairingInfo should generate staff_PAIR_ token and correct deep link', async () => {
    vi.mocked(prisma.staff.findUnique).mockResolvedValue({
      id: 'staff-rina-1',
      name: 'Bidan Rina',
      telegram_pairing_token: 'staff_PAIR_RINA123',
      telegram_chat_id: '99887766',
    } as any);

    const info = await staffNotificationService.getStaffPairingInfo('staff-rina-1');

    expect(info).not.toBeNull();
    expect(info?.staffId).toBe('staff-rina-1');
    expect(info?.pairingToken).toBe('staff_PAIR_RINA123');
    expect(info?.directLink).toContain('start=staff_PAIR_RINA123');
    expect(info?.isConnected).toBe(true);
    expect(info?.telegramChatId).toBe('99887766');
  });

  it('sendReservationAssignmentNotification: should dispatch rich task data with NO raw phone leak', async () => {
    const sendSpy = vi.spyOn(telegramService, 'sendMessage').mockResolvedValue({ ok: true });

    vi.mocked(prisma.staff.findUnique).mockResolvedValue({
      id: 'staff-rina-1',
      name: 'Bidan Rina',
      telegram_chat_id: '99887766',
      tenant_id: 'default-tenant',
    } as any);

    vi.mocked(prisma.reservation.findUnique).mockResolvedValue({
      id: 'res-101',
      treatment_detail: 'Baby Hydrotherapy + Full Massage',
      treatment_category: 'Baby Spa',
      booking_date: new Date('2026-08-22T10:00:00.000+07:00'),
      status: 'CONFIRMED',
      purchase_occurred_at: new Date('2026-08-22T08:00:00.000+07:00'),
      payment_verified_at: new Date('2026-08-22T08:05:00.000+07:00'),
      purchase_value: 185000,
      customer: {
        id: 'cust-1',
        name: 'Bunda Sarah',
        phone: '6281987654321',
        kelurahan: 'Rungkut Menanggal',
        kecamatan: 'Gunung Anyar',
        kota: 'Surabaya',
        lat: -7.332,
        lng: 112.788,
        distance_km: 4.5,
        ongkir: 15000,
        preferences: {
          landmark: 'Pagar hitam samping pos satpam',
          allergies: 'Alergi minyak telon beraroma tajam',
        },
        children: [
          {
            id: 'child-1',
            name: 'Baby Dylan',
            raw_age_text: '6 Bulan',
            birth_date: null,
          },
        ],
      },
      children: [],
    } as any);

    const result = await staffNotificationService.sendReservationAssignmentNotification('res-101', 'staff-rina-1');

    expect(result.sent).toBe(true);
    expect(sendSpy).toHaveBeenCalledTimes(1);

    const sentCall = sendSpy.mock.calls[0][0];
    expect(sentCall.chatId).toBe('99887766');

    const text = sentCall.text;
    // 1. Must contain essential task info
    expect(text).toContain('Bidan Rina');
    expect(text).toContain('Bunda Sarah');
    expect(text).toContain('Baby Dylan (6 Bulan)');
    expect(text).toContain('Baby Hydrotherapy + Full Massage');
    expect(text).toContain('Rungkut Menanggal');
    expect(text).toContain('Pagar hitam samping pos satpam');
    expect(text).toContain('travelmode=two-wheeler');
    expect(text).toContain('Rp 185.000');
    expect(text).toContain('LUNAS');
    expect(text).toContain('Alergi minyak telon beraroma tajam');
    expect(text).toContain('/staff/today');

    // 2. MUST NOT leak raw customer phone number (Privacy rule)
    expect(text).not.toContain('6281987654321');
    expect(text).not.toContain('081987654321');
    expect(text).not.toContain('wa.me');
  });

  it('Fase 4 (RC-6): distance_km null → jarak notifikasi diambil dari deliveryService.calculateDelivery, bukan rumus Haversine lokal', async () => {
    const { deliveryService } = await import('../../src/services/delivery.service');
    const calcSpy = vi.spyOn(deliveryService, 'calculateDelivery').mockResolvedValue({
      distanceKm: 6.9,
      ongkir: 15000,
      isOutOfCoverage: false,
    } as any);
    const sendSpy = vi.spyOn(telegramService, 'sendMessage').mockResolvedValue({ ok: true });

    vi.mocked(prisma.staff.findUnique).mockResolvedValue({
      id: 'staff-rina-1',
      name: 'Bidan Rina',
      telegram_chat_id: '99887766',
      tenant_id: 'default-tenant',
    } as any);

    vi.mocked(prisma.reservation.findUnique).mockResolvedValue({
      id: 'res-f4',
      treatment_detail: 'Pijat Bayi',
      booking_date: new Date('2026-09-26T10:00:00.000+07:00'),
      status: 'CONFIRMED',
      purchase_value: 100000,
      customer: {
        id: 'cust-f4',
        name: 'Bunda F4',
        phone: '628111111111',
        kelurahan: 'Kebraon',
        kecamatan: 'Karangpilang',
        kota: 'Surabaya',
        lat: -7.332,
        lng: 112.788,
        distance_km: null,
        ongkir: null,
        preferences: {},
        children: [],
      },
      children: [],
    } as any);

    const result = await staffNotificationService.sendReservationAssignmentNotification('res-f4', 'staff-rina-1');

    try {
      expect(result.sent).toBe(true);
      // Satu penulis jarak klinik→pasien: hitung resmi tenant-aware (bukan straight×1.6 manual)
      expect(calcSpy).toHaveBeenCalledWith({ lat: -7.332, lng: 112.788 }, undefined, 'default-tenant');
      const text = sendSpy.mock.calls[0][0].text;
      expect(text).toContain('6.9 km');
    } finally {
      calcSpy.mockRestore();
    }
  });

  it('sendReservationAssignmentNotification: should skip gracefully if staff has not paired Telegram', async () => {
    const sendSpy = vi.spyOn(telegramService, 'sendMessage').mockResolvedValue({ ok: true });

    vi.mocked(prisma.staff.findUnique).mockResolvedValue({
      id: 'staff-unpaired',
      name: 'Bidan Siti',
      telegram_chat_id: null,
      tenant_id: 'default-tenant',
    } as any);

    vi.mocked(prisma.reservation.findUnique).mockResolvedValue({
      id: 'res-102',
      treatment_detail: 'Pijat Laktasi',
      customer: { name: 'Bunda Siti', phone: '6281987654321' },
    } as any);

    const result = await staffNotificationService.sendReservationAssignmentNotification('res-102', 'staff-unpaired');

    expect(result.sent).toBe(false);
    expect(result.reason).toContain('belum menghubungkan');
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it('sendReservationAssignmentNotification: should still dispatch in-system SSE and WebPush even if Telegram is unlinked', async () => {
    const { getLiveChatHub } = await import('../../src/services/live-chat-hub.service');
    const { webPushService } = await import('../../src/services/web-push.service');
    const publishSpy = vi.spyOn(getLiveChatHub(), 'publish');
    const pushSpy = vi.spyOn(webPushService, 'sendPushToStaff').mockResolvedValue({ sent: 1, failed: 0 });

    vi.mocked(prisma.staff.findUnique).mockResolvedValue({
      id: 'staff-pwa-only',
      name: 'Bidan Dewi',
      telegram_chat_id: null,
      tenant_id: 'default-tenant',
    } as any);

    vi.mocked(prisma.reservation.findUnique).mockResolvedValue({
      id: 'res-pwa-1',
      treatment_detail: 'Baby Bath & Massage',
      booking_date: new Date(),
      customer: { name: 'Bunda Dewi', phone: '6281987654321' },
    } as any);

    await staffNotificationService.sendReservationAssignmentNotification('res-pwa-1', 'staff-pwa-only');

    expect(publishSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'staff.task_assigned',
        tenantId: 'default-tenant',
        payload: expect.objectContaining({
          staffId: 'staff-pwa-only',
          reservationId: 'res-pwa-1',
          patientName: 'Bunda Dewi',
        }),
      })
    );

    expect(pushSpy).toHaveBeenCalledWith(
      'staff-pwa-only',
      'default-tenant',
      expect.objectContaining({
        title: expect.stringContaining('Tugas Kunjungan Baru'),
        url: '/admin/staff/today',
      })
    );
  });
});
