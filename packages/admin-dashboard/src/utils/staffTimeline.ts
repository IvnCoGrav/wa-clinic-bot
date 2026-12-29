/**
 * Utilitas murni untuk menyusun Timeline Bidan harian dan celah slot kosong.
 * Konsisten dengan aturan kapasitas di `src/services/slot-overlap.service.ts`:
 * hanya `confirmed`, `en_route`, `hold` (serta `completed` yg sudah berjalan)
 * yang mengunci celah slot; `pending` tampil sebagai info tanpa menutup slot.
 */
import { getWibDateKey, getWibHoursAndMinutes } from './dateWib';
import {
  cleanTreatmentDetailForDisplay,
  resolveReservationDuration,
} from './durationCalculator';
import { abbreviatePatientHonorific, stripHonorific } from './patientName';
import { staffDisplayName } from './resolveStaffName';
import {
  formatReservationAreaShort,
  formatReservationKelurahan,
  resolveReservationAddress,
} from './reservationAddress';
import { isPaymentVerified } from './reservationPayment';

export interface TimelineStaffInput {
  id: string;
  name: string;
  active?: boolean | null;
}

export interface TimelineReservationInput {
  id: string;
  booking_date?: string | null;
  status: string;
  assigned_staff_id?: string | null;
  assigned_staff?: { id: string; name?: string | null } | null;
  duration_minutes?: number | null;
  treatment_detail?: string | null;
  treatment_category?: string | null;
  category?: string | null;
  purchase_occurred_at?: string | null;
  payment_verified_at?: string | null;
  session_number?: number | null;
  total_sessions?: number | null;
  raw_text?: string | null;
  customer?: {
    name?: string | null;
    kecamatan?: string | null;
    kelurahan?: string | null;
    kota?: string | null;
    address?: string | null;
    distance_km?: number | null;
    ongkir?: number | null;
    lat?: number | null;
    lng?: number | null;
    preferences?: any;
  } | null;
  customer_name?: string | null;
  customer_address?: {
    id?: string | null;
    label?: string | null;
    address?: string | null;
    kecamatan?: string | null;
    kelurahan?: string | null;
    kota?: string | null;
    lat?: number | null;
    lng?: number | null;
    ongkir?: number | null;
    distance_km?: number | null;
    distanceKm?: number | null;
    is_primary?: boolean | null;
    isPrimary?: boolean | null;
  } | null;
  raw?: unknown;
}

export interface TimelineSlotItem {
  id: string;
  customerName: string;
  treatmentLabel: string;
  status: string;
  locksSlot: boolean;
  startMin: number;
  endMin: number;
  durationMin: number;
  startLabel: string;
  endLabel: string;
  raw: TimelineReservationInput;
}

export interface TimelineFreeGap {
  startMin: number;
  endMin: number;
  durationMin: number;
  startLabel: string;
  endLabel: string;
}

export interface StaffTimelineGroup {
  staffId: string;
  staffName: string;
  isUnassigned: boolean;
  items: TimelineSlotItem[];
  freeGaps: TimelineFreeGap[];
}

const SLOT_LOCKING_STATUSES = new Set(['confirmed', 'en_route', 'hold', 'completed']);
const IGNORED_STATUSES = new Set(['cancelled', 'rejected']);
const MIN_ACTIONABLE_GAP_MINUTES = 15;

export const UNASSIGNED_STAFF_ID = '__unassigned__';

function formatMinutesLabel(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(24 * 60, Math.round(totalMinutes)));
  const hh = Math.floor(clamped / 60);
  const mm = clamped % 60;
  return `${String(hh).padStart(2, '0')}.${String(mm).padStart(2, '0')}`;
}

