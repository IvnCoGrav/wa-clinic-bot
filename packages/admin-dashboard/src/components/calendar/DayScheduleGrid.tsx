import React, { useRef, useEffect, useMemo, useState } from 'react';
import { Reservation } from '../../types';
import { Plus, ChevronLeft, ChevronRight, Calendar as CalendarIcon } from 'lucide-react';
import { QuickSlotTarget, StaffOption } from './types';
import { useCalendarZoom } from '../../hooks/useCalendarZoom';
import { StaffColorLegend } from './StaffColorLegend';
import { DayEventCard } from './DayEventCard';
import { getWibDateKey, getWibHoursAndMinutes, getTodayWibDateKey } from '../../utils/dateWib';

interface DayScheduleGridProps {
  selectedDate: Date;
  reservations: Reservation[];
  onSelectReservation: (res: Reservation) => void;
  onQuickAdd: (target: QuickSlotTarget) => void;
  hideHeader?: boolean;
  /** Daftar bidan tenant — sumber warna kartu & lookup nama terapis. */
  staffList?: StaffOption[];
  onPrevDate?: () => void;
  onNextDate?: () => void;
  onToday?: () => void;
  onSelectDate?: (date: Date) => void;
}

import {
  computeNowTopPx,
  GRID_END_HOUR,
  GRID_START_HOUR,
} from '../../utils/calendarTimePosition';
import {
  formatHourLabel as formatHourLabelUtil,
  formatHourLabelLong,
} from '../../utils/calendarHourLabel';
import { buildDayGridEvents, toDayGridRect } from '../../utils/staffTimeline';
import { formatWib } from '../../utils/dateWib';

const HOURS = Array.from(
  { length: GRID_END_HOUR - GRID_START_HOUR },
  (_, i) => i + GRID_START_HOUR
); // 6am - 9pm

