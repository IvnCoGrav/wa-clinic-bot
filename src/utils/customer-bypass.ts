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
import { isBypassLabelName, hasBypassLabel } from './contact-policy';
export { isBypassLabelName, hasBypassLabel, isInternalStaffContact, resolveContactPolicy } from './contact-policy';
export type { ContactClass, ContactCapabilities } from './contact-policy';

/**
 * Nilai ame label bypass untuk query Prisma in - single source, dipakai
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
 * Filter Prisma customer untuk MENGECUALIKAN kontak bypass/admin/sandbox/blocked.
 * Central seam - dipakai processDueFollowUps & escheduleOverdueFollowUps\n * agar daftar hardcode tidak duplikasi (Anti-Spaghetti).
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
