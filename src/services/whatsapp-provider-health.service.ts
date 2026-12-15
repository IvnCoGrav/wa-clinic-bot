import { prisma } from '../db/client';
import type { NormalizedSendFailure } from '../integrations/whatsapp/send-failure';
import { parsePositiveInt } from '../utils/env-numeric';
import { logBestEffortError } from '../utils/safe-catch';

/**
 * whatsapp-provider-health.service — kebijakan suspend/probe anti-flapping
 * per tenant+provider, tersimpan di DB (`whatsapp_provider_health`) agar
 * survive restart dan aman multi-instance (worker terpisah).
 *
 * Fail-open: delegate tidak ada / DB error → dianggap HEALTHY (ALLOW),
 * tidak pernah melempar ke caller. Pola guard sama dengan `cron-health.ts`.
 */

export type SendPermission = 'ALLOW' | 'BLOCKED' | 'PROBE';

export interface ProviderHealthSnapshot {
  state: 'HEALTHY' | 'SUSPENDED';
  consecutiveFailures: number;
  suspendedAt: Date | null;
  suspendReason: string | null;
  probeAllowedAt: Date | null;
  cooldownMinutes: number;
  lastErrorCode: string | null;
  lastRecoveryAt: Date | null;
}

type Provider = 'WAHA' | 'WABA';

const SCOPE = 'whatsapp_provider_health';

function getSuspendAfter(): number {
  return parsePositiveInt(process.env.FOLLOWUP_PROVIDER_SUSPEND_AFTER, 2);
}
function getCooldownMin(): number {
  return parsePositiveInt(process.env.FOLLOWUP_PROVIDER_COOLDOWN_MINUTES, 30);
}
function getCooldownMax(): number {
  return parsePositiveInt(process.env.FOLLOWUP_PROVIDER_COOLDOWN_MAX_MINUTES, 360);
}
function getProbeLeaseMs(): number {
  return parsePositiveInt(process.env.FOLLOWUP_PROVIDER_PROBE_LEASE_MS, 5 * 60 * 1000);
}

function getDelegate(): any | null {
  const delegate = (prisma as any)?.whatsappProviderHealth;
  if (!delegate?.findUnique) return null;
  return delegate;
}

function healthySnapshot(): ProviderHealthSnapshot {
  return {
    state: 'HEALTHY',
    consecutiveFailures: 0,
    suspendedAt: null,
    suspendReason: null,
    probeAllowedAt: null,
    cooldownMinutes: getCooldownMin(),
    lastErrorCode: null,
    lastRecoveryAt: null,
  };
}

function toSnapshot(row: any): ProviderHealthSnapshot {
  return {
    state: row?.state === 'SUSPENDED' ? 'SUSPENDED' : 'HEALTHY',
    consecutiveFailures: Number(row?.consecutive_failures ?? 0),
    suspendedAt: row?.suspended_at ? new Date(row.suspended_at) : null,
    suspendReason: row?.suspend_reason ?? null,
    probeAllowedAt: row?.probe_allowed_at ? new Date(row.probe_allowed_at) : null,
    cooldownMinutes: Number(row?.cooldown_minutes ?? getCooldownMin()),
    lastErrorCode: row?.last_error_code ?? null,
    lastRecoveryAt: row?.last_recovery_at ? new Date(row.last_recovery_at) : null,
  };
}

function uniqueWhere(tenantId: string, provider: Provider): any {
  return { tenant_id_provider: { tenant_id: tenantId, provider } };
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as any;
  if (e?.code === 'P2002') return true;
  const msg = e instanceof Error ? e.message : String(err ?? '');
  return /unique|already exists/i.test(msg);
}

function addMinutes(base: Date, minutes: number): Date {
  return new Date(base.getTime() + minutes * 60_000);
}

export class WhatsappProviderHealthService {
  async snapshot(tenantId: string, provider: Provider): Promise<ProviderHealthSnapshot> {
    const delegate = getDelegate();
    if (!delegate) return healthySnapshot();
    try {
      const row = await delegate.findUnique({ where: uniqueWhere(tenantId, provider) });
      return row ? toSnapshot(row) : healthySnapshot();
    } catch (err) {
      logBestEffortError(`${SCOPE}.snapshot`, err);
      return healthySnapshot();
    }
  }

