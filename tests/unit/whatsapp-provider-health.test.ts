import { describe, it, expect, vi, beforeEach } from 'vitest';

// Fake delegate in-memory meniru semantik Prisma untuk operasi yang dipakai
// service: findUnique (compound unique), upsert, update, updateMany, create.
const { db, store, control, fakeDelegate } = vi.hoisted(() => {
  const store = new Map<string, any>();
  const control = { offline: false, raceNextCreate: false };
  let seq = 0;

  const keyOf = (tenantId: string, provider: string) => `${tenantId}|${provider}`;

  function defaults(tenant_id: string, provider: string) {
    return {
      id: `h_${++seq}`,
      tenant_id,
      provider,
      state: 'HEALTHY',
      consecutive_failures: 0,
      suspended_at: null,
      suspend_reason: null,
      last_error_code: null,
      last_error_at: null,
      probe_allowed_at: null,
      cooldown_minutes: 30,
      probe_claimed_at: null,
      last_alerted_at: null,
      last_recovery_at: null,
      created_at: new Date(),
      updated_at: new Date(),
    };
  }

  function applyData(row: any, data: any) {
    for (const [k, v] of Object.entries(data ?? {})) {
      if (v && typeof v === 'object' && !(v instanceof Date) && 'increment' in (v as any)) {
        row[k] = Number(row[k] ?? 0) + Number((v as any).increment);
      } else {
        row[k] = v;
      }
    }
    row.updated_at = new Date();
  }

  function matchField(value: any, cond: any): boolean {
    if (cond === null) return value === null || value === undefined;
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      const t = (x: any) => new Date(x).getTime();
      if ('lte' in cond) return value != null && t(value) <= t(cond.lte);
      if ('lt' in cond) return value != null && t(value) < t(cond.lt);
      if ('gte' in cond) return value != null && t(value) >= t(cond.gte);
      if ('gt' in cond) return value != null && t(value) > t(cond.gt);
    }
    return value === cond;
  }

  function matches(row: any, where: any): boolean {
    for (const [k, v] of Object.entries(where ?? {})) {
      if (k === 'OR') {
        if (!(v as any[]).some((w) => matches(row, w))) return false;
      } else if (k === 'AND') {
        if (!(v as any[]).every((w) => matches(row, w))) return false;
      } else if (!matchField(row[k], v)) {
        return false;
      }
    }
    return true;
  }

  function guard() {
    if (control.offline) throw new Error('Database offline');
  }

  function uniqueKeys(where: any) {
    const u = (where as any)?.tenant_id_provider;
    return { tenantId: String(u?.tenant_id), provider: String(u?.provider) };
  }

  function uniqueError() {
    const err: any = new Error('Unique constraint failed on the fields: (`tenant_id`,`provider`)');
    err.code = 'P2002';
    return err;
  }

  const fakeDelegate: any = {
    findUnique: async ({ where }: any) => {
      guard();
      const { tenantId, provider } = uniqueKeys(where);
      const row = store.get(keyOf(tenantId, provider));
      return row ? { ...row } : null;
    },
    create: async ({ data }: any) => {
      guard();
      const key = keyOf(String(data.tenant_id), String(data.provider));
      if (store.has(key)) throw uniqueError();
      const row = { ...defaults(String(data.tenant_id), String(data.provider)), ...data };
      store.set(key, row);
      return { ...row };
    },
    upsert: async ({ where, update, create }: any) => {
      guard();
      const { tenantId, provider } = uniqueKeys(where);
      const key = keyOf(tenantId, provider);
      const existing = store.get(key);
      if (existing) {
        applyData(existing, update);
        return { ...existing };
      }
      if (control.raceNextCreate) {
        // Simulasi proses lain menang balapan create: baris muncul, kita gagal unik.
        control.raceNextCreate = false;
        store.set(key, defaults(tenantId, provider));
        throw uniqueError();
      }
      const row = { ...defaults(tenantId, provider), ...create };
      store.set(key, row);
      return { ...row };
    },
    update: async ({ where, data }: any) => {
      guard();
      const { tenantId, provider } = uniqueKeys(where);
      const row = store.get(keyOf(tenantId, provider));
      if (!row) {
        const err: any = new Error('Record to update not found.');
        err.code = 'P2025';
        throw err;
      }
      applyData(row, data);
      return { ...row };
    },
    updateMany: async ({ where, data }: any) => {
      guard();
      let count = 0;
      for (const row of store.values()) {
        if (matches(row, where)) {
          applyData(row, data);
          count += 1;
        }
      }
      return { count };
    },
  };

  const db: any = { whatsappProviderHealth: fakeDelegate };
  return { db, store, control, fakeDelegate };
});

vi.mock('../../src/db/client', () => ({ prisma: db }));

