// R0.1 — Daily Invariant Monitor (READ-ONLY).
// Memantau 6 invariant integritas reservasi dan melaporkan pelanggaran ke
// logger + alertService (mis. Telegram). NOL mutasi baris, NOL perubahan skema.
// Rollback: set ENABLE_INVARIANT_MONITOR=false.
import { prisma } from '../db/client';
import { DEFAULT_TENANT_ID } from '../config/tenant';
import { alertService, AlertType, AlertSeverity } from './alert.service';
import { logBestEffortError } from '../utils/safe-catch';

export interface InvariantViolation {
  key: string;
  description: string;
  count: number;
}

export interface InvariantReport {
  tenantId: string;
  checkedAt: string;
  violations: InvariantViolation[];
  totalViolations: number;
}

/**
 * Menjalankan pemeriksaan invariant untuk satu tenant (read-only).
 * DB offline → mengembalikan laporan kosong dengan error terdokumentasi
 * (tidak melempar, agar cron berikutnya tetap jalan).
 */
export async function checkDailyInvariants(tenantId: string = DEFAULT_TENANT_ID): Promise<InvariantReport> {
  const violations: InvariantViolation[] = [];
  try {
    const [
      nullDateConfirmed,
      staleHolds,
      completedUnverified,
      pastConfirmed,
      unassignedCollisions,
      contradictoryCapi,
      unpurgedExpiredArchives,
      ltvCacheDrift,
      legacyPaymentAnomalies,
    ] = await Promise.all([
      prisma.reservation.count({ where: { tenant_id: tenantId, status: 'confirmed', booking_date: null } }),
      prisma.$queryRawUnsafe<Array<{ cnt: bigint }>>(
        `SELECT count(*)::int AS cnt FROM reservations WHERE tenant_id = $1 AND status = 'hold' AND created_at < now() - interval '2 hours'`,
        tenantId
      ),
      prisma.reservation.count({ where: { tenant_id: tenantId, status: 'completed', needs_staff_verification: true } }),
      prisma.$queryRawUnsafe<Array<{ cnt: bigint }>>(
        `SELECT count(*)::int AS cnt FROM reservations WHERE tenant_id = $1 AND status = 'confirmed' AND booking_date < now()`,
        tenantId
      ),
      prisma.$queryRawUnsafe<Array<{ cnt: bigint }>>(
        `SELECT count(*)::int AS cnt FROM (
           SELECT booking_date FROM reservations
           WHERE tenant_id = $1 AND status IN ('confirmed','hold','pending') AND assigned_staff_id IS NULL
           GROUP BY booking_date HAVING count(*) > 1
         ) t`,
        tenantId
      ),
      prisma.reservation.count({ where: { tenant_id: tenantId, purchase_review_status: 'pending', purchase_event_sent_at: { not: null } } }),
      prisma.reservationArchive.count({ where: { tenant_id: tenantId, restore_until: { lt: new Date() }, restored_at: null } }),
      prisma.$queryRawUnsafe<Array<{ cnt: bigint }>>(
        `SELECT count(*)::int AS cnt FROM (
           SELECT c.id, c.ltv_cache, COALESCE(SUM(r.purchase_value), 0)::int AS sum_val
           FROM customers c
           LEFT JOIN reservations r ON r.customer_id = c.id AND r.status NOT IN ('cancelled', 'rejected', 'hold')
           WHERE c.tenant_id = $1 AND c.is_sandbox_test = false AND c.is_internal_staff = false AND c.is_internal_staff = false
           GROUP BY c.id, c.ltv_cache
           HAVING c.ltv_cache != COALESCE(SUM(r.purchase_value), 0)
         ) t`,
        tenantId
      ),
      prisma.$queryRawUnsafe<Array<{ cnt: bigint }>>(
        `SELECT count(*)::int AS cnt FROM reservations WHERE tenant_id = $1 AND purchase_occurred_at IS NOT NULL AND payment_verified_at IS NULL`,
        tenantId
      ),
    ]);

    const pushIf = (key: string, description: string, count: number) => {
      if (count > 0) violations.push({ key, description, count });
    };
    pushIf('CONFIRMED_NULL_DATE', 'Confirmed tanpa booking_date', Number(nullDateConfirmed) || 0);
    pushIf('STALE_HOLD', 'Hold kedaluwarsa (> 2 jam sejak dibuat)', Number(staleHolds?.[0]?.cnt) || 0);
    pushIf('COMPLETED_UNVERIFIED', 'Completed dengan needs_staff_verification=true', Number(completedUnverified) || 0);
    pushIf('PAST_CONFIRMED', 'Confirmed masa lampau (< now())', Number(pastConfirmed?.[0]?.cnt) || 0);
    pushIf('UNASSIGNED_COLLISION', 'Slot bentrok tanpa staf (assigned_staff_id NULL)', Number(unassignedCollisions?.[0]?.cnt) || 0);
    pushIf('CONTRADICTORY_CAPI_STATE', 'Pending tapi event CAPI sudah terkirim (purchase_event_sent_at terisi)', Number(contradictoryCapi) || 0);
    pushIf('UNPURGED_EXPIRED_ARCHIVES', 'Arsip reservasi kedaluwarsa belum dibersihkan (>60 hari)', Number(unpurgedExpiredArchives) || 0);
    pushIf('LTV_CACHE_DRIFT', 'Selisih ltv_cache vs SUM(reservasi)', Number(ltvCacheDrift?.[0]?.cnt) || 0);
    pushIf('LEGACY_PAYMENT_ANOMALY', 'Ada purchase_occurred_at tapi payment_verified_at kosong (anomali status lunas lama)', Number((legacyPaymentAnomalies as any)?.[0]?.cnt) || 0);
  } catch (err: any) {
    console.warn('[INVARIANT MONITOR] DB offline / query gagal:', err?.message);
  }

  return {
    tenantId,
    checkedAt: new Date().toISOString(),
    violations,
    totalViolations: violations.reduce((s, v) => s + v.count, 0),
  };
}

