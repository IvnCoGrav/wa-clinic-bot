import { describe, it, expect, vi } from 'vitest';
import {
  resolveContactPolicy,
  isInternalStaffContact,
  checkCustomerBypass,
} from '../../src/utils/customer-bypass';
import { hasInboundBypassFlag } from '../../src/services/ingress/inbound-guard.service';
import { customerService } from '../../src/services/customer.service';

import { tryCaptureReservationFormFromRaw } from '../../src/services/reservation-lifecycle.service';
import { matchAdClickAndFireContact } from '../../src/services/ad-attribution.service';
import { maybeFirePurchaseEvent } from '../../src/services/purchase-detection.service';

describe('ContactPolicy & Internal Staff Guard [AG]', () => {
  it('mengklasifikasikan kontak staf internal dan mematikan seluruh fitur pasien kecuali LiveChat', () => {
    const policy = resolveContactPolicy({
      id: 'c-staff',
      phone: '628123456789',
      is_internal_staff: true,
      status: 'active',
    });

    expect(policy.contactClass).toBe('INTERNAL_STAFF');
    expect(policy.allowLiveChat).toBe(true);
    expect(policy.allowAiBot).toBe(false);
    expect(policy.allowAutoReservation).toBe(false);
    expect(policy.allowLocationTracking).toBe(false);
    expect(policy.allowPaymentProofVision).toBe(false);
    expect(policy.allowAdAttributionAndCapi).toBe(false);
    expect(policy.allowFollowUpAndMql).toBe(false);
    expect(policy.allowGoogleContactsSync).toBe(false);
    expect(policy.allowPatientAnalyticsAndExport).toBe(false);
    expect(isInternalStaffContact({ is_internal_staff: true })).toBe(true);
  });

  it('mengaktifkan seluruh fitur untuk pasien riil', () => {
    const policy = resolveContactPolicy({
      id: 'c-patient',
      phone: '628987654321',
      is_internal_staff: false,
      is_sandbox_test: false,
      status: 'active',
    });

    expect(policy.contactClass).toBe('PATIENT');
    expect(policy.allowLiveChat).toBe(true);
    expect(policy.allowAiBot).toBe(true);
    expect(policy.allowAutoReservation).toBe(true);
    expect(policy.allowLocationTracking).toBe(true);
    expect(policy.allowPaymentProofVision).toBe(true);
    expect(policy.allowAdAttributionAndCapi).toBe(true);
    expect(policy.allowFollowUpAndMql).toBe(true);
    expect(policy.allowGoogleContactsSync).toBe(true);
    expect(policy.allowPatientAnalyticsAndExport).toBe(true);
  });

  it('hasInboundBypassFlag dan checkCustomerBypass mengenali is_internal_staff', async () => {
    expect(hasInboundBypassFlag({ is_internal_staff: true })).toBe(true);
    expect(hasInboundBypassFlag({ is_internal_staff: false })).toBe(false);

    const phone = '628111222333';
    customerService.getMemoryCustomers().set(phone, {
      id: 'mem-staff-1',
      phone,
      is_internal_staff: true,
    });
    await expect(checkCustomerBypass({ phone, tenantId: 'default-tenant' })).resolves.toBe(true);
    customerService.getMemoryCustomers().delete(phone);
  });

  it('isStaffPhoneInTenant fail-closed (true) saat DB offline (keputusan owner GC, S1 2026-12-22)', async () => {
    // DB mock (tests/setup.ts) menolak -> fail-closed: anggap staf agar aksi pasien
    // transaksional terblokir. Trade-off: saat DB error nomor pasien juga bisa
    // terblokir karena tak bisa dibedakan; getOrCreateCustomer opt-out eksplisit
    // agar tidak meracuni record customer.
    await expect(
      customerService.isStaffPhoneInTenant('6281234567890', 'default-tenant')
    ).resolves.toBe(true);
  });

  it('DB error + nomor staf -> resolveContactPolicy menolak aksi pasien', async () => {
    // Simulasi rantai fail-closed: DB error => isStaffPhoneInTenant true => customer
    // diklasifikasikan staf internal => resolveContactPolicy memblokir aksi pasien.
    const dbErrorAsStaff = await customerService.isStaffPhoneInTenant('628999000111', 'default-tenant');
    expect(dbErrorAsStaff).toBe(true);
    const policy = resolveContactPolicy({
      id: 'staff-from-db-error',
      phone: '628999000111',
      is_internal_staff: dbErrorAsStaff,
      status: 'active',
    });
    expect(policy.contactClass).toBe('INTERNAL_STAFF');
    expect(policy.allowAutoReservation).toBe(false);
    expect(policy.allowFollowUpAndMql).toBe(false);
    expect(policy.allowAdAttributionAndCapi).toBe(false);
    expect(policy.allowGoogleContactsSync).toBe(false);
    expect(policy.allowPatientAnalyticsAndExport).toBe(false);
    expect(policy.allowAiBot).toBe(false);
  });

  it('getOrCreateCustomer menandai is_internal_staff=true saat nomor cocok dengan staf aktif', async () => {
    const spy = vi.spyOn(customerService, 'isStaffPhoneInTenant').mockResolvedValueOnce(true);
    const phone = '6281999888777';
    const cust = await customerService.getOrCreateCustomer(phone, 'Bidan Sari', 'default-tenant');
    expect(cust.is_internal_staff).toBe(true);
    spy.mockRestore();
    customerService.getMemoryCustomers().delete(phone);
  });

  it('mematikan auto-reservasi, ad attribution, dan purchase detection untuk staf internal', async () => {
    const staffCustomer = {
      id: 'staff-cust-1',
      phone: '628123456789',
      is_internal_staff: true,
    };

    const captureRes = await tryCaptureReservationFormFromRaw({
      tenantId: 'default-tenant',
      customerId: staffCustomer.id,
      chatId: `${staffCustomer.phone}@c.us`,
      raw: 'Nama: Budi\nTreatment: Baby Spa\nTanggal: Besok jam 10:00',
      history: [],
      source: 'WEBHOOK_HUMAN_EXPLICIT_CAPTURE',
      customer: staffCustomer,
    });
    expect(captureRes.captured).toBe(false);

    const attrRes = await matchAdClickAndFireContact({
      bodyText: 'Halo [IG-PROMO]',
      isNewCustomerRecord: false,
      customer: staffCustomer,
      tenantId: 'default-tenant',
    });
    expect(attrRes.matched).toBe(false);

    const purchaseRes = await maybeFirePurchaseEvent({
      customer: staffCustomer,
      conversation: { id: 'conv-1' },
      text: 'Payment 250000',
      tenantId: 'default-tenant',
    });
    expect(purchaseRes).toBe(false);
  });
});
