import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Calendar, ChevronLeft, ChevronRight, Clock, RefreshCw, Users } from 'lucide-react';
import { apiRequest } from '../../services/api';
import { SkeletonRows, EmptyState } from '../ui/StateViews';
import { formatWibDate, getTodayWibDateKey, getWibDateKey } from '../../utils/dateWib';
import {
  buildStaffTimelineGroups,
  type TimelineReservationInput,
  type TimelineStaffInput,
} from '../../utils/staffTimeline';

export interface LiveChatStaffTimelineTabProps {
  staffList: TimelineStaffInput[];
  onSelectReservation: (res: any) => void;
  /** Aktifkan fetch hanya saat tab Timeline terbuka (lazy-load). */
  isActive: boolean;
}

const STATUS_BADGE_CLASS: Record<string, string> = {
  confirmed: 'bg-success-soft text-success',
  en_route: 'bg-accent-soft text-accent',
  hold: 'bg-info-soft text-info',
  pending: 'bg-warning-soft text-warning',
  completed: 'bg-fill-1 text-ink-2',
};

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
}) => {
  const todayKey = getTodayWibDateKey();
  const [dateKey, setDateKey] = useState<string>(todayKey);
  const [selectedStaffId, setSelectedStaffId] = useState<string>('all');
  const [reservations, setReservations] = useState<TimelineReservationInput[]>([]);
  const [operationalHours, setOperationalHours] = useState<{ startHourWib: number; endHourWib: number }>({
    startHourWib: 8,
    endHourWib: 18,
  });
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [hasLoadedSettings, setHasLoadedSettings] = useState<boolean>(false);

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
    async (targetDate: string, signal?: AbortSignal) => {
      setLoading(true);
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
        setError(err?.message || 'Gagal memuat jadwal bidan.');
        setReservations([]);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!isActive) return;
    const controller = new AbortController();
    void loadOperationalHours();
    void loadReservations(dateKey, controller.signal);
    return () => controller.abort();
  }, [isActive, dateKey, loadOperationalHours, loadReservations]);

  const groups = useMemo(() => {
    const allGroups = buildStaffTimelineGroups({
      reservations,
      staffList,
      dateKey,
      operationalHours,
    });
    if (selectedStaffId === 'all') return allGroups;
    return allGroups.filter((g) => g.staffId === selectedStaffId);
  }, [reservations, staffList, dateKey, operationalHours, selectedStaffId]);

  const dateLabel = useMemo(
    () => formatWibDate(`${dateKey}T12:00:00+07:00`, { weekday: 'short', day: 'numeric', month: 'short' }),
    [dateKey]
  );

  return (
    <div className="p-3 space-y-3 text-xs text-ink">
      {/* Kontrol Tanggal & Refresh */}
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
            <span className="truncate">{dateKey === todayKey ? `Hari Ini (${dateLabel})` : dateLabel}</span>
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

      {/* Filter Bidan */}
      {staffList.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          <button
            type="button"
            onClick={() => setSelectedStaffId('all')}
            className={`px-2.5 py-1 rounded-full text-[11px] font-bold border whitespace-nowrap cursor-pointer transition ${
              selectedStaffId === 'all'
                ? 'bg-accent text-on-solid border-accent'
                : 'bg-surface-2 border-divider text-ink-2 hover:text-ink'
            }`}
          >
            Semua ({staffList.length})
          </button>
          {staffList.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setSelectedStaffId(s.id)}
              className={`px-2.5 py-1 rounded-full text-[11px] font-bold border whitespace-nowrap cursor-pointer transition ${
                selectedStaffId === s.id
                  ? 'bg-accent text-on-solid border-accent'
                  : 'bg-surface-2 border-divider text-ink-2 hover:text-ink'
              }`}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}

      {/* Daftar Timeline per Bidan */}
      {loading && reservations.length === 0 ? (
        <SkeletonRows rows={4} />
      ) : error ? (
        <div className="p-3 rounded-xl bg-danger-soft border border-danger-line text-danger text-[11px]">
          {error}
        </div>
      ) : groups.length === 0 ? (
        <EmptyState
          icon={<Users size={22} />}
          title="Belum ada data bidan"
          description="Tambahkan bidan aktif atau pilih tanggal lain."
        />
      ) : (
        <div className="space-y-2.5">
          {groups.map((group) => (
            <div
              key={group.staffId}
              className="p-2.5 rounded-xl bg-surface-2 border border-divider space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-ink truncate">
                  {group.staffName}
                </span>
                <span className="px-1.5 py-0.5 rounded-md bg-fill-1 text-ink-2 text-[10px] font-bold shrink-0">
                  {group.items.length} jadwal
                </span>
              </div>

              {/* Celah Slot Kosong */}
              {!group.isUnassigned && (
                <div className="flex flex-wrap gap-1 items-center">
                  <span className="text-[10px] text-ink-3 font-semibold flex items-center gap-0.5">
                    <Clock size={10} /> Kosong:
                  </span>
                  {group.freeGaps.length === 0 ? (
                    <span className="text-[10px] font-bold text-danger">Penuh</span>
                  ) : (
                    group.freeGaps.map((gap) => (
                      <span
                        key={`${gap.startMin}-${gap.endMin}`}
                        className="px-1.5 py-0.5 rounded bg-success-soft text-success text-[10px] font-semibold font-mono"
                      >
                        {gap.startLabel}–{gap.endLabel}
                      </span>
                    ))
                  )}
                </div>
              )}

              {/* Daftar Jadwal Terisi */}
              {group.items.length > 0 && (
                <div className="space-y-1.5 pt-1 border-t border-divider">
                  {group.items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onSelectReservation(item.raw)}
                      className="w-full text-left p-2 rounded-lg bg-surface border border-divider hover:border-accent/40 transition cursor-pointer flex items-start justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="font-bold text-ink text-[11px] font-mono">
                          {item.startLabel}–{item.endLabel}
                        </p>
                        <p className="font-semibold text-ink truncate">{item.customerName}</p>
                        <p className="text-[10px] text-ink-2 truncate">{item.treatmentLabel}</p>
                      </div>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase shrink-0 ${
                          STATUS_BADGE_CLASS[item.status] || 'bg-fill-1 text-ink-2'
                        }`}
                      >
                        {item.status}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
