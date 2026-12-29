import {
  CONFIRMED_FAMILY_STATUSES,
  isHoldActive,
  isTreatmentWithinActiveWindow,
} from '../domain/reservation-status';
import { resolveReservationPaymentEvaluation } from '../domain/payment-expected';
import { getReservationPaymentState } from '../domain/reservation-payment';
import { computeIsAwaitingReply } from './livechat-reply-state';
import { resolveLocationAdequacy, extractStaffVerifiedCoords } from '../domain/location-adequacy';
import type { LocationAdequacyReason, LocationSourceKind } from '../domain/location-adequacy';
import type { StaffOwnershipView } from './staff-ownership.service';
import type { LiveChatConversationItem } from './live-chat.types';
import { computeCurrentAge } from '../utils/age-calculator';
import { isFavoritesLabelName } from '../domain/favorites-list';

/**
 * live-chat.serializer.ts — Proyeksi baris DB → DTO LiveChat (murni, tanpa I/O).
 *
 * Dipisahkan dari `live-chat.service.ts`: service mengurus query/orkestrasi,
 * serializer mengurus bentuk data untuk UI staf (badge, banner reservasi,
 * sumber lokasi, waiting-reply). Tidak ada akses `this`/DB di sini.
 */

/** Deteksi sumber traffic dari baris ad_clicks. */
function detectTrafficSource(adClick: any, isLegacy: boolean): 'meta' | 'legacy' | null {
  if (!adClick) {
    return isLegacy ? 'legacy' : null;
  }
  const utm = `${adClick.utmSource || ''} ${adClick.utmMedium || ''} ${adClick.utmCampaign || ''}`.toLowerCase();
  if (adClick.fbclid || adClick.fbc || /meta|facebook|instagram/i.test(utm)) {
    return 'meta';
  }
  return isLegacy ? 'legacy' : null;
}

/**
 * Field lokasi/sandbox yang diproyeksikan ke UI staf.
 */
export interface LiveChatLocationFields {
  isSandboxTest: boolean;
  locationSource: string | null;
  effectiveLocationSource: LocationSourceKind | 'unknown';
  locationAdequacy: LocationAdequacyReason;
  sharelocNeeded: boolean;
  shareLocationSent: boolean;
  pinFromCustomerAt: string | null;
  pinFromStaffAt: string | null;
  sharelocRequestedAt: string | null;
}

/**
 * Proyeksi lokasi + sandbox untuk satu baris percakapan.
 *
 * Seam tunggal agar payload SSE dan DTO LiveChat tidak pernah menghitung
 * sumber lokasi dengan cara berbeda (kolom, preferences, dan kartu alamat
 * primer bisa saling bertentangan — audit C-001/C-002).
 */
export function buildLiveChatLocationFields(c: any, purchaseCount = 0): LiveChatLocationFields {
  const customer = c?.customer || {};
  const prefs = customer.preferences || {};
  const savedAddresses = Array.isArray(prefs.saved_addresses) ? prefs.saved_addresses : [];
  const primaryAddress = savedAddresses.find((a: any) => a?.isPrimary) || savedAddresses[0] || null;

  const adequacy = resolveLocationAdequacy({
    columnSource: customer.location_source ?? null,
    preferenceSource: prefs.location_source ?? prefs.source ?? null,
    primaryAddressSource: primaryAddress?.locationSource ?? null,
    shareLocationSent: Boolean(customer.share_location_sent),
    lat: customer.lat ?? null,
    lng: customer.lng ?? null,
    staffVerified: Boolean(
      prefs.location_updated_by_staff_id ||
        prefs.location_updated_by_staff_name ||
        prefs.location_accuracy_m != null
    ),
    staffVerifiedCoords: extractStaffVerifiedCoords(prefs),
    housePhotoUrl: prefs.house_photo_url || null,
    purchaseCount: purchaseCount ?? customer.reservations?.length ?? 0,
    hasVisitedAddress: Boolean(primaryAddress?.lastUsedAt),
    hasCompleteAddress: Boolean(primaryAddress?.address || customer.kelurahan),
  });

  return {
    isSandboxTest: !!customer.is_sandbox_test,
    locationSource: customer.location_source || null,
    effectiveLocationSource: adequacy.source,
    locationAdequacy: adequacy.reason,
    sharelocNeeded: adequacy.needsShareloc,
    shareLocationSent: Boolean(customer.share_location_sent),
    pinFromCustomerAt: prefs.pin_from_customer_at || null,
    pinFromStaffAt: prefs.pin_from_staff_at || null,
    sharelocRequestedAt:
      c?.session_data?.shareloc_requested_at ||
      prefs.share_location_requested_at ||
      null,
  };
}

