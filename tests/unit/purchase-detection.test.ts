import { describe, it, expect, vi, beforeEach } from 'vitest';
import { extractRupiahAmount, maybeFirePurchaseEvent } from '../../src/services/purchase-detection.service';
import * as capi from '../../src/services/capi.service';
import { prisma } from '../../src/db/client';

describe('purchase-detection.service', () => {
  describe('extractRupiahAmount', () => {
    it('mengambil nominal dari "Payment 250000"', () => {
      expect(extractRupiahAmount('Payment 250000')).toBe(250000);
    });
    it('mengambil nominal dari "Payment : Rp 150.000"', () => {
      expect(extractRupiahAmount('Payment : Rp 150.000')).toBe(150000);
    });
    it('mengambil nominal dari "payment Rp250000 bunda"', () => {
      expect(extractRupiahAmount('payment Rp250000 bunda')).toBe(250000);
    });
    it('mengambil nilai terbesar dari "Payment 250000 dan Rp 350000"', () => {
      expect(extractRupiahAmount('Payment 250000 dan Rp 350000')).toBe(350000);
    });
    it('mengambil ribu dari "payment 50 rb"', () => {
      expect(extractRupiahAmount('payment 50 rb')).toBe(50000);
    });
    it('tidak mengenal nilai absurd (terlalu kecil)', () => {
      expect(extractRupiahAmount('Payment 100')).toBeUndefined();
    });
    it('returns undefined tanpa nominal', () => {
      expect(extractRupiahAmount('Payment sudah ya')).toBeUndefined();
    });
  });

  describe('maybeFirePurchaseEvent', () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    const baseCustomer = { id: 'c1', phone: '628123', adClick: undefined };

    const mockTenantAutoSend = (autoSend: boolean) => {
      vi.mocked(prisma.tenant.findUnique).mockResolvedValue({ auto_send_purchase_capi: autoSend } as any);
    };

    it('tidak fire event jika pesan tanpa keyword format_purchase', async () => {
      const fired = await maybeFirePurchaseEvent({
        customer: baseCustomer,
        conversation: {},
        text: 'sudah bayar 250000 ya bund',
        tenantId: 'default-tenant',
      });
      expect(fired).toBe(false);
    });

    it('Queue-First: pesan Payment SELALU ditahan pending, TIDAK pernah kirim CAPI langsung', async () => {
      mockTenantAutoSend(true); // flag tenant diabaikan (deprecated) — bahkan true tetap antre
      vi.mocked(prisma.reservation.findFirst).mockResolvedValue({
        id: 'r1',
        customer_id: 'c1',
        tenant_id: 'default-tenant',
        status: 'pending',
        treatment_detail: 'Pijat Bayi',
        treatment_category: 'BABY',
        purchase_event_sent_at: null,
        purchase_occurred_at: null,
        purchase_review_status: 'not_applicable',
        customer: { id: 'c1', adClick: { trackingCode: 'TC1' } },
      } as any);
      vi.mocked(prisma.reservation.update).mockResolvedValue({} as any);

      const sendSpy = vi
        .spyOn(capi.capiService, 'sendCapiEvent')
        .mockResolvedValue({ success: true, status: 200 } as any);

      const fired = await maybeFirePurchaseEvent({
        customer: baseCustomer,
        conversation: {},
        text: 'Payment 250000',
        tenantId: 'default-tenant',
      });

      expect(fired).toBe(true);
      // Anti-bypass: TIDAK ada kiriman langsung walau Meta sehat — semua via antrean approve-purchase.
      expect(sendSpy).not.toHaveBeenCalled();
      expect(prisma.reservation.update).toHaveBeenCalledWith({
        where: { id: 'r1' },
        data: {
          purchase_review_status: 'pending',
          purchase_value: 250000,
        },
      });
      const updateArg = vi.mocked(prisma.reservation.update).mock.calls[0][0] as any;
      expect(updateArg.data.purchase_occurred_at).toBeUndefined();
      expect(updateArg.data.payment_verified_at).toBeUndefined();
    });

    it('FIX 173i-c: Meta GAGAL → status TETAP pending (bukan approved/sent palsu)', async () => {
      mockTenantAutoSend(true);
      vi.mocked(prisma.reservation.findFirst).mockResolvedValue({
        id: 'r1-fail',
        customer_id: 'c1',
        tenant_id: 'default-tenant',
        status: 'pending',
        treatment_detail: 'Pijat Bayi',
        treatment_category: 'BABY',
        purchase_event_sent_at: null,
        purchase_occurred_at: null,
        purchase_review_status: 'not_applicable',
        customer: { id: 'c1', adClick: { trackingCode: 'TC1' } },
      } as any);
      vi.mocked(prisma.reservation.update).mockResolvedValue({} as any);

      vi.spyOn(capi.capiService, 'sendCapiEvent').mockResolvedValue({ success: false, message: 'Meta 500' } as any);

      const fired = await maybeFirePurchaseEvent({
        customer: baseCustomer,
        conversation: {},
        text: 'Payment 250000',
        tenantId: 'default-tenant',
      });

      expect(fired).toBe(true);
      const updateArg = vi.mocked(prisma.reservation.update).mock.calls[0][0] as any;
      expect(updateArg.data.purchase_review_status).toBe('pending');
      expect(updateArg.data.purchase_event_sent_at).toBeUndefined();
    });

    it('TIDAK fire CAPI & set pending saat moderasi manual aktif (default false)', async () => {
      mockTenantAutoSend(false);
      vi.mocked(prisma.reservation.findFirst).mockResolvedValue({
        id: 'r2',
        customer_id: 'c1',
        tenant_id: 'default-tenant',
        status: 'pending',
        treatment_detail: 'Pijat Bayi',
        treatment_category: 'BABY',
        purchase_event_sent_at: null,
        purchase_occurred_at: null,
        purchase_review_status: 'not_applicable',
        customer: { id: 'c1', adClick: { trackingCode: 'TC1' } },
      } as any);
      vi.mocked(prisma.reservation.update).mockResolvedValue({} as any);

      const fireSpy = vi.spyOn(capi, 'fireCapiEvent').mockImplementation(() => {});

      const fired = await maybeFirePurchaseEvent({
        customer: baseCustomer,
        conversation: {},
        text: 'Payment 250000',
        tenantId: 'default-tenant',
      });

      expect(fired).toBe(true);
      expect(fireSpy).not.toHaveBeenCalled();
      expect(prisma.reservation.update).toHaveBeenCalledWith({
        where: { id: 'r2' },
        data: {
          purchase_review_status: 'pending',
          purchase_value: 250000,
        },
      });
      const updateArg2 = vi.mocked(prisma.reservation.update).mock.calls[0][0] as any;
      expect(updateArg2.data.purchase_occurred_at).toBeUndefined();
    });

    it('skip re-queue jika reservasi sudah ditahan pending review (tanpa bergantung purchase_occurred_at)', async () => {
      mockTenantAutoSend(true);
      vi.mocked(prisma.reservation.findFirst).mockResolvedValue({
        id: 'r3',
        customer_id: 'c1',
        tenant_id: 'default-tenant',
        status: 'pending',
        treatment_detail: 'Pijat Bayi',
        treatment_category: 'BABY',
        purchase_event_sent_at: null,
        purchase_occurred_at: new Date(),
        purchase_review_status: 'pending',
        purchase_value: 250000,
        customer: { id: 'c1', adClick: { trackingCode: 'TC1' } },
      } as any);

      const fireSpy = vi.spyOn(capi, 'fireCapiEvent').mockImplementation(() => {});

      const fired = await maybeFirePurchaseEvent({
        customer: baseCustomer,
        conversation: {},
        text: 'Payment 250000',
        tenantId: 'default-tenant',
      });

      expect(fired).toBe(false);
      expect(fireSpy).not.toHaveBeenCalled();
      expect(prisma.reservation.update).not.toHaveBeenCalled();
    });

    it('tidak fire jika keyword ada tapi tanpa nominal (anti false-positive)', async () => {
      const fired = await maybeFirePurchaseEvent({
        customer: baseCustomer,
        conversation: {},
        text: 'Payment ya bunda',
        tenantId: 'default-tenant',
      });
      expect(fired).toBe(false);
      expect(prisma.reservation.update).not.toHaveBeenCalled();
    });

    it('RE-DESAIN: mencocokkan reservasi berdasarkan booking_date dari teks (bukan created_at terakhir)', async () => {
      mockTenantAutoSend(false);
      const dated = new Date('2026-09-09T02:30:00.000Z'); // 09:30 WIB
      vi.mocked(prisma.reservation.findMany).mockResolvedValue([
        {
          id: 'r_dated',
          customer_id: 'c1',
          tenant_id: 'default-tenant',
          status: 'pending',
          treatment_detail: 'Pijat Bayi Ceria',
          treatment_category: 'BABY',
          booking_date: dated,
          purchase_value: null,
          purchase_event_sent_at: null,
          purchase_occurred_at: null,
          purchase_review_status: 'not_applicable',
          customer: { id: 'c1', adClick: null },
        } as any,
      ]);
      // Fallback (created_at desc) menunjuk reservasi yang SALAH — tidak boleh dipakai bila tanggal cocok.
      vi.mocked(prisma.reservation.findFirst).mockResolvedValue({
        id: 'r_wrong',
        customer_id: 'c1',
        tenant_id: 'default-tenant',
        status: 'pending',
        treatment_detail: 'Lain',
        purchase_value: null,
        purchase_event_sent_at: null,
        purchase_occurred_at: null,
        purchase_review_status: 'not_applicable',
        customer: { id: 'c1', adClick: null },
      } as any);
      vi.mocked(prisma.reservation.update).mockResolvedValue({} as any);

      const fired = await maybeFirePurchaseEvent({
        customer: baseCustomer,
        conversation: {},
        text: 'Hari dan tanggal : Rabu, 9 september 2026 jam 09.30\nNama Bunda: Bella\nAlamat : Jl. Mawar 1\nKec : Sidoarjo\nTreatment : Pijat Bayi Ceria\nPayment : Total = 160.000',
        tenantId: 'default-tenant',
      });

      expect(fired).toBe(true);
      expect(prisma.reservation.update).toHaveBeenCalledWith({
        where: { id: 'r_dated' },
        data: expect.objectContaining({ purchase_value: 160000 }),
      });
    });

    it('RE-DESAIN: downside guard — nilai parser korup (46rb) tidak menimpa purchase_value resmi (160rb)', async () => {
      mockTenantAutoSend(true);
      vi.mocked(prisma.reservation.findFirst).mockResolvedValue({
        id: 'r_official',
        customer_id: 'c1',
        tenant_id: 'default-tenant',
        status: 'confirmed',
        treatment_detail: 'Pijat Bayi Ceria + Pijat Kids Ceria',
        treatment_category: 'BABY',
        purchase_event_sent_at: null,
        purchase_occurred_at: null,
        purchase_review_status: 'not_applicable',
        purchase_value: 160000,
        customer: { id: 'c1', adClick: null },
      } as any);
      vi.mocked(prisma.reservation.update).mockResolvedValue({} as any);
      const sendSpy = vi
        .spyOn(capi.capiService, 'sendCapiEvent')
        .mockResolvedValue({ success: true, status: 200 } as any);

      const fired = await maybeFirePurchaseEvent({
        customer: baseCustomer,
        conversation: {},
        text: 'Payment 46000',
        tenantId: 'default-tenant',
      });

      expect(fired).toBe(true);
      // Nilai resmi dipertahankan, bukan 46000. Queue-First: tetap pending tanpa kirim langsung.
      expect(prisma.reservation.update).toHaveBeenCalledWith({
        where: { id: 'r_official' },
        data: expect.objectContaining({ purchase_value: 160000 }),
      });
      expect(sendSpy).not.toHaveBeenCalled();
    });

    it('mendukung ekstraksi nominal murni dari financial equation (Total = 70rb + ongkir 15rb = 85rb)', async () => {
      mockTenantAutoSend(false);
      vi.mocked(prisma.reservation.findFirst).mockResolvedValue({
        id: 'r_eq',
        customer_id: 'c1',
        tenant_id: 'default-tenant',
        status: 'pending',
        treatment_detail: 'Pijat Bayi',
        treatment_category: 'BABY',
        purchase_event_sent_at: null,
        purchase_occurred_at: null,
        purchase_review_status: 'not_applicable',
        customer: { id: 'c1', adClick: { trackingCode: 'TC1' } },
      } as any);
      vi.mocked(prisma.reservation.update).mockResolvedValue({} as any);

      const fired = await maybeFirePurchaseEvent({
        customer: baseCustomer,
        conversation: {},
        text: 'Payment\nTotal = 70.000 + ongkir 15.000 = 85.000',
        tenantId: 'default-tenant',
      });

      expect(fired).toBe(true);
      expect(prisma.reservation.update).toHaveBeenCalledWith({
        where: { id: 'r_eq' },
        data: {
          purchase_review_status: 'pending',
          purchase_value: 70000,
        },
      });
      const updateArgEq = vi.mocked(prisma.reservation.update).mock.calls[0][0] as any;
      expect(updateArgEq.data.purchase_occurred_at).toBeUndefined();
      expect(updateArgEq.data.payment_verified_at).toBeUndefined();
    });


    it('variasi parafrase chat payment tidak menulis kolom kasir (purchase_occurred_at/payment_verified_at)', async () => {
      const cases = [
        { text: 'Payment 250000', expected: 250000 },
        { text: 'payment Rp 150.000', expected: 150000 },
        { text: 'PAYMENT 50 rb', expected: 50000 },
        { text: 'Payment\nTotal = 70.000 + ongkir 15.000 = 85.000', expected: 70000 },
      ];

      for (let i = 0; i < cases.length; i++) {
        vi.clearAllMocks();
        mockTenantAutoSend(false);
        vi.mocked(prisma.reservation.findFirst).mockResolvedValue({
          id: 'r_para_' + i,
          customer_id: 'c1',
          tenant_id: 'default-tenant',
          status: 'pending',
          treatment_detail: 'Pijat Bayi',
          treatment_category: 'BABY',
          purchase_event_sent_at: null,
          purchase_occurred_at: null,
          purchase_review_status: 'not_applicable',
          customer: { id: 'c1', adClick: null },
        } as any);
        vi.mocked(prisma.reservation.update).mockResolvedValue({} as any);

        const fired = await maybeFirePurchaseEvent({
          customer: baseCustomer,
          conversation: {},
          text: cases[i].text,
          tenantId: 'default-tenant',
        });

        expect(fired).toBe(true);
        const updateArg = vi.mocked(prisma.reservation.update).mock.calls[0][0] as any;
        expect(updateArg.data.purchase_review_status).toBe('pending');
        expect(updateArg.data.purchase_value).toBe(cases[i].expected);
        expect(updateArg.data.purchase_occurred_at).toBeUndefined();
        expect(updateArg.data.payment_verified_at).toBeUndefined();
      }
    });
    it('tidak menimpa status approved jika purchase_event_sent_at sudah lebih dari 7 hari', async () => {
      mockTenantAutoSend(false);
      const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
      vi.mocked(prisma.reservation.findFirst).mockResolvedValue({
        id: 'r_old_approved',
        customer_id: 'c1',
        tenant_id: 'default-tenant',
        status: 'confirmed',
        treatment_detail: 'Pijat Bayi',
        treatment_category: 'BABY',
        purchase_event_sent_at: eightDaysAgo,
        purchase_occurred_at: eightDaysAgo,
        purchase_review_status: 'approved',
        customer: { id: 'c1', adClick: null },
      } as any);
      const updateSpy = vi.mocked(prisma.reservation.update);

      const fired = await maybeFirePurchaseEvent({
        customer: baseCustomer,
        conversation: {},
        text: 'Payment 250000',
        tenantId: 'default-tenant',
      });

      expect(fired).toBe(false);
      expect(updateSpy).not.toHaveBeenCalled();
    });
  });

  describe('resolveTreatmentValue — Alias & Multi-Service Compounding', () => {
    it('mampu mencocokkan alias bahasa Indonesia (Pijat Hamil, Terapi Bapil, Laktasi, dsb)', async () => {
      const vHamil = await capi.resolveTreatmentValue('Pijat Hamil');
      const vTerapi = await capi.resolveTreatmentValue('Pijat Terapi');
      const vBapil = await capi.resolveTreatmentValue('Pijat Bapil');
      const vBreast = await capi.resolveTreatmentValue('Breast Massage');
      const vOksi = await capi.resolveTreatmentValue('Pijat Oksitosin');
      const vCukur = await capi.resolveTreatmentValue('Cukur Bayi');
      expect(vHamil).toBeDefined(); expect(vHamil).toBeGreaterThan(0);
      expect(vTerapi).toBeDefined(); expect(vTerapi).toBeGreaterThan(0);
      expect(vBapil).toBeDefined(); expect(vBapil).toBeGreaterThan(0);
      expect(vBreast).toBeDefined(); expect(vBreast).toBeGreaterThan(0);
      expect(vOksi).toBeDefined(); expect(vOksi).toBeGreaterThan(0);
      expect(vCukur).toBeDefined(); expect(vCukur).toBeGreaterThan(0);
      // Pastikan alias hamil/bapil tidak undefined
      expect(await capi.resolveTreatmentValue('Moms: Pijat Hamil')).toBe(vHamil);
      expect(await capi.resolveTreatmentValue('Pijat Batuk Pilek')).toBe(vBapil);
      expect(await capi.resolveTreatmentValue('Pijat Kids Ceria')).toBeDefined();
    });

    it('mampu menjumlahkan multi-treatment dengan add-on (compounding)', async () => {
      const v1 = await capi.resolveTreatmentValue('Baby: Pijat Bayi Ceria + Sinar Moksa');
      const v2 = await capi.resolveTreatmentValue('Baby: Pijat Bayi Pulih Ceria + Terapi Uap Nebulizer');
      const v3 = await capi.resolveTreatmentValue('Baby: Pijat Bayi Ceria | Moms: Prenatal Massage');
      expect(v1).toBeDefined(); expect(v1).toBeGreaterThan(0);
      expect(v2).toBeDefined(); expect(v2).toBeGreaterThan(0);
      expect(v3).toBeDefined(); expect(v3).toBeGreaterThan(0);
    });

    it('mampu mencocokkan paket bundle kombinasi', async () => {
      const v1 = await capi.resolveTreatmentValue('Cukur + Pijat Terapi');
      const v2 = await capi.resolveTreatmentValue('Paket Selapan');
      const v3 = await capi.resolveTreatmentValue('Moms: Breast + Oksitosin');
      const v4 = await capi.resolveTreatmentValue('Paket Pra Kelahiran Lengkap');
      expect(v1).toBeDefined(); expect(v1).toBeGreaterThan(0);
      expect(v2).toBeDefined(); expect(v2).toBeGreaterThan(0);
      expect(v3).toBeDefined(); expect(v3).toBeGreaterThan(0);
      expect(v4).toBeDefined(); expect(v4).toBeGreaterThan(0);
      // Pastikan bundle lebih mahal dari single cukur saja
      expect(v1! >= 80000).toBe(true);
    });

    it('fallback ke default kategori untuk nama layanan generik', async () => {
      const v1 = await capi.resolveTreatmentValue('Baby: Pijat / Treatment Homecare');
      const v2 = await capi.resolveTreatmentValue('Baby: Pijat Bayi');
      const v3 = await capi.resolveTreatmentValue('Moms: Treatment Homecare');
      expect(v1).toBeDefined(); expect(v1).toBeGreaterThan(0);
      expect(v2).toBeDefined(); expect(v2).toBeGreaterThan(0);
      expect(v3).toBeDefined(); expect(v3).toBeGreaterThan(0);
    });
  });
});