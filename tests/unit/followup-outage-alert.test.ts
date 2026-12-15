import { describe, it, expect, vi, beforeEach } from 'vitest';

// Fake delegate in-memory minimal untuk operasi yang dipakai
// WhatsappProviderHealthService pada jalur alert: findUnique, upsert,
// update, updateMany (termasuk pencocokan null untuk klaim last_alerted_at).
const { db, store, fakeDelegate, alertControl } = vi.hoisted(() => {
  const store = new Map<string, any>();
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

  function matches(row: any, where: any): boolean {
    for (const [k, v] of Object.entries(where ?? {})) {
      if (v === null) {
        if (row[k] !== null && row[k] !== undefined) return false;
      } else if (row[k] !== v) {
        return false;
      }
    }
    return true;
  }

  function uniqueKeys(where: any) {
    const u = (where as any)?.tenant_id_provider;
    return { tenantId: String(u?.tenant_id), provider: String(u?.provider) };
  }

  const fakeDelegate: any = {
    findUnique: async ({ where }: any) => {
      const { tenantId, provider } = uniqueKeys(where);
      const row = store.get(keyOf(tenantId, provider));
      return row ? { ...row } : null;
    },
    upsert: async ({ where, update, create }: any) => {
      const { tenantId, provider } = uniqueKeys(where);
      const key = keyOf(tenantId, provider);
      const existing = store.get(key);
      if (existing) {
        applyData(existing, update);
        return { ...existing };
      }
      const row = { ...defaults(tenantId, provider), ...create };
      store.set(key, row);
      return { ...row };
    },
    update: async ({ where, data }: any) => {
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

  const alertControl: { calls: any[]; throwNext: boolean } = { calls: [], throwNext: false };

  const db: any = { whatsappProviderHealth: fakeDelegate };
  return { db, store, fakeDelegate, alertControl };
});

vi.mock('../../src/db/client', () => ({ prisma: db }));

vi.mock('../../src/services/alert.service', () => ({
  AlertSeverity: { CRITICAL: 'CRITICAL', WARNING: 'WARNING', INFO: 'INFO' },
  AlertType: {
    FOLLOWUP_PROVIDER_DOWN: 'FOLLOWUP_PROVIDER_DOWN',
    FOLLOWUP_PROVIDER_RECOVERED: 'FOLLOWUP_PROVIDER_RECOVERED',
  },
  AlertService: class {
    async notifyAlert(payload: any) {
      alertControl.calls.push(payload);
      if (alertControl.throwNext) {
        alertControl.throwNext = false;
        throw new Error('Telegram mati');
      }
      return { sent: true, throttled: false, channel: 'console' as const };
    }
  },
}));

import { WhatsappProviderHealthService } from '../../src/services/whatsapp-provider-health.service';
import type { NormalizedSendFailure } from '../../src/integrations/whatsapp/send-failure';

const svc = new WhatsappProviderHealthService();

function down(code = 'WAHA_500'): NormalizedSendFailure {
  return { kind: 'PROVIDER_DOWN', code, message: 'provider down', retryable: true };
}

async function suspendEpisode(tenantId = 't1', provider: 'WAHA' | 'WABA' = 'WAHA') {
  await svc.recordFailure(tenantId, provider, down());
  return svc.recordFailure(tenantId, provider, down());
}

const callsOf = (type: string) => alertControl.calls.filter((c) => c.type === type);
const rowOf = (tenantId = 't1', provider = 'WAHA') => store.get(`${tenantId}|${provider}`);

describe('followup-outage-alert (alert transisi episode provider)', () => {
  beforeEach(() => {
    store.clear();
    alertControl.calls.length = 0;
    alertControl.throwNext = false;
    db.whatsappProviderHealth = fakeDelegate;
    delete process.env.FOLLOWUP_PROVIDER_SUSPEND_AFTER;
  });

  it('5 kegagalan PROVIDER_DOWN beruntun → tepat 1 alert FOLLOWUP_PROVIDER_DOWN (WARNING)', async () => {
    let last: any;
    for (let i = 0; i < 5; i++) {
      last = await svc.recordFailure('t1', 'WAHA', down());
    }
    expect(last.suspended).toBe(true);

    const alerts = callsOf('FOLLOWUP_PROVIDER_DOWN');
    expect(alerts).toHaveLength(1);
    expect(alerts[0].severity).toBe('WARNING');
    expect(alerts[0].metadata).toMatchObject({
      tenantId: 't1',
      provider: 'WAHA',
      lastErrorCode: 'WAHA_500',
      lastErrorClass: 'PROVIDER_DOWN',
    });
    expect(alerts[0].metadata.consecutiveFailures).toBeGreaterThanOrEqual(2);
    expect(rowOf().last_alerted_at).not.toBeNull();
  });

  it('probe gagal (rejectProbe) → tidak ada alert baru', async () => {
    await suspendEpisode();
    expect(callsOf('FOLLOWUP_PROVIDER_DOWN')).toHaveLength(1);

    await svc.rejectProbe('t1', 'WAHA');
    await svc.rejectProbe('t1', 'WAHA');

    expect(callsOf('FOLLOWUP_PROVIDER_DOWN')).toHaveLength(1);
    expect(callsOf('FOLLOWUP_PROVIDER_RECOVERED')).toHaveLength(0);
    expect(alertControl.calls).toHaveLength(1);
  });

  it('recovery (confirmProbe recovered) → tepat 1 alert FOLLOWUP_PROVIDER_RECOVERED severity INFO', async () => {
    await suspendEpisode();
    const res = await svc.confirmProbe('t1', 'WAHA');
    expect(res).toEqual({ recovered: true });

    const recovered = callsOf('FOLLOWUP_PROVIDER_RECOVERED');
    expect(recovered).toHaveLength(1);
    expect(recovered[0].severity).toBe('INFO');
    expect(recovered[0].metadata).toMatchObject({ tenantId: 't1', provider: 'WAHA' });
    // Penanda alert dikosongkan agar episode berikutnya bisa alert lagi.
    expect(rowOf().last_alerted_at).toBeNull();

    // Confirm kedua saat sudah HEALTHY bukan recovery baru.
    expect(await svc.confirmProbe('t1', 'WAHA')).toEqual({ recovered: false });
    expect(callsOf('FOLLOWUP_PROVIDER_RECOVERED')).toHaveLength(1);
  });

  it('setelah recovery, suspend episode berikutnya → alert DOWN terkirim lagi', async () => {
    await suspendEpisode();
    expect(callsOf('FOLLOWUP_PROVIDER_DOWN')).toHaveLength(1);

    await svc.confirmProbe('t1', 'WAHA');
    expect(callsOf('FOLLOWUP_PROVIDER_RECOVERED')).toHaveLength(1);

    await suspendEpisode();
    expect(callsOf('FOLLOWUP_PROVIDER_DOWN')).toHaveLength(2);
    expect(rowOf().last_alerted_at).not.toBeNull();
  });

  it('notifyAlert melempar → recordFailure tetap resolve { suspended: true }', async () => {
    alertControl.throwNext = true;
    await svc.recordFailure('t1', 'WAHA', down());
    const res = await svc.recordFailure('t1', 'WAHA', down());
    expect(res).toEqual({ suspended: true, consecutiveFailures: 2 });
    expect((await svc.snapshot('t1', 'WAHA')).state).toBe('SUSPENDED');
  });

  it('delegate tanpa updateMany (mock lama) → tidak melempar (fail-open)', async () => {
    db.whatsappProviderHealth = {
      findUnique: fakeDelegate.findUnique,
      upsert: fakeDelegate.upsert,
    };
    await expect(svc.recordFailure('t1', 'WAHA', down())).resolves.toEqual({
      suspended: false,
      consecutiveFailures: 1,
    });
    await expect(svc.recordFailure('t1', 'WAHA', down())).resolves.toBeDefined();
    await expect(svc.confirmProbe('t1', 'WAHA')).resolves.toBeDefined();
    await expect(svc.reset('t1', 'WAHA', 'admin', 'uji')).resolves.toBeUndefined();
  });
});
