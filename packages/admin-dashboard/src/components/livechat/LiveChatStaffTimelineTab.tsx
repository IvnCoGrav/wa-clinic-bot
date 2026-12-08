import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { apiRequest } from '../../services/api';
import { SkeletonRows } from '../ui/StateViews';
import {
  formatWibDate,
  getTodayWibDateKey,
  getWibDateKey,
  getWibHoursAndMinutes,
} from '../../utils/dateWib';
import {
  computeNowTopPx,
  GRID_END_HOUR,
  GRID_START_HOUR,
} from '../../utils/calendarTimePosition';
import { getStaffColor } from '../../utils/staffColors';
import { staffShortName } from '../../utils/resolveStaffName';
import {
  buildDayGridEvents,
  type TimelineReservationInput,
  type TimelineStaffInput,
} from '../../utils/staffTimeline';

export interface LiveChatStaffTimelineTabProps {
  staffList: TimelineStaffInput[];
  onSelectReservation: (res: any) => void;
  /** Aktifkan fetch hanya saat tab Timeline terbuka (lazy-load). */
  isActive: boolean;
  /** Pemicu background refresh otomatis saat ada event reservasi baru/diubah (SSE/lokal). */
  refreshKey?: number;
}

const HOUR_HEIGHT = 52; // px per jam (padat namun terbaca di sidebar 320px)
const HOURS = Array.from(
  { length: GRID_END_HOUR - GRID_START_HOUR },
  (_, i) => i + GRID_START_HOUR
);

function shiftWibDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(y, m - 1, d, 12, 0, 0);
  dt.setDate(dt.getDate() + deltaDays);
  return getWibDateKey(dt);
}