  async acquireSendPermission(
    tenantId: string,
    provider: Provider,
    now: Date = new Date(),
  ): Promise<SendPermission> {
    const delegate = getDelegate();
    if (!delegate) return 'ALLOW';
    try {
      const row = await delegate.findUnique({ where: uniqueWhere(tenantId, provider) });
      if (!row || row.state !== 'SUSPENDED') return 'ALLOW';

      const probeAllowedAt = row.probe_allowed_at ? new Date(row.probe_allowed_at) : null;
      if (probeAllowedAt && probeAllowedAt > now) return 'BLOCKED';

      // Klaim probe atomik: hanya satu proses yang menang (count 1);
      // proses lain melihat probe_claimed_at masih segar → BLOCKED.
      const leaseCutoff = new Date(now.getTime() - getProbeLeaseMs());
      const claimed = await delegate.updateMany({
        where: {
          tenant_id: tenantId,
          provider,
          state: 'SUSPENDED',
          AND: [
            { OR: [{ probe_allowed_at: { lte: now } }, { probe_allowed_at: null }] },
            { OR: [{ probe_claimed_at: null }, { probe_claimed_at: { lt: leaseCutoff } }] },
          ],
        },
        data: { probe_claimed_at: now },
      });
      return Number(claimed?.count ?? 0) === 1 ? 'PROBE' : 'BLOCKED';
    } catch (err) {
      logBestEffortError(`${SCOPE}.acquire`, err);
      return 'ALLOW';
    }
  }

  async recordSuccess(tenantId: string, provider: Provider): Promise<void> {
    const delegate = getDelegate();
    if (!delegate) return;
    try {
      await delegate.upsert({
        where: uniqueWhere(tenantId, provider),
        update: {
          state: 'HEALTHY',
          consecutive_failures: 0,
          cooldown_minutes: getCooldownMin(),
          probe_claimed_at: null,
          probe_allowed_at: null,
          suspended_at: null,
          suspend_reason: null,
          last_alerted_at: null,
        },
        create: { tenant_id: tenantId, provider },
      });
    } catch (err) {
      logBestEffortError(`${SCOPE}.record_success`, err);
    }
  }

  async recordFailure(
    tenantId: string,
    provider: Provider,
    failure: NormalizedSendFailure,
  ): Promise<{ suspended: boolean; consecutiveFailures: number }> {
    const delegate = getDelegate();
    if (!delegate) return { suspended: false, consecutiveFailures: 0 };
    try {
      if (failure.kind === 'CUTOFF') {
        // Gangguan internal, bukan provider: nol perubahan state.
        const current = await this.readCurrent(delegate, tenantId, provider);
        return { suspended: current.state === 'SUSPENDED', consecutiveFailures: current.consecutiveFailures };
      }

      if (failure.kind === 'RATE_LIMIT') {
        // Catat error terakhir saja; tidak menaikkan counter / tidak suspend.
        const now = new Date();
        const row = await delegate.upsert({
          where: uniqueWhere(tenantId, provider),
          update: { last_error_code: failure.code, last_error_at: now },
          create: {
            tenant_id: tenantId,
            provider,
            last_error_code: failure.code,
            last_error_at: now,
            cooldown_minutes: getCooldownMin(),
          },
        });
        const snap = toSnapshot(row);
        return { suspended: snap.state === 'SUSPENDED', consecutiveFailures: snap.consecutiveFailures };
      }

      if (failure.kind !== 'PROVIDER_DOWN') {
        // RECIPIENT_INVALID / CONTENT_REJECTED / UNKNOWN: keputusan item di worker.
        const current = await this.readCurrent(delegate, tenantId, provider);
        return { suspended: current.state === 'SUSPENDED', consecutiveFailures: current.consecutiveFailures };
      }

      return await this.recordProviderDown(delegate, tenantId, provider, failure);
    } catch (err) {
      logBestEffortError(`${SCOPE}.record_failure`, err);
      return { suspended: false, consecutiveFailures: 0 };
    }
  }

