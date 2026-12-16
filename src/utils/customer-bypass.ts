import { prisma } from '../db/client';
import { logBestEffortError } from './safe-catch';

/**
 * Daftar nama label bawaan sistem yang esensial untuk operasi bot dan klinis.
 */
export const SYSTEM_LABEL_NAMES = new Set<string>([
  'hold',
  'admin (cs)',
  'admin cs',
  'skip',
  'pending payment',
  'repeat order',
  'new customer',
  'medical emergency',
  'unresolved faq',
  'mql (hot lead)',
]);

/**
 * Memeriksa apakah suatu nama label merupakan label bawaan sistem yang dilindungi dari penghapusan.
 */
export function isSystemLabelName(name: string): boolean {
  if (!name) return false;
  const clean = name.toLowerCase().trim();
  if (SYSTEM_LABEL_NAMES.has(clean)) return true;
  // Format variasi seperti "Admin CS" vs "Admin (CS)"
  const normalized = clean.replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
  return (
    normalized === 'admin cs' ||
    normalized === 'admin' ||
    normalized === 'hold' ||
    normalized === 'skip' ||
    normalized === 'mql hot lead' ||
    normalized === 'pending payment' ||
    normalized === 'repeat order' ||
    normalized === 'new customer' ||
    normalized === 'medical emergency' ||
    normalized === 'unresolved faq'
  );
}

/**
 * Memeriksa apakah nama label merupakan label bypass non-customer (Skip atau Admin CS).
 * Kontak dengan label ini mem-bypass seluruh mekanisme bot:
 * - Tidak ada auto-reply bot / AI pipeline
 * - Tidak ada antrian follow-up otomatis (dan follow-up aktif dibatalkan)
 * - Tidak ada event Meta Pixel / CAPI yang dikirimkan
 * - Tidak ada penghitungan / evaluasi MQL
 */
export function isBypassLabelName(labelName: string): boolean {
  if (!labelName) return false;
  const clean = labelName.toLowerCase().replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return false;

  // Match "skip" (kata mandiri atau awalan/akhiran)
  if (clean === 'skip' || clean.startsWith('skip ') || clean.endsWith(' skip')) {
    return true;
  }

  // Match "admin cs", "admin (cs)", "admin-cs", "admin_cs", atau kata "admin"
  if (clean === 'admin' || clean === 'admin cs' || clean === 'cs admin' || (clean.includes('admin') && clean.includes('cs'))) {
    return true;
  }

  return false;
}

/**
 * Nilai `name` label bypass untuk query Prisma `in` — single source, dipakai
 * worker & reschedule agar tidak menyebar hardcode array di banyak file.
 */
export const BYPASS_LABEL_PRISMA_IN: readonly string[] = [
  'Skip',
  'skip',
  'SKIP',
  'Admin (CS)',
  'admin (cs)',
  'Admin CS',
  'admin cs',
  'Admin',
  'admin',
] as const;

/**
 * Filter Prisma `customer` untuk MENGECUALIKAN kontak bypass/admin/sandbox/blocked.
 * Central seam — dipakai `processDueFollowUps` & `rescheduleOverdueFollowUps`
 * agar daftar hardcode tidak duplikasi (Anti-Spaghetti).
 */
export function buildNonBypassCustomerWhere(): Record<string, unknown> {
  return {
    status: { not: 'blocked' },
    deleted_at: null,
    is_internal_staff: false,
    is_sandbox_test: false,
    is_admin_labeled: false,
    labels: {
      none: {
        label: {
          name: { in: [...BYPASS_LABEL_PRISMA_IN] as unknown as string[] },
        },
      },
    },
  };
}

/**
 * Memeriksa apakah objek customer in-memory memiliki label bypass.
 * Mendukung berbagai format customer Prisma atau DTO:
 * - customer.is_admin_labeled === true
 * - customer.labels: array of CustomerLabel ({ label: { name: string } }) atau Label ({ name: string }) atau string[]
 */
export function hasBypassLabel(customerOrLabels: any): boolean {
  if (!customerOrLabels) return false;

  // Jika input berupa array label langsung
  if (Array.isArray(customerOrLabels)) {
    return customerOrLabels.some((item) => {
      const name = typeof item === 'string' ? item : item?.label?.name || item?.name;
      return typeof name === 'string' && isBypassLabelName(name);
    });
  }

  // Jika input berupa objek customer
  if (customerOrLabels.is_admin_labeled === true) {
    return true;
  }

  if (Array.isArray(customerOrLabels.labels)) {
    return customerOrLabels.labels.some((item: any) => {
      const name = typeof item === 'string' ? item : item?.label?.name || item?.name;
      return typeof name === 'string' && isBypassLabelName(name);
    });
  }

  return false;
}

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
      allowAdAttributionAndCapi: false,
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

/**
 * Pengecekan asinkron apakah customer memiliki label bypass di database / memory fallback.
 * Digunakan pada titik-titik krusial (misal CAPI, pembuatan follow-up, webhook) jika
 * objek customer belum memuat relasi labels secara lengkap.
 */
export async function checkCustomerBypass(params: {
  customerId?: string;
  phone?: string;
  tenantId?: string;
}): Promise<boolean> {
  const { customerId, phone, tenantId = 'default-tenant' } = params;
  if (!customerId && !phone) return false;

  // 1. Cek database via Prisma
  try {
    const customer = await prisma.customer.findFirst({
      where: {
        ...(customerId ? { id: customerId } : {}),
        ...(phone ? { phone } : {}),
        tenant_id: tenantId,
      },
      select: {
        id: true,
        phone: true,
        is_admin_labeled: true,
        is_internal_staff: true,
        labels: {
          select: {
            label: {
              select: { name: true },
            },
          },
        },
      },
    });

    if (customer) {
      if (customer.is_internal_staff === true) return true;
      if (customer.is_admin_labeled === true) return true;
      if (Array.isArray(customer.labels)) {
        return customer.labels.some((cl: any) => isBypassLabelName(cl.label?.name));
      }
      return false;
    }
  } catch (err: any) {
    logBestEffortError('customer_bypass.customer_findFirst', err);
  }

  // 2. Memory fallback (DB offline / mock testing)
  if (phone) {
    try {
      const { customerService } = await import('../services/customer.service');
      const memCust = customerService.getMemoryCustomers()?.get(phone);
      if (memCust?.is_internal_staff === true || memCust?.is_admin_labeled === true || hasBypassLabel(memCust)) {
        return true;
      }
    } catch (_scErr2) { logBestEffortError('customer_bypass.best_effort', _scErr2); }
  }

  return false;
}