// Alert episode (Phase 8) dimatikan di suite lama ini: fokusnya kebijakan
// suspend/probe; pengiriman alert diuji khusus di followup-outage-alert.test.ts.
vi.mock('../../src/services/alert.service', () => ({
  AlertSeverity: { CRITICAL: 'CRITICAL', WARNING: 'WARNING', INFO: 'INFO' },
  AlertType: {
    FOLLOWUP_PROVIDER_DOWN: 'FOLLOWUP_PROVIDER_DOWN',
    FOLLOWUP_PROVIDER_RECOVERED: 'FOLLOWUP_PROVIDER_RECOVERED',
  },
  AlertService: class {
    async notifyAlert() {
      return { sent: false, throttled: false, channel: 'console' as const };
    }
  },
}));

import { WhatsappProviderHealthService } from '../../src/services/whatsapp-provider-health.service';
import type { NormalizedSendFailure } from '../../src/integrations/whatsapp/send-failure';

const svc = new WhatsappProviderHealthService();

function failure(kind: NormalizedSendFailure['kind'], code = 'TEST'): NormalizedSendFailure {
  return { kind, code, message: `gagal ${kind}`, retryable: kind === 'PROVIDER_DOWN' || kind === 'RATE_LIMIT' };
}
const down = () => failure('PROVIDER_DOWN', 'WAHA_500');

async function suspendNow(tenantId = 't1', provider: 'WAHA' | 'WABA' = 'WAHA') {
  await svc.recordFailure(tenantId, provider, down());
  return svc.recordFailure(tenantId, provider, down());
}