  async confirmProbe(tenantId: string, provider: Provider): Promise<{ recovered: boolean }> {
    const delegate = getDelegate();
    if (!delegate) return { recovered: false };
    try {
      const now = new Date();
      // Transisi SUSPENDED→HEALTHY atomik: hanya proses dengan count===1 yang
      // dianggap pemenang recovery (yang menulis last_recovery_at & alert).
      let recovered = false;
      if (typeof delegate.updateMany === 'function') {
        const transition = await delegate.updateMany({
          where: { tenant_id: tenantId, provider, state: 'SUSPENDED' },
          data: {
            state: 'HEALTHY',
            consecutive_failures: 0,
            cooldown_minutes: getCooldownMin(),
            probe_claimed_at: null,
            probe_allowed_at: null,
            suspended_at: null,
            suspend_reason: null,
            last_recovery_at: now,
          },
        });
        recovered = Number(transition?.count ?? 0) === 1;
      }
      if (!recovered) {
        // Bukan pemenang (sudah HEALTHY / baris belum ada / delegate lama):
        // pastikan baris ada & HEALTHY tanpa last_recovery_at agar tidak dobel alert.
        await delegate.upsert({
          where: uniqueWhere(tenantId, provider),
          update: {
            state: 'HEALTHY',
            consecutive_failures: 0,
            cooldown_minutes: getCooldownMin(),
            probe_claimed_at: null,
            probe_allowed_at: null,
            suspended_at: null,
            suspend_reason: null,
          },
          create: {
            tenant_id: tenantId,
            provider,
            state: 'HEALTHY',
          },
        });
      }
      if (recovered) {
        await this.notifyProviderRecovered(delegate, tenantId, provider);
      }
      return { recovered };
    } catch (err) {
      logBestEffortError(`${SCOPE}.confirm_probe`, err);
      return { recovered: false };
    }
  }

  async rejectProbe(tenantId: string, provider: Provider): Promise<void> {
    const delegate = getDelegate();
    if (!delegate) return;
    try {
      const row = await delegate.findUnique({ where: uniqueWhere(tenantId, provider) });
      if (!row) return;
      const now = new Date();
      const current = Number(row.cooldown_minutes ?? getCooldownMin());
      const nextCooldown = Math.min(current * 2, getCooldownMax());
      await delegate.update({
        where: uniqueWhere(tenantId, provider),
        data: {
          state: 'SUSPENDED',
          cooldown_minutes: nextCooldown,
          probe_allowed_at: addMinutes(now, nextCooldown),
          probe_claimed_at: null,
          suspended_at: row.suspended_at ? new Date(row.suspended_at) : now,
        },
      });
    } catch (err) {
      logBestEffortError(`${SCOPE}.reject_probe`, err);
    }
  }

  async reset(tenantId: string, provider: Provider, actor: string, reason: string): Promise<void> {
    // Audit actor/reason dilakukan route admin (Phase 4); schema tidak punya kolomnya.
    void actor;
    void reason;
    const delegate = getDelegate();
    if (!delegate) return;
    try {
      await delegate.upsert({
        where: uniqueWhere(tenantId, provider),
        update: {
          state: 'HEALTHY',
          consecutive_failures: 0,
          cooldown_minutes: getCooldownMin(),
          probe_claimed_at: null,
          probe_allowed_at: null,
          suspended_at: null,
          suspend_reason: null,
          last_recovery_at: new Date(),
          last_alerted_at: null,
        },
        create: {
          tenant_id: tenantId,
          provider,
          state: 'HEALTHY',
          last_recovery_at: new Date(),
          last_alerted_at: null,
        },
      });
    } catch (err) {
      logBestEffortError(`${SCOPE}.reset`, err);
    }
  }

