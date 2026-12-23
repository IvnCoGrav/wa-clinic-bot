import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { apiRequest } from '../../services/api';
import { validateReservation, type FieldIssue } from '../../lib/validateReservation';
import { FormErrorSummary } from '../ui/FormErrorSummary';
import { Modal } from '../ui/Modal';
import { useUiFeedback } from '../common/UiFeedback';
import { fireAndForget } from '../../services/errorPolicy';
import { reportClientError } from '../../services/clientErrorReporter';
import { ToggleSwitch } from '../common/ToggleSwitch';
import { 
  X, 
  Calendar as CalendarIcon, 
  Search, 
  Baby, 
  Tag, 
  Clock, 
  ChevronDown, 
  Check, 
  Plus, 
  Minus,
  MapPin,
  FileText,
  Eye,
  Trash2,
  CalendarDays,
  UserCheck,
  Zap,
  Bike,
  Home,
  Copy,
  CheckCircle2,
  Receipt,
  Percent,
  BookmarkPlus,
  AlertTriangle,
  Pencil,
} from 'lucide-react';
import { ClinicServiceItem, StaffOption, QuickSlotTarget } from './types';
import { Reservation } from '../../types';
import { useAuth } from '../../contexts/AuthContext';
import { calculateOngkirFromTiers, DeliveryTierItem } from '../../utils/deliveryTierCalculator';
import { useFormDraft } from '../../hooks/useFormDraft';
import { calculateHaversineKm as calculateHaversine, checkTravelTimeSufficiency, estimateTravelMinutesKm } from '../../utils/geoUtils';
import { 
  parseTreatmentsFromDetail,
  isAddonService,
  SelectedTreatmentItem 
} from '../../utils/treatmentParser';
import { StaffScheduleTimelineStrip } from './StaffScheduleTimelineStrip';
import { matchCatalogService } from '../../utils/treatmentStringParser';
import { formatWib, formatWibClock, getWibDateKey, getTodayWibDateKey, getTomorrowWibDateKey, getTodayWibDate, getWibHoursAndMinutes, buildWibIso } from '../../utils/dateWib';
import { resolveStreetAddress } from '../../utils/reservationAddress';
import { parseSavedAddresses, resolveActiveAddress, buildAddressKey } from '../../utils/addressMatch';
import { resolveReservationAddress } from '../../utils/reservationAddressSelection';
import {
  mapChildrenToBabyInputs,
  isChildSelected,
  toggleChildSelection,
  resolveBabiesOnCustomerSelect,
  shouldApplyHydratedBabies,
  claimCustomerDetailFetch,
  releaseCustomerDetailFetch,
} from '../../utils/reservationChildPrefill';
import {
  buildAutoPopulateKey,
  buildSlotTargetKey,
  buildBabiesContentKey,
  shouldRunGuard,
} from '../../utils/reservationFormGuards';
import {
  isActiveBookingStatus,
  isCustomerConflictCandidate,
} from '../../utils/reservationConflicts';
import { resolveStaffName } from '../../utils/resolveStaffName';
import { AddressBookDrawer } from '../customer/AddressBookDrawer';
import { recommendSlots, formatMinutesToTime } from '../../utils/slotRecommendations';
import { buildReservationCommercialPayload } from '../../utils/reservationCommercialPayload';
import { useCustomerLoyalty } from '../../hooks/useCustomerLoyalty';
import { LoyaltyDiscountBanner } from '../loyalty/LoyaltyDiscountBanner';

// Koordinat klinik fallback (netral). Nilai sebenarnya diambil per tenant dari
// `GET /api/admin/tenant-settings` saat modal dibuka (Cfg-015).
const FALLBACK_CLINIC_COORDS = {
  lat: -7.34886,
  lng: 112.751677,
  name: 'Klinik',
};

export interface SlotRecommendation {
  startTime: string;
  departureTime: string;
  arrivalTime: string;
  endTime: string;
  staffId: string;
  staffName: string;
  distanceKm: number;
  travelMinutes: number;
  originDesc: string;
  score: number;
}

/**
 * Resolusi Ongkir Default Pelanggan (SSOT Ongkir Promo).
 * Mengutamakan harga promo (hasil kesepakatan chat atau kartu alamat tersimpan atau tier netOngkir)
 * daripada kolom legacy customer.ongkir yang mungkin masih memegang tarif normal kotor.
 */
function resolveCustomerDefaultOngkir(
  cust: any,
  deliveryTiers: DeliveryTierItem[] = []
): number | '' {
  if (!cust) return 0;

  const prefs = cust.preferences || {};
  const savedAddrs = parseSavedAddresses(prefs);
  const activeAddr = resolveActiveAddress(savedAddrs);

  // 1. Prioritas Tertinggi: Ongkir Promo dari Kesepakatan Chat WhatsApp (HANYA bila belum expired dan address_key cocok)
  const estimate = prefs.distance_estimate;
  if (estimate && typeof estimate === 'object') {
    const expiresAtMs = estimate.expires_at ? Date.parse(String(estimate.expires_at)) : NaN;
    const notExpired = Number.isFinite(expiresAtMs) && expiresAtMs > Date.now();
    const activeKey = activeAddr
      ? buildAddressKey(activeAddr)
      : buildAddressKey({
          lat: cust.lat,
          lng: cust.lng,
          address: prefs.address ?? prefs.full_address ?? cust.address,
          kelurahan: cust.kelurahan,
          kecamatan: cust.kecamatan,
          kota: cust.kota,
        });
    const sameAddress = Boolean(estimate.address_key) && estimate.address_key === activeKey;
    const estOngkir = estimate.ongkir;
    if (notExpired && sameAddress && typeof estOngkir === 'number' && !isNaN(estOngkir) && estOngkir >= 0) {
      return estOngkir;
    }
  }

  // 2. Prioritas Kedua: Kartu Alamat Aktif (Buku Alamat) — Primary menang, fallback lastUsedAt terbaru (anti addrs[0])
  if (typeof activeAddr?.ongkir === 'number' && !isNaN(activeAddr.ongkir) && activeAddr.ongkir >= 0) {
    return activeAddr.ongkir;
  }

  // 3. Prioritas Ketiga: Hitung Otomatis dari Jarak km menggunakan Tier (Net Ongkir = Promo)
  // Tidak mensyaratkan deliveryTiers.length > 0 agar memanfaatkan fallback internal (anti race-condition)
  const dist = Number(cust.distance_km || cust.distanceKm);
  if (dist > 0) {
    const calc = calculateOngkirFromTiers(dist, deliveryTiers);
    if (!calc.isOutOfCoverage) {
      return calc.netOngkir;
    }
  }

  // 4. Prioritas Keempat: Kolom Profil customer.ongkir
  if (cust.ongkir !== undefined && cust.ongkir !== null && !isNaN(Number(cust.ongkir)) && Number(cust.ongkir) >= 0) {
    return Number(cust.ongkir);
  }

  return 0;
}

interface CreateReservationModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (newReservation?: any) => void;
  staffList: StaffOption[];
  initialSlotTarget?: QuickSlotTarget | null;
  initialCustomer?: any | null;
  initialCustomerId?: string;
  existingReservations?: Reservation[];
  mode?: 'create' | 'edit';
  initialReservation?: Reservation | any;
  /** Opsional: buka detail/edit reservasi eksisting dari warning jadwal aktif. */
  onEditReservation?: (reservation: any) => void;

  // Smart Pre-Fill Pipeline
  initialTreatmentName?: string | null;
  initialTreatmentCategory?: 'BABY' | 'MOMS' | 'BOTH' | 'KIDS' | 'BUNDLE' | null;
  initialBabies?: Array<{ name: string; ageText: string }> | null;
  initialNotes?: string | null;
  /** Alamat jalan fisik (prefill dari chat/profil customer) — dipersist ke preferences.address. */
  initialAddress?: string | null;
  /** Patokan/landmark rumah (prefill) — dipersist ke preferences.landmark. */
  initialLandmark?: string | null;
  onSuccessAndInvoice?: (newReservation: any) => void;
}