describe('whatsapp-provider-health.service', () => {
  beforeEach(() => {
    store.clear();
    control.offline = false;
    control.raceNextCreate = false;
    db.whatsappProviderHealth = fakeDelegate;
    delete process.env.FOLLOWUP_PROVIDER_SUSPEND_AFTER;
    delete process.env.FOLLOWUP_PROVIDER_COOLDOWN_MINUTES;
    delete process.env.FOLLOWUP_PROVIDER_COOLDOWN_MAX_MINUTES;
    delete process.env.FOLLOWUP_PROVIDER_PROBE_LEASE_MS;
  });

  it('snapshot tanpa baris → HEALTHY default (counter 0, cooldown 30)', async () => {
    const snap = await svc.snapshot('t1', 'WAHA');
    expect(snap.state).toBe('HEALTHY');
    expect(snap.consecutiveFailures).toBe(0);
    expect(snap.cooldownMinutes).toBe(30);
    expect(snap.probeAllowedAt).toBeNull();
  });

  it('1x PROVIDER_DOWN (ambang 2) → tetap HEALTHY dan ALLOW', async () => {
    const res = await svc.recordFailure('t1', 'WAHA', down());
    expect(res).toEqual({ suspended: false, consecutiveFailures: 1 });
    expect((await svc.snapshot('t1', 'WAHA')).state).toBe('HEALTHY');
    expect(await svc.acquireSendPermission('t1', 'WAHA')).toBe('ALLOW');
  });

  it('2x PROVIDER_DOWN beruntun → SUSPENDED; sebelum probe_allowed_at → BLOCKED', async () => {
    const res = await suspendNow();
    expect(res.suspended).toBe(true);
    expect(res.consecutiveFailures).toBe(2);
    const snap = await svc.snapshot('t1', 'WAHA');
    expect(snap.state).toBe('SUSPENDED');
    expect(snap.probeAllowedAt).not.toBeNull();
    expect(snap.probeAllowedAt!.getTime()).toBeGreaterThan(Date.now());
    expect(await svc.acquireSendPermission('t1', 'WAHA', new Date())).toBe('BLOCKED');
  });

  it('lewat probe_allowed_at → PROBE sekali; panggilan kedua saat probe diklaim → BLOCKED', async () => {
    await suspendNow();
    const snap = await svc.snapshot('t1', 'WAHA');
    const t = snap.probeAllowedAt!;
    expect(await svc.acquireSendPermission('t1', 'WAHA', t)).toBe('PROBE');
    expect(await svc.acquireSendPermission('t1', 'WAHA', t)).toBe('BLOCKED');
  });

  it('probe diklaim tapi lease (5 mnt) kedaluwarsa → boleh PROBE lagi', async () => {
    await suspendNow();
    const snap = await svc.snapshot('t1', 'WAHA');
    const t = snap.probeAllowedAt!;
    expect(await svc.acquireSendPermission('t1', 'WAHA', t)).toBe('PROBE');
    const later = new Date(t.getTime() + 6 * 60 * 1000);
    expect(await svc.acquireSendPermission('t1', 'WAHA', later)).toBe('PROBE');
  });

  it('confirmProbe sukses → recovered true, HEALTHY, counter 0, cooldown kembali default', async () => {
    await suspendNow();
    await svc.rejectProbe('t1', 'WAHA'); // cooldown 30 → 60
    const snap = await svc.snapshot('t1', 'WAHA');
    expect(snap.cooldownMinutes).toBe(60);
    expect(await svc.acquireSendPermission('t1', 'WAHA', snap.probeAllowedAt!)).toBe('PROBE');

    const res = await svc.confirmProbe('t1', 'WAHA');
    expect(res).toEqual({ recovered: true });
    const after = await svc.snapshot('t1', 'WAHA');
    expect(after.state).toBe('HEALTHY');
    expect(after.consecutiveFailures).toBe(0);
    expect(after.cooldownMinutes).toBe(30);
    expect(await svc.acquireSendPermission('t1', 'WAHA')).toBe('ALLOW');
    // Confirm kedua saat sudah HEALTHY bukan recovery.
    expect(await svc.confirmProbe('t1', 'WAHA')).toEqual({ recovered: false });
  });

  it('rejectProbe → cooldown ×2, gagal lagi → ×4', async () => {
    await suspendNow();
    await svc.rejectProbe('t1', 'WAHA');
    let snap = await svc.snapshot('t1', 'WAHA');
    expect(snap.state).toBe('SUSPENDED');
    expect(snap.cooldownMinutes).toBe(60);

    expect(await svc.acquireSendPermission('t1', 'WAHA', snap.probeAllowedAt!)).toBe('PROBE');
    await svc.rejectProbe('t1', 'WAHA');
    snap = await svc.snapshot('t1', 'WAHA');
    expect(snap.cooldownMinutes).toBe(120);
  });

  it('rejectProbe berulang → cooldown di-cap 360 menit', async () => {
    await suspendNow();
    for (const expected of [60, 120, 240, 360, 360, 360]) {
      await svc.rejectProbe('t1', 'WAHA');
      const snap = await svc.snapshot('t1', 'WAHA');
      expect(snap.cooldownMinutes).toBe(expected);
      expect(snap.cooldownMinutes).toBeLessThanOrEqual(360);
    }
  });

  it('RATE_LIMIT berkali-kali → tidak suspend, counter 0, lastErrorCode tercatat', async () => {
    for (let i = 0; i < 5; i++) {
      const res = await svc.recordFailure('t1', 'WAHA', failure('RATE_LIMIT', '130429'));
      expect(res.suspended).toBe(false);
      expect(res.consecutiveFailures).toBe(0);
    }
    const snap = await svc.snapshot('t1', 'WAHA');
    expect(snap.state).toBe('HEALTHY');
    expect(snap.lastErrorCode).toBe('130429');
    expect(await svc.acquireSendPermission('t1', 'WAHA')).toBe('ALLOW');
  });

  it('CUTOFF → state tidak berubah sama sekali (HEALTHY maupun SUSPENDED)', async () => {
    await svc.recordFailure('t1', 'WAHA', down());
    const beforeHealthy = await svc.snapshot('t1', 'WAHA');
    await svc.recordFailure('t1', 'WAHA', failure('CUTOFF', 'WAHA_INTERNAL_CUTOFF'));
    expect(await svc.snapshot('t1', 'WAHA')).toEqual(beforeHealthy);

    await svc.recordFailure('t1', 'WAHA', down()); // kini SUSPENDED
    const beforeSuspended = await svc.snapshot('t1', 'WAHA');
    expect(beforeSuspended.state).toBe('SUSPENDED');
    await svc.recordFailure('t1', 'WAHA', failure('CUTOFF', 'WAHA_INTERNAL_CUTOFF'));
    expect(await svc.snapshot('t1', 'WAHA')).toEqual(beforeSuspended);
  });

  it('RECIPIENT_INVALID / CONTENT_REJECTED / UNKNOWN → counter tidak naik', async () => {
    await svc.recordFailure('t1', 'WAHA', down());
    for (const kind of ['RECIPIENT_INVALID', 'CONTENT_REJECTED', 'UNKNOWN'] as const) {
      const res = await svc.recordFailure('t1', 'WAHA', failure(kind));
      expect(res.consecutiveFailures).toBe(1);
      expect(res.suspended).toBe(false);
    }
    const snap = await svc.snapshot('t1', 'WAHA');
    expect(snap.consecutiveFailures).toBe(1);
    expect(snap.state).toBe('HEALTHY');
  });

  it('delegate tidak ada (mock global) → fail-open HEALTHY/ALLOW, tidak melempar', async () => {
    db.whatsappProviderHealth = undefined;
    expect((await svc.snapshot('t1', 'WAHA')).state).toBe('HEALTHY');
    expect(await svc.acquireSendPermission('t1', 'WAHA')).toBe('ALLOW');
    await expect(svc.recordFailure('t1', 'WAHA', down())).resolves.toEqual({
      suspended: false,
      consecutiveFailures: 0,
    });
    await expect(svc.confirmProbe('t1', 'WAHA')).resolves.toEqual({ recovered: false });
    await expect(svc.recordSuccess('t1', 'WAHA')).resolves.toBeUndefined();
    await expect(svc.rejectProbe('t1', 'WAHA')).resolves.toBeUndefined();
    await expect(svc.reset('t1', 'WAHA', 'admin', 'uji')).resolves.toBeUndefined();
  });

  it('delegate melempar Database offline → tetap HEALTHY/ALLOW, tidak melempar', async () => {
    control.offline = true;
    expect((await svc.snapshot('t1', 'WAHA')).state).toBe('HEALTHY');
    expect(await svc.acquireSendPermission('t1', 'WAHA')).toBe('ALLOW');
    await expect(svc.recordFailure('t1', 'WAHA', down())).resolves.toEqual({
      suspended: false,
      consecutiveFailures: 0,
    });
    await expect(svc.recordFailure('t1', 'WAHA', failure('RATE_LIMIT'))).resolves.toEqual({
      suspended: false,
      consecutiveFailures: 0,
    });
    await expect(svc.confirmProbe('t1', 'WAHA')).resolves.toEqual({ recovered: false });
    await expect(svc.recordSuccess('t1', 'WAHA')).resolves.toBeUndefined();
    await expect(svc.rejectProbe('t1', 'WAHA')).resolves.toBeUndefined();
    await expect(svc.reset('t1', 'WAHA', 'admin', 'uji')).resolves.toBeUndefined();
  });

  it('reset() → HEALTHY, counter 0, probe_claimed_at null', async () => {
    await suspendNow();
    const snap = await svc.snapshot('t1', 'WAHA');
    expect(await svc.acquireSendPermission('t1', 'WAHA', snap.probeAllowedAt!)).toBe('PROBE');

    await svc.reset('t1', 'WAHA', 'admin', 'pulihkan manual');
    const after = await svc.snapshot('t1', 'WAHA');
    expect(after.state).toBe('HEALTHY');
    expect(after.consecutiveFailures).toBe(0);
    expect(after.cooldownMinutes).toBe(30);
    const row = [...store.values()][0];
    expect(row.probe_claimed_at).toBeNull();
    expect(await svc.acquireSendPermission('t1', 'WAHA')).toBe('ALLOW');
  });

  it('tenant/provider terisolasi: suspend A tidak memengaruhi B atau provider lain', async () => {
    await suspendNow('tenant-a', 'WAHA');
    expect((await svc.snapshot('tenant-a', 'WAHA')).state).toBe('SUSPENDED');
    expect((await svc.snapshot('tenant-b', 'WAHA')).state).toBe('HEALTHY');
    expect((await svc.snapshot('tenant-a', 'WABA')).state).toBe('HEALTHY');
    expect(await svc.acquireSendPermission('tenant-b', 'WAHA')).toBe('ALLOW');
    expect(await svc.acquireSendPermission('tenant-a', 'WABA')).toBe('ALLOW');
    expect(await svc.acquireSendPermission('tenant-a', 'WAHA', new Date())).toBe('BLOCKED');
  });

  it('error unique saat race create ditangani tanpa melempar (retry increment)', async () => {
    control.raceNextCreate = true;
    const first = await svc.recordFailure('t1', 'WAHA', down());
    expect(first).toEqual({ suspended: false, consecutiveFailures: 1 });
    const second = await svc.recordFailure('t1', 'WAHA', down());
    expect(second.suspended).toBe(true);
    expect((await svc.snapshot('t1', 'WAHA')).state).toBe('SUSPENDED');
  });

  it('recordSuccess → counter reset ke 0 dan tetap HEALTHY', async () => {
    await svc.recordFailure('t1', 'WAHA', down());
    await svc.recordSuccess('t1', 'WAHA');
    const snap = await svc.snapshot('t1', 'WAHA');
    expect(snap.consecutiveFailures).toBe(0);
    expect(snap.state).toBe('HEALTHY');
    expect(snap.cooldownMinutes).toBe(30);
  });

  it('env FOLLOWUP_PROVIDER_SUSPEND_AFTER mengatur ambang suspend', async () => {
    process.env.FOLLOWUP_PROVIDER_SUSPEND_AFTER = '3';
    await svc.recordFailure('t1', 'WAHA', down());
    await svc.recordFailure('t1', 'WAHA', down());
    expect((await svc.snapshot('t1', 'WAHA')).state).toBe('HEALTHY');
    const third = await svc.recordFailure('t1', 'WAHA', down());
    expect(third.suspended).toBe(true);
  });
});
