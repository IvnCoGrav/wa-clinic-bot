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

export interface TimelineStaffInput {
  id: string;
  name: string;
}

export interface TimelineReservationInput {
  id: string;
  booking_date?: string | null;
  status: string;
  assigned_staff_id?: string | null;
  assigned_staff?: { id: string; name?: string | null } | null;
  duration_minutes?: number | null;
  treatment_detail?: string | null;
  category?: string | null;
  customer?: { name?: string | null } | null;
  customer_name?: string | null;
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
