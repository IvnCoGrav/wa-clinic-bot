import React, { useEffect, useState } from 'react';
import { Award, Save } from 'lucide-react';
import { apiRequest } from '../../services/api';
import { useUiFeedback } from '../common/UiFeedback';
import { ToggleSwitch } from '../common/ToggleSwitch';

interface LoyaltyMilestone {
  treatmentNumber: number;
  discountPct: number;
}

interface LoyaltySettingsState {
  enabled: boolean;
  cycleLength: number;
  milestones: LoyaltyMilestone[];
  birthdayDiscountPct: number;
  birthdayMinTreatmentCount: number;
  includeLinkInInvoice: boolean;
}

const DEFAULT_STATE: LoyaltySettingsState = {
  enabled: false,
  cycleLength: 12,
  milestones: [
    { treatmentNumber: 4, discountPct: 10 },
    { treatmentNumber: 8, discountPct: 20 },
    { treatmentNumber: 12, discountPct: 30 },
  ],
  birthdayDiscountPct: 30,
  birthdayMinTreatmentCount: 4,
  includeLinkInInvoice: true,
};

/**
 * [AG] Panel pengaturan Loyalty Program di halaman Settings (tenant-aware via /api/admin/tenant-settings).
 */
export const LoyaltySettingsPanel: React.FC = () => {
  const { toast } = useUiFeedback();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [state, setState] = useState<LoyaltySettingsState>(DEFAULT_STATE);

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ success: boolean; data?: { loyalty?: Partial<LoyaltySettingsState> } }>(
        '/api/admin/tenant-settings'
      );
      if (res?.success && res.data?.loyalty) {
        const l = res.data.loyalty;
        setState({
          enabled: Boolean(l.enabled),
          cycleLength: l.cycleLength ?? 12,
          milestones: Array.isArray(l.milestones) && l.milestones.length > 0 ? l.milestones : DEFAULT_STATE.milestones,
          birthdayDiscountPct: l.birthdayDiscountPct ?? 30,
          birthdayMinTreatmentCount: l.birthdayMinTreatmentCount ?? 4,
          includeLinkInInvoice: l.includeLinkInInvoice !== false,
        });
      }
    } catch (err: any) {
      toast(`Gagal memuat setelan loyalty: ${err?.message || err}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await apiRequest<{ success: boolean; error?: string; errors?: string[] }>(
        '/api/admin/tenant-settings',
        {
          method: 'PATCH',
          body: JSON.stringify({
            loyalty: {
              enabled: state.enabled,
              cycleLength: state.cycleLength,
              milestones: state.milestones,
              birthdayDiscountPct: state.birthdayDiscountPct,
              birthdayMinTreatmentCount: state.birthdayMinTreatmentCount,
              includeLinkInInvoice: state.includeLinkInInvoice,
            },
          }),
        }
      );
      if (res?.success) {
        toast('Pengaturan Loyalty Program berhasil disimpan!', 'success');
        await load();
      } else {
        toast(res?.errors?.join(', ') || res?.error || 'Gagal menyimpan setelan loyalty.', 'error');
      }
    } catch (err: any) {
      toast(`Error menyimpan setelan loyalty: ${err?.message || err}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="bg-surface border border-divider rounded-2xl p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-[#008069] flex items-center justify-center shrink-0">
            <Award size={18} />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-ink">Loyalty Program &amp; Tracking Link</h3>
            <p className="text-xs text-ink-3">
              Atur diskon milestone (ke-4/8/12), syarat diskon ulang tahun anak, dan halaman tracking `/loyalty/:phone`.
            </p>
          </div>
        </div>
        <ToggleSwitch
          checked={state.enabled}
          onChange={(checked) => setState((prev) => ({ ...prev, enabled: checked }))}
          disabled={loading || saving}
          label={state.enabled ? 'Aktif' : 'Nonaktif'}
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
        <div>
          <label className="block font-semibold text-ink-2 mb-1">Panjang Siklus (Treatment)</label>
          <input
            type="number"
            min={1}
            max={100}
            value={state.cycleLength}
            disabled={loading || saving}
            onChange={(e) => setState((prev) => ({ ...prev, cycleLength: Math.max(1, Number(e.target.value) || 12) }))}
            className="w-full px-3 py-2 rounded-xl border border-divider bg-canvas text-ink"
          />
        </div>
        <div>
          <label className="block font-semibold text-ink-2 mb-1">Diskon Ulang Tahun (%)</label>
          <input
            type="number"
            min={1}
            max={100}
            value={state.birthdayDiscountPct}
            disabled={loading || saving}
            onChange={(e) =>
              setState((prev) => ({ ...prev, birthdayDiscountPct: Math.min(100, Math.max(1, Number(e.target.value) || 30)) }))
            }
            className="w-full px-3 py-2 rounded-xl border border-divider bg-canvas text-ink"
          />
        </div>
        <div>
          <label className="block font-semibold text-ink-2 mb-1">Min. Treatment Ulang Tahun</label>
          <input
            type="number"
            min={1}
            max={state.cycleLength}
            value={state.birthdayMinTreatmentCount}
            disabled={loading || saving}
            onChange={(e) =>
              setState((prev) => ({
                ...prev,
                birthdayMinTreatmentCount: Math.min(state.cycleLength, Math.max(1, Number(e.target.value) || 4)),
              }))
            }
            className="w-full px-3 py-2 rounded-xl border border-divider bg-canvas text-ink"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-divider">
        <label className="inline-flex items-center gap-2 text-xs text-ink-2 cursor-pointer">
          <input
            type="checkbox"
            checked={state.includeLinkInInvoice}
            disabled={loading || saving}
            onChange={(e) => setState((prev) => ({ ...prev, includeLinkInInvoice: e.target.checked }))}
          />
          <span>Sertakan link tracking loyalty di teks invoice manual</span>
        </label>
        <button
          type="button"
          onClick={handleSave}
          disabled={loading || saving}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#008069] hover:bg-[#00a884] text-white text-xs font-semibold transition-colors disabled:opacity-50"
        >
          <Save size={14} />
          {saving ? 'Menyimpan...' : 'Simpan Loyalty'}
        </button>
      </div>
    </section>
  );
};
