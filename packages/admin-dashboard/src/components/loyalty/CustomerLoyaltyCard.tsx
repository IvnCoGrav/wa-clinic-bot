import React, { useState } from 'react';
import { Award, Copy, Settings2 } from 'lucide-react';
import { useCustomerLoyalty } from '../../hooks/useCustomerLoyalty';
import { useUiFeedback } from '../common/UiFeedback';
import { buildLoyaltyTrackingUrl } from '../../utils/loyaltyUrl';

interface CustomerLoyaltyCardProps {
  customerId?: string | null;
  customerPhone?: string | null;
}

/**
 * [AG] Ringkasan kartu loyalty di panel detail customer + tombol salin link & adjust kartu offline.
 */
export const CustomerLoyaltyCard: React.FC<CustomerLoyaltyCardProps> = ({
  customerId,
  customerPhone,
}) => {
  const { toast } = useUiFeedback();
  const { summary, loading, adjustBaseline } = useCustomerLoyalty(customerId);
  const [editing, setEditing] = useState(false);
  const [offsetInput, setOffsetInput] = useState('0');
  const [notesInput, setNotesInput] = useState('');
  const [usedSlots, setUsedSlots] = useState<Array<{ discountPct: number; treatmentNumber: number; redemptionType: 'milestone' | 'birthday' }>>([]);
  const [saving, setSaving] = useState(false);

  if (!customerId || (loading && !summary)) return null;
  if (!summary || !summary.state.enabled) return null;

  const s = summary.state;
  const trackingUrl = buildLoyaltyTrackingUrl(customerPhone || summary.phone);

  const handleCopyLink = async () => {
    if (!trackingUrl) {
      toast('Nomor HP belum tersedia untuk link loyalty.', 'info');
      return;
    }
    try {
      await navigator.clipboard.writeText(trackingUrl);
      toast('Link kartu loyalty disalin ke clipboard!', 'success');
    } catch {
      toast('Gagal menyalin link loyalty.', 'error');
    }
  };

  const openEditor = () => {
    setOffsetInput(String(s.offset ?? 0));
    setNotesInput(summary.notes ?? '');
    setUsedSlots([]);
    setEditing((prev) => !prev);
  };

  const toggleUsedSlot = (slot: { discountPct: number; treatmentNumber: number; redemptionType: 'milestone' | 'birthday' }) => {
    setUsedSlots((prev) =>
      prev.some((p) => p.discountPct === slot.discountPct && p.treatmentNumber === slot.treatmentNumber)
        ? prev.filter((p) => !(p.discountPct === slot.discountPct && p.treatmentNumber === slot.treatmentNumber))
        : [...prev, slot]
    );
  };

  const handleSaveBaseline = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedOffset = parseInt(offsetInput, 10);
    if (!Number.isFinite(parsedOffset)) {
      toast('Offset harus berupa angka bulat.', 'error');
      return;
    }
    setSaving(true);
    try {
      await adjustBaseline({
        offset: parsedOffset,
        notes: notesInput.trim() || null,
        usedOfflineSlots: usedSlots,
      });
      toast('Baseline kartu loyalty offline disimpan.', 'success');
      setEditing(false);
    } catch (err: any) {
      toast(err?.message || 'Gagal menyimpan baseline loyalty.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-xl border border-divider bg-surface p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-bold text-ink">
          <Award size={14} className="text-[#008069]" />
          <span>Kartu Loyalty (Siklus {s.currentCycle})</span>
        </div>
        <span className="text-xs font-extrabold text-[#008069]">
          {s.completedInCycle} / {s.cycleLength}
        </span>
      </div>

      <div className="w-full h-1.5 rounded-full bg-fill-1 overflow-hidden">
        <div
          className="h-full bg-[#008069] rounded-full transition-all"
          style={{ width: `${Math.min(100, Math.round((s.completedInCycle / Math.max(1, s.cycleLength)) * 100))}%` }}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-ink-3">
        <span>
          Sisa pool: {s.remainingPool.length > 0 ? s.remainingPool.map((p) => `${p}%`).join(', ') : 'Habis'}
        </span>
        <span>Ultah: {s.birthdayDisplay || '-'}</span>
      </div>
      {summary.referenceDateBasis === 'current_month' && (
        <div className="text-[10px] text-ink-3 italic">Status ultah berdasarkan bulan saat ini (belum ada booking mendatang).</div>
      )}

      {s.nextDiscount && (
        <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 rounded-lg px-2.5 py-1.5">
          Kunjungan ke-{s.nextTreatmentNumber} berhak diskon {s.nextDiscount.discountPct}% ({s.nextDiscount.reason})
        </div>
      )}

      <div className="flex flex-wrap gap-1.5 pt-1">
        <button
          type="button"
          onClick={handleCopyLink}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-[#008069] text-white hover:bg-[#00a884] transition-colors"
        >
          <Copy size={12} />
          Salin Link
        </button>
        <button
          type="button"
          onClick={openEditor}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border border-divider bg-fill-1 text-ink hover:bg-fill-2 transition-colors"
        >
          <Settings2 size={12} />
          Kartu Offline
        </button>
      </div>

      {editing && (
        <form onSubmit={handleSaveBaseline} className="pt-2 border-t border-divider space-y-2 text-xs">
          <div>
            <label className="block text-[11px] font-semibold text-ink-2 mb-1">
              Offset Treatment Kartu Lama (saat ini: {s.offset})
            </label>
            <input
              type="number"
              value={offsetInput}
              onChange={(e) => setOffsetInput(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-lg border border-divider bg-canvas text-ink text-xs"
            />
          </div>
          <div>
            <span className="block text-[11px] font-semibold text-ink-2 mb-1">
              Tandai voucher yang sudah dipakai di kartu fisik:
            </span>
            <div className="flex flex-wrap gap-2">
              {(s.milestones ?? []).map((m) => {
                const slot = { discountPct: m.discountPct, treatmentNumber: m.treatmentNumber, redemptionType: 'milestone' as const };
                return (
                  <label key={`${m.treatmentNumber}-${m.discountPct}`} className="inline-flex items-center gap-1 text-[11px] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={usedSlots.some((p) => p.discountPct === m.discountPct && p.treatmentNumber === m.treatmentNumber)}
                      onChange={() => toggleUsedSlot(slot)}
                    />
                    <span>{m.discountPct}% (ke-{m.treatmentNumber})</span>
                  </label>
                );
              })}
            </div>
          </div>
          <div>
            <input
              type="text"
              placeholder="Catatan migrasi kartu (opsional)"
              value={notesInput}
              onChange={(e) => setNotesInput(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-lg border border-divider bg-canvas text-ink text-xs"
            />
          </div>
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="px-2.5 py-1 rounded-lg border border-divider text-[11px]"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-2.5 py-1 rounded-lg bg-[#008069] text-white text-[11px] font-semibold disabled:opacity-50"
            >
              {saving ? 'Menyimpan...' : 'Simpan'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