export const CreateReservationModal: React.FC<CreateReservationModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  staffList,
  initialSlotTarget,
  initialCustomer,
  initialCustomerId,
  existingReservations = [],
  mode = 'create',
  initialReservation,
  onEditReservation,
  initialTreatmentName,
  initialTreatmentCategory,
  initialBabies,
  initialNotes,
  initialAddress,
  initialLandmark,
  onSuccessAndInvoice,
}) => {
  const { user } = useAuth();
  const { toast, confirm } = useUiFeedback();
  const [submitting, setSubmitting] = useState(false);
  const [issues, setIssues] = useState<FieldIssue[]>([]);
  const errorSummaryRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (issues.length === 0) return;
    const timer = window.setTimeout(() => {
      errorSummaryRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      errorSummaryRef.current?.focus({ preventScroll: true });
    }, 50);
    return () => window.clearTimeout(timer);
  }, [issues]);
  // Cfg-015: titik klinik per tenant (fallback netral sampai respons tiba).
  const [clinicCoords, setClinicCoords] = useState(FALLBACK_CLINIC_COORDS);
  useEffect(() => {
    let cancelled = false;
    apiRequest<any>('/api/admin/tenant-settings')
      .then((res) => {
        if (cancelled) return;
        const cl = res?.data?.clinicLocation;
        if (!cl || !Number.isFinite(cl.lat) || !Number.isFinite(cl.lng)) return;
        setClinicCoords({
          lat: Number(cl.lat),
          lng: Number(cl.lng),
          name: typeof cl.name === 'string' && cl.name.trim() ? cl.name.trim() : 'Klinik',
        });
      })
      .catch((err) => {
        reportClientError(err, 'CreateReservationModal.fetchTenantSettings');
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const submitRequestIdRef = useRef<string>('');

  // Form State
  const [customerId, setCustomerId] = useState('');
  const [customerSearch, setCustomerSearch] = useState('');
  const [selectedCustomerInfo, setSelectedCustomerInfo] = useState<any | null>(null);
  const [customerResults, setCustomerResults] = useState<any[]>([]);
  const [searchingCustomer, setSearchingCustomer] = useState(false);
  const customerSearchTimerRef = useRef<number | null>(null);
  const customerSearchAbortRef = useRef<AbortController | null>(null);

  // Service Catalog
  const [services, setServices] = useState<ClinicServiceItem[]>([]);
  const [loadingServices, setLoadingServices] = useState(false);
  const [serviceSearch, setServiceSearch] = useState('');
  const [isServiceDropdownOpen, setIsServiceDropdownOpen] = useState(false);

  // Multi-Treatment Selection (Supports multiple instances of the same treatment for 2 children)
  const [selectedTreatments, setSelectedTreatments] = useState<SelectedTreatmentItem[]>([]);
  const [customServiceName, setCustomServiceName] = useState('');
  const [customServiceDuration, setCustomServiceDuration] = useState<number | ''>(60);
  const [customServicePrice, setCustomServicePrice] = useState<number | ''>(0);
  const [customCategory, setCustomCategory] = useState<'BABY' | 'MOMS' | 'BOTH' | 'KIDS' | 'BUNDLE'>('BABY');
  const [customIsAddon, setCustomIsAddon] = useState(false);
  const [showCustomServiceInput, setShowCustomServiceInput] = useState(false);

  // Category Pills (Filter / Overall)
  const [treatmentCategory, setTreatmentCategory] = useState<'BABY' | 'MOMS' | 'BOTH' | 'KIDS' | 'BUNDLE'>('BABY');

  // Date & Time — Fase 2R: cabut silent default 09:00 (anti-jam-senyap), required gate di handleSubmit
  const [bookingDate, setBookingDate] = useState('');
  const [bookingTime, setBookingTime] = useState('');
  // [AG] Fase 2: loyalty otomatis — hook hanya untuk tampilan hasil, memakai
  // bulan booking_date form sebagai acuan ulang tahun. Tanpa state pct lokal.
  const { summary: customerLoyaltySummary } = useCustomerLoyalty(customerId, bookingDate || undefined);

  // Staff & Status — fondasional: dukung semua state pembayaran
  const [assignedStaffId, setAssignedStaffId] = useState('');
  const [status, setStatus] = useState<'pending' | 'confirmed' | 'completed' | 'cancelled' | 'hold'>('confirmed');
  const [notes, setNotes] = useState('');

  // Alamat jalan fisik & patokan rumah (persist ke preferences.address/landmark)
  const [address, setAddress] = useState(initialAddress || '');
  const [landmark, setLandmark] = useState(initialLandmark || '');
  const [customerAddressId, setCustomerAddressId] = useState<string | null>(initialReservation?.customer_address_id || null);
  // Kartu alamat = sumber kebenaran. Drawer dipakai untuk tambah/ubah kartu (seketika).
  const [addressDrawerMode, setAddressDrawerMode] = useState<'add' | 'edit' | null>(null);
  // Admin mulai mengetik alamat manual SEBELUM kartu selesai dimuat.
  // Saat true: input dipertahankan (tidak di-swap ke display) agar fokus tidak hilang.
  const [addressManual, setAddressManual] = useState(false);
  const customerAddressIdRef = useRef<string | null>(initialReservation?.customer_address_id || null);
  useEffect(() => { customerAddressIdRef.current = customerAddressId; }, [customerAddressId]);
  // Anti "data async menimpa ketikan": begitu user mengedit, hidrasi berhenti
  // menulis field tersebut untuk sesi/customer ini.
  const addressTouchedRef = useRef(false);
  const landmarkTouchedRef = useRef(false);
  const ongkirTouchedRef = useRef(false);
  const notesTouchedRef = useRef(false);
  const serviceDropdownRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!isServiceDropdownOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (serviceDropdownRef.current && !serviceDropdownRef.current.contains(e.target as Node)) {
        setIsServiceDropdownOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      setIsServiceDropdownOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEscape, true);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEscape, true);
    };
  }, [isServiceDropdownOpen]);

  // Kanonik fallback: sebagian payload reservasi (list/LiveChat) hanya membawa
  // customer ramping TANPA `preferences.saved_addresses`. Tanpa hidrasi eksplisit,
  // pemilih alamat kosong → admin merasa "tidak bisa pilih alamat". Simpan hasil
  // GET /customers/:id/addresses (sumber kanonik) sebagai override.
  const [authoritativeAddresses, setAuthoritativeAddresses] = useState<any[] | null>(null);
  // Anti fetch berulang saat `selectedCustomerInfo` berganti identitas objek.
  const addressFetchRef = useRef<string | null>(null);
  // Hydrasi detail customer (children + current_age) sekali per customer.
  const customerDetailFetchRef = useRef<string | null>(null);
  // [ISU-1B] User sudah menyentuh daftar anak (edit/tambah/hapus/pilih atau
  // diisi dari pilihan customer) → hidrasi detail tidak boleh menimpa.
  const babiesTouchedRef = useRef(false);

  const savedAddresses: any[] = useMemo(() => {
    const fromProps: any[] = !selectedCustomerInfo
      ? []
      : Array.isArray(selectedCustomerInfo.saved_addresses)
        ? selectedCustomerInfo.saved_addresses
        : Array.isArray(selectedCustomerInfo.preferences?.saved_addresses)
          ? selectedCustomerInfo.preferences.saved_addresses
          : [];
    if (fromProps.length > 0) return fromProps;
    return Array.isArray(authoritativeAddresses) ? authoritativeAddresses : [];
  }, [selectedCustomerInfo, authoritativeAddresses]);

  // Kartu alamat terpilih (sumber kebenaran alamat jadwal)
  const selectedCard = useMemo(
    () => savedAddresses.find((a: any) => a.id === customerAddressId),
    [savedAddresses, customerAddressId]
  );

  // Data anak tersimpan di profil customer (reusable, KNOWN #340).
  const savedChildren = useMemo<any[]>(() => {
    const list = (selectedCustomerInfo as any)?.children;
    return Array.isArray(list) ? list : [];
  }, [selectedCustomerInfo]);

  // Ganti customer → buang daftar kartu milik customer sebelumnya (anti salah-orang).
  useEffect(() => {
    setAuthoritativeAddresses(null);
    addressFetchRef.current = null;
    addressTouchedRef.current = false;
    landmarkTouchedRef.current = false;
    ongkirTouchedRef.current = false;
    notesTouchedRef.current = false;
    setAddressManual(false);
    setForceCustomerDuplicate(false);
  }, [customerId]);

  // Reset hidrasi saat modal ditutup agar buka-ulang tetap menyegarkan kartu.
  useEffect(() => {
    if (!isOpen) {
      addressFetchRef.current = null;
      customerDetailFetchRef.current = null;
      babiesTouchedRef.current = false;
      addressTouchedRef.current = false;
      landmarkTouchedRef.current = false;
      ongkirTouchedRef.current = false;
      notesTouchedRef.current = false;
      setAddressManual(false);
      setForceCustomerDuplicate(false);
      setAuthoritativeAddresses(null);
    }
  }, [isOpen]);

  // [ISU-1B] Daftar customer kini membawa `children`; efek ini menjadi
  // jalur hidrasi deterministik bila payload daftar tidak memuat anak
  // (atau dari sumber lain). Gagal → guard dilepas agar boleh dicoba ulang
  // pada pemilihan berikutnya; sukses hanya mengisi bila user belum
  // menyentuh daftar anak (`babiesTouchedRef`).
  useEffect(() => {
    if (!isOpen || !customerId) return;
    if (!claimCustomerDetailFetch(customerDetailFetchRef, customerId)) return;
    let cancelled = false;
    apiRequest<{ success: boolean; data: any }>(`/api/admin/customers/${customerId}`)
      .then((res: any) => {
        if (cancelled) return;
        const data = res?.data || res;
        if (!data?.id) return;
        setSelectedCustomerInfo((prev: any) => ({ ...(prev || {}), ...data }));
        const mapped = mapChildrenToBabyInputs(data.children);
        if (shouldApplyHydratedBabies(babiesTouchedRef.current, mapped)) {
          setBabies(mapped);
        }
      })
      .catch((err) => {
        releaseCustomerDetailFetch(customerDetailFetchRef, customerId);
        reportClientError(err, 'CreateReservationModal.fetchCustomerDetail');
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, customerId]);

  // Hidrasi kanonik buku alamat: bila payload customer tidak membawa kartu,
  // ambil langsung dari endpoint buku alamat (single source of truth).
  useEffect(() => {
    if (!isOpen || !customerId) return;
    const cust = selectedCustomerInfo;
    const fromProps: any[] | null = Array.isArray(cust?.saved_addresses)
      ? cust.saved_addresses
      : Array.isArray(cust?.preferences?.saved_addresses)
        ? cust.preferences.saved_addresses
        : null;
    if (fromProps && fromProps.length > 0) return;
    if (addressFetchRef.current === customerId) return;
    addressFetchRef.current = customerId;
    let cancelled = false;
    apiRequest<{ success: boolean; addresses: any[] }>(`/api/admin/customers/${customerId}/addresses`)
      .then((res: any) => {
        if (cancelled) return;
        const list = Array.isArray(res) ? res : (res?.addresses || res?.data || []);
        setAuthoritativeAddresses(Array.isArray(list) ? list : []);
      })
      .catch(() => {
        if (!cancelled) setAuthoritativeAddresses([]);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, customerId, selectedCustomerInfo]);

  // Sinkronisasi alamat/patokan: KARTU-FIRST (KNOWN #338/#339).
  // Kartu terpilih = sumber kebenaran. Teks chat/profil root hanya dipakai bila
  // customer belum punya kartu sama sekali (jalur bootstrap).
  useEffect(() => {
    if (!isOpen) return;
    const prefAddress = selectedCustomerInfo?.preferences?.address || selectedCustomerInfo?.address || '';
    const prefLandmark = selectedCustomerInfo?.preferences?.landmark || selectedCustomerInfo?.preferences?.address_notes || selectedCustomerInfo?.address_notes || '';
    const rawAddress = resolveStreetAddress(initialReservation, selectedCustomerInfo) || '';
    const cardAddress = ((initialReservation as any)?.customer_address?.address || '').trim();
    const isInitialCustomer =
      !initialCustomerId || !selectedCustomerInfo?.id || selectedCustomerInfo.id === initialCustomerId;
    // Fallback teks hanya relevan saat belum ada kartu.
    const fallbackText = mode === 'edit'
      ? (cardAddress || prefAddress || rawAddress || initialAddress || '')
      : (isInitialCustomer ? (initialAddress || prefAddress || rawAddress || '') : (prefAddress || ''));
    const fallbackLandmark = mode === 'edit'
      ? (prefLandmark || initialLandmark || '')
      : (isInitialCustomer ? (initialLandmark || prefLandmark || '') : (prefLandmark || ''));

    const initialCardId = initialReservation?.customer_address_id || null;
    const initialCardMissing = Boolean(initialCardId) && !savedAddresses.some((c: any) => c.id === initialCardId);
    const resolved = resolveReservationAddress({
      // Mode edit dengan kartu lama yang tidak ikut di payload: jangan jatuh ke primary
      // (bisa mengubah alamat rumah yang sudah disepakati). Pakai teks reservasi.
      cards: initialCardMissing ? [] : savedAddresses,
      selectedCardId: initialCardMissing ? null : (initialCardId || customerAddressIdRef.current),
      fallbackText,
      fallbackLandmark,
    });

    const manualMode = addressTouchedRef.current || landmarkTouchedRef.current;
    if (manualMode) {
      // Admin sudah mengetik sebelum kartu datang: JANGAN tautkan kartu/swap ke
      // display (fokus & teks harus bertahan). Kartu tetap bisa dipilih manual.
      setAddressManual(true);
      return;
    }

    setCustomerAddressId(resolved.card?.id ?? (initialCardMissing ? initialCardId : null));
    setAddress(resolved.address);
    setLandmark(resolved.landmark);
    if (resolved.card && resolved.ongkir != null && !ongkirTouchedRef.current) {
      setOngkir(resolved.ongkir);
    }
  }, [isOpen, mode, initialAddress, initialLandmark, initialCustomerId, selectedCustomerInfo, initialReservation, savedAddresses]);

  // Self-healing staff list jika props kosong (misal dibuka dari Live Chat sebelum parent selesai fetch)
  const [internalStaffList, setInternalStaffList] = useState<StaffOption[]>(staffList || []);
  useEffect(() => {
    if (staffList && staffList.length > 0) {
      setInternalStaffList(staffList);
    } else if (isOpen) {
      apiRequest('/api/admin/staff')
        .then((res: any) => {
          const list = res?.data || (Array.isArray(res) ? res : []);
          if (Array.isArray(list) && list.length > 0) setInternalStaffList(list);
        })
        .catch((err) => {
          reportClientError(err, 'CreateReservationModal.fetchStaffList');
        });
    }
  }, [staffList, isOpen]);
  const effectiveStaffList = useMemo(() => {
    return internalStaffList && internalStaffList.length > 0 ? internalStaffList : (staffList || []);
  }, [internalStaffList, staffList]);

  // Payment Breakdown & Discounts
  const [ongkir, setOngkir] = useState<number | ''>(0);
  const [discount, setDiscount] = useState<number | ''>(0);

  // Multi-Session Package State
  type SeriesIntervalPreset = 'DAILY' | 'EVERY_2_DAYS' | 'EVERY_3_DAYS' | 'WEEKLY' | 'TWICE_DAILY';
  const [isMultiSession, setIsMultiSession] = useState(false);
  const [multiSessionReviewed, setMultiSessionReviewed] = useState(false);
  const [forceCustomerDuplicate, setForceCustomerDuplicate] = useState(false);
  const [multiSessionTotal, setMultiSessionTotal] = useState(0);
  const [seriesInterval, setSeriesInterval] = useState<SeriesIntervalPreset>('DAILY');
  const [conflictSessionNumber, setConflictSessionNumber] = useState<number | null>(null);
  const [multiSessionSchedule, setMultiSessionSchedule] = useState<Array<{
    sessionNumber: number;
    date: string;
    time: string;
    staffId: string;
  }>>([]);

  // Setiap perubahan jadwal sesi membatalkan persetujuan review.
  useEffect(() => {
    if (!isMultiSession) return;
    setMultiSessionReviewed(false);
  }, [isMultiSession, multiSessionSchedule]);

  const buildSeriesSchedule = (
    total: number,
    interval: SeriesIntervalPreset,
    startDateStr: string,
    startTimeStr: string,
    defaultStaffId: string
  ) => {
    const schedule = [];
    const baseDate = startDateStr ? new Date(`${startDateStr}T00:00:00`) : getTodayWibDate();
    const baseTime = startTimeStr || '09:00';

    for (let i = 0; i < total; i++) {
      let dayOffset = 0;
      let time = baseTime;

      if (interval === 'DAILY') {
        dayOffset = i;
      } else if (interval === 'EVERY_2_DAYS') {
        dayOffset = i * 2;
      } else if (interval === 'EVERY_3_DAYS') {
        dayOffset = i * 3;
      } else if (interval === 'WEEKLY') {
        dayOffset = i * 7;
      } else if (interval === 'TWICE_DAILY') {
        dayOffset = Math.floor(i / 2);
        time = i % 2 === 0 ? baseTime : '15:00';
      }

      const d = new Date(baseDate);
      d.setDate(d.getDate() + dayOffset);
      const dateStr = getWibDateKey(d);
      schedule.push({
        sessionNumber: i + 1,
        date: dateStr,
        time,
        staffId: defaultStaffId || '',
      });
    }
    return schedule;
  };

  const handleIntervalPresetChange = (newInterval: SeriesIntervalPreset) => {
    setSeriesInterval(newInterval);
    const startD = multiSessionSchedule[0]?.date || bookingDate || getWibDateKey(getTodayWibDate());
    const startT = multiSessionSchedule[0]?.time || bookingTime || '09:00';
    const total = multiSessionSchedule.length > 0 ? multiSessionSchedule.length : (multiSessionTotal || 3);
    const updated = buildSeriesSchedule(total, newInterval, startD, startT, assignedStaffId || '');
    setMultiSessionSchedule(updated);
  };

  const handleAddSessionRow = () => {
    const current = [...multiSessionSchedule];
    const nextNum = current.length + 1;
    let nextDate = bookingDate || getWibDateKey(getTodayWibDate());
    let nextTime = bookingTime || '09:00';
    if (current.length > 0) {
      const last = current[current.length - 1];
      const d = new Date(`${last.date}T00:00:00`);
      const offset = seriesInterval === 'EVERY_2_DAYS' ? 2 : seriesInterval === 'EVERY_3_DAYS' ? 3 : seriesInterval === 'WEEKLY' ? 7 : 1;
      d.setDate(d.getDate() + offset);
      nextDate = getWibDateKey(d);
      nextTime = last.time;
    }
    current.push({
      sessionNumber: nextNum,
      date: nextDate,
      time: nextTime,
      staffId: assignedStaffId || '',
    });
    setMultiSessionSchedule(current);
    setMultiSessionTotal(current.length);
  };

  const handleRemoveSessionRow = (sessionNumber: number) => {
    if (multiSessionSchedule.length <= 2) {
      toast('Minimal paket berseri adalah 2 sesi.', 'info');
      return;
    }
    const filtered = multiSessionSchedule
      .filter((s) => s.sessionNumber !== sessionNumber)
      .map((s, idx) => ({ ...s, sessionNumber: idx + 1 }));
    setMultiSessionSchedule(filtered);
    setMultiSessionTotal(filtered.length);
  };

  const handleEnableCustomMultiSession = (initialCount = 3) => {
    setIsMultiSession(true);
    setMultiSessionReviewed(false);
    setMultiSessionTotal(initialCount);
    const startD = bookingDate || getWibDateKey(getTodayWibDate());
    const startT = bookingTime || '09:00';
    const schedule = buildSeriesSchedule(initialCount, seriesInterval, startD, startT, assignedStaffId || '');
    setMultiSessionSchedule(schedule);
  };

  // Delivery Tiers State (SaaS-Ready from DB)
  const [deliveryTiers, setDeliveryTiers] = useState<DeliveryTierItem[]>([]);

  useEffect(() => {
    apiRequest('/api/admin/delivery-tiers')
      .then((res) => {
        const list = Array.isArray(res) ? res : res?.data || [];
        if (Array.isArray(list) && list.length > 0) {
          setDeliveryTiers(list);
        }
      })
      .catch((err) => {
        reportClientError(err, 'CreateReservationModal.fetchDeliveryTiers');
      });
  }, []);

  // Live Reservations Synchronizer
  const [loadedReservations, setLoadedReservations] = useState<Reservation[]>([]);
  const [loadingReservations, setLoadingReservations] = useState(false);

  // Children / Babies (Multi-Anak Support)
  const [babies, setBabies] = useState<Array<{ name: string; ageText: string }>>([]);
  // Indeks anak yang sedang dibuka form edit/tambah (anak tersimpan cukup tampil sebagai kartu).
  const [editingChildIndexes, setEditingChildIndexes] = useState<number[]>([]);

  // (Fase 3: toggle Ringkas/Lengkap dihapus — anti-bloat, tombol kustom selalu terlihat)

  // Modals & Recommendations UI
  const [showBookedSlotsModal, setShowBookedSlotsModal] = useState(false);
  const [recommendations, setRecommendations] = useState<SlotRecommendation[]>([]);
  const [hasCalculatedRecommendations, setHasCalculatedRecommendations] = useState(false);
  const initializedEditIdRef = useRef<string | null>(null);
  const hydratedWithLiveCatalogRef = useRef<boolean>(false);
  // Double-booking conflict UX (409 DUPLICATE_BOOKING / STAFF_COLLISION)
  const [conflictInfo, setConflictInfo] = useState<{ code: string; message: string; existingReservation: any } | null>(null);
  const [showConflictModal, setShowConflictModal] = useState(false);

  // Form Draft Persistence Hook (1-hour TTL) — payload lengkap termasuk multi-sesi & kustom
  const currentFormPayload = useMemo(() => ({
    customerId,
    customerSearch,
    selectedCustomerInfo,
    treatmentCategory,
    bookingDate,
    bookingTime,
    assignedStaffId,
    status,
    notes,
    address,
    landmark,
    customerAddressId,
    ongkir,
    discount,
    babies,
    selectedTreatments,
    isMultiSession,
    multiSessionTotal,
    multiSessionSchedule,
    customServiceName,
    customServiceDuration,
    customServicePrice,
    customCategory,
    customIsAddon,
    showCustomServiceInput,
  }), [
    customerId,
    customerSearch,
    selectedCustomerInfo,
    treatmentCategory,
    bookingDate,
    bookingTime,
    assignedStaffId,
    status,
    notes,
    address,
    landmark,
    customerAddressId,
    ongkir,
    discount,
    babies,
    selectedTreatments,
    isMultiSession,
    multiSessionTotal,
    multiSessionSchedule,
    customServiceName,
    customServiceDuration,
    customServicePrice,
    customCategory,
    customIsAddon,
    showCustomServiceInput,
  ]);

  const handleRestoreDraft = (restored: any) => {
    if (!restored) return;
    // Draf yang dipulihkan adalah keputusan user — jangan ditimpa hidrasi async.
    if (restored.address !== undefined) addressTouchedRef.current = true;
    if (restored.landmark !== undefined) landmarkTouchedRef.current = true;
    if (restored.notes !== undefined) notesTouchedRef.current = true;
    if (restored.ongkir !== undefined) ongkirTouchedRef.current = true;
    if (!restored.customerAddressId && (restored.address !== undefined || restored.landmark !== undefined)) {
      setAddressManual(true);
    }
    // 4.4 Sanitasi tanggal & re-validasi harga saat restore
    let sanitizedDate = restored.bookingDate;
    if (sanitizedDate) {
      try {
        const todayKey = getWibDateKey(new Date());
        if (sanitizedDate < todayKey) {
          sanitizedDate = getTomorrowWibDateKey();
          toast(`Tanggal draf sudah lewat: disesuaikan ke besok (${sanitizedDate}).`, 'info');
        }
      } catch {
        // safe-catch-ok: unparseable legacy draft date preserves existing value
      }
    }
    // Re-sinkronisasi harga dengan katalog aktif (hindari tarif usang) — hanya bila katalog tersedia
    let sanitizedTreatments = restored.selectedTreatments;
    if (Array.isArray(sanitizedTreatments) && sanitizedTreatments.length > 0 && services.length > 0) {
      sanitizedTreatments = sanitizedTreatments.map((t: any) => {
        const norm = (t.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const match = services.find((s: any) => s.name.toLowerCase().replace(/[^a-z0-9]/g, '') === norm);
        if (match && (match as any).promoPrice != null) {
          return { ...t, price: (match as any).promoPrice ?? (match as any).price ?? t.price };
        }
        return t;
      });
    }
    if (restored.customerId !== undefined) setCustomerId(restored.customerId);
    if (restored.customerSearch !== undefined) setCustomerSearch(restored.customerSearch);
    if (restored.selectedCustomerInfo !== undefined) setSelectedCustomerInfo(restored.selectedCustomerInfo);
    if (restored.treatmentCategory !== undefined) setTreatmentCategory(restored.treatmentCategory);
    if (sanitizedDate !== undefined) setBookingDate(sanitizedDate);
    if (restored.bookingTime !== undefined) setBookingTime(restored.bookingTime);
    if (restored.assignedStaffId !== undefined) setAssignedStaffId(restored.assignedStaffId);
    if (restored.status !== undefined) setStatus(restored.status);
    if (restored.notes !== undefined) setNotes(restored.notes);
    if (restored.address !== undefined) setAddress(restored.address);
    if (restored.landmark !== undefined) setLandmark(restored.landmark);
    if (restored.customerAddressId !== undefined) setCustomerAddressId(restored.customerAddressId);
    if (restored.ongkir !== undefined) setOngkir(restored.ongkir);
    if (restored.discount !== undefined) setDiscount(restored.discount);
    if (restored.babies !== undefined) { babiesTouchedRef.current = true; setBabies(restored.babies); }
    if (sanitizedTreatments !== undefined) setSelectedTreatments(sanitizedTreatments);
    if (restored.isMultiSession !== undefined) setIsMultiSession(restored.isMultiSession);
    if (restored.isMultiSession) setMultiSessionReviewed(false);
    if (restored.multiSessionTotal !== undefined) setMultiSessionTotal(restored.multiSessionTotal);
    if (restored.multiSessionSchedule !== undefined) setMultiSessionSchedule(restored.multiSessionSchedule);
    if (restored.customServiceName !== undefined) setCustomServiceName(restored.customServiceName);
    if (restored.customServiceDuration !== undefined) setCustomServiceDuration(restored.customServiceDuration);
    if (restored.customServicePrice !== undefined) setCustomServicePrice(restored.customServicePrice);
    if (restored.customCategory !== undefined) setCustomCategory(restored.customCategory);
    if (restored.customIsAddon !== undefined) setCustomIsAddon(restored.customIsAddon);
    if (restored.showCustomServiceInput !== undefined) setShowCustomServiceInput(restored.showCustomServiceInput);

    // Kartu tetap sumber kebenaran: bila draft menautkan kartu, alamat mengikuti kartu.
    const restoredCards: any[] = Array.isArray(restored.selectedCustomerInfo?.saved_addresses)
      ? restored.selectedCustomerInfo.saved_addresses
      : Array.isArray(restored.selectedCustomerInfo?.preferences?.saved_addresses)
        ? restored.selectedCustomerInfo.preferences.saved_addresses
        : [];
    const restoredCard = restored.customerAddressId
      ? restoredCards.find((c: any) => c.id === restored.customerAddressId)
      : null;
    if (restoredCard) {
      if (restoredCard.address) setAddress(restoredCard.address);
      if (restoredCard.landmark) setLandmark(restoredCard.landmark);
      if (restoredCard.ongkir != null) setOngkir(restoredCard.ongkir);
    }
    setIsFormDirty(false);
  };

  const resetModalState = useCallback(() => {
    submitRequestIdRef.current = '';
    setCustomerId('');
    setCustomerSearch('');
    setSelectedCustomerInfo(null);
    setCustomerResults([]);
    setAuthoritativeAddresses(null);
    setSelectedTreatments([]);
    setCustomServiceName('');
    setCustomServiceDuration(60);
    setCustomServicePrice(0);
    setCustomCategory('BABY');
    setCustomIsAddon(false);
    setShowCustomServiceInput(false);
    setBookingDate('');
    setBookingTime('');
    setAssignedStaffId('');
    setStatus('confirmed');
    setNotes('');
    setAddress('');
    setLandmark('');
    setCustomerAddressId(null);
    setAddressDrawerMode(null);
    setOngkir(0);
    setDiscount(0);
    setIsMultiSession(false);
    setMultiSessionReviewed(false);
    setForceCustomerDuplicate(false);
    setMultiSessionTotal(0);
    setMultiSessionSchedule([]);
    setBabies([]);
    babiesTouchedRef.current = false;
    setEditingChildIndexes([]);
    setRecommendations([]);
    setHasCalculatedRecommendations(false);
    setIsFormDirty(false);
    setConflictInfo(null);
    setShowConflictModal(false);
    setServiceSearch('');
    setIsServiceDropdownOpen(false);
  }, []);

  useEffect(() => {
    if (!isOpen) {
      resetModalState();
      initializedEditIdRef.current = null;
    }
  }, [isOpen]);

  const isReservationDraftMeaningful = useCallback((data: typeof currentFormPayload) => {
    if (!data) return false;
    const hasTreatments = Array.isArray(data.selectedTreatments) && data.selectedTreatments.length > 0;
    const hasBabies = Array.isArray(data.babies) && data.babies.some((b: any) => b?.name?.trim() || b?.ageText?.trim());
    const hasNotes = Boolean(data.notes && data.notes.trim().length > 0);
    const hasDiscount = typeof data.discount === 'number' && data.discount > 0;
    const hasAssignedStaff = Boolean(data.assignedStaffId && data.assignedStaffId.trim().length > 0);
    const hasMultiSession = Boolean((data as any).isMultiSession || (Array.isArray((data as any).multiSessionSchedule) && (data as any).multiSessionSchedule.length > 0));
    const hasCustom = Boolean((data as any).customServiceName && String((data as any).customServiceName).trim().length > 0);

    return hasTreatments || hasBabies || hasNotes || hasDiscount || hasAssignedStaff || hasMultiSession || hasCustom;
  }, []);

  const effectiveCustomerId = customerId || (initialCustomer as any)?.id || initialCustomerId || '';

  // Peringatan Jadwal Aktif — cegah split-brain duplicate booking (customer sudah
  // punya reservasi confirmed/hold hari ini atau ke depan). Hanya mode create.
  const [activeReservations, setActiveReservations] = useState<any[]>([]);
  useEffect(() => {
    if (!isOpen || mode === 'edit' || !effectiveCustomerId) {
      setActiveReservations([]);
      return;
    }
    let cancelled = false;
    apiRequest(`/api/admin/customers/${effectiveCustomerId}/active-reservations`)
      .then((res: any) => {
        if (cancelled) return;
        const list = Array.isArray(res?.data) ? res.data : [];
        setActiveReservations(list);
      })
      .catch(() => {
        if (!cancelled) setActiveReservations([]);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, mode, effectiveCustomerId]);
  // Isolasi ketat: HANYA aktifkan draf jika customer sudah teridentifikasi (anti-leakage)
  const draftKey = effectiveCustomerId ? `reservation_cust_${effectiveCustomerId}` : '';
  const [isFormDirty, setIsFormDirty] = useState(false);
  const { hasDraft, draftTimeAgo, saveDraftManually, restoreDraft, discardDraft } = useFormDraft(
    draftKey,
    currentFormPayload,
    handleRestoreDraft,
    {
      enabled: Boolean(isOpen && mode !== 'edit' && draftKey),
      isMeaningful: isReservationDraftMeaningful,
      isDirty: isFormDirty,
    }
  );
  const formDirtyContainerRef = useRef<HTMLFormElement>(null);

  // Safe close dengan konfirmasi draf (anti window.confirm — useUiFeedback)
  const handleSafeClose = useCallback(async () => {
    if (isFormDirty && hasDraft) {
      const wantToDiscard = await confirm({
        title: 'Tinggalkan Formulir?',
        message: 'Terdapat perubahan yang belum disimpan. Apakah ingin membuang draf ini?',
        confirmText: 'Ya, Buang Draf',
        cancelText: 'Simpan Draf',
        danger: true,
      });
      if (wantToDiscard) {
        discardDraft(true);
        setIsFormDirty(false);
      }
    } else if (isFormDirty && isReservationDraftMeaningful(currentFormPayload)) {
      // Ada ketikan bermakna yang belum sempat jadi draf (debounce belum fire) — tawarkan simpan
      const wantToDiscard = await confirm({
        title: 'Tinggalkan Formulir?',
        message: 'Terdapat perubahan yang belum disimpan. Apakah ingin membuang perubahan ini?',
        confirmText: 'Ya, Buang',
        cancelText: 'Tetap di Form',
        danger: true,
      });
      if (!wantToDiscard) return;
      discardDraft(true);
      setIsFormDirty(false);
    }
    onClose();
  }, [isFormDirty, hasDraft, confirm, discardDraft, isReservationDraftMeaningful, currentFormPayload, onClose]);

  // Dirty tracking via DOM events (input/change/click button) — anti phantom auto-save
  useEffect(() => {
    if (!isOpen || mode === 'edit') return;
    const el = formDirtyContainerRef.current;
    if (!el) return;
    const mark = () => setIsFormDirty(true);
    el.addEventListener('input', mark);
    el.addEventListener('change', mark);
    const clickMark = (e: Event) => {
      const t = e.target as HTMLElement;
      if (t.closest('button')) mark();
    };
    el.addEventListener('click', clickMark);
    return () => {
      el.removeEventListener('input', mark);
      el.removeEventListener('change', mark);
      el.removeEventListener('click', clickMark);
    };
  }, [isOpen, mode]);

  // Fase 2 — Soft-keyboard handling (mobile): saat input menerima fokus, gulir ke
  // tengah area form agar tidak tertutup keyboard virtual. Gerbang deterministik:
  // HANYA viewport < 640px (desktop keyboard-fisik tidak perlu auto-scroll janky).
  useEffect(() => {
    if (!isOpen) return;
    const container = formDirtyContainerRef.current;
    if (!container) return;
    if (typeof window.matchMedia === 'function' && !window.matchMedia('(max-width: 639px)').matches) return;
    let scrollTimer: number | undefined;
    const handleFocusIn = (e: FocusEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      const tag = target.tagName?.toLowerCase();
      if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') return;
      window.clearTimeout(scrollTimer);
      scrollTimer = window.setTimeout(() => {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 120);
    };
    container.addEventListener('focusin', handleFocusIn);
    return () => {
      window.clearTimeout(scrollTimer);
      container.removeEventListener('focusin', handleFocusIn);
    };
  }, [isOpen]);

  // Load clinic services catalog with auto-repair
  useEffect(() => {
    async function loadCatalog() {
      try {
        setLoadingServices(true);
        const res = await apiRequest('/api/admin/services');
        const list = Array.isArray(res) ? res : res?.data || [];
        const activeList = list.filter((s: ClinicServiceItem) => s.isActive !== false);
        // Single source: DB/API. Empty list = tampilkan empty state, bukan harga fallback.
        setServices(activeList);

        // Auto-repair any selected treatments that currently have price === 0
        setSelectedTreatments((prev) => {
          if (!prev || prev.length === 0) return prev;
          let changed = false;
          const next = prev.map((t) => {
            if (!t.price || t.price === 0) {
              const matched = matchCatalogService(t.name, activeList as any);
              if (matched) {
                changed = true;
                return {
                  ...t,
                  price: matched.promoPrice || matched.originalPrice || 0,
                  serviceId: t.serviceId.startsWith('custom-') ? matched.id : t.serviceId,
                };
              }
            }
            return t;
          });
          return changed ? next : prev;
        });
      } catch {
        setServices([]);
      } finally {
        setLoadingServices(false);
      }
    }
    if (isOpen) {
      loadCatalog();
    }
  }, [isOpen]);

  // FASE 3.1: reaktif per-tanggal — selaras WIB backend, fallback prop existingReservations (R5)
  const reservationsFetchKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isOpen) {
      reservationsFetchKeyRef.current = null;
      return;
    }
    // KNOWN #341: kunci per hari + jumlah prop, bukan identitas objek/array dari parent.
    const fetchKey = `${bookingDate || 'no-date'}|${Array.isArray(existingReservations) ? existingReservations.length : 0}`;
    if (!shouldRunGuard(reservationsFetchKeyRef.current, fetchKey)) return;
    reservationsFetchKeyRef.current = fetchKey;

    if (bookingDate) {
      setLoadingReservations(true);
      apiRequest(`/api/admin/reservations?startDate=${bookingDate}&endDate=${bookingDate}&status=all&pageSize=100`)
        .then((res) => {
          const list = Array.isArray(res) ? res : res?.reservations || res?.data || [];
          setLoadedReservations(list);
        })
        .catch((err) => {
          console.error('Gagal memuat jadwal reservasi untuk modal:', err);
        })
        .finally(() => setLoadingReservations(false));
      return;
    }
    // Fallback saat bookingDate kosong (mis. edit tanpa tanggal): pakai prop atau fetch 300
    if (Array.isArray(existingReservations) && existingReservations.length > 0) {
      setLoadedReservations(existingReservations);
    } else {
      setLoadingReservations(true);
      apiRequest('/api/admin/reservations?pageSize=300')
        .then((res) => {
          const list = Array.isArray(res) ? res : res?.reservations || res?.data || [];
          setLoadedReservations(list);
        })
        .catch((err) => {
          console.error('Gagal memuat jadwal reservasi untuk modal:', err);
        })
        .finally(() => setLoadingReservations(false));
    }
  }, [isOpen, bookingDate, existingReservations]);

  // Sync initial target slot if opened via calendar slot click
  const slotTargetKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isOpen) {
      slotTargetKeyRef.current = null;
      return;
    }
    if (initialSlotTarget) {
      // KNOWN #341: objek baru dengan isi sama tidak boleh me-reset tanggal/jam.
      const slotKey = buildSlotTargetKey(initialSlotTarget);
      if (!shouldRunGuard(slotTargetKeyRef.current, slotKey)) return;
      slotTargetKeyRef.current = slotKey;
      // Dukung dua bentuk date: Date object (kalender) & string YYYY-MM-DD (LiveChat)
      const rawDate: any = (initialSlotTarget as any).date;
      if (typeof rawDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
        setBookingDate(rawDate);
      } else if (rawDate) {
        setBookingDate(getWibDateKey(rawDate));
      }
      // Prioritas timeStr (HH:MM dari chat), fallback hour
      const ts = (initialSlotTarget as any).timeStr as string | undefined;
      if (ts && /^\d{1,2}:\d{2}$/.test(ts)) {
        setBookingTime(ts);
      } else {
        const hh = String((initialSlotTarget as any).hour ?? 9).padStart(2, '0');
        setBookingTime(`${hh}:00`);
      }
      if ((initialSlotTarget as any).staffId) {
        setAssignedStaffId((initialSlotTarget as any).staffId);
      }
    } else if (isOpen && !bookingDate && mode !== 'edit' && slotTargetKeyRef.current === null) {
      // Fallback besok HANYA untuk mode pembuatan baru, JANGAN untuk mode edit.
      // Default H+1 (besok dari today) untuk kenyamanan pemesanan kunjungan.
      // Fase 2R: jam dibiarkan kosong (required) — anti silent 09:00.
      slotTargetKeyRef.current = '__tomorrow__';
      setBookingDate(getTomorrowWibDateKey());
      setBookingTime('');
    }
  }, [isOpen, initialSlotTarget, mode]);

  // Auto-populate customer if initialCustomer is provided
  // F-B2: mode edit TIDAK memakai auto-populate dari prop (bisa ramping/sintetik);
  // sumber kebenaran edit = efek hidrasi edit + fetch detail. auto-populate hanya create.
  // KNOWN #341: pemicu memakai ID stabil + ref guard, bukan identitas objek prop.
  const autoPopulateKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isOpen) {
      autoPopulateKeyRef.current = null;
      return;
    }
    if (mode === 'edit') return;
    const autoKey = buildAutoPopulateKey(initialCustomer?.id, initialCustomerId);
    if (!shouldRunGuard(autoPopulateKeyRef.current, autoKey)) return;
    autoPopulateKeyRef.current = autoKey;

    if (initialCustomer) {
      handleSelectCustomer(initialCustomer);
    } else if (initialCustomerId && !customerId) {
      apiRequest(`/api/admin/customers/${initialCustomerId}`)
        .then((res) => {
          const c = res?.customer || res?.data || res;
          if (c?.id) handleSelectCustomer(c);
        })
        .catch((err) => {
          reportClientError(err, 'CreateReservationModal.prefillCustomer');
        });
    }
  }, [isOpen, initialCustomer?.id, initialCustomerId, mode]);

  // Pre-fill state when opened in edit mode — Fase 3R anti-race hidrasi katalog
  useEffect(() => {
    if (isOpen && mode === 'edit' && initialReservation) {
      const isLiveCatalogReady = services.length > 0;
      const alreadyHydratedForm = initializedEditIdRef.current === initialReservation.id;

      if (alreadyHydratedForm) {
        // Anti-race: form utama SUDAH terhidrasi. Saat katalog live tiba di latar
        // belakang, HANYA remap harga/durasi treatment — DILARANG menimpa pilihan
        // admin (assignedStaffId, tanggal, customer, catatan) yang mungkin sudah diedit.
        if (hydratedWithLiveCatalogRef.current) return;
        if (!isLiveCatalogReady) return;
        hydratedWithLiveCatalogRef.current = true;
        if (initialReservation.treatment_detail) {
          try {
            const rawBabies = initialReservation.customer?.children || (initialReservation as any).children || (initialReservation as any).baby_details || [];
            const parsed = parseTreatmentsFromDetail(initialReservation.treatment_detail, services, initialReservation.purchase_value, rawBabies as any);
            if (parsed.length > 0) setSelectedTreatments(parsed);
          } catch {
            // safe-catch-ok: unparseable legacy treatment detail leaves form manual
          }
        }
        return;
      }

      // Hidrasi form utama — hanya SEKALI per reservasi.
      initializedEditIdRef.current = initialReservation.id;
      if (isLiveCatalogReady) hydratedWithLiveCatalogRef.current = true;

      const res = initialReservation;
      const cust = res.customer;
      if (cust) {
        setCustomerId(cust.id || res.customer_id || '');
        setSelectedCustomerInfo(cust);
        setCustomerSearch(`${cust.name || 'Bunda'} (${cust.phone || ''})`);
        const existingFee = res.delivery_fee ?? (res as any).ongkir;
        if (existingFee !== undefined && existingFee !== null && !isNaN(Number(existingFee))) {
          setOngkir(Number(existingFee));
        } else {
          setOngkir(resolveCustomerDefaultOngkir(cust, deliveryTiers));
        }
      } else if (res.customer_id) {
        setCustomerId(res.customer_id);
      }
      // F-B1: deep hydration berbasis KELENGKAPAN (bukan truthiness). Bootstrap
      // LiveChat membawa objek ramping (tanpa preferences/children/raw_text) tapi
      // tetap truthy → dulu fetch dilewati. Bila customer/reservasi tidak lengkap,
      // ambil 1x detail kanonik `GET /reservation/:id` (customer+children+baby_details).
      const custHasLocation = Boolean(cust?.preferences?.address || cust?.preferences?.full_address || cust?.address);
      const custHasChildren = Array.isArray(cust?.children) && cust.children.length > 0;
      const resHasRaw = Boolean((res as any).raw_text);
      // Buku alamat WAJIB ikut dinilai: payload ramping (LiveChat/list) bisa punya
      // phone + distance_km + children tapi TANPA preferences.saved_addresses →
      // pemilih alamat hilang. Dulu gate ini melewatkan fetch detail.
      const custHasAddressBook = Array.isArray(cust?.saved_addresses)
        ? cust.saved_addresses.length > 0
        : Boolean(Array.isArray(cust?.preferences?.saved_addresses) && cust.preferences.saved_addresses.length > 0);
      const needsFullFetch = Boolean(res.id) && (!cust || !custHasAddressBook || (!custHasLocation && !custHasChildren) || !resHasRaw);
      if (needsFullFetch) {
        apiRequest(`/api/admin/reservation/${res.id}`)
          .then((r: any) => {
            const data = r?.data || r;
            const c = data?.customer;
            if (c?.id) {
              setCustomerId(c.id);
              setSelectedCustomerInfo(c);
              setCustomerSearch(`${c.name || 'Bunda'} (${c.phone || ''})`);
              const existingFee = (data as any)?.delivery_fee ?? (data as any)?.ongkir ?? res.delivery_fee ?? (res as any).ongkir;
              if (existingFee !== undefined && existingFee !== null && !isNaN(Number(existingFee))) {
                setOngkir(Number(existingFee));
              } else {
                setOngkir(resolveCustomerDefaultOngkir(c, deliveryTiers));
              }
            }
            const fullBabies = (c?.children && c.children.length > 0)
              ? c.children
              : ((data?.children && data.children.length > 0) ? data.children : (data?.baby_details || []));
            if (Array.isArray(fullBabies) && fullBabies.length > 0) {
              babiesTouchedRef.current = true;
              setBabies(fullBabies.map((b: any) => ({ name: b.name || '', ageText: b.current_age || b.raw_age_text || b.age || b.ageText || '' })));
            }
            const fullAddress = resolveStreetAddress(data, c) || c?.preferences?.address || c?.address || '';
            if (fullAddress) setAddress(fullAddress);
            const fullLandmark = c?.preferences?.landmark || c?.preferences?.address_notes || (data?.customer as any)?.preferences?.landmark || '';
            if (fullLandmark) setLandmark(fullLandmark);
            // [Fase 6][K-1] Hidrasi diskon dari detail kanonik (sumber paling lengkap).
            const fullDiscount = (data as any)?.discount_amount;
            if (fullDiscount !== undefined && fullDiscount !== null && fullDiscount !== '') {
              const dn = Number(fullDiscount);
              if (Number.isFinite(dn)) setDiscount(Math.max(0, Math.round(dn)));
            }
          })
          .catch((err) => {
            reportClientError(err, 'CreateReservationModal.fetchReservationDetail');
          });
      }

      if (res.treatment_category) {
        const cat = res.treatment_category as any;
        setTreatmentCategory(cat === 'BUNDLE' ? 'BOTH' : cat);
      }

      if (res.booking_date) {
        try {
          const d = new Date(res.booking_date);
          if (!isNaN(d.getTime())) {
            setBookingDate(getWibDateKey(d));
            const { timeFormatted } = getWibHoursAndMinutes(d);
            setBookingTime(timeFormatted);
          }
        } catch {
          // safe-catch-ok: invalid booking_date falls back to previous form value
        }
      }

      // Selalu tetapkan nilai pasti, jangan biarkan stale state dari modal sebelumnya
      setAssignedStaffId(res.assigned_staff_id || (res as any).assigned_staff?.id || '');

       // Hold tetap 'hold' saat dibuka; flip ke confirmed hanya saat Simpan ditekan.
       const validStatus = (['pending', 'confirmed', 'completed', 'cancelled', 'hold'].includes(res.status) ? res.status : 'confirmed');
      setStatus(validStatus as any);
      const extractedNotes = res.notes || (() => {
        if (!res.raw_text) return '';
        const match = res.raw_text.match(/(?:^|\n)Catatan:\s*([\s\S]*)$/i);
        return match ? match[1].trim() : '';
      })();
      setNotes(extractedNotes);

      // [Fase 6][K-1] Hidrasi diskon dari reservasi agar form edit tidak mengirim 0 palsu
      // yang menimpa diskon legacy/loyalty. Sumber: discount_amount kanonis.
      const rawDiscount = (res as any).discount_amount;
      if (rawDiscount !== undefined && rawDiscount !== null && rawDiscount !== '') {
        const n = Number(rawDiscount);
        setDiscount(Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0);
      } else {
        setDiscount(0);
      }

      // W3: hidrasi alamat/patokan eksplisit saat edit (anti field kosong) — prioritas
      // initialAddress (chat) → preferences → kolom legacy → raw_text form.
      const editAddress =
        initialAddress
        || cust?.preferences?.address
        || cust?.address
        || (res as any).address
        || resolveStreetAddress(res, cust)
        || '';
      if (editAddress) setAddress(editAddress);
      const editLandmark =
        initialLandmark
        || cust?.preferences?.landmark
        || cust?.preferences?.address_notes
        || (res.customer as any)?.preferences?.landmark
        || '';
      if (editLandmark) setLandmark(editLandmark);

      // Children / babies pre-fill — fallback ke baby_details untuk reservasi lama
      const rawBabies = cust?.children || res.children || (res as any).baby_details || [];
      if (Array.isArray(rawBabies) && rawBabies.length > 0) {
        babiesTouchedRef.current = true;
        setBabies(
          rawBabies.map((b: any) => ({
            name: b.name || '',
            ageText: b.ageText || b.age || b.raw_age_text || b.current_age || '',
          }))
        );
      }

      // Treatments pre-fill — sertakan babies untuk mapping assignedChildIndex yang benar
      if (res.treatment_detail) {
        try {
          const parsed = parseTreatmentsFromDetail(res.treatment_detail, services, res.purchase_value, rawBabies as any);
          if (parsed.length > 0) {
            setSelectedTreatments(parsed);
          }
        } catch {
          // safe-catch-ok: unparseable legacy treatment detail leaves form manual
        }
      }
    } else if (!isOpen) {
      initializedEditIdRef.current = null;
      hydratedWithLiveCatalogRef.current = false;
    }
  }, [isOpen, mode, initialReservation, services, initialAddress, initialLandmark]);

  // Customer search
  const handleCustomerSearch = (query: string) => {
    setCustomerSearch(query);
    if (customerSearchTimerRef.current !== null) {
      window.clearTimeout(customerSearchTimerRef.current);
      customerSearchTimerRef.current = null;
    }
    if (customerSearchAbortRef.current) {
      customerSearchAbortRef.current.abort();
      customerSearchAbortRef.current = null;
    }
    if (!query || query.trim().length < 2) {
      setCustomerResults([]);
      setSearchingCustomer(false);
      return;
    }
    setSearchingCustomer(true);
    customerSearchTimerRef.current = window.setTimeout(async () => {
      const controller = new AbortController();
      customerSearchAbortRef.current = controller;
      try {
        const params = new URLSearchParams({ search: query.trim(), pageSize: '20' });
        const res = await apiRequest(`/api/admin/customers?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          setCustomerResults(res?.customers || res?.data || []);
        }
      } catch {
        if (!controller.signal.aborted) setCustomerResults([]);
      } finally {
        if (!controller.signal.aborted) setSearchingCustomer(false);
      }
    }, 300);
  };

  useEffect(
    () => () => {
      if (customerSearchTimerRef.current !== null) {
        window.clearTimeout(customerSearchTimerRef.current);
      }
      if (customerSearchAbortRef.current) customerSearchAbortRef.current.abort();
    },
    []
  );

  const handleSelectCustomer = (c: any) => {
    setCustomerId(c.id);
    setSelectedCustomerInfo(c);
    setCustomerSearch(`${c.name || 'Bunda'} (${c.phone})`);
    setCustomerResults([]);

    // [ISU-1B] Daftar customer kini membawa `children`: isi langsung dari
    // payload pilihan (deterministik). Tanpa anak di payload → biarkan
    // efek hidrasi detail mengisi (touched=false untuk customer ini).
    const resolvedBabies = resolveBabiesOnCustomerSelect(c.children, initialBabies);
    if (resolvedBabies) {
      babiesTouchedRef.current = resolvedBabies.touched;
      setBabies(resolvedBabies.babies);
    } else {
      babiesTouchedRef.current = false;
    }

    // Auto calculate & fill ongkir from customer profile / distance via DB delivery tiers (SSOT Promo)
    setOngkir(resolveCustomerDefaultOngkir(c, deliveryTiers));
  };

  // Filter services by search term
  const filteredServices = useMemo(() => {
    if (!serviceSearch.trim()) return services;
    const q = serviceSearch.toLowerCase();
    return services.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q) ||
        (s.description && s.description.toLowerCase().includes(q))
    );
  }, [services, serviceSearch]);

  // Multi-treatment handler: Supports adding multiple instances (for 2 children)
  const handleAddServiceInstance = (srv: ClinicServiceItem, targetChildIndex?: number) => {
    const isAddon = isAddonService(srv);

    // Business Rule Check: Add-on cannot stand alone.
    // If trying to add an Add-on and there are no main (non-addon) treatments selected yet:
    const hasMainService = selectedTreatments.some((t) => !isAddonService(t));
    if (isAddon && !hasMainService) {
      toast(`Layanan "${srv.name}" adalah Add-on dan tidak bisa berdiri sendiri. Silakan pilih minimal 1 layanan utama terlebih dahulu.`, 'error');
      return;
    }

    const existingForService = selectedTreatments.filter((t) => t.serviceId === srv.id);
    const nextChildIndex = targetChildIndex !== undefined 
      ? targetChildIndex 
      : Math.min(existingForService.length, Math.max(0, babies.length - 1));

    const newItem: SelectedTreatmentItem = {
      instanceId: `inst-${srv.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      serviceId: srv.id,
      name: srv.name,
      category: srv.category,
      durationMinutes: srv.durationMinutes || (isAddon ? 15 : 60),
      price: srv.promoPrice || srv.originalPrice || 0,
      isAddon,
      assignedChildIndex: nextChildIndex,
    };
    setSelectedTreatments((prev) => [...prev, newItem]);
    if (!isAddon && srv.category !== 'ADD_ON') {
      setTreatmentCategory(srv.category as any);
    }

    // Detect multi-session treatment and generate schedule
    if (srv.totalSessions && srv.totalSessions > 1) {
      setIsMultiSession(true);
      setMultiSessionReviewed(false);
      setMultiSessionTotal(srv.totalSessions);
      const isNewborn2Days = (srv.name || '').toLowerCase().includes('2 hari') || (srv.name || '').toLowerCase().includes('newborn');
      const defaultInterval: SeriesIntervalPreset = isNewborn2Days ? 'EVERY_2_DAYS' : 'DAILY';
      setSeriesInterval(defaultInterval);
      const tomorrowStr = getTomorrowWibDateKey();
      const schedule = buildSeriesSchedule(srv.totalSessions, defaultInterval, tomorrowStr, '09:00', assignedStaffId || '');
      setMultiSessionSchedule(schedule);
    }
  };

  const handleRemoveLastServiceInstance = (serviceId: string) => {
    setSelectedTreatments((prev) => {
      const idx = prev.map((t) => t.serviceId).lastIndexOf(serviceId);
      if (idx === -1) return prev;
      const next = prev.filter((_, i) => i !== idx);
      const remainingMain = next.filter((t) => !isAddonService(t));
      const remainingAddons = next.filter((t) => isAddonService(t));
      if (remainingMain.length === 0 && remainingAddons.length > 0) {
        toast('Perhatian: Reservasi yang tersisa hanya berisi layanan add-on. Harap tambahkan layanan utama.', 'info');
      }
      return next;
    });
  };

  const handleDuplicateTreatment = (item: SelectedTreatmentItem) => {
    const nextChildIndex = (item.assignedChildIndex !== undefined && item.assignedChildIndex < babies.length - 1)
      ? item.assignedChildIndex + 1
      : item.assignedChildIndex ?? 0;

    const newItem: SelectedTreatmentItem = {
      ...item,
      instanceId: `inst-${item.serviceId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      assignedChildIndex: nextChildIndex,
    };
    setSelectedTreatments((prev) => [...prev, newItem]);
    toast(`Treatment "${item.name}" berhasil ditambahkan untuk anak berikutnya!`, 'success');
  };

  const handleUpdateTreatmentChild = (instanceId: string, childIdx: number) => {
    setSelectedTreatments((prev) =>
      prev.map((t) => (t.instanceId === instanceId ? { ...t, assignedChildIndex: childIdx } : t))
    );
  };

  // Smart Pre-Fill Pipeline (Live Chat / Quick Booking handoff)
  const prefillTreatmentMatchedRef = useRef(false);
  // KNOWN #341: parent membuat array `initialBabies` baru tiap render → pakai kunci konten.
  const initialBabiesContentKey = useMemo(
    () => buildBabiesContentKey(initialBabies as any),
    [initialBabies]
  );
  useEffect(() => {
    if (!isOpen) {
      prefillTreatmentMatchedRef.current = false;
      return;
    }

    // 1. Data anak dari chat (jika state masih kosong) — berlaku juga untuk mode edit hold.
    if (initialBabies && initialBabies.length > 0 && babies.length === 0) {
      babiesTouchedRef.current = true;
      setBabies(initialBabies.map((b) => ({ name: b.name || '', ageText: (b as any).ageText || (b as any).age || '' })));
    }
    if (mode === 'edit') return;

    // 2. Catatan awal dari chat — HANYA bila user belum menyentuh field.
    if (initialNotes && !notesTouchedRef.current && !notes.trim()) {
      setNotes(initialNotes);
    }

    // 3. Treatment category awal
    if (initialTreatmentCategory) {
      setTreatmentCategory(initialTreatmentCategory);
    }

    // 4. Auto-match treatment ke katalog dinamis database.
    // F-B4: tunggu katalog LIVE (jangan kunci ke fallback statis) agar harga/nama
    // resmi DB yang dipakai, bukan fallback JSON.
    const isLiveCatalogReady = services.length > 0;
    if (initialTreatmentName && selectedTreatments.length === 0 && !prefillTreatmentMatchedRef.current && isLiveCatalogReady) {
      const matched = matchCatalogService(initialTreatmentName, services as any);
      if (matched) {
        prefillTreatmentMatchedRef.current = true;
        handleAddServiceInstance(matched);
      }
    }
  }, [
    isOpen,
    initialBabiesContentKey,
    initialNotes,
    initialTreatmentCategory,
    initialTreatmentName,
    services,
    selectedTreatments.length,
    babies.length,
    notes,
  ]);

  const handleAddCustomTreatment = () => {
    if (!customServiceName.trim()) {
      toast('Nama treatment kustom wajib diisi', 'error');
      return;
    }
    const isAddon = customIsAddon;
    const hasMainService = selectedTreatments.some((t) => !isAddonService(t));
    if (isAddon && !hasMainService) {
      toast(`Layanan kustom "${customServiceName}" adalah Add-on dan tidak bisa berdiri sendiri. Silakan pilih minimal 1 layanan utama terlebih dahulu.`, 'error');
      return;
    }

    const newItem: SelectedTreatmentItem = {
      instanceId: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      serviceId: `custom-${Date.now()}`,
      name: customServiceName.trim(),
      category: customCategory,
      durationMinutes: Math.max(10, Number(customServiceDuration) || 60),
      price: Number(customServicePrice) || 0,
      isAddon,
      assignedChildIndex: 0,
    };
    setSelectedTreatments((prev) => [...prev, newItem]);
    setCustomServiceName('');
    setCustomServicePrice(0);
    setCustomIsAddon(false);
    setShowCustomServiceInput(false);
  };

  const handleRemoveTreatment = (instanceId: string) => {
    setSelectedTreatments((prev) => {
      const next = prev.filter((t) => t.instanceId !== instanceId);
      const remainingMain = next.filter((t) => !isAddonService(t));
      const remainingAddons = next.filter((t) => isAddonService(t));
      if (remainingMain.length === 0 && remainingAddons.length > 0) {
        toast('Perhatian: Reservasi yang tersisa hanya berisi layanan add-on. Harap tambahkan layanan utama.', 'info');
      }
      return next;
    });
  };

  const handleUpdateTreatmentPrice = (instanceId: string, newPrice: number) => {
    setSelectedTreatments((prev) =>
      prev.map((t) => (t.instanceId === instanceId ? { ...t, price: Math.max(0, isNaN(newPrice) ? 0 : newPrice) } : t))
    );
  };

  // Duration & Buffer Calculation: +20 min per MAIN treatment (Addon like moksa = 0 buffer)
  const pureDurationMinutes = useMemo(() => {
    if (selectedTreatments.length === 0) return 60;
    return selectedTreatments.reduce((sum, t) => sum + (t.durationMinutes || 0), 0);
  }, [selectedTreatments]);

  const subtotalTreatments = useMemo(() => {
    return selectedTreatments.reduce((sum, t) => sum + (Number(t.price) || 0), 0);
  }, [selectedTreatments]);

  const totalPaymentAmount = useMemo(() => {
    const sub = Number(subtotalTreatments) || 0;
    const ong = Number(ongkir) || 0;
    const disc = Number(discount) || 0;
    return Math.max(0, sub + ong - disc);
  }, [subtotalTreatments, ongkir, discount]);

  const allTreatmentsSameChild = useMemo(() => {
    if (babies.length <= 1 || selectedTreatments.length <= 1) return false;
    const indexes = new Set(selectedTreatments.map((t) => t.assignedChildIndex ?? 0));
    return indexes.size === 1;
  }, [babies.length, selectedTreatments]);

  const mainTreatmentsCount = useMemo(() => {
    return selectedTreatments.filter((t) => !isAddonService(t)).length;
  }, [selectedTreatments]);

  const addonTreatmentsCount = useMemo(() => {
    return selectedTreatments.filter((t) => isAddonService(t)).length;
  }, [selectedTreatments]);

  // Fase 4R: buffer kanonis tunggal 20 menit per kunjungan (selaras backend resolveDurationBreakdown) — anti-snowball
  const totalBufferMinutes = useMemo(() => {
    if (selectedTreatments.length === 0) return 20;
    if (mainTreatmentsCount === 0) return 10;
    return 20; // satu buffer per kunjungan bila ada layanan utama (bundle = durasi penuh)
  }, [selectedTreatments, mainTreatmentsCount]);

  const totalScheduledDurationMinutes = useMemo(() => {
    return pureDurationMinutes + totalBufferMinutes;
  }, [pureDurationMinutes, totalBufferMinutes]);

  // End time calculation
  const calculateEndTime = () => {
    if (!bookingTime) return '';
    const [h, m] = bookingTime.split(':').map(Number);
    const totalMinutes = h * 60 + m + totalScheduledDurationMinutes;
    return formatMinutesToTime(totalMinutes);
  };

  // Babies Handlers
  const handleAddBaby = () => {
    babiesTouchedRef.current = true;
    const nextIndex = babies.length;
    setBabies((prev) => [...prev, { name: '', ageText: '' }]);
    setEditingChildIndexes((prev) => [...prev, nextIndex]);
  };

  const handleUpdateBaby = (idx: number, field: 'name' | 'ageText', val: string) => {
    babiesTouchedRef.current = true;
    // Begitu user mengetik, form anak WAJIB tetap terbuka (jangan unmount
    // karena nama kebetulan sama dengan anak tersimpan).
    setEditingChildIndexes((prev) => (prev.includes(idx) ? prev : [...prev, idx]));
    setBabies((prev) => {
      const next = [...prev];
      next[idx] = { ...next[idx], [field]: val };
      return next;
    });
  };

  const handleRemoveBaby = (idx: number) => {
    babiesTouchedRef.current = true;
    setBabies((prev) => prev.filter((_, i) => i !== idx));
    setEditingChildIndexes([]);
  };

  // Anak dari profil tampil sebagai kartu pilih; form input hanya muncul saat
  // "Tambah Anak" atau "Ubah" pada anak tersimpan.
  const normalizeChildName = (v?: string | null) => String(v ?? '').trim().toLowerCase();
  const isSavedChildName = (name?: string | null) => {
    const target = normalizeChildName(name);
    if (!target) return false;
    return savedChildren.some((c: any) => normalizeChildName(c?.name) === target);
  };
  const shouldShowBabyForm = (idx: number) =>
    editingChildIndexes.includes(idx) || savedChildren.length === 0 || !isSavedChildName(babies[idx]?.name);

  const handleEditSavedChild = (child: any) => {
    if (!child?.name) return;
    babiesTouchedRef.current = true;
    const target = normalizeChildName(child.name);
    let idx = babies.findIndex((b) => normalizeChildName(b?.name) === target);
    if (idx < 0) {
      const mapped = mapChildrenToBabyInputs([child])[0];
      if (!mapped) return;
      idx = babies.length;
      setBabies((prev) => [...prev, mapped]);
      setEditingChildIndexes((prev) => [...prev, idx]);
      return;
    }
    setEditingChildIndexes((prev) => (prev.includes(idx) ? prev : [...prev, idx]));
  };

  // Filter existing reservations for selected date — fondasional: WIB Date Key (R2), anti split-brain
  // Tampilan daftar HARUS memuat seluruh reservasi aktif (termasuk yang sedang diedit) — self-exclusion HANYA di guard collision
  const bookedReservationsForDate = useMemo(() => {
    if (!bookingDate) return [];
    const targetDateStr = bookingDate.trim();
    const sourceList = loadedReservations.length > 0 ? loadedReservations : existingReservations;
    return sourceList.filter((r) => {
      if (!r.booking_date || (r.status as string) === 'cancelled' || (r.status as string) === 'rejected') return false;
      return getWibDateKey(r.booking_date) === targetDateStr;
    });
  }, [loadedReservations, existingReservations, bookingDate]);

  // Pre-flight warning: reservasi AKTIF milik customer yang sama pada tanggal ini.
  // KNOWN #342: `completed` adalah riwayat — jangan pernah dihitung "jadwal aktif"
  // (kasus Bunda Ivan: visit 10 Agu 05:27 completed memicu peringatan palsu).
  const customerConflictsForDate = useMemo(() => {
    if (!customerId || bookedReservationsForDate.length === 0) return [];
    return bookedReservationsForDate.filter((r: any) => {
      const rid = r.customer_id || (r.customer as any)?.id;
      if (rid !== customerId) return false;
      return isCustomerConflictCandidate({
        status: r.status,
        reservationId: r.id,
        excludeReservationId: mode === 'edit' ? (initialReservation as any)?.id : null,
      });
    });
  }, [bookedReservationsForDate, customerId, mode, (initialReservation as any)?.id]);

  // Real-Time Collision Guardrail: mendeteksi bentrok jadwal terapis & customer di jam yang dipilih
  const realtimeCollisions = useMemo(() => {
    if (!bookingDate || !bookingTime || bookedReservationsForDate.length === 0) {
      return { staffCollisions: [], customerCollisions: [] };
    }

    const [slotH, slotM] = bookingTime.split(':').map(Number);
    if (isNaN(slotH) || isNaN(slotM)) return { staffCollisions: [], customerCollisions: [] };

    const selectedStartMin = slotH * 60 + slotM;
    const dur = totalScheduledDurationMinutes || 60;
    const selectedEndMin = selectedStartMin + dur;

    const staffCollisions: Array<{ 
      id: string; 
      customerName: string; 
      time: string; 
      duration: number; 
      treatment: string; 
      staffName: string;
      collisionType?: 'OVERLAP' | 'INSUFFICIENT_TRAVEL_TIME';
      requiredMinutes?: number;
      availableMinutes?: number;
      distanceKm?: number;
    }> = [];
    const customerCollisions: Array<{ id: string; time: string; treatment: string }> = [];

    for (const r of bookedReservationsForDate) {
      if (mode === 'edit' && (initialReservation as any)?.id && r.id === (initialReservation as any).id) {
        continue;
      }
      // KNOWN #342: hanya status aktif yang boleh memicu guard bentrok.
      if (!isActiveBookingStatus(r.status)) continue;

      const rDate = new Date(r.booking_date!);
      if (isNaN(rDate.getTime())) continue;
      const { hours: rH, minutes: rM, timeFormatted } = getWibHoursAndMinutes(r.booking_date!);
      const rStartMin = rH * 60 + rM;
      const rDur = (r as any).duration_minutes || 60;
      const rEndMin = rStartMin + rDur;

      const isOverlap = selectedStartMin < rEndMin && selectedEndMin > rStartMin;

      const rStaffId = r.assigned_staff_id || r.assigned_staff?.id;
      if (assignedStaffId && rStaffId && rStaffId === assignedStaffId && isOverlap) {
        const staffObj = effectiveStaffList.find((s) => s.id === assignedStaffId);
        const timeStr = timeFormatted;
        staffCollisions.push({
          id: r.id,
          customerName: (r.customer as any)?.name || 'Pasien Lain',
          time: timeStr,
          duration: rDur,
          treatment: r.treatment_detail || 'Treatment',
          staffName: staffObj?.name || 'Bidan Terpilih',
          collisionType: 'OVERLAP',
        });
      }

      // Travel time collision check (only for same staff, non-overlapping bookings)
      if (assignedStaffId && rStaffId && rStaffId === assignedStaffId && !isOverlap) {
        const rCust = r.customer as any;
        const selectedCust = selectedCustomerInfo;
        
        // Check gap from previous booking end to selected start
        if (rEndMin <= selectedStartMin) {
          const timeGapMinutes = selectedStartMin - rEndMin;
          const travelCheck = checkTravelTimeSufficiency(
            rCust?.lat,
            rCust?.lng,
            selectedCust?.lat,
            selectedCust?.lng,
            timeGapMinutes
          );
          if (travelCheck && !travelCheck.sufficient) {
            const timeStr = timeFormatted;
            const staffObj = effectiveStaffList.find((s) => s.id === assignedStaffId);
            staffCollisions.push({
              id: r.id,
              customerName: rCust?.name || 'Pasien Sebelumnya',
              time: timeStr,
              duration: rDur,
              treatment: r.treatment_detail || 'Treatment',
              staffName: staffObj?.name || 'Bidan Terpilih',
              collisionType: 'INSUFFICIENT_TRAVEL_TIME',
              requiredMinutes: travelCheck.requiredMinutes,
              availableMinutes: travelCheck.availableMinutes,
              distanceKm: travelCheck.distanceKm,
            });
          }
        }
        
        // Check gap from selected end to next booking start
        if (selectedEndMin <= rStartMin) {
          const timeGapMinutes = rStartMin - selectedEndMin;
          const travelCheck = checkTravelTimeSufficiency(
            selectedCust?.lat,
            selectedCust?.lng,
            rCust?.lat,
            rCust?.lng,
            timeGapMinutes
          );
          if (travelCheck && !travelCheck.sufficient) {
            const timeStr = timeFormatted;
            const staffObj = effectiveStaffList.find((s) => s.id === assignedStaffId);
            staffCollisions.push({
              id: r.id,
              customerName: rCust?.name || 'Pasien Berikutnya',
              time: timeStr,
              duration: rDur,
              treatment: r.treatment_detail || 'Treatment',
              staffName: staffObj?.name || 'Bidan Terpilih',
              collisionType: 'INSUFFICIENT_TRAVEL_TIME',
              requiredMinutes: travelCheck.requiredMinutes,
              availableMinutes: travelCheck.availableMinutes,
              distanceKm: travelCheck.distanceKm,
            });
          }
        }
      }

      const rCustId = r.customer_id || (r.customer as any)?.id;
      if (customerId && rCustId === customerId && isOverlap) {
        const timeStr = timeFormatted;
        customerCollisions.push({
          id: r.id,
          time: timeStr,
          treatment: r.treatment_detail || r.status,
        });
      }
    }

    return { staffCollisions, customerCollisions };
  }, [bookingDate, bookingTime, totalScheduledDurationMinutes, assignedStaffId, bookedReservationsForDate, mode, (initialReservation as any)?.id, customerId, effectiveStaffList, selectedCustomerInfo]);

  // Smart Slot Recommendation Generator with Accurate Midwife Arrival & Departure
  const handleGenerateRecommendations = () => {
    if (!bookingDate) {
      toast('Pilih tanggal kunjungan terlebih dahulu', 'error');
      return;
    }

    // Filter staff: If specific staff chosen in dropdown, recommend for that staff.
    // Otherwise, strictly filter for active field therapists (role === 'THERAPIST').
    let targetStaffList = effectiveStaffList.filter((s) => {
      if (s.active === false) return false;
      if (assignedStaffId) return s.id === assignedStaffId;
      return s.role === 'THERAPIST' || (s.role || '').toLowerCase().includes('therapist');
    });

    if (targetStaffList.length === 0) {
      targetStaffList = effectiveStaffList.filter((s) => s.active !== false);
    }

    if (targetStaffList.length === 0) {
      toast('Tidak ada staf/terapis aktif yang terdaftar', 'error');
      return;
    }

    // Customer Location (Micro-Task 4.3: rantai D-4)
    const custLat = selectedCard?.lat ?? selectedCustomerInfo?.lat ?? clinicCoords.lat;
    const custLng = selectedCard?.lng ?? selectedCustomerInfo?.lng ?? clinicCoords.lng;

    // Ekstraksi murni recommendSlots (Micro-Task 4.4)
    const topRecs = recommendSlots({
      targetStaffList,
      staffBookingsForDate: bookedReservationsForDate,
      custLat,
      custLng,
      bookingDate,
      totalDurationMinutes: totalScheduledDurationMinutes,
      mode,
      currentReservationId: (initialReservation as any)?.id,
      clinicCoords,
    });

    setRecommendations(topRecs);
    setHasCalculatedRecommendations(true);

    if (topRecs.length === 0) {
      toast('Semua slot terapis penuh pada tanggal ini. Coba pilih tanggal lain.', 'error');
    } else {
      toast(`${topRecs.length} rekomendasi jam kunjungan berhasil dihitung untuk ${targetStaffList.map(s => s.name).join(', ')}!`, 'success');
    }
  };

  const handleApplyRecommendation = (rec: SlotRecommendation) => {
    setBookingTime(rec.startTime);
    setAssignedStaffId(rec.staffId);
    toast(`Jam diatur ke ${rec.startTime} WIB dengan terapis ${rec.staffName}. Estimasi tiba: ${rec.arrivalTime} WIB.`, 'success');
  };

  const buildCreatePayload = (force = false) => {
    if (!submitRequestIdRef.current) {
      submitRequestIdRef.current = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `req_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    }
    let fullBookingIso: string | undefined = undefined;
    if (bookingDate && bookingTime) {
      fullBookingIso = buildWibIso(bookingDate, bookingTime);
    }
    const treatmentSummary = selectedTreatments.map((t) => t.name).join(' + ');
    const finalTreatmentDetail = `${treatmentSummary} [Total ${totalScheduledDurationMinutes}m]`;
    const hasBaby = selectedTreatments.some((t) => t.category === 'BABY' || t.category === 'KIDS');
    const hasMoms = selectedTreatments.some((t) => t.category === 'MOMS');
    const rawCategory = hasBaby && hasMoms ? 'BOTH' : selectedTreatments[0]?.category || treatmentCategory;
    const computedCategory: 'BABY' | 'KIDS' | 'MOMS' | 'BOTH' =
      rawCategory === 'BUNDLE' ? 'BOTH' :
      (rawCategory as any) || 'BABY';
    return {
      fullBookingIso, finalTreatmentDetail, computedCategory, treatmentSummary,
      payload: {
        customerId,
        treatmentCategory: computedCategory,
        treatmentDetail: finalTreatmentDetail,
        bookingDate: fullBookingIso,
        durationMinutes: totalScheduledDurationMinutes,
        assignedStaffId: assignedStaffId || undefined,
        status,
        notes: notes.trim() || undefined,
        customerAddressId: customerAddressId || undefined,
        address: address.trim() || undefined,
        landmark: landmark.trim() || undefined,
        babies: babies.filter((b) => b.name.trim().length > 0),
        ...buildReservationCommercialPayload(subtotalTreatments, discount),
        ongkir: Number(ongkir) || 0,
        requestId: submitRequestIdRef.current || undefined,
        ...(force ? { force: true } : {}),
      },
    };
  };

  // Payload PATCH edit — SSoT tunggal agar jalur simpan biasa & force-override konsisten.
  const buildEditPayload = (force = false) => {
    const { fullBookingIso, finalTreatmentDetail, computedCategory } = buildCreatePayload(force);
    return {
      customerId,
      treatmentCategory: computedCategory,
      treatmentDetail: finalTreatmentDetail,
      bookingDate: fullBookingIso || null,
      durationMinutes: totalScheduledDurationMinutes,
      assignedStaffId: assignedStaffId ? assignedStaffId : null,
      status,
      notes: notes.trim() ? notes.trim() : null,
      customerAddressId: customerAddressId || undefined,
      address: address.trim() || undefined,
      landmark: landmark.trim() || undefined,
      babies: babies.filter((b) => b.name.trim().length > 0),
      ...buildReservationCommercialPayload(subtotalTreatments, discount),
      ongkir: Number(ongkir) || 0,
      ...(force ? { force: true } : {}),
    };
  };

  // Helper: enrich API response dengan state form untuk invoice.
  // Kontrak kanonis: `purchase_value` = GROSS (sebelum diskon) dan diskon
  // dikirim terpisah lewat `discount_amount`, sehingga invoice menghitung
  // net = gross - diskon tepat sekali.
  // `withInvoice` diteruskan sebagai penanda kontrak agar pemanggil (LiveChatMonitor) tahu
  // apakah invoice sudah ditangani `onSuccessAndInvoice` (jangan buka modal kedua).
  const enrichResWithFormState = (savedRes: any, withInvoice = false) => {
    const formBabies = babies.filter((b) => b.name.trim().length > 0).map((b) => ({ name: b.name.trim(), age: b.ageText.trim() }));
    // Paritas relasi: sertakan penugasan staff dari form agar pemanggil (list/detail)
    // tidak sempat menampilkan "Belum ditugaskan" walau backend telat meng-join relasi.
    const selectedStaffObj = assignedStaffId
      ? effectiveStaffList.find((s) => s.id === assignedStaffId)
      : null;
    const enriched = {
      ...savedRes,
      assigned_staff_id: (savedRes?.assigned_staff_id ?? assignedStaffId) || null,
      assigned_staff:
        savedRes?.assigned_staff ||
        (selectedStaffObj
          ? { id: selectedStaffObj.id, name: selectedStaffObj.name, phone: selectedStaffObj.phone }
          : null),
      babies: formBabies,
      customer_address_id: (savedRes?.customer_address_id ?? customerAddressId) || null,
      customer: savedRes?.customer || selectedCustomerInfo || undefined,
      discount_amount: Number(discount) || 0,
      ongkir: Number(ongkir) || 0,
      _withInvoice: Boolean(withInvoice),
      // CATATAN: discount TIDAK disertakan — purchaseValue sudah net (subtotal - discount).
      // Formatter param `discount` = potongan TAMBAHAN yg BELUM masuk purchaseValue. Form-driven selalu 0.
    };
    return enriched;
  };

  const handleForceCreate = async () => {
    setSubmitting(true);
    try {
      // Mode EDIT: force-override WAJIB PATCH reservasi eksisting — bukan POST create
      // (POST akan menciptakan reservasi duplikat baru).
      if (mode === 'edit' && initialReservation?.id) {
        const res = await apiRequest(`/api/admin/reservation/${initialReservation.id}`, {
          method: 'PATCH',
          body: JSON.stringify(buildEditPayload(true)),
        });
        toast('Perubahan jadwal disimpan dengan override konflik (force).', 'success');
        setShowConflictModal(false);
        setConflictInfo(null);
        discardDraft(true);
        const savedRes = res?.reservation || res?.data || res || initialReservation;
        onSuccess(enrichResWithFormState(savedRes));
        onClose();
        return;
      }

      const { payload } = buildCreatePayload(true);
      const res = await apiRequest('/api/admin/reservation', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      toast('Jadwal baru disimpan dengan override konflik (force).', 'success');
      setShowConflictModal(false);
      setConflictInfo(null);
      discardDraft(true);
      submitRequestIdRef.current = '';
      const savedRes = res?.reservation || res?.data || res;
      const enrichedRes = enrichResWithFormState(savedRes);
      onSuccess(enrichedRes);
      onClose();
    } catch (err: any) {
      toast(`Gagal menyimpan dengan force: ${err.message || 'Terjadi kesalahan'}`, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent, withInvoice = false) => {
    e.preventDefault();

    const validation = validateReservation({
      customerId,
      items: selectedTreatments.map((t) => ({ id: t.serviceId, name: t.name })),
      bookingDate,
      startTime: bookingTime,
    });
    if (validation.length > 0) {
      setIssues(validation);
      return;
    }
    setIssues([]);

    // Guard defensif: kartu tersedia tetapi belum terpilih → arahkan pilih/tambah.
    // Kecuali admin sengaja memilih "alamat hanya untuk reservasi ini".
    // Gate alamat: kartu = default. Alamat manual hanya diizinkan bila admin
    // sudah mengetik sebelum kartu tersedia (mode satu-kali), dengan konfirmasi.
    if (savedAddresses.length > 0 && !customerAddressId) {
      if (addressManual && address.trim()) {
        const useOneOff = await confirm({
          title: 'Alamat Tidak Ditautkan ke Kartu',
          message:
            'Alamat yang Anda ketik hanya dipakai untuk reservasi ini dan tidak mengubah kartu rumah. Lanjutkan?',
          confirmText: 'Ya, Lanjutkan',
          cancelText: 'Pilih Kartu',
        });
        if (!useOneOff) return;
      } else {
        toast('Pilih alamat rumah dulu (atau tambahkan alamat baru).', 'error');
        setAddressDrawerMode('add');
        return;
      }
    }

    // Bidan belum dipilih: konfirmasi eksplisit (tidak ada auto-acak).
    if (mode !== 'edit' && !assignedStaffId) {
      const proceedWithoutStaff = await confirm({
        title: 'Bidan Belum Ditugaskan',
        message: 'Reservasi ini belum memiliki bidan. Tetap simpan?',
        confirmText: 'Ya, Simpan',
        cancelText: 'Pilih Bidan',
      });
      if (!proceedWithoutStaff) return;
    }

    // Tanggal/jam lampau: create wajib konfirmasi eksplisit (backdate).
    if (mode !== 'edit' && bookingDate && bookingTime) {
      try {
        const selectedAt = new Date(buildWibIso(bookingDate, bookingTime));
        if (selectedAt.getTime() < Date.now() - 60_000) {
          const backdate = await confirm({
            title: 'Tanggal/Jam Sudah Lewat',
            message:
              'Jadwal yang Anda pilih sudah lewat. Tetap simpan sebagai reservasi backdate?',
            confirmText: 'Ya, Backdate',
            cancelText: 'Ubah Tanggal',
            danger: true,
          });
          if (!backdate) return;
        }
      } catch {
        // safe-catch-ok: invalid date format deferred to backend validation
      }
    }

    // Paket multi-sesi: jadwal dibuat otomatis, wajib diperiksa admin.
    if (isMultiSession && !multiSessionReviewed) {
      setIssues([
        {
          field: 'multiSession',
          message: 'Periksa dan setujui jadwal sesi paket terlebih dahulu.',
        },
      ]);
      toast('Centang "Saya sudah memeriksa jadwal sesi" sebelum menyimpan paket.', 'error');
      return;
    }

    // Serialize clean treatment string — hanya nama layanan + label total waktu (tanpa nama bayi/usia)
    const treatmentSummary = selectedTreatments.map((t) => t.name).join(' + ');
    const finalTreatmentDetail = `${treatmentSummary} [Total ${totalScheduledDurationMinutes}m]`;

    // Overall category: if both mom & baby exist
    const hasBaby = selectedTreatments.some((t) => t.category === 'BABY' || t.category === 'KIDS');
    const hasMoms = selectedTreatments.some((t) => t.category === 'MOMS');
    const rawCategory = hasBaby && hasMoms ? 'BOTH' : selectedTreatments[0]?.category || treatmentCategory;
    const computedCategory: 'BABY' | 'KIDS' | 'MOMS' | 'BOTH' =
      rawCategory === 'BUNDLE' ? 'BOTH' :
      (rawCategory as any) || 'BABY';

    let forceSubmit = forceCustomerDuplicate;
    if (realtimeCollisions.staffCollisions.length > 0) {
      const staffName = realtimeCollisions.staffCollisions[0].staffName;
      const details = realtimeCollisions.staffCollisions
        .map((c) => `• Pasien Ny. ${c.customerName} (Pukul ${c.time} WIB - ${c.treatment})`)
        .join('\n');
      const isConfirmed = await confirm({
        title: 'Konfirmasi Jadwal Bentrok',
        message: `Bidan ${staffName} sudah memiliki jadwal lain di jam ini:\n${details}\n\nApakah Anda yakin ingin tetap menjadwalkan (Force Override)?`,
        confirmText: 'Ya, Simpan Paksa (Force)',
        cancelText: 'Batal & Ubah Jam',
        danger: true,
      });
      if (!isConfirmed) {
        return;
      }
      forceSubmit = true;
    }

    setSubmitting(true);
    try {
      if (mode === 'edit' && initialReservation?.id) {
        try {
          const res = await apiRequest(`/api/admin/reservation/${initialReservation.id}`, {
            method: 'PATCH',
            body: JSON.stringify(buildEditPayload(forceSubmit)),
          });

          toast('Perubahan reservasi berhasil disimpan!', 'success');
          discardDraft(true);
          const savedRes = res?.reservation || res?.data || res || initialReservation;
          const enrichedRes = enrichResWithFormState(savedRes);
          onSuccess(enrichedRes);
          if (withInvoice && onSuccessAndInvoice) {
            onSuccessAndInvoice(enrichedRes);
          }
          onClose();
        } catch (editErr: any) {
          const code = editErr?.code || editErr?.error;
          const existing = editErr?.existingReservation || editErr?.data?.existingReservation;
          const is409 = editErr?.status === 409 || /409/.test(String(editErr?.message || '')) || /duplicate|bentrok|conflict|sudah memiliki reservasi/i.test(String(editErr?.message || ''));
          if (code === 'DUPLICATE_BOOKING' || code === 'STAFF_COLLISION' || is409) {
            setConflictInfo({
              code: code || 'STAFF_COLLISION',
              message: editErr?.message || 'Jadwal bentrok dengan reservasi aktif.',
              existingReservation: existing || null,
            });
            setShowConflictModal(true);
            return;
          }
          throw editErr;
        }
      } else if (isMultiSession && multiSessionSchedule.length > 0) {
        // Multi-Session Series Creation dengan payload komersial lengkap
        const primaryTreatment = selectedTreatments.find((t) => !isAddonService(t));
        const formBabies = babies.filter((b) => b.name.trim().length > 0).map((b) => ({ name: b.name.trim(), ageText: b.ageText.trim() }));
        const reqId = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

        try {
        const res = await apiRequest('/api/admin/reservation-series', {
          method: 'POST',
          body: JSON.stringify({
            customerId,
            treatmentName: primaryTreatment?.name || treatmentSummary,
            treatmentCategory: computedCategory,
              totalSessions: multiSessionSchedule.length,
            ...buildReservationCommercialPayload(subtotalTreatments, discount),
              deliveryFee: Number(ongkir) || 0,
              customerAddressId: customerAddressId || (selectedCustomerInfo?.addresses?.[0]?.id || (selectedCustomerInfo as any)?.customer_address_id) || undefined,
              durationMinutes: Number(totalScheduledDurationMinutes) || Number(pureDurationMinutes) || 60,
              requestId: reqId,
            assignedStaffId: assignedStaffId || undefined,
            notes: notes.trim() || undefined,
            babies: formBabies,
            sessions: multiSessionSchedule.map((s) => ({
              sessionNumber: s.sessionNumber,
              bookingDate: buildWibIso(s.date, s.time),
              assignedStaffId: s.staffId || assignedStaffId || undefined,
            })),
          }),
        });

          toast(`Paket ${multiSessionSchedule.length} sesi berhasil dibuat!`, 'success');
        discardDraft(true);
        const savedRes = res?.data || res;
        const enrichedRes = enrichResWithFormState(savedRes);
        onSuccess(enrichedRes);
        if (withInvoice && onSuccessAndInvoice) {
          onSuccessAndInvoice(enrichedRes);
        }
        onClose();
        } catch (seriesErr: any) {
          const sessionNum = seriesErr?.data?.sessionNumber ?? seriesErr?.sessionNumber;
          if (sessionNum) {
            setConflictSessionNumber(sessionNum);
          }
          toast(seriesErr?.message || seriesErr?.data?.error || 'Gagal membuat paket berseri.', 'error');
          return;
        }
      } else {
        const { payload } = buildCreatePayload(forceSubmit);
        try {
          const res = await apiRequest('/api/admin/reservation', {
            method: 'POST',
            body: JSON.stringify(payload),
          });
          toast('Jadwal reservasi multi-treatment berhasil dibuat!', 'success');
          discardDraft(true);
          submitRequestIdRef.current = '';
          const savedRes = res?.reservation || res?.data || res;
          const enrichedRes = enrichResWithFormState(savedRes);
          onSuccess(enrichedRes);
          if (withInvoice && onSuccessAndInvoice) {
            onSuccessAndInvoice(enrichedRes);
          }
          onClose();
         } catch (createErr: any) {
           const code = createErr?.code || createErr?.error;
           const existing = createErr?.existingReservation || createErr?.data?.existingReservation;
           const is409 = createErr?.status === 409 || /409/.test(String(createErr?.message || '')) || /duplicate|bentrok|conflict|sudah memiliki reservasi/i.test(String(createErr?.message || ''));
           if (code === 'DUPLICATE_BOOKING' || code === 'STAFF_COLLISION' || is409) {
            setConflictInfo({
              code: code || 'DUPLICATE_BOOKING',
              message: createErr?.message || 'Jadwal bentrok dengan reservasi aktif.',
              existingReservation: existing || null,
            });
            setShowConflictModal(true);
            return;
          }
          throw createErr;
        }
      }
    } catch (err: any) {
      toast(`Gagal ${mode === 'edit' ? 'memperbarui' : 'membuat'} jadwal: ${err.message || 'Terjadi kesalahan'}`, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitWithInvoice = (e: React.FormEvent) => {
    handleSubmit(e, true);
  };

  // Keyboard Escape, app-swipe-back & popstate listener for mobile back gestures
  // handleSafeClose bergantung pada payload form (berubah tiap keystroke). Simpan
  // di ref agar listener TIDAK di-rebind dan history TIDAK di-push per huruf.
  const handleSafeCloseRef = useRef(handleSafeClose);
  useEffect(() => {
    handleSafeCloseRef.current = handleSafeClose;
  }, [handleSafeClose]);

  // Identitas stabil untuk Modal: mencegah effect fokus Modal terpicu ulang
  // setiap keystroke (penyebab fokus lompat ke tombol X).
  const handleModalClose = useCallback(() => {
    void handleSafeCloseRef.current();
  }, []);

  // Push entri history SEKALI saat modal dibuka (bukan tiap render/ketikan).
  useEffect(() => {
    if (!isOpen) return;
    try {
      if (window.history.state?.modal !== 'create-reservation') {
        window.history.pushState({ modal: 'create-reservation' }, '');
      }
    } catch (_) {
      // safe-catch-ok: restricted browser history API ignored cleanly
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showBookedSlotsModal) {
          setShowBookedSlotsModal(false);
        } else {
          void handleSafeCloseRef.current();
        }
      }
    };

    const handleSwipeBack = (e: Event) => {
      e.preventDefault();
      if (showBookedSlotsModal) {
        setShowBookedSlotsModal(false);
      } else {
        void handleSafeCloseRef.current();
      }
    };

    const handlePopState = () => {
      if (showBookedSlotsModal) {
        setShowBookedSlotsModal(false);
      } else {
        void handleSafeCloseRef.current();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('app-swipe-back', handleSwipeBack);
    window.addEventListener('popstate', handlePopState);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('app-swipe-back', handleSwipeBack);
      window.removeEventListener('popstate', handlePopState);
    };
  }, [isOpen, showBookedSlotsModal]);

  if (!isOpen) return null;

  return (
    <Modal
      open
      onClose={handleModalClose}
      size="full"
      fullScreen
      chrome="bare"
      closeOnBackdrop={false}
      bodyClassName="flex flex-1 flex-col min-h-0 p-3.5 sm:p-6 overflow-x-hidden touch-pan-y overscroll-contain"
    >
        {/* Close button */}
        <button
          data-modal-close="true"
          aria-label="Tutup formulir reservasi"
          onClick={() => void handleSafeClose()}
          className="absolute top-[calc(0.75rem+env(safe-area-inset-top,0px))] sm:top-4 right-3.5 sm:right-4 p-1.5 rounded-full text-ink-3 hover:text-ink hover:bg-fill-1 transition-colors cursor-pointer"
        >
          <X size={18} />
        </button>

        {/* Modal Header — safe-area Notch */}
        <div className="mb-4 pr-10 pt-[calc(0.25rem+env(safe-area-inset-top,0px))] sm:pt-0 flex items-start justify-between flex-wrap gap-2">
          <div>
            <h3 className="text-base sm:text-lg font-bold text-ink flex items-center space-x-2">
              <CalendarIcon size={18} className="text-accent flex-shrink-0" />
              <span>{mode === 'edit' ? ' Edit Data Reservasi' : isMultiSession ? ` Buat Paket ${multiSessionTotal} Sesi` : 'Buat Jadwal Reservasi Baru'}</span>
            </h3>
            <p className="text-xs text-ink-3 mt-0.5">
              {mode === 'edit'
                ? 'Perbarui rincian layanan, pasien anak, tanggal, jam, terapis, dan tarif reservasi'
                : 'Mendukung multi-treatment, reservasi 2 anak, dan rekomendasi jam'}
            </p>
          </div>

        </div>

        {/* Pre-flight double-booking warning */}
        {mode !== 'edit' && customerConflictsForDate.length > 0 && (
          <div className="mb-3 p-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800/50 rounded-xl text-xs text-amber-900 dark:text-amber-200">
            <p className="font-bold flex items-center space-x-1.5">
              <span>{(selectedCustomerInfo?.name || 'Customer')} sudah memiliki {customerConflictsForDate.length} reservasi aktif pada tanggal ini</span>
            </p>
            <ul className="mt-1.5 space-y-1">
              {customerConflictsForDate.slice(0, 3).map((r: any) => {
                let timeLabel = '-';
                try {
                  timeLabel = `${getWibHoursAndMinutes(r.booking_date!).timeFormatted} WIB`;
                } catch {
                  // safe-catch-ok: invalid conflict date falls back to '-' label
                }
                return (
                  <li key={r.id} className="flex items-center justify-between gap-2">
                    <span className="truncate">• Pukul {timeLabel}: {r.treatment_detail || r.status}</span>
                  </li>
                );
              })}
            </ul>
            <p className="mt-1.5 text-[11px]"> Disarankan alihkan ke mode edit jadwal yang sudah ada daripada membuat duplikat.</p>
          </div>
        )}

        {/* Scrollable Form Body — footer aksi dipisah KE LUAR area gulir tetapi tetap
            DI DALAM <form> (type="submit" & dirty-tracking tetap hidup: anti tombol mati) */}
        <form ref={formDirtyContainerRef} onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0 w-full">
          <div className="space-y-4 overflow-y-auto overflow-x-hidden pr-1 flex-1 min-h-0 w-full max-w-full touch-pan-y overscroll-contain scroll-pb-32 sm:scroll-pb-8" style={{ WebkitOverflowScrolling: 'touch' as any }}>
          {/* Ringkasan validasi: semua kesalahan tampil sekaligus */}
          <div ref={errorSummaryRef} tabIndex={-1} className="focus:outline-none">
            <FormErrorSummary issues={issues} className="mb-2" />
          </div>

          {/* Draft Restore Banner — di dalam scroll agar ikut tergulir (non-sticky), tidak di mode edit */}
          {mode !== 'edit' && hasDraft && (
            <div className="p-2 sm:p-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/40 rounded-xl flex items-center justify-between text-[11px] sm:text-xs text-amber-900 dark:text-amber-200 animate-in fade-in">
              <div className="flex items-center space-x-2">
                <FileText size={15} className="text-warning shrink-0" />
                <span>
                  Ditemukan draf reservasi yang tersimpan <strong>{draftTimeAgo}</strong>.
                </span>
              </div>
              <div className="flex items-center space-x-2 shrink-0">
                <button
                  type="button"
                  onClick={restoreDraft}
                  className="px-2.5 py-1 bg-warning hover:bg-warning-hover text-on-solid font-bold rounded-lg shadow-xs transition cursor-pointer"
                >
                  Pulihkan
                </button>
                <button
                  type="button"
                  onClick={() => discardDraft(false)}
                  className="px-2 py-1 text-warning hover:text-danger text-xs font-semibold cursor-pointer"
                >
                  Buang
                </button>
              </div>
            </div>
          )}
          {/* Section 1: Customer Picker */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-bold text-ink-3 uppercase tracking-wider block">
              Customer / Pasien *
            </label>
            {mode === 'edit' ? (
              <div className="p-3 bg-fill-1 border border-divider rounded-xl flex items-center justify-between">
                <div className="space-y-0.5">
                  <div className="flex items-center space-x-2">
                    <span className="font-bold text-xs text-ink">{selectedCustomerInfo?.name || 'Bunda'}</span>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300 font-semibold">Terkunci (Mode Edit)</span>
                  </div>
                  <p className="text-xs text-ink-3 font-mono">{selectedCustomerInfo?.phone}</p>
                </div>
              </div>
            ) : (
              <>
                <div className="relative">
                  <input
                    type="text"
                    value={customerSearch}
                    onChange={(e) => handleCustomerSearch(e.target.value)}
                    placeholder="Cari nama atau nomor WhatsApp customer..."
                    aria-label="Cari customer"
                    enterKeyHint="search"
                    inputMode="search"
                    autoComplete="off"
                    autoCorrect="off"
                    spellCheck="false"
                    className="w-full pl-9 pr-4 py-2.5 bg-surface border border-divider rounded-xl text-xs text-ink focus:outline-none focus:border-accent shadow-xs font-medium"
                  />
                  <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-ink-3 pointer-events-none">
                    <Search size={14} />
                  </span>
                  {customerId && (
                    <button
                      type="button"
                      tabIndex={-1}
                      onMouseDown={(e) => e.preventDefault()}
                      aria-label="Hapus pilihan customer"
                      onClick={() => {
                        setCustomerId('');
                        setCustomerSearch('');
                        setSelectedCustomerInfo(null);
                      }}
                      className="absolute inset-y-0 right-0 pr-3 flex items-center text-ink-3 hover:text-danger cursor-pointer"
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>

                {searchingCustomer && (
                  <p className="text-[11px] text-accent font-semibold animate-pulse">
                    Mencari data customer...
                  </p>
                )}

                {!customerId && !searchingCustomer && customerSearch.trim().length > 0 && customerSearch.trim().length < 2 && (
                  <p className="text-[11px] text-ink-3">Ketik minimal 2 huruf untuk mencari customer.</p>
                )}

                {!customerId && !searchingCustomer && customerSearch.trim().length >= 2 && customerResults.length === 0 && (
                  <p className="text-[11px] text-warning">
                    Customer tidak ditemukan. Customer baru harus didaftarkan lewat chat WhatsApp terlebih dahulu, lalu buka ulang form ini.
                  </p>
                )}

                {/* Customer search results dropdown */}
                {customerResults.length > 0 && !customerId && (
              <div className="border border-divider rounded-xl bg-surface max-h-48 overflow-y-auto divide-y divide-divider shadow-lg z-20">
                {customerResults.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => handleSelectCustomer(c)}
                    className="w-full text-left px-3 py-2.5 hover:bg-surface-2 text-xs text-ink flex justify-between items-center transition-colors cursor-pointer"
                  >
                    <div>
                      <span className="font-bold">{c.name || 'Bunda'}</span>
                      <span className="text-ink-3 ml-2 font-mono">{c.phone}</span>
                      {c.kelurahan && (
                        <p className="text-[10px] text-ink-3">
                          {c.kelurahan}, {c.kecamatan}
                        </p>
                      )}
                    </div>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-accent-soft text-accent font-bold">
                      Pilih
                    </span>
                  </button>
                ))}
                {customerResults.length >= 20 && (
                  <p className="px-3 py-1.5 text-[10px] text-ink-3">Menampilkan 20 hasil pertama — ketik lebih spesifik</p>
                )}
              </div>
            )}
              </>
            )}

            {/* Selected Customer Details Banner */}
            {mode !== 'edit' && selectedCustomerInfo && (
              <div className="p-3 bg-accent-soft border border-divider rounded-xl flex items-start justify-between text-xs text-accent">
                <div className="space-y-0.5">
                  <p className="font-bold">{selectedCustomerInfo.name || 'Bunda'} ({selectedCustomerInfo.phone})</p>
                  {selectedCustomerInfo.kelurahan && (
                    <p className="text-[11px] text-ink-2 flex items-center space-x-1">
                      <MapPin size={11} className="text-accent" />
                      <span>{selectedCustomerInfo.kelurahan}, {selectedCustomerInfo.kecamatan} ({selectedCustomerInfo.distance_km?.toFixed(1) || '0'} km)</span>
                    </p>
                  )}
                </div>
              </div>
            )}
            {/* Multi-Address Selector (Micro-Task 4.1: tampil bila >= 1) */}
            {savedAddresses.length >= 1 && (
              <div className="p-2.5 bg-fill-1 rounded-xl border border-divider dark:border-divider space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center space-x-2">
                    <span className="text-xs font-bold text-ink flex items-center space-x-1">
                      <Home size={13} className="text-accent" />
                      <span>Pilih Alamat Rumah ({savedAddresses.length}/10 tersimpan)</span>
                    </span>
                  </div>
                  {savedAddresses.length >= 10 && (
                    <span className="text-[11px] font-semibold text-amber-700 dark:text-warning bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700/60 rounded px-1.5 py-0.5">
                      Kapasitas Penuh (10/10)
                    </span>
                  )}
                </div>
                {savedAddresses.length >= 10 && (
                  <p className="text-[11px] text-amber-700 dark:text-warning">
                    Kapasitas kartu tersimpan penuh (maks 10). Alamat baru akan menggantikan alamat sekunder terlama.
                  </p>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {savedAddresses.map((addrItem: any) => {
                    const isSelected = customerAddressId === addrItem.id;
                    return (
                      <button
                        key={addrItem.id}
                        type="button"
                        onClick={() => {
                          setCustomerAddressId(addrItem.id);
                          setAddressManual(false);
                          addressTouchedRef.current = false;
                          landmarkTouchedRef.current = false;
                          ongkirTouchedRef.current = false;
                          if (addrItem.address) setAddress(addrItem.address);
                          if (addrItem.landmark) setLandmark(addrItem.landmark);
                          if (addrItem.ongkir != null) {
                            setOngkir(addrItem.ongkir);
                          } else if (addrItem.distanceKm) {
                            const calc = calculateOngkirFromTiers(Number(addrItem.distanceKm), deliveryTiers);
                            if (!calc.isOutOfCoverage) setOngkir(calc.netOngkir);
                          }
                        }}
                        className={`text-left p-2.5 rounded-lg border text-xs min-h-[44px] transition cursor-pointer active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none ${
                          isSelected
                            ? 'bg-accent-soft border-accent text-accent font-medium shadow-sm'
                            : 'bg-surface border-divider dark:border-divider text-ink-2 hover:bg-fill-1'
                        }`}
                      >
                        <div className="flex items-center justify-between font-bold text-xs">
                          <span>{addrItem.label || (addrItem.isPrimary ? 'Rumah Utama' : 'Rumah Kedua')}</span>
                          {addrItem.isPrimary && (
                            <span className="text-[11px] bg-accent/10 text-accent px-1.5 py-0.5 rounded font-semibold">
                              Primary
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] truncate text-ink-3 mt-0.5">
                          {addrItem.address || `${addrItem.kelurahan || ''}, ${addrItem.kecamatan || ''}`}
                        </p>
                        {addrItem.distanceKm != null && (
                          <p className="text-[11px] text-ink-3 mt-0.5">
                            {addrItem.distanceKm} km · Ongkir Rp{(addrItem.ongkir || 0).toLocaleString('id-ID')}
                          </p>
                        )}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setAddressDrawerMode('add')}
                    className="min-h-[44px] inline-flex items-center px-2.5 py-1 text-xs font-bold text-accent bg-accent/10 hover:bg-accent/20 active:scale-[0.98] rounded-lg transition-transform focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer"
                  >
                    + Tambah Alamat
                  </button>
                  {selectedCard && (
                    <button
                      type="button"
                      onClick={() => setAddressDrawerMode('edit')}
                      className="min-h-[44px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold text-info bg-info-soft hover:bg-info-line border border-info-line active:scale-[0.98] rounded-lg transition-transform focus-visible:ring-2 focus-visible:ring-info focus-visible:outline-none cursor-pointer"
                    >
                      <Pencil size={12} />
                      <span>Ubah Alamat Kartu</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Alamat manual — HANYA jika belum ada kartu terpilih. Kartu terpilih
                sudah ditampilkan di "Pilih Alamat Rumah" (tidak diulang). */}
            {!selectedCard && (mode !== 'edit' ? Boolean(selectedCustomerInfo) : true) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                <>
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold text-ink-3 uppercase tracking-wider block">
                        Alamat Lengkap (Jalan, RT/RW, No. Rumah)
                      </label>
                      <input
                        type="text"
                        value={address}
                        aria-label="Alamat lengkap"
                        onChange={(e) => {
                          addressTouchedRef.current = true;
                          setAddressManual(true);
                          setAddress(e.target.value);
                        }}
                        placeholder="cth: Jl. Kedungklinter 1 No. 80"
                        autoComplete="off"
                        spellCheck="false"
                        className="w-full px-3 py-2 bg-surface border border-divider rounded-xl text-xs text-ink focus:outline-none focus:border-accent shadow-xs font-medium"
                      />
                      {addressManual && savedAddresses.length > 0 && (
                        <p className="text-[10px] text-warning mt-0.5">
                          Kartu alamat tersedia. Pilih kartu di atas untuk memakai alamat resmi, atau lanjutkan dengan alamat yang Anda ketik (konfirmasi saat simpan).
                        </p>
                      )}
                      {savedAddresses.length === 0 && (
                        <div className="mt-1 flex flex-wrap items-center gap-2">
                          <button type="button" onClick={() => setAddressDrawerMode('add')} className="min-h-[44px] inline-flex items-center px-2.5 py-1 text-xs font-bold text-accent bg-accent/10 hover:bg-accent/20 active:scale-[0.98] rounded-lg transition-transform focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer">
                            + Tambah Alamat
                          </button>
                        </div>
                      )}
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold text-ink-3 uppercase tracking-wider block">
                        Patokan / Landmark
                      </label>
                      <input
                        type="text"
                        value={landmark}
                        aria-label="Patokan atau landmark"
                        onChange={(e) => {
                          landmarkTouchedRef.current = true;
                          setAddressManual(true);
                          setLandmark(e.target.value);
                        }}
                        placeholder="cth: Rolling door putih, yg jual kusen"
                        autoComplete="off"
                        spellCheck="false"
                        className="w-full px-3 py-2 bg-surface border border-divider rounded-xl text-xs text-ink focus:outline-none focus:border-accent shadow-xs font-medium"
                      />
                    </div>
                  </>
              </div>
            )}
            {/* Active Schedule Warning — anti split-brain duplicate booking */}
            {mode !== 'edit' && activeReservations.length > 0 && (
              <div className="mt-2 p-3.5 bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700/60 rounded-xl text-amber-950 dark:text-amber-200">
                <div className="flex items-center gap-2 font-bold text-sm">
                  <AlertTriangle className="text-amber-600 dark:text-warning shrink-0" size={18} />
                  <span>Peringatan: Customer ini memiliki jadwal treatment yang masih aktif!</span>
                </div>
                <ul className="mt-1.5 space-y-1">
                  {activeReservations.slice(0, 3).map((item: any) => {
                    let label = '-';
                    try {
                      label = formatWib(item.booking_date, {
                        weekday: 'short',
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      });
                    } catch {
                      // safe-catch-ok: invalid conflict timestamp falls back to '-' label
                    }
                    return (
                      <li key={item.id} className="text-xs text-amber-800 dark:text-warning">
                        Jadwal: <b>{item.treatment_detail || 'Treatment'}</b> pada <b>{label}</b>{' '}
                        (Status: {item.status})
                      </li>
                    );
                  })}
                </ul>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {onEditReservation && (
                    <button
                      type="button"
                      onClick={() => onEditReservation(activeReservations[0])}
                      className="px-3 py-1.5 bg-warning text-on-solid rounded-lg text-xs font-semibold hover:bg-warning-hover transition-colors cursor-pointer"
                    >
                      Tambah ke Jadwal Existing
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setForceCustomerDuplicate(true);
                      toast(
                        'Jadwal terpisah akan dibuat. Saat simpan, konfirmasi force akan muncul jika bentrok.',
                        'info'
                      );
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                      forceCustomerDuplicate
                        ? 'bg-danger text-on-solid border-danger'
                        : 'bg-surface text-warning border-warning-line hover:bg-warning-soft'
                    }`}
                  >
                    {forceCustomerDuplicate ? 'Jadwal Terpisah Aktif' : 'Buat Jadwal Terpisah'}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Section: Data Anak / Bayi (Multi-Anak Support) */}
          {treatmentCategory !== 'MOMS' && (
            <div className="space-y-2 p-3.5 bg-surface-2 dark:bg-app border border-divider rounded-xl">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-accent uppercase tracking-wider flex items-center space-x-1.5">
                  <Baby size={14} />
                  <span>Data Pasien Anak / Bayi ({babies.length} Anak)</span>
                </span>
                <button
                  type="button"
                  onClick={handleAddBaby}
                  className="px-2.5 py-1 rounded-lg bg-surface border border-divider text-[11px] font-bold text-ink hover:bg-fill-1 dark:hover:bg-fill-2 shadow-xs flex items-center space-x-1 cursor-pointer active:scale-95"
                >
                  <Plus size={12} />
                  <span>+ Tambah Anak</span>
                </button>
              </div>

              {/* Anak tersimpan di profil customer — klik untuk pakai/lepas */}
              {savedChildren.length > 0 && (
                <div className="space-y-1">
                  <p className="text-[10px] font-semibold text-ink-3 uppercase tracking-wider">
                    Anak tersimpan (klik untuk pakai)
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {savedChildren.map((child: any) => {
                      const selected = isChildSelected(babies, child);
                      const ageLabel = child.current_age || child.raw_age_text || '';
                      return (
                        <div
                          key={child.id || child.name}
                          className={`inline-flex items-stretch rounded-lg border overflow-hidden transition ${
                            selected
                              ? 'bg-accent-soft border-accent text-accent'
                              : 'bg-surface border-divider text-ink-2'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => { babiesTouchedRef.current = true; setBabies((prev) => toggleChildSelection(prev, child)); }}
                            className="min-h-[38px] px-2.5 py-1 text-[11px] cursor-pointer active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
                            title={selected ? 'Lepas anak ini dari reservasi' : 'Pakai anak ini untuk reservasi'}
                          >
                            <span className={selected ? 'font-bold' : ''}>{child.name}</span>
                            {ageLabel && <span className="ml-1 text-[10px] font-normal text-ink-3">{ageLabel}</span>}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleEditSavedChild(child)}
                            className={`px-2 border-l cursor-pointer transition ${
                              selected ? 'border-accent/40 hover:bg-accent/10' : 'border-divider hover:bg-fill-1'
                            }`}
                            title="Ubah data anak"
                          >
                            <Pencil size={11} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {babies.length === 0 ? (
                <p className="text-[11px] text-ink-3 italic">
                  {savedChildren.length > 0
                    ? 'Pilih anak di atas, atau klik “+ Tambah Anak” untuk anak baru.'
                    : 'Belum ada data anak yang diisi (opsional jika perawatan khusus Bunda).'}
                </p>
              ) : (
                <div className="space-y-2">
                  {babies.map((b, idx) => shouldShowBabyForm(idx) ? (
                    <div key={idx} className="p-2.5 bg-surface border border-divider rounded-xl space-y-2 shadow-2xs">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-ink">Anak #{idx + 1}</span>
                        <div className="flex items-center gap-1">
                          {editingChildIndexes.includes(idx) && (
                            <button
                              type="button"
                              onClick={() => setEditingChildIndexes((prev) => prev.filter((i) => i !== idx))}
                              className="px-2 py-0.5 text-[10px] font-bold text-accent bg-accent/10 hover:bg-accent/20 rounded cursor-pointer"
                              title="Tutup form (data tetap dipakai)"
                            >
                              Selesai
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleRemoveBaby(idx)}
                            className="text-ink-3 hover:text-danger p-1 cursor-pointer transition"
                            title="Hapus anak ini"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          type="text"
                          value={b.name}
                          onChange={(e) => handleUpdateBaby(idx, 'name', e.target.value)}
                          placeholder="Nama Lengkap / Panggilan Anak"
                          className="p-2 bg-surface border border-divider rounded-lg text-xs text-ink"
                        />
                        <input
                          type="text"
                          value={b.ageText}
                          onChange={(e) => handleUpdateBaby(idx, 'ageText', e.target.value)}
                          placeholder="Usia (misal: 8 bulan / 2 tahun)"
                          className="p-2 bg-surface border border-divider rounded-lg text-xs text-ink"
                        />
                      </div>
                      {/* Quick Age Preset Chips — 1-tap ramah jempol mobile (preset UI presentational, bukan katalog/tarif) */}
                      <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                        <span className="text-[10px] text-ink-3 font-semibold">Pilih Cepat:</span>
                        {['Newborn', '1 bln', '2 bln', '3 bln', '6 bln', '1 thn', '2 thn'].map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => handleUpdateBaby(idx, 'ageText', preset)}
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold border transition-colors cursor-pointer active:scale-95 ${
                              b.ageText?.trim().toLowerCase() === preset.toLowerCase()
                                ? 'bg-success text-on-solid border-success'
                                : 'bg-surface border-divider text-ink-2 hover:bg-success-soft hover:text-success'
                            }`}
                          >
                            {preset}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null)}

                  {babies.length > 1 && selectedTreatments.length === 1 && (
                    <div className="p-2 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/40 rounded-lg text-[11px] text-amber-800 dark:text-amber-200 flex items-center justify-between">
                      <span>Anda mengisi 2 anak. Ingin menambah treatment untuk anak ke-2?</span>
                      <button
                        type="button"
                        onClick={() => handleDuplicateTreatment(selectedTreatments[0])}
                        className="px-2 py-0.5 bg-warning text-on-solid rounded font-bold text-[10px] hover:bg-warning-hover cursor-pointer shrink-0 ml-2 active:scale-95"
                      >
                        + Duplikat Layanan
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Section 2: Multi-Treatment Selection (Supports multiple identical treatments for 2 children) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-bold text-ink-3 uppercase tracking-wider block flex items-center space-x-1.5">
                <Tag size={14} className="text-accent" />
                <span>Pilih Layanan / Treatment ({selectedTreatments.length} Dipilih) *</span>
              </label>
              {!showCustomServiceInput && (
                <button
                  type="button"
                  onClick={() => setShowCustomServiceInput(true)}
                  className="text-xs text-accent hover:underline font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  + Tambah Treatment Kustom
                </button>
              )}
              {showCustomServiceInput && (
                <button
                  type="button"
                  onClick={() => setShowCustomServiceInput(false)}
                  className="text-[11px] text-accent font-bold hover:underline cursor-pointer"
                >
                  Batal Kustom
                </button>
              )}
            </div>

            {/* Custom service creator input */}
            {showCustomServiceInput && (
              <div className="p-3 bg-surface-2 border border-divider rounded-xl space-y-2">
                <p className="text-xs font-bold text-ink">Tambah Treatment Manual / Kustom</p>
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                  <input
                    type="text"
                    value={customServiceName}
                    onChange={(e) => setCustomServiceName(e.target.value)}
                    placeholder="Nama treatment kustom"
                    autoComplete="off"
                    className="p-2 bg-surface border border-divider rounded-lg text-xs text-ink"
                  />
                  <div className="flex items-center space-x-2">
                    <input
                      type="number"
                      value={customServiceDuration}
                      onChange={(e) => setCustomServiceDuration(e.target.value === '' ? '' : Number(e.target.value))}
                      placeholder="60"
                      className="w-20 p-2 bg-surface border border-divider rounded-lg text-xs text-ink"
                    />
                    <span className="text-xs text-ink-3">mnt</span>
                    <ToggleSwitch
                      checked={customIsAddon}
                      onChange={(next) => setCustomIsAddon(next)}
                      size="sm"
                      onLabel="Add-on (0m)"
                      offLabel="Standar"
                      title="Add-on: treatment tambahan tanpa buffer perjalanan (0 menit)"
                    />
                  </div>
                  <div className="relative">
                    <span className="absolute left-2 top-1/2 -translate-y-1/2 text-xs text-ink-3">Rp</span>
                    <input
                      type="number"
                      value={customServicePrice}
                      onChange={(e) => setCustomServicePrice(e.target.value === '' ? '' : Number(e.target.value))}
                      placeholder="0"
                      className="w-full pl-8 pr-2 p-2 bg-surface border border-divider rounded-lg text-xs text-ink"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleAddCustomTreatment}
                    className="px-3 py-2 bg-accent text-accent-ink rounded-lg text-xs font-bold hover:bg-accent-hover cursor-pointer"
                  >
                    Tambahkan
                  </button>
                </div>
              </div>
            )}

            {/* Catalog Selector Dropdown Button */}
            <div className="relative" ref={serviceDropdownRef}>
              <button
                type="button"
                onClick={() => setIsServiceDropdownOpen(!isServiceDropdownOpen)}
                className="w-full p-2.5 bg-surface border border-divider rounded-xl text-xs text-left text-ink focus:outline-none focus:border-accent shadow-xs flex items-center justify-between cursor-pointer"
              >
                <div className="flex items-center space-x-2 truncate">
                  <Plus size={14} className="text-accent flex-shrink-0" />
                  <span className="truncate font-semibold text-ink-2">
                    {selectedTreatments.length > 0
                      ? `${selectedTreatments.length} treatment dipilih (klik untuk ubah/tambah)...`
                      : '+ Klik untuk memilih treatment dari katalog layanan...'}
                  </span>
                </div>
                <ChevronDown size={14} className="text-ink-3 flex-shrink-0" />
              </button>

              {/* Dropdown Menu with Stepper Qty and OK/Selesai Confirmation Button */}
              {isServiceDropdownOpen && (
                <div className="absolute top-full left-0 right-0 mt-1 bg-surface border border-divider rounded-2xl shadow-2xl z-40 p-2.5 space-y-2 max-h-72 flex flex-col">
                  {/* Search inside dropdown */}
                  <div className="relative shrink-0">
                    <input
                      type="text"
                      name="service-search-input"
                      value={serviceSearch}
                      onChange={(e) => setServiceSearch(e.target.value)}
                      placeholder="Cari layanan (misal: Pijat Bayi, Laktasi, Moksa)..."
                      enterKeyHint="search"
                      inputMode="search"
                      autoComplete="off"
                      autoCorrect="off"
                      spellCheck="false"
                      className="w-full pl-8 pr-3 py-1.5 bg-fill-1 border border-divider rounded-lg text-xs text-ink focus:outline-none focus:border-accent"
                      autoFocus
                    />
                    <Search size={13} className="absolute left-2.5 top-2.5 text-ink-3" />
                  </div>

                  {/* Services List with Quantity Controls */}
                  <div className="divide-y divide-divider overflow-y-auto flex-1 pr-1">
                    {filteredServices.map((srv) => {
                      const count = selectedTreatments.filter((t) => t.serviceId === srv.id).length;
                      const isAddon = isAddonService(srv);
                      return (
                        <div
                          key={srv.id}
                          className={`p-2 rounded-lg transition-colors flex items-center justify-between group ${
                            count > 0 ? 'bg-accent-soft/70' : 'hover:bg-fill-1'
                          }`}
                        >
                          <div className="flex-1 min-w-0 pr-2">
                            <div className="flex items-center space-x-1.5 flex-wrap gap-y-1">
                              <span className="font-bold text-xs text-ink group-hover:text-accent truncate">
                                {srv.name}
                              </span>
                              {(() => {
                                const ageLabel = srv.ageTier?.label || (srv as any).age_label;
                                if (!ageLabel) return null;
                                return (
                                  <span className="px-1.5 py-0.2 rounded text-[9px] font-bold shrink-0 bg-emerald-50 text-emerald-800 border border-emerald-200 dark:bg-emerald-950/40 dark:text-accent dark:border-emerald-800">
                                    {ageLabel}
                                  </span>
                                );
                              })()}
                              <span className={`px-1.5 py-0.2 rounded text-[9px] font-bold shrink-0 ${
                                isAddon
                                  ? 'bg-warning-soft text-warning'
                                  : 'bg-fill-1 text-ink-2'
                              }`}>
                                {isAddon ? 'Add-on (0m buffer)' : srv.category}
                              </span>
                            </div>
                            <div className="flex items-center space-x-2 text-[10px] text-ink-3 mt-0.5">
                              <span>Durasi: {srv.durationMinutes} mnt {!isAddon && '(+20m buffer)'}</span>
                              <span>•</span>
                              <span className="font-bold text-accent">
                                Rp {srv.promoPrice ? srv.promoPrice.toLocaleString('id-ID') : srv.originalPrice?.toLocaleString('id-ID')}
                              </span>
                            </div>
                          </div>

                          {/* Stepper Quantity Buttons */}
                          <div className="shrink-0">
                            {count === 0 ? (
                              <button
                                type="button"
                                onClick={() => handleAddServiceInstance(srv)}
                                className="px-2.5 py-1 rounded-lg bg-surface hover:bg-accent text-accent hover:text-accent-ink border border-accent text-xs font-bold transition shadow-2xs active:scale-95 cursor-pointer"
                              >
                                + Pilih
                              </button>
                            ) : (
                              <div className="flex items-center space-x-1 bg-surface border border-divider rounded-lg p-0.5 shadow-2xs">
                                <button
                                  type="button"
                                  onClick={() => handleRemoveLastServiceInstance(srv.id)}
                                  className="w-6 h-6 rounded bg-fill-1 hover:bg-danger-line text-ink-2 hover:text-danger font-bold text-xs flex items-center justify-center transition cursor-pointer"
                                  title="Kurangi 1 treatment"
                                >
                                  <Minus size={11} />
                                </button>
                                <span className="w-5 text-center font-extrabold text-xs text-accent">
                                  {count}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleAddServiceInstance(srv)}
                                  className="w-6 h-6 rounded bg-accent hover:bg-accent-hover text-accent-ink font-bold text-xs flex items-center justify-center transition cursor-pointer"
                                  title="Tambah lagi (misal untuk Anak ke-2)"
                                >
                                  <Plus size={11} />
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                    {filteredServices.length === 0 && (
                      <div className="p-4 text-center text-xs text-ink-3">
                        {loadingServices
                          ? 'Memuat katalog layanan...'
                          : services.length === 0
                            ? 'Katalog layanan belum tersedia. Periksa koneksi DB lalu buka ulang form ini.'
                            : `Tidak ada layanan yang cocok dengan “${serviceSearch}”.`}
                      </div>
                    )}
                  </div>

                  {/* Bottom Checklist / OK Button */}
                  <div className="pt-2 border-t border-divider flex items-center justify-between shrink-0">
                    <span className="text-[11px] font-semibold text-accent">
                      ✓ {selectedTreatments.length} treatment terpilih
                    </span>
                    <button
                      type="button"
                      onClick={() => setIsServiceDropdownOpen(false)}
                      className="px-3.5 py-1.5 bg-accent hover:bg-accent-hover text-accent-ink rounded-lg text-xs font-bold transition flex items-center space-x-1.5 shadow-xs cursor-pointer active:scale-95"
                    >
                      <Check size={14} />
                      <span>Selesai Memilih</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Selected Treatments Chips / List */}
            {selectedTreatments.length > 0 && (
              <div className="space-y-2 p-3 bg-surface-2 border border-divider rounded-xl">
                <div className="flex items-center justify-between">
                  <p className="text-[11px] font-bold text-ink uppercase tracking-wider">
                    Daftar Treatment Terpilih ({selectedTreatments.length} Layanan):
                  </p>
                  {babies.length > 1 && (
                    <span className="text-[10px] text-accent font-bold bg-accent-soft px-2 py-0.5 rounded-full border border-divider">
                      2+ Anak Terdaftar
                    </span>
                  )}
                </div>

                {allTreatmentsSameChild && (
                  <div className="p-2 rounded-lg bg-warning-soft border border-warning-line text-[11px] text-warning">
                    Semua treatment ditujukan ke anak yang sama. Periksa pilihan <b>“Ditujukan untuk”</b> di tiap layanan.
                  </div>
                )}

                <div className="space-y-1.5">
                  {selectedTreatments.map((t, idx) => {
                    const isAddon = isAddonService(t);
                    return (
                      <div
                        key={t.instanceId || idx}
                        className="p-2.5 bg-surface border border-divider rounded-xl text-xs shadow-2xs space-y-2"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div className="flex items-start space-x-2 min-w-0">
                            <span className="h-5 w-5 rounded-full bg-accent-soft text-accent flex items-center justify-center font-bold text-[10px] shrink-0 mt-0.5 sm:mt-0">
                              #{idx + 1}
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center flex-wrap gap-1.5">
                                <span className="font-bold text-ink">{t.name}</span>
                                <span className="text-ink-3 text-[11px]">({t.durationMinutes} mnt)</span>
                                <span className={`px-1.5 py-0.2 rounded text-[9px] font-bold ${
                                  isAddon
                                    ? 'bg-warning-soft text-warning'
                                    : 'bg-accent-soft text-accent'
                                }`}>
                                  {isAddon ? 'Add-on (0m buffer)' : 'Layanan Utama (+20m buffer)'}
                                </span>
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center justify-between sm:justify-end space-x-2 shrink-0 pt-1 sm:pt-0 border-t sm:border-t-0 border-divider">
                            {/* Inline Editable Price Input */}
                            <div className="flex items-center space-x-1 bg-surface-2 border border-divider hover:border-accent focus-within:border-accent focus-within:ring-1 focus-within:ring-accent rounded-lg px-2 py-0.5 shadow-2xs transition">
                              <span className="text-[10px] font-bold text-ink-3">Rp</span>
                              <input
                                type="number"
                                value={t.price === 0 ? '' : t.price}
                                onChange={(e) => handleUpdateTreatmentPrice(t.instanceId, e.target.value === '' ? 0 : Number(e.target.value))}
                                placeholder="0"
                                step={5000}
                                min={0}
                                className="w-20 bg-transparent text-xs font-extrabold text-accent focus:outline-none text-right font-mono"
                                title="Ubah tarif harga treatment ini jika ada harga khusus"
                              />
                            </div>

                            <div className="flex items-center space-x-1">
                              {/* Duplicate Button for second child */}
                              {babies.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => handleDuplicateTreatment(t)}
                                  className="p-1 rounded-md text-accent hover:bg-accent-soft transition flex items-center space-x-1 cursor-pointer text-[10px] font-bold border border-divider"
                                  title="Duplikat treatment ini untuk anak lainnya"
                                >
                                  <Copy size={11} />
                                  <span className="hidden sm:inline">+ Duplikat Anak</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleRemoveTreatment(t.instanceId)}
                                className="text-ink-3 hover:text-danger p-1.5 rounded-md hover:bg-danger-soft cursor-pointer transition"
                                title="Hapus treatment"
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          </div>
                        </div>

                        {/* Child Assignment Dropdown (If customer has children) */}
                        {babies.length > 0 && t.category !== 'MOMS' && (
                          <div className="flex items-center space-x-2 pt-1.5 border-t border-divider text-[11px] flex-wrap sm:flex-nowrap gap-1">
                            <span className="text-ink-3 font-semibold flex items-center space-x-1 shrink-0">
                              <Baby size={11} className="text-accent" />
                              <span>Ditujukan untuk:</span>
                            </span>
                            <select
                              value={t.assignedChildIndex ?? 0}
                              onChange={(e) => handleUpdateTreatmentChild(t.instanceId, Number(e.target.value))}
                              className="flex-1 min-w-0 max-w-full sm:max-w-xs px-2 py-1 bg-fill-1 border border-divider rounded-lg text-xs font-bold text-ink focus:outline-none focus:border-accent cursor-pointer truncate"
                            >
                              {babies.map((b, bIdx) => (
                                <option key={bIdx} value={bIdx}>
                                  Anak #{bIdx + 1}: {b.name || `Anak ${bIdx + 1}`} {b.ageText ? `(${b.ageText})` : ''}
                                </option>
                              ))}
                              <option value={-1}>Bunda / Umum</option>
                            </select>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Duration & Buffer Breakdown */}
                <div className="pt-2 border-t border-divider flex flex-wrap items-center gap-2 text-xs">
                  <span className="px-2.5 py-1 rounded-lg bg-surface border border-divider text-ink-2 font-medium">
                    Durasi Layanan: <strong className="text-ink">{pureDurationMinutes} mnt</strong>
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/40 text-amber-800 dark:text-amber-200 font-medium">
                    Buffer Jeda: <strong>+{totalBufferMinutes} mnt</strong> ({mainTreatmentsCount} Utama @20m{addonTreatmentsCount > 0 ? `, ${addonTreatmentsCount} Add-on @0m` : ''})
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-accent-soft border border-divider dark:border-accent/30 text-accent font-bold">
                    ⏱️ Total Waktu: {totalScheduledDurationMinutes} mnt
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-accent text-accent-ink font-bold">
                    Selesai: {calculateEndTime()} WIB
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Section 3: Waktu, Bidan & Ketersediaan Jadwal Terpadu */}
          <div className="space-y-3 pt-2 border-t border-divider">
            {/* Row 1: Bidan, Tanggal Kunjungan, Status Booking */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {/* 1. Penugasan Bidan / Terapis */}
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-bold text-ink-3 uppercase tracking-wider block flex items-center space-x-1">
                    <UserCheck size={12} className="text-accent" />
                    <span>Bidan</span>
                  </label>
                  {user?.id && effectiveStaffList.some((s) => s.id === user.id) && (
                    <button
                      type="button"
                      onClick={() => setAssignedStaffId(user.id)}
                      className="text-[10px] text-accent font-bold hover:underline flex items-center gap-0.5 cursor-pointer bg-emerald-50 dark:bg-emerald-950/40 px-1.5 py-0.5 rounded border border-emerald-200 dark:border-emerald-800/50 active:scale-95"
                    >
                      <span>Saya</span>
                    </button>
                  )}
                </div>
                <select
                  value={assignedStaffId}
                  onChange={(e) => setAssignedStaffId(e.target.value)}
                  aria-label="Bidan"
                  className="w-full p-2 bg-surface border border-divider rounded-xl text-xs text-ink focus:outline-none focus:border-accent shadow-xs font-semibold"
                >
                  <option value="">-- Pilih Bidan --</option>
                  {effectiveStaffList
                    .filter((s) => s.active !== false || s.id === assignedStaffId)
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} {s.active === false ? '(Nonaktif)' : s.role === 'THERAPIST' ? '(Terapis)' : `(${s.role})`}
                      </option>
                    ))}
                </select>
                {!assignedStaffId && (
                  <p className="text-[10px] text-ink-3">Belum ditugaskan</p>
                )}
              </div>

              {/* 2. Tanggal Kunjungan */}
              <div className="space-y-1 min-w-0">
                <label className="text-[11px] font-bold text-ink-3 uppercase tracking-wider block">
                  Tanggal *
                </label>
                <div className="flex items-center gap-1.5 min-w-0">
                  <input
                    type="date"
                    required
                    aria-label="Tanggal kunjungan"
                    min={mode === 'edit' ? undefined : getTodayWibDateKey()}
                    value={bookingDate}
                    onChange={(e) => {
                      setBookingDate(e.target.value);
                      setHasCalculatedRecommendations(false);
                    }}
                    className="flex-1 min-w-0 p-2 bg-surface border border-divider rounded-xl text-xs text-ink focus:outline-none focus:border-accent shadow-xs font-semibold"
                  />
                  <button
                    type="button"
                    onClick={() => setShowBookedSlotsModal(true)}
                    className="p-2 shrink-0 bg-accent-soft hover:bg-accent-soft text-accent rounded-xl border border-divider dark:border-accent/30 shadow-xs transition cursor-pointer active:scale-95"
                    title="Lihat Jadwal Terisi Hari Ini"
                    aria-label="Lihat Jadwal Terisi Hari Ini"
                  >
                    <CalendarDays size={16} />
                  </button>
                </div>
                <div className="flex items-center justify-between gap-2 text-[10px] leading-tight">
                  <span className="text-ink-3 truncate">
                    {bookingDate
                      ? formatWib(new Date(`${bookingDate}T00:00:00+07:00`), {
                          weekday: 'short',
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                        })
                      : 'Belum dipilih'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowBookedSlotsModal(true)}
                    className="shrink-0 text-accent font-bold hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <Eye size={11} />
                    <span>Terisi ({bookedReservationsForDate.length})</span>
                  </button>
                </div>
              </div>

              {/* 3. Status Booking */}
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-ink-3 uppercase tracking-wider block">
                  Status
                </label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as any)}
                  aria-label="Status jadwal"
                  className="w-full p-2 bg-surface border border-divider rounded-xl text-xs text-ink focus:outline-none focus:border-accent shadow-xs font-semibold"
                >
                  {mode === 'edit' ? (
                    <>
                      <option value="pending">Menunggu Pembayaran (Pending)</option>
                      <option value="confirmed">Terjadwal Resmi (Confirmed)</option>
                      <option value="hold">Hold / Ditawarkan Sementara</option>
                      <option value="completed">Selesai Treatment (Completed)</option>
                      <option value="cancelled">Dibatalkan (Cancelled)</option>
                    </>
                  ) : (
                    <>
                      <option value="confirmed">Terjadwal Resmi (Confirmed)</option>
                      <option value="hold">Hold / Ditawarkan Sementara</option>
                    </>
                  )}
                </select>
              </div>
            </div>

            {/* Visual Therapist Schedule Strip (08:00 - 18:00 WIB) */}
            {bookingDate && (
              <StaffScheduleTimelineStrip
                selectedStaff={effectiveStaffList.find((s) => s.id === assignedStaffId) || null}
                allStaff={effectiveStaffList}
                onSelectStaff={(staffId) => setAssignedStaffId(staffId)}
                bookingDate={bookingDate}
                currentSelectedTime={bookingTime}
                treatmentDurationMinutes={totalScheduledDurationMinutes || 80}
                bookedReservations={bookedReservationsForDate}
                onSelectTimeSlot={(slot) => setBookingTime(slot)}
                currentReservationId={initialReservation?.id || null}
              />
            )}

            {/* Jam Mulai (WIB) & Tombol Rekomendasikan Jam */}
            <div className="p-3 bg-surface-2 border border-divider rounded-xl flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center space-x-2">
                <label className="text-xs font-bold text-ink shrink-0">
                  Jam Mulai (WIB) *:
                </label>
                <input
                  type="time"
                  required
                  aria-label="Jam mulai"
                  value={bookingTime}
                  onChange={(e) => setBookingTime(e.target.value)}
                  className="w-28 p-2 bg-surface border border-divider rounded-xl text-xs text-ink focus:outline-none focus:border-accent shadow-xs font-bold"
                />
              </div>

              <button
                type="button"
                onClick={handleGenerateRecommendations}
                className="text-xs text-accent font-bold hover:underline flex items-center space-x-1.5 cursor-pointer bg-surface px-3 py-2 rounded-xl border border-divider shadow-2xs active:scale-95"
              >
                <Zap size={13} className="text-warning fill-warning" />
                <span>Rekomendasikan Jam</span>
              </button>
            </div>

            {/* Real-time Overlap & Travel Time Warning Banner */}
            {realtimeCollisions.staffCollisions.length > 0 && (
              <div className="p-2.5 bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700/60 rounded-xl text-xs text-amber-900 dark:text-amber-200 space-y-1.5 animate-fadeIn">
                <p className="font-bold flex items-center gap-1.5 text-amber-800 dark:text-warning">
                  <span>Jadwal Bentrok dengan Bidan Terpilih ({realtimeCollisions.staffCollisions[0].staffName})</span>
                </p>
                <ul className="space-y-1 text-[11px]">
                  {realtimeCollisions.staffCollisions.map((b) => (
                    <li key={b.id} className="flex items-center justify-between gap-2">
                      <span className="truncate">
                        • Pasien <strong>Ny. {b.customerName}</strong> ({b.treatment})
                        {b.collisionType === 'INSUFFICIENT_TRAVEL_TIME' && (
                          <span className="ml-1.5 px-1.5 py-0.5 text-[9px] bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300 rounded font-bold">
                            WAKTU TEMPIH TIDAK CUKUP ({b.distanceKm?.toFixed(1)}km → butuh ~{b.requiredMinutes}m, tersedia {b.availableMinutes}m)
                          </span>
                        )}
                      </span>
                      <span className="font-mono font-bold shrink-0">{b.time} WIB ({b.duration}m)</span>
                    </li>
                  ))}
                </ul>
                <p className="text-[10px] text-amber-700 dark:text-warning">
                  Jam ini beririsan dengan jadwal bidan tersebut (+ buffer 20m) atau waktu tempuh tidak mencukupi. Disarankan pilih jam lain atau klik <strong>Rekomendasikan Jam</strong>.
                </p>
              </div>
            )}

            {/* Recommendations Chips Area with Arrival Timeline */}
            {recommendations.length > 0 && (
              <div className="p-3 bg-accent-soft border border-divider rounded-xl space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-accent flex items-center space-x-1.5">
                    <Clock size={14} />
                    <span>Rekomendasi Jam & Estimasi Kedatangan Bidan</span>
                  </span>
                  <span className="text-[10px] text-ink-2">Klik slot untuk memilih</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {recommendations.map((rec, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => handleApplyRecommendation(rec)}
                      className={`p-2.5 rounded-xl border text-left transition flex flex-col justify-between cursor-pointer space-y-2 ${
                        bookingTime === rec.startTime && assignedStaffId === rec.staffId
                          ? 'bg-accent text-accent-ink border-accent shadow-sm'
                          : 'bg-surface border-divider hover:bg-surface/90 text-ink'
                      }`}
                    >
                      <div className="flex items-center justify-between w-full">
                        <div className="flex items-center space-x-2">
                          <span className="font-extrabold text-sm">{rec.startTime} WIB</span>
                          <span className={`px-1.5 py-0.2 rounded text-[10px] font-bold ${
                            bookingTime === rec.startTime && assignedStaffId === rec.staffId
                              ? 'bg-white/20 text-white'
                              : 'bg-accent-soft text-accent'
                          }`}>
                            {rec.staffName}
                          </span>
                        </div>
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                          bookingTime === rec.startTime && assignedStaffId === rec.staffId
                            ? 'bg-surface text-accent'
                            : 'bg-accent-soft text-accent'
                        }`}>
                          Pilih
                        </span>
                      </div>

                      {/* Detailed Midwife Arrival & Departure Timeline */}
                      <div className={`text-[10px] space-y-1 pt-1.5 border-t ${
                        bookingTime === rec.startTime && assignedStaffId === rec.staffId
                          ? 'border-white/20 text-white/90'
                          : 'border-divider text-ink-2'
                      }`}>
                        <div className="flex items-center justify-between">
                          <span className="flex items-center space-x-1">
                            <Bike size={11} className="opacity-80" />
                            <span>Bidan Berangkat:</span>
                          </span>
                          <strong className="font-mono">{rec.departureTime} WIB</strong>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="flex items-center space-x-1">
                            <Home size={11} className="opacity-80" />
                            <span>Estimasi Tiba di Rumah:</span>
                          </span>
                          <strong className="font-mono font-bold text-warning bg-warning-soft px-1 rounded">{rec.arrivalTime} WIB</strong>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="flex items-center space-x-1">
                            <Clock size={11} className="opacity-80" />
                            <span>Treatment Selesai:</span>
                          </span>
                          <strong className="font-mono">{rec.endTime} WIB</strong>
                        </div>
                        <p className="text-[9px] opacity-75 truncate pt-0.5">
                          Rute: ± {rec.distanceKm} km (~{rec.travelMinutes} mnt dari {rec.originDesc})
                        </p>
                      </div>
                    </button>
                  ))}
                </div>
                <p className="text-[10px] text-ink-2 italic">
                  * Jadwal tiba dihitung 10 menit sebelum treatment dimulai untuk persiapan terapis, cuci tangan, dan sterilisasi alat.
                </p>
              </div>
            )}

            {/* Tombol Buat Sebagai Paket Berseri jika belum aktif */}
            {!isMultiSession && mode !== 'edit' && (
              <div className="flex items-center justify-end">
                <button
                  type="button"
                  onClick={() => handleEnableCustomMultiSession(3)}
                  className="px-2.5 py-1 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/60 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300 text-[11px] font-semibold hover:bg-blue-100 dark:hover:bg-blue-900/40 transition flex items-center space-x-1 cursor-pointer"
                >
                  <Plus size={12} />
                  <span>Buat Sebagai Paket Berseri (Multi-Sesi)</span>
                </button>
              </div>
            )}

            {/* Multi-Session Schedule Builder */}
            {isMultiSession && multiSessionSchedule.length > 0 && (
              <div className="p-3 bg-blue-50 dark:bg-fill-1/10 border border-blue-200 dark:border-divider/30 rounded-xl space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-info flex items-center space-x-1.5">
                    <CalendarDays size={14} />
                    <span>Jadwal Paket Berseri ({multiSessionSchedule.length} Sesi)</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => { setIsMultiSession(false); setMultiSessionSchedule([]); setConflictSessionNumber(null); }}
                    className="text-[10px] text-info hover:text-danger font-bold cursor-pointer"
                  >
                    Batalkan Mode Paket
                  </button>
                </div>

                {/* Preset Interval Kunjungan */}
                <div className="space-y-1">
                  <span className="text-[10px] font-semibold text-ink">Pola Interval Kunjungan:</span>
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { id: 'DAILY' as const, label: 'Setiap Hari (1 hari)' },
                      { id: 'EVERY_2_DAYS' as const, label: '2 Hari Sekali (2 hari)' },
                      { id: 'EVERY_3_DAYS' as const, label: '3 Hari Sekali (3 hari)' },
                      { id: 'WEEKLY' as const, label: 'Mingguan (7 hari)' },
                      { id: 'TWICE_DAILY' as const, label: 'Pagi & Sore' },
                    ].map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => handleIntervalPresetChange(preset.id)}
                        className={`px-2 py-1 rounded-md text-[10px] font-bold transition cursor-pointer ${
                          seriesInterval === preset.id
                            ? 'bg-accent text-on-solid shadow-sm'
                            : 'bg-surface text-ink-2 border border-divider hover:bg-surface-2'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="max-h-56 overflow-y-auto space-y-1.5 pr-0.5">
                  {multiSessionSchedule.map((s, idx) => {
                    const isConflict = conflictSessionNumber === s.sessionNumber;
                    return (
                    <div
                      key={idx}
                      className={`flex items-center gap-2 rounded-lg px-2.5 py-1.5 border ${
                        isConflict ? 'bg-danger-soft border-danger-line' : 'bg-surface border-info-line'
                      }`}
                    >
                      <span className={`text-[10px] font-bold w-12 shrink-0 ${isConflict ? 'text-danger' : 'text-info'}`}>Sesi {s.sessionNumber}</span>
                      <input
                        type="date"
                        value={s.date}
                        onChange={(e) => {
                          const newSchedule = [...multiSessionSchedule];
                          newSchedule[idx].date = e.target.value;
                          setMultiSessionSchedule(newSchedule);
                            if (conflictSessionNumber === s.sessionNumber) setConflictSessionNumber(null);
                        }}
                        className="flex-1 min-w-0 px-2 py-1 border border-divider rounded-lg text-[11px] text-ink focus:outline-none focus:border-accent"
                      />
                      <input
                        type="time"
                        value={s.time}
                        onChange={(e) => {
                          const newSchedule = [...multiSessionSchedule];
                          newSchedule[idx].time = e.target.value;
                          setMultiSessionSchedule(newSchedule);
                            if (conflictSessionNumber === s.sessionNumber) setConflictSessionNumber(null);
                        }}
                        className="w-24 px-2 py-1 border border-divider rounded-lg text-[11px] text-ink font-bold focus:outline-none focus:border-accent"
                      />
                      <select
                        value={s.staffId}
                        onChange={(e) => {
                          const newSchedule = [...multiSessionSchedule];
                          newSchedule[idx].staffId = e.target.value;
                          setMultiSessionSchedule(newSchedule);
                            if (conflictSessionNumber === s.sessionNumber) setConflictSessionNumber(null);
                        }}
                        className="w-28 px-2 py-1 border border-divider rounded-lg text-[11px] text-ink focus:outline-none focus:border-accent truncate"
                      >
                        <option value="">Default</option>
                        {staffList.map((st) => (
                          <option key={st.id} value={st.id}>{st.name}</option>
                        ))}
                      </select>
                      {multiSessionSchedule.length > 2 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveSessionRow(s.sessionNumber)}
                          className="p-1 text-ink-3 hover:text-danger rounded transition cursor-pointer"
                          title="Hapus sesi ini"
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                    );
                  })}
                </div>

                <div className="flex items-center justify-between pt-1 border-t border-divider">
                  <button
                    type="button"
                    onClick={handleAddSessionRow}
                    className="px-2.5 py-1 rounded-md bg-surface text-info border border-divider text-[11px] font-bold hover:bg-surface-2 transition flex items-center space-x-1 cursor-pointer"
                  >
                    <Plus size={12} />
                    <span>Tambah Sesi</span>
                  </button>
                  <p className="text-[10px] text-ink-2 italic">
                    * Total {multiSessionSchedule.length} kunjungan terapis.
                  </p>
                </div>

                <label className="flex items-start gap-2 p-2 rounded-lg bg-warning-soft border border-warning-line text-[11px] text-warning cursor-pointer">
                  <input
                    type="checkbox"
                    checked={multiSessionReviewed}
                    onChange={(e) => setMultiSessionReviewed(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-warning shrink-0"
                  />
                  <span>
                    Saya sudah memeriksa tanggal, jam, dan bidan untuk seluruh {multiSessionSchedule.length} sesi.
                  </span>
                </label>
              </div>
            )}
          </div>

          {/* Section: Rincian Biaya & Total Pembayaran */}
          <div className="p-3.5 bg-surface-2 border border-divider rounded-xl space-y-3 shadow-2xs">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold text-accent uppercase tracking-wider flex items-center space-x-1.5">
                <Receipt size={14} />
                <span>Rincian Biaya & Total Pembayaran</span>
              </span>
              <span className="text-xs font-mono font-extrabold text-accent">
                Total: Rp {totalPaymentAmount.toLocaleString('id-ID')}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {/* Subtotal Treatments */}
              <div>
                <label className="block text-[11px] font-semibold text-ink-2 mb-1">
                  Subtotal Layanan ({selectedTreatments.length})
                </label>
                <div className="px-3 py-1.5 bg-surface border border-divider rounded-lg text-xs font-bold text-ink font-mono">
                  Rp {subtotalTreatments.toLocaleString('id-ID')}
                </div>
              </div>

              {/* Ongkir */}
              <div>
                <label className="block text-[11px] font-semibold text-ink-2 mb-1">
                  Ongkos Kirim (Rp)
                </label>
                <input
                  type="number"
                  value={ongkir}
                  aria-label="Ongkos kirim"
                  onChange={(e) => {
                    ongkirTouchedRef.current = true;
                    setOngkir(e.target.value === '' ? '' : Number(e.target.value));
                  }}
                  step={5000}
                  min={0}
                  placeholder="0"
                  className="w-full px-3 py-1.5 bg-surface border border-divider rounded-lg text-xs font-bold text-ink focus:border-accent focus:outline-none transition font-mono"
                />
              </div>

              {/* Diskon / Promo */}
              <div>
                <label className="block text-[11px] font-semibold text-rose-600 dark:text-danger mb-1 flex items-center gap-1">
                  <Percent size={11} />
                  <span>Diskon Layanan (Rp)</span>
                  <span className="text-[10px] text-gray-500 dark:text-gray-400 font-normal ml-1">(*Khusus potongan harga layanan, bukan ongkir)</span>
                </label>
                <input
                  type="number"
                  value={discount}
                  aria-label="Diskon layanan"
                  max={subtotalTreatments}
                  onChange={(e) => {
                    if (e.target.value === '') {
                      setDiscount('');
                      return;
                    }
                    const raw = Number(e.target.value);
                    setDiscount(Math.min(subtotalTreatments, Math.max(0, Number.isFinite(raw) ? raw : 0)));
                  }}
                  step={5000}
                  min={0}
                  placeholder="0"
                  className="w-full px-3 py-1.5 bg-white border border-rose-200 dark:border-rose-800/40 rounded-lg text-xs font-bold text-rose-600 dark:text-danger placeholder:text-ink-3 focus:border-rose-500 focus:outline-none transition font-mono"
                />
              </div>
            </div>

            {/* Quick Shortcuts */}
            <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1 border-t border-divider/80 text-[10px]">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-ink-3 font-semibold">Ongkir:</span>
                <button
                  type="button"
                  onClick={() => {
                    ongkirTouchedRef.current = true;
                    setOngkir(0);
                  }}
                  className={`px-2 py-0.5 rounded-md font-bold border transition cursor-pointer ${
                    Number(ongkir) === 0 ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white dark:bg-transparent text-emerald-800 dark:text-accent border-emerald-200 dark:border-emerald-800/40 hover:bg-emerald-50 dark:hover:bg-emerald-950/40'
                  }`}
                >
                  Free (0)
                </button>
                {deliveryTiers.filter(t => (Number(t.fee) - Number(t.promoDiscount || 0)) > 0).map(t => {
                  const net = Math.max(0, Number(t.fee) - Number(t.promoDiscount || 0));
                  return (
                    <button
                      key={String(t.id || t.maxDist)}
                      type="button"
                      onClick={() => {
                        ongkirTouchedRef.current = true;
                        setOngkir(net);
                      }}
                      className={`px-2 py-0.5 rounded-md font-semibold border transition cursor-pointer ${
                        Number(ongkir) === net ? 'bg-accent text-accent-ink border-accent' : 'bg-white dark:bg-transparent text-ink-2 border-divider hover:bg-fill-1 dark:hover:bg-fill-2'
                      }`}
                      title={`Tier s/d ${t.maxDist} km`}
                    >
                      {net.toLocaleString('id-ID')}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-rose-600 dark:text-danger font-semibold">Promo:</span>
                <button
                  type="button"
                  onClick={() => setDiscount(0)}
                  className={`px-2 py-0.5 rounded-md font-semibold border transition cursor-pointer ${
                    Number(discount) === 0 ? 'bg-gray-700 text-white border-gray-700' : 'bg-white dark:bg-transparent text-gray-700 dark:text-gray-300 border-gray-200 dark:border-divider hover:bg-gray-50 dark:hover:bg-fill-2'
                  }`}
                >
                  0
                </button>
                <button
                  type="button"
                  onClick={() => setDiscount(Math.min(subtotalTreatments, 5000))}
                  className={`px-2 py-0.5 rounded-md font-bold border transition cursor-pointer ${
                    Number(discount) === 5000 ? 'bg-rose-600 text-white border-rose-600' : 'bg-white dark:bg-transparent text-rose-700 dark:text-danger border-rose-200 dark:border-rose-800/40 hover:bg-rose-50 dark:hover:bg-rose-950/40'
                  }`}
                >
                  -5.000
                </button>
                <button
                  type="button"
                  onClick={() => setDiscount(Math.min(subtotalTreatments, 10000))}
                  className={`px-2 py-0.5 rounded-md font-bold border transition cursor-pointer ${
                    Number(discount) === 10000 ? 'bg-rose-600 text-white border-rose-600' : 'bg-white dark:bg-transparent text-rose-700 dark:text-danger border-rose-200 dark:border-rose-800/40 hover:bg-rose-50 dark:hover:bg-rose-950/40'
                  }`}
                >
                  -10.000
                </button>
              </div>
            </div>

            {/* [AG] Fase 2: banner read-only — loyalty diterapkan otomatis backend */}
            <LoyaltyDiscountBanner
              summary={customerLoyaltySummary}
              treatmentSubtotalRp={subtotalTreatments}
            />

            {/* Grand Total Bar */}
            <div className="pt-2 border-t border-divider flex items-center justify-between text-xs">
              <div className="text-ink-3">
                <span>Total tagihan: </span>
                <span className="text-[11px] italic text-ink-3">
                  (Layanan Rp {subtotalTreatments.toLocaleString('id-ID')} + Ongkir Rp {Number(ongkir).toLocaleString('id-ID')}{Number(discount) > 0 ? ` - Promo Rp ${Number(discount).toLocaleString('id-ID')}` : ''})
                </span>
              </div>
              <div className="text-sm sm:text-base font-extrabold text-accent font-mono">
                Rp {totalPaymentAmount.toLocaleString('id-ID')}
              </div>
            </div>
          </div>

          {/* Section 6: Notes */}
          <div className="space-y-1">
            <label className="text-[11px] font-bold text-ink-3 uppercase tracking-wider block flex items-center space-x-1">
              <FileText size={12} />
              <span>Catatan / Keluhan Khusus Pasien</span>
            </label>
            <textarea
              value={notes}
              onChange={(e) => {
                notesTouchedRef.current = true;
                setNotes(e.target.value);
              }}
              placeholder="Contoh: Pasien minta terapis senior, anak sedang pilek ringan..."
              rows={2}
              className="w-full p-2.5 bg-surface border border-divider rounded-xl text-xs text-ink focus:outline-none focus:border-accent resize-none shadow-xs"
            />
          </div>

          </div>

          {/* Footer Actions — pinned di bawah layar (flex-col, di luar area gulir,
              masih DALAM <form>): total & tombol utama selalu terlihat tanpa scroll ke ujung */}
          <div className="shrink-0 pt-2.5 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] border-t border-divider bg-surface space-y-2">
            {/* Mobile: ringkasan total selalu terbaca */}
            <div className="sm:hidden flex items-center justify-between text-xs px-0.5">
              <span className="text-ink-3">Total:</span>
              <span className="font-extrabold text-accent font-mono text-sm">
                Rp {totalPaymentAmount.toLocaleString('id-ID')}
              </span>
            </div>

            {/* Mobile (< 640px): hierarki stacked — tombol utama full-width 46px */}
            <div className="sm:hidden space-y-2">
              {onSuccessAndInvoice ? (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleSubmitWithInvoice}
                  className="w-full min-h-[46px] px-4 py-2.5 rounded-xl bg-success hover:bg-success-hover active:scale-95 disabled:opacity-50 text-on-solid text-xs font-bold flex items-center justify-center space-x-2 shadow-sm transition cursor-pointer"
                  title="Simpan reservasi dan langsung masukkan format invoice ke chat WhatsApp"
                >
                  <Receipt size={16} />
                  <span>Simpan & Masukkan Invoice ke Chat</span>
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full min-h-[46px] px-4 py-2.5 rounded-xl bg-accent hover:bg-accent-hover active:scale-95 disabled:opacity-50 text-on-solid text-xs font-bold flex items-center justify-center space-x-2 shadow-sm transition cursor-pointer"
                >
                  <Check size={16} />
                  <span className="truncate">{submitting ? 'Menyimpan...' : (mode === 'edit' ? 'Simpan Perubahan Reservasi' : isMultiSession ? `Buat Paket ${multiSessionTotal} Sesi` : 'Simpan & Buat Jadwal')}</span>
                </button>
              )}
              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  onClick={() => void handleSafeClose()}
                  className="flex-1 min-h-[42px] px-3 py-2 rounded-xl border border-divider text-xs font-semibold text-ink-2 hover:bg-fill-1 transition-colors cursor-pointer active:scale-95 text-center"
                >
                  Batal
                </button>
                {onSuccessAndInvoice && (
                  <button
                    type="submit"
                    disabled={submitting}
                    className="flex-[2] min-h-[42px] px-3 py-2 rounded-xl bg-accent hover:bg-accent-hover active:scale-95 disabled:opacity-50 text-on-solid text-xs font-semibold flex items-center justify-center space-x-1.5 shadow-xs transition-colors cursor-pointer"
                  >
                    <Check size={14} />
                    <span className="truncate">{submitting ? 'Menyimpan...' : (mode === 'edit' ? 'Simpan Perubahan' : isMultiSession ? `Paket ${multiSessionTotal} Sesi` : 'Simpan Jadwal Saja')}</span>
                  </button>
                )}
                {mode !== 'edit' && (
                  <button
                    aria-label="Simpan draf lokal"
                    type="button"
                    onClick={saveDraftManually}
                    className="min-h-[42px] w-[42px] shrink-0 rounded-xl bg-surface border border-divider text-ink-2 hover:bg-warning-soft hover:text-warning transition flex items-center justify-center cursor-pointer shadow-2xs active:scale-95"
                    title="Simpan draf lokal"
                  >
                    <BookmarkPlus size={16} className="text-warning" />
                  </button>
                )}
              </div>
            </div>

            {/* Desktop (>= 640px): baris horizontal rapi */}
            <div className="hidden sm:flex items-center justify-between">
              {mode !== 'edit' ? (
                <button
                  type="button"
                  onClick={saveDraftManually}
                  className="px-3 py-2 rounded-xl bg-surface border border-divider text-xs font-bold text-ink-2 hover:bg-warning-soft hover:text-warning hover:border-warning-line transition flex items-center space-x-1.5 cursor-pointer shadow-2xs"
                  title="Simpan draf lokal selama 1 jam"
                >
                  <BookmarkPlus size={14} className="text-warning" />
                  <span>Simpan Draf</span>
                </button>
              ) : (
                <div />
              )}
              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  onClick={() => void handleSafeClose()}
                  className="px-4 py-2 rounded-xl border border-divider text-xs font-semibold text-ink-2 hover:bg-fill-1 transition-colors cursor-pointer active:scale-95"
                >
                  Batal
                </button>
                {onSuccessAndInvoice && (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={handleSubmitWithInvoice}
                    className="px-3.5 py-2 rounded-xl bg-success hover:bg-success-hover active:scale-95 disabled:opacity-50 text-on-solid text-xs font-bold flex items-center space-x-1.5 shadow-xs transition cursor-pointer"
                    title="Simpan reservasi dan langsung masukkan format invoice ke chat WhatsApp"
                  >
                    <Receipt size={14} />
                    <span>Simpan & Masukkan Invoice ke Chat</span>
                  </button>
                )}
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-5 py-2 rounded-xl bg-accent hover:bg-accent-hover active:scale-95 disabled:opacity-50 text-on-solid text-xs font-semibold flex items-center space-x-1.5 shadow-xs transition-colors cursor-pointer"
                >
                  <Check size={14} />
                  <span>{submitting ? 'Menyimpan...' : (mode === 'edit' ? 'Simpan Perubahan Reservasi' : isMultiSession ? `Buat Paket ${multiSessionTotal} Sesi` : 'Simpan & Buat Jadwal')}</span>
                </button>
              </div>
            </div>
          </div>
        </form>

        {/* ========================================================================= */}
        {/* MODAL / DRAWER: LIHAT JADWAL TERISI (CALENDAR PEEK) */}
        {/* ========================================================================= */}
        {showBookedSlotsModal && (
          <div
            className="modal-backdrop fixed inset-0 z-60 flex items-center justify-center p-3 sm:p-4 bg-black/60 animate-fadeIn overflow-y-auto overflow-x-hidden touch-pan-y overscroll-contain"
            onClick={() => setShowBookedSlotsModal(false)}
            style={{ touchAction: 'pan-y' }}
          >
            <div
              className="w-full max-w-lg bg-surface border border-divider dark:text-ink rounded-2xl p-4 sm:p-5 shadow-2xl space-y-4 max-h-[85vh] flex flex-col mx-auto overflow-x-hidden touch-pan-y overscroll-contain"
              onClick={(e) => e.stopPropagation()}
              style={{ touchAction: 'pan-y' }}
            >
              <div className="flex items-center justify-between border-b border-divider pb-3">
                <div>
                  <h3 className="text-base font-bold text-ink flex items-center space-x-2">
                    <CalendarDays className="text-accent" size={18} />
                    <span>Jadwal Terisi pada {bookingDate || 'Hari Ini'}</span>
                  </h3>
                  <p className="text-xs text-ink-3 mt-0.5">
                    {bookedReservationsForDate.length} reservasi terdaftar pada tanggal ini
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowBookedSlotsModal(false)}
                  className="p-1.5 rounded-lg text-ink-3 hover:text-ink hover:bg-fill-1 cursor-pointer"
                >
                  <X size={18} />
                </button>
              </div>

              {/* Bookings Timeline List */}
              <div className="flex-1 overflow-y-auto space-y-3 pr-1">
                {loadingReservations ? (
                  <div className="p-8 text-center text-xs text-ink-2 animate-pulse" aria-busy="true">
                    Memuat jadwal terisi...
                  </div>
                ) : bookedReservationsForDate.length === 0 ? (
                  <div className="p-8 text-center bg-surface-2 border border-dashed border-divider rounded-2xl">
                    <CheckCircle2 size={32} className="text-accent mx-auto mb-2 opacity-80" />
                    <p className="text-sm font-bold text-ink">Hari Ini Masih Kosong</p>
                    <p className="text-xs text-ink-3 mt-1">
                      Belum ada jadwal reservasi yang terisi pada tanggal ini. Seluruh slot jam tersedia!
                    </p>
                  </div>
                ) : (
                  bookedReservationsForDate.map((res) => {
                    const { timeFormatted: startTimeStr } = getWibHoursAndMinutes(res.booking_date!);
                    const cust = res.customer as any;
                    const isHold = res.status === 'hold';
                    const isEditingThis = mode === 'edit' && (initialReservation as any)?.id && res.id === (initialReservation as any).id;
                    return (
                      <div
                        key={res.id}
                        className={`p-3 bg-surface border rounded-xl shadow-2xs space-y-1.5 ${isEditingThis ? 'border-cyan-300 bg-cyan-50/40 dark:border-cyan-700' : 'border-divider'}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className={`px-2 py-0.5 rounded-lg text-xs font-bold font-mono border ${isHold ? 'bg-warning-soft text-warning border-warning-line' : 'bg-success-soft text-success border-success-line'}`}>
                            {isHold ? <span className="inline-block w-1.5 h-1.5 rounded-full bg-warning" aria-hidden="true" /> : <span className="inline-block w-1.5 h-1.5 rounded-full bg-success" aria-hidden="true" />} {startTimeStr} WIB {isHold ? 'Hold Ditawarkan' : 'Terjadwal Resmi'}
                          </span>
                          <div className="flex items-center gap-1.5">
                            {isEditingThis && (
                              <span className="px-2 py-0.5 rounded-lg text-xs font-bold bg-cyan-50 dark:bg-cyan-950/40 text-cyan-700 dark:text-info border border-cyan-300 dark:border-cyan-800/40">Sedang Diedit</span>
                            )}
                            <span className="text-xs font-bold text-accent bg-accent-soft px-2 py-0.5 rounded-full">
                              {resolveStaffName(res, effectiveStaffList) || 'Terapis Belum Ditugaskan'}
                            </span>
                          </div>
                        </div>

                        <div className="text-xs space-y-0.5">
                          <p className="font-bold text-ink">
                            {(cust?.name || 'Bunda')} {(cust?.phone ? `(${cust.phone})` : '')}
                          </p>
                          <p className="text-ink-2 text-[11px] line-clamp-1">
                            {res.treatment_detail || res.treatment_category}
                          </p>
                          {cust?.kelurahan && (
                            <p className="text-[10px] text-ink-3 flex items-center space-x-1">
                              <MapPin size={10} className="text-accent" />
                              <span>{cust.kelurahan}, {cust.kecamatan}</span>
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="pt-3 border-t border-divider flex justify-end">
                <button
                  type="button"
                  onClick={() => setShowBookedSlotsModal(false)}
                  className="px-4 py-2 bg-accent hover:bg-accent-hover text-accent-ink rounded-xl text-xs font-bold cursor-pointer"
                >
                  Tutup Pratinjau
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 409 Conflict resolution dialog */}
        {showConflictModal && conflictInfo && (
          <div role="presentation" className="modal-backdrop fixed inset-0 bg-black/70 z-dialog-top flex items-center justify-center p-4" onClick={() => setShowConflictModal(false)}>
            <div role="dialog" aria-modal="true" className="w-full max-w-md bg-surface rounded-2xl p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
              <h4 className="text-sm font-bold text-ink">
                {conflictInfo.code === 'STAFF_COLLISION' ? '⛔ Jadwal Terapis Bentrok' : '⛔ Duplikat Booking Terdeteksi'}
              </h4>
              <p className="text-xs text-ink-3 mt-1.5">
                {conflictInfo.message}
                {conflictInfo.existingReservation?.booking_date && (
                  <span> Jadwal existing: {formatWib(conflictInfo.existingReservation.booking_date, { dateStyle: 'short', timeStyle: 'short' })}.</span>
                )}
              </p>
              <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const existingRes = conflictInfo.existingReservation;
                    setShowConflictModal(false);
                    setConflictInfo(null);
                    toast('Batalkan duplikat: membuka jadwal yang sudah ada.', 'info');
                    onClose();
                    if (existingRes && onEditReservation) {
                      onEditReservation(existingRes);
                    }
                  }}
                  className="px-3 py-2 rounded-xl border border-divider text-xs font-bold text-ink hover:bg-fill-1 cursor-pointer"
                >
                  Batal & Buka Jadwal Existing
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleForceCreate}
                  className="px-3 py-2 rounded-xl bg-danger hover:bg-danger-hover disabled:opacity-50 text-on-solid text-xs font-bold cursor-pointer"
                >
                  {submitting ? 'Menyimpan...' : (mode === 'edit' ? 'Tetap Simpan Perubahan (Force)' : 'Tetap Simpan Baru (Force)')}
                </button>
              </div>
            </div>
          </div>
        )}
      {/* AddressBookDrawer — tambah/ubah kartu alamat (simpan seketika) */}
      {addressDrawerMode && (customerId || selectedCustomerInfo?.id) && (
        <AddressBookDrawer
          customer={selectedCustomerInfo ? { id: selectedCustomerInfo.id, name: selectedCustomerInfo.name } : { id: customerId }}
          initialEditingCardId={addressDrawerMode === 'edit' ? customerAddressId : null}
          initialNewAddress={addressDrawerMode === 'add' ? { address, landmark } : null}
          onClose={() => setAddressDrawerMode(null)}
          onSaved={(card) => {
            if (!card?.id) return;
            setCustomerAddressId(card.id);
            setAddressManual(false);
            addressTouchedRef.current = false;
            landmarkTouchedRef.current = false;
            ongkirTouchedRef.current = false;
            if (card.address) setAddress(card.address);
            if (card.landmark) setLandmark(card.landmark);
            if (card.ongkir != null) setOngkir(card.ongkir);
            setAddressDrawerMode(null);
          }}
          onChanged={async () => {
            const cid = selectedCustomerInfo?.id || customerId;
            if (!cid) return;
            try {
              const res = await apiRequest<{ success: boolean; data: any }>(
                `/api/admin/customers/${cid}`
              );
              if (res?.success && res.data) setSelectedCustomerInfo(res.data);
            } catch (err) {
              reportClientError(err, 'CreateReservationModal.refreshCustomerAfterAddressChange');
            }
          }}
        />
      )}
    </Modal>
  );
};