function computeFreeGaps(
  items: TimelineSlotItem[],
  opStartMin: number,
  opEndMin: number
): TimelineFreeGap[] {
  if (opEndMin <= opStartMin) return [];

  const locked = items
    .filter((it) => it.locksSlot)
    .map((it) => ({
      start: Math.max(opStartMin, it.startMin),
      end: Math.min(opEndMin, it.endMin),
    }))
    .filter((iv) => iv.end > iv.start)
    .sort((a, b) => a.start - b.start);

  // Gabungkan interval terkunci yang tumpang tindih
  const merged: Array<{ start: number; end: number }> = [];
  for (const iv of locked) {
    const last = merged[merged.length - 1];
    if (last && iv.start <= last.end) {
      last.end = Math.max(last.end, iv.end);
    } else {
      merged.push({ ...iv });
    }
  }

  const gaps: TimelineFreeGap[] = [];
  let cursor = opStartMin;

  for (const iv of merged) {
    if (iv.start - cursor >= MIN_ACTIONABLE_GAP_MINUTES) {
      gaps.push({
        startMin: cursor,
        endMin: iv.start,
        durationMin: iv.start - cursor,
        startLabel: formatMinutesLabel(cursor),
        endLabel: formatMinutesLabel(iv.start),
      });
    }
    cursor = Math.max(cursor, iv.end);
  }

  if (opEndMin - cursor >= MIN_ACTIONABLE_GAP_MINUTES) {
    gaps.push({
      startMin: cursor,
      endMin: opEndMin,
      durationMin: opEndMin - cursor,
      startLabel: formatMinutesLabel(cursor),
      endLabel: formatMinutesLabel(opEndMin),
    });
  }

  return gaps;
}

/**
 * Susun grup jadwal per Bidan untuk 1 hari (WIB) beserta celah slot kosongnya.
 */
export function buildStaffTimelineGroups(params: {
  reservations: TimelineReservationInput[];
  staffList: TimelineStaffInput[];
  dateKey: string;
  operationalHours: { startHourWib: number; endHourWib: number };
}): StaffTimelineGroup[] {
  const { reservations, staffList, dateKey, operationalHours } = params;
  const opStartMin = Math.max(0, Math.min(23, operationalHours.startHourWib)) * 60;
  const opEndMin = Math.max(opStartMin / 60 + 1, Math.min(24, operationalHours.endHourWib)) * 60;

  const staffNameMap = new Map<string, string>();
  for (const s of staffList) {
    staffNameMap.set(s.id, s.name);
  }

  const itemsByStaff = new Map<string, TimelineSlotItem[]>();
  for (const s of staffList) {
    itemsByStaff.set(s.id, []);
  }

  for (const res of reservations) {
    if (!res.booking_date) continue;
    const status = String(res.status || '').toLowerCase();
    if (IGNORED_STATUSES.has(status)) continue;
    if (getWibDateKey(res.booking_date) !== dateKey) continue;

    const { hours, minutes } = getWibHoursAndMinutes(res.booking_date);
    const startMin = hours * 60 + minutes;
    const durationMin = resolveReservationDuration(res);
    const endMin = startMin + durationMin;

    const staffId = res.assigned_staff_id || res.assigned_staff?.id || UNASSIGNED_STAFF_ID;
    if (staffId !== UNASSIGNED_STAFF_ID && !staffNameMap.has(staffId)) {
      staffNameMap.set(staffId, res.assigned_staff?.name || 'Bidan');
    }

    const rawCustomerName = res.customer?.name || res.customer_name || 'Pasien';
    const treatmentLabel =
      cleanTreatmentDetailForDisplay(res.treatment_detail, res.category) ||
      res.treatment_detail ||
      'Treatment';

    const item: TimelineSlotItem = {
      id: res.id,
      customerName: rawCustomerName.trim(),
      treatmentLabel,
      status,
      locksSlot: SLOT_LOCKING_STATUSES.has(status),
      startMin,
      endMin,
      durationMin,
      startLabel: formatMinutesLabel(startMin),
      endLabel: formatMinutesLabel(endMin),
      raw: res,
    };

    const list = itemsByStaff.get(staffId) || [];
    list.push(item);
    itemsByStaff.set(staffId, list);
  }

  const groups: StaffTimelineGroup[] = [];

  for (const s of staffList) {
    const items = (itemsByStaff.get(s.id) || []).sort((a, b) => a.startMin - b.startMin);
    groups.push({
      staffId: s.id,
      staffName: s.name,
      isUnassigned: false,
      items,
      freeGaps: computeFreeGaps(items, opStartMin, opEndMin),
    });
  }

  // Bidan tambahan di luar staffList aktif yang tercatat pada reservasi hari tersebut
  for (const [staffId, rawItems] of itemsByStaff.entries()) {
    if (staffId === UNASSIGNED_STAFF_ID || staffList.some((s) => s.id === staffId)) continue;
    const items = rawItems.sort((a, b) => a.startMin - b.startMin);
    groups.push({
      staffId,
      staffName: staffNameMap.get(staffId) || 'Bidan',
      isUnassigned: false,
      items,
      freeGaps: computeFreeGaps(items, opStartMin, opEndMin),
    });
  }

  const unassignedItems = (itemsByStaff.get(UNASSIGNED_STAFF_ID) || []).sort(
    (a, b) => a.startMin - b.startMin
  );
  if (unassignedItems.length > 0) {
    groups.push({
      staffId: UNASSIGNED_STAFF_ID,
      staffName: 'Belum Di-assign',
      isUnassigned: true,
      items: unassignedItems,
      freeGaps: [],
    });
  }

  return groups;
}

