import React from 'react';
import { MapPin, User } from 'lucide-react';
import type { DayCardLod } from '../../utils/calendarCardLod';
import { computeDayCardLod } from '../../utils/calendarCardLod';
import { getStaffColor } from '../../utils/staffColors';
import { getTreatmentCategoryMeta } from '../../utils/treatmentCategoryIcon';
import {
  resolveStaffId,
  staffShortName,
} from '../../utils/resolveStaffName';
import {
  selectCardLabels,
  type DayGridEvent,
  type TimelineReservationInput,
  type TimelineStaffInput,
} from '../../utils/staffTimeline';
import { ReservationStatusIcon } from './ReservationStatusIcon';

/**
 * DayEventCard — satu komponen kartu jadwal harian, dua varian:
 * - `rail`: kartu padat untuk panel kanan LiveChat (jam + nama bidan sebaris
 *   di pojok atas, nama pasien gelar-singkat, wilayah kecamatan+kota singkat).
 * - `grid`: kartu penuh untuk grid kalender/modal (ikon kategori, badge sesi,
 *   ikon status+bayar, wilayah + jarak, nama bidan di baris bawah).
 *
 * Data label per varian dipilih lewat `selectCardLabels` agar tidak ada
 * pemanggil yang lagi-lagi menerjemahkan nama/wilayah sendiri-sendiri.
 * Posisi (top/height/left/width) selalu dihitung pemanggil memakai
 * `toDayGridRect` — kartu ini hanya urusan isi dan interaksi.
 */
export interface DayEventCardProps {
  event: DayGridEvent;
  variant: 'rail' | 'grid';
  position: { topPx: number; heightPx: number; left: string; width: string };
  staffList: readonly TimelineStaffInput[];
  onSelect: (raw: TimelineReservationInput) => void;
  /** grid saja: tampilkan LOD ringkas (zoom compact). */
  compact?: boolean;
  /** grid saja: override LOD bawaan dari tinggi kartu. */
  lod?: DayCardLod;
}