/**
 * Cron runner: cek seluruh tenant lalu kirim SATU alert ringkas bila ada
 * pelanggaran. Idempoten-aman; tidak menulis ke DB.
 */
export interface AutoRepairLtvResult {
  repaired: number;
  flaggedForReview: number;
  excessCustomers: Array<{ id: string; name: string; phone: string; ltv_cache: number; sum_val: number }>;
  /** K-008: true = mode read-only (default), tidak ada penulisan DB. */
  readOnly: boolean;
}

/** K-008: auto-repair WAJIB opt-in; default monitor hanya membaca & melapor. */
export function isInvariantAutoRepairEnabled(): boolean {
  return String(process.env.INVARIANT_MONITOR_AUTOREPAIR || '').toLowerCase() === 'true';
}

/**
 * Auto-repair selisih ltv_cache vs SUM(reservasi) untuk customer non-sandbox.
 * Aturan Ketat:
 * - cache < sum (defisit): SAFE to auto-repair. Recalculate dan update ltv_cache.
 * - cache > sum (surplus): POTENSI DATA LOSS. DILARANG auto-repair! Catat audit & kirim alert berisi daftar nama.
 */
export async function autoRepairLtvDrift(tenantId: string = DEFAULT_TENANT_ID): Promise<AutoRepairLtvResult> {
  const drifted = await prisma.$queryRawUnsafe<Array<{ id: string; phone: string; name: string; ltv_cache: number; sum_val: number }>>(
    `SELECT c.id, c.phone, COALESCE(c.name, 'Tanpa Nama') AS name, c.ltv_cache, COALESCE(SUM(r.purchase_value), 0)::int AS sum_val
     FROM customers c
     LEFT JOIN reservations r ON r.customer_id = c.id AND r.status NOT IN ('cancelled', 'rejected', 'hold')
     WHERE c.tenant_id = $1 AND c.is_sandbox_test = false AND c.is_internal_staff = false
     GROUP BY c.id, c.phone, c.name, c.ltv_cache
     HAVING c.ltv_cache != COALESCE(SUM(r.purchase_value), 0)`,
    tenantId
  );

  if (!drifted || drifted.length === 0) {
    return { repaired: 0, flaggedForReview: 0, excessCustomers: [], readOnly: !isInvariantAutoRepairEnabled() };
  }

  const readOnly = !isInvariantAutoRepairEnabled();
  const { customerService } = await import('./customer.service');
  let repaired = 0;
  const excessCustomers: Array<{ id: string; name: string; phone: string; ltv_cache: number; sum_val: number }> = [];

  for (const item of drifted) {
    if (readOnly) {
      // Mode read-only: laporkan, JANGAN menulis (audit/recalc) apa pun.
      excessCustomers.push(item);
      continue;
    }
    if (item.ltv_cache < item.sum_val) {
      try {
        const newLtv = await customerService.recalculateCustomerLtv(item.id, tenantId);
        repaired++;
        try {
          await prisma.auditLog.create({
            data: {
              tenant_id: tenantId,
              admin_key: 'SYSTEM',
              admin_identity: 'SYSTEM_CRON',
              action: 'AUTO_REPAIR_LTV_DRIFT',
              target_id: item.id,
              payload: JSON.stringify({
                customerId: item.id,
                oldLtv: item.ltv_cache,
                newLtv,
                sumVal: item.sum_val,
              }),
            },
          });
        } catch (_scErr3) { logBestEffortError('daily_invariant_monitor.auditLog_create', _scErr3); }
      } catch (err: any) {
        console.warn(`[INVARIANT MONITOR] Auto-repair LTV failed for customer ${item.id}:`, err?.message);
      }
    } else {
      excessCustomers.push(item);
      try {
        await prisma.auditLog.create({
          data: {
            tenant_id: tenantId,
            admin_key: 'SYSTEM',
            admin_identity: 'SYSTEM_CRON',
            action: 'FLAG_LTV_CACHE_EXCESS_MANUAL_REVIEW',
            target_id: item.id,
            payload: JSON.stringify({
              customerId: item.id,
              phone: item.phone,
              name: item.name,
              cachedLtv: item.ltv_cache,
              groundTruthSum: item.sum_val,
              difference: item.ltv_cache - item.sum_val,
              warning: 'Potensi data reservasi hilang / terhapus. Nilai cache ditahan sebagai bukti forensik.',
            }),
          },
        });
      } catch (auditErr: any) {
        console.warn('[INVARIANT MONITOR] Gagal menulis audit flag excess LTV:', auditErr?.message || auditErr);
      }
    }
  }

  if (excessCustomers.length > 0) {
    const listText = excessCustomers
      .map((c) => `- ${c.name || 'Tanpa Nama'} (${c.phone || '-'}): cache=Rp ${(c.ltv_cache ?? 0).toLocaleString('id-ID')} vs ground truth SUM=Rp ${(c.sum_val ?? 0).toLocaleString('id-ID')}`)
      .join('\n');
    console.warn(`[INVARIANT MONITOR] ${excessCustomers.length} customer memiliki ltv_cache > ground truth SUM:\n${listText}`);
    try {
      await alertService.notifyAlert({
        type: AlertType.DAILY_OPS_REPORT,
        severity: AlertSeverity.CRITICAL,
        tenantId,
        message: `⚠️ PERINGATAN INTEGRITAS: Ditemukan ${excessCustomers.length} customer dengan ltv_cache > ground truth SUM. Auto-repair DITAHAN untuk mencegah penghapusan bukti kehilangan data. Silakan investigasi manual:\n${listText}`,
      });
    } catch (alertErr: any) {
      console.warn('[INVARIANT MONITOR] Gagal mengirim alert integritas:', alertErr?.message || alertErr);
    }
  }

  return {
    repaired,
    flaggedForReview: excessCustomers.length,
    excessCustomers,
    readOnly,
  };
}