export interface DayGridEvent {
  id: string;
  staffId: string | null;
  staffName: string;
  /** Nama bidan siap tampil (gelar jabatan dibuang); '' bila belum di-assign. */
  staffNameFull: string;
  customerName: string;
  /** Nama pasien versi rail padat: gelar disingkat ("B. Agnessa"). */
  customerLabel: string;
  /** Nama pasien versi grid penuh: gelar dibuang total ("Agnessa"). */
  customerDisplayName: string;
  /** Wilayah versi rail padat: "Wonokromo, sby". */
  areaLabel: string;
  /** Wilayah versi grid penuh: kelurahan (fallback kecamatan). */
  areaDetailLabel: string;
  distanceKm: number | null;
  treatmentLabel: string;
  /** Rincian treatment bersih untuk kartu grid (tanpa fallback "Treatment"). */
  detailLabel: string;
  status: string;
  /** true bila pembayaran sudah diverifikasi kasir (`payment_verified_at`); undefined = tidak diketahui. */
  isPaid?: boolean;
  sessionNumber: number | null;
  totalSessions: number | null;
  startMin: number;
  endMin: number;
  startLabel: string;
  endLabel: string;
  /** Jam mulai format "HH:MM" untuk kartu grid. */
  startClockLabel: string;
  laneIndex: number;
  laneCount: number;
  raw: TimelineReservationInput;
}

/**
 * Pilih label nama & wilayah per varian kartu. Rail memakai label padat
 * (gelar disingkat, kecamatan+kota singkat); grid memakai label penuh
 * (gelar dibuang, kelurahan + jarak).
 */
export function selectCardLabels(
  event: Pick<
    DayGridEvent,
    'customerLabel' | 'customerDisplayName' | 'areaLabel' | 'areaDetailLabel'
  >,
  variant: 'rail' | 'grid'
): { nameLabel: string; areaLabel: string } {
  return variant === 'rail'
    ? { nameLabel: event.customerLabel, areaLabel: event.areaLabel }
    : { nameLabel: event.customerDisplayName, areaLabel: event.areaDetailLabel };
}

export interface DayGridRect {
  topPx: number;
  heightPx: number;
}

/**
 * Konversi menit-menit-sejak-tengah-malam menjadi piksel pada kanvas grid.
 * Satu rumus untuk sidebar dan grid kalender; bedanya hanya parameter
 * (`hourHeight` dari zoom, tinggi minimum kartu, inset bawah).
 */
export function toDayGridRect(
  ev: { startMin: number; endMin: number },
  opts: {
    hourHeight: number;
    gridStartHour?: number;
    minHeightPx?: number;
    insetBottomPx?: number;
  }
): DayGridRect {
  const gridStartHour = opts.gridStartHour ?? 6;
  const minHeightPx = opts.minHeightPx ?? 26;
  const insetBottomPx = opts.insetBottomPx ?? 2;
  const hourHeight = Number(opts.hourHeight);
  if (!Number.isFinite(hourHeight) || hourHeight <= 0) {
    return { topPx: 0, heightPx: minHeightPx };
  }
  const topPx = Math.max(
    0,
    Math.round(((ev.startMin - gridStartHour * 60) / 60) * hourHeight)
  );
  const heightPx = Math.max(
    minHeightPx,
    Math.round(((ev.endMin - ev.startMin) / 60) * hourHeight - insetBottomPx)
  );
  return { topPx, heightPx };
}