export const LiveChatStaffTimelineTab: React.FC<LiveChatStaffTimelineTabProps> = ({
  staffList,
  onSelectReservation,
  isActive,
  refreshKey = 0,
}) => {
  const todayKey = getTodayWibDateKey();
  const [dateKey, setDateKey] = useState<string>(todayKey);
  const [selectedStaffId, setSelectedStaffId] = useState<string>('all');
  const [reservations, setReservations] = useState<TimelineReservationInput[]>([]);
  const [operationalHours, setOperationalHours] = useState<{
    startHourWib: number;
    endHourWib: number;
  }>({
    startHourWib: 8,
    endHourWib: 18,
  });
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [hasLoadedSettings, setHasLoadedSettings] = useState<boolean>(false);
  const gridScrollRef = useRef<HTMLDivElement>(null);

  // Penanda waktu sekarang WIB (diperbarui tiap menit, dibersihkan saat unmount)
  const [nowTick, setNowTick] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNowTick(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const nowWib = getWibHoursAndMinutes(nowTick);
  const isToday = dateKey === getTodayWibDateKey();
  const nowTopPx = isToday
    ? computeNowTopPx(nowWib.hours, nowWib.minutes, HOUR_HEIGHT)
    : null;

  const loadOperationalHours = useCallback(async () => {
    if (hasLoadedSettings) return;
    try {
      const res: any = await apiRequest('/api/admin/tenant-settings');
      const op = res?.data?.operationalHours || res?.operationalHours;
      if (op && typeof op.startHourWib === 'number' && typeof op.endHourWib === 'number') {
        setOperationalHours({
          startHourWib: op.startHourWib,
          endHourWib: op.endHourWib,
        });
      }
      setHasLoadedSettings(true);
    } catch {
      // Gunakan default jam operasional bila gagal memuat setelan tenant.
    }
  }, [hasLoadedSettings]);

  const loadReservations = useCallback(
    async (targetDate: string, signal?: AbortSignal, silent = false) => {
      if (!silent) setLoading(true);
      setError(null);
      try {
        const res: any = await apiRequest(
          `/api/admin/reservations?startDate=${targetDate}&endDate=${targetDate}&status=all&pageSize=200`
        );
        if (signal?.aborted) return;
        const list = res?.data || res?.reservations || res?.rows || res?.data?.data || [];
        setReservations(Array.isArray(list) ? list : []);
      } catch (err: any) {
        if (signal?.aborted) return;
        if (!silent) {
          setError(err?.message || 'Gagal memuat jadwal bidan.');
          setReservations([]);
        }
      } finally {
        if (!signal?.aborted && !silent) setLoading(false);
      }
    },
    []
  );

  const prevDateRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isActive) return;
    const controller = new AbortController();
    const isSameDateSilent = prevDateRef.current === dateKey && reservations.length > 0;
    prevDateRef.current = dateKey;
    void loadOperationalHours();
    void loadReservations(dateKey, controller.signal, isSameDateSilent);
    return () => controller.abort();
  }, [isActive, dateKey, refreshKey, loadOperationalHours, loadReservations]);

  // Auto-scroll ke garis waktu sekarang saat tab aktif & melihat hari ini
  useEffect(() => {
    if (!isActive || !isToday || nowTopPx === null) return;
    const el = gridScrollRef.current;
    if (!el) return;
    el.scrollTo({ top: Math.max(0, nowTopPx - 90), behavior: 'smooth' });
  }, [isActive, isToday, dateKey]);

  const filteredReservations = useMemo(() => {
    if (selectedStaffId === 'all') return reservations;
    return reservations.filter(
      (r) => (r.assigned_staff_id || r.assigned_staff?.id) === selectedStaffId
    );
  }, [reservations, selectedStaffId]);

  const events = useMemo(
    () =>
      buildDayGridEvents({
        reservations: filteredReservations,
        staffList,
        dateKey,
        gridStartHour: GRID_START_HOUR,
        gridEndHour: GRID_END_HOUR,
      }),
    [filteredReservations, staffList, dateKey]
  );

  const dateLabel = useMemo(
    () =>
      formatWibDate(`${dateKey}T12:00:00+07:00`, {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
      }),
    [dateKey]
  );

  const staffForColors = useMemo(
    () => staffList.map((s) => ({ id: s.id, name: s.name })),
    [staffList]
  );

  return (
    <div className="flex flex-col h-full min-h-0 text-xs text-ink">
      {/* Header Kontrol Tanggal + Filter Bidan */}
      <div className="p-2.5 pb-2 border-b border-divider space-y-2 shrink-0 bg-surface">
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1 flex-1 min-w-0">
            <button
              type="button"
              onClick={() => setDateKey((d) => shiftWibDateKey(d, -1))}
              className="p-1.5 rounded-lg bg-surface-2 border border-divider hover:bg-fill-1 text-ink-2 cursor-pointer shrink-0"
              aria-label="Hari sebelumnya"
            >
              <ChevronLeft size={14} />
            </button>
            <button
              type="button"
              onClick={() => setDateKey(getTodayWibDateKey())}
              className="flex-1 min-w-0 px-2 py-1.5 rounded-lg bg-surface-2 border border-divider hover:border-accent/40 text-ink font-bold flex items-center justify-center gap-1.5 cursor-pointer truncate"
              title="Klik untuk kembali ke Hari Ini"
            >
              <Calendar size={12} className="text-accent shrink-0" />
              <span className="truncate">
                {isToday ? `Hari Ini (${dateLabel})` : dateLabel}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setDateKey((d) => shiftWibDateKey(d, 1))}
              className="p-1.5 rounded-lg bg-surface-2 border border-divider hover:bg-fill-1 text-ink-2 cursor-pointer shrink-0"
              aria-label="Hari berikutnya"
            >
              <ChevronRight size={14} />
            </button>
          </div>
          <button
            type="button"
            onClick={() => void loadReservations(dateKey)}
            disabled={loading}
            className="p-1.5 rounded-lg bg-surface-2 border border-divider hover:bg-fill-1 text-ink-2 hover:text-accent cursor-pointer disabled:opacity-50 shrink-0"
            title="Muat ulang jadwal"
            aria-label="Muat ulang jadwal"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>

        {/* Filter Bidan + Indikator Warna */}
        {staffList.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            <button
              type="button"
              onClick={() => setSelectedStaffId('all')}
              className={`px-2 py-1 rounded-full text-[10px] font-bold border whitespace-nowrap cursor-pointer transition ${
                selectedStaffId === 'all'
                  ? 'bg-accent text-on-solid border-accent'
                  : 'bg-surface-2 border-divider text-ink-2 hover:text-ink'
              }`}
            >
              Semua ({events.length})
            </button>
            {staffList.map((s) => {
              const color = getStaffColor(s.id, staffForColors);
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSelectedStaffId(s.id)}
                  className={`px-2 py-1 rounded-full text-[10px] font-bold border whitespace-nowrap cursor-pointer transition inline-flex items-center gap-1 ${
                    selectedStaffId === s.id
                      ? 'bg-accent text-on-solid border-accent'
                      : 'bg-surface-2 border-divider text-ink-2 hover:text-ink'
                  }`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${color.dot}`} />
                  <span>{staffShortName(s.name)}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Body Grid Jadwal Harian */}
      {loading && reservations.length === 0 ? (
        <div className="p-3">
          <SkeletonRows rows={5} />
        </div>
      ) : error ? (
        <div className="m-3 p-3 rounded-xl bg-danger-soft border border-danger-line text-danger text-[11px]">
          {error}
        </div>
      ) : (
        <div ref={gridScrollRef} className="flex-1 overflow-y-auto min-h-0 relative bg-app">
          <div
            className="relative flex"
            style={{ height: `${HOURS.length * HOUR_HEIGHT}px` }}
          >
            {/* Gutter Jam Kiri */}
            <div className="w-11 shrink-0 border-r border-divider bg-surface select-none">
              {HOURS.map((h) => {
                const isOp =
                  h >= operationalHours.startHourWib && h < operationalHours.endHourWib;
                return (
                  <div
                    key={h}
                    style={{ height: `${HOUR_HEIGHT}px` }}
                    className={`pr-1.5 pt-0.5 text-right text-[10px] font-mono border-b border-divider/60 ${
                      isOp ? 'text-ink-2 font-semibold' : 'text-ink-3/60 bg-fill-1/40'
                    }`}
                  >
                    {String(h).padStart(2, '0')}.00
                  </div>
                );
              })}
            </div>

            {/* Kolom Garis Jam + Event + Penanda Waktu Sekarang */}
            <div className="flex-1 relative min-w-0">
              {/* Baris Jam Background */}
              {HOURS.map((h) => {
                const isOp =
                  h >= operationalHours.startHourWib && h < operationalHours.endHourWib;
                return (
                  <div
                    key={h}
                    style={{ height: `${HOUR_HEIGHT}px` }}
                    className={`border-b border-divider/60 ${
                      isOp ? 'bg-surface/40' : 'bg-fill-1/60'
                    }`}
                  />
                );
              })}

              {/* Garis Waktu Sekarang (WIB) */}
              {nowTopPx !== null && (
                <div
                  className="absolute left-0 right-0 z-30 pointer-events-none flex items-center"
                  style={{ top: `${nowTopPx}px` }}
                  aria-hidden="true"
                >
                  <div className="w-2 h-2 rounded-full bg-danger -ml-1 shrink-0" />
                  <div className="flex-1 border-t-2 border-danger" />
                  <span className="px-1 py-0.2 bg-danger text-white text-[9px] font-bold font-mono rounded-l mr-0.5">
                    {nowWib.timeFormatted}
                  </span>
                </div>
              )}

              {/* Blok Jadwal Harian */}
              {events.map((ev) => {
                const topPx =
                  ((ev.startMin - GRID_START_HOUR * 60) / 60) * HOUR_HEIGHT;
                const heightPx = Math.max(
                  26,
                  ((ev.endMin - ev.startMin) / 60) * HOUR_HEIGHT - 2
                );
                const widthPct = 100 / ev.laneCount;
                const leftPct = ev.laneIndex * widthPct;
                const color = getStaffColor(ev.staffId, staffForColors);
                const isPending = ev.status === 'pending';

                return (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => onSelectReservation(ev.raw)}
                    title={`${ev.startLabel}–${ev.endLabel} • ${ev.customerName} (${ev.staffName})`}
                    style={{
                      top: `${topPx + 1}px`,
                      height: `${heightPx}px`,
                      left: `calc(${leftPct}% + 2px)`,
                      width: `calc(${widthPct}% - 4px)`,
                    }}
                    className={`absolute z-10 rounded-lg px-1.5 py-1 text-left overflow-hidden shadow-2xs cursor-pointer transition flex flex-col justify-start ${
                      color.card
                    } ${isPending ? 'opacity-80 border-dashed' : ''}`}
                  >
                    <div className="flex items-center justify-between gap-1 leading-tight">
                      <span className="text-[9px] font-mono font-bold truncate">
                        {ev.startLabel}–{ev.endLabel}
                      </span>
                      <span className="text-[9px] font-bold truncate opacity-85">
                        {staffShortName(ev.staffName)}
                      </span>
                    </div>
                    <p className="text-[10px] font-bold truncate leading-tight mt-0.5">
                      {ev.customerName}
                    </p>
                    {heightPx >= 42 && (
                      <p className="text-[9px] truncate opacity-85 leading-tight">
                        {ev.treatmentLabel}
                      </p>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