export const DayScheduleGrid: React.FC<DayScheduleGridProps> = ({
  selectedDate,
  reservations,
  onSelectReservation,
  onQuickAdd,
  hideHeader = false,
  staffList = [],
  onPrevDate,
  onNextDate,
  onToday,
  onSelectDate,
}) => {
  const zoomState = useCalendarZoom();
  const { hourHeight, zoomLevel, containerRef } = zoomState;

  const isDraggingRef = useRef(false);
  const dragStartRef = useRef({ x: 0, y: 0, scrollLeft: 0, scrollTop: 0 });

  /**
   * Fase 3 queue: penanda waktu sekarang. Diperbarui tiap menit dan SELALU
   * dibersihkan saat unmount (risiko kebocoran `setInterval`).
   * Jam diambil dari WIB, bukan jam perangkat, agar konsisten dengan posisi
   * jadwal yang juga dihitung dari WIB.
   */
  const [nowTick, setNowTick] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNowTick(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const nowWib = getWibHoursAndMinutes(nowTick);
  const isToday = getWibDateKey(selectedDate) === getTodayWibDateKey();
  const nowTopPx = isToday ? computeNowTopPx(nowWib.hours, nowWib.minutes, hourHeight) : null;

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.closest('button') || target.closest('[data-event-card]') || target.closest('input') || target.closest('a')) {
      return;
    }
    const container = containerRef.current;
    if (!container) return;

    isDraggingRef.current = true;
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      scrollLeft: container.scrollLeft,
      scrollTop: container.scrollTop,
    };
    container.setPointerCapture?.(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current) return;
    const container = containerRef.current;
    if (!container) return;

    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;

    container.scrollLeft = dragStartRef.current.scrollLeft - dx;
    container.scrollTop = dragStartRef.current.scrollTop - dy;
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    const container = containerRef.current;
    if (container) {
      try {
        // Pelepasan capture opsional; pointer bisa sudah lepas sendiri.
        container.releasePointerCapture?.(e.pointerId);
      } catch (_) {}
    }
  };

  const isSameDay = (d1: Date, d2: Date) => {
    return getWibDateKey(d1) === getWibDateKey(d2);
  };

  const formatHourLabel = formatHourLabelUtil;

  const dayDateFormatted = formatWib(selectedDate, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  });

  // Auto-scroll ke jam jadwal paling awal hari ini atau jam 8 pagi
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const dayAppointments = reservations.filter((r) => {
      if (!r.booking_date) return false;
      return isSameDay(new Date(r.booking_date), selectedDate);
    });

    let targetHour = 8;
    if (dayAppointments.length > 0) {
      const earliestHour = Math.min(
        ...dayAppointments.map((r) => getWibHoursAndMinutes(r.booking_date!).hours)
      );
      targetHour = Math.max(GRID_START_HOUR, Math.min(earliestHour, 18));
    }

    const hourIndex = Math.max(0, targetHour - GRID_START_HOUR);
    const targetTop = Math.max(0, hourIndex * hourHeight - 20);
    const maxTop = el.scrollHeight - el.clientHeight;
    el.scrollTop = Math.min(targetTop, Math.max(0, maxTop));
  }, [reservations, selectedDate, hourHeight]);

  const minCardHeight = zoomLevel === 'compact' ? 36 : 52;

  // Satu mesin layout bersama sidebar LiveChat: clustering + lane di
  // `buildDayGridEvents`, konversi menit→px di `toDayGridRect`.
  const dayEvents = useMemo(
    () =>
      buildDayGridEvents({
        reservations,
        staffList,
        dateKey: getWibDateKey(selectedDate),
        gridStartHour: GRID_START_HOUR,
        gridEndHour: GRID_END_HOUR,
        // Halaman Reservations: pertahankan perilaku lama grid — cancelled
        // tetap tampil bila admin memfilter status=cancelled. (Modal tidak
        // terpengaruh: hook-nya sudah menyaring cancelled sebelum ke sini.)
        includeCancelledRejected: true,
      }),
    [reservations, staffList, selectedDate]
  );

  return (
    <div className={`${hideHeader ? 'flex-1 min-h-0' : 'bg-surface rounded-none border-y border-x-0 border-divider shadow-xs sm:rounded-2xl sm:border-x'} overflow-visible sm:overflow-hidden flex flex-col relative group/calendar`}>
      {/* Sticky Day Header Banner: Tanggal (Kiri) & View Hari Itu (Kanan) */}
      {!hideHeader && (
        <div className="sticky top-[calc(3rem+env(safe-area-inset-top,0px))] md:top-[calc(3.25rem+env(safe-area-inset-top,0px))] z-30 px-3 py-2 sm:px-4 sm:py-2.5 border-b border-divider bg-surface/95 dark:bg-surface/95 flex items-center justify-between gap-2 shrink-0 shadow-xs">
          {/* Sisi Kiri: Tanggal */}
          <div className="min-w-0 pr-1">
            <h3 className="font-extrabold text-xs sm:text-base text-ink capitalize tracking-tight truncate">
              <span className="sm:hidden">
                {formatWib(selectedDate, {
                  weekday: 'short',
                  day: 'numeric',
                  month: 'short',
                  year: 'numeric',
                  timeZone: 'Asia/Jakarta',
                })}
              </span>
              <span className="hidden sm:inline">
                {dayDateFormatted}
              </span>
            </h3>
            <p className="hidden sm:block text-[11px] text-ink-3">
              Agenda jadwal kunjungan &amp; perawatan harian
            </p>
          </div>

          {/* Sisi Kanan: View Hari Itu (< Hari Ini > [📅]) */}
          {onPrevDate && onNextDate && onToday && onSelectDate && (
            <div className="flex items-center space-x-1 bg-fill-1 dark:bg-fill-2 p-0.5 rounded-lg border border-divider shrink-0">
              <button
                type="button"
                onClick={onPrevDate}
                className="p-1 rounded-md bg-surface text-ink hover:bg-fill-2 dark:hover:bg-fill-1 shadow-2xs transition-colors cursor-pointer touch-manipulation"
                title="Hari Sebelumnya"
                aria-label="Hari Sebelumnya"
              >
                <ChevronLeft size={14} />
              </button>
              <button
                type="button"
                onClick={onToday}
                className="px-2 py-0.5 rounded-md bg-surface text-[11px] font-bold text-ink shadow-2xs transition-colors cursor-pointer whitespace-nowrap touch-manipulation"
              >
                Hari Ini
              </button>
              <button
                type="button"
                onClick={onNextDate}
                className="p-1 rounded-md bg-surface text-ink hover:bg-fill-2 dark:hover:bg-fill-1 shadow-2xs transition-colors cursor-pointer touch-manipulation"
                title="Hari Berikutnya"
                aria-label="Hari Berikutnya"
              >
                <ChevronRight size={14} />
              </button>
              <div className="relative flex items-center">
                <input
                  type="date"
                  value={getWibDateKey(selectedDate)}
                  onChange={(e) => {
                    if (e.target.value) {
                      const [y, m, d] = e.target.value.split('-').map(Number);
                      onSelectDate(new Date(y, m - 1, d));
                    }
                  }}
                  className="absolute inset-0 opacity-0 w-full h-full cursor-pointer z-10"
                  title="Pilih Tanggal Spesifik"
                  aria-label="Pilih Tanggal Spesifik"
                />
                <button
                  type="button"
                  className="p-1 rounded-md bg-surface hover:bg-accent-soft text-ink-2 hover:text-accent shadow-2xs transition-colors cursor-pointer touch-manipulation"
                  title="Pilih Tanggal Spesifik"
                  aria-label="Pilih Tanggal Spesifik"
                >
                  <CalendarIcon size={13} />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Legenda warna per bidan (hanya tampil bila daftar bidan tersedia) */}
      {!hideHeader && <StaffColorLegend staffList={staffList} />}

      {/* Hourly Timeline with Continuous Multi-Hour Column Canvas */}
      <div
        ref={containerRef}
        data-horizontal-scroll="true"
        data-no-swipe-back="true"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className={`${hideHeader ? 'flex-1 min-h-0' : 'max-h-[720px]'} overflow-y-auto select-none cursor-grab active:cursor-grabbing`}
        style={{ touchAction: 'pan-y', overscrollBehaviorY: 'auto' }}
      >
        <div
          className="grid grid-cols-[28px_1fr] sm:grid-cols-[44px_1fr] divide-x divide-divider relative"
          style={{ height: `${HOURS.length * hourHeight}px`, minHeight: `${HOURS.length * hourHeight}px` }}
        >
          {/* Hour Label Column (Sticky left) */}
          <div className="sticky left-0 z-20 divide-y divide-divider border-r border-divider shadow-[2px_0_5px_rgba(0,0,0,0.06)] dark:shadow-[2px_0_5px_rgba(0,0,0,0.3)]">
            {HOURS.map((hour) => {
              const isOp = hour >= 8 && hour <= 17 && hour !== 12;
              return (
                <div
                  key={hour}
                  style={{ height: `${hourHeight}px` }}
                  className={`py-1 sm:py-2 text-right pl-0 pr-0.5 text-[10px] sm:text-xs font-semibold font-mono tabular-nums select-none flex items-start justify-end ${isOp ? 'bg-surface-2 text-ink-3' : 'bg-app text-ink-3 italic'}`}
                >
                  <span title={formatHourLabelLong(hour)}>{formatHourLabel(hour)}</span>
                </div>
              );
            })}
          </div>

          {/* Continuous Day Column */}
          <div className="relative divide-y divide-divider">
            {/* Background Hourly Slot Grids & Hover Add Buttons */}
            {HOURS.map((hour) => {
              const isOp = hour >= 8 && hour <= 17 && hour !== 12;
              return (
                <div
                  key={hour}
                  style={{ height: `${hourHeight}px` }}
                  className={`relative group/slot transition-colors ${
                    isOp
                      ? 'hover:bg-accent-soft/30 bg-surface'
                      : 'bg-app'
                  }`}
                >
                  <button
                    onClick={() => onQuickAdd({ date: selectedDate, hour })}
                    className={`w-full h-full absolute inset-0 z-0 border border-transparent text-xs font-semibold flex items-center justify-center space-x-1.5 transition opacity-0 group-hover/slot:opacity-100 cursor-pointer ${
                      isOp
                        ? 'hover:border-dashed hover:border-accent hover:bg-accent-soft/40 hover:text-accent'
                        : 'hover:border-dashed hover:border-divider hover:bg-fill-1 hover:text-ink-2 text-ink-3'
                    }`}
                    title={isOp ? `Tambah Jadwal pada jam ${formatHourLabelLong(hour)}` : `Jam non-operasional ${formatHourLabelLong(hour)}`}
                  >
                    <Plus size={14} className="transform scale-90 group-hover/slot:scale-110 transition-transform" />
                    <span>{isOp ? '+ Tambah Jadwal' : 'Non-ops'}</span>
                  </button>
                </div>
              );
            })}

            {/* Penanda waktu sekarang (Fase 3 queue) — digambar DI DALAM kolom hari
             * agar tidak menimpa gutter jam, dan `top` terikat `hourHeight` (zoom). */}
            {nowTopPx !== null && (
              <div
                className="absolute left-0 right-0 z-30 pointer-events-none flex items-center"
                style={{ top: `${nowTopPx}px` }}
                aria-hidden="true"
              >
                <div className="w-2 h-2 rounded-full bg-danger -ml-1 shrink-0" />
                <div className="flex-1 border-t-2 border-danger" />
              </div>
            )}

            {/* Absolute Continuous Event Blocks Spanning Multi-Hours */}
            {dayEvents.map((ev) => {
              const rect = toDayGridRect(ev, {
                hourHeight,
                gridStartHour: GRID_START_HOUR,
                minHeightPx: minCardHeight,
                insetBottomPx: 4,
              });
              const evWidth =
                ev.laneCount > 1
                  ? `calc(${100 / ev.laneCount}% - 8px)`
                  : 'calc(100% - 12px)';
              const evLeft =
                ev.laneCount > 1
                  ? `calc(${(ev.laneIndex * 100) / ev.laneCount}% + 4px)`
                  : '6px';
              return (
                <DayEventCard
                  key={ev.id}
                  event={ev}
                  variant="grid"
                  compact={zoomLevel === 'compact'}
                  staffList={staffList}
                  position={{ topPx: rect.topPx + 2, heightPx: rect.heightPx, left: evLeft, width: evWidth }}
                  onSelect={(raw) => onSelectReservation(raw as Reservation)}
                />
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