/** Geser `dateKey` (YYYY-MM-DD) sebesar `deltaDays` hari (WIB). */
export function shiftDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return dateKey;
  const dt = new Date(y, m - 1, d, 12, 0, 0);
  dt.setDate(dt.getDate() + deltaDays);
  return getWibDateKey(dt);
}

/** Saring event berdasarkan bidan terpilih ('all' = semua). */
export function filterEventsByStaff(
  events: DayGridEvent[],
  staffId: string | 'all' | null | undefined
): DayGridEvent[] {
  if (!staffId || staffId === 'all') return events;
  return events.filter((ev) => ev.staffId === staffId);
}

/**
 * Susun event untuk tampilan jadwal harian vertikal (dengan pembagian kolom
 * side-by-side otomatis bila ada jadwal yang bertumpuk waktunya).
 */
export function buildDayGridEvents(params: {
  reservations: TimelineReservationInput[];
  staffList: TimelineStaffInput[];
  dateKey: string;
  gridStartHour?: number;
  gridEndHour?: number;
  /**
   * Default false: `cancelled`/`rejected` disembunyikan (semantik sidebar
   * LiveChat & modal). Grid kalender halaman Reservations mengaktifkan ini
   * agar perilaku lamanya terjaga: reservasi cancelled tetap tampil bila
   * admin memfilter status=cancelled.
   */
  includeCancelledRejected?: boolean;
}): DayGridEvent[] {
  const {
    reservations,
    staffList,
    dateKey,
    gridStartHour = 6,
    gridEndHour = 22,
    includeCancelledRejected = false,
  } = params;

  const gridStartMin = gridStartHour * 60;
  const gridEndMin = gridEndHour * 60;

  const staffNameMap = new Map<string, string>();
  for (const s of staffList) staffNameMap.set(s.id, s.name);

  const rawEvents: Array<Omit<DayGridEvent, 'laneIndex' | 'laneCount'>> = [];

  for (const res of reservations) {
    if (!res.booking_date) continue;
    const status = String(res.status || '').toLowerCase();
    if (!includeCancelledRejected && IGNORED_STATUSES.has(status)) continue;
    if (getWibDateKey(res.booking_date) !== dateKey) continue;

    const { hours, minutes } = getWibHoursAndMinutes(res.booking_date);
    const startMin = hours * 60 + minutes;
    const durationMin = resolveReservationDuration(res);
    const endMin = startMin + durationMin;

    // Event yang seluruhnya di luar jendela grid tidak digambar (sebelumnya
    // event pra-06:00 terklamp menempel di tepi atas — kini konsisten
    // dengan keputusan §8.3 plan unifikasi). Event yang sebagian di dalam
    // tetap diklamp ke tepi jendela.
    if (endMin <= gridStartMin || startMin >= gridEndMin) continue;
    const clampedStart = Math.max(gridStartMin, startMin);
    const clampedEnd = Math.min(gridEndMin, Math.max(clampedStart + 15, endMin));

    const staffId = res.assigned_staff_id || res.assigned_staff?.id || null;
    const staffName =
      res.assigned_staff?.name ||
      (staffId ? staffNameMap.get(staffId) : null) ||
      'Belum Assign';

    const rawCustomerName = res.customer?.name || res.customer_name || 'Pasien';
    const fullCustomerName = rawCustomerName.replace(/\s+/g, ' ').trim();
    const customerLabel = abbreviatePatientHonorific(fullCustomerName) || fullCustomerName;
    const customerDisplayName = stripHonorific(fullCustomerName) || 'Pasien';
    const areaLabel = formatReservationAreaShort(res);
    const areaDetailLabel = formatReservationKelurahan(res);
    const distanceKm = resolveReservationAddress(res).distanceKm;
    const categoryForDetail = res.treatment_category || res.category;
    const treatmentLabel =
      cleanTreatmentDetailForDisplay(res.treatment_detail, res.category) ||
      res.treatment_detail ||
      'Treatment';
    const detailLabel = cleanTreatmentDetailForDisplay(
      res.treatment_detail,
      categoryForDetail
    );

    rawEvents.push({
      id: res.id,
      staffId,
      staffName,
      staffNameFull: staffId ? staffDisplayName(staffName) : '',
      customerName: fullCustomerName,
      customerLabel,
      customerDisplayName,
      areaLabel,
      areaDetailLabel,
      distanceKm,
      treatmentLabel,
      detailLabel,
      status,
      isPaid: isPaymentVerified(res) ? true : undefined,
      sessionNumber: res.session_number ?? null,
      totalSessions: res.total_sessions ?? null,
      startMin: clampedStart,
      endMin: clampedEnd,
      startLabel: formatMinutesLabel(startMin),
      endLabel: formatMinutesLabel(endMin),
      startClockLabel: formatMinutesLabel(startMin).replace('.', ':'),
      raw: res,
    });
  }

  // Tie-break kanonik: mulai paling awal, durasi paling panjang, lalu id
  // (deterministik antar render — mencegah lane "loncat" pada kasus seri).
  rawEvents.sort(
    (a, b) =>
      a.startMin - b.startMin || b.endMin - a.endMin || a.id.localeCompare(b.id)
  );

  // Kelompokkan cluster tumpang-tindih agar tiap cluster punya `laneCount` sendiri
  const result: DayGridEvent[] = [];
  let cluster: Array<Omit<DayGridEvent, 'laneIndex' | 'laneCount'>> = [];
  let clusterMaxEnd = -1;

  const flushCluster = () => {
    if (cluster.length === 0) return;
    const laneEnds: number[] = [];
    const assigned = cluster.map((ev) => {
      let lane = laneEnds.findIndex((end) => end <= ev.startMin);
      if (lane === -1) {
        lane = laneEnds.length;
        laneEnds.push(ev.endMin);
      } else {
        laneEnds[lane] = ev.endMin;
      }
      return { ...ev, laneIndex: lane };
    });
    const laneCount = Math.max(1, laneEnds.length);
    for (const item of assigned) {
      result.push({ ...item, laneCount });
    }
    cluster = [];
    clusterMaxEnd = -1;
  };

  for (const ev of rawEvents) {
    if (cluster.length > 0 && ev.startMin >= clusterMaxEnd) {
      flushCluster();
    }
    cluster.push(ev);
    clusterMaxEnd = Math.max(clusterMaxEnd, ev.endMin);
  }
  flushCluster();

  return result;
}

