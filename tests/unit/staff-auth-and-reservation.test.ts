import { describe, it, expect, vi, beforeEach } from 'vitest';
import { hashPassword, verifyPassword } from '../../src/utils/bcrypt';
import { StaffAuthService, hashToken } from '../../src/services/staff-auth.service';
import { StaffReservationService } from '../../src/services/staff-reservation.service';
import { prisma } from '../../src/db/client';

describe('Staff Auth & Reservation Services', () => {
  describe('Bcrypt Utility', () => {
    it('should hash and verify password correctly', async () => {
      const password = 'terapis_password_123';
      const hash = await hashPassword(password);

      expect(hash).toBeDefined();
      expect(hash).not.toBe(password);

      const isValid = await verifyPassword(password, hash);
      expect(isValid).toBe(true);

      const isInvalid = await verifyPassword('wrong_password', hash);
      expect(isInvalid).toBe(false);
    });
  });

  describe('StaffAuthService', () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    it('should hashToken using SHA-256 hex', () => {
      const token = 'test-token-123';
      const hashed = hashToken(token);
      expect(hashed).toHaveLength(64); // SHA-256 produces 64 hex chars
    });

    it('should return null when staff not found on login', async () => {
      (prisma.staff.findFirst as any).mockResolvedValue(null);

      const result = await StaffAuthService.login('08123456789', 'secret', 'default-tenant');
      expect(result).toBeNull();
    });

    it('should return null when password mismatch on login', async () => {
      const hashed = await hashPassword('correct_pass');
      (prisma.staff.findFirst as any).mockResolvedValue({
        id: 'staff-1',
        name: 'Bidan Dewi',
        phone: '08123456789',
        password_hash: hashed,
        active: true,
      });

      const result = await StaffAuthService.login('08123456789', 'wrong_pass', 'default-tenant');
      expect(result).toBeNull();
    });

    it('should create session and return token when login succeeds', async () => {
      const hashed = await hashPassword('correct_pass');
      (prisma.staff.findFirst as any).mockResolvedValue({
        id: 'staff-1',
        name: 'Bidan Dewi',
        phone: '08123456789',
        password_hash: hashed,
        active: true,
        role: 'THERAPIST',
      });
      (prisma.staffSession.create as any).mockResolvedValue({ id: 'session-1' });

      const result = await StaffAuthService.login('08123456789', 'correct_pass', 'default-tenant');
      expect(result).toBeDefined();
      expect(result?.token).toBeDefined();
      expect(result?.staff.id).toBe('staff-1');
      expect(prisma.staffSession.create).toHaveBeenCalled();
      expect(prisma.staff.findFirst).toHaveBeenCalled();
    });

    it('should allow active staff roles to login via StaffAuthService', async () => {
      const hashed = await hashPassword('correct_pass');
      const fakeStaffDb = [
        { id: 'staff-1', name: 'Bidan Dewi', phone: '08123456789', password_hash: hashed, active: true, role: 'THERAPIST' },
        { id: 'staff-cs', name: 'Staf Admin', phone: '088235780990', password_hash: hashed, active: true, role: 'ADMIN_CS' },
      ];
      (prisma.staff.findFirst as any).mockImplementation((args: any) => {
        const query = args?.where?.OR?.[0]?.phone || args?.where?.phone;
        return fakeStaffDb.find((s) => s.phone === query) ?? null;
      });
      (prisma.staffSession.create as any).mockResolvedValue({ id: 'session-1' });

      const adminCsLogin = await StaffAuthService.login('088235780990', 'correct_pass', 'default-tenant');
      expect(adminCsLogin).toBeDefined();

      const therapistLogin = await StaffAuthService.login('08123456789', 'correct_pass', 'default-tenant');
      expect(therapistLogin).toBeDefined();
    });

    it('should validate active session correctly', async () => {
      const token = 'valid-token';
      const futureDate = new Date(Date.now() + 3600000);

      (prisma.staffSession.findUnique as any).mockResolvedValue({
        id: 'session-1',
        token_hash: hashToken(token),
        expires_at: futureDate,
        revoked_at: null,
        staff: {
          id: 'staff-1',
          name: 'Bidan Dewi',
          active: true,
          role: 'THERAPIST',
        },
      });

      const session = await StaffAuthService.validateSession(token);
      expect(session).toBeDefined();
      expect(session?.staff.name).toBe('Bidan Dewi');
    });

    it('should validate session for active staff with custom roles', async () => {
      const token = 'cs-token';

      (prisma.staffSession.findUnique as any).mockResolvedValue({
        id: 'session-cs',
        token_hash: hashToken(token),
        expires_at: new Date(Date.now() + 3600000),
        revoked_at: null,
        staff: {
          id: 'staff-cs',
          name: 'Staf Admin',
          active: true,
          role: 'ADMIN_CS',
        },
      });

      const session = await StaffAuthService.validateSession(token);
      expect(session).toBeDefined();
      expect(session?.staff.role).toBe('ADMIN_CS');
    });

    it('should return null if session is expired or staff inactive', async () => {
      const token = 'expired-token';
      const pastDate = new Date(Date.now() - 3600000);

      (prisma.staffSession.findUnique as any).mockResolvedValue({
        id: 'session-1',
        token_hash: hashToken(token),
        expires_at: pastDate,
        revoked_at: null,
        staff: { id: 'staff-1', active: true },
      });

      const expiredSession = await StaffAuthService.validateSession(token);
      expect(expiredSession).toBeNull();

      (prisma.staffSession.findUnique as any).mockResolvedValue({
        id: 'session-2',
        token_hash: hashToken(token),
        expires_at: new Date(Date.now() + 3600000),
        revoked_at: null,
        staff: { id: 'staff-1', active: false }, // inactive
      });

      const inactiveSession = await StaffAuthService.validateSession(token);
      expect(inactiveSession).toBeNull();
    });

    it('should logout and revoke all sessions', async () => {
      (prisma.staffSession.updateMany as any).mockResolvedValue({ count: 1 });

      const loggedOut = await StaffAuthService.logout('some-token');
      expect(loggedOut).toBe(true);

      const revokedAll = await StaffAuthService.revokeAllSessions('staff-1');
      expect(revokedAll).toBe(true);
    });
  });

  describe('StaffReservationService', () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    it('should get today tasks and build mapsUrl, navigationUrl, address, children, and pricing without exposing customer phone', async () => {
      const today = new Date();
      (prisma.reservation.findMany as any).mockResolvedValue([
        {
          id: 'res-1',
          treatment_detail: 'Pijat Bayi Ceria (60 min)',
          treatment_category: 'BABY',
          booking_date: today,
          status: 'confirmed',
          purchase_value: 120000,
          purchase_occurred_at: new Date(),
          payment_verified_at: new Date(),
          customer: {
            name: 'Bunda Sarah',
            lat: -7.2575,
            lng: 112.7521,
            kelurahan: 'Gayungan',
            kecamatan: 'Gayungan',
            kota: 'Surabaya',
            distance_km: 2.5,
            ongkir: 5000,
            children: [{ name: 'Kenzo', raw_age_text: '6 bulan', birth_date: null }],
            conversations: [{ id: 'conv-123' }],
          },
          children: [],
        },
      ]);

      const tasks = await StaffReservationService.getTodayTasks('staff-1', 'default-tenant');
      expect(tasks).toHaveLength(1);
      expect(tasks[0].reservationId).toBe('res-1');
      expect(tasks[0].customerName).toBe('Bunda Sarah');
      expect(tasks[0].treatmentDetail).toBe('Pijat Bayi Ceria (60 min)');
      expect(tasks[0].conversationId).toBe('conv-123');
      expect(tasks[0].mapsUrl).toContain('https://maps.google.com/?q=-7.2575,112.7521');
      expect(tasks[0].navigationUrl).toContain('https://www.google.com/maps/dir/?api=1&destination=-7.2575,112.7521&travelmode=two-wheeler');
      expect(tasks[0].address.kelurahan).toBe('Gayungan');
      expect(tasks[0].address.distanceKm).toBe(2.5);
      expect(tasks[0].address.fullText).toContain('Gayungan');
      expect(tasks[0].children).toHaveLength(1);
      expect(tasks[0].children[0].name).toBe('Kenzo');
      expect(tasks[0].children[0].rawAgeText).toBe('6 bulan');
      expect(tasks[0].pricing.treatmentFee).toBe(120000);
      expect(tasks[0].pricing.deliveryFee).toBe(5000);
      expect(tasks[0].pricing.totalFee).toBe(125000);
      expect(tasks[0].pricing.paymentStatus).toBe('LUNAS');
      expect(tasks[0].shareLocationText).toContain('Bunda Sarah');
      expect(tasks[0].shareLocationText).toContain('125.000');
      expect((tasks[0] as any).customerPhone).toBeUndefined();
      expect((tasks[0] as any).phone).toBeUndefined();
    });

    it('should mark legacy purchase_occurred_at-only row as PERLU_VERIFIKASI (not LUNAS)', async () => {
      const today = new Date();
      (prisma.reservation.findMany as any).mockResolvedValue([
        {
          id: 'res-legacy',
          treatment_detail: 'Pijat Bayi',
          treatment_category: 'BABY',
          booking_date: today,
          status: 'confirmed',
          purchase_value: 100000,
          delivery_fee: 10000,
          purchase_occurred_at: today,
          payment_verified_at: null,
          proof_url: null,
          payment_method: null,
          customer: { name: 'Bunda Legacy', lat: -7.25, lng: 112.75, kelurahan: 'A', kecamatan: 'B', kota: 'Surabaya', distance_km: 1, ongkir: 10000, children: [], conversations: [] },
          children: [],
        },
      ]);

      const tasks = await StaffReservationService.getTodayTasks('staff-1', 'default-tenant');
      expect(tasks[0].pricing.paymentStatus).toBe('PERLU_VERIFIKASI');
      expect(tasks[0].pricing.paymentStateReason).toBe('LEGACY_ANOMALY');
      expect(tasks[0].pricing.paymentStatusLabel).toBe('Perlu Verifikasi Admin');
    });

    it('should set paymentStatus to TAGIH_DI_TEMPAT if purchase_occurred_at is null', async () => {
      const today = new Date();
      (prisma.reservation.findMany as any).mockResolvedValue([
        {
          id: 'res-2',
          treatment_detail: 'Pijat Tradisional Moms',
          treatment_category: 'MOMS',
          booking_date: today,
          status: 'confirmed',
          purchase_value: 150000,
          purchase_occurred_at: null,
          customer: {
            name: 'Bunda Nisa',
            lat: null,
            lng: null,
            kelurahan: 'Tropodo',
            kecamatan: 'Waru',
            kota: 'Sidoarjo',
            distance_km: 4.2,
            ongkir: 10000,
            children: [],
            conversations: [{ id: 'conv-456' }],
          },
          children: [],
        },
      ]);

      const tasks = await StaffReservationService.getTodayTasks('staff-1', 'default-tenant');
      expect(tasks).toHaveLength(1);
      expect(tasks[0].pricing.paymentStatus).toBe('TAGIH_DI_TEMPAT');
      expect(tasks[0].pricing.paymentStatusLabel).toContain('Tagih di Tempat');
      expect(tasks[0].pricing.totalFee).toBe(160000);
      expect(tasks[0].mapsUrl).toBeNull();
      expect(tasks[0].navigationUrl).toBeNull();
    });

    it('should calculate sequential itinerary distance using Haversine from clinic for patient 1 and previous patient for patient 2', async () => {
      const today = new Date();
      (prisma.reservation.findMany as any).mockResolvedValue([
        {
          id: 'res-seq-1',
          treatment_detail: 'Pijat Bayi Ceria',
          treatment_category: 'BABY',
          booking_date: new Date(today.getTime() + 1000 * 60 * 60 * 9), // 09:00
          status: 'confirmed',
          purchase_value: 120000,
          purchase_occurred_at: today,
            payment_verified_at: today,
          customer: {
            name: 'Bunda Aurel',
            lat: -7.34886, // Same as clinic or nearby
            lng: 112.751677,
            kelurahan: 'Gayungan',
            kecamatan: 'Gayungan',
            kota: 'Surabaya',
            distance_km: 2.5,
            ongkir: 15000,
            children: [],
            conversations: [{ id: 'conv-1' }],
          },
          children: [],
        },
        {
          id: 'res-seq-2',
          treatment_detail: 'Pijat Lahap Juara',
          treatment_category: 'BABY',
          booking_date: new Date(today.getTime() + 1000 * 60 * 60 * 11), // 11:00
          status: 'confirmed',
          purchase_value: 140000,
          purchase_occurred_at: null,
          customer: {
            name: 'Nisa',
            lat: -7.3614, // ~1.6 km straight from patient 1
            lng: 112.7592,
            kelurahan: 'Tropodo',
            kecamatan: 'Waru',
            kota: 'Sidoarjo',
            distance_km: 4.8,
            ongkir: 20000,
            children: [],
            conversations: [{ id: 'conv-2' }],
          },
          children: [],
        },
      ]);

      const tasks = await StaffReservationService.getTodayTasks('staff-1', 'default-tenant');
      expect(tasks).toHaveLength(2);

      // Patient 1: From Clinic
      expect(tasks[0].address.distanceSource).toBe('CLINIC');
      expect(tasks[0].address.originName).toBe('Kala Moms and Baby Spa');
      expect(tasks[0].address.distanceKm).toBe(2.5);
      expect(tasks[0].address.estimatedMinutes).toBe(7); // 2.5 * 2.05 + 2 = 7.125 -> 7 min

      // Patient 2: From Patient 1 (Bunda Aurel)
      expect(tasks[1].address.distanceSource).toBe('PREVIOUS_PATIENT');
      expect(tasks[1].address.originName).toBe('Bunda Aurel');
      expect(tasks[1].address.distanceKm).toBeGreaterThan(0);
      expect(tasks[1].address.estimatedMinutes).toBeGreaterThan(0);
    });

    it('Fase 4 (RC-6): pasien #1 tanpa distance_km → jarak itinerary diambil dari deliveryService.calculateDelivery, bukan rumus Haversine lokal', async () => {
      const { deliveryService } = await import('../../src/services/delivery.service');
      const calcSpy = vi.spyOn(deliveryService, 'calculateDelivery').mockResolvedValue({
        distanceKm: 6.9,
        ongkir: 15000,
        isOutOfCoverage: false,
      } as any);

      const today = new Date();
      (prisma.reservation.findMany as any).mockResolvedValue([
        {
          id: 'res-f4-today',
          treatment_detail: 'Pijat Bayi',
          treatment_category: 'BABY',
          booking_date: today,
          status: 'confirmed',
          purchase_value: 120000,
          purchase_occurred_at: null,
          customer: {
            name: 'Bunda F4',
            lat: -7.332,
            lng: 112.788,
            kelurahan: 'Kebraon',
            kecamatan: 'Karangpilang',
            kota: 'Surabaya',
            distance_km: null,
            ongkir: null,
            children: [],
            conversations: [{ id: 'conv-f4' }],
          },
          children: [],
        },
      ]);

      try {
        const tasks = await StaffReservationService.getTodayTasks('staff-1', 'default-tenant');
        expect(tasks).toHaveLength(1);
        // Satu penulis jarak klinik→pasien: sumber resmi tenant-aware, bukan straight×circuity lokal
        expect(calcSpy).toHaveBeenCalledWith({ lat: -7.332, lng: 112.788 }, undefined, 'default-tenant');
        expect(tasks[0].address.distanceKm).toBe(6.9);
      } finally {
        calcSpy.mockRestore();
      }
    });

    it('should fetch upcoming schedule without conversationId', async () => {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);

      (prisma.reservation.findMany as any).mockResolvedValue([
        {
          id: 'res-up-1',
          treatment_detail: 'Pijat Batuk Pilek',
          treatment_category: 'BABY',
          booking_date: tomorrow,
          status: 'confirmed',
          purchase_value: 130000,
          purchase_occurred_at: null,
          customer: {
            name: 'Bunda Maya',
            lat: -7.3,
            lng: 112.7,
            kelurahan: 'Menur',
            kecamatan: 'Sukolilo',
            kota: 'Surabaya',
            distance_km: 5.0,
            ongkir: 20000,
            children: [{ name: 'Adik Rafa', raw_age_text: '7 bulan', birth_date: null }],
          },
          children: [],
        },
      ]);

      const upcoming = await StaffReservationService.getUpcomingSchedule('staff-1', 'default-tenant');
      expect(upcoming).toHaveLength(1);
      expect(upcoming[0].customerName).toBe('Bunda Maya');
      expect(upcoming[0].conversationId).toBeNull();
      expect(upcoming[0].pricing.totalFee).toBe(150000);
      expect(upcoming[0].children).toHaveLength(1);
    });

    it('should fetch completed tasks with correct pricing and status', async () => {
      const yesterday = new Date();
      yesterday.setDate(yesterday.getDate() - 1);

      (prisma.reservation.findMany as any).mockResolvedValue([
        {
          id: 'res-done-1',
          treatment_detail: 'Pijat Bayi Ceria & Kolik',
          treatment_category: 'BABY',
          booking_date: yesterday,
          status: 'completed',
          purchase_value: 140000,
          purchase_occurred_at: yesterday,
            payment_verified_at: yesterday,
          payment_method: 'CASH',
          customer: {
            name: 'Bunda Ririn',
            lat: -7.31,
            lng: 112.72,
            kelurahan: 'Gayungan',
            kecamatan: 'Gayungan',
            kota: 'Surabaya',
            distance_km: 3.2,
            ongkir: 15000,
            children: [{ name: 'Baby Kenzo', raw_age_text: '5 bulan', birth_date: null }],
            conversations: [{ id: 'conv-done-1' }],
          },
          children: [],
        },
      ]);

      const completed = await StaffReservationService.getCompletedTasks('staff-1', 'default-tenant');
      expect(completed).toHaveLength(1);
      expect(completed[0].customerName).toBe('Bunda Ririn');
      expect(completed[0].status).toBe('completed');
      expect(completed[0].pricing.paymentStatus).toBe('LUNAS');
      expect(completed[0].pricing.paymentStatusLabel).toContain('Lunas');
      expect(completed[0].pricing.totalFee).toBe(155000);
      expect(completed[0].conversationId).toBe('conv-done-1');
    });

    it('should keep TAGIH_DI_TEMPAT for a completed visit that was forceUnpaid (no payment recorded)', async () => {
      const yesterday = new Date();
      yesterday.setDate(yesterday.getDate() - 1);

      (prisma.reservation.findMany as any).mockResolvedValue([
        {
          id: 'res-done-unpaid',
          treatment_detail: 'Pijat Bayi Ceria',
          treatment_category: 'BABY',
          booking_date: yesterday,
          status: 'completed',
          purchase_value: 130000,
          purchase_occurred_at: null,
          payment_method: null,
          proof_url: null,
          customer: {
            name: 'Bunda Sari',
            kelurahan: 'Gayungan',
            kecamatan: 'Gayungan',
            kota: 'Surabaya',
            distance_km: 2.0,
            ongkir: 10000,
            children: [],
            conversations: [{ id: 'conv-done-unpaid' }],
          },
          children: [],
        },
      ]);

      const completed = await StaffReservationService.getCompletedTasks('staff-1', 'default-tenant');
      expect(completed).toHaveLength(1);
      expect(completed[0].status).toBe('completed');
      expect(completed[0].pricing.paymentStatus).toBe('TAGIH_DI_TEMPAT');
      expect(completed[0].pricing.paymentStatusLabel).toBe('Belum Bayar');
      expect(completed[0].pricing.proofUrl).toBeNull();
      expect(completed[0].pricing.paymentMethod).toBeNull();
    });

    it('should expose proofUrl/paymentMethod for a completed AND paid visit', async () => {
      const yesterday = new Date();
      yesterday.setDate(yesterday.getDate() - 1);

      (prisma.reservation.findMany as any).mockResolvedValue([
        {
          id: 'res-done-proof',
          treatment_detail: 'Pijat Bayi Ceria',
          treatment_category: 'BABY',
          booking_date: yesterday,
          status: 'completed',
          purchase_value: 130000,
          purchase_occurred_at: yesterday,
            payment_verified_at: yesterday,
          payment_method: 'TRANSFER',
          proof_url: 'https://cdn.example.com/proof/res-done-proof.jpg',
          customer: {
            name: 'Bunda Tia',
            kelurahan: 'Gayungan',
            kecamatan: 'Gayungan',
            kota: 'Surabaya',
            distance_km: 2.0,
            ongkir: 10000,
            children: [],
            conversations: [{ id: 'conv-done-proof' }],
          },
          children: [],
        },
      ]);

      const completed = await StaffReservationService.getCompletedTasks('staff-1', 'default-tenant');
      expect(completed[0].pricing.paymentStatus).toBe('LUNAS');
      expect(completed[0].pricing.paymentMethod).toBe('TRANSFER');
      expect(completed[0].pricing.proofUrl).toBe('https://cdn.example.com/proof/res-done-proof.jpg');
    });

    it('should treat uppercase COMPLETED without payment as TAGIH_DI_TEMPAT', async () => {
      const yesterday = new Date();
      yesterday.setDate(yesterday.getDate() - 1);

      (prisma.reservation.findMany as any).mockResolvedValue([
        {
          id: 'res-done-upper',
          treatment_detail: 'Pijat Tradisional',
          treatment_category: 'MOMS',
          booking_date: yesterday,
          status: 'COMPLETED',
          purchase_value: 90000,
          purchase_occurred_at: null,
          payment_method: null,
          proof_url: null,
          customer: {
            name: 'Bunda Uli',
            kelurahan: 'Waru',
            kecamatan: 'Waru',
            kota: 'Sidoarjo',
            distance_km: 3.0,
            ongkir: 8000,
            children: [],
            conversations: [{ id: 'conv-done-upper' }],
          },
          children: [],
        },
      ]);

      const completed = await StaffReservationService.getCompletedTasks('staff-1', 'default-tenant');
      expect(completed[0].pricing.paymentStatus).toBe('TAGIH_DI_TEMPAT');
    });

    it('should reject recordPayment when proof is already submitted and awaiting admin verification (Fase 2)', async () => {
      (prisma.reservation.findUnique as any).mockResolvedValue({
        id: 'res-pay-preserve',
        tenant_id: 'default-tenant',
        assigned_staff_id: 'staff-1',
        status: 'completed',
        purchase_value: 100000,
        purchase_occurred_at: null,
        payment_verified_at: null,
        payment_method: 'TRANSFER',
        proof_url: 'https://cdn.example.com/proof/old-proof.jpg',
        customer: { id: 'cust-1', name: 'Bunda Lala', conversations: [{ id: 'conv-pay-1' }] },
      });

      const result = await StaffReservationService.recordPayment({
        reservationId: 'res-pay-preserve',
        staffId: 'staff-1',
        staffName: 'Bidan Yusi F',
        tenantId: 'default-tenant',
        paymentMethod: 'TRANSFER',
        amount: 100000,
      });

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/menunggu verifikasi admin/i);
      expect(prisma.reservation.update).not.toHaveBeenCalled();
    });

    it('should assert conversation ownership based on active task today', async () => {
      (prisma.conversation.findUnique as any).mockResolvedValue({
        customer_id: 'cust-1',
        tenant_id: 'default-tenant',
      });

      // Jadwal 1 jam dari sekarang -> berada dalam jendela akses chat (H-3 jam).
      (prisma.reservation.findMany as any).mockResolvedValue([
        { id: 'res-1', booking_date: new Date(Date.now() + 60 * 60 * 1000), status: 'confirmed', purchase_occurred_at: null, updated_at: new Date() },
      ]);

      const isOwned = await StaffReservationService.assertConversationOwnedByStaffToday('conv-1', 'staff-1', 'default-tenant');
      expect(isOwned).toBe(true);

      (prisma.reservation.findMany as any).mockResolvedValue([]);
      const isNotOwned = await StaffReservationService.assertConversationOwnedByStaffToday('conv-1', 'staff-2', 'default-tenant');
      expect(isNotOwned).toBe(false);
    });

    it('should successfully update customer primary GPS location when precision shift <= 1km', async () => {
      (prisma.reservation.findUnique as any).mockResolvedValue({
        id: 'res-1',
        tenant_id: 'default-tenant',
        assigned_staff_id: 'staff-1',
        customer: {
          id: 'cust-1',
          name: 'Bunda Sarah',
          lat: -7.2500,
          lng: 112.7500,
          distance_km: 2.0,
          preferences: {
            house_photo_url: null,
            landmark: null,
          },
        },
      });

      (prisma.customer.update as any).mockResolvedValue({
        id: 'cust-1',
        lat: -7.2505,
        lng: 112.7505,
        distance_km: 2.1,
      });

      const result = await StaffReservationService.updateCustomerLocation({
        reservationId: 'res-1',
        staffId: 'staff-1',
        staffName: 'Bidan Dewi',
        tenantId: 'default-tenant',
        lat: -7.2505,
        lng: 112.7505,
        landmark: 'Pagar hitam, seberang masjid',
      });

      expect(result.success).toBe(true);
      expect(result.data.customerId).toBe('cust-1');
      expect(result.data.landmark).toBe('Pagar hitam, seberang masjid');
      expect(prisma.customer.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'cust-1' },
          data: expect.objectContaining({
            lat: -7.2505,
            lng: 112.7505,
            preferences: expect.objectContaining({
              landmark: 'Pagar hitam, seberang masjid',
              location_updated_by_staff_id: 'staff-1',
            }),
          }),
        })
      );
    });

    it('should preserve primary coordinates and append revised coords to landmark when shift > 1km', async () => {
      (prisma.reservation.findUnique as any).mockResolvedValue({
        id: 'res-1',
        tenant_id: 'default-tenant',
        assigned_staff_id: 'staff-1',
        customer: {
          id: 'cust-1',
          name: 'Bunda Sarah',
          lat: -7.2500,
          lng: 112.7500,
          distance_km: 2.0,
          preferences: {
            house_photo_url: null,
            landmark: 'Pagar coklat',
          },
        },
      });

      (prisma.customer.update as any).mockResolvedValue({
        id: 'cust-1',
        lat: -7.2500, // Tetap koordinat lama
        lng: 112.7500, // Tetap koordinat lama
        distance_km: 2.0,
      });

      // Koordinat baru bergeser ~2.5km
      const result = await StaffReservationService.updateCustomerLocation({
        reservationId: 'res-1',
        staffId: 'staff-1',
        staffName: 'Bidan Dewi',
        tenantId: 'default-tenant',
        lat: -7.2700,
        lng: 112.7600,
        landmark: 'Pagar coklat',
      });

      expect(result.success).toBe(true);
      expect(result.data.diverged).toBe(true);
      expect(result.data.landmark).toContain('📍 GPS Lapangan: -7.270000, 112.760000');
      expect(prisma.customer.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'cust-1' },
          data: expect.not.objectContaining({
            lat: -7.2700,
            lng: 112.7600,
          }),
        })
      );
    });

    it('should reject coordinates that deviate too far (> 45km from clinic)', async () => {
      (prisma.reservation.findUnique as any).mockResolvedValue({
        id: 'res-1',
        tenant_id: 'default-tenant',
        assigned_staff_id: 'staff-1',
        customer: {
          id: 'cust-1',
          name: 'Bunda Sarah',
          lat: -7.25,
          lng: 112.75,
          distance_km: 5.0,
          preferences: {},
        },
      });

      // Jakarta coordinates (~660km from Surabaya/Sidoarjo clinic)
      const result = await StaffReservationService.updateCustomerLocation({
        reservationId: 'res-1',
        staffId: 'staff-1',
        staffName: 'Bidan Dewi',
        tenantId: 'default-tenant',
        lat: -6.2088,
        lng: 106.8456,
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('melenceng jauh di luar area jangkauan');
    });

    it('should reject coordinates that shift excessively (> 25km from registered customer area)', async () => {
      (prisma.reservation.findUnique as any).mockResolvedValue({
        id: 'res-1',
        tenant_id: 'default-tenant',
        assigned_staff_id: 'staff-1',
        customer: {
          id: 'cust-1',
          name: 'Bunda Sarah',
          lat: -7.3488,
          lng: 112.7516,
          kelurahan: 'Waru',
          distance_km: 2.0,
          preferences: {},
        },
      });

      // Pasuruan / Bangil (~35km away from Waru, shift > 25km)
      const result = await StaffReservationService.updateCustomerLocation({
        reservationId: 'res-1',
        staffId: 'staff-1',
        staffName: 'Bidan Dewi',
        tenantId: 'default-tenant',
        lat: -7.6000,
        lng: 112.8500,
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('melenceng jauh');
    });

    it('should record payment without sending automated WhatsApp receipt chat message', async () => {
      const now = new Date();
      (prisma.reservation.findUnique as any).mockResolvedValue({
        id: 'res-pay-1',
        tenant_id: 'default-tenant',
        assigned_staff_id: 'staff-1',
        status: 'confirmed',
        purchase_value: 105000,
        customer: {
          id: 'cust-1',
          name: 'Bapak Naufal',
          conversations: [{ id: 'conv-pay-1' }],
        },
      });

      (prisma.reservation.update as any).mockResolvedValue({
        id: 'res-pay-1',
        status: 'completed',
        purchase_value: 105000,
        purchase_occurred_at: now,
            payment_verified_at: now,
      });

      const result = await StaffReservationService.recordPayment({
        reservationId: 'res-pay-1',
        staffId: 'staff-1',
        staffName: 'Bidan Yusi F',
        tenantId: 'default-tenant',
        paymentMethod: 'CASH',
        amount: 105000,
      });

      expect(result.success).toBe(true);
      expect(prisma.reservation.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'res-pay-1' },
          data: expect.objectContaining({
            status: 'completed',
            payment_method: 'CASH',
            purchase_value: 105000,
          }),
        })
      );
    });

    // G2: guard payment dipersempit — REVIEW SENT tanpa NEXT tetap memicu retry idempoten
    it('G2a. recordPayment tetap memicu follow-up bila hanya REVIEW SENT tanpa NEXT (retry parsial)', async () => {
      const now = new Date();
      (prisma.reservation.findUnique as any).mockResolvedValue({
        id: 'res-pay-g2a',
        tenant_id: 'default-tenant',
        assigned_staff_id: 'staff-1',
        status: 'confirmed',
        booking_date: now,
        treatment_category: 'MOMS',
        customer_id: 'cust-g2a',
        purchase_value: 105000,
        customer: { id: 'cust-g2a', name: 'Bunda G2a', conversations: [{ id: 'conv-g2a' }] },
      });
      (prisma.reservation.update as any).mockResolvedValue({
        id: 'res-pay-g2a',
        status: 'completed',
        purchase_value: 105000,
        purchase_occurred_at: now,
            payment_verified_at: now,
      });
      // Cek 1 (NEXT) → null; cek 2 (review SENT) → REVIEW SENT (create parsial gagal dulu)
      ((prisma as any).followUp.findFirst as any)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'fu-review-1', type: 'REVIEW_H1_MOMS', status: 'SENT' });
      const { reservationLifecycleService } = await import('../../src/services/reservation-lifecycle.service');
      const completedSpy = vi.spyOn(reservationLifecycleService, 'onReservationCompleted').mockResolvedValue(undefined as any);

      const result = await StaffReservationService.recordPayment({
        reservationId: 'res-pay-g2a',
        staffId: 'staff-1',
        staffName: 'Bidan Yusi F',
        tenantId: 'default-tenant',
        paymentMethod: 'CASH',
        amount: 105000,
      });

      expect(result.success).toBe(true);
      expect(completedSpy).toHaveBeenCalledTimes(1);
      expect(completedSpy).toHaveBeenCalledWith(expect.objectContaining({ reservationId: 'res-pay-g2a' }));
      completedSpy.mockRestore();
    });

    // G2: guard payment dipersempit — NEXT + review SENT lengkap berarti hemat (tidak dipanggil ulang)
    it('G2b. recordPayment tidak memicu ulang bila NEXT + review SENT sudah lengkap (hemat)', async () => {
      const now = new Date();
      (prisma.reservation.findUnique as any).mockResolvedValue({
        id: 'res-pay-g2b',
        tenant_id: 'default-tenant',
        assigned_staff_id: 'staff-1',
        status: 'completed',
        booking_date: now,
        treatment_category: 'MOMS',
        customer_id: 'cust-g2b',
        purchase_value: 105000,
        customer: { id: 'cust-g2b', name: 'Bunda G2b', conversations: [{ id: 'conv-g2b' }] },
      });
      (prisma.reservation.update as any).mockResolvedValue({
        id: 'res-pay-g2b',
        status: 'completed',
        purchase_value: 105000,
        purchase_occurred_at: now,
            payment_verified_at: now,
      });
      // Cek 1 (NEXT) → ada; cek 2 (review SENT) → ada → hemat, hanya Sheets
      ((prisma as any).followUp.findFirst as any)
        .mockResolvedValueOnce({ id: 'fu-next-1', type: 'NEXT_TREATMENT', status: 'QUEUED' })
        .mockResolvedValueOnce({ id: 'fu-review-1', type: 'REVIEW_H1_MOMS', status: 'SENT' });
      const { reservationLifecycleService } = await import('../../src/services/reservation-lifecycle.service');
      const completedSpy = vi.spyOn(reservationLifecycleService, 'onReservationCompleted').mockResolvedValue(undefined as any);

      const result = await StaffReservationService.recordPayment({
        reservationId: 'res-pay-g2b',
        staffId: 'staff-1',
        staffName: 'Bidan Yusi F',
        tenantId: 'default-tenant',
        paymentMethod: 'CASH',
        amount: 105000,
      });

      expect(result.success).toBe(true);
      expect(completedSpy).not.toHaveBeenCalled();
      completedSpy.mockRestore();
    });
  });
});

