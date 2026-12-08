import { describe, it, expect } from 'vitest';
import {
  parseTenantSettingsPatch,
  applyTenantSettingsPatch,
} from '../../src/config/tenant-settings.config';

describe('tenant settings — wahaMonitor (tenant-aware)', () => {
  it('menerima ambang inboundSilenceMinutes yang valid', () => {
    const res = parseTenantSettingsPatch({ wahaMonitor: { inboundSilenceMinutes: 45 } });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.patch.wahaMonitor).toEqual({ inboundSilenceMinutes: 45 });
  });

  it('menolak ambang di luar batas aman / bukan angka', () => {
    const low = parseTenantSettingsPatch({ wahaMonitor: { inboundSilenceMinutes: 4 } });
    expect(low.ok).toBe(false);
    if (!low.ok) expect(low.errors.join(' ')).toMatch(/wahaMonitor\.inboundSilenceMinutes/);

    const high = parseTenantSettingsPatch({ wahaMonitor: { inboundSilenceMinutes: 2000 } });
    expect(high.ok).toBe(false);

    const text = parseTenantSettingsPatch({ wahaMonitor: { inboundSilenceMinutes: '45' } });
    expect(text.ok).toBe(false);
  });

  it('menolak kunci tak dikenal di section wahaMonitor', () => {
    const res = parseTenantSettingsPatch({ wahaMonitor: { spam: true } });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors.join(' ')).toMatch(/wahaMonitor\.spam: kunci tidak dikenal/);
  });

  it('merge patch tanpa menghapus setelan wahaMonitor lain', () => {
    const next = applyTenantSettingsPatch(
      { wahaMonitor: { inboundSilenceMinutes: 30, catatan: 'x' } },
      { wahaMonitor: { inboundSilenceMinutes: 90 } }
    );
    expect(next.wahaMonitor).toEqual({ inboundSilenceMinutes: 90, catatan: 'x' });
  });
});
