import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest } from '../services/api';
import { GRID_END_HOUR, GRID_START_HOUR } from '../utils/calendarTimePosition';
import {
  buildDayGridEvents,
  buildStaffFilterOptions,
  filterEventsByStaff,
  type DayGridEvent,
  type StaffFilterOption,
  type TimelineReservationInput,
  type TimelineStaffInput,
} from '../utils/staffTimeline';

/**
 * useDaySchedule — satu-satunya sumber data "jadwal harian" untuk panel
 * LiveChat (sidebar kanan) dan modal jadwal harian.
 *
 * Sebelum unifikasi, fetch reservasi per tanggal, abort, silent-refresh,
 * jam operasional tenant, dan opsi filter bidan ditulis dua kali dengan
 * perilaku yang mulai menyimpang. Hook ini menyatukan logikanya; keputusan
 * tampilan (dropdown vs chip) tetap milik masing-masing komponen.
 *
 * `staffList` diberikan pemanggil: LiveChat sudah memilikinya di level
 * halaman, modal mengambilnya sendiri. `selectedStaffId` juga milik
 * pemanggil — hook hanya menyaring event.
 */
export interface UseDayScheduleOptions {
  /** Tanggal yang dilihat, format YYYY-MM-DD (WIB). */
  dateKey: string;
  /** Fetch hanya berjalan saat true (modal terbuka / tab timeline aktif). */
  enabled: boolean;
  /** Pemicu refresh latar (SSE/lokal) untuk sidebar; abaikan untuk modal. */
  refreshKey?: number;
  staffList?: readonly TimelineStaffInput[];
  selectedStaffId?: string;
  /** Refresh tanpa spinner bila tanggal tidak berubah dan data sudah ada. */
  silentOnSameDate?: boolean;
  /** Muat jam operasional tenant (hanya sidebar yang membutuhkannya). */
  loadOperationalHours?: boolean;
}

export interface UseDayScheduleResult {
  reservations: TimelineReservationInput[];
  /** Semua event hari itu (sebelum filter bidan). */
  allEvents: DayGridEvent[];
  /** Event setelah filter bidan terpilih. */
  events: DayGridEvent[];
  staffOptions: StaffFilterOption[];
  operationalHours: { startHourWib: number; endHourWib: number };
  loading: boolean;
  error: string | null;
  reload: (opts?: { silent?: boolean }) => Promise<void>;
}

const DEFAULT_OPERATIONAL_HOURS = { startHourWib: 8, endHourWib: 18 };

export function useDaySchedule(opts: UseDayScheduleOptions): UseDayScheduleResult {
  const {
    dateKey,
    enabled,
    refreshKey = 0,
    staffList,
    selectedStaffId = 'all',
    silentOnSameDate = false,
    loadOperationalHours: shouldLoadOperationalHours = false,
  } = opts;

  const [reservations, setReservations] = useState<TimelineReservationInput[]>([]);
  const [operationalHours, setOperationalHours] = useState(DEFAULT_OPERATIONAL_HOURS);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasLoadedSettingsRef = useRef(false);
  const prevDateRef = useRef<string | null>(null);
  const reservationsRef = useRef<TimelineReservationInput[]>([]);
  reservationsRef.current = reservations;
  const dateKeyRef = useRef(dateKey);
  dateKeyRef.current = dateKey;

  const loadOperationalHours = useCallback(async () => {
    if (hasLoadedSettingsRef.current) return;
    hasLoadedSettingsRef.current = true;
    try {
      const res: any = await apiRequest('/api/admin/tenant-settings');
      const op = res?.data?.operationalHours || res?.operationalHours;
      if (op && typeof op.startHourWib === 'number' && typeof op.endHourWib === 'number') {
        setOperationalHours({
          startHourWib: op.startHourWib,
          endHourWib: op.endHourWib,
        });
      }
    } catch {
      // safe-catch-ok: gagal memuat setelan tenant bersifat best-effort; jam operasional default tetap dipakai.
    }
  }, []);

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

  const reload = useCallback(
    async (reloadOpts?: { silent?: boolean }) => {
      await loadReservations(dateKeyRef.current, undefined, reloadOpts?.silent ?? false);
    },
    [loadReservations]
  );

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const isSameDateSilent =
      silentOnSameDate &&
      prevDateRef.current === dateKey &&
      reservationsRef.current.length > 0;
    prevDateRef.current = dateKey;
    if (shouldLoadOperationalHours) void loadOperationalHours();
    void loadReservations(dateKey, controller.signal, isSameDateSilent);
    return () => controller.abort();
  }, [
    enabled,
    dateKey,
    refreshKey,
    silentOnSameDate,
    shouldLoadOperationalHours,
    loadOperationalHours,
    loadReservations,
  ]);

  const staffListArray = useMemo(
    () => (staffList ? [...staffList] : []),
    [staffList]
  );

  const allEvents = useMemo(
    () =>
      buildDayGridEvents({
        reservations,
        staffList: staffListArray,
        dateKey,
        gridStartHour: GRID_START_HOUR,
        gridEndHour: GRID_END_HOUR,
      }),
    [reservations, staffListArray, dateKey]
  );

  const staffOptions = useMemo(
    () => buildStaffFilterOptions({ staffList: staffListArray, events: allEvents }),
    [staffListArray, allEvents]
  );

  const events = useMemo(
    () => filterEventsByStaff(allEvents, selectedStaffId),
    [allEvents, selectedStaffId]
  );

  return {
    reservations,
    allEvents,
    events,
    staffOptions,
    operationalHours,
    loading,
    error,
    reload,
  };
}