/**
 * Versi bergerbang untuk payload mutasi (SSE).
 *
 * Baris hasil mutasi (`updateMany` + `findFirst`, `repository.updateState`)
 * TIDAK membawa relasi `customer`. Default kosong di sini dulu menimpa badge
 * yang sudah benar di dashboard lain (`sharelocNeeded:true` palsu,
 * `isSandboxTest:false` palsu). Bila relasi tidak ada, field-nya tidak dikirim
 * sama sekali — merge klien hanya menimpa saat nilai `!== undefined`.
 */
export function buildLiveChatLocationOverrides(
  c: any,
  purchaseCount = 0
): Partial<LiveChatLocationFields> {
  return c?.customer ? buildLiveChatLocationFields(c, purchaseCount) : {};
}

export function serializeLiveChatConversation(
  c: any,
  stats?: { purchaseCount: number; ltv: number },
  unreadCount = 0,
  staffOwnership: StaffOwnershipView | null = null
): LiveChatConversationItem {
  const lastMsg = c.messages && c.messages.length > 0 ? c.messages[c.messages.length - 1] : null;
  const effectiveLastMsgAt = lastMsg?.created_at || c.last_message_at || c.updated_at;

  const isManualUnread = !!c.is_manual_unread;
  const effectiveUnreadCount = isManualUnread ? Math.max(1, unreadCount) : unreadCount;

  // Awaiting reply: unread = 0 (sudah dibaca), pesan terakhir dari customer (INBOUND), dan usia pesan <= 24 jam (86.400.000 ms).
  // Catatan internal (INTERNAL_NOTE) DIABAIKAN — bukan balasan ke customer, jadi tidak
  // boleh memadamkan status "menunggu dibalas". Reaksi emot dari staf pada pesan
  // customer terakhir juga dihitung sebagai balasan (keputusan produk 2026-11-11).
  const lastRealMsg = (c.messages || [])
    .filter((m: any) => m?.sender_type !== 'INTERNAL_NOTE')
    .pop() || null;
  const isAwaitingReply = computeIsAwaitingReply(
    lastRealMsg,
    effectiveUnreadCount,
    isManualUnread
  );

  const reservations: any[] = c.customer?.reservations || [];
  // Paritas persis dengan domain: hanya reservasi dalam jendela aktif (hari-H
  // ke depan; gugur bila jam treatment lewat >2 jam) yang memicu badge/border.
  // Pending tanpa booking_date hanya aktif bila created_at masih dalam TTL 7 hari
  // (fail-safe). Confirmed/en_route tanpa booking_date tetap fail-open (legacy).
  // `CONFIRMED_FAMILY_STATUSES` (= confirmed + en_route) didelegasi ke domain.
  const hasActiveHold = reservations.some((r: any) => r.status === 'hold' && isHoldActive(r.booking_date));
  const hasUpcomingBooking = reservations.some(
    (r: any) => CONFIRMED_FAMILY_STATUSES.includes(r.status) && isTreatmentWithinActiveWindow(r.booking_date)
  );
  const hasPendingBooking = reservations.some(
    (r: any) => r.status === 'pending' && isTreatmentWithinActiveWindow(r.booking_date, Date.now(), r.created_at)
  );

  const formatReservationItem = (res: any) => {
    if (!res) return null;
    return {
      id: res.id,
      booking_date: res.booking_date
        ? (typeof res.booking_date === 'string' ? res.booking_date : (res.booking_date as Date).toISOString())
        : null,
      created_at: (res as any).created_at
        ? (typeof (res as any).created_at === 'string' ? (res as any).created_at : ((res as any).created_at as Date).toISOString())
        : null,
      status: res.status || 'pending',
      treatment_category: res.treatment_category || 'BABY',
      treatment_detail: res.treatment_detail || null,
      duration_minutes: (res as any).duration_minutes ?? null,
      purchase_value: Number(res.purchase_value) || 0,
      payment_method: (res as any).payment_method || null,
      proof_url: (res as any).proof_url || null,
      receipt_amount:
        (res as any).receipt_amount !== undefined && (res as any).receipt_amount !== null
          ? Number((res as any).receipt_amount)
          : null,
      paymentEvaluation: resolveReservationPaymentEvaluation(res),
      delivery_fee: (res as any).delivery_fee ?? null,
      purchase_occurred_at: res.purchase_occurred_at
        ? (typeof res.purchase_occurred_at === 'string' ? res.purchase_occurred_at : (res.purchase_occurred_at as Date).toISOString())
        : null,
      payment_verified_at: (res as any).payment_verified_at
        ? (typeof (res as any).payment_verified_at === 'string' ? (res as any).payment_verified_at : ((res as any).payment_verified_at as Date).toISOString())
        : null,
      paymentState: getReservationPaymentState(res),
      needs_staff_verification: (res as any).needs_staff_verification ?? false,
      raw_text: (res as any).raw_text || null,
      notes: (res as any).notes || null,
      // Kontrak staff: teruskan relasi yang sudah di-include di query (anti
      // "kontrak berbohong" — frontend butuh ini untuk filter bidan bertugas).
      assigned_staff_id: res.assigned_staff_id ?? null,
      assigned_staff: res.assigned_staff
        ? { id: res.assigned_staff.id, name: res.assigned_staff.name }
        : null,
      customer_id: res.customer_id || c.customer_id,
      otw_sent_at: res.otw_sent_at
        ? (typeof res.otw_sent_at === 'string' ? res.otw_sent_at : (res.otw_sent_at as Date).toISOString())
        : null,
      arrived_at: res.arrived_at
        ? (typeof res.arrived_at === 'string' ? res.arrived_at : (res.arrived_at as Date).toISOString())
        : null,
      customer: {
        id: c.customer?.id || c.customer_id,
        name: c.customer?.name || 'Bunda',
        phone: c.customer?.phone || '',
        kelurahan: c.customer?.kelurahan || null,
        kecamatan: c.customer?.kecamatan || null,
        kota: c.customer?.kota || null,
        // [ISU-1C] Satu sumber kebenaran usia: tambah current_age via seam computeCurrentAge
        // (pola Fase 3.4 / mapCustomerListChildren). Field lama dipertahankan (spread).
        children: (c.customer?.children || []).map((ch: any) => ({
          ...ch,
          current_age: computeCurrentAge({
            birthDate: ch?.birth_date ?? null,
            ageMonthsAtRegistration: ch?.age_months_at_registration ?? null,
            registeredAt: ch?.created_at ?? null,
            rawAgeText: ch?.raw_age_text ?? null,
          }),
        })),
        ongkir: (c.customer as any)?.ongkir || 0,
        distance_km: (c.customer as any)?.distance_km ?? null,
        preferences: (() => {
          const p = (c.customer as any)?.preferences || {};
          return {
            address: p.address || null,
            full_address: p.full_address || null,
            landmark: p.landmark || null,
            address_notes: p.address_notes || null,
          };
        })(),
      },
    };
  };

  const activeHold = reservations.find((r: any) => r.status === 'hold' && isHoldActive(r.booking_date)) || null;
  const activeConfirmed =
    reservations.find(
      (r: any) => CONFIRMED_FAMILY_STATUSES.includes(r.status) && isTreatmentWithinActiveWindow(r.booking_date)
    ) || null;
  const activePending =
    reservations.find((r: any) => r.status === 'pending' && isTreatmentWithinActiveWindow(r.booking_date, Date.now(), r.created_at)) || null;

  const activeHoldReservation = formatReservationItem(activeHold);
  const activeConfirmedReservation = formatReservationItem(activeConfirmed);
  const activePendingReservation = formatReservationItem(activePending);

  const purchaseCount = stats?.purchaseCount ?? (c.customer?.reservations?.length || 0);
  // Proyeksi lokasi/sandbox memakai seam yang sama dengan payload SSE.
  const locationFields = buildLiveChatLocationFields(c, purchaseCount);

  const customerLabels = c.customer?.labels?.map((cl: any) => cl.label || cl) || [];
  const isFavorite = customerLabels.some((l: any) => isFavoritesLabelName(l?.name));

  return {
    conversationId: c.id,
    customerId: c.customer_id,
    customerName: c.customer?.name || null,
    customerPhone: c.customer?.phone || null,
    kelurahan: c.customer?.kelurahan || null,
    kecamatan: c.customer?.kecamatan || null,
    kota: c.customer?.kota || null,
    distanceKm: c.customer?.distance_km ?? null,
    ongkir: c.customer?.ongkir ?? null,
    currentState: c.current_state,
    isHumanHandling: !!c.is_human_handling,
    humanHandlingSince: c.human_handling_since || null,
    escalationReason: c.escalation_reason || null,
    lastMessageAt: effectiveLastMsgAt,
    createdAt: c.created_at,
    lastMessages: c.messages || [],
    isMql: !!c.customer?.is_mql,
    mqlBubbleCount: c.customer?.mql_bubble_count || 0,
    mqlTriggeredAt: c.customer?.mql_triggered_at || null,
    isInternalStaff: !!c.customer?.is_internal_staff,
    trafficSource: detectTrafficSource(c.customer?.adClick, !!c.customer?.is_legacy_source),
    purchaseCount,
    ltv: stats?.ltv || 0,
    customerLabels,
    customerProfilePictureUrl: c.customer?.profile_picture_url || null,
    unreadCount: effectiveUnreadCount,
    isManualUnread,
    isPinned: !!c.is_pinned,
    pinnedAt: c.pinned_at || null,
    isFavorite,
    isAwaitingReply,
    isFrustrated: !!c.is_frustrated,
    frustratedAt: c.frustrated_at || null,
    frustratedReason: c.frustrated_reason || null,
    hasActiveHold,
    hasUpcomingBooking,
    hasPendingBooking,
    activeHoldReservation,
    activeConfirmedReservation,
    activePendingReservation,
    matchedMessage: (c as any).matchedMessage || null,
    ...locationFields,
    staffOwnership,
  };
}