export async function runDailyInvariantMonitor(): Promise<void> {
  const { getAllTenantIds } = await import('./media.service');
  const tenantIds = await getAllTenantIds();
  for (const tenantId of tenantIds) {
    const report = await checkDailyInvariants(tenantId);
    if (report.violations.length === 0) continue;
    const summary = report.violations.map((v) => `- ${v.description}: ${v.count}`).join('\n');
    console.warn(`[INVARIANT MONITOR] tenant=${tenantId} pelanggaran:\n${summary}`);
    await alertService.notifyAlert({
      type: AlertType.DAILY_OPS_REPORT,
      severity: AlertSeverity.WARNING,
      tenantId,
      message: `Audit invariant reservasi menemukan ${report.totalViolations} pelanggaran:\n${summary}`,
    });

    // K-008: auto-repair hanya berjalan bila diaktifkan eksplisit.
    const ltvViolation = report.violations.find((v) => v.key === 'LTV_CACHE_DRIFT');
    if (ltvViolation && ltvViolation.count > 0) {
      try {
        const result = await autoRepairLtvDrift(tenantId);
        console.log(
          result.readOnly
            ? `[INVARIANT MONITOR] LTV drift tenant ${tenantId}: ${result.flaggedForReview} customer dilaporkan (read-only, tanpa tulis).`
            : `[INVARIANT MONITOR] Auto-repaired ${result.repaired} customer LTV drift(s), flagged ${result.flaggedForReview} for manual review for tenant ${tenantId}.`
        );
      } catch (repErr: any) {
        console.warn('[INVARIANT MONITOR] Error during autoRepairLtvDrift:', repErr?.message);
      }
    }
  }
}
