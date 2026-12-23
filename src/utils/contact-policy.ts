/**
 * Pure contact-policy module (no DB, no service imports).
 * Dipisah dari customer-bypass.ts agar import resolveContactPolicy tidak
 * menarik siklus dependency service <-> customer-bypass.
 */

export type ContactClass =
  | 'PATIENT'
  | 'INTERNAL_STAFF'
  | 'SANDBOX_QA'
  | 'ADMIN_BYPASS'
  | 'BLOCKED';

export interface ContactCapabilities {
  contactClass: ContactClass;
  allowLiveChat: boolean;
  allowAiBot: boolean;
  allowAutoReservation: boolean;
  allowLocationTracking: boolean;
  allowPaymentProofVision: boolean;
  allowAdAttributionAndCapi: boolean;
  allowFollowUpAndMql: boolean;
  allowGoogleContactsSync: boolean;
  allowPatientAnalyticsAndExport: boolean;
}

export function isBypassLabelName(labelName: string): boolean {
  if (!labelName) return false;
  const clean = labelName.toLowerCase().replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return false;
  if (clean === 'skip' || clean.startsWith('skip ') || clean.endsWith(' skip')) return true;
  if (clean === 'admin' || clean === 'admin cs' || clean === 'cs admin' || (clean.includes('admin') && clean.includes('cs'))) return true;
  return false;
}

export function hasBypassLabel(customerOrLabels: any): boolean {
  if (!customerOrLabels) return false;
  if (Array.isArray(customerOrLabels)) {
    return customerOrLabels.some((item) => {
      const name = typeof item === 'string' ? item : item?.label?.name || item?.name;
      return typeof name === 'string' && isBypassLabelName(name);
    });
  }
  if (customerOrLabels.is_admin_labeled === true) return true;
  if (Array.isArray(customerOrLabels.labels)) {
    return customerOrLabels.labels.some((item: any) => {
      const name = typeof item === 'string' ? item : item?.label?.name || item?.name;
      return typeof name === 'string' && isBypassLabelName(name);
    });
  }
  return false;
}

/** Cek apakah objek customer berstatus staf internal (koordinasi CS/Bidan). */
export function isInternalStaffContact(customer: any): boolean {
  return Boolean(customer?.is_internal_staff);
}

/**
 * Single Source of Truth kapabilitas kontak: memisahkan pasien riil dari
 * staf internal, sandbox QA, admin bypass, dan kontak terblokir.
 */
export function resolveContactPolicy(customer: any): ContactCapabilities {
  if (customer?.status === 'blocked') {
    return {
      contactClass: 'BLOCKED',
      allowLiveChat: true,
      allowAiBot: false,
      allowAutoReservation: false,
      allowLocationTracking: false,
      allowPaymentProofVision: false,
      allowAdAttributionAndCapi: false,
      allowFollowUpAndMql: false,
      allowGoogleContactsSync: false,
      allowPatientAnalyticsAndExport: false,
    };
  }
  if (isInternalStaffContact(customer)) {
    return {
      contactClass: 'INTERNAL_STAFF',
      allowLiveChat: true,
      allowAiBot: false,
      allowAutoReservation: false,
      allowLocationTracking: false,
      allowPaymentProofVision: false,
      allowAdAttributionAndCapi: false,
      allowFollowUpAndMql: false,
      allowGoogleContactsSync: false,
      allowPatientAnalyticsAndExport: false,
    };
  }
  if (customer?.is_sandbox_test) {
    return {
      contactClass: 'SANDBOX_QA',
      allowLiveChat: true,
      allowAiBot: true,
      allowAutoReservation: true,
      allowLocationTracking: true,
      allowPaymentProofVision: true,
      // Atribusi/linking klik iklan diizinkan agar alur QA end-to-end bisa diuji;
      // pengiriman CAPI aktual ke Meta tetap diblokir defense-in-depth di
      // capi.service.ts (isDummyOrTestContact / is_sandbox_test) + guard bypass.
      allowAdAttributionAndCapi: true,
      allowFollowUpAndMql: false,
      allowGoogleContactsSync: false,
      allowPatientAnalyticsAndExport: false,
    };
  }
  if (hasBypassLabel(customer)) {
    return {
      contactClass: 'ADMIN_BYPASS',
      allowLiveChat: true,
      allowAiBot: false,
      allowAutoReservation: true,
      allowLocationTracking: true,
      allowPaymentProofVision: true,
      allowAdAttributionAndCapi: false,
      allowFollowUpAndMql: false,
      allowGoogleContactsSync: true,
      allowPatientAnalyticsAndExport: true,
    };
  }
  return {
    contactClass: 'PATIENT',
    allowLiveChat: true,
    allowAiBot: true,
    allowAutoReservation: true,
    allowLocationTracking: true,
    allowPaymentProofVision: true,
    allowAdAttributionAndCapi: true,
    allowFollowUpAndMql: true,
    allowGoogleContactsSync: true,
    allowPatientAnalyticsAndExport: true,
  };
}