export interface StaffFilterOption {
  id: string;
  name: string;
  count: number;
  isActive: boolean;
}

/**
 * Opsi dropdown bidan: gabungkan daftar staff + bidan yang hanya muncul di
 * reservasi hari itu, hitung beban, urutkan terbanyak -> tersedikit.
 * Bidan nonaktif tanpa jadwal disembunyikan.
 */
export function buildStaffFilterOptions(params: {
  staffList: TimelineStaffInput[];
  events: DayGridEvent[];
}): StaffFilterOption[] {
  const byId = new Map<string, StaffFilterOption>();
  for (const s of params.staffList) {
    if (!s?.id) continue;
    byId.set(s.id, {
      id: s.id,
      name: s.name || 'Bidan',
      count: 0,
      isActive: s.active !== false,
    });
  }
  for (const ev of params.events) {
    if (!ev.staffId) continue;
    const found = byId.get(ev.staffId);
    if (found) {
      found.count += 1;
    } else {
      byId.set(ev.staffId, {
        id: ev.staffId,
        name: ev.staffName || 'Bidan',
        count: 1,
        isActive: true,
      });
    }
  }
  return [...byId.values()]
    .filter((opt) => opt.count > 0 || opt.isActive)
    .sort(
      (a, b) =>
        b.count - a.count ||
        a.name.localeCompare(b.name, 'id') ||
        a.id.localeCompare(b.id)
    );
}