  /** Hanya PROVIDER_DOWN: increment atomik, lalu suspend bila melewati ambang. */
  private async recordProviderDown(
    delegate: any,
    tenantId: string,
    provider: Provider,
    failure: NormalizedSendFailure,
  ): Promise<{ suspended: boolean; consecutiveFailures: number }> {
    const now = new Date();
    let row: any;
    try {
      row = await delegate.upsert({
        where: uniqueWhere(tenantId, provider),
        update: {
          consecutive_failures: { increment: 1 },
          last_error_code: failure.code,
          last_error_at: now,
        },
        create: {
          tenant_id: tenantId,
          provider,
          consecutive_failures: 1,
          last_error_code: failure.code,
          last_error_at: now,
          cooldown_minutes: getCooldownMin(),
        },
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // Balapan create: baris dibuat proses lain → retry sekali via increment.
      await delegate.updateMany({
        where: { tenant_id: tenantId, provider },
        data: {
          consecutive_failures: { increment: 1 },
          last_error_code: failure.code,
          last_error_at: now,
        },
      });
      row = await delegate.findUnique({ where: uniqueWhere(tenantId, provider) });
      if (!row) return { suspended: false, consecutiveFailures: 0 };
    }

    let snap = toSnapshot(row);
    if (snap.state !== 'SUSPENDED' && snap.consecutiveFailures >= getSuspendAfter()) {
      const cooldown = Math.min(snap.cooldownMinutes || getCooldownMin(), getCooldownMax());
      // updateMany berpenjaga state HEALTHY: hanya pemenang transisi yang menulis.
      const transition = await delegate.updateMany({
        where: { tenant_id: tenantId, provider, state: 'HEALTHY' },
        data: {
          state: 'SUSPENDED',
          suspended_at: now,
          suspend_reason: failure.code,
          cooldown_minutes: cooldown,
          probe_allowed_at: addMinutes(now, cooldown),
          probe_claimed_at: null,
        },
      });
      const after = await delegate.findUnique({ where: uniqueWhere(tenantId, provider) });
      if (after) snap = toSnapshot(after);
      // Alert hanya pada transisi episode: pemenang transisi yang juga
      // berhasil mengklaim last_alerted_at (null → now) yang mengirim alert.
      if (Number(transition?.count ?? 0) === 1 && snap.state === 'SUSPENDED') {
        await this.claimAndNotifyProviderDown(delegate, tenantId, provider, failure, snap.consecutiveFailures);
      }
    }
    return { suspended: snap.state === 'SUSPENDED', consecutiveFailures: snap.consecutiveFailures };
  }

  /**
   * Klaim alert episode DOWN secara atomik via `last_alerted_at` (null → now),
   * lalu kirim satu alert. Best-effort: kegagalan apa pun hanya dicatat,
   * tidak pernah mengubah keputusan suspend yang sudah diambil pemanggil.
   */
  private async claimAndNotifyProviderDown(
    delegate: any,
    tenantId: string,
    provider: Provider,
    failure: NormalizedSendFailure,
    consecutiveFailures: number,
  ): Promise<void> {
    try {
      if (typeof delegate?.updateMany !== 'function') return;
      const claimed = await delegate.updateMany({
        where: { tenant_id: tenantId, provider, last_alerted_at: null },
        data: { last_alerted_at: new Date() },
      });
      if (Number(claimed?.count ?? 0) !== 1) return;
      const { AlertService, AlertType, AlertSeverity } = await import('./alert.service');
      await new AlertService().notifyAlert({
        type: AlertType.FOLLOWUP_PROVIDER_DOWN,
        severity: AlertSeverity.WARNING,
        tenantId,
        message: `Provider WhatsApp ${provider} terdeteksi DOWN untuk tenant ${tenantId}. Pengiriman follow-up ditahan otomatis & antrean tidak dibatalkan.`,
        metadata: { tenantId, provider, consecutiveFailures, lastErrorCode: failure.code, lastErrorClass: failure.kind },
      });
    } catch (err) {
      logBestEffortError(`${SCOPE}.alert_down`, err);
    }
  }

  /**
   * Alert pulih (sekali per episode, karena transisi hanya terjadi sekali),
   * lalu kosongkan `last_alerted_at` agar episode berikutnya dapat alert lagi.
   * Best-effort: tidak pernah melempar.
   */
  private async notifyProviderRecovered(delegate: any, tenantId: string, provider: Provider): Promise<void> {
    try {
      const { AlertService, AlertType, AlertSeverity } = await import('./alert.service');
      await new AlertService().notifyAlert({
        type: AlertType.FOLLOWUP_PROVIDER_RECOVERED,
        severity: AlertSeverity.INFO,
        tenantId,
        message: `Provider WhatsApp ${provider} untuk tenant ${tenantId} terdeteksi PULIH. Antrean follow-up dijadwalkan ulang bertahap.`,
        metadata: { tenantId, provider },
      });
    } catch (err) {
      logBestEffortError(`${SCOPE}.alert_recovered`, err);
    }
    try {
      if (typeof delegate?.updateMany === 'function') {
        await delegate.updateMany({
          where: { tenant_id: tenantId, provider },
          data: { last_alerted_at: null },
        });
      }
    } catch (err) {
      logBestEffortError(`${SCOPE}.reset_alert_claim`, err);
    }
  }

  private async readCurrent(delegate: any, tenantId: string, provider: Provider): Promise<ProviderHealthSnapshot> {
    const row = await delegate.findUnique({ where: uniqueWhere(tenantId, provider) });
    return row ? toSnapshot(row) : healthySnapshot();
  }
}