export const DayEventCard: React.FC<DayEventCardProps> = ({
  event: ev,
  variant,
  position,
  staffList,
  onSelect,
  compact = false,
  lod,
}) => {
  const { nameLabel, areaLabel } = selectCardLabels(ev, variant);
  const staffColor = getStaffColor(resolveStaffId(ev.raw) || ev.staffId, [...staffList]);

  if (variant === 'rail') {
    const isPending = ev.status === 'pending';
    return (
      <button
        type="button"
        onClick={() => onSelect(ev.raw)}
        title={`${ev.startLabel}-${ev.endLabel} • ${ev.customerName} (${ev.staffName}) • ${ev.treatmentLabel}`}
        aria-label={`${ev.startLabel} ${ev.customerName}, terapis ${ev.staffName}${ev.areaLabel ? `, ${ev.areaLabel}` : ''}`}
        style={{
          top: `${position.topPx}px`,
          height: `${position.heightPx}px`,
          left: position.left,
          width: position.width,
        }}
        className={`absolute z-10 rounded-lg px-1.5 py-0.5 text-left overflow-hidden shadow-2xs cursor-pointer transition ${staffColor.card} ${
          isPending ? 'opacity-80 border-dashed' : ''
        }`}
      >
        <div className="flex flex-col gap-px leading-none">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[9px] font-mono font-bold truncate shrink-0">
              {ev.startLabel}-{ev.endLabel}
            </span>
            <span className="text-[9px] font-bold truncate opacity-90">
              {staffShortName(ev.staffName) || ev.staffName || 'Belum Assign'}
            </span>
          </div>
          <span className="text-[10px] font-bold truncate">{nameLabel}</span>
          {position.heightPx >= 36 && areaLabel && (
            <span className="text-[9px] truncate text-ink-3">{areaLabel}</span>
          )}
        </div>
      </button>
    );
  }

  // ---- Varian grid (modal & halaman Reservations) ----
  const raw = ev.raw as any;
  const categoryMeta = getTreatmentCategoryMeta(
    raw?.treatment_category || raw?.treatmentCategory || raw?.category
  );
  const CategoryIcon = categoryMeta?.Icon;
  const { showDetail, showArea } = lod ?? computeDayCardLod(position.heightPx);
  const isHold = ev.status === 'hold';
  const effectiveCardStyle = isHold
    ? 'bg-warning-soft border-2 border-dashed border-warning-line text-warning hover:bg-warning-soft/90'
    : staffColor.card;
  const sessionNumber = ev.sessionNumber ?? raw?.session_number ?? null;
  const totalSessions = ev.totalSessions ?? raw?.total_sessions ?? null;

  return (
    <div
      data-event-card="true"
      role="button"
      tabIndex={0}
      aria-label={`${ev.startLabel} ${ev.customerName}, terapis ${ev.staffName}${ev.areaLabel ? `, ${ev.areaLabel}` : ''}`}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(ev.raw);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(ev.raw);
        }
      }}
      style={{
        top: `${position.topPx}px`,
        height: `${position.heightPx}px`,
        left: position.left,
        width: position.width,
      }}
      className={`absolute z-10 p-1.5 sm:p-2.5 rounded-xl transition cursor-pointer shadow-md hover:shadow-lg hover:z-20 ring-1 ring-black/5 dark:ring-white/10 flex flex-col overflow-hidden focus-visible:outline-2 focus-visible:outline-accent focus-visible:z-30 ${effectiveCardStyle}`}
    >
      {compact ? (
        /* COMPACT DAY LOD */
        <div className="flex items-center justify-between gap-2 h-full">
          <div className="flex items-center space-x-1.5 min-w-0">
            <span className={`font-bold text-xs truncate ${isHold ? 'text-warning' : 'text-ink'}`}>
              {isHold ? `[HOLD] ${nameLabel}` : nameLabel}
            </span>
            <span className="text-[10px] font-mono font-bold opacity-80 shrink-0">
              {ev.startClockLabel}
            </span>
          </div>
          <div className="flex items-center space-x-1 shrink-0">
            {CategoryIcon && categoryMeta && (
              <span
                role="img"
                aria-label={categoryMeta.label}
                title={categoryMeta.label}
                className={`inline-flex items-center justify-center p-0.5 rounded-full ${staffColor.badge}`}
              >
                <CategoryIcon size={11} aria-hidden="true" />
              </span>
            )}
            <span className="text-[10px] font-semibold text-ink-2">
              {staffShortName(ev.staffNameFull) || 'Unassigned'}
            </span>
          </div>
        </div>
      ) : (
        /* STANDARD & DETAILED DAY LOD */
        <div className="flex flex-col h-full min-h-0 gap-0.5">
          <div className="flex items-center gap-1.5 min-w-0 shrink-0 overflow-hidden">
            <span className={`font-bold text-sm truncate min-w-0 ${isHold ? 'text-warning' : 'text-ink'}`}>
              {nameLabel}
            </span>
            <span className="text-[10px] font-mono font-bold opacity-80 shrink-0">
              {ev.startClockLabel}
            </span>
            {CategoryIcon && categoryMeta && (
              <span
                role="img"
                aria-label={categoryMeta.label}
                title={categoryMeta.label}
                className={`inline-flex items-center justify-center p-0.5 rounded-full shrink-0 ${staffColor.badge}`}
              >
                <CategoryIcon size={12} aria-hidden="true" />
              </span>
            )}
            {sessionNumber != null && totalSessions != null && (
              <span className="inline-flex items-center px-1.5 py-0.2 rounded-full text-[9px] font-bold bg-info-soft text-info shrink-0">
                Sesi {sessionNumber}/{totalSessions}
              </span>
            )}
            <ReservationStatusIcon status={ev.status} paid={ev.isPaid} />
          </div>

          {showDetail && (
            <p className="text-xs font-semibold opacity-95 truncate shrink-0">
              {ev.detailLabel}
            </p>
          )}

          {showArea && areaLabel && (
            <div className="flex items-center space-x-1 text-[11px] opacity-80 min-w-0 shrink-0">
              <MapPin size={11} className="shrink-0" />
              <span className="truncate" title={areaLabel}>
                {areaLabel}
                {ev.distanceKm !== null ? ` (${ev.distanceKm.toFixed(1)} km)` : ''}
              </span>
            </div>
          )}

          {/* Baris paling bawah = bidan penanggung jawab */}
          <div className="mt-auto flex items-center gap-1 min-w-0 shrink-0 text-[11px] font-bold">
            <User size={11} className="shrink-0 text-accent" />
            <span className="truncate" title={ev.staffNameFull || undefined}>
              {ev.staffNameFull || 'Belum ada terapis'}
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
