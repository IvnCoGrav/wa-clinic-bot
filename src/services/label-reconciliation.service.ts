import { prisma } from '../db/client';
import { logBestEffortError } from '../utils/safe-catch';
import { labelSyncService } from './label-sync.service';
import { customerService } from './customer.service';

/**
 * LabelReconciliationService — re-sync internal DB flags vs status reservasi.
 *
 * Mandat Anti-Label WAHA: seluruh penandaan label HANYA di level database internal
 * (tabel Customer.labels, is_admin_labeled, is_hold_labeled). TIDAK ada pemanggilan
 * wahaClient.addLabel/removeLabel/getChatLabels langsung.
 *
 * Cron ini membandingkan flag internal DB dengan status reservasi dan memperbaiki drift.
 * Sinkronisasi WAHA (bila flag tenant ON) hanya lewat seam labelSyncService, dibatasi per run.
 * Best-effort penuh; tidak pernah melempar error ke pemanggil.
 */
export class LabelReconciliationService {
  public async reconcileLabels(tenantId: string): Promise<{ driftsFound: number; driftsFixed: number }> {
    let driftsFound = 0;
    let driftsFixed = 0;

    // Batas pemanggilan seam WAHA per run (konstanta kode; bukan env).
    const MAX_WAHA_SYNC_CALLS_PER_RUN = 25;
    let wahaSyncCalls = 0;
    let wahaSyncLimitLogged = false;
    let wahaSyncEnabledForTenant = false;

    try {
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { sync_labels_to_whatsapp: true, whatsapp_provider: true },
      });
      wahaSyncEnabledForTenant = Boolean(tenant?.sync_labels_to_whatsapp) && (tenant as any)?.whatsapp_provider !== 'WABA';
    } catch (err: any) {
      // Fail-closed: bila flag tenant tak bisa dibaca, jangan panggil seam WAHA.
      console.warn(`[LABEL RECONCILIATION] tenant flag lookup gagal (${tenantId}) -> skip WAHA sync:`, err?.message || err);
      wahaSyncEnabledForTenant = false;
    }

    const maybeSyncHold = async (
      customer: { id: string; phone: string },
      holdLabelId: string | null,
      mode: 'add' | 'remove'
    ) => {
      if (!holdLabelId) return; // label Hold belum terpetakan ke WAHA -> skip tanpa seam
      if (!wahaSyncEnabledForTenant) return; // flag OFF / WABA / lookup gagal -> jangan panggil seam, jangan hitung kuota
      if (wahaSyncCalls >= MAX_WAHA_SYNC_CALLS_PER_RUN) {
        if (!wahaSyncLimitLogged) {
          wahaSyncLimitLogged = true;
          console.warn(
            `[LABEL RECONCILIATION] WAHA sync dibatasi ${MAX_WAHA_SYNC_CALLS_PER_RUN} pemanggilan/run; sisa drift tidak disinkronkan ke WAHA pada run ini.`
          );
        }
        return;
      }
      wahaSyncCalls += 1;
      try {
        await labelSyncService.syncCustomerLabelsToWhatsApp({
          tenantId,
          customerId: customer.id,
          phone: customer.phone,
          addLabelIds: mode === 'add' ? [holdLabelId] : [],
          removeLabelIds: mode === 'remove' ? [holdLabelId] : [],
          origin: 'reconciliation_hold_drift',
        });
      } catch (err: any) {
        // Seam tidak boleh throw, tapi guard ekstra agar reconciliation tetap jalan.
        console.warn(`[LABEL RECONCILIATION] WAHA sync error for ${customer.phone}:`, err?.message || err);
      }
    };

    try {
      // Ambil label Hold internal yang SUDAH terpetakan ke WAHA (ID, bukan nama). Bila belum ada,
      // sinkronisasi WAHA dilewati (tanpa memanggil seam) — DB tetap diperbaiki.
      let mappedHoldLabelId: string | null = null;
      try {
        const holdLabel = await prisma.label.findFirst({
          where: {
            tenant_id: tenantId,
            waha_label_id: { not: null },
            name: { equals: 'Hold', mode: 'insensitive' },
          },
          select: { id: true },
        });
        mappedHoldLabelId = holdLabel?.id || null;
      } catch (err: any) {
        logBestEffortError('label_reconciliation.hold_label_lookup', err);
      }

      // 1. Customer dengan >=1 reservasi hold -> pastikan is_hold_labeled = true
      const pendingCustomers = await prisma.customer.findMany({
        where: { tenant_id: tenantId, reservations: { some: { status: 'hold' } } },
        select: { id: true, phone: true, is_hold_labeled: true },
      });

      for (const customer of pendingCustomers) {
        if (!customer.is_hold_labeled) {
          driftsFound++;
          try {
            await customerService.setLabelFlags(customer.phone, { isHoldLabeled: true }, tenantId);
            driftsFixed++;
            console.log(`[LABEL RECONCILIATION] Set is_hold_labeled=true for ${customer.phone} (has hold reservation).`);
            await maybeSyncHold(customer, mappedHoldLabelId, 'add');
          } catch (err: any) {
            console.warn(`[LABEL RECONCILIATION] DB update failed for ${customer.phone}:`, err.message);
          }
        }
      }

      // 2. Customer TANPA reservasi hold -> pastikan is_hold_labeled = false
      const nonHoldCustomers = await prisma.customer.findMany({
        where: { tenant_id: tenantId, is_hold_labeled: true, reservations: { none: { status: 'hold' } } },
        select: { id: true, phone: true },
      });

      for (const customer of nonHoldCustomers) {
        driftsFound++;
        try {
          await customerService.setLabelFlags(customer.phone, { isHoldLabeled: false }, tenantId);
          driftsFixed++;
          console.log(`[LABEL RECONCILIATION] Cleared is_hold_labeled for ${customer.phone} (no hold reservation).`);
          await maybeSyncHold(customer, mappedHoldLabelId, 'remove');
        } catch (err: any) {
          console.warn(`[LABEL RECONCILIATION] DB update failed for ${customer.phone}:`, err.message);
        }
      }

      console.log(
        `[LABEL RECONCILIATION] Done. Drifts found: ${driftsFound}, fixed: ${driftsFixed}, wahaSyncCalls: ${wahaSyncCalls}/${MAX_WAHA_SYNC_CALLS_PER_RUN}, wahaSyncEnabled: ${wahaSyncEnabledForTenant}.`
      );
    } catch (err: any) {
      console.warn('[LABEL RECONCILIATION] Run failed (DB offline?):', err.message);
    }

    return { driftsFound, driftsFixed };
  }
}

export const labelReconciliationService = new LabelReconciliationService();
